import {assetSummaryPreference} from '../../src/v2/invited-sql-context-preference.mjs';
import {invitedTaskHttpFixture} from './fixtures/invited-task-http.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import {V2Client} from '../../src/v2/client.mjs';
import {readInvitedSqlContext} from '../../src/v2/invited-sql-context-client.mjs';
import {appendSqlClarification} from '../../src/v2/sql-clarification-snapshot.mjs';
import {fundContextId} from '../../src/v2/fund-contexts.mjs';
import {holdingsContextIds,holdingsValidationContractId,stockCashContextIds,stockCashValidationContractId} from '../../src/v2/holdings-validation-catalog.mjs';

function savedContext() {
  const taskId=randomUUID(),requestId='original-invited-request',sql='SELECT 1 AS fixture_result';
  const revision={id:randomUUID(),hash:createHash('sha256').update(sql).digest('hex'),sql};
  const receipt={protocol:'shuduo-invited-sql-context/v1',scope:'INVITED_TASK_READ_ONLY',readOnly:true,fullLifecycleE2E:false,
    taskId,requestId,contextId:'holdings-t1',message:'从本次虚构持仓生成客户资产报告',taskStatus:'SUCCEEDED',taskStage:'SUCCEEDED',attemptCount:1,
    evidenceState:'RECORDED',evidenceSource:'TEST_HARNESS',revision,
    run:{id:randomUUID(),revisionId:revision.id,revisionHash:revision.hash,status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',
      validation:{state:'UNCONFIRMED',contractId:'fixture-contract',regressions:[{contextId:'holdings-t1',passed:true}]}}};
  return {taskId,requestId,receipt};
}

function savedAssetContext(stock=false){
  const {requestId,taskId,receipt}=savedContext();
  const contexts=stock?stockCashContextIds:holdingsContextIds,contractId=stock?stockCashValidationContractId:holdingsValidationContractId;
  receipt.contextId=contexts[1];receipt.evidenceSource='STORED_METADATA';
  receipt.run.validation={state:'PASSED',contractId,regressions:contexts.map(contextId=>({contextId,passed:true}))};
  receipt.run.assetSummary={protocol:'shuduo-invited-asset-summary/v1',taskId,contextId:receipt.contextId,
    revisionId:receipt.revision.id,revisionHash:receipt.revision.hash,runId:receipt.run.id,
    validationContractId:contractId,businessDate:'2026-09-10',scope:stock?'STOCK_HOLDINGS_AND_AVAILABLE_CASH':'ALL_HOLDINGS_AND_AVAILABLE_CASH',
    customerCount:2,holdingMarketValue:stock?'1750.00':'2250.00',availableCash:'1000.00',totalAssets:stock?'2750.00':'3250.00'};
  return {requestId,taskId,receipt};
}

test('only an exact SQL chat GET advertises the optional asset view and older responses still take one read',async()=>{
  const {requestId,taskId,receipt}=savedContext(),baseUrl='https://synthetic.invalid/api/v2';
  const path='/agent/tasks/'+taskId+'/chat-context';
  for(const kind of ['cli','mcp']){
    const calls=[];
    const client=new V2Client({client:kind,baseUrl,fetchImpl:async(url,options)=>{
      calls.push({url,method:options.method,prefer:new Headers(options.headers).get('Prefer')});
      return Response.json(receipt);
    }});
    assert.deepEqual(await readInvitedSqlContext(client,{taskId,requestId}),receipt);
    assert.deepEqual(calls,[{url:baseUrl+path+'?request_id='+requestId,method:'GET',prefer:'include="asset-summary"'}]);
    await client.request(path);
    assert.equal(calls.at(-1).prefer,'include="asset-summary"');
    for(const [route,method] of [[path,'POST'],[path,'HEAD'],[path+'/history','GET'],['/agent/tasks/latest/chat-context','GET'],
      ['/agent/tasks/'+taskId+'/background','GET'],['/status?next='+path,'GET']]){
      await client.request(route,{method});
      assert.equal(calls.at(-1).prefer,null);
    }
  }
});

