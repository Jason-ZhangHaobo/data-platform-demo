// Real HTTP/FC ingress and persistent SQLite. Saved Spark receipts below are
// synthetic; this suite is not evidence of cloud execution or external delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {randomUUID} from 'node:crypto';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import { createV2Server, PROJECT } from '../../src/v2/server.mjs';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import { MetadataStore } from '../../src/v2/store.mjs';
import { createFcIngress } from '../../src/v2/fc-ingress.mjs';
import { BusinessQueryStore } from '../../src/v2/data-services.mjs';
import { createDeliveryPackage, sha256 } from '../../src/v2/delivery.mjs';
import { contextIds, referenceSql, validationContractId } from '../../src/v2/context.mjs';

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'shuduo-service-journey-'));
  let store = new MetadataStore(join(directory, 'metadata.sqlite')), app, base, now = Date.now();
  const rows = [
    {client_id:'CLIENT-001',holding_market_value:'1500.00',available_cash:'300.00',total_assets:'1800.00',security_count:2},
    {client_id:'CLIENT-002',holding_market_value:'750.00',available_cash:'200.00',total_assets:'950.00',security_count:1},
  ];
  const agent = store.create('agent',PROJECT,{});
  const revision = store.create('revision',PROJECT,{sql:referenceSql,hash:sha256(referenceSql),contextId:'holdings-t1'});
  const validation = {passed:true,contractId:validationContractId,regressions:contextIds.map(contextId=>({contextId,passed:true}))};
  const savedRun = store.create('run',PROJECT,{revisionId:revision.id,revisionHash:revision.hash,status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,isolation:'FUNCTION_PROCESS',rows,validation});
  const bundle = store.create('delivery_package',PROJECT,createDeliveryPackage({run:savedRun,revision}));
  const approval = store.create('release_approval',PROJECT,{status:'APPROVED',packageId:bundle.id,packageDigest:bundle.digest});
  const release = store.create('release',PROJECT,{mode:'DURABLE_PRIVATE_RELEASE_V1',scope:'PRIVATE_CLOUD_TEST',status:'COMPLETED_CLOUD_TEST',health:'HEALTHY',sourceAgentTaskId:agent.id,sourceCodeHash:bundle.manifest.source.sqlHash,packageId:bundle.id,packageDigest:bundle.digest,approvalId:approval.id,publicDeployed:false});
  const run = store.create('release_run',PROJECT,{releaseId:release.id,mode:release.mode,scope:release.scope,status:'SUCCEEDED',published:true,publicDeployed:false,schedulerTriggered:true,clockMode:'FC_TIMER',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,packageId:bundle.id,packageDigest:bundle.digest,rows,testSqlValidation:{passed:true,sqlHash:sha256(bundle.files['tests.sql'])},validation});
  const plan = {taskId:agent.id,packageDigest:bundle.digest,sourceReleaseRunId:run.id,
    dapis:[{name:'虚构客户持仓查询',slug:'journey-holdings',fields:['client_id','holding_market_value','security_count'],timeoutMs:1000,rateLimitPerMinute:30},
      {name:'虚构客户现金查询',slug:'journey-cash',fields:['client_id','available_cash','total_assets'],timeoutMs:1000,rateLimitPerMinute:30}],
    xapi:{name:'虚构客户资产组合',slug:'journey-overview',timeoutMs:2000,rateLimitPerMinute:3,steps:[{alias:'holdings',dapiSlug:'journey-holdings'},{alias:'cash',dapiSlug:'journey-cash'}]},applicationName:'虚构独立消费验收'};
  const env = {V2_LOCAL_DEVELOPMENT:'false',V2_HOST:'127.0.0.1',V2_PROVISIONING_ONLY:'true',V2_PRIVATE_SMOKE_ENABLED:'true',V2_PRIVATE_DATA_SERVICES_ENABLED:'true',
    V2_ALLOW_INSECURE_PUBLIC_COOKIES:'true',V2_PUBLIC_ORIGIN:'https://service.example.invalid',V2_BOOTSTRAP_ADMIN_EMAIL:'owner@example.invalid',
    V2_FC_PUBLIC_WRITE_SCOPE:'SERVICE_CONSUMPTION_ONLY',V2_PUBLIC_SERVICE_PLAN:JSON.stringify(plan),
    V2_PUBLIC_SERVICE_STARTS_AT:new Date(now-1000).toISOString(),V2_PUBLIC_SERVICE_EXPIRES_AT:new Date(now+3600000).toISOString()};
  let callsToCompute = 0, ingress, readonly = false;
  const runner = async()=>{callsToCompute++;throw Error('COMPUTE_FORBIDDEN');};
  const close = async()=>{if(app){app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.businessStore.close();app=undefined;}if(store){store.close();store=undefined;}};
  t.after(async()=>{await close();rmSync(directory,{recursive:true,force:true});});
  const open = async()=>{
    store ??= new MetadataStore(join(directory,'metadata.sqlite'));
    ingress = createFcIngress({publicHttpEnabled:true,publicReadOnly:readonly});
    // Both stores survive controller restart; passing only metadata would use
    // the server's intentionally ephemeral test business-store default.
    app = createV2Server({root:directory,store,businessStore:new BusinessQueryStore(join(directory,'business.sqlite')),env,ingress,runner,now:()=>now,generator:runner});
    const owner=app.auth.bootstrapAdmin({email:env.V2_BOOTSTRAP_ADMIN_EMAIL,password:'SyntheticService!2026',displayName:'虚构接口管理员'});
    app.auth.bootstrapAdmin({email:'other@example.invalid',password:'SyntheticService!2026',displayName:'虚构其他管理员'});
    if(!store.get('agent',agent.id,PROJECT).submittedBy)store.update('agent',agent.id,PROJECT,{submittedBy:owner.id});
    await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${app.server.address().port}`;
  };
  const identities = {};
  const call = async(path,body,{identity='owner',key='fixed-'+path,headers={}}={})=>{
    const response=await fetch(base+'/api/v2'+path,{method:body===undefined?'GET':'POST',signal:AbortSignal.timeout(5000),
      headers:{'content-type':'application/json','x-shuduo-client':'workbench',origin:env.V2_PUBLIC_ORIGIN,'idempotency-key':key,...(identity?identities[identity]:{}),...headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json(),cookies:response.headers.getSetCookie()};
  };
  await open();
  for(const [name,email] of [['owner',env.V2_BOOTSTRAP_ADMIN_EMAIL],['other','other@example.invalid']]){
    const logged=await call('/auth/login',{email,password:'SyntheticService!2026'},{identity:null});assert.equal(logged.status,200);
    identities[name]={cookie:logged.cookies.map(c=>c.split(';')[0]).join('; '),'x-csrf-token':logged.body.csrfToken};
  }
  const create = async(type,body)=>{
    const made=await call(`/data-services/${type}`,body,{key:body.slug});assert.equal(made.status,201,JSON.stringify(made.body));
    const detail=made.body;
    assert.equal((await call(`/data-services/${type}/${detail.id}/test`,{})).status,200);
    const published=await call(`/data-services/${type}/${detail.id}/publish`,{configHash:detail.currentVersion.configHash});
    assert.equal(published.status,200,JSON.stringify(published.body));return published.body.service;
  };
  const services = async()=>{
    const holdings=await create('dapis',{...plan.dapis[0],sourceReleaseRunId:run.id});
    const cash=await create('dapis',{...plan.dapis[1],sourceReleaseRunId:run.id});
    const {steps,...x}=plan.xapi;
    const overview=await create('xapis',{...x,steps:[{alias:steps[0].alias,dapiId:holdings.id,dapiVersionId:holdings.publishedVersionId},{alias:steps[1].alias,dapiId:cash.id,dapiVersionId:cash.publishedVersionId}]});
    return {holdings,cash,overview};
  };
  return {call,plan,run,release,bundle,agent,services,env,directory,
    get store(){return store;},get internalHeaders(){return ingress.internalHeaders;},get app(){return app;},computeCalls:()=>callsToCompute,
    restart:async({removeScope=false}={})=>{await close();if(removeScope){delete env.V2_FC_PUBLIC_WRITE_SCOPE;readonly=true;}await open();},
    expire:()=>{now=Date.parse(env.V2_PUBLIC_SERVICE_EXPIRES_AT);}};
}

test('consumption mode rejects missing private backend flags before creating a server or store',()=>{
  const env={V2_FC_PUBLIC_WRITE_SCOPE:'SERVICE_CONSUMPTION_ONLY',V2_LOCAL_DEVELOPMENT:'false',V2_PROVISIONING_ONLY:'true',V2_PRIVATE_SMOKE_ENABLED:'true',V2_PRIVATE_DATA_SERVICES_ENABLED:'true'};
  for(const key of ['V2_LOCAL_DEVELOPMENT','V2_PROVISIONING_ONLY','V2_PRIVATE_SMOKE_ENABLED','V2_PRIVATE_DATA_SERVICES_ENABLED']){
    const missing={...env};delete missing[key];assert.throws(()=>createV2Server({env:missing}),/PUBLIC_SERVICE_BACKEND_REQUIRED/);
  }
});

test('service window limits the real HTTP and trusted internal channels to the selected administrator and plan',{timeout:20000},async t=>{
  const f=await fixture(t),session=(await f.call('/auth/session')).body;
  assert.equal(session.consumptionOnly,true);assert.equal(session.readOnly,false);assert.deepEqual(session.permissions,['SESSION','SERVICES']);
  assert.equal(session.consumptionTaskId,f.agent.id);assert.deepEqual(session.consumptionPlan,f.plan);
  for(const identity of [null,'other']){
    const view=(await f.call('/auth/session',undefined,{identity})).body;
    assert.equal(view.readOnly,true);assert.equal(view.consumptionPlan,undefined);
    assert.equal((await f.call('/data-services/dapis',{...f.plan.dapis[0],sourceReleaseRunId:f.run.id},{identity})).status,403);
  }
  for(const path of ['/agent/tasks','/revisions','/runs','/python/runs','/releases','/auth/invitations','/auth/password/','/auth/redeem',`/agent/tasks/${f.agent.id}/publication`]){
    for(const headers of [{},f.internalHeaders]){
      const response=await f.call(path,{}, {headers});assert.equal(response.status,403,path);assert.equal(response.body.code,'PUBLIC_SERVICE_SCOPE_DENIED');
    }
  }
  assert.equal((await f.call('/auth/password', {})).body.code,'PASSWORD_CHANGE_INPUT_INVALID');
  const body={...f.plan.dapis[0],sourceReleaseRunId:f.run.id};
  assert.equal((await f.call('/data-services/dapis',body,{headers:{'x-csrf-token':'invalid'}})).status,403);
  assert.equal((await f.call('/data-services/dapis',body,{headers:{'x-project-id':'other'}})).status,403);
  assert.equal((await f.call('/data-services/dapis',{...body,fields:['client_id']})).status,403);
  assert.equal((await f.call('/data-services/dapis',{...body,slug:'outside-scope'})).status,403);
  assert.equal(f.store.list('data_service',PROJECT).length,0);assert.equal(f.computeCalls(),0);
});

test('same release becomes query services, pinned XAPI and one scoped expiring consumer across restart',{timeout:20000},async t=>{
  const f=await fixture(t),s=await f.services();
  const body={name:f.plan.applicationName,serviceIds:[s.holdings.id,s.overview.id]};
  const issued=await f.call('/data-services/applications',body,{key:'one-consumer'});
  assert.equal(issued.status,201);assert.equal(issued.body.application.expiresAt,f.env.V2_PUBLIC_SERVICE_EXPIRES_AT);
  const bearer={authorization:'Bearer '+issued.body.token};
  assert.ok(!JSON.stringify(f.store.list('service_app',PROJECT)).includes(issued.body.token));
  const replay=await f.call('/data-services/applications',body,{key:'one-consumer'});
  assert.equal(replay.status,200);assert.equal(replay.body.token,null);
  assert.equal((await f.call('/data-services/applications',body,{key:'cannot-reissue'})).status,403);
  for(const action of ['versions','activate'])assert.equal((await f.call(`/data-services/dapis/${s.holdings.id}/${action}`,{})).status,403);
  await f.restart();
  const queried=await f.call('/open/xapis/journey-overview?page=1&page_size=1',undefined,{identity:null,headers:bearer});
  assert.equal(queried.status,200,JSON.stringify(queried.body));assert.deepEqual(queried.body.data,[{client_id:'CLIENT-001',holdings:{holding_market_value:'1500.00',security_count:2},cash:{available_cash:'300.00',total_assets:'1800.00'}}]);
  assert.equal(queried.body.service.versionId,s.overview.publishedVersionId);
  assert.deepEqual(queried.body.service.steps,[{alias:'holdings',dapiId:s.holdings.id,dapiVersionId:s.holdings.publishedVersionId},{alias:'cash',dapiId:s.cash.id,dapiVersionId:s.cash.publishedVersionId}]);
  const page2=await f.call('/open/xapis/journey-overview?page=2&page_size=1',undefined,{identity:null,headers:bearer});
  assert.equal(page2.status,200);assert.equal(page2.body.data[0].client_id,'CLIENT-002');assert.equal(page2.body.data[0].cash.total_assets,'950.00');
  assert.equal((await f.call('/open/xapis/journey-overview?client_id=CLIENT-001',undefined,{identity:null,headers:bearer})).status,200);
  assert.equal((await f.call('/open/xapis/journey-overview',undefined,{identity:null,headers:bearer})).status,429);
  assert.equal((await f.call('/open/dapis/journey-cash',undefined,{identity:null,headers:bearer})).status,403);
  assert.equal((await f.call('/open/dapis/journey-holdings?page_size=101',undefined,{identity:null,headers:bearer})).status,400);
  assert.equal((await f.call('/open/dapis/journey-holdings',undefined,{identity:null})).status,401);
  const holdings=await f.call('/open/dapis/journey-holdings',undefined,{identity:null,headers:bearer});
  assert.equal(holdings.status,200);assert.deepEqual(holdings.body.data[0],{client_id:'CLIENT-001',holding_market_value:'1500.00',security_count:2});
  const logs=(await f.call('/data-services/calls')).body;
  assert.ok(logs.some(c=>c.outcome==='RATE_LIMITED'));assert.ok(logs.some(c=>c.id===queried.body.callId&&c.serviceVersionId===s.overview.publishedVersionId));
  assert.ok(!JSON.stringify(logs).includes(issued.body.token));
  const evidence=`/data-services/task-evidence?agent_task_id=${f.agent.id}&package_digest=${f.bundle.digest}`;
  assert.equal((await f.call(evidence)).body.status,'VERIFIED');
  f.expire();assert.equal((await f.call('/auth/session')).body.readOnly,true);
  assert.equal((await f.call('/open/dapis/journey-holdings',undefined,{identity:null,headers:bearer})).body.code,'TOKEN_EXPIRED');
  assert.equal((await f.call('/data-services/applications')).body[0].status,'EXPIRED');
  assert.equal((await f.call(evidence)).body.services.find(x=>x.serviceId===s.overview.id).call.applicationStatus,'EXPIRED');
  const revoke=`/data-services/applications/${issued.body.application.id}/revoke`;
  assert.equal((await f.call(revoke,{}, {identity:'other'})).status,403);
  assert.equal((await f.call(revoke,{})).status,200,'selected admin may clean up after window expiry');
  await f.restart({removeScope:true});
  assert.equal((await f.call('/auth/session')).body.readOnly,true);
  assert.equal((await f.call('/open/xapis/journey-overview',undefined,{identity:null,headers:bearer})).status,401);
  assert.equal((await f.call(evidence)).body.status,'VERIFIED');
  assert.equal(f.store.list('service_app',PROJECT).length,1);assert.equal(f.computeCalls(),0);
});

test('temporary consumer expiry survives removing the rollout config without manual revocation',{timeout:20000},async t=>{
  const f=await fixture(t),s=await f.services();
  const issued=await f.call('/data-services/applications',{name:f.plan.applicationName,serviceIds:[s.overview.id]});
  assert.equal(issued.status,201);f.expire();await f.restart({removeScope:true});
  const denied=await f.call('/open/xapis/journey-overview',undefined,{identity:null,headers:{authorization:'Bearer '+issued.body.token}});
  assert.equal(denied.status,401);assert.equal(denied.body.code,'TOKEN_EXPIRED');assert.equal(f.computeCalls(),0);
});

test('an issued consumer cannot borrow a service whose source task changed',{timeout:20000},async t=>{
  const f=await fixture(t),s=await f.services();
  const issued=await f.call('/data-services/applications',{name:f.plan.applicationName,serviceIds:[s.holdings.id,s.overview.id]});
  assert.equal(issued.status,201);
  f.store.update('release',f.release.id,PROJECT,{sourceAgentTaskId:'00000000-0000-4000-8000-000000000099'});
  const denied=await f.call('/open/xapis/journey-overview',undefined,{identity:null,headers:{authorization:'Bearer '+issued.body.token}});
  assert.equal(denied.status,403);assert.equal(denied.body.code,'PUBLIC_SERVICE_TARGET_MISMATCH');assert.equal(denied.body.data,undefined);
  assert.equal(f.computeCalls(),0);
});

test('interrupted service preparation recovers the original draft, passed test, publication and application',async t=>{
  const f=await fixture(t);
  const base='/data-services/dapis';
  const bodies=f.plan.dapis.map(spec=>({...spec,sourceReleaseRunId:f.run.id}));
  const first=await f.call(base,bodies[0],{key:'holdings-original'});
  const second=await f.call(base,bodies[1],{key:'cash-original'});
  const [holdings,cash]=[first.body,second.body];
  assert.equal(first.status,201);
  assert.equal(second.status,201);
  const cashPath=base+'/'+cash.id;
  assert.equal((await f.call(cashPath+'/test',{})).status,200);
  await f.restart();
  const recovered=await f.call(base,bodies[0],{key:'holdings-original'});
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.currentVersionId,holdings.currentVersionId);
  const publish=(path,service)=>f.call(path+'/publish',{configHash:service.currentVersion.configHash});
  const holdingsPath=base+'/'+holdings.id;
  assert.equal((await publish(holdingsPath,holdings)).body.code,'SERVICE_TEST_REQUIRED');
  assert.equal((await f.call(holdingsPath+'/test',{})).status,200);
  for (const [path,item] of [[holdingsPath,holdings],[cashPath,cash]]) {
    const published=await publish(path,item);
    assert.equal(published.body.version.id,item.currentVersionId);
  }
  const {steps,...spec}=f.plan.xapi;
  const xapi=await f.call('/data-services/xapis',{...spec,steps:[holdings,cash].map((child,index)=>({
    alias:steps[index].alias,dapiId:child.id,dapiVersionId:child.currentVersionId}))},{key:'xapi-original'});
  assert.equal(xapi.status,201);
  const path='/data-services/xapis/'+xapi.body.id;
  assert.equal((await f.call(path+'/test',{})).status,200);
  const published=await publish(path,xapi.body);
  assert.equal(published.status,200);
  await f.restart();
  const replay=await publish(path,xapi.body);
  assert.equal(replay.body.replayed,true);
  assert.equal(replay.body.version.publishedAt,published.body.version.publishedAt);
  const grant={name:f.plan.applicationName,serviceIds:[holdings.id,xapi.body.id]};
  const issued=await f.call('/data-services/applications',grant,{key:'original-grant'});
  assert.equal(issued.status,201);
  await f.restart();
  const saved=await f.call('/data-services/applications',grant,{key:'original-grant'});
  assert.equal(saved.body.token,null);
  assert.equal(saved.body.application.id,issued.body.application.id);
  assert.equal((await f.call('/data-services/applications',grant,{key:'other-key'})).body.code,'PUBLIC_SERVICE_APPLICATION_USED');
  const revoke='/data-services/applications/'+saved.body.application.id+'/revoke';
  f.expire();
  const closed=await f.call(revoke,{});
  assert.equal(closed.body.status,'REVOKED');
  assert.equal((await f.call(revoke,{})).body.revokedAt,closed.body.revokedAt);
  assert.deepEqual(['data_service','data_service_version','data_service_test','service_app'].map(kind=>f.store.list(kind,PROJECT).length),[3,3,3,1]);
  await f.restart({removeScope:true});
  assert.equal((await f.call(revoke,{})).body.code,'PUBLIC_READ_ONLY');
  assert.equal(f.computeCalls(),0);
});

async function confirmedPagesGrant(f,services,requestId){
  const session=(await f.call('/auth/session')).body;
  const {holdings,overview}=services;
  const selection={requestId,pilotId:session.consumptionPilotId,startsAt:session.consumptionStartsAt,expiresAt:session.consumptionExpiresAt,
    sourceBinding:{taskId:f.agent.id,releaseId:f.release.id,packageDigest:f.bundle.digest,sourceReleaseRunId:f.run.id},
    dapiServiceId:holdings.id,dapiVersionId:holdings.publishedVersionId,xapiServiceId:overview.id,xapiVersionId:overview.publishedVersionId};
  return {name:f.plan.applicationName,serviceIds:[holdings.id,overview.id],pagesGrantDigest:await reportEvidenceDigest(selection)};
}

test('a lost invited pagination issuance is recovered by the original owner and exact operation after restart',async t=>{
  const f=await fixture(t),s=await f.services(),key='invited-pages-'+randomUUID();
  const base='/data-services/applications',receiptPath=base+'/requests/'+key;
  const grant=await confirmedPagesGrant(f,s,key);
  assert.equal((await f.call(receiptPath)).status,404);
  assert.equal((await f.call(base,{...grant,serviceIds:[s.cash.id,s.overview.id]},{key})).status,403);
  const issued=await f.call(base,grant,{key});
  assert.equal(issued.status,201,issued.body.code);
  const authorization='Bearer '+issued.body.token;
  for(const [type,service] of [['dapis',s.holdings],['xapis',s.overview]]){
    const query=await f.call('/open/'+type+'/'+service.slug+'?page=1&page_size=1',undefined,{identity:null,headers:{authorization}});
    assert.equal(query.status,200,query.body.code);
    assert.equal(query.body.service.versionId,service.publishedVersionId);
  }
  await f.restart();
  const {id:applicationId,pilotId}=issued.body.application;
  const expected={protocol:'shuduo-invited-pages-grant/v1',requestId:key,applicationId,status:'ACTIVE',pilotId,
    startsAt:f.env.V2_PUBLIC_SERVICE_STARTS_AT,expiresAt:f.env.V2_PUBLIC_SERVICE_EXPIRES_AT,
    sourceBinding:{taskId:f.agent.id,releaseId:f.release.id,packageDigest:f.bundle.digest,sourceReleaseRunId:f.run.id},
    dapiServiceId:s.holdings.id,dapiVersionId:s.holdings.publishedVersionId,xapiServiceId:s.overview.id,xapiVersionId:s.overview.publishedVersionId};
  const before=structuredClone(f.store.get('service_app',applicationId,PROJECT));
  assert.deepEqual((await f.call(receiptPath)).body,expected);
  const reads=[];
  const client={request:async(path,options)=>{
    assert.equal(options,undefined);reads.push(path);
    const reply=await f.call(path);assert.equal(reply.status,200);return reply.body;
  }};
  let cliReceipt;
  assert.equal(await runV2Cli(['apps','pages-grant','--request-id',key],{},
    {client,output:s=>{cliReceipt=JSON.parse(s);},error:s=>assert.fail(s)}),0);
  assert.deepEqual(cliReceipt,expected);
  const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'service_invited_pages_grant',arguments:{requestId:key}}},{client}));
  assert.deepEqual(rpc.result?.structuredContent,expected);
  assert.deepEqual(reads,[receiptPath,receiptPath]);

  assert.deepEqual(f.store.get('service_app',applicationId,PROJECT),before);
  for(const opts of [{identity:null},{identity:'other'},{headers:{authorization:'Bearer synthetic-fixture'}}]){
    const rejected=await f.call(receiptPath,undefined,opts);
    assert.ok([401,403,404].includes(rejected.status));assert.equal(rejected.body.applicationId,undefined);
  }
  assert.notEqual((await f.call(receiptPath+'?task=wrong')).status,200);
  assert.equal((await f.call(base+'/requests/invited-pages-'+randomUUID())).status,404);
  const versions=before.versionGrants;
  f.store.update('service_app',applicationId,PROJECT,{versionGrants:{...versions,[s.holdings.id]:randomUUID()}});
  assert.equal((await f.call(receiptPath)).status,404);
  f.store.update('service_app',applicationId,PROJECT,{versionGrants:versions});
  const replay=await f.call(base,grant,{key});
  assert.equal(replay.status,200);assert.equal(replay.body.application.id,applicationId);assert.equal(replay.body.token,null);
  assert.equal(f.store.list('service_app',PROJECT).length,1);
  assert.equal((await f.call(base+'/'+applicationId+'/revoke',{})).status,200);
  assert.deepEqual((await f.call(receiptPath)).body,{...expected,status:'REVOKED'});
  const originalPlan=f.env.V2_PUBLIC_SERVICE_PLAN;
  f.env.V2_PUBLIC_SERVICE_PLAN=JSON.stringify({...f.plan,sourceReleaseRunId:randomUUID()});
  await f.restart();assert.ok([403,404].includes((await f.call(receiptPath)).status));
  f.env.V2_PUBLIC_SERVICE_PLAN=originalPlan;
  f.env.V2_PUBLIC_SERVICE_STARTS_AT=new Date(Date.parse(expected.startsAt)+1).toISOString();
  await f.restart();
  assert.ok([403,404].includes((await f.call(receiptPath)).status));
  f.expire();assert.equal((await f.call(receiptPath)).status,403);
  await f.restart({removeScope:true});assert.notEqual((await f.call(receiptPath)).status,200);
  assert.equal(f.computeCalls(),0);
});

test('a standalone invited grant cannot be recovered as a pagination issue by matching its display name',async t=>{
  const f=await fixture(t),s=await f.services(),key=randomUUID();
  const grant={name:f.plan.applicationName,serviceIds:[s.holdings.id,s.overview.id]};
  assert.equal((await f.call('/data-services/applications',grant,{key})).status,201);
  const lookup=await f.call('/data-services/applications/requests/invited-pages-'+key);
  assert.equal(lookup.status,404);
  assert.equal(f.store.list('service_app',PROJECT)[0].status,'ACTIVE');
});

test('a never-received pagination issue cannot create an application after the same plan reopens',async t=>{
  const f=await fixture(t),s=await f.services(),key='invited-pages-'+randomUUID(),base='/data-services/applications';
  const original=await confirmedPagesGrant(f,s,key),{pagesGrantDigest,...ordinary}=original;
  assert.equal((await f.call(base,ordinary,{key})).status,422);
  assert.equal((await f.call(base,original,{key:randomUUID()})).status,422);
  assert.equal((await f.call(base,original,{key:'invited-pages-'+randomUUID()})).body.code,'INVITED_PAGES_GRANT_BINDING_CHANGED');
  assert.equal((await f.call(base+'/requests/'+key)).status,404);
  f.env.V2_PUBLIC_SERVICE_STARTS_AT=new Date(Date.parse(f.env.V2_PUBLIC_SERVICE_STARTS_AT)+1).toISOString();
  await f.restart();
  const late=await f.call(base,original,{key});
  assert.equal(late.status,409);
  assert.equal(late.body.code,'INVITED_PAGES_GRANT_BINDING_CHANGED');
  assert.equal(f.store.list('service_app',PROJECT).length,0);
  assert.equal((await f.call(base+'/requests/'+key)).status,404);
  const freshKey='invited-pages-'+randomUUID(),fresh=await confirmedPagesGrant(f,s,freshKey);
  const issued=await f.call(base,fresh,{key:freshKey});
  assert.equal(issued.status,201,issued.body.code);
  assert.equal((await f.call(base+'/'+issued.body.application.id+'/revoke',{})).status,200);
});

test('two invited preparations share a durable test, and publication uses that exact receipt',async t=>{
  const f=await fixture(t),base='/data-services/dapis';
  const create=await f.call(base,{...f.plan.dapis[0],sourceReleaseRunId:f.run.id},{key:'prepared-holdings'});
  assert.equal(create.status,201);
  const service=create.body,path=base+'/'+service.id,v=service.currentVersion;
  const preparation={pilotId:service.pilotId,startsAt:f.env.V2_PUBLIC_SERVICE_STARTS_AT,
    expiresAt:f.env.V2_PUBLIC_SERVICE_EXPIRES_AT,sourceReleaseRunId:f.run.id,versionId:v.id,configHash:v.configHash};
  const target=path+'/test',publish=path+'/publish',input={preparation};
  const file=join(f.directory,'preparation.json');
  writeFileSync(file,JSON.stringify(preparation));
  const clientFor=channel=>({request:async(endpoint,options)=>{
    assert.equal(options.method,'POST');
    const reply=await f.call(endpoint,options.body,{headers:{'x-shuduo-client':channel}});
    assert.equal(reply.status,200,reply.body.message);return reply.body;
  }});
  const runCli=async(action,testId)=>{
    let result;
    const flags=['services',action,'--type','dapi','--id',service.id,'--preparation-file',file];
    if(testId)flags.push('--config-hash',v.configHash,'--test-id',testId);
    assert.equal(await runV2Cli(flags,{},{client:clientFor('cli'),output:s=>{result=JSON.parse(s);},error:s=>assert.fail(s)}),0);
    return result;
  };
  const runMcp=async(action,testId)=>{
    const args={type:'dapi',serviceId:service.id,preparation,...(testId?{configHash:v.configHash,testId}:{})};
    const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'data_service_'+action,arguments:args}},{client:clientFor('mcp')}));
    assert.equal(rpc.error,undefined,rpc.error?.message);
    return rpc.result.structuredContent;
  };
  for(const [body,opts,status] of [
    [input,{identity:null},403],[input,{identity:'other'},403],
    [{preparation:{...preparation,versionId:randomUUID()}},{},409],
    [{preparation:{...preparation,configHash:'b'.repeat(64)}},{},409],
    [{preparation:{...preparation,sourceReleaseRunId:randomUUID()}},{},409],
    [{preparation:{...preparation,extra:true}},{},422],
    [{preparation,page:2},{},422],
  ]) assert.equal((await f.call(target,body,opts)).status,status);
  assert.equal(f.store.list('data_service_test',PROJECT).length,0);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  let queries=0;
  const business=f.app.businessStore,query=business.queryAssets.bind(business);
  business.queryAssets=async(...args)=>{queries++;entered.resolve();await release.promise;return query(...args);};
  t.after(()=>release.resolve());
  const first=f.call(target,input,{key:'first-tab'});
  await entered.promise;
  assert.equal(f.store.list('data_service_test',PROJECT)[0].status,'RUNNING');
  const arriving=new Promise(resolve=>f.app.server.once('request',resolve));
  const second=f.call(target,input,{key:'second-tab'});
  await arriving;
  release.resolve();
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(queries,1);assert.equal(a.body.replayed,false);
  assert.equal(b.body.replayed,true);assert.deepEqual(a.body.test,b.body.test);
  assert.deepEqual(Object.keys(a.body).sort(),['replayed','test']);
  assert.deepEqual(a.body.test.parameters,{page:1,pageSize:20});
  assert.equal(a.body.test.serviceId,service.id);assert.equal(a.body.test.versionId,v.id);
  assert.equal(a.body.test.configHash,v.configHash);assert.equal(a.body.test.status,'PASSED');
  assert.equal(a.body.test.rowCount,2);assert.match(a.body.test.resultHash,/^[a-f0-9]{64}$/);
  await f.restart();
  assert.deepEqual((await f.call(target,input)).body,{test:a.body.test,replayed:true});
  for(const replay of [await runCli('test'),await runMcp('test')]){
    assert.deepEqual(replay,{test:a.body.test,replayed:true});
  }
  assert.equal(f.store.list('data_service_test',PROJECT).length,1);
  const ordinary=await f.call(target,{});
  assert.equal(ordinary.status,200);assert.notEqual(ordinary.body.test.id,a.body.test.id);
  const pin={configHash:v.configHash,preparation,testId:a.body.test.id};
  assert.equal((await f.call(publish,{...pin,testId:ordinary.body.test.id})).status,409);
  assert.equal((await f.call(publish,{...pin,testId:randomUUID()})).status,409);
  assert.equal((await f.call(publish,{...pin,preparation:{...preparation,versionId:randomUUID()}})).status,409);
  assert.equal(f.store.get('data_service',service.id,PROJECT).status,'DRAFT');
  const published=await runCli('publish',a.body.test.id);
  assert.equal(published.replayed,false);
  assert.deepEqual(published.test,a.body.test);assert.equal(published.version.testId,a.body.test.id);
  const at=published.version.publishedAt;
  assert.deepEqual(await runMcp('publish',a.body.test.id),{...published,replayed:true});
  const again=await f.call(publish,pin);
  assert.equal(again.body.replayed,true);assert.equal(again.body.version.publishedAt,at);
  f.env.V2_PUBLIC_SERVICE_STARTS_AT=new Date(Date.parse(preparation.startsAt)+1).toISOString();
  await f.restart();
  assert.equal((await f.call(target,input)).status,409);assert.equal((await f.call(publish,pin)).status,409);
  assert.equal(f.store.list('data_service_test',PROJECT).length,2);
  assert.equal(f.computeCalls(),0);
});

test('frozen preparation only adopts a matching successful ordinary test from its own scope',async t=>{
  const f=await fixture(t),base='/data-services/dapis';
  const made=await f.call(base,{...f.plan.dapis[1],sourceReleaseRunId:f.run.id},{key:'prepared-cash'});
  const s=made.body,v=s.currentVersion,path=base+'/'+s.id+'/test';
  const prep={pilotId:s.pilotId,startsAt:f.env.V2_PUBLIC_SERVICE_STARTS_AT,
    expiresAt:f.env.V2_PUBLIC_SERVICE_EXPIRES_AT,sourceReleaseRunId:f.run.id,versionId:v.id,configHash:v.configHash};
  const original=await f.call(path,{});assert.equal(original.status,200);
  const filtered=await f.call(path,{client_id:'CLIENT-001'});assert.equal(filtered.status,200);
  const withoutOwner=await f.call(path,{});
  f.store.update('data_service_test',withoutOwner.body.test.id,PROJECT,{preparationHash:undefined});
  assert.notEqual(filtered.body.test.id,original.body.test.id);
  const reused=await f.call(path,{preparation:prep});
  assert.equal(reused.status,200);assert.equal(reused.body.replayed,true);
  assert.equal(reused.body.test.id,original.body.test.id);assert.equal(reused.body.test.rowCount,2);
  assert.equal(f.store.list('data_service_test',PROJECT).length,3);
});

test('an unsuccessful frozen test stays non-publishable and is not executed again on restart',async t=>{
  const f=await fixture(t),base='/data-services/dapis';
  const made=await f.call(base,{...f.plan.dapis[0],sourceReleaseRunId:f.run.id},{key:'failed-preparation'});
  const s=made.body,v=s.currentVersion,path=base+'/'+s.id;
  const preparation={pilotId:s.pilotId,startsAt:f.env.V2_PUBLIC_SERVICE_STARTS_AT,
    expiresAt:f.env.V2_PUBLIC_SERVICE_EXPIRES_AT,sourceReleaseRunId:f.run.id,versionId:v.id,configHash:v.configHash};
  let queries=0;
  f.app.businessStore.queryAssets=()=>{queries++;throw Error('fictional query failure');};
  const failed=await f.call(path+'/test',{preparation});
  assert.equal(failed.status,409);assert.equal(failed.body.code,'SERVICE_PREPARATION_TEST_FAILED');
  const [row]=f.store.list('data_service_test',PROJECT);
  assert.equal(row.status,'FAILED');assert.equal(queries,1);
  await f.restart();
  assert.equal((await f.call(path+'/test',{preparation})).body.code,'SERVICE_PREPARATION_TEST_FAILED');
  assert.equal((await f.call(path+'/publish',{preparation,configHash:v.configHash,testId:row.id})).status,409);
  assert.equal(f.store.list('data_service_test',PROJECT).length,1);
  assert.equal(f.store.get('data_service',s.id,PROJECT).status,'DRAFT');
});

test('a timed-out frozen read retains an unknown receipt after the underlying query finishes',async t=>{
  const f=await fixture(t),base='/data-services/dapis';
  const made=await f.call(base,{...f.plan.dapis[0],sourceReleaseRunId:f.run.id},{key:'timed-out-preparation'});
  const s=made.body,v=s.currentVersion,path=base+'/'+s.id;
  const preparation={pilotId:s.pilotId,startsAt:f.env.V2_PUBLIC_SERVICE_STARTS_AT,
    expiresAt:f.env.V2_PUBLIC_SERVICE_EXPIRES_AT,sourceReleaseRunId:f.run.id,versionId:v.id,configHash:v.configHash};
  const finish=Promise.withResolvers(),business=f.app.businessStore,query=business.queryAssets.bind(business);
  let queries=0;
  business.queryAssets=async(...args)=>{queries++;await finish.promise;return query(...args);};
  try {
    const outcome=await f.call(path+'/test',{preparation});
    assert.equal(outcome.status,409);
    assert.equal(outcome.body.code,'SERVICE_PREPARATION_TEST_UNCONFIRMED');
  } finally { finish.resolve(); }
  await f.restart();
  const [row]=f.store.list('data_service_test',PROJECT);
  assert.equal(row.status,'UNKNOWN');
  assert.equal((await f.call(path+'/test',{preparation})).body.code,'SERVICE_PREPARATION_TEST_UNCONFIRMED');
  assert.equal((await f.call(path+'/publish',{preparation,configHash:v.configHash,testId:row.id})).status,409);
  assert.equal(f.store.list('data_service_test',PROJECT).length,1);
  assert.equal(queries,1);
});
