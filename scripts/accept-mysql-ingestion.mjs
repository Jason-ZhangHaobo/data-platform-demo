import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import mysql from "mysql2/promise";
import { createV2Server } from "../src/v2/server.mjs";
import { referenceSql } from "../src/v2/context.mjs";
import { readNativeSyncReview } from "../src/v2/native-sync-review-client.mjs";
import { readPackageInputCheck } from "../src/v2/package-input-check-client.mjs";
import { readInputEvidence } from "../src/v2/input-evidence-client.mjs";
import { inputEvidenceReaders } from "../src/v2/input-evidence.mjs";
import { verifySavedSyncSqlPackageInput } from "../src/v2/sync-sql-saved-lifecycle.mjs";
import { readNativeSyncPublication, submitNativeSyncPublication } from "../src/v2/native-sync-publication-client.mjs";
import { V2Client } from "../src/v2/client.mjs";
import { verifyMysqlReleaseServices } from "./accept-mysql-release-services.mjs";
import { fixtureWealthReportPlanners } from "./accept-agent-wealth-report.mjs";
import { verifyMysqlCustomerReports } from "./accept-mysql-customer-report.mjs";
import { verifyMysqlLifecycleRestart } from "./accept-mysql-lifecycle-restart.mjs";
import { verifyMysqlMetadataRecovery, verifyMysqlPreparedServiceRace, verifyMysqlWriterInventory } from "./accept-mysql-metadata-recovery.mjs";
import { verifyMysqlAgentPublication } from "./accept-mysql-agent-publication.mjs";
import { verifyMysqlSyncContract } from "./accept-mysql-contract-gate.mjs";
import { verifyMysqlSnapshotPublication } from "./accept-mysql-incremental-publication.mjs";
import { syntheticSqlRequirement } from "../test/v2/fixtures/sql-requirement.mjs";

// An explicitly invoked test against a disposable loopback MySQL 8 instance.
// The CI job provisions these two fixture users. The service only gets the reader.
const database = "shuduo_ingestion_test";
const table = "fixture_holdings";
const target = "raw_positions";
const mirrorDevelopmentMessage = "计算原镜像清仓批次的资产并保留现金";
const fields = ["position_id", "client_id", "security_code", "asset_class", "industry", "market_value", "trade_date"];
const initial = [
  ["POS-001", "CLIENT-001", "SEC-DEMO-001", "股票", "金融", "1000.00", "2026-09-10"],
  ["POS-002", "CLIENT-002", "SEC-DEMO-002", "债券", "公共事业", "500.00", "2026-09-10"],
];
const expected = [
  ["POS-001", "CLIENT-001", "SEC-DEMO-001", "股票", "金融", "1100.25", "2026-09-11"],
  initial[1],
  ["POS-003", "CLIENT-002", "SEC-DEMO-003", "股票", "金融", "299.75", "2026-09-11"],
];
// Independent amounts from the original two holdings plus the registered fictional cash.
const expectedAssetRows = [
  {client_id:"CLIENT-001", holding_market_value:"1000.00", available_cash:"300.00", total_assets:"1300.00", security_count:1},
  {client_id:"CLIENT-002", holding_market_value:"500.00", available_cash:"200.00", total_assets:"700.00", security_count:1},
];