for(const stock of [false,true])test('owner-scoped context returns its exact '+(stock?'stock':'securities')+' cash result to UI, CLI and MCP in one read each',async()=>{
  const {requestId,taskId,receipt}=savedAssetContext(stock),reads=[];
  const client={request:(path,opts)=>{assert.equal(opts,undefined);reads.push(path);return structuredClone(receipt);}};
  assert.deepEqual(await readInvitedSqlContext(client,{taskId,requestId}),receipt);
  let cli;
  assert.equal(await runV2Cli(['agent','invited-task-context','--id',taskId,'--request-id',requestId],{},
    {client,output:s=>{cli=JSON.parse(s);},error:s=>assert.fail(s)}),0);
  const rpc=JSON.parse(await handleV2Mcp({id:1,method:'tools/call',
    params:{name:'agent_invited_task_context',arguments:{taskId,requestId}}},{client}));
  assert.deepEqual(cli.run.assetSummary,receipt.run.assetSummary);
  assert.deepEqual(rpc.result.structuredContent.run.assetSummary,cli.run.assetSummary);
  assert.deepEqual(reads,Array(3).fill('/agent/tasks/'+taskId+'/chat-context?request_id='+requestId));
});

test('a summary for another source, incomplete contract or imprecise total is omitted without discarding the original SQL and run',async()=>{
  const {requestId,taskId,receipt}=savedAssetContext();
  const read=r=>readInvitedSqlContext({request:()=>r},{taskId,requestId});
  for(const change of [
    r=>{delete r.run.assetSummary;},r=>{r.run.assetSummary.taskId=randomUUID();},r=>{r.run.assetSummary.contextId='stock-cash-cash-change';},
    r=>{r.run.assetSummary.revisionId=randomUUID();},r=>{r.run.assetSummary.revisionHash='f'.repeat(64);},r=>{r.run.assetSummary.runId=randomUUID();},
    r=>{r.run.assetSummary.scope='STOCK_HOLDINGS_AND_AVAILABLE_CASH';},r=>{r.run.assetSummary.validationContractId='another-contract';},
    r=>{r.run.validation.regressions.pop();},r=>{r.run.validation.state='UNCONFIRMED';},r=>{r.run.assetSummary.businessDate='2026-02-31';},
    r=>{r.run.assetSummary.customerCount=0;},r=>{r.run.assetSummary.customerCount=2.5;},
    r=>{r.run.assetSummary.totalAssets='3250.01';},r=>{r.run.assetSummary.totalAssets=3250;},r=>{r.run.assetSummary.availableCash='1000.000';},
    r=>{r.run.assetSummary.availableCash='0'.repeat(200)+'.00';},r=>{r.run.assetSummary.clientId='private-fixture';},
    r=>{r.contextId=fundContextId;r.run.validation.regressions[0].contextId=fundContextId;},
  ]){
    const altered=structuredClone(receipt);change(altered);const result=await read(altered);
    assert.deepEqual(result.revision,receipt.revision);assert.equal(result.run.id,receipt.run.id);
    assert.equal(Object.hasOwn(result.run,'assetSummary'),false);assert.equal(JSON.stringify(result).includes('private-fixture'),false);
  }
  const precise=structuredClone(receipt);
  Object.assign(precise.run.assetSummary,{holdingMarketValue:'90071992547409930.00',availableCash:'-0.01',totalAssets:'90071992547409929.99'});
  assert.deepEqual((await read(precise)).run.assetSummary,precise.run.assetSummary);
  precise.run.assetSummary.totalAssets='90071992547409930.00';
  assert.equal((await read(precise)).run.assetSummary,undefined);
});

test('CLI and MCP use one owner-scoped GET to read a previously created native task',async()=>{
  const {taskId,requestId,receipt}=savedContext(),reads=[];
  const client={request:async(path,options)=>{assert.equal(options,undefined);reads.push(path);return receipt;}};
  let result;
  assert.equal(await runV2Cli(['agent','invited-task-context','--id',taskId,'--request-id',requestId],{},
    {client,output:v=>{result=JSON.parse(v);},error:()=>{}}),0);
  assert.deepEqual(result,receipt);
  const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'agent_invited_task_context',arguments:{taskId,requestId}}},{client}));
  assert.deepEqual(rpc.result.structuredContent,receipt);
  assert.deepEqual(reads,Array(2).fill('/agent/tasks/'+taskId+'/chat-context?request_id='+requestId));
  await assert.rejects(readInvitedSqlContext(client,{taskId:'latest'}));
  await assert.rejects(readInvitedSqlContext(client,{taskId,requestId:'unsafe/selector'}));
  assert.equal(reads.length,2);
});

