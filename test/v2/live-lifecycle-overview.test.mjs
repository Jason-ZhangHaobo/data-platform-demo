import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {get} from "node:http";
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createV2Server} from "../../src/v2/server.mjs";
import {MetadataStore} from "../../src/v2/store.mjs";
import {
  advanceLiveLifecycleCase, currentLiveLifecycleContract, legacyLiveLifecycleContract,
  liveCaseCheckpoint, liveLifecyclePlan,
} from "../../src/v2/live-lifecycle-evaluation.mjs";
import {liveLifecycleOverview} from "../../src/v2/live-lifecycle-overview.mjs";
import {createLiveLifecycleFixture} from "./fixtures/live-lifecycle-case.mjs";
import {prepareCloudV3Start} from "../../scripts/start-cloud-v3-case.mjs";
import {comparePublicationHistoryFile} from "../../src/v2/publication-history-file.mjs";

const v3 = currentLiveLifecycleContract.id;
const rootFor = t => {
  const path = mkdtempSync(join(tmpdir(), "shuduo-live-overview-"));
  t.after(() => rmSync(path, {recursive:true, force:true}));
  return path;
};
function save(root, state) {
  const directory = join(root, ".v2-artifacts", "live-lifecycle", state.evaluationRunId);
  mkdirSync(directory, {recursive:true, mode:0o700});
  const path = join(directory, "checkpoint.json");
  writeFileSync(path, JSON.stringify(state), {mode:0o600});
  return path;
}
function runState({id=randomUUID(), contractId=v3, limit=1, startedAt="2026-09-15T00:00:00.000Z", origin="http://127.0.0.1:3100", outcomes=[]}={}) {
  const plan = liveLifecyclePlan(limit, {contractId});
  return {evaluationRunId:id, contract:plan.contract, caseSetDigest:plan.caseSetDigest, caseLimit:limit, startedAt, origin, outcomes};
}
test("overview shows all frozen v3 cases even if only legacy records exist", t => {
  const root = rootFor(t);
  const empty = liveLifecycleOverview(root);
  assert.deepEqual(readdirSync(root), []);
  assert.equal(empty.cases.length, 20);
  assert(empty.cases.every(row => row.expectation.scope === "REGISTERED_FIXTURE" && row.expectation.rows.length >= 2));
  const holdings = empty.cases.find(row => row.caseId === "v3-fresh--holdings-t1");
  assert.deepEqual(holdings.expectation.rows[0], {
    clientId:"CLIENT-001", holdingMarketValue:"1500.00", availableCash:"300.00", totalAssets:"1800.00", securityCount:2,
  });
  const derived = empty.cases.find(row => row.sourceCaseId === holdings.caseId);
  assert.equal(derived.sourceStatus, "NOT_RUN");
  assert.equal(derived.expectation.businessDate, "2026-09-10");
  assert.equal(derived.expectation.rows[0].totalAssets, "1300.00");
  assert.match(derived.expectation.definition, /不等于客户全资产/);
  const path = save(root, runState({contractId:legacyLiveLifecycleContract.id}));
  const original = readFileSync(path, "utf8");
  const overview = liveLifecycleOverview(root);
  assert.equal(overview.cases.length, 20);
  assert.equal(overview.cases.filter(row => row.kind === "DERIVED").length, 10);
  assert(overview.cases.every(row => row.status === "NOT_RUN"));
  assert.equal(overview.selectedId, null);
  assert.equal(overview.legacyCount, 1);
  assert.equal(overview.verifiedCaseCount, 0);
  assert.equal(overview.autonomousCompletionRate, null);
  assert.equal(overview.measurementStatus, empty.measurementStatus);
  assert.equal(readFileSync(path, "utf8"), original);
});

