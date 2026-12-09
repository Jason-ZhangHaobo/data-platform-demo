import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {appendSqlClarification} from '../../src/v2/sql-clarification-snapshot.mjs';
import {clarificationAttribution} from '../../src/v2/sql-clarification-contract.mjs';
import {checkedAnswer,readClarifiedChild} from '../../web/src/invited-clarification.ts';

const question='缺少日线，是否仅计算当日股票持仓与现金？',answer='先核对当日股票持仓与现金。';
const contextId='stock-cash-equal-value-positions',key=randomUUID();
const parent={id:randomUUID(),message:'核对当日持仓和月波动率',contextId,usedTokens:16,attempts:[{usageEstimated:false}]};
const source={protocol:'shuduo-sql-clarification/v1',contextId,sql:'SELECT 1 AS pending',question,depth:0,originalRequest:parent.message,binding:{taskId:parent.id,evidenceDigest:'a'.repeat(64)}};
const clarification=appendSqlClarification(parent,source,answer);
const child={id:randomUUID(),version:1,executionMode:'DURABLE_SQL_AGENT_V1',mode:'LIVE_MODEL',language:'SPARK_SQL',contextId,
  initialSql:source.sql,attempts:[],clarification,message:answer,...clarificationAttribution({clarification})};
const context={protocol:'shuduo-invited-sql-context/v1',scope:'INVITED_TASK_READ_ONLY',readOnly:true,fullLifecycleE2E:false,
  requestId:key,taskId:child.id,contextId,message:answer,taskStatus:'QUEUED',taskStage:'READY_FOR_MODEL',attemptCount:0,
  evidenceState:'PENDING',evidenceSource:'UNCONFIRMED'};

test('a reply is bound to the exact question, original answer, live child, and owner lookup for this request',async()=>{
 const body={contextId,sql:source.sql,message:answer,clarification:source.binding,background:true};
 const paths=[];
 assert.equal(await readClarifiedChild({request:async path=>{paths.push(path);return context;}},child,source,key,()=>true,body),clarification);
 assert.deepEqual(paths,['/agent/tasks/'+child.id+'/chat-context?request_id='+key]);
 for (const changed of [{question:'另一个问题'},{binding:{...source.binding,taskId:randomUUID()}},{sql:'SELECT 2'},{originalRequest:'另一个需求'}])
   await assert.rejects(checkedAnswer(child,{...source,...changed},body));
 await assert.rejects(checkedAnswer(child,source,{...body,message:'不同答复'}));
 await assert.rejects(readClarifiedChild({request:async()=>({...context,taskId:randomUUID()})},child,source,key,()=>true));
 await assert.rejects(readClarifiedChild({request:async()=>({...context,requestId:randomUUID()})},child,source,key,()=>true));
});

test('switching tasks or losing the active session discards the original response without continuing it',async()=>{
 let reads=0;
 const closed={request:async()=>{reads++;throw Error('unexpected read after close');}};
 assert.equal(await readClarifiedChild(closed,child,source,key,()=>false),undefined);
 assert.equal(reads,0);
 const started=Promise.withResolvers(),reply=Promise.withResolvers();
 let active=true;
 const pending=readClarifiedChild({request:async()=>{started.resolve();return reply.promise;}},child,source,key,()=>active);
 await started.promise;active=false;reply.resolve(context);
 assert.equal(await pending,undefined);
});

