import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import {readInvitedSqlContext} from '../../src/v2/invited-sql-context-client.mjs';
import {appendSqlClarification} from '../../src/v2/sql-clarification-snapshot.mjs';
import {fundContextId} from '../../src/v2/fund-contexts.mjs';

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
