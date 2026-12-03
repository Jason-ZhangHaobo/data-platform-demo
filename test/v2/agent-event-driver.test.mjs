import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {MetadataStore} from "../../src/v2/store.mjs";
import {createDurableSqlAgent} from "../../src/v2/durable-agent.mjs";
import {modelFailure} from "../../src/v2/model-diagnostics.mjs";
import {createAgentDispatcher} from "../../src/v2/agent-dispatcher.mjs";
import {storedDevelopmentDrivers} from "../../src/v2/agent-execution-drivers.mjs";
import {createAgentEventDriver,AGENT_WAKE_PREFIX,agentEventConfigFromEnvironment,parseAgentObjectEvent} from "../../src/v2/agent-event-driver.mjs";
import {createAgentWakeOssTransport} from "../../src/v2/agent-wake-oss-transport.mjs";
import {createQueuedSparkJob,createQueuedSparkResult,SPARK_QUEUE_PREFIXES} from "../../src/v2/remote-spark-queue.mjs";
import {referenceSql,getContext,contextIds,validationContractId} from "../../src/v2/context.mjs";
import {publicDevelopmentConfig,developmentBackgroundWindow,developmentBackgroundBoundary,assertDevelopmentBackgroundScope} from '../../src/v2/public-development-access.mjs';
const project="project-securities-lab",secret="synthetic-test-secret-".repeat(3);
const config={bucket:"fictional-securities-test",accountId:"111122223333",project,secret,wakePrefix:AGENT_WAKE_PREFIX,resultPrefix:SPARK_QUEUE_PREFIXES.results};
const queueConfig={projectId:project,sharedSecret:"synthetic-worker-key-".repeat(3),jobPrefix:SPARK_QUEUE_PREFIXES.jobs,resultPrefix:SPARK_QUEUE_PREFIXES.results,cancellationPrefix:SPARK_QUEUE_PREFIXES.cancellations,timeoutMs:180000};
const event=key=>({events:[{eventName:"ObjectCreated:PutObject",eventSource:"acs:oss",eventVersion:"1.0",eventTime:new Date().toISOString(),oss:{bucket:{name:config.bucket,ownerIdentity:config.accountId},object:{key}}}]});
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),"shuduo-events-")),path=join(root,"meta.sqlite");
  let store=new MetadataStore(path),clock=Date.now(),models=0,submitted=0,blocked=false,modelError,persist=async()=>{},engine,driver,scope=()=>{},reads=0;
  let submissionAckLost=false;
  const objects=new Map(),events=[];
  const transport={read:async key=>{reads++;return objects.get(key);},create:async(key,body)=>{
    if(blocked)throw Object.assign(new Error("synthetic ACK unknown"),{code:"TEST_ACK_UNKNOWN"});
    if(objects.has(key)){assert.equal(objects.get(key),body);return;}
    objects.set(key,body);events.push(event(key));
  }};
  const owner=store.create("auth_user",project,{status:"ACTIVE",memberships:[{projectId:project,role:"ENGINEER"}]});
  const runner={prepare:(input,id)=>{const q=createQueuedSparkJob(input,queueConfig,{now:clock,requestId:id});return{...q,serialized:JSON.stringify(q.job)};},
    submit:async prepared=>{
      if(!objects.has(prepared.jobKey)){submitted++;objects.set(prepared.jobKey,prepared.serialized);}
      if(submissionAckLost)throw Error("synthetic Spark submission ACK lost");
    },
    read:async prepared=>{const raw=objects.get(prepared.resultKey);return raw?JSON.parse(raw).result:undefined;},cancel:async()=>{}};
  const build=()=>{
    engine=createDurableSqlAgent({store,project,runner,persist:()=>persist(),getContext,contextIds,contractId:validationContractId,now:()=>clock,
      generator:async()=>{models++;if(modelError)throw modelError;return{sql:referenceSql,model:"TEST_DOUBLE",usage:{total_tokens:20}};}});
    const dispatcher=createAgentDispatcher({store,project,engine,persist:()=>persist(),now:()=>clock});
    driver=createAgentEventDriver({store,project,dispatcher,engine,transport,config,queueConfig,persist:()=>persist(),now:()=>clock,assertExecutionScope:(...args)=>scope(...args)});
  };
  build();t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const create=()=>engine.create({message:"虚构财富客户资产T+1",currentSql:referenceSql,contextId:"holdings-t1",actorId:owner.id,idempotencyKey:randomUUID()});
  return{get store(){return store;},get engine(){return engine;},get driver(){return driver;},owner,objects,events,create,
    get models(){return models;},get submitted(){return submitted;},get reads(){return reads;},scope:fn=>scope=fn,now:()=>clock,later:ms=>clock+=ms,
    restart:()=>{store.close();store=new MetadataStore(path);build();},persist:fn=>persist=fn,blockPut:v=>blocked=v,modelFault:e=>modelError=e,
    loseSubmissionAck:value=>{submissionAckLost=value;},
    worker:(taskId,status="SUCCEEDED")=>{
      const task=store.get("agent",taskId,project),run=store.get("run",task.runId,project),prepared=run.remoteSubmission.prepared;
      const result={status,engine:"Apache Spark",engineVersion:"3.5.9",mainSqlExecuted:true,rows:[],validation:{passed:status==="SUCCEEDED",regressions:contextIds.map(contextId=>({contextId,passed:status==="SUCCEEDED"}))}};
      objects.set(prepared.resultKey,JSON.stringify(createQueuedSparkResult(prepared.job,result,queueConfig,clock)));return event(prepared.resultKey);
    }};
}

