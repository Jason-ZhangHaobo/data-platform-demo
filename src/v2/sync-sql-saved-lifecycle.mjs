import { isDeepStrictEqual as same } from "node:util";
import { DataServiceManager } from "./data-services.mjs";
import { sha256, validateDeliveryPackage } from "./delivery.mjs";
import { checkedFrozenAssetQuality } from "./frozen-asset-quality-client.mjs";
import { frozenAssetQuality, frozenQualityOutcomeFields } from "./frozen-asset-quality.mjs";
import { inferCsvSchema, LandingStore, parseCsv } from "./ingestion.mjs";
import { checkedSyncReportLineage } from "./published-report-client.mjs";
import { publishedReportHash, resolvePublishedReportSource } from "./published-report-source.mjs";
import { publishedReportRequestKey } from "./published-report-workflow.mjs";
import { checkedPublishedReportArtifacts } from "./report-provenance.mjs";
import { publishedSqlColumnLineage } from "./sql-column-lineage.mjs";
import { syncReportAsset, syncReportLineage, syncReportFields } from "./sync-sql-report.mjs";
import { readSyncSqlInput, syncSqlLandingContext } from "./sync-sql-input.mjs";
import { archivedSyncSqlInput, materializedSyncSqlInput } from "./sync-sql-archive.mjs";
import {verifySavedMaterializedInput} from './materialized-saved-input.mjs';
import {archivedSyncInputKind,materializedSyncInputKind,syncSqlSelectionFromBinding} from './sync-sql-selection.mjs';
import { certifiedSyncSqlSource, readSyncSqlCallEvidence, readSyncSqlPaginationCoverage } from "./sync-sql-service-source.mjs";
import { assertSqlClarificationTask } from "./sql-clarification.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const time = value => typeof value === "string" ? Date.parse(value) : NaN;
const chronological = (...values) => values.map(time).every((t, i, all) => Number.isFinite(t) && (!i || all[i - 1] <= t));
const requireEvidence = (condition, stage) => {
  if (!condition) {
    const code = "SYNC_SAVED_" + stage;
    throw Object.assign(Error(code), { code });
  }
};

export function verifySavedSyncSqlInput({ read, input, context, csv, readSnapshot }) {
  if(input?.kind===materializedSyncInputKind)return verifySavedMaterializedInput({read,input,context,csv,readSnapshot});
  const source = read("offline_sync_run", input.runId), task = read("offline_sync_task", input.taskId);
  const metadata = read("source_metadata", input.metadataVersionId), revision = read("source_revision", input.sourceRevisionId);
  const config = Object.fromEntries(["sourceRevisionId", "sourceType", "metadataVersionId", "targetTable", "mode", "mapping", "keyFields", "watermarkField"]
    .map(key => [key, task[key]]));
  const contentHash = sha256(csv), parsed = parseCsv(csv), columns = inferCsvSchema(parsed);
  requireEvidence(task.mode === "FULL" && task.sourceType === "LOCAL_CSV" && revision.sourceType === "LOCAL_CSV" &&
    task.sourceRevisionId === revision.id && task.metadataVersionId === metadata.id && metadata.revisionId === revision.id &&
    task.sourceId === revision.sourceId && metadata.sourceId === revision.sourceId &&
    source.taskId === task.id && source.status === "SUCCEEDED" && source.actualExecution === true &&
    source.sourceRevisionId === revision.id && source.metadataVersionId === metadata.id && source.targetTable === input.targetTable &&
    task.targetTable === input.targetTable && task.configHash === publishedReportHash(config) && source.configHash === task.configHash &&
    metadata.contentHash === contentHash && source.sourceHash === contentHash && metadata.bytes === Buffer.byteLength(csv) &&
    metadata.rowCount === parsed.rows.length && source.readCount === parsed.rows.length && source.finalCount === input.rowCount &&
    same(columns, metadata.columns) &&
    metadata.schemaHash === publishedReportHash(columns.map(({ name, type, nullable }) => ({ name, type, nullable }))),
  "INPUT_CHANGED");
  const landing = new LandingStore();
  try {
    const replay = landing.sync({ targetTable: task.targetTable, mode: task.mode, rows: parsed.rows, mapping: task.mapping,
      keyFields: task.keyFields, sourceHash: contentHash, syncedAt: source.finishedAt });
    const replayedContext = syncSqlLandingContext(landing.readTable(task.targetTable), Object.values(task.mapping));
    requireEvidence(replay.targetHash === source.targetHash && replay.targetHash === input.targetHash &&
      replay.finalCount === input.rowCount && same(replayedContext, context), "INPUT_PROJECTION_CHANGED");
  } finally { landing.close(); }
  return { syncRunId: source.id, metadataVersionId: metadata.id, sourceRevisionId: revision.id, snapshotHash: input.snapshotHash,
    contentHash, targetHash: source.targetHash, rows: input.rowCount, finishedAt: source.finishedAt };
}