test("HTTP overview preserves waiting stages and binds navigation to one original v3 run", async t => {
  const root = rootFor(t);
  const store = new MetadataStore(":memory:");
  const app = createV2Server({root, store, env:{V2_LOCAL_DEVELOPMENT:"true", V2_RELEASE_SCHEDULER_MODE:"DISABLED"}});
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    app.releaseScheduler.shutdown();app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));store.close();
  });
  const origin = "http://127.0.0.1:" + app.server.address().port;
  const older = runState({origin, limit:4});
  const {selectedCases:[definition, reviewCase, monitorCase, unknownCase]} = liveLifecyclePlan(4,{contractId:v3});
  const fixture = createLiveLifecycleFixture({definition, contractId:v3, evaluationRunId:older.evaluationRunId});
  delete fixture.adapter.testDouble;
  const options = {maxPolls:2, pause:async()=>{}};
  const review = await advanceLiveLifecycleCase(definition, fixture.checkpoint, fixture.adapter, options);
  fixture.reviewNow();
  const waiting = await advanceLiveLifecycleCase(definition, review, fixture.adapter, options);
  assert.equal(waiting.status, "AWAITING_CONSUMPTION");
  function pending(item, status, phase, unknown=false) {
    const taskId = randomUUID();
    return {...liveCaseCheckpoint(item, older.startedAt, older.caseSetDigest, {contractId:v3, evaluationRunId:older.evaluationRunId}),
      status, phase, taskId, actions:{agent:{id:taskId, status:unknown?"SUBMITTING":"CONFIRMED"}}};
  }
  older.outcomes = [
    waiting, pending(reviewCase, "AWAITING_ENGINEER_REVIEW", "ENGINEER_REVIEW_AND_PUBLICATION"),
    pending(monitorCase, "AWAITING_MONITORING", "POST_RELEASE_MONITORING"),
    pending(unknownCase, "PAUSED", "CODE_AND_DEBUG", true),
  ];
  older.outcomes[0].expectation = {scope:"STORED_EXECUTION", rows:[{totalAssets:"999999.00"}]};
  older.privateField = "EXAMPLE_NEVER_RETURN_CHECKPOINT_CONTENT";
  const path = save(root, older), before = readFileSync(path, "utf8");
  const latest = runState({origin, startedAt:"2026-09-16T00:00:00.000Z"});
  save(root, latest);
  const url = origin + "/api/v2/evaluations/live-lifecycle/overview";
  const response = await fetch(url);
  assert.equal(response.status, 200);
  const current = await response.json();
  assert.equal(current.selectedId, latest.evaluationRunId);
  assert.equal(current.cases[0].status, "NOT_RUN");
  assert.equal(current.invitedCloud,undefined);
  const selected = await (await fetch(url + "?run_id=" + older.evaluationRunId)).json();
  assert.equal(selected.selectedId, older.evaluationRunId);
  assert.deepEqual(selected.cases.slice(0,5).map(row => row.status), [
    "AWAITING_CONSUMPTION","AWAITING_ENGINEER_REVIEW","AWAITING_MONITORING","SUBMISSION_UNKNOWN","OUTSIDE_RUN",
  ]);
  const [row,,,unknown] = selected.cases;
  const dependent = selected.cases.find(item => item.sourceCaseId === row.caseId);
  assert.equal(dependent.status, "OUTSIDE_RUN");
  assert.equal(dependent.sourceStatus, "AWAITING_CONSUMPTION");
  assert.equal(row.expectation.scope, "REGISTERED_FIXTURE");
  assert.equal(row.expectation.rows[0].totalAssets, "1800.00");
  assert.equal(row.expectation.tables, undefined);
  assert(!JSON.stringify(selected).includes("999999.00"));
  assert.equal(row.taskUrl, origin + "/v2/?module=agent-center&task=" + fixture.task.id);
  const service = new URL(row.servicesUrl);
  assert.equal(service.searchParams.get("source_release"), fixture.release.id);
  assert.equal(service.searchParams.get("source_package"), fixture.bundle.digest);
  assert.equal(service.searchParams.get("source_revision"), fixture.revision.id);
  assert.equal(unknown.taskUrl, undefined);
  assert(!JSON.stringify(selected).includes(older.privateField));
  assert.equal(readFileSync(path, "utf8"), before);
  assert.deepEqual(readdirSync(join(root, ".v2-artifacts", "live-lifecycle", older.evaluationRunId)), ["checkpoint.json"]);
  assert.equal((await fetch(url + "?run_id=" + randomUUID())).status, 404);
  assert.equal((await fetch(url + "?run_id=../../other")).status, 422);
  const reboundStatus = await new Promise((resolve, reject) => {
    get(url, {headers:{host:"rebound.invalid"}}, response => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject);
  });
  assert.equal(reboundStatus, 403);

  fixture.consumeNow();
  const complete = await advanceLiveLifecycleCase(definition, waiting, fixture.adapter, options);
  assert.equal(complete.status, "SUCCEEDED");
  older.outcomes[0] = complete;
  save(root, older);
  const verified = liveLifecycleOverview(root, older.evaluationRunId);
  assert.equal(verified.verifiedCaseCount, 1);
  assert.equal(verified.cases.find(item => item.caseId === dependent.caseId).sourceStatus, "RECORDED_PASS");
  older.outcomes[0].actions.agent.status = "UNKNOWN";
  save(root, older);
  const conflicted = liveLifecycleOverview(root, older.evaluationRunId);
  assert.equal(conflicted.verifiedCaseCount, 0);
  assert.equal(conflicted.cases[0].status, "SUBMISSION_UNKNOWN");
  assert.equal(conflicted.cases[0].taskUrl, undefined);
  assert.equal(conflicted.cases.find(item => item.caseId === dependent.caseId).sourceStatus, "SUBMISSION_UNKNOWN");
});