test('wrong request, changed SQL bytes, a foreign run, extra fields and a synthetic pass are rejected',async()=>{
  const {taskId,requestId,receipt}=savedContext();
  for (const change of [
    r=>{r.taskId=randomUUID();},r=>{r.requestId='other';},r=>{r.revision.sql+=' ';},r=>{r.run.revisionId=randomUUID();},
    r=>{r.run.validation.state='PASSED';},r=>{r.run.rows=[];},r=>{r.submittedBy='other-user';},
  ]){
    const altered=structuredClone(receipt);change(altered);
    await assert.rejects(readInvitedSqlContext({request:async()=>altered},{taskId,requestId}));
  }
  const pending={...receipt,taskStatus:'QUEUED',taskStage:'READY_FOR_MODEL',attemptCount:0,evidenceState:'PENDING'};
  delete pending.requestId;delete pending.revision;delete pending.run;
  assert.deepEqual(await readInvitedSqlContext({request:async()=>pending},{taskId}),pending);
});

test('a fund preparation is bound to the verified original task request',async()=>{
  const {taskId,receipt}=savedContext(),requestId=randomUUID();
  receipt.requestId=requestId;
  receipt.contextId=fundContextId;
  receipt.evidenceSource='STORED_METADATA';
  receipt.run.validation={state:'PASSED',contractId:'securities-fund-lookthrough-v1',regressions:[{contextId:fundContextId,passed:true}]};
  receipt.fundPreparation={requestId,basisDigest:'1'.repeat(64),inputDigest:'2'.repeat(64),schemaDigest:'3'.repeat(64),assertionDigest:'4'.repeat(64)};
  const read=value=>readInvitedSqlContext({request:async path=>{
    assert.equal(path,`/agent/tasks/${taskId}/chat-context?request_id=${requestId}&include=fund-preparation`);
    return value;
  }},{taskId,requestId,includeFundPreparation:true});
  assert.deepEqual((await read(receipt)).fundPreparation,receipt.fundPreparation);
  await assert.rejects(readInvitedSqlContext({request:async()=>receipt},{taskId,requestId}));
  for(const change of [
    value=>{value.fundPreparation.requestId=randomUUID();},
    value=>{value.fundPreparation.schemaDigest='unverified';},
    value=>{value.fundPreparation.unexpected=true;},
    value=>{value.run.validation.state='UNCONFIRMED';},
    value=>{value.contextId='holdings-t1';value.run.validation.regressions[0].contextId='holdings-t1';},
  ]){
    const changed=structuredClone(receipt);change(changed);
    await assert.rejects(read(changed));
  }
});

test('history opened by task ID reads only an explicitly requested, matching clarification transcript',async()=>{
  const {taskId,receipt}=savedContext();
  const parent={id:randomUUID(),contextId:receipt.contextId,message:'计算持仓和年化波动率',usedTokens:16,attempts:[{usageEstimated:false}]};
  const source={sql:'SELECT 1',originalRequest:parent.message,contextId:parent.contextId,
    question:'尚无价格序列，是否先计算当日资产？',binding:{taskId:parent.id,evidenceDigest:'a'.repeat(64)}};
  const history=appendSqlClarification(parent,source,receipt.message);
  const views=[];
  const client={request:async path=>{views.push(path);return {...receipt,clarification:history};}};
  let cli;
  assert.equal(await runV2Cli(['agent','invited-task-context','--id',taskId,'--include-clarification'],{},
    {client,output:s=>{cli=JSON.parse(s);},error:s=>assert.fail(s)}),0);
  assert.deepEqual(cli.clarification,history);
  const mcp=JSON.parse(await handleV2Mcp({id:1,method:'tools/call',
    params:{name:'agent_invited_task_context',arguments:{taskId,includeClarification:true}}},{client}));
  assert.deepEqual(mcp.result.structuredContent,cli);
  assert.deepEqual(views,Array(2).fill('/agent/tasks/'+taskId+'/chat-context?include=clarification'));
  await assert.rejects(readInvitedSqlContext(client,{taskId}));
  await assert.rejects(readInvitedSqlContext({request:async()=>({...receipt,clarification:{...history,originalRequest:'另一个需求'}})},
    {taskId,includeClarification:true}));
  await assert.rejects(readInvitedSqlContext({request:async()=>({...receipt,message:'另一个答复',clarification:history})},
    {taskId,includeClarification:true}));
});

test('CLI and MCP read the same saved cash change amounts as the invited HTTP endpoint',async t=>{
  const f=await invitedTaskHttpFixture(t,true);
  const saved=f.seed('cash-change');
  const path=saved.path+'?request_id='+saved.key;
  const response=await f.call(path,f.cookie,undefined,{Prefer:assetSummaryPreference});
  assert.equal(response.status,200);
  const summary=response.body.run.assetSummary;
  assert.equal(summary.totalAssets,'3250.00');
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
  assert.deepEqual(f.effects,[]);
});