test("event chain progresses without browser or CLI driver, survives reopen, waits only for a signed result",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});
  assert.equal(f.models,0);assert.equal(f.events.length,1);
  f.restart();await f.driver.consume(f.events[0]);assert.equal(f.models,1);assert.equal(f.events.length,2);
  f.restart();await f.driver.consume(f.events[1]);assert.equal(f.submitted,1);assert.equal(f.driver.status(task.id).state,"WAITING_FOR_RESULT");
  assert.equal(f.events.length,2,"no idle polling or self-trigger while waiting for worker");
  const callback=f.worker(task.id);f.restart();await f.driver.consume(callback);assert.equal(f.events.length,3);
  await f.driver.consume(f.events[2]);assert.equal(f.store.get("agent",task.id,project).status,"SUCCEEDED");
  f.restart();
  const saved=f.store.get("agent",task.id,project);
  assert.deepEqual(storedDevelopmentDrivers(saved,id=>f.store.get("run",id,project)),[
    {attempt:1,modelTrigger:"SIGNED_BACKGROUND_EVENT",spark:{runId:saved.runId,submissionTriggers:["SIGNED_BACKGROUND_EVENT"]}},
  ]);
  assert.equal(f.driver.status(task.id).status,"COMPLETED");assert.equal(f.models,1);assert.equal(f.submitted,1);
  await f.driver.consume(f.events[0]);await f.driver.consume(callback);assert.equal(f.models,1);assert.equal(f.events.length,3);
});
test("an unknown Spark submission preserves both trigger sources on the same run after owner recovery",async t=>{
  const f=fixture(t),task=await f.create();
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});
  await f.driver.consume(f.events[0]);
  f.loseSubmissionAck(true);
  await f.driver.consume(f.events[1]);
  assert.equal(f.driver.status(task.id).status,"PAUSED");
  const before=f.engine.get(task.id);
  assert.ok(before.runId);
  f.restart();f.loseSubmissionAck(false);
  await f.engine.advance(task.id,{expectedVersion:before.version,executionTrigger:"OWNER_ADVANCE"});
  const original=f.store.get("agent",task.id,project);
  assert.equal(original.runId,before.runId);
  assert.equal(f.submitted,1,"resubmit is deduplicated under the original Spark request");
  assert.deepEqual(storedDevelopmentDrivers(original,id=>f.store.get("run",id,project)),[
    {attempt:1,modelTrigger:"SIGNED_BACKGROUND_EVENT",
      spark:{runId:original.runId,submissionTriggers:["SIGNED_BACKGROUND_EVENT","OWNER_ADVANCE"]}},
  ]);
});
for(const maxEvents of [3,4])test(`replaying an interrupted Spark settlement preserves the ${maxEvents}-wake budget`,async t=>{
  const f=fixture(t),task=await f.create();
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,maxEvents});
  await f.driver.consume(f.events[0]);
  await f.driver.consume(f.events[1]);
  const runId=f.engine.get(task.id).runId;
  await f.driver.consume(f.worker(task.id,"VALIDATION_FAILED"));
  const settlement=f.events[2], rejectedResultSaved=Promise.withResolvers();
  f.persist(async()=>{
    const saved=f.engine.get(task.id);
    if(saved.stage==="READY_FOR_MODEL" && saved.attempts[0]?.status==="VALIDATION_FAILED"){
      rejectedResultSaved.resolve();
      // Stop after saving the development checkpoint, before the dispatcher
      // can record which boundary the original wake completed.
      await new Promise(()=>{});
    }
  });
  const lost=f.driver.consume(settlement);
  await Promise.race([rejectedResultSaved.promise,lost.then(()=>assert.fail("Settlement should have been interrupted"))]);
  const saved=f.engine.get(task.id);
  assert.equal(saved.runId,runId);
  assert.equal(saved.attempts.length,1);
  f.later(120001);
  f.restart();
  f.persist(async()=>{});
  const recovered=await f.driver.consume(settlement);
  assert.equal(f.models,1);
  assert.equal(f.submitted,1);
  assert.equal(recovered.consumedEvents,3);
  assert.deepEqual(f.engine.get(task.id),saved);
  await f.driver.consume(settlement);
  assert.equal(f.models,1);
  assert.equal(f.events.length,maxEvents);
  if(maxEvents===3){
    assert.equal(recovered.status,"PAUSED");
    assert.equal(recovered.code,"AGENT_BACKGROUND_EVENT_LIMIT");
  }else{
    assert.equal(recovered.status,"ACTIVE");
    await f.driver.consume(f.events[3]);
    assert.equal(f.models,2);
    assert.equal(f.driver.status(task.id).consumedEvents,4);
    assert.equal(f.engine.get(task.id).attempts.length,2);
  }
});
test("reviewed original-task resume preserves reservations and counts; stale review and old wakes cannot run",async t=>{
  const f=fixture(t),task=await f.create();f.modelFault(new Error("SECRET_PROVIDER_DETAIL"));
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});await f.driver.consume(f.events[0]);
  const paused=f.engine.get(task.id);assert.equal(paused.stage,"MODEL_OUTCOME_UNKNOWN");
  assert.equal(f.driver.status(task.id).status,"NEEDS_CONFIRMATION");assert.equal(paused.usedTokens,12000);
  assert.equal(paused.attempts[0].diagnostic.code,"MODEL_STEP_ERROR");assert.ok(!JSON.stringify(paused).includes("SECRET_PROVIDER_DETAIL"));
  await assert.rejects(f.driver.resume(task.id,f.owner.id,{expectedVersion:paused.version}),{code:"AGENT_RETRY_CONFIRMATION_REQUIRED"});
  await assert.rejects(f.driver.resume(task.id,"foreign",{expectedVersion:paused.version,confirmModelRetry:true}),{code:"AGENT_BACKGROUND_OWNER_REQUIRED"});
  await assert.rejects(f.driver.resume(task.id,f.owner.id,{expectedVersion:task.version,confirmModelRetry:true}),{code:"STALE_AGENT_VERSION"});
  f.later(16*60000);f.restart();f.modelFault(undefined);
  await f.driver.resume(task.id,f.owner.id,{expectedVersion:paused.version,confirmModelRetry:true});
  assert.equal(f.models,1,"review only enqueues; does not call model");assert.equal(f.driver.status(task.id).consumedEvents,1);
  assert.equal(f.engine.get(task.id).usedTokens,12000);assert.equal(f.engine.get(task.id).attempts.length,1);
  assert.equal((await f.driver.consume(f.events[0])).state,"IGNORED_SUPERSEDED");
  await f.driver.consume(f.events[1]);assert.equal(f.models,2);assert.equal(f.engine.get(task.id).usedTokens,12020);
  assert.equal(f.engine.get(task.id).attempts.length,2);assert.equal(f.driver.status(task.id).consumedEvents,2);
  await f.driver.consume(f.events[1]);assert.equal(f.models,2);
});
test("resume cannot reset caps, bypass revoked ownership, or restart a completed task",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,maxEvents:1});
  await f.driver.consume(f.events[0]);
  await assert.rejects(f.driver.resume(task.id,f.owner.id,{expectedVersion:f.engine.get(task.id).version}),{code:"AGENT_BACKGROUND_EVENT_LIMIT"});
  const g=fixture(t),other=await g.create();await g.driver.enable(other.id,g.owner.id,{expectedVersion:other.version});await g.driver.cancel(other.id,g.owner.id);
  g.store.update("agent",other.id,project,{status:"SUCCEEDED",stage:"SUCCEEDED"});
  await assert.rejects(g.driver.resume(other.id,g.owner.id,{expectedVersion:g.engine.get(other.id).version}),{code:"AGENT_STAGE_INVALID"});
  g.store.update("auth_user",g.owner.id,project,{status:"DISABLED"});
  await assert.rejects(g.driver.resume(other.id,g.owner.id,{expectedVersion:g.engine.get(other.id).version}),{code:"AGENT_BACKGROUND_OWNER_REQUIRED"});
});
test("three failed attempts exhaust the original task; resume never creates a fourth",async t=>{
  const f=fixture(t),task=await f.create();f.modelFault(new Error("synthetic unknown"));
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});
  for(let i=0;i<3;i++){
    await f.driver.consume(f.events[i]);
    if(i<2){f.later(1000);await f.driver.resume(task.id,f.owner.id,{expectedVersion:f.engine.get(task.id).version,confirmModelRetry:true});}
  }
  assert.equal(f.models,3);assert.equal(f.engine.get(task.id).usedTokens,32000);
  await assert.rejects(f.driver.resume(task.id,f.owner.id,{expectedVersion:f.engine.get(task.id).version,confirmModelRetry:true}),{code:"AGENT_RETRY_LIMIT"});
  assert.equal(f.events.length,3);assert.equal(f.models,3);
});
test("event scope cannot pick another pending task, revoked owners or expired grants cannot execute",async t=>{
  const f=fixture(t),other=await f.create(),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,durationMs:60000});
  await f.driver.consume(f.events[0]);assert.equal(f.store.get("agent",other.id,project).stage,"READY_FOR_MODEL");
  assert.equal(f.models,1);f.store.update("auth_user",f.owner.id,project,{status:"DISABLED"});
  await f.driver.consume(f.events[1]);assert.equal(f.submitted,0);assert.equal(f.driver.status(task.id).status,"PAUSED");
  const g=fixture(t),expired=await g.create();await g.driver.enable(expired.id,g.owner.id,{expectedVersion:expired.version,durationMs:60000});
  g.later(60001);await g.driver.consume(g.events[0]);assert.equal(g.models,0);assert.equal(g.driver.status(expired.id).status,"EXPIRED");
});
test("unknown model outcomes, cancellation and event caps halt instead of calling model again",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,maxEvents:1});
  await f.driver.consume(f.events[0]);assert.equal(f.models,1);assert.equal(f.events.length,1);assert.equal(f.driver.status(task.id).code,"AGENT_BACKGROUND_EVENT_LIMIT");
  const g=fixture(t),u=await g.create();await g.driver.enable(u.id,g.owner.id,{expectedVersion:u.version});
  g.store.update("agent",u.id,project,{status:"INTERRUPTED",stage:"MODEL_OUTCOME_UNKNOWN"});
  await g.driver.consume(g.events[0]);assert.equal(g.models,0);assert.equal(g.driver.status(u.id).status,"NEEDS_CONFIRMATION");
  const c=fixture(t),x=await c.create();await c.driver.enable(x.id,c.owner.id,{expectedVersion:x.version});await c.driver.cancel(x.id,c.owner.id);
  await c.driver.consume(c.events[0]);assert.equal(c.models,0);
});
test("known-unsent model preparation pauses the grant, ignores duplicate events and resumes only after explicit review without fee confirmation",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,maxEvents:4});
  f.modelFault(modelFailure("MODEL_KEY_MISSING","PREPARE"));
  const originalEvent=f.events[0],paused=await f.driver.consume(originalEvent),before=f.engine.get(task.id);
  assert.equal(paused.status,"PAUSED");assert.equal(paused.code,"MODEL_NOT_SENT");assert.equal(paused.consumedEvents,1);
  assert.equal(before.stage,"MODEL_NOT_SENT");assert.equal(before.recovery.confirmationRequired,false);assert.equal(before.usedTokens,12000);
  const originalAttempt=structuredClone(before.attempts[0]),grant=f.store.list("agent_background",project)[0];
  assert.equal(f.models,1);assert.equal(f.submitted,0);assert.equal(f.events.length,1);
  f.restart();const reads=f.reads;assert.equal((await f.driver.consume(originalEvent)).state,"INACTIVE");
  assert.equal(f.reads,reads);assert.equal(f.models,1);assert.equal(f.events.length,1);assert.deepEqual(f.engine.get(task.id).attempts,[originalAttempt]);
  f.modelFault(undefined);
  const resumed=await f.driver.resume(task.id,f.owner.id,{expectedVersion:f.engine.get(task.id).version,confirmModelRetry:false});
  assert.equal(resumed.status,"ACTIVE");assert.equal(resumed.consumedEvents,1);assert.equal(resumed.maxEvents,4);assert.equal(f.models,1);
  assert.equal(f.store.list("agent_background",project)[0].id,grant.id);assert.equal(f.engine.get(task.id).usedTokens,12000);
  assert.deepEqual(f.engine.get(task.id).attempts,[originalAttempt]);assert.equal(f.events.length,2);
  await f.driver.consume(originalEvent);assert.equal(f.models,1);assert.equal(f.events.length,2);
  const nextEvent=f.events[1];await f.driver.consume(nextEvent);await f.driver.consume(nextEvent);
  assert.equal(f.models,2);assert.equal(f.submitted,0);assert.equal(f.engine.get(task.id).stage,"READY_FOR_RUN");
  assert.equal(f.engine.get(task.id).usedTokens,12020);assert.deepEqual(f.engine.get(task.id).attempts[0],originalAttempt);
  assert.equal(f.driver.status(task.id).consumedEvents,2);assert.equal(f.driver.status(task.id).maxEvents,4);
});
test("outbox unknown ACK retains exact object; recovered event never repeats the model step",async t=>{
  const f=fixture(t),task=await f.create();f.blockPut(true);
  assert.equal((await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version})).delivery,"UNCONFIRMED");
  const original=f.store.list("agent_wake",project)[0];f.restart();f.blockPut(false);
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});assert.equal(f.store.list("agent_wake",project).length,1);
  assert.equal(JSON.parse(f.objects.get(`${AGENT_WAKE_PREFIX}/${original.id}.json`)).body.wakeId,original.id);
  f.blockPut(true);await assert.rejects(f.driver.consume(f.events[0]),{code:"AGENT_WAKE_DELIVERY_UNCONFIRMED"});assert.equal(f.models,1);
  f.restart();f.blockPut(false);await f.driver.consume(f.events[0]);assert.equal(f.models,1);assert.equal(f.events.length,2);
});
test("unregistered, foreign, malformed and tampered objects never execute",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});
  assert.equal((await f.driver.consume(event(`${AGENT_WAKE_PREFIX}/${randomUUID()}.json`))).state,"IGNORED_UNREGISTERED");
  for(const key of [".env",`${AGENT_WAKE_PREFIX}/../key.json`,`${AGENT_WAKE_PREFIX}/%2e%2e.json`])assert.throws(()=>parseAgentObjectEvent(event(key),config));
  const foreign=event(`${AGENT_WAKE_PREFIX}/${randomUUID()}.json`);foreign.events[0].oss.bucket.ownerIdentity="999900001111";
  await assert.rejects(f.driver.consume(foreign),{code:"AGENT_OBJECT_SOURCE_INVALID"});
  const key=f.events[0].events[0].oss.object.key;f.objects.set(key,JSON.stringify({body:{taskId:task.id},signature:"forged"}));
  await assert.rejects(f.driver.consume(f.events[0]),{code:"AGENT_WAKE_BODY_MISMATCH"});assert.equal(f.models,0);
});
test("worker result is signed and bound to the registered run; duplicates cannot generate new work",async t=>{
  const f=fixture(t),task=await f.create();await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version});await f.driver.consume(f.events[0]);await f.driver.consume(f.events[1]);
  const callback=f.worker(task.id),key=callback.events[0].oss.object.key,original=f.objects.get(key),bad=JSON.parse(original);
  bad.signature="v1="+"a".repeat(64);f.objects.set(key,JSON.stringify(bad));await assert.rejects(f.driver.consume(callback));
  assert.equal(f.events.length,2);f.objects.set(key,original);await f.driver.consume(callback);await f.driver.consume(callback);assert.equal(f.events.length,3);
});
test("event configuration defaults off and fails closed for incomplete or overlapping runtime scope",()=>{
  assert.equal(agentEventConfigFromEnvironment({}),undefined);
  assert.throws(()=>agentEventConfigFromEnvironment({V2_AGENT_DRIVER_MODE:"OSS_EVENTS"}));
  assert.throws(()=>agentEventConfigFromEnvironment({V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:config.bucket,V2_AGENT_EVENT_ACCOUNT_ID:config.accountId,V2_SCHEDULER_TICK_SECRET:secret,V2_SPARK_QUEUE_RESULT_PREFIX:AGENT_WAKE_PREFIX}));
  const derived=agentEventConfigFromEnvironment({V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:config.bucket,V2_AGENT_EVENT_ACCOUNT_ID:config.accountId,V2_SPARK_EXECUTOR_SECRET:secret});
  assert.match(derived.secret,/^[a-f0-9]{64}$/);assert.notEqual(derived.secret,secret);
  assert.equal(derived.secret,agentEventConfigFromEnvironment({V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:config.bucket,V2_AGENT_EVENT_ACCOUNT_ID:config.accountId,V2_SCHEDULER_TICK_SECRET:secret}).secret);
  const withRelease=agentEventConfigFromEnvironment({V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:config.bucket,V2_AGENT_EVENT_ACCOUNT_ID:config.accountId,V2_SPARK_EXECUTOR_SECRET:secret,V2_SCHEDULER_TICK_SECRET:"synthetic-release-signer-".repeat(3)});
  assert.equal(withRelease.secret,derived.secret,"enabling or rotating the independent release signer must not invalidate queued Agent wakes");
});
test("OSS adapter signs exact safe prefixes, rejects redirects and verifies immutable unknown-ACK retries",async()=>{
  const calls=[],data=new Map(),transport=createAgentWakeOssTransport({bucket:config.bucket,endpoint:"oss-cn-hangzhou-internal.aliyuncs.com",wakePrefix:config.wakePrefix,resultPrefix:config.resultPrefix,
    credentialsProvider:async()=>({accessKeyId:"TEST_ID",accessKeySecret:secret,securityToken:"TEST_STS"}),fetchImpl:async(url,options)=>{
      calls.push({url,options});const key=new URL(url).pathname.slice(1);
      if(options.method==="PUT"){if(data.has(key))return new Response("",{status:409});data.set(key,options.body);return new Response("",{status:200});}
      return data.has(key)?new Response(data.get(key),{status:200}):new Response("",{status:404});
    }});
  const key=`${AGENT_WAKE_PREFIX}/${randomUUID()}.json`;await transport.create(key,"{}");await transport.create(key,"{}");
  assert.equal(calls[0].options.headers["x-oss-forbid-overwrite"],"true");assert.match(calls[0].options.headers.Authorization,/^OSS TEST_ID:/);assert.equal(calls[0].options.redirect,"error");
  await assert.rejects(transport.create(`${SPARK_QUEUE_PREFIXES.results}/${randomUUID()}.json`,"{}"),{code:"AGENT_WAKE_OBJECT_DENIED"});
  await assert.rejects(transport.read(".env"),{code:"AGENT_WAKE_OBJECT_DENIED"});
});

