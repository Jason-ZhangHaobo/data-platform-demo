import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readCustomerAssetAnalysis } from "../src/v2/customer-asset-analysis-client.mjs";
import { readNativeSyncPublication, submitNativeSyncPublication } from "../src/v2/native-sync-publication-client.mjs";
import { readNativeSyncReview } from "../src/v2/native-sync-review-client.mjs";
import { readPackageInputCheck } from "../src/v2/package-input-check-client.mjs";
import { readPublishedReportEvidence, readPublishedReportResult, submitPublishedReport } from "../src/v2/published-report-client.mjs";
import { V2Client } from "../src/v2/client.mjs";
import { customerAnalysisCsv } from "../web/src/customer-analysis-csv.ts";
import { verifyMysqlReleaseServices } from "./accept-mysql-release-services.mjs";
import { openMysqlColdControlPlane } from "./accept-mysql-lifecycle-restart.mjs";

const fixtureFile = fileURLToPath(import.meta.url);

export async function verifyStoppedSyncReport({ client, api, base, args, analysis }) {
  const { releaseId, packageDigest, batchId } = args.source;
  const services = await api("/data-services/dapis",200);
  const service = services.find(item=>item.publishedVersion?.sourceEvidence?.sourceReleaseRunId===batchId);
  assert.ok(service);
  const { application,token } = await api("/data-services/applications",201,{
    name:"虚构停止发布回看验收",serviceIds:[service.id],ttlSeconds:300,
  },randomUUID());
  const invoke = () => fetch(base+"/open/dapis/"+service.slug,
    {headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
  try {
    const positive = await invoke();
    assert.equal(positive.status,200);
    const called = await positive.json();
    assert.equal(called.service.versionId,service.publishedVersion.id);
    const before = await readPublishedReportEvidence(client,args);
    assert.ok(before.calls.some(call=>call.callId===called.callId));
    const cancelled = await api("/releases/"+releaseId+"/cancel",200,{packageDigest},randomUUID());
    assert.equal(cancelled.status,"CANCELLED");
    assert.equal(cancelled.health,"STOPPED");
    assert.deepEqual(await readCustomerAssetAnalysis(client,{requestId:args.requestId,source:args.source}),analysis);
    assert.deepEqual(await readPublishedReportEvidence(client,args),before);
    const refused = await invoke();
    assert.equal(refused.status,409);
    assert.equal((await refused.json()).code,"SYNC_SERVICE_SOURCE_UNCONFIRMED");
    const requestId = randomUUID();
    const newReport = await api("/reports/published",409,{name:args.name,source:args.source},requestId);
    assert.equal(newReport.code,"SYNC_SERVICE_SOURCE_UNCONFIRMED");
    const batches = (await api("/release/runs",200)).filter(batch=>batch.releaseId===releaseId);
    assert.equal(batches.length,2);
    assert.ok(batches.every(batch=>batch.status==="SUCCEEDED"));
    return { stoppedSyncReportRetained:true,historyCallsVerified:before.calls.length,newReportBlocked:true,
      liveDapiBlocked:true,extraSparkBatches:0 };
  } finally {
    await api("/data-services/applications/"+application.id+"/revoke",200,{},randomUUID());
  }
}

async function verifyMirrorLifecycleOffline({root, releaseId, packageItem, lineages, developmentRequestId}) {
  const directory = await mkdtemp(join(root, "mysql-mirror-offline-"));
  try {
    const save = async (name, value) => {
      const path = join(directory, name);
      await writeFile(path, JSON.stringify(value), {mode:0o600, flag:"wx"});
      return path;
    };
    const {manifest, files, digest} = packageItem;
    const bundlePath = await save("package.json", {manifest, files, digest});
    const lineagePaths = await Promise.all(lineages.map((lineage, index) => save(`lineage-${index + 1}.json`,lineage)));
    const {stdout} = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL("./verify-saved-sync-sql-lifecycle.mjs", import.meta.url)),
      "--metadata", join(root, ".data/v2-platform.sqlite"),
      "--business-snapshots", join(root, ".data/v2-business-services.sqlite"),
      "--report-snapshots", join(root, ".data/v2-reports.sqlite"),
      "--landing-snapshots", join(root, ".data/v2-landing.sqlite"),
      "--package-file", bundlePath, "--package-digest", digest, "--release-id", releaseId,
      "--agent-request-id", developmentRequestId,
      ...lineagePaths.flatMap(path=>["--lineage",path]),
    ], {env:{}, timeout: 15000});
    const result = JSON.parse(stdout);
    assert.equal(result.status,"VERIFIED");
    assert.equal(result.input.proof.scope,"RETAINED_MYSQL_MIRROR_SNAPSHOT");
    assert.equal(result.input.rows,0);
    assert.equal(result.rehearsal.fileCount,8);
    assert.deepEqual(result.publication.batches.map(batch=>batch.batchId),lineages.map(lineage=>lineage.source.batchId));
    for (const batch of result.publication.batches) {
      assert.deepEqual(batch.consumption.map(service=>[service.type,service.status,service.pages.length]),
        [["DAPI","REVOKED",2],["XAPI","REVOKED",2]]);
      assert.equal(batch.columnFields.length,5);
    }
    assert.equal(result.provenance.newSparkRuns,0);
    assert.equal(result.provenance.newModelCalls,0);
    return true;
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
}