test("an unavailable offline invited-cloud receipt does not change local counts or escape the loopback workspace",async t=>{
  const root=rootFor(t), store=new MetadataStore(":memory:"), manifest=join(root,"test-manifest.json");
  writeFileSync(manifest,JSON.stringify({checkpoint:join(root,"missing-receipt.json")}),{mode:0o600});
  const env={V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:"DISABLED",V2_INVITED_CLOUD_EVALUATION_MANIFEST:manifest};
  const app=createV2Server({root,store,env});
  await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{
    app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));store.close();
  });
  const url=`http://127.0.0.1:${app.server.address().port}/api/v2/evaluations/live-lifecycle/overview`;
  const local=await fetch(url);
  assert.equal(local.headers.get("cache-control"),"no-store");
  const overview=await local.json();
  assert.equal(overview.verifiedCaseCount,0);
  assert.equal(overview.caseCount,20);
  assert.deepEqual(overview.invitedCloud,{status:"UNCONFIRMED"});
  assert.equal(JSON.stringify(overview).includes(manifest),false);
  const attempted=await fetch(url,{headers:{Cookie:"shuduo_session=expired-test-session"}});
  assert.equal((await attempted.json()).invitedCloud,undefined);
  const outside=await new Promise((resolve,reject)=>{
    get(url,{headers:{host:"public.example"}},response=>{response.resume();resolve(response.statusCode);}).on("error",reject);
  });
  assert.equal(outside,403);
});

test("the loopback attachment check compares only the current original publication and leaves scoring unchanged",async t=>{
  const root=rootFor(t),store=new MetadataStore(":memory:"),checkpoint=join(root,"pending.json"),manifest=join(root,"manifest.json");
  prepareCloudV3Start(checkpoint,{baseUrl:"https://fictional.example/api/v2",projectId:"fixture-project"},"a".repeat(40));
  const saved=JSON.parse(readFileSync(checkpoint,"utf8")),[item]=saved.outcomes;
  const taskId=randomUUID(),revisionId=randomUUID(),runId=randomUUID(),packageId=randomUUID(),verificationId=randomUUID();
  const release={id:randomUUID(),scope:"PRIVATE_CLOUD_TEST",sourceKind:"AGENT",sourceAgentTaskId:taskId,
    sourceRevisionId:revisionId,sourceRunId:runId,sourceCodeHash:"b".repeat(64),packageId,verificationId,
    packageDigest:"c".repeat(64),reviewDigest:"d".repeat(64),status:"COMPLETED_CLOUD_TEST",health:"HEALTHY",runCount:2};
  const batches=[randomUUID(),randomUUID()],clock=offset=>new Date(Date.parse(saved.startedAt)+offset*1000).toISOString();
  Object.assign(item,{taskId,phase:"DELIVERY_PREPARATION",code:{revisionId,runId,revisionHash:release.sourceCodeHash},
    rehearsal:{id:verificationId,status:"SUCCEEDED"},actions:{agent:{...item.actions.agent,id:taskId,status:"CONFIRMED"},
      delivery:{id:randomUUID(),packageId,packageDigest:release.packageDigest,status:"CONFIRMED"},
      publication:{id:release.id,batchIds:batches,verificationId,sourceRunId:runId,packageId,packageDigest:release.packageDigest,
        reviewDigest:release.reviewDigest,status:"CONFIRMED"}}});
  writeFileSync(checkpoint,JSON.stringify(saved),{mode:0o600});
  writeFileSync(manifest,JSON.stringify({checkpoint}),{mode:0o600});
  const ready={readMode:"SAVED_HISTORY",release,monitoringVerified:true,alerts:[],
    runs:batches.map((id,index)=>({id,releaseId:release.id,sourceAgentTaskId:taskId,sourceKind:"AGENT",sourceRunId:runId,
      packageId,packageDigest:release.packageDigest,reviewDigest:release.reviewDigest,sequence:index+1,status:"SUCCEEDED",schedulerTriggered:true,
      engine:"Apache Spark",mainSqlExecuted:true,testSqlValidation:{passed:true},validation:{passed:true},
      triggeredAt:clock(index*10+1),finishedAt:clock(index*10+2)})),
    events:batches.map((releaseRunId,index)=>({id:randomUUID(),type:"BATCH_SUCCEEDED",status:"SUCCEEDED",releaseId:release.id,
      releaseRunId,packageDigest:release.packageDigest,observedAt:clock(index*10+3)}))};
  const attachment=JSON.stringify(ready),attachmentPath=join(root,"attachment.json");
  writeFileSync(attachmentPath,attachment,{mode:0o600});
  const before=readFileSync(checkpoint,"utf8");
  const app=createV2Server({root,store,env:{V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:"DISABLED",
    V2_INVITED_CLOUD_EVALUATION_MANIFEST:manifest},runner:()=>assert.fail("local attachment checks do not execute Spark")});
  await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
  t.after(async()=>{app.dispose();app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));store.close();});
  const origin=`http://127.0.0.1:${app.server.address().port}`, evaluation=origin+"/api/v2/evaluations/live-lifecycle";
  const overview=async()=>(await (await fetch(evaluation+"/overview")).json()).invitedCloud;
  const score=await overview();
  assert.equal(score.verifiedCaseCount,0);
  assert.deepEqual(score.publicationAttachmentCheck,{caseId:item.caseId,maxBytes:65536});
  const check=(body,headers={})=>fetch(evaluation+"/check-publication-attachment",{method:"POST",
    headers:{Origin:origin,"x-shuduo-client":"workbench","Content-Type":"application/json",...headers},body:JSON.stringify(body)});
  const picked={caseId:item.caseId,attachment},response=await check(picked);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const inspected=await response.json(),cli=comparePublicationHistoryFile(checkpoint,attachmentPath);
  assert.deepEqual(inspected,{caseId:item.caseId,evidenceScope:"OFFLINE_PUBLICATION_COMPARISON",monitoring:cli.monitoring,
    batches:cli.batches.map(batch=>({...batch,consumption:{status:"NOT_RECORDED"}})),openAlerts:0,authenticatedReadbackRequired:true});
  assert.equal(inspected.monitoring,"MATCHED");
  for(const id of [release.id,taskId,runId,packageId,manifest,cli.attachmentSha256])
    assert.equal(JSON.stringify(inspected).includes(id),false);
  const swapped=structuredClone(ready);
  swapped.runs[0].sequence=2;swapped.runs[1].sequence=1;
  assert.equal((await check({...picked,attachment:JSON.stringify(swapped)})).status,422);
  const foreign=structuredClone(ready);
  foreign.release.id=randomUUID();
  assert.equal((await check({...picked,attachment:JSON.stringify(foreign)})).status,422);
  const unconfirmed=structuredClone(ready);
  unconfirmed.release.status="ACTIVE_CLOUD_TEST";unconfirmed.monitoringVerified=false;
  unconfirmed.runs[1].status="SCHEDULED";unconfirmed.runs[1].schedulerTriggered=false;unconfirmed.events.pop();
  const pending=await (await check({...picked,attachment:JSON.stringify(unconfirmed)})).json();
  assert.equal(pending.monitoring,"UNCONFIRMED");
  assert.equal(pending.batches[1].status,"SCHEDULED");
  assert.equal((await check({...picked,attachment:"{"})).status,422);
  assert.equal((await check({...picked,attachment:" ".repeat(65537)})).status,413);
  assert.equal((await check({...picked,caseId:"v3-fresh--cash-change"})).status,409);
  assert.equal((await check(picked,{Origin:"http://localhost:5173"})).status,403);
  assert.equal((await check(picked,{Cookie:"shuduo_session=expired-test-session"})).status,403);
  assert.equal((await check(picked,{Authorization:"Bearer fictional-only"})).status,403);
  assert.deepEqual(await overview(),score);
  assert.equal(readFileSync(checkpoint,"utf8"),before);
  assert.deepEqual(readdirSync(root).sort(),[".v2-artifacts","attachment.json","manifest.json","pending.json"]);
});

