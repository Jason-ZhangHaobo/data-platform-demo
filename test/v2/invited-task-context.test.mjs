import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import {V2Client} from '../../src/v2/client.mjs';
import {assetSummaryPreference} from '../../src/v2/invited-sql-context-preference.mjs';
import {MetadataStore} from '../../src/v2/store.mjs';
import {createV2Server,PROJECT} from '../../src/v2/server.mjs';
import {createFcIngress} from '../../src/v2/fc-ingress.mjs';
import {createDeliveryPackage} from '../../src/v2/delivery.mjs';
import {invitedTaskDeliveryPath,invitedTaskDeliveryRequestId} from '../../src/v2/invited-task-delivery.mjs';
import {seedContextDerivation} from './fixtures/agent-context-derivation.mjs';

import {getContext} from '../../src/v2/context.mjs';
import {sqlRequirementReport} from '../../src/v2/sql-requirements.mjs';
import {readSqlClarificationSource,resolveSqlClarification} from '../../src/v2/sql-clarification.mjs';
import {syntheticSqlRequirement} from './fixtures/sql-requirement.mjs';

// Persisted fictional rows exercise both FC modes. No Worker or provider is
// contacted; assertions below check what this stored data can actually prove.
async function fixture(t,readOnly) {
  const root=mkdtempSync(join(tmpdir(),'invited-context-')),store=new MetadataStore(':memory:');
  const ownerEmail='owner@example.invalid',otherEmail='other@example.invalid',password='SyntheticInvite#2027';
  const now=Date.now(), effects=[];
  const forbidden=async()=>{effects.push('compute');throw Error('Unexpected compute');};
  const runner=Object.assign(forbidden,{durable:{prepare:forbidden,submit:forbidden,read:forbidden,cancel:forbidden}});
  const env={V2_LOCAL_DEVELOPMENT:'false',V2_ALLOW_INSECURE_PUBLIC_COOKIES:'true',V2_HOST:'127.0.0.1',
    V2_PUBLIC_ORIGIN:'https://fixture.invalid',V2_PROVISIONING_ONLY:'true',V2_PRIVATE_SMOKE_ENABLED:'true',
    ...(!readOnly?{V2_FC_PUBLIC_WRITE_SCOPE:'DEVELOPMENT_ONLY',V2_DURABLE_SQL_AGENT_ENABLED:'true',
      V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(now-60000).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(now+3600000).toISOString(),
      V2_BOOTSTRAP_ADMIN_EMAIL:ownerEmail}:{})};
  const app=createV2Server({root,store,env,runner,generator:forbidden,intentPlanner:forbidden,
    ingress:createFcIngress({publicHttpEnabled:true,publicReadOnly:readOnly})});
  app.auth.bootstrapAdmin({email:otherEmail,password,displayName:'其他管理员'});
  let owner;
  if (readOnly) {
    const issuerSession=app.auth.login({email:otherEmail,password});
    const issuer=app.auth.sessionFromHeaders({cookie:'shuduo_session='+issuerSession.rawToken});
    const invite=app.auth.createInvitation(issuer,{email:ownerEmail,role:'ENGINEER'});
    owner=app.auth.redeemInvitation({inviteCode:invite.inviteCode,displayName:'原工程师',password}).user;
  } else owner=app.auth.bootstrapAdmin({email:ownerEmail,password,displayName:'原创建者'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.dispose();store.close();rmSync(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.server.address().port+'/api/v2';
  async function call(path,cookie,body,headers={}) {
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{origin:env.V2_PUBLIC_ORIGIN,
      'content-type':'application/json','x-shuduo-client':'workbench',...(cookie?{cookie}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')};
  }
  const logged=await call('/auth/login',null,{email:ownerEmail,password});
  assert.equal(logged.status,200);
  assert.equal(logged.body.readOnly,readOnly);
  assert.equal(logged.body.role,readOnly?'ENGINEER':'ADMIN');
  const other=await call('/auth/login',null,{email:otherEmail,password});assert.equal(other.status,200);
  function seed(contextId) {
    const f=seedContextDerivation(store,PROJECT,{actorId:owner.id,contextId});
    const task=store.update('agent',f.task.id,PROJECT,{initialSql:'SELECT 1',message:'请按登记口径核对 '+contextId+' 的客户资产',
      executionMode:'DURABLE_SQL_AGENT_V1',stage:'SUCCEEDED',error:'SYNTHETIC_PRIVATE_ERROR_TEXT'});
    const run=store.update('run',f.run.id,PROJECT,{mode:'DURABLE_REMOTE_SUBMISSION',isolation:'FUNCTION_PROCESS',
      stage:'COMPLETED',finishedAt:new Date().toISOString(),remoteSubmission:{prepared:{job:{jobId:f.run.id,privateField:'SYNTHETIC_PRIVATE_JOB'}}}});
    const key=randomUUID();store.deduplicate(PROJECT+':durable-agent:'+owner.id+':'+key,'fixture',()=>task);
    return {...f,task,run,key,path:'/agent/tasks/'+task.id+'/chat-context'};
  }
  return {base,store,owner,call,seed,cookie:logged.cookie,csrf:logged.body.csrfToken,other:other.cookie,effects};
}

for(const [label,readOnly] of [['FC read-only',true],['development-only FC',false]]){
  test(label+' restores only the creator’s native SQL context without a planning intent or new execution',async t=>{
    const f=await fixture(t,readOnly),a=f.seed('holdings-t1'),b=f.seed('stock-cash-t1');
    const before=f.store.list('agent',PROJECT);
    const r=await f.call(a.path+'?request_id='+a.key,f.cookie);
    assert.equal(r.status,200);
    assert.equal(r.body.evidenceState,'RECORDED');
    assert.equal(r.body.evidenceSource,'STORED_METADATA');
    assert.equal(r.body.taskId,a.task.id);assert.equal(r.body.message,a.task.message);assert.equal(r.body.requestId,a.key);
    assert.equal(r.body.readOnly,true);assert.equal(r.body.fullLifecycleE2E,false);
    assert.deepEqual(r.body.revision,{id:a.revision.id,hash:a.revision.hash,sql:a.sql});
    assert.equal(r.body.run.id,a.run.id);assert.equal(r.body.run.validation.state,'PASSED');
    assert.deepEqual(r.body.run.validation.regressions,a.family.contextIds.map(contextId=>({contextId,passed:true})));
    assert.doesNotMatch(JSON.stringify(r.body),/SYNTHETIC_PRIVATE|"remoteSubmission"|"rows"|"usedTokens"|"submittedBy"|"leaseToken"/);
    const reopened=await f.call(a.path,f.cookie);
    const {requestId,...expected}=r.body;assert.deepEqual(reopened.body,expected);
    assert.deepEqual((await f.call(a.path+'?include=fund-preparation',f.cookie)).body,expected);
    assert.equal((await f.call(b.path,f.cookie)).body.run.id,b.run.id);
    assert.equal((await f.call(a.path)).status,401);assert.equal((await f.call(a.path,f.other)).status,404);
    assert.equal((await f.call(a.path+'?request_id='+b.key,f.cookie)).status,404);
    for(const q of ['?request_id='+a.key+'&request_id='+b.key,'?actor=other','?request_id=','?include=unknown',
      '?include=fund-preparation&include=fund-preparation'])assert.equal((await f.call(a.path+q,f.cookie)).status,422);
    assert.equal((await f.call(a.path,f.cookie,undefined,{'x-project-id':'wrong-project'})).status,403);
    assert.equal((await f.call(a.path,f.cookie,undefined,{authorization:'Bearer synthetic-unrelated'})).status,403);
    assert.equal((await f.call('/agent/tasks/'+a.task.id,f.other)).status,200);
    assert.equal((await f.call(a.path,f.cookie,{})).status,403);
    assert.equal((await f.call('/agent/intents',f.cookie,{message:'创建新任务',approvalMode:'REQUEST_APPROVAL'})).status,403);
    assert.deepEqual(f.store.list('agent',PROJECT),before);
    for(const kind of ['agent_intent','agent_intent_handoff','agent_intent_approval'])assert.equal(f.store.list(kind,PROJECT).length,0);
    assert.deepEqual(f.effects,[]);
  });
}

test('the invited owner sees the same stored cash change amounts by HTTP, CLI and MCP before release',async t=>{
  const f=await fixture(t,true);
  const saved=f.seed('cash-change');
  const path=saved.path+'?request_id='+saved.key;
  const headers={Prefer:assetSummaryPreference};
  const response=await f.call(path,f.cookie,undefined,headers);
  assert.equal(response.status,200);
  const summary=response.body.run?.assetSummary;
  assert.ok(summary,'the saved, validated execution should have an asset summary');
  assert.deepEqual(
    [summary.customerCount,summary.holdingMarketValue,summary.availableCash,summary.totalAssets],
    [2,'2250.00','1000.00','3250.00']
  );
  assert.deepEqual([summary.taskId,summary.runId,summary.revisionId,summary.revisionHash],
    [saved.task.id,saved.run.id,saved.revision.id,saved.revision.hash]);
  assert.doesNotMatch(JSON.stringify(summary),/CLIENT-|client_id|"rows"|SYNTHETIC_PRIVATE/);

  const reads=[];
  const clientFor=name=>new V2Client({baseUrl:f.base,client:name,fetchImpl:(url,options)=>{
    assert.equal(options.method,'GET');
    assert.equal(options.headers.Prefer,assetSummaryPreference);
    reads.push(url);
    return fetch(url,{...options,headers:{...options.headers,Cookie:f.cookie}});
  }});
  let cliReceipt;
  const exit=await runV2Cli(['agent','invited-task-context','--id',saved.task.id,'--request-id',saved.key],{},{
    client:clientFor('cli'),output:value=>{cliReceipt=JSON.parse(value);},error:()=>{}
  });
  assert.equal(exit,0);
  const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'agent_invited_task_context',arguments:{taskId:saved.task.id,requestId:saved.key}
  }},{client:clientFor('mcp')}));
  assert.deepEqual(cliReceipt.run.assetSummary,summary);
  assert.deepEqual(rpc.result.structuredContent.run.assetSummary,summary);
  assert.deepEqual(reads,[f.base+path,f.base+path]);
  assert.equal((await f.call(path,undefined,undefined,headers)).status,401);
  assert.equal((await f.call(path,f.other,undefined,headers)).status,404);
  const legacy=await f.call(path,f.cookie);
  assert.equal(legacy.status,200);
  const {assetSummary,...oldRun}=response.body.run;
  assert.deepEqual(legacy.body,{...response.body,run:oldRun});

  // Keep the historical pass flag and remove one actual client row.
  f.store.update('run',saved.run.id,PROJECT,{rows:saved.run.rows.slice(1)});
  const changed=await f.call(path,f.cookie,undefined,headers);
  assert.equal(changed.status,200);
  assert.equal(changed.body.run?.assetSummary,undefined);
  for(const kind of ['release','release_run','data_service','service_call'])
    assert.equal(f.store.list(kind,PROJECT).length,0);
  assert.deepEqual(f.effects,[]);
});

test('the invited creator can reopen the single task that already occupies the active window',async t=>{
  const f=await fixture(t,false);
  const session=async cookie=>(await f.call('/auth/session',cookie)).body;
  assert.equal((await session(f.cookie)).developmentWindowUsed,undefined);
  const a=f.seed('holdings-t1');
  assert.equal((await session(f.cookie)).developmentWindowTaskId,a.task.id);
  const startup=(await f.call('/status?include=session',f.cookie)).body;
  assert.equal(startup.status.agentDevelopment.invitedSqlStartSupported,true);
  assert.equal(startup.session.developmentWindowTaskId,a.task.id);
  assert.equal(startup.session.developmentWindowUsed,true);
  for(const cookie of [f.other,undefined]){
    const other=await session(cookie);
    assert.equal(other.developmentWindowUsed,undefined);
    assert.equal(other.developmentWindowTaskId,undefined);
  }
  f.store.update('agent',a.task.id,PROJECT,{sourceKind:'MANUAL'});
  const manual=await session(f.cookie);
  assert.equal(manual.developmentWindowUsed,true);
  assert.equal(manual.developmentWindowTaskId,undefined);
  f.seed('stock-cash-t1');
  assert.equal((await session(f.cookie)).developmentWindowTaskId,undefined);
  assert.deepEqual(f.effects,[]);
});

for(const readOnly of [false,true])test('original invited delivery is version-bound and passive, readOnly='+readOnly,async t=>{
  const f=await fixture(t,readOnly),a=f.seed('cash-change'),b=f.seed('holdings-t1');
  const selection={taskId:a.task.id,revisionId:a.revision.id,revisionHash:a.revision.hash,runId:a.run.id};
  const path=invitedTaskDeliveryPath(selection),requestId=await invitedTaskDeliveryRequestId(selection);
  const read=async()=>f.call(path,f.cookie);
  const initial=await read();
  assert.equal(initial.status,200);
  assert.equal(initial.body.report.status,'PASSED');
  assert.equal(initial.body.report.revisionHash,a.revision.hash);
  assert.equal(initial.body.delivery,undefined);
  assert.equal(initial.body.publication.available,false);
  assert.equal(Boolean(initial.body.preparationSource),!readOnly);
  assert.equal((await f.call(path)).status,401);
  assert.equal((await f.call(path,f.other)).status,404);
  assert.equal((await f.call(path+'&revisionHash='+a.revision.hash,f.cookie)).status,422);
  assert.equal((await f.call(path+'&taskId='+a.task.id,f.cookie)).status,422);
  assert.equal((await f.call(invitedTaskDeliveryPath({...selection,runId:b.run.id}),f.cookie)).status,409);
  assert.equal((await f.call(path+'&deliveryId='+randomUUID(),f.cookie)).status,409);
  assert.deepEqual(f.effects,[]);
  assert.equal(await invitedTaskDeliveryRequestId({...selection,deliveryId:randomUUID()}),requestId);
  assert.notEqual(await invitedTaskDeliveryRequestId({...selection,runId:b.run.id}),requestId);
  const prep='/agent/tasks/'+a.task.id+'/prepare-delivery';
  const headers={'x-csrf-token':f.csrf,'idempotency-key':requestId};
  f.store.update('run',a.run.id,PROJECT,{testDouble:true});
  const unconfirmed=await read();
  assert.equal(unconfirmed.body.report.status,'NEEDS_ATTENTION');
  assert.equal(unconfirmed.body.preparationSource,undefined);
  const body={expectedSource:{revisionId:a.revision.id,revisionHash:a.revision.hash,runId:a.run.id}};
  assert.notEqual((await f.call(prep,f.cookie,body,headers)).status,202);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,0);
  f.store.update('run',a.run.id,PROJECT,{testDouble:false});
  if(readOnly){
    const bundle=createDeliveryPackage({agent:a.task,run:a.run,revision:a.revision});
    const old=f.store.create('agent_delivery_task',PROJECT,{mode:'DURABLE_AGENT_DELIVERY_V1',sourceAgentTaskId:a.task.id,
      sourceRunId:a.run.id,sourceRevisionId:a.revision.id,sourceSqlHash:a.revision.hash,submittedBy:f.owner.id,
      status:'QUEUED',stage:'PACKAGE_READY',sourcePinned:true,packageDigest:bundle.digest});
    const pkg=f.store.create('delivery_package',PROJECT,{...bundle,agentDeliveryTaskId:old.id,sourceRunId:a.run.id});
    f.store.update('agent_delivery_task',old.id,PROJECT,{packageId:pkg.id});
    const archived=await read();
    assert.equal(archived.status,200);
    assert.equal(archived.body.delivery.id,old.id);
    assert.equal(archived.body.package.digest,bundle.digest);
    assert.deepEqual(archived.body.package.files,bundle.files);
    assert.equal(archived.body.preparationSource,undefined);
    assert.equal(archived.body.backgroundRehearsalAvailable,undefined);
    assert.equal(archived.body.invitedRehearsalEvidence,undefined);
    assert.deepEqual(f.effects,[]);
    return;
  }
  const first=await f.call(prep,f.cookie,body,headers);
  assert.equal(first.status,202);
  assert.equal(first.body.stage,'PACKAGE_READY');
  assert.equal((await f.call(prep,f.cookie,body,headers)).body.id,first.body.id);
  const exact=await f.call(invitedTaskDeliveryPath({...selection,deliveryId:first.body.id}),f.cookie);
  assert.equal(exact.status,200);
  assert.equal(exact.body.delivery.id,first.body.id);
  assert.equal(Object.keys(exact.body.package.files).length,8);
  assert.equal(exact.body.verification,undefined);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,1);
  assert.deepEqual(f.effects,[]);
  // Even an older unpinned package with a pending job must be a passive
  // receipt in chat. Its stored outcome cannot attest a signed Worker result.
  const verification=f.store.create('delivery_verification',PROJECT,{agentDeliveryTaskId:first.body.id,
    packageId:exact.body.package.id,packageDigest:exact.body.package.digest,mode:'CLOUD_ISOLATED_FILE_REHEARSAL',
    status:'RUNNING',engine:'Apache Spark',engineVersion:'3.5.9',reservedDurationMs:30000});
  f.store.update('agent_delivery_task',first.body.id,PROJECT,{sourcePinned:false,verificationId:verification.id,
    status:'RUNNING',stage:'WAITING_FOR_REHEARSAL',remoteSubmission:{prepared:{job:{jobId:verification.id}},submitted:true}});
  const before=f.store.get('agent_delivery_task',first.body.id,PROJECT);
  assert.equal((await read()).body.invitedRehearsalEvidence,'PENDING');
  assert.deepEqual(f.store.get('agent_delivery_task',first.body.id,PROJECT),before);
  f.store.update('delivery_verification',verification.id,PROJECT,{status:'SUCCEEDED',mainSqlExecuted:true,error:'SYNTHETIC_PRIVATE_ERROR',
    testSqlValidation:{passed:true,privateData:'SYNTHETIC_PRIVATE_TEST'},validation:{passed:true,privateData:'SYNTHETIC_PRIVATE_VALIDATION'}});
  const historical=(await read()).body;
  assert.equal(historical.invitedRehearsalEvidence,'UNCONFIRMED');
  assert.doesNotMatch(JSON.stringify(historical),/SYNTHETIC_PRIVATE_/);
  assert.deepEqual(f.effects,[]);
  f.store.update('delivery_package',first.body.packageId,PROJECT,{files:{...exact.body.package.files,'main.sql':'SELECT 99'}});
  assert.notEqual((await read()).status,200);
});