function verifyMysqlPackageInput({store, project, ingestion}, input, context) {
  const mirror=input.kind===materializedSyncInputKind && input.mode==='INCREMENTAL_MIRROR';
  requireEvidence((input.kind === archivedSyncInputKind || mirror) && typeof ingestion?.retainedRunSnapshot === 'function', 'MYSQL_ARCHIVE_REQUIRED');
  const readArchive=mirror?materializedSyncSqlInput:archivedSyncSqlInput;
  const archive = readArchive({store, project, ingestion}, input.taskId, input.runId);
  const {actorId, agentTaskId, developmentMode, snapshotId, snapshotHash} = input;
  const binding = {...archive.selection, ...archive.source, snapshotId, snapshotHash};
  requireEvidence(archive.sourceType === 'SERVER_MYSQL' && same(input, {...binding,actorId,agentTaskId,developmentMode}), 'INPUT_CHANGED');
  const frozen = readSyncSqlInput({store, project, actorId, binding});
  requireEvidence(same(frozen, context) && same(archive.context, context), 'INPUT_PROJECTION_CHANGED');

  // The standard landing receipt binds this hash of the bounded read. The
  // upstream table may have changed; this check uses only the retained batch.
  const run = store.get('offline_sync_run', input.runId, project);
  const incremental = archive.syncMode === 'INCREMENTAL_UPSERT';
  return {syncRunId:run.id, metadataVersionId:input.metadataVersionId, sourceRevisionId:input.sourceRevisionId,
    snapshotHash:input.snapshotHash, contentHash:run.sourceHash, targetHash:run.targetHash,
    rows:input.rowCount, finishedAt:run.finishedAt,
    proof:{protocol:'shuduo-mysql-archive-input-proof/v1', scope:mirror?'RETAINED_MYSQL_MIRROR_SNAPSHOT':incremental?'RETAINED_MYSQL_UPSERT_SNAPSHOT':'RETAINED_MYSQL_FULL_SNAPSHOT',
      sourceType:'SERVER_MYSQL', mode:archive.syncMode??'FULL', targetTable:input.targetTable, syncTaskId:input.taskId,
      landingReceiptHash:run.landingReceiptHash, landingSnapshotHash:input.landingSnapshotHash,
      targetRows:input.rowCount, upstreamCoverageVerified:false,
      ...(incremental?{retainedRows:archive.retainedRows}:{})}};
}

function verifyPackageInput({ read, store, project, ingestion, csv, readSnapshot }, input, context) {
  if (read("offline_sync_task", input.taskId).sourceType === "SERVER_MYSQL")
    return verifyMysqlPackageInput({ store, project, ingestion }, input, context);
  requireEvidence(typeof csv === "string", "SOURCE_CSV_REQUIRED");
  return verifySavedSyncSqlInput({ read, input, context, csv, readSnapshot });
}

