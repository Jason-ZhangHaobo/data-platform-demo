import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MetadataStore } from "../../src/v2/store.mjs";
import { liveLifecyclePlan, currentLiveLifecycleContract } from "../../src/v2/live-lifecycle-evaluation.mjs";
import { agentExecutionEvidencePath, storedAgentExecutionEvidence } from "../../src/v2/agent-execution-evidence.mjs";
import { collectOriginalDrivers, requiredOriginMode } from "../../src/v2/cloud-v3-development-drivers.mjs";
import { cloudV3CompletionReceipt, cloudV3FailureReceipt, readCloudV3Run } from "../../src/v2/cloud-v3-run.mjs";
import { prepareCloudV3Start, inspectCloudV3Execution, reconcileCloudV3ReadOnly } from "../../scripts/start-cloud-v3-case.mjs";
import { seedContextDerivation } from "./fixtures/agent-context-derivation.mjs";

function fixture(t,strict=true) {
  const dir=mkdtempSync(join(tmpdir(),"shuduo-capture-")), path=join(dir,"original.json");
  const store=new MetadataStore(":memory:"), owner=randomUUID(), project="synthetic-project";
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const def=liveLifecyclePlan(1,{contractId:currentLiveLifecycleContract.id}).selectedCases[0];
  const client={baseUrl:"http://127.0.0.1:3100/api/v2",projectId:project};
  prepareCloudV3Start(path,client,"b".repeat(40),strict?{requireDevelopmentOrigins:true}:{});
  const raw=()=>readFileSync(path,"utf8");
  const read=()=>JSON.parse(raw());
  const state=read(), item=state.outcomes[0], key=item.actions.agent.key;
  assert.equal(item.developmentOriginMode,strict?requiredOriginMode:undefined);
  const seed=seedContextDerivation(store,project,{actorId:owner,contextId:def.contextId});
  store.update("run",seed.run.id,project,{mode:"DURABLE_REMOTE_SUBMISSION",isolation:"FUNCTION_PROCESS",stage:"COMPLETED",
    remoteSubmission:{prepared:{job:{jobId:seed.run.id,projectId:project}},agentSubmissionTriggers:["SIGNED_BACKGROUND_EVENT"]}});
  const task=store.update("agent",seed.task.id,project,{message:def.request,initialSql:def.seedSql.trim(),stage:"SUCCEEDED",
    executionMode:"DURABLE_SQL_AGENT_V1",attempts:seed.task.attempts.map(a=>({...a,modelTrigger:"SIGNED_BACKGROUND_EVENT"}))});
  const view=storedAgentExecutionEvidence(task,(kind,id)=>store.get(kind,id,project));
  assert.ok(view.development);
  item.taskId=task.id;item.phase="CODE_AND_DEBUG";item.status="PAUSED";
  Object.assign(item.actions.agent,{status:"CONFIRMED",id:task.id});
  state.submission={actorId:owner,bill:{month:state.startedAt.slice(0,7),unsettledReserveCny:0},
    usage:{modelCalls:0,remoteSparkRuns:0,remoteSparkSeconds:0}};
  const persist=value=>writeFileSync(path,JSON.stringify(value)+"\n");
  persist(state);
  const full=structuredClone(view);
  const session={authenticated:true,user:{id:owner,projectId:project}};
  const requests=[];
  client.request=async(route,options)=>{
    assert.ok(!options || (options.method==="GET" && !Object.hasOwn(options,"body")));
    requests.push(route);
    if(route==="/auth/session")return session;
    assert.equal(route,agentExecutionEvidencePath(key));
    return structuredClone(view);
  };
  return {path,read,raw,persist,view,full,requests,session,
    inspect:()=>inspectCloudV3Execution(path,client),reconcile:()=>reconcileCloudV3ReadOnly(path,client)};
}