test('unlinked, ambiguous and failed runs remain distinct; a mismatched revision cannot supply any SQL',async t=>{
  const f=await fixture(t,true),a=f.seed('holdings-t1'),b=f.seed('stock-cash-t1');
  const current=async()=>(await f.call(a.path,f.cookie)).body;
  f.store.update('agent',a.task.id,PROJECT,{revisionId:b.revision.id});
  let read=await current();assert.equal(read.evidenceState,'UNCONFIRMED');assert.equal(read.revision,undefined);
  f.store.update('agent',a.task.id,PROJECT,{revisionId:a.revision.id});
  f.store.update('revision',a.revision.id,PROJECT,{author:'another-owner'});
  read=await current();assert.equal(read.run,undefined);assert.equal(read.revision,undefined);
  f.store.update('revision',a.revision.id,PROJECT,{author:f.owner.id});
  f.store.update('run',a.run.id,PROJECT,{testDouble:true});
  read=await current();assert.equal(read.evidenceSource,'TEST_HARNESS');assert.equal(read.run.validation.state,'UNCONFIRMED');
  const regressions=a.family.contextIds.map((contextId,i)=>({contextId,passed:i!==0}));
  f.store.update('run',a.run.id,PROJECT,{testDouble:false,status:'VALIDATION_FAILED',validation:{...a.run.validation,passed:false,regressions}});
  f.store.update('agent',a.task.id,PROJECT,{status:'FAILED',stage:'FAILED',attempts:a.task.attempts.map(item=>({...item,status:'VALIDATION_FAILED'}))});
  read=await current();assert.equal(read.evidenceState,'RECORDED');assert.equal(read.run.validation.state,'FAILED');
  f.store.update('run',a.run.id,PROJECT,{code:'REMOTE_SPARK_TIMEOUT'});
  read=await current();assert.equal(read.evidenceState,'UNCONFIRMED');assert.equal(read.run,undefined);
  f.store.update('agent',a.task.id,PROJECT,{status:'RUNNING',stage:'WAITING_FOR_RUN',attempts:a.task.attempts.map(item=>({...item,status:'QUEUED'}))});
  f.store.update('run',a.run.id,PROJECT,{code:undefined,status:'RUNNING',validation:undefined,stage:'WAITING_FOR_WORKER_RESULT',
    remoteSubmission:{prepared:{job:{jobId:a.run.id}},submitted:true}});
  read=await current();assert.equal(read.evidenceState,'PENDING');assert.equal(read.run.status,'RUNNING');
  assert.equal(read.run.validation.state,'UNCONFIRMED');assert.equal(read.revision.sql,a.sql);
  f.store.update('run',a.run.id,PROJECT,{remoteSubmission:{prepared:{job:{jobId:a.run.id}},submitted:false}});
  read=await current();assert.equal(read.evidenceState,'UNCONFIRMED');assert.equal(read.run,undefined);
  f.store.update('agent',a.task.id,PROJECT,{status:'QUEUED',stage:'READY_FOR_MODEL',attempts:[],revisionId:undefined,runId:undefined});
  read=await current();assert.equal(read.evidenceState,'PENDING');assert.equal(read.attemptCount,0);assert.equal(read.run,undefined);
  assert.deepEqual(f.effects,[]);
});