// A package input check is usable before publication and never attests lifecycle completion.
export function verifySavedSyncSqlPackageInput({store,project,actor,originalPackage,packageDigest,csv,readSnapshot,ingestion}) {
  requireEvidence(digest.test(packageDigest??'')&&typeof project==='string'&&project.length>0&&typeof actor==='string'&&actor.length>0,'SELECTION_INVALID');
  const plan=validateDeliveryPackage(originalPackage,packageDigest),input=plan.source?.syncInput;
  requireEvidence(input?.actorId===actor,'AGENT_SOURCE_REQUIRED');
  requireEvidence(plan.source.projectId===project,'INPUT_PROJECT_CHANGED');
  const read=(kind,id)=>{const value=store.get(kind,id,project);requireEvidence(value?.id===id&&value.projectId===project,'RECORD_MISSING');return value;};
  const origin = verifyPackageInput({read,store,project,ingestion,csv,readSnapshot},input,plan.fixtures.context);
  const result={protocol:'shuduo-saved-sync-sql-input/v1',status:'VERIFIED',scope:'LOCAL_SAVED_INPUT_ONLY',
    packageDigest,input:origin,
    provenance:{developmentMode:input.developmentMode,newSparkRuns:0,newModelCalls:0,cloudRequests:0,
      publicDeployed:false,countsTowardLiveEvaluation:false,agentIndependentE2E:false,fullLifecycleE2E:false}};
  return {...result,evidenceDigest:publishedReportHash(result)};
}

async function verifyPages({ calls, read, expectedRows, batch }) {
  requireEvidence(calls.length > 0 && calls.every(call => call.applicationStatus === "REVOKED"), "APPLICATION_NOT_REVOKED");
  const proofs = new Map(calls.map(proof=>[proof.callId,proof]));
  const appFor = id=>read("service_app",id);
  const logs = calls.map(proof=>read("service_call",proof.callId)).filter(log=>{
    const app=appFor(log.applicationId);
    return app.status==='REVOKED' && chronological(batch.finishedAt,log.startedAt,log.finishedAt,app.revokedAt);
  });
  return Promise.all(["DAPI", "XAPI"].map(async type => {
    const versions = new Set(logs.filter(log=>proofs.get(log.id).serviceType===type).map(log=>log.serviceVersionId));
    for (const versionId of versions) {
      const version=read("data_service_version",versionId);
      const children=type==='XAPI'?version.steps.map(step=>read("data_service_version",step.dapiVersionId)):[version];
      if (!children.length || !children.every(child=>child.sourceReleaseRunId===batch.id) ||
          type==='XAPI'&&!syncReportFields.every(field=>children.some(child=>child.fields.includes(field)))) continue;
      const checked=await readSyncSqlPaginationCoverage({entry:{status:'VERIFIED',sourceRunIds:[batch.id],
        serviceId:version.serviceId,versionId,configHash:version.configHash},expectedRows,calls:logs,application:appFor,
        recheckCall:(_serviceId,callId)=>proofs.get(callId),includeCallIds:true});
      if (checked?.status!=='COMPLETE') continue;
      return {type,versionId,applicationId:checked.applicationId,status:'REVOKED',
        pages:checked.verifiedCallIds.map((callId,index)=>{
          const proof=proofs.get(callId);
          return {callId,page:checked.verifiedPages[index],rows:proof.rowCount,resultHash:proof.resultHash};
        })};
    }
    requireEvidence(false,"CALL_PAGE_COVERAGE");
  }));
}