test("strict capture binds late evidence from the original read after reopening",async t=>{
  const f=fixture(t);
  delete f.view.developmentDrivers;
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_PENDING");
  const original=f.raw(), pending=f.read().outcomes[0];
  assert.equal(pending.code,undefined);
  assert.equal(pending.phase,"CODE_AND_DEBUG");
  assert.deepEqual(pending.pendingDevelopmentOrigins.attemptRunIds,f.full.developmentAttemptRunIds);
  assert.equal(readCloudV3Run(f.path).cases[0].checkpointStage,"DEVELOPMENT_ORIGINS_PENDING");
  assert.equal((await f.reconcile()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_PENDING");
  assert.equal(f.raw(),original);
  Object.assign(f.view,structuredClone(f.full));
  const settled=await f.reconcile();
  assert.equal(settled.status,"DEVELOPMENT_BOUND");
  const bound=f.read().outcomes[0];
  assert.equal(bound.pendingDevelopmentOrigins,undefined);
  assert.deepEqual(bound.code,pending.pendingDevelopmentOrigins.code);
  assert.deepEqual(bound.developmentDriverEvidence.attempts,f.full.developmentDrivers);
  assert.equal(bound.phase,"DELIVERY_PREPARATION");
  assert.equal(f.requests.length,6);
});

test("a partial manual trigger cannot be silently replaced with a signed event",async t=>{
  const f=fixture(t);
  f.view.developmentDrivers[0].modelTrigger="OWNER_ADVANCE";
  f.view.developmentDrivers[0].spark.submissionTriggers=["UNRECORDED"];
  assert.equal((await f.inspect()).status,"PENDING");
  const original=f.raw();
  Object.assign(f.view,structuredClone(f.full));
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),original);
  f.view.developmentDrivers[0].modelTrigger="OWNER_ADVANCE";
  f.view.developmentDrivers[0].spark.submissionTriggers=["SIGNED_BACKGROUND_EVENT","OWNER_ADVANCE"];
  const applied=await f.inspect();
  assert.equal(applied.status,"DEVELOPMENT_BOUND");
  assert.deepEqual(applied.developmentDriverEvidence.attempts,f.view.developmentDrivers);
});

test("the last run alone cannot settle a read with no original attempt list",async t=>{
  const f=fixture(t);
  delete f.view.developmentAttemptRunIds;
  assert.equal((await f.inspect()).status,"PENDING");
  const state=f.read(), item=state.outcomes[0], before=f.raw();
  assert.equal(item.pendingDevelopmentOrigins.attemptRunIds,undefined);
  Object.assign(f.view,structuredClone(f.full));
  f.view.execution.taskVersion++;
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),before);
  f.view.execution.taskVersion--;
  f.view.developmentAttemptRunIds=[randomUUID()];
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),before);
  f.view.developmentAttemptRunIds=f.full.developmentAttemptRunIds;
  assert.equal((await f.inspect()).status,"DEVELOPMENT_BOUND");
});

test("two attempts retain the first computation even when the final version still matches",async t=>{
  const f=fixture(t);
  const firstRunId=randomUUID(), finalAttempt=f.view.developmentDrivers[0];
  f.view.execution.model.attempts=2;
  f.view.developmentAttemptRunIds=[firstRunId,finalAttempt.spark.runId];
  f.view.developmentDrivers=[
    {attempt:1,modelTrigger:"OWNER_ADVANCE",spark:{runId:firstRunId,submissionTriggers:["UNRECORDED"]}},
    {...finalAttempt,attempt:2},
  ];
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_PENDING");
  const original=f.raw(),otherRunId=randomUUID();
  f.view.developmentAttemptRunIds[0]=otherRunId;
  f.view.developmentDrivers[0].spark={runId:otherRunId,submissionTriggers:["OWNER_ADVANCE"]};
  assert.equal((await f.reconcile()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),original);
  f.view.developmentAttemptRunIds[0]=firstRunId;
  f.view.developmentDrivers[0].spark.runId=firstRunId;
  const settled=await f.inspect();
  assert.equal(settled.status,"DEVELOPMENT_BOUND");
  assert.deepEqual(settled.developmentDriverEvidence.attempts,f.view.developmentDrivers);
});