test("Agent develops from a historical MySQL batch and its reviewed package serves two scheduled results", async t => {
  const port = Number(process.env.SHUDUO_TEST_MYSQL_PORT);
  const readerPassword = process.env.SHUDUO_TEST_MYSQL_READER_PASSWORD;
  const writerPassword = process.env.SHUDUO_TEST_MYSQL_WRITER_PASSWORD;
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535 && readerPassword && writerPassword &&
    readerPassword !== writerPassword, "Set the three dedicated MySQL fixture variables before running this test");
  await verifyMysqlWriterInventory();
  const host = "127.0.0.1";
  const writer = await mysql.createConnection({
    host, port, database, user: "shuduo_fixture_writer", password: writerPassword, connectTimeout: 5000,
  });
  t.after(() => writer.end());
  // No IF NOT EXISTS: abort before changing data if the fixture name is already in use.
  await writer.query(`CREATE TABLE fixture_holdings (
    position_id VARCHAR(32) NOT NULL PRIMARY KEY,
    client_id VARCHAR(32) NOT NULL,
    security_code VARCHAR(32) NOT NULL,
    asset_class VARCHAR(32) NOT NULL,
    industry VARCHAR(32) NOT NULL,
    market_value DECIMAL(18,2) NOT NULL,
    trade_date DATE NOT NULL
  ) ENGINE=InnoDB`);
  const insert = `INSERT INTO fixture_holdings (${fields.join(",")}) VALUES (?,?,?,?,?,?,?)`;
  for (const row of initial) await writer.execute(insert, row);

  const root = await mkdtemp(join(tmpdir(), "shuduo-mysql-ingestion-"));
  // The product's normal Spark runner resolves worker.py under the app root;
  // keep only source code linked while databases and execution files stay temporary.
  await symlink(join(process.cwd(), "src"), join(root, "src"), "dir");
  let generations = 0;
  const {intentPlanner, reportPlanner, counts:planningCalls} = fixtureWealthReportPlanners({clarification:true});
  const app = createV2Server({ root, intentPlanner, reportPlanner, generator: async ({context,message}) => {
    assert.ok(++generations <= 3, "Unexpected repeated generation");
    assert.equal(context.expected, undefined);
    assert.ok(context.tables.every(t => t.rows === undefined));
    return {sql:referenceSql, explanation:"仓库虚构场景的固定 SQL 生成器", usage:{total_tokens:1},
      ...(message===mirrorDevelopmentMessage?syntheticSqlRequirement({context,message}):{})};
  }, env: {
    V2_LOCAL_DEVELOPMENT: "true", V2_RELEASE_SCHEDULER_MODE: "LOCAL_TIMER",
    JAVA_HOME:process.env.JAVA_HOME ?? join(process.cwd(), ".runtime", "java", "Contents", "Home"),
    V2_PYTHON:process.env.V2_PYTHON ?? join(process.cwd(), ".runtime", "python", "bin", "python"),
    V2_RETAIN_SPARK_ARTIFACTS:"false",
    V2_MYSQL_SOURCE_HOST: host, V2_MYSQL_SOURCE_PORT: String(port),
    V2_MYSQL_SOURCE_DATABASE: database, V2_MYSQL_SOURCE_USER: "shuduo_fixture_reader",
    V2_MYSQL_SOURCE_PASSWORD: readerPassword, V2_MYSQL_SOURCE_TABLE_ALLOWLIST: table,
    V2_MYSQL_SOURCE_SYNC_ENABLED: "true",
  }});
  let controllerStopped = false;
  async function stop() {
    if (controllerStopped) return;
    controllerStopped = true;
    if (app.server.listening) {
      const closed = once(app.server, "close");
      app.server.close();
      app.server.closeAllConnections();
      await closed;
    }
    app.dispose();
    app.store.close();
  }
  t.after(async () => {
    await stop();
    await rm(root, { recursive: true, force: true });
  });
  const ready = once(app.server, "listening");
  app.server.listen(0, host);
  await ready;
  const base = `http://${host}:${app.server.address().port}/api/v2`;
  async function api(path, status, body, key) {
    const response = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(15000),
      headers: {"Content-Type":"application/json", "X-Shuduo-Client":"cli", ...(key && {"Idempotency-Key":key})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, path + " " + (payload.code ?? ""));
    return payload;
  }
  async function waitForTask(path, first) {
    const deadline = Date.now() + 130000;
    let record = first;
    while (["QUEUED", "RUNNING"].includes(record.status) && Date.now() < deadline) {
      await delay(500);
      record = await api(path, 200);
    }
    assert.equal(record.status, "SUCCEEDED", path + " " + record.stage);
    return record;
  }
  const source = await api("/sources", 201, {name:"虚构证券持仓", sourceType:"SERVER_MYSQL", tableName:table}, "mysql-source");
  const probe = await api(`/sources/${source.id}/test`, 200, {});
  assert.equal(probe.status, "CONNECTED");
  assert.match(probe.serverVersion, /^8\.\d+\.\d+(?:[-+][a-zA-Z0-9.+~-]+)?$/);
  const metadata = await api(`/sources/${source.id}/metadata`, 200, {});
  assert.equal(metadata.status, "COLLECTED");
  assert.equal(metadata.classification, "SERVER_MYSQL_SCHEMA_SCAN");
  assert.equal(metadata.rowCount, 2);
  assert.deepEqual(metadata.columns.map(c => [c.name,c.type,c.ordinal,c.nullable]), [
    ["position_id","VARCHAR",1,false], ["client_id","VARCHAR",2,false],
    ["security_code","VARCHAR",3,false], ["asset_class","VARCHAR",4,false], ["industry","VARCHAR",5,false],
    ["market_value","DECIMAL(18,2)",6,false], ["trade_date","DATE",7,false],
  ]);

  function task(mode) {
    return api("/sync/tasks", 201, {
      name: mode === "FULL" ? "持仓全量" : "持仓快照增量", mode, sourceId:source.id,
      sourceRevisionId:metadata.revisionId, metadataVersionId:metadata.id, targetTable:target,
      mapping:Object.fromEntries(fields.map(field=>[field,field])), keyFields:["position_id"], watermarkField:"trade_date",
    }, "mysql-task-"+mode);
  }
  const projection = rows => rows.map(row => fields.map(field => row[field]));
  const counts = run => [run.readCount,run.inserted,run.updated,run.unchanged,run.finalCount];
  const targetRows = () => api(`/sync/targets/${target}/rows`, 200);
  const full = await task("FULL");
  const baseline = await api(`/sync/tasks/${full.id}/run`, 200, {}, "mysql-full-run");
  assert.equal(baseline.status, "SUCCEEDED");
  assert.equal(baseline.sourceStrategy, "BOUNDED_FULL_SNAPSHOT");
  assert.deepEqual(counts(baseline), [2,2,0,0,2]);
  assert.equal(baseline.watermark, "2026-09-10");
  assert.deepEqual(projection(await targetRows()), initial);

  await writer.execute("UPDATE fixture_holdings SET market_value=?, trade_date=? WHERE position_id=?",
    [expected[0][5],expected[0][6],expected[0][0]]);
  await writer.execute(insert, expected[2]);
  const delta = await task("INCREMENTAL_UPSERT");
  const path = `/sync/tasks/${delta.id}`, key = "mysql-delta-run";
  const change = await api(path+"/run", 200, {}, key);
  assert.equal(change.status, "SUCCEEDED");
  assert.equal(change.sourceStrategy, "BOUNDED_SNAPSHOT_DIFF_UPSERT");
  assert.deepEqual(counts(change), [3,1,1,1,3]);
  assert.equal(change.watermark, "2026-09-11");
  const lookup = await api(path+"/requests?request_key="+key, 200);
  assert.equal(lookup.state, "SUCCEEDED");
  assert.equal(lookup.run.id, change.id);
  assert.equal(lookup.landingEvidence.receiptHash, change.landingReceiptHash);
  const replay = await api(path+"/run", 200, {}, key);
  assert.equal(replay.replayed, true);
  assert.equal(replay.id, change.id);
  assert.deepEqual((await api(path, 200)).runs.map(run=>run.id), [change.id]);
  const landed = await targetRows();
  assert.deepEqual(projection(landed), expected);
  assert.equal(landed.reduce((cents, row) => cents + BigInt(row.market_value.replace(".", "")), 0n), 190000n);
  const original = await api(`/sync/tasks/${full.id}/runs/${baseline.id}/snapshot`, 200);
  assert.equal(original.status, "VERIFIED");
  assert.equal(original.currentTarget.matchesOriginalRun, false);
  assert.deepEqual(projection(original.rows), initial);

  // Only the source scale changes. A task pinned to the two-decimal metadata
  // must stop before replacing any of the three landed customer positions.
  await writer.query("ALTER TABLE fixture_holdings MODIFY market_value DECIMAL(18,4) NOT NULL");
  const drift = await api(path+"/run", 409, {}, "mysql-after-scale-change");
  assert.equal(drift.code, "SOURCE_CHANGED");
  assert.deepEqual(await targetRows(), landed);
  const newer = await api(`/sources/${source.id}/metadata`, 200, {});
  assert.notEqual(newer.id, metadata.id);
  assert.notEqual(newer.schemaHash, metadata.schemaHash);
  assert.equal(newer.rowCount, 3);
  assert.deepEqual(newer.change, {changed:true, added:[], removed:[], typeChanged:[
    {name:"market_value", from:"DECIMAL(18,2)", to:"DECIMAL(18,4)"},
  ]});
  const incompatible = await api(path+"/recovery",200);
  assert.deepEqual(incompatible.mysqlRecovery.changedMappedFields,["market_value"]);
  assert.equal(incompatible.mysqlRecovery.targetBasis.runId,change.id);
  const blocked = await api(path+"/recovery",409,{confirm:true,basisDigest:incompatible.basisDigest,mapping:delta.mapping});
  assert.equal(blocked.code,"SYNC_RECOVERY_MYSQL_MAPPING_CHANGED");
  assert.deepEqual(await targetRows(),landed);

  const catalog = await api("/development/synced-positions/archives", 200);
  const candidate = catalog.candidates.find(item => item.runId === baseline.id);
  assert.equal(candidate?.taskId, full.id);
  assert.equal(candidate.sourceType, "SERVER_MYSQL");
  assert.ok(catalog.candidates.some(item => item.runId === change.id && item.syncMode === "INCREMENTAL_UPSERT"));
  const mixedDays = await api("/development/synced-positions/archives/"+delta.id+"/"+change.id,422);
  assert.equal(mixedDays.code,"SYNC_SQL_INPUT_INVALID");
  const offer = await api(`/development/synced-positions/archives/${full.id}/${baseline.id}`, 200);
  assert.equal(offer.sourceType, "SERVER_MYSQL");
  assert.equal(offer.metadataVersionId, metadata.id);
  assert.equal(offer.selection.landingSnapshotHash, baseline.landingSnapshotHash);
  assert.equal(offer.selection.targetHash, baseline.targetHash);
  const requestId = "original-mysql-holdings-agent";
  const created = await api("/agent/tasks", 202, {
    contextId:"holdings-t1", message:"用原同步批次计算客户持仓市值、可用现金、总资产和证券数量",
    sql:"SELECT 1", syncInput:offer.selection,
  }, requestId);
  const taskResult = await waitForTask("/agent/tasks/"+created.id, created);
  assert.equal(taskResult.mode, "SYNTHETIC_MODEL");
  assert.equal(taskResult.attempts.length, 1);
  assert.equal(generations, 1);
  const run = await api("/runs/"+taskResult.runId, 200);
  assert.equal(run.agentTaskId, taskResult.id);
  assert.equal(run.revisionId, taskResult.revisionId);
  assert.equal(run.status, "SUCCEEDED");
  assert.equal(run.engine, "Apache Spark");
  assert.equal(run.engineVersion, "3.5.9");
  assert.equal(run.mainSqlExecuted, true);
  assert.notEqual(run.testDouble, true);
  assert.equal(run.validation.passed, true);
  assert.equal(run.validation.contractId, "securities-synced-holdings-t1-v1");
  assert.equal(run.validation.regressions.length, 5);
  assert.ok(run.validation.regressions.every(item => item.passed));
  assert.deepEqual(run.syncInput, taskResult.syncInput);
  assert.equal(run.syncInput.runId, baseline.id);
  assert.equal(run.syncInput.metadataVersionId, metadata.id);
  assert.equal(run.syncInput.landingSnapshotHash, baseline.landingSnapshotHash);
  const schema = await api("/runs/"+run.id+"/output-schema", 200);
  assert.equal(schema.inputMetadata.sourceType, "SERVER_MYSQL");
  assert.equal(schema.inputMetadata.frozen.metadataVersionId, metadata.id);
  assert.equal(schema.inputMetadata.current.metadataVersionId, newer.id);
  assert.equal(schema.inputMetadata.frozen.columns.find(c=>c.name==="market_value").type, "decimal(18,2)");
  assert.equal(schema.inputMetadata.current.columns.find(c=>c.name==="market_value").type, "decimal(18,4)");
  assert.deepEqual(run.rows, expectedAssetRows);
  const recovered = await api("/agent/requests/"+requestId, 200);
  assert.equal(recovered.id, taskResult.id);
  assert.deepEqual(recovered.syncInput, run.syncInput);
  assert.deepEqual(await targetRows(), landed);

  const deliveryKey = "original-mysql-holdings-delivery";
  const taskPath = "/agent/tasks/"+taskResult.id;
  const started = await api(taskPath+"/prepare-delivery", 202, {}, deliveryKey);
  const delivery = await waitForTask("/agent/deliveries/"+started.id, started);
  assert.equal(delivery.stage, "AWAITING_ENGINEER_REVIEW");
  assert.equal(delivery.sourceRunId, run.id);
  assert.equal(delivery.sourceRevisionId, run.revisionId);
  const packagePath = "/delivery/packages/"+delivery.packageId;
  const bundle = await api(packagePath, 200);
  const files = ["main.sql", "tests.sql", "schedule.json", "deployment.json", "calendar.json", "fixtures.json", "validation.json", "README.md"];
  assert.deepEqual(Object.keys(bundle.files).sort(), [...files].sort());
  assert.equal(bundle.digest, delivery.packageDigest);
  assert.equal(bundle.manifest.source.syncInput.runId, baseline.id);
  assert.equal(bundle.manifest.source.syncInput.snapshotHash, run.syncInput.snapshotHash);
  assert.equal(bundle.manifest.source.runId, run.id);
  assert.equal(bundle.manifest.source.revisionId, run.revisionId);
  assert.equal(bundle.manifest.source.sqlHash, run.revisionHash);
  assert.equal(bundle.published, false);
  const rehearsal = await api("/delivery/verifications/"+delivery.verificationId, 200);
  assert.equal(rehearsal.status, "SUCCEEDED");
  assert.equal(rehearsal.engine, "Apache Spark");
  assert.equal(rehearsal.engineVersion, "3.5.9");
  assert.equal(rehearsal.mode, "LOCAL_FILE_REHEARSAL");
  assert.equal(rehearsal.mainSqlExecuted, true);
  assert.notEqual(rehearsal.testDouble, true);
  assert.equal(rehearsal.testSqlValidation.passed, true);
  assert.equal(rehearsal.validation.selectedPassed, true);
  assert.equal(rehearsal.validation.regressions.length, 5);
  assert.ok(rehearsal.validation.regressions.every(scenario=>scenario.passed));
  assert.deepEqual(rehearsal.rows, run.rows);
  assert.deepEqual(rehearsal.workflowTrace.map(({id,kind,status})=>[id,kind,status]), [
    ["execute","spark_sql","SUCCEEDED"], ["validate","sql_assertions","SUCCEEDED"], ["evidence","record_evidence","SUCCEEDED"],
  ]);
  const fileHashes = Object.fromEntries(files.map(name => {
    const bytes = Buffer.from(bundle.files[name]);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    assert.deepEqual(bundle.manifest.files[name], {sha256, bytes:bytes.length});
    return [name,sha256];
  }));
  assert.deepEqual(rehearsal.fileHashes, fileHashes);
  assert.equal(fileHashes["main.sql"], run.revisionHash);
  assert.equal(rehearsal.testSqlValidation.sqlHash, fileHashes["tests.sql"]);
  assert.equal(rehearsal.schedulerTriggered, false);
  assert.equal(rehearsal.published, false);

  const readOnlyClient = {request:path => api(path, 200)};
  const binding = {taskId:taskResult.id, deliveryId:delivery.id, packageId:bundle.id,
    packageDigest:bundle.digest, verificationId:rehearsal.id};
  const review = await readNativeSyncReview(readOnlyClient, binding);
  assert.equal(review.review.status, "NEEDS_REVIEW");
  assert.equal(review.publicationApproved, false);
  assert.equal(review.schedulerEnabled, true);
  assert.deepEqual(review.evidence.fileHashes, fileHashes);
  const inputCheck = await readPackageInputCheck(readOnlyClient, {packageId:bundle.id,packageDigest:bundle.digest});
  assert.equal(inputCheck.input.syncRunId, baseline.id);
  assert.equal(inputCheck.input.metadataVersionId, metadata.id);
  assert.equal(inputCheck.input.sourceRevisionId, metadata.revisionId);
  assert.equal(inputCheck.input.contentHash, baseline.sourceHash);
  assert.equal(inputCheck.input.targetHash, baseline.targetHash);
  assert.equal(inputCheck.input.snapshotHash, run.syncInput.snapshotHash);
  assert.deepEqual(inputCheck.input.proof, {protocol:"shuduo-mysql-archive-input-proof/v1",
    scope:"RETAINED_MYSQL_FULL_SNAPSHOT",sourceType:"SERVER_MYSQL",mode:"FULL",targetTable:target,
    syncTaskId:full.id,landingReceiptHash:baseline.landingReceiptHash,landingSnapshotHash:baseline.landingSnapshotHash,
    targetRows:initial.length,upstreamCoverageVerified:false});
  const recoveredDelivery = await api(taskPath+"/delivery-requests/"+deliveryKey, 200);
  assert.equal(recoveredDelivery.id, delivery.id);
  assert.equal(recoveredDelivery.verificationId, rehearsal.id);
  assert.equal((await api(taskPath+"/prepare-delivery", 200, {}, deliveryKey)).id, delivery.id);
  const savedRehearsals = await api("/delivery/verifications", 200);
  assert.deepEqual(savedRehearsals.map(item=>item.id), [rehearsal.id]);
  assert.deepEqual((await api("/delivery/packages", 200)).map(item=>item.id), [bundle.id]);
  assert.equal(generations, 1);
  assert.deepEqual(await api("/release/approvals", 200), []);
  const beforeRelease = await api("/releases", 200);
  assert.deepEqual(beforeRelease, []);

  // These explicit consents apply only to this freshly created fictional CI project.
  const fileReview = await api(packagePath+"/review", 201, {
    packageDigest:bundle.digest, verificationId:rehearsal.id, syncRehearsalDigest:review.evidence.syncRehearsalDigest,
    reviewNote:"本次隔离测试已核对原持仓快照、八份文件和 Spark 演练结果。",
    attestations:{code:true, assertions:true, deliveryFiles:true, localScope:true},
  },randomUUID());
  const reviewed = await readNativeSyncReview(readOnlyClient,binding);
  assert.deepEqual([reviewed.review.status,reviewed.review.id,reviewed.publicationApproved],["REVIEWED",fileReview.id,false]);
  const publishRequest = {...binding,requestId:randomUUID(),reviewId:fileReview.id,syncRehearsalDigest:review.evidence.syncRehearsalDigest};
  const publisher = new V2Client({baseUrl:base});
  assert.equal((await readNativeSyncPublication(publisher,publishRequest)).phase,"NOT_FOUND");
  // The server accepted activation, but the original client missed its response.
  // Recover by reading the same request, without repeating a business write.
  const writes = [];
  const interrupted = {request:async(path,options)=>{
    const result = await publisher.request(path,options);
    if (options?.method === "POST") writes.push(path);
    if (path === "/releases" && options?.method === "POST") throw Error("FIXTURE_ACTIVATION_ACK_LOST");
    return result;
  }};
  await assert.rejects(submitNativeSyncPublication(interrupted,publishRequest,{confirm:true}),
    e=>e.message==="FIXTURE_ACTIVATION_ACK_LOST" && e.publicationWriteAttempted);
  assert.deepEqual(writes,[packagePath+"/approve","/releases"]);
  const registered = await readNativeSyncPublication(readOnlyClient,publishRequest);
  assert.equal(registered.phase,"RELEASED");
  const {releaseId,runs:registeredRuns} = registered.monitor;
  const batchIds = registeredRuns.map(batch=>batch.id);
  assert.equal(new Set(batchIds).size,2);
  const approvals = await api("/release/approvals",200);
  assert.deepEqual(approvals.map(item=>item.id), [registered.approval.id]);
  assert.equal(approvals[0].consumedByReleaseId,releaseId);

  // Leave both timers to the server. Only fetch the scheduled records while waiting.
  const deadline = Date.now()+180000;
  let batches;
  do {
    batches = (await api("/release/runs",200)).sort((a,b)=>a.sequence-b.sequence);
    assert.deepEqual(batches.map(b=>b.id),batchIds);
    for(const batch of batches) assert.ok(["SCHEDULED","RUNNING","SUCCEEDED"].includes(batch.status),
      "Fixture batch "+batch.sequence+" ended "+batch.status+" "+(batch.errorCode??""));
    if(batches.every(b=>b.status==="SUCCEEDED")) break;
    await delay(1000);
  } while (Date.now()<deadline);
  for (const batch of batches) {
    assert.equal(batch.status,"SUCCEEDED");
    assert.equal(batch.releaseId,releaseId);
    assert.equal(batch.packageId,bundle.id);
    assert.equal(batch.packageDigest,bundle.digest);
    assert.equal(batch.snapshotHash,run.syncInput.snapshotHash);
    assert.equal(batch.sourceRevisionId,run.revisionId);
    assert.equal(batch.businessScheduledFor,rehearsal.scheduledFor);
    assert.equal(batch.clockMode,"WALL_CLOCK_TIMER");
    assert.equal(batch.schedulerTriggered,true);
    assert.ok(Date.parse(batch.triggeredAt)>=Date.parse(batch.scheduledTriggerAt));
    assert.ok(Date.parse(batch.finishedAt)>=Date.parse(batch.triggeredAt));
    assert.equal(batch.publicDeployed,false);
    assert.equal(batch.engine,"Apache Spark");
    assert.equal(batch.engineVersion,"3.5.9");
    assert.notEqual(batch.testDouble,true);
    assert.equal(batch.mainSqlExecuted,true);
    assert.deepEqual(batch.fileHashes,fileHashes);
    assert.equal(batch.testSqlValidation.sqlHash,fileHashes["tests.sql"]);
    assert.equal(batch.testSqlValidation.passed,true);
    assert.equal(batch.validation.selectedPassed,true);
    assert.equal(batch.validation.regressions.length,5);
    assert.ok(batch.validation.regressions.every(item=>item.passed));
    assert.deepEqual(batch.rows,expectedAssetRows);
  }
  const {monitor} = await readNativeSyncPublication(readOnlyClient,publishRequest);
  assert.equal(monitor.completed,true);
  assert.equal(monitor.health,"HEALTHY");
  assert.equal(monitor.monitorEventCount,2);
  assert.equal(monitor.openAlertCount,0);
  const monitoring = await api("/monitoring/overview",200);
  assert.deepEqual(monitoring.recentEvents.map(event=>event.releaseRunId).sort(),[...batchIds].sort());
  for(const event of monitoring.recentEvents) {
    assert.equal(event.releaseId,releaseId);
    assert.equal(event.type,"BATCH_SUCCEEDED");
    assert.equal(event.packageDigest,bundle.digest);
    assert.equal(event.snapshotHash,run.syncInput.snapshotHash);
  }
  const consumption = await verifyMysqlReleaseServices({
    base,api,taskId:taskResult.id,releaseId,packageId:bundle.id,packageDigest:bundle.digest,batchIds,expectedRows:expectedAssetRows,
  });
  const reports=await verifyMysqlCustomerReports({client:publisher,batchIds,clarification:true,
    source:{kind:"AGENT",taskId:taskResult.id,releaseId,packageDigest:bundle.digest,revisionId:run.revisionId,runId:run.id},
    originalInput:{syncTaskId:full.id,syncRunId:baseline.id,metadataVersionId:metadata.id,
      sourceRevisionId:metadata.revisionId,landingReceiptHash:baseline.landingReceiptHash,
      landingSnapshotHash:baseline.landingSnapshotHash,snapshotHash:run.syncInput.snapshotHash}});
  assert.deepEqual((await api("/runs",200)).map(item=>item.id),[run.id]);
  assert.deepEqual((await api("/delivery/verifications",200)).map(item=>item.id),[rehearsal.id]);
  assert.deepEqual((await api("/release/approvals",200)).map(item=>item.id),[registered.approval.id]);
  const releases=await api("/releases",200);
  assert.deepEqual(releases.map(item=>item.id),[releaseId]);
  assert.deepEqual((await api("/release/runs",200)).map(item=>item.id).sort(),[...batchIds].sort());
  assert.equal(generations,1);
  assert.deepEqual(planningCalls,{intent:1,report:2});
  const mirrorTarget = "raw_positions_mirror";
  const mirrorBody = {
    name:"持仓删除镜像",sourceId:source.id,sourceRevisionId:newer.revisionId,metadataVersionId:newer.id,
    mode:"INCREMENTAL_MIRROR",targetTable:mirrorTarget,
    mapping:Object.fromEntries(fields.map(field=>[field,field])),keyFields:["position_id"],
  };
  const mirror = await api("/sync/tasks",201,mirrorBody,"mysql-mirror-task");
  const mirrorPath = "/sync/tasks/"+mirror.id;
  const mirrorRows = () => api("/sync/targets/"+mirrorTarget+"/rows",200);
  const mirrorSeed = await api(mirrorPath+"/run",200,{},"mysql-mirror-seed");
  assert.equal(mirrorSeed.sourceStrategy,"BOUNDED_SNAPSHOT_DIFF_MIRROR");
  assert.deepEqual(counts(mirrorSeed),[3,3,0,0,3]);
  const seedRows = await mirrorRows();
  assert.deepEqual(seedRows.map(row=>row.position_id),["POS-001","POS-002","POS-003"]);
  await api("/sync/tasks",409,{...mirrorBody,mode:"FULL"},"mysql-mirror-owner-conflict");

  const [removed] = await writer.execute("DELETE FROM fixture_holdings WHERE position_id=?",["POS-002"]);
  assert.equal(removed.affectedRows,1);
  const [updated] = await writer.execute("UPDATE fixture_holdings SET market_value=? WHERE position_id=?",["1575.2400","POS-001"]);
  assert.equal(updated.affectedRows,1);
  const mirrored = await api(mirrorPath+"/run",200,{},"mysql-mirror-delete");
  assert.deepEqual([...counts(mirrored),mirrored.deleted],[2,0,1,1,2,1]);
  const mirroredRows = await mirrorRows();
  assert.deepEqual(mirroredRows.map(row=>[row.position_id,row.market_value]),[["POS-001","1575.2400"],["POS-003","299.7500"]]);
  assert.equal(mirroredRows[1].sourceHash,seedRows[2].sourceHash);
  await writer.execute("DELETE FROM fixture_holdings WHERE position_id IN (?,?)",["POS-001","POS-003"]);
  assert.equal((await api(mirrorPath+"/run",200,{},"mysql-mirror-delete")).id,mirrored.id);
  assert.deepEqual(await mirrorRows(),mirroredRows);
  const cleared = await api(mirrorPath+"/run",200,{},"mysql-mirror-clear");
  assert.deepEqual([...counts(cleared),cleared.deleted],[0,0,0,0,0,2]);
  assert.deepEqual(await mirrorRows(),[]);
  for (const [saved,rows] of [[mirrorSeed,seedRows],[mirrored,mirroredRows]]) {
    const archive = await api(mirrorPath+"/runs/"+saved.id+"/snapshot",200);
    assert.equal(archive.status,"VERIFIED");
    assert.deepEqual(projection(archive.rows),projection(rows));
  }
  assert.deepEqual(projection(await targetRows()),expected);

  const recoveryTarget = "raw_positions_recovery";
  const recoveryRows = () => api("/sync/targets/"+recoveryTarget+"/rows",200);
  await writer.execute(insert,initial[0]);
  const recoveryBody = { ...mirrorBody, name:"持仓结构恢复", mode:"INCREMENTAL_UPSERT", targetTable:recoveryTarget };
  const beforeDrift = await api("/sync/tasks",201,recoveryBody,"schema-recovery-task");
  const beforePath = "/sync/tasks/"+beforeDrift.id;
  const beforeBatch = await api(beforePath+"/run",200,{},"schema-recovery-before");
  const beforeRows = await recoveryRows();
  await writer.query("ALTER TABLE fixture_holdings ADD COLUMN fixture_currency VARCHAR(3) NULL");
  await writer.execute("UPDATE fixture_holdings SET market_value=?,fixture_currency=? WHERE position_id=?",
    ["1101.2500","CNY",initial[0][0]]);
  const stopped = await api(beforePath+"/run",409,{},"schema-recovery-original-failure");
  assert.equal(stopped.code,"SOURCE_CHANGED");
  assert.equal((await api(beforePath+"/recovery",409)).code,"SYNC_RECOVERY_METADATA_REQUIRED");
  const compatible = await api("/sources/"+source.id+"/metadata",200,{});
  assert.deepEqual(compatible.change.added,["fixture_currency"]);
  const basis = await api(beforePath+"/recovery",200);
  assert.equal(basis.failedRunId,stopped.runId);
  assert.equal(basis.current.metadataVersionId,compatible.id);
  assert.deepEqual(basis.mysqlRecovery.changedMappedFields,[]);
  assert.equal(basis.mysqlRecovery.targetBasis.runId,beforeBatch.id);
  assert.equal((await api(beforePath+"/recovery",409,{confirm:true,basisDigest:basis.basisDigest,
    mapping:{...basis.suggestedMapping,fixture_currency:"fixture_currency"}})).code,"SYNC_RECOVERY_MYSQL_MAPPING_CHANGED");
  const confirmed = {confirm:true,basisDigest:basis.basisDigest,mapping:basis.suggestedMapping};
  const recovery = await api(beforePath+"/recovery",201,confirmed);
  assert.equal((await api(beforePath+"/recovery",200,confirmed)).id,recovery.id);
  assert.equal(recovery.recovery.failedRunId,stopped.runId);
  assert.deepEqual(await recoveryRows(),beforeRows);
  const recoveryPath = "/sync/tasks/"+recovery.id;
  const recoveredBatch = await api(recoveryPath+"/run",200,{},"schema-recovery-execute");
  assert.deepEqual(counts(recoveredBatch),[1,0,1,0,1]);
  assert.deepEqual((await recoveryRows()).map(row=>[row.position_id,row.market_value,row.fixture_currency]),
    [[initial[0][0],"1101.2500",undefined]]);
  const alternate = await api("/sync/tasks",201,{...recoveryBody,metadataVersionId:compatible.id},"schema-recovery-competing-task");
  const latest = await api("/sync/tasks/"+alternate.id+"/run",200,{},"schema-recovery-competing-run");
  const afterAlternate = await recoveryRows();
  assert.equal((await api(recoveryPath+"/run",409,{},"schema-recovery-late-write")).code,"SYNC_RECOVERY_TARGET_CHANGED");
  assert.deepEqual(await recoveryRows(),afterAlternate);
  assert.equal((await api(recoveryPath+"/run",200,{},"schema-recovery-execute")).id,recoveredBatch.id);
  const originalRecoverySnapshot = await api(beforePath+"/runs/"+beforeBatch.id+"/snapshot",200);
  assert.deepEqual(projection(originalRecoverySnapshot.rows),projection(beforeRows));
  assert.equal(originalRecoverySnapshot.currentTarget.runId,latest.id);
  t.diagnostic(JSON.stringify({mysqlSchemaRecovery:true,unmappedColumn:"fixture_currency",recoveredMarketValue:"1101.2500",
    recoveredRows:recoveredBatch.finalCount,scaleDriftBlocked:true,recoveryDraftDeduplicated:true,targetAdvanceBlocked:true,
    originalFailedRunRetained:true,originalSnapshotRetained:true}));
  const gated = await verifyMysqlSyncContract({ api, source, metadata:compatible, mapping:recoveryBody.mapping,
    updateCurrency: currency => writer.execute("UPDATE fixture_holdings SET fixture_currency=? WHERE position_id=?", [currency, initial[0][0]]) });
  t.diagnostic(JSON.stringify(gated));

  // An actual incremental source read omits one position. The committed
  // target retains it from the previous full snapshot at the same business day.
  await writer.query("DELETE FROM fixture_holdings");
  await writer.query("ALTER TABLE fixture_holdings MODIFY market_value DECIMAL(18,2) NOT NULL");
  for (const row of initial) await writer.execute(insert,row);
  const pinned = await api("/sources/"+source.id+"/metadata",200,{});
  const snapshotConfig = { name:"虚构同日增量开发", sourceId:source.id, sourceRevisionId:pinned.revisionId,
    metadataVersionId:pinned.id, targetTable:target, mapping:Object.fromEntries(fields.map(field=>[field,field])),
    keyFields:["position_id"], mode:"FULL" };
  const priorTask = await api("/sync/tasks",201,snapshotConfig,"archive-retained-prior");
  await api("/sync/tasks/"+priorTask.id+"/run",200,{},"archive-retained-prior-run");
  await writer.execute("DELETE FROM fixture_holdings WHERE position_id=?", [initial[0][0]]);
  await writer.execute("UPDATE fixture_holdings SET market_value=? WHERE position_id=?", ["625.25",initial[1][0]]);
  const upsert = await api("/sync/tasks",201,{...snapshotConfig,mode:"INCREMENTAL_UPSERT"},"archive-retained-upsert");
  const upsertBatch = await api("/sync/tasks/"+upsert.id+"/run",200,{},"archive-retained-upsert-run");
  assert.deepEqual([upsertBatch.readCount, upsertBatch.finalCount], [1,2]);
  await writer.execute("UPDATE fixture_holdings SET market_value=? WHERE position_id=?", ["9999.00",initial[1][0]]);
  await api("/sync/tasks/"+priorTask.id+"/run",200,{},"archive-new-target-overwrite");
  assert.deepEqual((await targetRows()).map(row=>row.market_value),["9999.00"]);
  const frozenUpsert = await api("/development/synced-positions/archives/"+upsert.id+"/"+upsertBatch.id,200);
  assert.equal(frozenUpsert.syncMode,"INCREMENTAL_UPSERT");
  assert.equal(frozenUpsert.retainedRows,1);
  const requested = await api("/agent/tasks",202,{contextId:"holdings-t1",
    message:"根据原同日增量落地批次计算客户总资产及证券数量",sql:"SELECT 1",syncInput:frozenUpsert.selection},"mysql-incremental-agent");
  const completed = await waitForTask("/agent/tasks/"+requested.id, requested);
  const exactRun = await api("/runs/"+completed.runId,200);
  assert.equal(exactRun.engine,"Apache Spark");
  assert.equal(exactRun.engineVersion,"3.5.9");
  assert.equal(exactRun.mainSqlExecuted,true);
  assert.deepEqual(exactRun.rows.map(row=>row.total_assets),["1300.00","825.25"]);
  assert.equal(exactRun.syncInput.runId,upsertBatch.id);
  assert.ok(exactRun.validation.passed);
  assert.equal(generations,2);
  const deliveryStarted = await api("/agent/tasks/"+completed.id+"/prepare-delivery",202,{},"mysql-incremental-delivery");
  const exactDelivery = await waitForTask("/agent/deliveries/"+deliveryStarted.id,deliveryStarted);
  const exactInput = await readPackageInputCheck(readOnlyClient,{packageId:exactDelivery.packageId,packageDigest:exactDelivery.packageDigest});
  assert.equal(exactInput.input.proof.scope,"RETAINED_MYSQL_UPSERT_SNAPSHOT");
  assert.equal(exactInput.input.proof.retainedRows,1);
  assert.equal(exactInput.input.syncRunId,upsertBatch.id);
  assert.equal(exactInput.input.snapshotHash,exactRun.syncInput.snapshotHash);
  t.diagnostic(JSON.stringify({mysqlIncrementalArchive:true,updatedSourceRows:1,retainedRows:1,archivedPositions:2,
    customerAssets:exactRun.rows.map(row=>row.total_assets),targetOverwritten:true,archiveProofVerified:true,deliveryPrepared:true}));

  // Use the canonical two-decimal, same-day source for the development contract.
  const developmentMirror=await api('/sync/tasks',201,{...snapshotConfig,name:'虚构清仓镜像开发',
    mode:'INCREMENTAL_MIRROR',targetTable:'raw_positions_development_mirror'},'mirror-development-task');
  const developmentMirrorPath='/sync/tasks/'+developmentMirror.id+'/run';
  const developmentSeed=await api(developmentMirrorPath,200,{},'mirror-development-seed');
  assert.equal(developmentSeed.finalCount,1);
  await writer.execute('DELETE FROM fixture_holdings WHERE position_id=?',[initial[1][0]]);
  const developmentCleared=await api(developmentMirrorPath,200,{},'mirror-development-clear');
  assert.deepEqual([developmentCleared.finalCount,developmentCleared.deleted],[0,1]);
  await writer.execute(insert,initial[1]);
  const developmentLater=await api(developmentMirrorPath,200,{},'mirror-development-reopen');
  assert.equal(developmentLater.finalCount,1);
  const frozenMirror=await api('/development/synced-positions/materialized/'+developmentMirror.id+'/'+developmentCleared.id,200);
  assert.equal(frozenMirror.selection.landingReceiptHash,developmentCleared.landingReceiptHash);
  assert.equal(frozenMirror.rowCount,0);
  const mirrorDevelopmentKey='mysql-mirror-cleared-agent';
  const initiatedMirror=await api('/agent/tasks',202,{contextId:'holdings-t1',message:mirrorDevelopmentMessage,
    sql:'SELECT 1',syncInput:frozenMirror.selection},mirrorDevelopmentKey);
  const completedMirror=await waitForTask('/agent/tasks/'+initiatedMirror.id,initiatedMirror);
  const runMirror=await api('/runs/'+completedMirror.runId,200);
  assert.equal(runMirror.engineVersion,'3.5.9');
  assert.equal(runMirror.mainSqlExecuted,true);
  assert.equal(runMirror.validation.regressions.length,5);
  assert.ok(runMirror.validation.passed);
  assert.deepEqual(runMirror.rows.map(row=>[row.total_assets,row.holding_market_value,row.security_count]),[['300.00','0.00',0],['200.00','0.00',0]]);
  assert.equal(runMirror.syncInput.runId,developmentCleared.id);
  assert.equal(generations,3);
  const startedMirrorDelivery=await api('/agent/tasks/'+completedMirror.id+'/prepare-delivery',202,{},'mysql-mirror-cleared-delivery');
  const mirrorDelivery=await waitForTask('/agent/deliveries/'+startedMirrorDelivery.id,startedMirrorDelivery);
  const mirrorBinding={packageId:mirrorDelivery.packageId,packageDigest:mirrorDelivery.packageDigest};
  const mirrorInput=await readPackageInputCheck(readOnlyClient,mirrorBinding);
  assert.equal(mirrorInput.input.proof.scope,'RETAINED_MYSQL_MIRROR_SNAPSHOT');
  assert.equal(mirrorInput.input.proof.targetRows,0);
  const mirrorWorkflow=await api('/agent/tasks/'+completedMirror.id+'/workflow',200);
  assert.equal(mirrorWorkflow.verification.testSqlValidation.passed,true);
  assert.equal(mirrorWorkflow.package.manifest.source.requirement.taskId,completedMirror.id);
  const mirrorSidecar=await readInputEvidence(readOnlyClient,mirrorBinding);
  const mirrorReaders=inputEvidenceReaders(mirrorSidecar,{bundle:mirrorWorkflow.package,project:mirrorSidecar.projectId,actor:mirrorSidecar.actorId});
  const mirrorOffline=verifySavedSyncSqlPackageInput({...mirrorReaders,originalPackage:mirrorWorkflow.package,packageDigest:mirrorBinding.packageDigest,
    project:mirrorSidecar.projectId,actor:mirrorSidecar.actorId});
  assert.deepEqual(mirrorOffline.input,mirrorInput.input);
  t.diagnostic(JSON.stringify({mysqlMirrorAgent:true,targetRestored:developmentLater.finalCount,frozenPositions:0,
    retainedCash:[300,200],sparkVersion:runMirror.engineVersion,regressions:5,packageFiles:Object.keys(mirrorWorkflow.package.files).length,
    rehearsalPassed:true,portableProofVerified:true,upstreamCoverageVerified:false}));

  t.diagnostic(JSON.stringify({mirrorMySQLVersion:probe.serverVersion,mirrorSeed:mirrorSeed.finalCount,
    mirrorUpdates:mirrored.updated,mirrorDeletes:[mirrored.deleted,cleared.deleted],mirrorFinal:cleared.finalCount,
    mirrorHistoricalCounts:[3,2],mirrorReplayReturnedOriginal:true,otherTargetUnaffected:true}));
  const restarted = await verifyMysqlLifecycleRestart({ root, client:publisher, stop, publishRequest, expected:{
    taskId:taskResult.id, releaseId, packageDigest:bundle.digest, batchIds, rows:expectedAssetRows,
  }});
  t.diagnostic(JSON.stringify(restarted));
  const incrementalPublication = await verifyMysqlSnapshotPublication({
    root, taskId:completed.id, delivery:exactDelivery, expectedTotal:"2125.25",
    expectedRows:[expectedAssetRows[0],{client_id:"CLIENT-002",holding_market_value:"625.25",available_cash:"200.00",
      total_assets:"825.25",security_count:1}],
  });
  t.diagnostic(JSON.stringify(incrementalPublication));
  const mirrorPublication = await verifyMysqlSnapshotPublication({
    root, taskId:completedMirror.id, delivery:mirrorDelivery, expectedTotal:"500.00",
    expectedRows:[300,200].map((cash,index)=>({client_id:`CLIENT-00${index+1}`,holding_market_value:"0.00",
      available_cash:`${cash}.00`,total_assets:`${cash}.00`,security_count:0})),
    mirrorSource:{targetTable:developmentMirror.targetTable,runId:developmentCleared.id,
      landingReceiptHash:developmentCleared.landingReceiptHash,developmentRequestId:mirrorDevelopmentKey},
  });
  t.diagnostic(JSON.stringify(mirrorPublication));
  if (process.env.SHUDUO_TEST_METADATA_PASSWORD || process.env.GITHUB_ACTIONS === "true") {
    const metadataRecovery = await verifyMysqlMetadataRecovery({ batch: batches[0], expectedRows: expectedAssetRows });
    t.diagnostic(JSON.stringify(metadataRecovery));
    t.diagnostic(JSON.stringify(await verifyMysqlPreparedServiceRace()));
    t.diagnostic(JSON.stringify(await verifyMysqlAgentPublication()));
  }
  t.diagnostic(JSON.stringify({engine:"MySQL", version:probe.serverVersion, sourceTable:table, metadataFields:fields.length,
    fullRows:baseline.finalCount, inserted:change.inserted, updated:change.updated, unchanged:change.unchanged,
    finalRows:landed.length, totalMarketValue:"1900.00", watermark:change.watermark, originalRequestRecovered:true,
    sourceScaleChange:drift.code, landedRowsPreserved:true, sqlInput:"MYSQL_FULL_ARCHIVE", originalSnapshotMatched:true,
    generator:"SYNTHETIC_MODEL", sparkVersion:run.engineVersion, sparkRuns:taskResult.attempts.length,
    regressionScenarios:run.validation.regressions.length, archivedCustomerAssets:run.rows.map(row=>row.total_assets),
    originalAndCurrentMetadataMatched:true, deliveryFiles:files.length, fileRehearsalSparkRuns:savedRehearsals.length,
    fileRehearsalCustomerAssets:rehearsal.rows.map(row=>row.total_assets), fileRehearsalRegressionCount:rehearsal.validation.regressions.length,
    testSqlExecuted:rehearsal.testSqlValidation.passed, mysqlInputProof:inputCheck.input.proof.scope,
    deliveryRequestRecovered:recoveredDelivery.id===delivery.id, fileReview:review.review.status,
    beforeReleasePublicationCount:beforeRelease.length, fileReviewAfterFixtureReview:reviewed.review.status,
    publicationCount:releases.length, scheduledSparkRuns:batches.length, triggerClock:batches[0].clockMode,
    scheduledCustomerAssets:batches.map(batch=>batch.rows.map(row=>row.total_assets)),
    monitoringEvents:monitor.monitorEventCount, openAlerts:monitor.openAlertCount, originalReleaseRecovered:true,
    agentReportIntentCalls:planningCalls.intent,agentReportPlannerCalls:planningCalls.report,agentReportStepApprovals:1,
    agentReportIntentRecovered:true,agentReportAppliedInChat:true,agentReportFiveMetrics:true,
    agentReportClarificationRecovered:true,agentReportClarificationProvenance:true,...consumption,...reports}));
});