async function savedConsumptionHandoff({store,project,manager,read,batches,certify,releaseId,packageDigest,requestId,input,origin}) {
  const records = [];
  for (const batch of batches) {
    const source = certify(batch);
    requireEvidence(source, "BATCH_RESULT_CHANGED");
    const proofs = (await readSyncSqlCallEvidence({store,project,manager,evidence:source.sourceEvidence}))
      .filter(call => call.applicationStatus === "REVOKED" && call.coverage === undefined);
    const byCall = new Map(proofs.map(proof => [proof.callId,proof]));
    const logs = proofs.map(proof=>read("service_call",proof.callId))
      .filter(log=>chronological(batch.finishedAt,log.startedAt,log.finishedAt,read("service_app",log.applicationId).revokedAt));
    const versions = [];
    for (const versionId of [...new Set(logs.map(log=>log.serviceVersionId))].sort()) {
      const version = read("data_service_version",versionId);
      requireEvidence(["DAPI","XAPI"].includes(version.serviceType) && ["PUBLISHED","RETIRED"].includes(version.status), "CALL_SOURCE_CHANGED");
      const children = version.serviceType === "XAPI" ? version.steps.map(step=>read("data_service_version",step.dapiVersionId)) : [version];
      requireEvidence(children.length > 0 && children.every(child=>child.sourceReleaseRunId===batch.id),"CALL_SOURCE_CHANGED");
      const fullAssetComposition = version.serviceType === "XAPI" &&
        syncReportFields.every(field=>children.some(child=>child.fields.includes(field)));
      const pagination = await readSyncSqlPaginationCoverage({
        entry:{status:"VERIFIED",sourceRunIds:[batch.id],serviceId:version.serviceId,versionId,configHash:version.configHash},
        expectedRows:source.expected.length,calls:logs,application:id=>read("service_app",id),
        recheckCall:(_serviceId,callId)=>byCall.get(callId),
      });
      if (pagination) versions.push({serviceId:version.serviceId,versionId,type:version.serviceType,
        versionStatus:version.status,fullAssetComposition, ...pagination});
    }
    const pass = type => versions.some(version=>version.type===type && version.status==="COMPLETE" &&
      (type==="DAPI" || version.fullAssetComposition));
    const monitorEvent = store.list("monitor_event",project).find(event=>event.releaseRunId===batch.id && event.type==="BATCH_SUCCEEDED");
    records.push({batchId:batch.id,sequence:batch.sequence,monitorEventId:monitorEvent.id,
      status:pass("DAPI")&&pass("XAPI")?"VERIFIED":"PENDING",versions});
  }
  const result = {protocol:origin?.proof?"shuduo-saved-sync-consumption/v2":"shuduo-saved-sync-consumption/v1",...(origin?.proof?{input:origin}:{}),scope:"LOCAL_SAVED_EVIDENCE",
    status:records.every(record=>record.status==="VERIFIED")?"VERIFIED":"PENDING",
    releaseId,packageDigest,requestId,snapshotHash:input.snapshotHash,batches:records,
    provenance:{developmentMode:input.developmentMode,newSparkRuns:0,newModelCalls:0,cloudRequests:0,
      publicDeployed:false,countsTowardLiveEvaluation:false,agentIndependentE2E:false}};
  return {...result,evidenceDigest:publishedReportHash(result)};
}

export function verifySavedFrozenAssetQuality({ store, project, batch, proof, download }) {
  const source = proof.sourceEvidence;
  const asset = syncReportAsset(batch, proof, publishedReportHash);
  const expected = { assetId: asset.id, batchId: batch.id, releaseId: batch.releaseId, snapshotHash: source.snapshotHash,
    evidenceHash: asset.evidenceHash, rowCount: asset.rowCount };
  let saved;
  try {
    saved = checkedFrozenAssetQuality(frozenAssetQuality({ store, project, batch, asset, source }), expected);
  } catch(error) {
    if (error.code==='FROZEN_ASSET_QUALITY_CHRONOLOGY_CHANGED') requireEvidence(false,"QUALITY_CHRONOLOGY_CHANGED");
    if (error.code==='FROZEN_ASSET_QUALITY_OUTCOME_CHANGED') requireEvidence(false,"QUALITY_OUTCOME_CHANGED");
    requireEvidence(false, "QUALITY_RECORD_CHANGED");
  }
  if (download !== undefined) {
    let archived;
    try { archived = checkedFrozenAssetQuality(download, expected); }
    catch { requireEvidence(false, "QUALITY_DOWNLOAD_CHANGED"); }
    requireEvidence(same(saved, archived), "QUALITY_DOWNLOAD_CHANGED");
  }
  const basis = { ...expected, ruleSet: saved.ruleSet, basisDigest: saved.basisDigest, status: saved.status };
  if (saved.status === "PENDING") return basis;
  const checks = saved.checks.map(({id,...outcome})=>({id,...Object.fromEntries(frozenQualityOutcomeFields.map(key=>[key,outcome[key]]))}));
  return { ...basis, checkId: saved.checkId, receiptDigest: saved.receiptDigest, checkedAt: saved.checkedAt, checks };
}