export async function verifyMysqlSnapshotPublication({root, taskId, delivery, expectedRows, expectedTotal, mirrorSource}) {
  const mirror = Boolean(mirrorSource);
  const name = mirror ? "虚构清仓镜像客户资产报告" : "虚构增量客户资产报告";
  // Only the disposable stores and an installed Spark runtime are needed after
  // preparation. The new process has no upstream or model credentials.
  const child = fork(fixtureFile, [root], { execArgv: [], env:{
    JAVA_HOME:process.env.JAVA_HOME ?? join(process.cwd(), ".runtime", "java", "Contents", "Home"),
    V2_PYTHON:process.env.V2_PYTHON ?? join(process.cwd(), ".runtime", "python", "bin", "python"),
  }, stdio:["ignore","ignore","inherit","ipc"] });
  const exited = once(child,"exit");
  let cold, originalStopped = false, controlPlaneRestarts = 0;
  const stopOriginal = async () => {
    if (!originalStopped) {
      child.kill();
      await exited;
      originalStopped = true;
    }
  };
  const verifyColdActivity = async runtime => {
    const {sparkStarts, modelStarts} = await runtime.activity();
    assert.equal(sparkStarts, 0);
    assert.equal(modelStarts, 0);
  };
  try {
    const [{ port, pid }] = await once(child, "message", { signal: AbortSignal.timeout(15000) });
    assert.ok(Number.isInteger(port) && port > 0 && pid === child.pid && pid !== process.pid);
    const base = "http://127.0.0.1:" + port + "/api/v2", client = new V2Client({baseUrl:base});
    const api = async (path,status,body,key) => {
      const response = await fetch(base+path, { method: body === undefined ? "GET" : "POST",
        headers:{"Content-Type":"application/json","X-Shuduo-Client":"cli","Connection":"close", ...(key && {"Idempotency-Key":key})},
        body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000) });
      const value = await response.json();
      assert.equal(response.status,status,String(value.code ?? path));
      return value;
    };
    const {id:deliveryId,packageId,packageDigest,verificationId} = delivery;
    const binding = {taskId,deliveryId,packageId,packageDigest,verificationId};
    const archive = await readPackageInputCheck(client,{packageId,packageDigest});
    if (mirror) {
      assert.equal(archive.input.proof.scope,"RETAINED_MYSQL_MIRROR_SNAPSHOT");
      assert.equal(archive.input.proof.targetTable,mirrorSource.targetTable);
      assert.equal(archive.input.proof.landingReceiptHash,mirrorSource.landingReceiptHash);
      assert.equal(archive.input.syncRunId,mirrorSource.runId);
      assert.equal(archive.input.rows,0);
    } else {
      assert.equal(archive.input.proof.scope,"RETAINED_MYSQL_UPSERT_SNAPSHOT");
      assert.equal(archive.input.proof.retainedRows,1);
    }
    const preflight = await readNativeSyncReview(client,binding);
    assert.equal(preflight.review.status,"NEEDS_REVIEW");
    const review = await api("/delivery/packages/"+packageId+"/review",201,{
      packageDigest,verificationId,syncRehearsalDigest:preflight.evidence.syncRehearsalDigest,
      reviewNote:"隔离验收核对原同步快照、Spark 断言与部署文件。",
      attestations:{code:true,assertions:true,deliveryFiles:true,localScope:true},
    },randomUUID());
    const approval = {...binding,requestId:randomUUID(),reviewId:review.id,syncRehearsalDigest:preflight.evidence.syncRehearsalDigest};
    const published = await submitNativeSyncPublication(client,approval,{confirm:true});
    assert.equal(published.phase,"RELEASED");
    const {releaseId}=published.monitor, batchIds=published.monitor.runs.map(batch=>batch.id);
    assert.equal(new Set(batchIds).size,2);
    const deadline = Date.now()+160000;
    let monitor = published.monitor;
    while(!monitor.completed && Date.now()<deadline){
      assert.ok(monitor.runs.every(batch=>["SCHEDULED","RUNNING","SUCCEEDED"].includes(batch.status)));
      await delay(1000);
      monitor = (await readNativeSyncPublication(client,approval)).monitor;
    }
    assert.equal(monitor.completed,true);
    assert.equal(monitor.releaseId,releaseId);
    assert.equal(monitor.monitorEventCount,2);
    assert.equal(monitor.openAlertCount,0);
    assert.deepEqual(monitor.runs.map(batch=>batch.id),batchIds);
    for (const batchId of batchIds) {
      const batch = await api("/release/runs/"+batchId,200);
      assert.equal(batch.packageDigest,packageDigest);
      assert.equal(batch.snapshotHash,archive.input.snapshotHash);
      assert.equal(batch.clockMode,"WALL_CLOCK_TIMER");
      assert.equal(batch.schedulerTriggered,true);
      assert.equal(batch.engine,"Apache Spark");
      assert.equal(batch.engineVersion,"3.5.9");
      assert.equal(batch.testSqlValidation.passed,true);
      assert.equal(batch.mainSqlExecuted,true);
      assert.notEqual(batch.testDouble,true);
      assert.ok(batch.validation.regressions.length===5 && batch.validation.regressions.every(item=>item.passed));
      assert.deepEqual(batch.rows,expectedRows);
    }

    const restartCustomerScope = async () => {
      const previousPid = cold?.pid ?? pid;
      if (cold) {
        await verifyColdActivity(cold);
        await cold.stop();
      } else await stopOriginal();
      cold = await openMysqlColdControlPlane(root,port);
      assert.notEqual(cold.pid,previousPid);
      controlPlaneRestarts++;
    };
    const consumed = await verifyMysqlReleaseServices({base,api,taskId,releaseId,packageId,packageDigest,batchIds,expectedRows,
      slugPrefix:mirror?"mysql-mirror":"mysql-upsert",restartCustomerScope});
    assert.equal(controlPlaneRestarts,2);
    const packageItem = await api("/delivery/packages/"+packageId,200);
    const lineages = [];
    let stopped;
    for (const batchId of (mirror ? batchIds : [batchIds[1]])) {
      const source = {kind:"AGENT", taskId, releaseId, batchId, packageDigest,
        revisionId:packageItem.manifest.source.revisionId,runId:packageItem.manifest.source.runId};
      const args = {requestId:randomUUID(), name, source};
      const report = await submitPublishedReport(client,args);
      assert.equal(report.status,"SUCCEEDED");
      const result = await readPublishedReportResult(client,args);
      const savedRun = result.overview.reports[0].runs[0];
      assert.equal(savedRun.customerAnalysisRequestId,report.requestId);
      assert.equal(savedRun.widgets.find(widget=>widget.id==="total_assets").value,expectedTotal);
      const analysis = await readCustomerAssetAnalysis(client,{requestId:report.requestId,source,reportId:report.reportId,
        versionId:report.reportVersionId,reportRunId:report.reportRunId,reportSnapshotId:report.snapshotId,resultHash:report.resultHash});
      assert.equal(analysis.source.syncRunId,archive.input.syncRunId);
      assert.equal(analysis.source.landingSnapshotHash,archive.input.proof.landingSnapshotHash);
      assert.equal(analysis.source.batchId,batchId);
      const csv = customerAnalysisCsv(analysis,analysis.customers[0].customerKey,analysis.digest).content;
      if (mirror) {
        assert.equal(analysis.source.syncMode,"INCREMENTAL_MIRROR");
        assert.equal(analysis.source.targetRows,0);
        assert.equal(analysis.source.landingReceiptHash,mirrorSource.landingReceiptHash);
        assert.match(csv,/MySQL 完整镜像快照（0 行）/);
        const lineage = await readPublishedReportEvidence(client,args);
        assert.equal(lineage.source.batchId,batchId);
        lineages.push(lineage);
      } else {
        assert.equal(analysis.source.syncMode,"INCREMENTAL_UPSERT");
        assert.equal(analysis.source.retainedRows,1);
        assert.match(csv,/MySQL 增量持仓归档（保留 1 行）/);
      }
      const noHoldings = [{label:"未持仓",marketValue:"0.00",ratio:"0.000000"}];
      for (const row of expectedRows) {
        const saved = analysis.customers.find(item=>item.clientLabel==="CLI***"+row.client_id.slice(-3));
        assert.ok(saved);
        assert.deepEqual([saved.totalAssets,saved.holdingMarketValue,saved.availableCash,saved.securityCount],
          [row.total_assets,row.holding_market_value,row.available_cash,row.security_count]);
        if (mirror) {
          assert.deepEqual(saved.assetClasses,noHoldings);
          assert.deepEqual(saved.industries,noHoldings);
        }
      }
      if (!mirror) stopped = await verifyStoppedSyncReport({client,api,base,args,analysis});
    }
    await verifyColdActivity(cold);
    if (mirror) {
      await cold.stop();
      cold = undefined;
      const offlineLifecycleVerified = await verifyMirrorLifecycleOffline({root, releaseId, packageItem, lineages,
        developmentRequestId:mirrorSource.developmentRequestId});
      return {mysqlMirrorPublication:true,coldPublishProcess:true,scheduledBatches:batchIds.length,monitorEventCount:monitor.monitorEventCount,
        reportAssets:expectedTotal,customerAssets:expectedRows.map(row=>row.total_assets),originalMirrorReports:lineages.length,
        offlineLifecycleVerified,controlPlaneRestarts,newRestartSparkExecutions:0,newRestartModelExecutions:0,...consumed};
    }
    return {mysqlIncrementalPublication:true,coldPublishProcess:true,scheduledBatches:batchIds.length,monitorEventCount:monitor.monitorEventCount,
      reportAssets:expectedTotal,customerAssets:expectedRows.map(row=>row.total_assets),originalIncrementalReport:true,
      controlPlaneRestarts, newRestartSparkExecutions:0, newRestartModelExecutions:0, ...consumed,...stopped};
  } finally {
    if (cold) await cold.stop();
    await stopOriginal();
  }
}

if (process.argv[1] === fixtureFile) {
  const root = process.argv[2];
  assert.ok(root && process.send, "Use the disposable MySQL verification harness");
  const { createV2Server } = await import("../src/v2/server.mjs");
  const app = createV2Server({root,env:{...process.env,V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:"LOCAL_TIMER",
    V2_RETAIN_SPARK_ARTIFACTS:"false"},generator:async()=>{throw Error("No new model execution during publishing");}});
  process.once("disconnect", () => process.exit());
  app.server.listen(0,"127.0.0.1",()=>process.send({port:app.server.address().port,pid:process.pid}));
}