test('answer recovery stores only an exact tab fingerprint and never sends an unverified reconstruction',async()=>{
  const {answerFingerprint,rememberAnswerFingerprint,restoreClarificationAnswer,forgetAnswerFingerprint}=
    await import('../../web/src/invited-clarification.ts');
  const {createAgentSubmission}=await import('../../web/src/agent-submission.ts');
  const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  assert.throws(()=>rememberAnswerFingerprint(storage,parent.id,key,answer));assert.equal(map.size,0);
  const original=await answerFingerprint(key,source,answer,true);
  rememberAnswerFingerprint(storage,parent.id,key,original.digest);
  assert.deepEqual([...map.values()],[original.digest]);assert.match(original.digest,/^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify([...map]).includes(answer)&&!JSON.stringify([...map]).includes(source.sql));
  assert.throws(()=>rememberAnswerFingerprint(storage,parent.id,key,'b'.repeat(64)));
  const calls=[],notFound=Object.assign(Error('Missing'),{status:404});
  const restored=createAgentSubmission({initialKey:key,onPending:()=>assert.fail('never generate a new request'),api:async(path,body,options)=>{
    calls.push({path,body,options});if(!body)throw notFound;return child;
  }});
  await assert.rejects(restored.recover(),e=>e===notFound);
  for(const [req,src,text,consent,active] of [[key,source,answer+'补充',true,true],[key,source,answer,false,true],
    [randomUUID(),source,answer,true,true],[key,{...source,sql:'SELECT 2'},answer,true,true],
    [key,{...source,binding:{...source.binding,evidenceDigest:'b'.repeat(64)}},answer,true,true],
    [key,source,answer,true,false]]){
    await assert.rejects(restoreClarificationAnswer(storage,restored,req,src,text,consent,()=>active));
    assert.equal(restored.snapshot().canRetry,false);
  }
  assert.equal(calls.length,1);
  await restoreClarificationAnswer(storage,restored,key,source,answer,true,()=>true);
  assert.equal(await restored.retry(),child);
  assert.deepEqual(calls.map(c=>c.path),['/agent/requests/'+key,'/agent/requests/'+key,'/agent/tasks']);
  assert.deepEqual(calls[2].body,original.body);assert.deepEqual(calls[2].options,{idempotencyKey:key});
  forgetAnswerFingerprint(storage,parent.id,key);assert.equal(map.size,0);
});

test('a late receipt wins the second lookup and a missing tab fingerprint cannot enable a replay',async()=>{
  const {answerFingerprint,rememberAnswerFingerprint,restoreClarificationAnswer}=await import('../../web/src/invited-clarification.ts');
  const {createAgentSubmission}=await import('../../web/src/agent-submission.ts');
  const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const {digest}=await answerFingerprint(key,source,answer,true);
  let reads=0;
  const c=createAgentSubmission({initialKey:key,onPending:()=>assert.fail(),api:async(path,body)=>{
    assert.equal(path,'/agent/requests/'+key);assert.equal(body,undefined);
    if(++reads===1)throw Object.assign(Error(),{status:404});return child;
  }});
  await assert.rejects(c.recover(),{status:404});
  await assert.rejects(restoreClarificationAnswer(storage,c,key,source,answer,true,()=>true),/指纹/);
  rememberAnswerFingerprint(storage,parent.id,key,digest);
  await restoreClarificationAnswer(storage,c,key,source,answer,true,()=>true);
  assert.equal(await c.retry(),child);assert.equal(reads,2);
});

test('unavailable tab storage preserves first submission and a same-tab retry, while a refresh can only recover the existing receipt',async()=>{
 const {answerFingerprint,rememberAnswerFingerprint,readAnswerFingerprint,restoreClarificationAnswer}=
   await import('../../web/src/invited-clarification.ts');
 const {createAgentSubmission}=await import('../../web/src/agent-submission.ts');
 const {body,digest}=await answerFingerprint(key,source,answer,true);
 const full={getItem:()=>null,setItem:()=>{throw new DOMException('','QuotaExceededError');},removeItem:()=>{}};
 for(const storage of [undefined,full]){
   assert.equal(rememberAnswerFingerprint(storage,parent.id,key,digest),false);
   assert.equal(readAnswerFingerprint(storage,parent.id,key),null);
   const writes=[];let durable;
   const ctl=initialKey=>createAgentSubmission({initialKey,onPending:()=>{},api:async(path,payload,options)=>{
     if(payload){assert.equal(path,'/agent/tasks');writes.push({key:options.idempotencyKey,payload});
       if(writes.length===1)throw Error('unconfirmed');durable=child;return durable;}
     assert.equal(path,'/agent/requests/'+key);
     if(!durable)throw Object.assign(Error(),{status:404});return durable;
   }});
   const original=ctl();await assert.rejects(original.submit(body,key),/unconfirmed/);
   assert.equal(original.snapshot().canRetry,true);
   const refreshed=ctl(key);
   await assert.rejects(refreshed.recover(),{status:404});
   await assert.rejects(restoreClarificationAnswer(storage,refreshed,key,source,answer,true,()=>true),/指纹/);
   assert.equal(refreshed.snapshot().canRetry,false);
   assert.equal(await original.retry(),child);assert.equal(await refreshed.recover(),child);
   assert.deepEqual(writes,[{key,payload:body},{key,payload:body}]);
 }
});