test("a run named by the task may receive its Spark origin later without losing an observed model origin",async t=>{
  const f=fixture(t);
  const [attempt]=f.view.developmentDrivers;
  delete attempt.spark;
  attempt.modelTrigger="OWNER_ADVANCE";
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_PENDING");
  assert.equal(f.read().outcomes[0].pendingDevelopmentOrigins.knownDrivers.attempts[0].spark,undefined);
  const bytes=f.raw();
  Object.assign(f.view,structuredClone(f.full));
  assert.equal((await f.inspect()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),bytes);
  f.view.developmentDrivers[0].modelTrigger="OWNER_ADVANCE";
  const bound=await f.inspect();
  assert.equal(bound.status,"DEVELOPMENT_BOUND");
  assert.deepEqual(bound.developmentDriverEvidence.attempts,f.view.developmentDrivers);
});

test("a different task revision, original owner or downstream checkpoint never repairs the pending record",async t=>{
  const f=fixture(t);
  delete f.view.developmentDrivers;
  assert.equal((await f.inspect()).status,"PENDING");
  const unchanged=f.raw(), state=f.read(), item=state.outcomes[0];
  assert.equal(collectOriginalDrivers(state,item,{...item.pendingDevelopmentOrigins.code,revisionHash:"e".repeat(64)},
    f.full,f.full.execution).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  const owner=f.session.user.id;f.session.user.id=randomUUID();
  await assert.rejects(f.inspect(),/原任务创建者/);
  f.session.user.id=owner;
  assert.equal(f.raw(),unchanged);
  item.actions.delivery={status:"SUBMITTING",key:randomUUID()};
  f.persist(state);
  const downstream=f.raw();
  await assert.rejects(f.inspect(),/采集模式/);
  assert.equal(f.raw(),downstream);
});

test("the legacy checkpoint stays frozen after a late origin appears",async t=>{
  const f=fixture(t,false);
  delete f.view.developmentDrivers;
  assert.equal((await f.inspect()).status,"DEVELOPMENT_BOUND");
  const original=f.raw();
  Object.assign(f.view,structuredClone(f.full));
  assert.equal((await f.reconcile()).developmentDriverEvidence,undefined);
  assert.equal(f.raw(),original);
  assert.equal(f.read().outcomes[0].developmentDriverEvidence,undefined);
});

test("later observations cannot be settled with an older task record",async t=>{
  const f=fixture(t);
  f.view.developmentDrivers[0].modelTrigger="UNRECORDED";
  assert.equal((await f.inspect()).status,"PENDING");
  f.view.execution.taskVersion+=2;
  assert.equal((await f.inspect()).status,"PENDING");
  const latest=f.raw();
  Object.assign(f.view,structuredClone(f.full));
  assert.equal((await f.reconcile()).reason,"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH");
  assert.equal(f.raw(),latest);
  f.view.execution.taskVersion+=2;
  assert.equal((await f.reconcile()).status,"DEVELOPMENT_BOUND");
});

test("an origin-required item cannot enter delivery without having bound its code and origins",async t=>{
  const f=fixture(t), state=f.read(), item=state.outcomes[0];
  item.phase="DELIVERY_PREPARATION";
  item.actions.delivery={status:"CONFIRMED",id:randomUUID(),key:randomUUID()};
  f.persist(state);
  const bytes=f.raw(), original={state,text:bytes};
  assert.throws(()=>readCloudV3Run(f.path),/来源采集/);
  assert.throws(()=>cloudV3CompletionReceipt(original,item,new Date().toISOString()),/来源采集/);
  assert.throws(()=>cloudV3FailureReceipt(original,item,{},new Date().toISOString()),/来源采集/);
  await assert.rejects(f.reconcile(),/采集模式/);
  assert.equal(f.raw(),bytes);
  assert.deepEqual(f.requests,[]);
});
