import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { normalizedServiceSourceRows, serviceHash } from "../src/v2/data-services.mjs";
import { validateDeliveryPackage, validationMatchesFamily } from "../src/v2/delivery.mjs";
import { validationFamilyForContext } from "../src/v2/context.mjs";
import { runConsumerAcceptance } from "./verify-service-consumer.mjs";

const fields = [
  ["client_id", "holding_market_value", "security_count"],
  ["client_id", "available_cash", "total_assets"],
];
const elapsed = start => Math.round(performance.now() - start);
const loopback = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/;

export function verifyComparisonBatch({ batch, sequence, release, bundle, expectedRows, family, events }) {
  assert.equal(batch.releaseId, release.id);
  assert.equal(batch.sequence, sequence);
  assert.equal(batch.packageId, bundle.id);
  assert.equal(batch.packageDigest, bundle.digest);
  assert.equal(batch.schedulerTriggered, true);
  assert.equal(batch.clockMode, "WALL_CLOCK_TIMER");
  assert.equal(batch.publicDeployed, false);
  assert.equal(batch.status, "SUCCEEDED");
  assert.equal(batch.engine, "Apache Spark");
  assert.equal(batch.engineVersion, "3.5.9");
  assert.notEqual(batch.testDouble, true);
  assert.equal(batch.mainSqlExecuted, true);
  assert.equal(batch.testSqlValidation?.passed, true);
  assert.deepEqual(batch.source, bundle.manifest.source);
  const hashes = Object.fromEntries(Object.entries(bundle.manifest.files).map(([name,file])=>[name,file.sha256]));
  assert.deepEqual(batch.fileHashes, hashes);
  assert.equal(batch.testSqlValidation.sqlHash, hashes["tests.sql"]);
  assert.ok(validationMatchesFamily(batch.validation, family));
  const rows = normalizedServiceSourceRows(batch.rows);
  assert.deepEqual(rows, normalizedServiceSourceRows(expectedRows));
  const matched = events.filter(event => event.releaseRunId === batch.id);
  assert.equal(matched.length, 1);
  const [event] = matched;
  assert.equal(event.type, "BATCH_SUCCEEDED");
  assert.equal(event.releaseId, release.id);
  assert.equal(event.packageDigest, bundle.digest);
  assert.ok(Date.parse(event.observedAt) >= Date.parse(batch.finishedAt));
  return { sequence, batchId:batch.id, eventId:event.id, rowCount:rows.length, resultDigest:serviceHash(rows),
    startedAt:batch.startedAt, finishedAt:batch.finishedAt, observedAt:event.observedAt };
}

async function observeTwoBatches(request, release) {
  const deadline = performance.now() + 180_000;
  do {
    const overview = await request("/monitoring/overview");
    const runs = overview.recentRuns.filter(run => run.releaseId === release.id);
    assert.ok(runs.every(run => ["SCHEDULED","RUNNING","SUCCEEDED"].includes(run.status)),
      "A scheduled comparison batch did not succeed");
    const events = overview.recentEvents.filter(event => event.releaseId === release.id);
    if (runs.length===2 && runs.every(run=>run.status==="SUCCEEDED") && events.length>=2) {
      assert.equal(overview.activeRelease.id, release.id);
      assert.equal(overview.activeRelease.health, "HEALTHY");
      return {runs:runs.toSorted((a,b)=>a.sequence-b.sequence), events};
    }
    await delay(250);
  } while (performance.now() < deadline);
  throw Error("LOCAL_COMPARISON_BATCH_TIMEOUT");
}

async function publishService(request, type, body) {
  const route = "/data-services/" + type.toLowerCase() + "s";
  const draft = await request(route, body, "CREATE_" + type);
  const path = route + "/" + draft.id;
  const {test} = await request(path + "/test", {}, "TEST_" + type);
  assert.equal(test.status, "PASSED");
  assert.equal(test.versionId, draft.currentVersion.id);
  const {service,version} = await request(path + "/publish", {configHash:test.configHash}, "PUBLISH_" + type);
  assert.equal(service.publishedVersionId, draft.currentVersion.id);
  assert.equal(version.id, test.versionId);
  assert.equal(version.configHash, test.configHash);
  return {id:service.id,slug:service.slug,versionId:version.id,version};
}