test("reported success with synthetic or incomplete evidence never becomes a recorded pass", t => {
  const root = rootFor(t), state = runState();
  const {selectedCases:[definition]} = liveLifecyclePlan(1,{contractId:v3});
  const outcome = liveCaseCheckpoint(definition,state.startedAt,state.caseSetDigest,{contractId:v3,evaluationRunId:state.evaluationRunId});
  state.outcomes = [{...outcome, status:"SUCCEEDED", phase:"COMPLETE", testDouble:true}];
  save(root, state);
  const simulated = liveLifecycleOverview(root);
  assert.equal(simulated.cases[0].status, "TEST_HARNESS");
  assert.equal(simulated.cases.find(item => item.sourceCaseId === definition.id).sourceStatus, "TEST_HARNESS");
  delete state.outcomes[0].testDouble;
  save(root, state);
  const current = liveLifecycleOverview(root);
  assert.equal(current.verifiedCaseCount, 0);
  assert.equal(current.cases[0].status, "UNCONFIRMED");
  state.outcomes[0].evaluationRunId = randomUUID();
  save(root, state);
  assert.throws(() => liveLifecycleOverview(root, state.evaluationRunId), {status:404});
  assert.equal(liveLifecycleOverview(root).unreadableCount, 1);
  const alias = join(root, ".v2-artifacts", "live-lifecycle", randomUUID());
  symlinkSync(join(root, ".v2-artifacts", "live-lifecycle", state.evaluationRunId), alias);
  assert.equal(liveLifecycleOverview(root).unreadableCount, 2);
});