test('a task-only invited link can opt in to verified answer history after reopening',async t=>{
  const f=await fixture(t,true), context=getContext('holdings-t1'), sql='SELECT 1';
  const base={submittedBy:f.owner.id,contextId:context.id,initialSql:sql,language:'SPARK_SQL',mode:'LIVE_MODEL',
    executionMode:'DURABLE_SQL_AGENT_V1',status:'QUEUED',stage:'READY_FOR_MODEL',attempts:[],usedTokens:0};
  const root=f.store.create('agent',PROJECT,{...base,message:'请澄清本次持仓统计范围'});
  function answer(task,message) {
    const generated={model:'synthetic-fixture',...syntheticSqlRequirement({
      message:task.message,context,clarification:task.clarification},{clarification:true})};
    const requirements=sqlRequirementReport({task,message:task.message,context,generated,attempt:1});
    f.store.update('agent',task.id,PROJECT,{status:'FAILED',stage:'REQUIREMENT_CLARIFICATION_REQUIRED',requirements,
      attempts:[{attempt:1,model:generated.model,status:'REQUIREMENT_CLARIFICATION_REQUIRED',computationSkipped:true}],usedTokens:12});
    const scope={store:f.store,project:PROJECT,actorId:f.owner.id};
    const source=readSqlClarificationSource({...scope,taskId:task.id});
    const {clarification}=resolveSqlClarification({...scope,contextId:context.id,currentSql:sql,answer:message,binding:source.binding});
    return f.store.create('agent',PROJECT,{...base,message,clarification,humanClarified:true,directAutonomousEligible:false,clarificationOriginTaskId:clarification.originalTaskId});
  }
  const first=answer(root,'请先按原顾问范围'),child=answer(first,'先计算已登记的五项指标');
  const path='/agent/tasks/'+child.id+'/chat-context',include='?include=clarification';
  const before=f.store.list('agent',PROJECT);
  const old=await f.call(path,f.cookie);
  assert.equal(old.status,200);assert.equal(old.body.clarification,undefined);
  assert.deepEqual((await f.call(path+'?include=fund-preparation',f.cookie)).body,old.body);
  for(const suffix of [include,'?include=fund-preparation,clarification']){
    const result=await f.call(path+suffix,f.cookie);
    assert.deepEqual(result.body,{...old.body,clarification:child.clarification});
    assert.equal(result.body.clarification.depth,2);
  }
  assert.equal((await f.call(path+include,f.other)).status,404);
  assert.equal((await f.call(path+include)).status,401);
  assert.equal((await f.call(path+'?include=clarification&include=clarification',f.cookie)).status,422);
  assert.deepEqual(f.store.list('agent',PROJECT),before);
  f.store.update('agent',root.id,PROJECT,{usedTokens:13});
  const stale=await f.call(path+include,f.cookie);
  assert.equal(stale.status,409);assert.equal(stale.body.clarification,undefined);
  assert.deepEqual((await f.call(path,f.cookie)).body,old.body);
  f.store.update('agent',child.id,PROJECT,{clarification:{...child.clarification,digest:'0'.repeat(64)}});
  assert.equal((await f.call(path+include,f.cookie)).status,409);
  assert.deepEqual(f.effects,[]);
});