export async function verifySavedSyncSqlLifecycle({ store, businessStore, reportStore, project, actor,
  releaseId, packageDigest, requestId, csv, originalPackage, lineages, qualityReceipts, readSnapshot, ingestion, consumptionOnly = false, timeUnitMs = 1000 }) {
  requireEvidence(uuid.test(releaseId ?? "") && digest.test(packageDigest ?? "") &&
    typeof requestId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(requestId) &&
    (consumptionOnly || Array.isArray(lineages) && lineages.length === 2) &&
    Number.isSafeInteger(timeUnitMs) && timeUnitMs >= 1, "SELECTION_INVALID");
  const read = (kind, id) => {
    const value = typeof id === "string" && store.get(kind, id, project);
    requireEvidence(value?.id === id && value.projectId === project, "RECORD_MISSING");
    return value;
  };
  const release = read("release", releaseId), bundle = read("delivery_package", release.packageId);
  requireEvidence(release.packageDigest === packageDigest && bundle.digest === packageDigest &&
    same(originalPackage, { manifest: bundle.manifest, files: bundle.files, digest: bundle.digest }), "PACKAGE_CHANGED");
  const plan = validateDeliveryPackage(bundle, packageDigest), source = plan.source, input = source.syncInput;
  requireEvidence(input?.actorId === actor && ["LIVE_MODEL", "SYNTHETIC_MODEL"].includes(input.developmentMode), "AGENT_SOURCE_REQUIRED");
  const task = read("agent", input.agentTaskId), development = read("run", source.runId);
  const approval = read("release_approval", release.approvalId), review = read("delivery_review", approval.reviewId);
  const rehearsal = read("delivery_verification", approval.rehearsalId);
  const key = `${project}:agent:${requestId}`, ledger = store.db.prepare("SELECT signature,result_id FROM idempotency WHERE key=?").get(key);
  if (task.clarification) assertSqlClarificationTask(task,{store,project,allowSyncInput:true});
  const requestSource = task.clarification ? {clarification:task.clarification.digest} : {syncInput:syncSqlSelectionFromBinding(input)};
  requireEvidence(ledger?.result_id === task.id && ledger.signature === sha256(JSON.stringify({
    message: task.message, language: task.language, currentCode: task.initialSql, contextId: task.contextId, ...requestSource,
  })) && task.mode === input.developmentMode && task.language === "SPARK_SQL" &&
    task.fullLifecycleE2E === false && source.requirement?.taskId === task.id, "REQUEST_CHANGED");
  const origin = verifyPackageInput({read,store,project,ingestion,csv,readSnapshot},input,plan.fixtures.context);
  const trace = plan.order.map(({ id, kind }) => ({ id, kind, status: "SUCCEEDED" }));
  requireEvidence(same(rehearsal.workflowTrace, trace) && chronological(origin.finishedAt, task.createdAt,
    development.startedAt, development.finishedAt, rehearsal.startedAt, rehearsal.finishedAt, review.reviewedAt,
    approval.approvedAt, release.activatedAt), "DEVELOPMENT_OR_REVIEW_CHANGED");

  const certify = run => certifiedSyncSqlSource({ store, project, run, enabled: true, timeUnitMs });
  const manager = new DataServiceManager({ store, businessStore, project, syncSourceFor: certify,
    releaseRunFor: id => read("release_run", id) });
  const batches = store.list("release_run", project).filter(batch => batch.releaseId === releaseId)
    .sort((a, b) => a.sequence - b.sequence);
  requireEvidence(batches.length === 2, "BATCH_SELECTION_CHANGED");
  if (consumptionOnly) return savedConsumptionHandoff({store,project,manager,read,batches,certify,releaseId,packageDigest,requestId,input,origin});
  requireEvidence(new Set(lineages.map(item => item?.source?.batchId)).size === 2, "BATCH_SELECTION_CHANGED");
  const qualityEnabled = qualityReceipts !== undefined;
  if (qualityEnabled) requireEvidence(Array.isArray(qualityReceipts) && qualityReceipts.length <= batches.length &&
    new Set(qualityReceipts.map(receipt => receipt?.batchId)).size === qualityReceipts.length &&
    qualityReceipts.every(receipt => batches.some(batch => batch.id === receipt?.batchId)), "QUALITY_BATCH_SELECTION_CHANGED");
  const qualityBatches = [];
  const records = [];
  for (const batch of batches) {
    const proof = certify(batch), archived = lineages.find(item => item?.source?.batchId === batch.id);
    requireEvidence(proof && archived && same(batch.workflowTrace, trace), "BATCH_RESULT_CHANGED");
    const request = await checkedSyncReportLineage(archived);
    const reportKey = publishedReportRequestKey(project, actor, request.requestId);
    const reportLedger = store.db.prepare("SELECT signature,result_id FROM idempotency WHERE key=?").get(reportKey);
    const record = read("published_report_creation", reportLedger?.result_id);
    requireEvidence(record.actorId === actor && record.requestId === request.requestId && record.status === "SUCCEEDED" &&
      reportLedger.signature === publishedReportHash(record.input) && same(record.input.source, request.source), "REPORT_REQUEST_CHANGED");
    const artifacts = checkedPublishedReportArtifacts({ store, project, reportStore, record });
    const resolved = resolvePublishedReportSource({ store, project, source: request.source, actorId: actor, allowSync: true, timeUnitMs });
    requireEvidence(same(resolved.sourceEvidence, proof.sourceEvidence) && chronological(batch.finishedAt, artifacts.snapshot.createdAt, artifacts.run.createdAt),
      "REPORT_BATCH_CHANGED");
    const calls = await readSyncSqlCallEvidence({ store, project, manager, evidence: proof.sourceEvidence });
    const rebuilt = syncReportLineage({ record, artifacts, resolved, batch, calls, hash: publishedReportHash });
    requireEvidence(same(request, rebuilt), "REPORT_DOWNLOAD_CHANGED");
    if (qualityEnabled) qualityBatches.push(verifySavedFrozenAssetQuality({ store, project, batch, proof,
      download: qualityReceipts.find(receipt => receipt.batchId === batch.id) }));
    const column = publishedSqlColumnLineage({ store, project, run: batch, assetId: rebuilt.snapshot.assetId });
    requireEvidence(column.status === "COMPLETE" && column.fields.length === syncReportFields.length &&
      column.fields.every(field => field.status === "RESOLVED"), "COLUMN_LINEAGE_UNPROVEN");
    const event = store.list("monitor_event", project).find(item => item.releaseRunId === batch.id && item.type === "BATCH_SUCCEEDED");
    records.push({ batchId: batch.id, sequence: batch.sequence, engineVersion: batch.engineVersion, monitorEventId: event.id,
      outputHash: publishedReportHash(batch.rows), columnFields: column.fields.map(field => field.target),
      consumption: await verifyPages({ calls, read, expectedRows: proof.expected.length, batch }),
      report: { requestId: record.requestId, runId: artifacts.run.id, snapshotHash: artifacts.snapshot.contentHash, lineageDigest: rebuilt.digest } });
  }
  requireEvidence(new Set(records.map(item => item.report.runId)).size === 2 &&
    time(batches[0].finishedAt) <= time(batches[1].triggeredAt), "BATCH_CHRONOLOGY_CHANGED");
  const qualityStatus = qualityBatches.some(batch => batch.status === "FAILED") ? "FAILED" :
    qualityBatches.some(batch => batch.status === "PENDING") ? "PENDING" : "PASSED";
  const result = { protocol: origin.proof ? "shuduo-saved-sync-sql-lifecycle/v3" : qualityEnabled ? "shuduo-saved-sync-sql-lifecycle/v2" : "shuduo-saved-sync-sql-lifecycle/v1",
    status: qualityStatus === "PASSED" ? "VERIFIED" : qualityStatus, scope: "LOCAL_SAVED_EVIDENCE",
    input: origin, requirement: { requestId, taskId: task.id, digest: source.requirement.basisDigest },
    development: { runId: development.id, revisionId: source.revisionId, sqlHash: source.sqlHash, engineVersion: development.engineVersion },
    rehearsal: { id: rehearsal.id, fileCount: Object.keys(bundle.files).length, testSqlHash: sha256(bundle.files["tests.sql"]) },
    review: { id: review.id, approvalId: approval.id, scope: approval.scope, humanReviewVerified: false },
    publication: { releaseId, packageDigest, businessDate: plan.fixtures.context.businessDate, batches: records },
    ...(qualityEnabled ? { quality: { status: qualityStatus, batches: qualityBatches } } : {}),
    provenance: { developmentMode: input.developmentMode, newSparkRuns: 0, newModelCalls: 0, cloudRequests: 0,
      publicDeployed: false, countsTowardLiveEvaluation: false, agentIndependentE2E: false } };
  return { ...result, evidenceDigest: publishedReportHash(result) };
}
