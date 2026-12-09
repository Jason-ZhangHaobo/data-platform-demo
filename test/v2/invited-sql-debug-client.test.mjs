import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readInvitedSqlDebug} from '../../src/v2/invited-sql-debug-client.mjs';
import {classicContextIds,validationFamilyForContext} from '../../src/v2/context.mjs';
import {sqlRepairContract} from '../../src/v2/sql-repair-vocabulary.mjs';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';

function history() {
  const taskId=randomUUID(),requestId=randomUUID(),contextId='holdings-t1';
  const attempts = ['SELECT 1','SELECT 2'].map((sql,i)=>{
    const revision={id:randomUUID(),sql,hash:createHash('sha256').update(sql).digest('hex')};
    const run={id:randomUUID(),revisionId:revision.id,revisionHash:revision.hash,
      status:i?'SUCCEEDED':'VALIDATION_FAILED',engine:'Apache Spark',engineVersion:'3.5.9',
      validation:{state:i?'PASSED':'FAILED',contractId:'securities-assets-five-fixtures-2026-09-14',
        checks:['holdings-t1','cash-change','duplicate-position','equal-value-positions','cash-only-client'].map(c=>{
          const passed=Boolean(i)||c!=='cash-change';
          return {contextId:c,passed,fields:passed?[]:['available_cash'],issueKinds:passed?[]:['VALUE_MISMATCH']};
        })}};
    return {attempt:i+1,state:'RECORDED',source:'STORED_METADATA',revision,run};
  });
  const result={protocol:'shuduo-invited-sql-debug/v1',scope:'INVITED_TASK_READ_ONLY',readOnly:true,taskId,contextId,requestId,attempts};
  return {result,selection:{taskId,requestId,contextId,attemptCount:2,
    runId:attempts[1].run.id,revisionId:attempts[1].revision.id,revisionHash:attempts[1].revision.hash}};
}
test('GUI, CLI and MCP load the same original attempts with read-only requests',async()=>{
  const {result,selection}=history(),{taskId,requestId}=selection,paths=[];
  const client={request:async(path,options)=>{assert.equal(options,undefined);paths.push(path);return result;}};
  assert.deepEqual(await readInvitedSqlDebug(client,selection),result);
  let cli;
  assert.equal(await runV2Cli(['agent','invited-task-debug','--id',taskId,'--request-id',requestId],{},
    {client,output:s=>{cli=JSON.parse(s);},error:s=>assert.fail(s)}),0);
  assert.deepEqual(cli,result);
  const rpc=JSON.parse(await handleV2Mcp({id:1,method:'tools/call',
    params:{name:'agent_invited_task_debug',arguments:{taskId,requestId}}},{client}));
  assert.deepEqual(rpc.result.structuredContent,result);
  assert.deepEqual(paths,Array(3).fill('/agent/tasks/'+taskId+'/chat-debug?request_id='+requestId));
});
test('unrelated or unconfirmed attempts cannot reveal code or claim validated business outcomes',async()=>{
  const {result,selection}=history();
  for(const mutate of [
    r=>{r.taskId=randomUUID();},r=>{r.requestId=randomUUID();},r=>{r.attempts.reverse();},
    r=>{r.attempts[0].revision.sql+=' ';},r=>{r.attempts[0].run.revisionHash=r.attempts[1].revision.hash;},
    r=>{r.attempts[0].run.id=r.attempts[1].run.id;},r=>{r.attempts[1].source='TEST_HARNESS';},
    r=>{r.attempts[0].state='UNCONFIRMED';},r=>{r.attempts[0].run.rawLog='fixture internal detail';},
    r=>{r.attempts[0].run.validation.checks[1].issueKinds=['untrusted free text'];},
    r=>{r.attempts[1].run.validation.state='FAILED';},r=>{r.attempts[1].run.validation.checks[0].passed=false;},
  ]){
    const changed=structuredClone(result);mutate(changed);
    await assert.rejects(readInvitedSqlDebug({request:()=>changed},selection),/调试记录/);
  }
  for(const key of ['contextId','revisionId','runId','revisionHash','attemptCount']){
    const wrong={...selection,[key]:key==='attemptCount'?1:key==='contextId'?'cash-change':key==='revisionHash'?'1'.repeat(64):randomUUID()};
    await assert.rejects(readInvitedSqlDebug({request:()=>result},wrong),/调试记录/);
  }
});

test('only the exact registered validation family, complete scenarios and registered diagnostics can be displayed',async()=>{
  for(const contextId of classicContextIds){
    const {result}=history(),{id,contextIds}=validationFamilyForContext(contextId);
    const contract=sqlRepairContract(contextId);
    assert.equal(contract.id,id);
    assert.deepEqual(contract.contextIds,contextIds);
    result.contextId=contextId;
    for (const [i,row] of result.attempts.entries()) {
      row.run.validation.contractId=id;
      row.run.validation.checks=contextIds.map((caseId,j)=>{
        const passed=i===1||j!==0;
        return {contextId:caseId,passed,fields:passed?[]:[contract.fields[0]],issueKinds:passed?[]:['VALUE_MISMATCH']};
      });
    }
    const read=data=>readInvitedSqlDebug({request:async()=>data},{taskId:result.taskId,requestId:result.requestId,contextId});
    assert.deepEqual(await read(result),result);
    for(const mutate of [
      rows=>{rows[1].run.validation.contractId='other-contract';},
      rows=>{rows[1].run.validation.checks.pop();},
      rows=>{rows[0].run.validation.checks[0].contextId='other-case';},
      rows=>{rows[0].run.validation.checks[0].fields=['unregistered_field'];},
      rows=>{rows[0].run.validation.checks[0].issueKinds=['UNREGISTERED_ISSUE'];},
      rows=>{rows[1].run.engineVersion='0.0.0';},
    ]) {
      const changed=structuredClone(result);
      mutate(changed.attempts);
      await assert.rejects(read(changed),/调试记录/);
    }
    const missing=structuredClone(result);
    missing.attempts[1].run.validation={contractId:id,state:'UNCONFIRMED',checks:[]};
    assert.deepEqual(await read(missing),missing);
  }
});