export async function verifyComparisonConsumption({request, origin, directory, batch, release, bundle, expectedRows}) {
  assert.ok(loopback.test(origin) && Number(new URL(origin).port)<=65535);
  assert.equal(batch.releaseId,release.id);
  assert.equal(batch.packageDigest,bundle.digest);
  const dapis = [];
  for (const [i,alias] of ["holdings","cash"].entries()) {
    const service = await publishService(request, "DAPI", {name:"虚构对照"+alias+batch.sequence,
      slug:"comparison-"+alias+"-"+batch.sequence, sourceReleaseRunId:batch.id, fields:fields[i],
      timeoutMs:3000, rateLimitPerMinute:12});
    assert.equal(service.version.sourceReleaseRunId, batch.id);
    assert.equal(service.version.sourceReleaseId, release.id);
    assert.equal(service.version.sourcePackageDigest, bundle.digest);
    assert.equal(service.version.snapshotHash, serviceHash(normalizedServiceSourceRows(expectedRows)));
    dapis.push({id:service.id,slug:service.slug,versionId:service.versionId,alias,fields:fields[i],granted:i===0});
  }
  const steps = dapis.map(({alias,id,versionId}) => ({alias,dapiId:id,dapiVersionId:versionId}));
  const combined = await publishService(request, "XAPI", {name:"虚构资产组合对照"+batch.sequence,
    slug:"comparison-assets-"+batch.sequence,steps,timeoutMs:3000,rateLimitPerMinute:6});
  assert.deepEqual(combined.version.steps, steps);
  const xapi = {id:combined.id,slug:combined.slug,versionId:combined.versionId};
  const grants = [dapis[0].id,xapi.id];
  const files = join(directory,"consumer-"+batch.sequence);
  await mkdir(files,{mode:0o700});
  const planFile=join(files,"plan.json"),tokenFile=join(files,"token"),reportFile=join(files,"report.json");
  const now=Date.now();
  // Both authoring routes use the same local-only HTTP consumer protocol. Native
  // development ownership is checked separately, without inventing a manual task.
  const plan={protocol:"SERVICE_CONSUMER_V1",authorized:true,testOnly:true,origin,approvedOrigin:origin,
    startedAt:new Date(now).toISOString(),deadline:new Date(now+120000).toISOString(),timeoutMs:5000,maxRequests:15,
    reportFile,expectedRows,dapis,xapi,ungranted:{type:"DAPI",slug:dapis[1].slug},rateLimit:{serviceId:xapi.id,perMinute:6}};
  await writeFile(planFile,JSON.stringify(plan),{flag:"wx",mode:0o600});
  const applicationRoute="/data-services/applications";
  const name="虚构对照调用方-"+randomUUID();
  let issued;
  try {
    issued=await request(applicationRoute,{name,serviceIds:grants,
      expectedVersionGrants:{[dapis[0].id]:dapis[0].versionId,[xapi.id]:xapi.versionId},ttlSeconds:240},"ISSUE_TEST_APPLICATION");
  } catch (error) {
    // A lost response can leave the local grant active even though no bearer arrived.
    const candidates=(await request(applicationRoute)).filter(app=>app.name===name);
    assert.ok(candidates.length<=1,"Ambiguous test application after issuance failure");
    const [existing]=candidates;
    if (existing && existing.status!=="REVOKED") {
      assert.deepEqual(existing.serviceIds,grants);
      const revoked=await request(applicationRoute+"/"+existing.id+"/revoke",{},"REVOKE_TEST_APPLICATION");
      assert.equal(revoked.id,existing.id);
      assert.equal(revoked.status,"REVOKED");
    }
    throw error;
  }
  const appId=issued.application.id;
  try {
    try {
      assert.deepEqual(issued.application.serviceIds,grants);
      assert.equal(issued.tokenShownOnce,true);
      await writeFile(tokenFile,issued.token,{flag:"wx",mode:0o600});
      await runConsumerAcceptance({planFile,tokenFile,execute:true});
    } finally {
      const revoked=await request("/data-services/applications/"+appId+"/revoke",{},"REVOKE_TEST_APPLICATION");
      assert.equal(revoked.id,appId);
      assert.equal(revoked.status,"REVOKED");
    }
    await runConsumerAcceptance({planFile,tokenFile,phase:"revoked",execute:true});
  } finally {
    await rm(tokenFile,{force:true});
  }
  const report=JSON.parse(await readFile(reportFile,"utf8"));
  assert.equal(report.requestCount,15);
  assert.deepEqual(report.phases,{consume:"PASSED",revoked:"PASSED"});
  return {applicationId:appId,revoked:true,versionIds:[...dapis.map(s=>s.versionId),xapi.versionId],
    consumerRequests:report.requestCount,successfulQueries:report.requests.filter(r=>r.statusCode===200).length,
    consumerReportDigest:serviceHash(report)};
}