test('the invited debug history binds two exact stored versions and limits failure details to registered checks',async t=>{
  const f=await fixture(t,true),current=f.seed('holdings-t1'),taskId=current.task.id;
  const path='/agent/tasks/'+taskId+'/chat-debug',sql='SELECT 1 AS incorrect_amount';
  const revision=f.store.create('revision',PROJECT,{author:f.owner.id,contextId:current.task.contextId,source:'LIVE_MODEL',
    sql,hash:createHash('sha256').update(sql).digest('hex')});
  const validation={contractId:current.family.id,selectedPassed:false,passed:false,regressions:current.family.contextIds.map((contextId,n)=>({
    contextId,passed:n!==0,issues:n===0?['total_assets 结果不符 PRIVATE_SENSITIVE_SAMPLE']:[],
  }))};
  const first=f.store.create('run',PROJECT,{agentTaskId:taskId,contextId:current.task.contextId,revisionId:revision.id,
    revisionHash:revision.hash,mode:'DURABLE_REMOTE_SUBMISSION',isolation:'FUNCTION_PROCESS',status:'VALIDATION_FAILED',
    engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,validationContractId:current.family.id,
    validation,rows:[{private:'PRIVATE_SENSITIVE_SAMPLE'}],error:'PRIVATE_SENSITIVE_SAMPLE'});
  const prepared={job:{jobId:first.id,projectId:PROJECT,body:JSON.stringify({requestId:first.id,context:{id:current.task.contextId},sql})}};
  prepared.serialized=JSON.stringify(prepared.job);
  f.store.update('run',first.id,PROJECT,{remoteSubmission:{prepared}});
  const attempts=[{attempt:1,status:'VALIDATION_FAILED',revisionId:revision.id,runId:first.id,model:'stored-provider'},
    {...current.task.attempts[0],attempt:2}];
  const setAttempts=rows=>f.store.update('agent',taskId,PROJECT,{attempts:rows});
  setAttempts(attempts);
  const read=async()=>await f.call(path+'?request_id='+current.key,f.cookie);
  const originalCounts=Object.fromEntries(['agent','revision','run','agent_wake','release'].map(k=>[k,f.store.list(k,PROJECT).length]));
  const {status,body}=await read();assert.equal(status,200);assert.equal(body.readOnly,true);assert.equal(body.requestId,current.key);
  assert.deepEqual(body.attempts.map(a=>[a.attempt,a.state,a.run.validation.state]),[[1,'RECORDED','FAILED'],[2,'RECORDED','PASSED']]);
  assert.deepEqual(body.attempts.map(a=>[a.revision.sql,a.run.revisionId,a.run.revisionHash]),[
    [sql,revision.id,revision.hash],[current.sql,current.revision.id,current.revision.hash],
  ]);
  assert.equal(body.attempts[0].run.validation.checks[0].passed,false);
  assert.ok(body.attempts[0].run.validation.checks[0].fields.includes('total_assets'));
  assert.deepEqual(body.attempts[0].run.validation.checks[0].issueKinds,['VALUE_MISMATCH']);
  assert.doesNotMatch(JSON.stringify(body),/PRIVATE_SENSITIVE_SAMPLE|remoteSubmission|submittedBy|usedTokens|"rows"|"logs"|"error"/);
  assert.deepEqual((await read()).body,body);
  assert.equal((await f.call(path)).status,401);assert.equal((await f.call(path,f.other)).status,404);
  assert.equal((await f.call(path+'?request_id='+randomUUID(),f.cookie)).status,404);
  for(const query of ['?request_id=','?request_id=a&request_id=b','?include=anything','?actor_id=other'])
    assert.equal((await f.call(path+query,f.cookie)).status,422);
  assert.equal((await f.call(path,f.cookie,undefined,{'x-project-id':'foreign'})).status,403);
  assert.equal((await f.call(path,f.cookie,undefined,{authorization:'Bearer synthetic'})).status,403);
  assert.equal((await f.call(path,f.cookie,{})).status,403);
  assert.deepEqual(Object.fromEntries(Object.keys(originalCounts).map(k=>[k,f.store.list(k,PROJECT).length])),originalCounts);
  assert.deepEqual(f.effects,[]);

  const unknown=attempt=>({attempt,state:'UNCONFIRMED',source:'UNCONFIRMED'});
  f.store.update('run',first.id,PROJECT,{agentTaskId:randomUUID()});
  assert.deepEqual((await read()).body.attempts[0],unknown(1));
  f.store.update('run',first.id,PROJECT,{agentTaskId:taskId,remoteSubmission:{prepared:{...prepared,serialized:'{}'}}});
  assert.deepEqual((await read()).body.attempts[0],unknown(1));
  f.store.update('run',first.id,PROJECT,{remoteSubmission:{prepared},syncInput:{snapshotHash:'a'.repeat(64)}});
  assert.deepEqual((await read()).body.attempts[0],unknown(1));
  f.store.update('run',first.id,PROJECT,{syncInput:undefined});
  f.store.update('revision',revision.id,PROJECT,{hash:'0'.repeat(64)});
  assert.deepEqual((await read()).body.attempts[0],unknown(1));
  f.store.update('revision',revision.id,PROJECT,{hash:revision.hash});
  setAttempts([attempts[0],{...attempts[0],attempt:2}]);
  assert.deepEqual((await read()).body.attempts,[unknown(1),unknown(2)]);
  setAttempts([attempts[0],{...attempts[1],attempt:1}]);
  assert.deepEqual((await read()).body.attempts,[unknown(1),unknown(2)]);
  setAttempts([{...attempts[0],model:'synthetic-provider'},attempts[1]]);
  const synthetic=(await read()).body.attempts[0];
  assert.equal(synthetic.source,'TEST_HARNESS');assert.equal(synthetic.run.validation.state,'UNCONFIRMED');
  setAttempts([{attempt:1,status:'REQUIREMENT_CLARIFICATION_REQUIRED',computationSkipped:true},{attempt:2,status:'MODEL_OUTCOME_UNKNOWN'}]);
  assert.deepEqual((await read()).body.attempts,[{attempt:1,state:'NO_RUN',source:'STORED_METADATA'},unknown(2)]);
  setAttempts([{attempt:1,status:'MODEL_IN_FLIGHT'}]);
  f.store.update('agent',taskId,PROJECT,{stage:'MODEL_IN_FLIGHT',status:'RUNNING'});
  assert.deepEqual((await read()).body.attempts,[{attempt:1,state:'PENDING',source:'STORED_METADATA'}]);
  assert.deepEqual(f.effects,[]);
});