test('explicit old-task review binds a fresh window without resetting attempts, reservations or event counters',async t=>{
  const f=fixture(t),task=await f.create(),foreign=await f.create();
  f.store.update('auth_user',f.owner.id,project,{email:'owner@example.invalid',memberships:[{projectId:project,role:'ADMIN'}]});
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,maxEvents:2});
  await f.driver.enable(foreign.id,f.owner.id,{expectedVersion:foreign.version});
  f.modelFault(Error('synthetic provider interrupted'));await f.driver.consume(f.events[0]);
  const paused=f.engine.get(task.id),oldGrant=f.store.list('agent_background',project).find(g=>g.taskId===task.id);
  assert.equal(paused.usedTokens,12000);assert.equal(oldGrant.consumedEvents,1);
  f.later(2*3600000);
  const window=publicDevelopmentConfig({V2_LOCAL_DEVELOPMENT:'false',V2_DURABLE_SQL_AGENT_ENABLED:'true',V2_FC_PUBLIC_WRITE_SCOPE:'DEVELOPMENT_ONLY',V2_BOOTSTRAP_ADMIN_EMAIL:'owner@example.invalid',V2_PUBLIC_DEVELOPMENT_TASK_ID:task.id,V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+5*60000).toISOString()});
  f.scope((current,boundary)=>assertDevelopmentBackgroundScope(window,current,f.store.get('auth_user',current.submittedBy,project),project,boundary,f.now()));
  const foreignSnapshot=structuredClone(f.store.list('agent_background',project).find(g=>g.taskId===foreign.id)),reads=f.reads;
  assert.equal((await f.driver.consume(f.events[1])).state,'SCOPE_DENIED');
  assert.equal(f.reads,reads,'foreign wake must not even read OSS');
  assert.deepEqual(f.store.get('agent_background',foreignSnapshot.id,project),foreignSnapshot);
  const review={expectedVersion:paused.version,developmentBoundary:developmentBackgroundBoundary(window,task.id,f.now()),...developmentBackgroundWindow(window,f.now())};
  await assert.rejects(f.driver.resume(task.id,f.owner.id,review),{code:'AGENT_RETRY_CONFIRMATION_REQUIRED'});
  await assert.rejects(f.driver.resume(task.id,f.owner.id,{...review,expectedVersion:paused.version-1,confirmModelRetry:true}),{code:'STALE_AGENT_VERSION'});
  const renewed=await f.driver.resume(task.id,f.owner.id,{...review,confirmModelRetry:true});
  assert.equal(renewed.consumedEvents,1);assert.equal(renewed.maxEvents,2);assert.equal(renewed.expiresAt,window.expiresAt);
  const resumed=f.engine.get(task.id);assert.equal(resumed.createdAt,paused.createdAt);assert.equal(resumed.usedTokens,12000);assert.deepEqual(resumed.attempts,paused.attempts);
  assert.equal(f.store.list('agent_background',project).find(g=>g.taskId===task.id).id,oldGrant.id);
  f.restart();f.modelFault(undefined);
  await f.driver.consume(f.events.at(-1));assert.equal(f.models,2);
  assert.equal(f.engine.get(task.id).attempts.length,2);assert.equal(f.engine.get(task.id).usedTokens,12020);
  assert.equal(f.driver.status(task.id).code,'AGENT_BACKGROUND_EVENT_LIMIT');assert.equal(f.submitted,0);
  await f.driver.consume(f.events[0]);assert.equal(f.models,2,'old wake does not start another model call');
  assert.equal(f.store.list('agent',project).length,2,'only the two original fixture tasks exist');
});