export async function runComparisonDelivery({request,origin,directory,bundle,rehearsal,finalRun,expectedRows,context,sourceKind,taskId,start}) {
  assert.ok(loopback.test(origin) && Number(new URL(origin).port)<=65535);
  assert.ok(Number.isFinite(start) && start<=performance.now());
  const status=await request("/status");
  assert.equal(status.mode,"LOCAL_DEVELOPMENT");
  assert.equal(status.agentDevelopment.publishAvailable,true);
  assert.equal(status.spark.isolation,"LOCAL_PROCESS");
  const family=validationFamilyForContext(context.id);
  const plan=validateDeliveryPackage(bundle,bundle.digest);
  assert.ok(["AGENT","MANUAL"].includes(sourceKind));
  assert.equal(plan.source.contextId,context.id);
  assert.equal(plan.source.runId,finalRun.id);
  assert.equal(plan.source.revisionId,finalRun.revisionId);
  assert.equal(plan.source.sqlHash,finalRun.revisionHash);
  if (sourceKind==="AGENT") {
    assert.ok(taskId && finalRun.agentTaskId===taskId);
    const task=await request("/agent/tasks/"+taskId);
    assert.equal(task.status,"SUCCEEDED");
    assert.equal(task.attempts.at(-1)?.runId,finalRun.id);
  } else {
    assert.equal(finalRun.agentTaskId,undefined);
    assert.equal((await request("/revisions/"+finalRun.revisionId)).source,"MANUAL");
  }
  assert.equal(rehearsal.packageId,bundle.id);
  assert.equal(rehearsal.packageDigest,bundle.digest);
  assert.equal(rehearsal.status,"SUCCEEDED");
  assert.ok(validationMatchesFamily(rehearsal.validation,family));
  assert.equal(rehearsal.testSqlValidation?.passed,true);
  const base="/delivery/packages/"+bundle.id;
  const review=await request(base+"/review",{packageDigest:bundle.digest,verificationId:rehearsal.id,
    reviewNote:"相同验收任务的本机虚构测试审阅。",attestations:{code:true,assertions:true,deliveryFiles:true,localScope:true}},"REVIEW_EXACT_PACKAGE");
  assert.equal(review.status,"REVIEWED");
  assert.equal(review.verificationId,rehearsal.id);
  assert.equal(review.packageDigest,bundle.digest);
  const milestones={reviewRecordedMs:elapsed(start)};
  const approval=await request(base+"/approve",{packageDigest:bundle.digest,reviewId:review.id},"APPROVE_EXACT_PACKAGE");
  assert.equal(approval.reviewId,review.id);
  assert.equal(approval.rehearsalId,rehearsal.id);
  assert.equal(approval.packageDigest,bundle.digest);
  milestones.approvalRecordedMs=elapsed(start);
  const release=await request("/releases",{approvalId:approval.id,triggerAfterSeconds:1,intervalSeconds:2,runCount:2},"RELEASE_TWO_BATCHES");
  assert.equal(release.approvalId,approval.id);
  assert.equal(release.packageId,bundle.id);
  assert.equal(release.packageDigest,bundle.digest);
  assert.equal(release.sourceRevisionId,finalRun.revisionId);
  assert.equal(release.sourceCodeHash,finalRun.revisionHash);
  milestones.publishedMs=elapsed(start);
  const {runs,events}=await observeTwoBatches(request,release);
  assert.notEqual(runs[0].id,runs[1].id);
  const batches=runs.map((batch,i)=>verifyComparisonBatch({batch,sequence:i+1,release,bundle,expectedRows,family,events}));
  milestones.monitoringVerifiedMs=elapsed(start);
  for (const [i,batch] of runs.entries()) {
    Object.assign(batches[i],await verifyComparisonConsumption({request,origin,directory,batch,release,bundle,expectedRows}));
    batches[i].consumptionVerifiedMs=elapsed(start);
  }
  milestones.consumptionVerifiedMs=batches.at(-1).consumptionVerifiedMs;
  return {scope:"LOCAL_FICTIONAL_TIMED_RELEASE_AND_CONSUMPTION",sourceKind,syntheticReview:true,approvals:1,
    reviewId:review.id,approvalId:approval.id,releaseId:release.id,packageDigest:bundle.digest,
    revisionId:finalRun.revisionId,developmentRunId:finalRun.id,batches,milestones,
    consumerRequests:batches.reduce((sum,batch)=>sum+batch.consumerRequests,0)};
}

// Compare results and work counts from the same two independent projects.
// The time origin is local to each path; subtract durations, never wall-clock timestamps.
export function summarizePairedLifecycle(manual, agent) {
  assert.equal(manual.path, "MANUAL");
  assert.ok(["AGENT_FIXTURE","AGENT_LIVE"].includes(agent.path));
  for (const [path,kind] of [[manual,"MANUAL"],[agent,"AGENT"]]) {
    assert.equal(path.status,"SUCCEEDED");
    assert.equal(path.delivery.sourceKind,kind);
    assert.deepEqual(path.delivery.batches.map(batch=>batch.sequence),[1,2]);
    for (const key of ["batchId","eventId","applicationId"]) {
      const ids=path.delivery.batches.map(batch=>batch[key]);
      assert.ok(ids.every(id=>typeof id==="string" && id.length>0) && new Set(ids).size===2);
    }
    assert.ok(path.delivery.batches.every(batch=>batch.revoked===true && batch.rowCount>0 &&
      /^[a-f0-9]{64}$/.test(batch.resultDigest) && batch.consumerRequests>0 && batch.successfulQueries>0));
    const times=[path.firstCorrectMs,path.rehearsalReadyMs,...["reviewRecordedMs","approvalRecordedMs","publishedMs",
      "monitoringVerifiedMs","consumptionVerifiedMs"].map(key=>path.delivery.milestones[key]),path.fullElapsedMs];
    assert.ok(times.every((n,i)=>Number.isSafeInteger(n) && n>=0 && (!i||n>=times[i-1])));
    assert.equal(path.operatorEvents.length,path.actions.length);
    assert.deepEqual(path.operatorEvents.map(event=>event.action),path.actions);
    assert.ok(path.operatorEvents.every((event,i)=>event.httpStatus>=200 && event.httpStatus<300 &&
      Number.isSafeInteger(event.submittedMs) && Number.isSafeInteger(event.receivedMs) &&
      event.submittedMs >= (i?path.operatorEvents[i-1].receivedMs:0) &&
      event.receivedMs >= event.submittedMs && event.receivedMs <= path.fullElapsedMs));
    assert.ok(Number.isInteger(path.developmentActionCount) && path.developmentActionCount<=path.actions.length &&
      path.developmentActionCount>0);
  }
  for(const key of ["contextId","contractId","inputDigest","rowsDigest"]) {
    assert.ok(manual.source[key]);
    assert.equal(manual.source[key],agent.source[key]);
  }
  assert.notEqual(manual.delivery.releaseId,agent.delivery.releaseId);
  const batchResults=path=>path.delivery.batches.map(({sequence,rowCount,resultDigest,consumerRequests,successfulQueries})=>
    ({sequence,rowCount,resultDigest,consumerRequests,successfulQueries}));
  assert.deepEqual(batchResults(manual),batchResults(agent));
  const downstream=path=>path.actions.slice(path.developmentActionCount);
  assert.deepEqual(downstream(manual),downstream(agent));
  return {
    elapsedMsAgentMinusManual:agent.fullElapsedMs-manual.fullElapsedMs,
    scriptedSubmissionsSaved:manual.actions.length-agent.actions.length,
    developmentSubmissionsSaved:manual.developmentActionCount-agent.developmentActionCount,
    commonDownstreamSubmissions:downstream(manual).length,
    humanAuthoringAndReviewTimeMeasured:false,
  };
}