test('closing or replacing the public window makes queued events inert without mutating another task',async t=>{
  const f=fixture(t),task=await f.create();
  f.store.update('auth_user',f.owner.id,project,{email:'owner@example.invalid',memberships:[{projectId:project,role:'ADMIN'}]});
  let window=publicDevelopmentConfig({V2_LOCAL_DEVELOPMENT:'false',V2_DURABLE_SQL_AGENT_ENABLED:'true',V2_FC_PUBLIC_WRITE_SCOPE:'DEVELOPMENT_ONLY',V2_BOOTSTRAP_ADMIN_EMAIL:'owner@example.invalid',V2_PUBLIC_DEVELOPMENT_TASK_ID:task.id,V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()-1000).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+60000).toISOString()});
  f.scope((current,boundary)=>assertDevelopmentBackgroundScope(window,current,f.store.get('auth_user',current.submittedBy,project),project,boundary,f.now()));
  await f.driver.enable(task.id,f.owner.id,{expectedVersion:task.version,...developmentBackgroundWindow(window,f.now()),developmentBoundary:developmentBackgroundBoundary(window,task.id,f.now())});
  const before=structuredClone(f.store.get('agent',task.id,project)),grant=structuredClone(f.store.list('agent_background',project)[0]);
  f.later(60000);
  assert.equal((await f.driver.consume(f.events[0])).code,'PUBLIC_DEVELOPMENT_CLOSED');
  window=undefined;
  assert.equal((await f.driver.consume(f.events[0])).code,'PUBLIC_DEVELOPMENT_BACKGROUND_SCOPE_CHANGED');
  assert.deepEqual(f.store.get('agent',task.id,project),before);assert.deepEqual(f.store.get('agent_background',grant.id,project),grant);
  assert.equal(f.reads,0);assert.equal(f.models,0);assert.equal(f.submitted,0);
});
