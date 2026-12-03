import { createHash } from "node:crypto";
import { cloudV3CheckpointCase } from "./cloud-v3-case-selection.mjs";
import { readCheckpoint, stop, uuid } from "./live-lifecycle-checkpoint.mjs";
import { publicationConsumptionProtocol, validPublicationObservedCall } from "./publication-history-export.mjs";

const id = value => typeof value === "string" && uuid.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const time = value => typeof value === "string" ? Date.parse(value) : NaN;
const releaseStatuses = new Set(["WAITING_SCHEDULER", "RUNNING_CLOUD_TEST", "ACTIVE_CLOUD_TEST", "COMPLETED_CLOUD_TEST", "CANCELLED", "FAILED", "ROLLED_BACK"]);
const terminal = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const batchStatuses = new Set(["SCHEDULED", "QUEUED", "RUNNING", ...terminal]);
const bindings = ["packageId", "packageDigest", "reviewDigest", "sourceKind", "sourceAgentTaskId", "sourceRunId"];

function compareConsumption(consumption, runs, saved, invalid) {
  if (consumption?.protocol !== publicationConsumptionProtocol || Object.keys(consumption).length !== 2 ||
      !Array.isArray(consumption.batches) || consumption.batches.length !== 2) invalid();
  const seen = new Set();
  return consumption.batches.map((batch,index) => {
    const run = runs[index];
    if (batch?.batchId !== run.id || batch.sequence !== run.sequence || Object.keys(batch).length !== 4 ||
        !["READ","UNAVAILABLE","TRUNCATED"].includes(batch.status) || !Array.isArray(batch.calls) || batch.calls.length > 20 ||
        (batch.status === "UNAVAILABLE" && batch.calls.length)) invalid();
    for (const call of batch.calls) {
      if (!validPublicationObservedCall(call) || !(time(run.finishedAt) <= time(call.finishedAt)) || seen.has(call.callIdDigest)) invalid();
      seen.add(call.callIdDigest);
    }
    const proof = saved?.[run.id];
    const services = ["DAPI","XAPI"].map(type => {
      const observed = batch.calls.filter(call => call.type === type);
      const key = type.toLowerCase();
      const matchesSaved = proof && observed.some(call => call.sourceDigest === proof.sourceDigest &&
        call.callIdDigest === proof[key+"CallIdDigest"] && call.rowsDigest === proof[key+"RowsDigest"] && call.applicationStatus === "REVOKED");
      return {type,observedCalls:observed.length,revokedCalls:observed.filter(call=>call.applicationStatus==="REVOKED").length,
        completePaginationCalls:observed.filter(call=>call.paginationComplete).length,
        savedCall:!proof ? "NO_CHECKPOINT_EVIDENCE" : matchesSaved ? "MATCHED" : "NOT_OBSERVED"};
    });
    return {sequence:run.sequence,status:batch.status,services};
  });
}

export function comparePublicationHistoryFile(checkpointPath, historyPath) {
  const { item } = cloudV3CheckpointCase(readCheckpoint(checkpointPath, { privateFile: true }).state);
  const publication = item.actions?.publication;
  const invalid = () => stop("附件与原发布、批次或已保存监控不一致，请核对同一发布的原回执");
  if (publication?.status !== "CONFIRMED" || !Array.isArray(publication.batchIds) || publication.batchIds.length !== 2 ||
      new Set(publication.batchIds).size !== 2 ||
      ![item.taskId, item.code?.revisionId, publication.id, publication.packageId, publication.sourceRunId,
        publication.verificationId, ...publication.batchIds].every(id) ||
      ![item.code.revisionHash, publication.packageDigest, publication.reviewDigest].every(digest))
    stop("原检查点尚未绑定已确认发布、代码版本和两个批次");

  let file;
  try { file = readCheckpoint(historyPath); }
  catch { stop("请选择可读取的原发布监控 JSON 附件"); }
  const { release, runs, alerts, events, monitoringVerified, consumption } = file.state ?? {};
  const source = { id: publication.id, sourceAgentTaskId: item.taskId, sourceRevisionId: item.code.revisionId,
    sourceCodeHash: item.code.revisionHash, packageId: publication.packageId, packageDigest: publication.packageDigest,
    reviewDigest: publication.reviewDigest, sourceRunId: publication.sourceRunId, verificationId: publication.verificationId,
    scope: "PRIVATE_CLOUD_TEST", sourceKind: "AGENT", runCount: 2 };
  if (file.state?.readMode !== "SAVED_HISTORY" || !releaseStatuses.has(release?.status) ||
      Object.entries(source).some(([key, value]) => release[key] !== value) ||
      (monitoringVerified !== undefined && typeof monitoringVerified !== "boolean") ||
      !Array.isArray(runs) || runs.length !== 2 || !Array.isArray(events) || !Array.isArray(alerts)) invalid();

  const ordered = publication.batchIds.map((batchId, index) => {
    const run = runs.find(row => row?.id === batchId && row.sequence === index + 1);
    const previous = publication.monitoringObservation?.batches?.find(row => row.id === batchId);
    if (!run || run.releaseId !== release.id || bindings.some(key => run[key] !== source[key]) ||
        !batchStatuses.has(run.status) || typeof run.schedulerTriggered !== "boolean" ||
        (run.status === "SCHEDULED" && run.schedulerTriggered) ||
        (["RUNNING", "SUCCEEDED"].includes(run.status) && !run.schedulerTriggered) ||
        (terminal.has(previous?.status) && run.status !== previous.status)) invalid();
    return run;
  });
  if (alerts.some(alert => !id(alert?.id) || !["OPEN", "RESOLVED"].includes(alert.status) ||
      (alert.releaseId !== undefined && alert.releaseId !== release.id))) invalid();

  const openAlerts = alerts.filter(alert => alert.status === "OPEN").length;
  if (monitoringVerified === true) {
    if (release.status !== "COMPLETED_CLOUD_TEST" || release.health !== "HEALTHY" || openAlerts) invalid();
    const observed = ordered.map(run => {
      const completed = events.filter(event => event?.type === "BATCH_SUCCEEDED" && event.releaseRunId === run.id);
      const [event] = completed;
      const triggeredAt = time(run.triggeredAt), finishedAt = time(run.finishedAt), observedAt = time(event?.observedAt);
      if (run.status !== "SUCCEEDED" || run.engine !== "Apache Spark" || run.mainSqlExecuted !== true ||
          run.testSqlValidation?.passed !== true || run.validation?.passed !== true || completed.length !== 1 ||
          !id(event?.id) || event.releaseId !== release.id || event.packageDigest !== release.packageDigest ||
          event.status !== "SUCCEEDED" || !Number.isFinite(observedAt) || !(triggeredAt <= finishedAt && finishedAt <= observedAt) ||
          (publication.approvalTiming && !(time(publication.approvalTiming.approvedAt) <= triggeredAt))) invalid();
      return event;
    });
    if (observed[0].id === observed[1].id || (publication.monitoring &&
        (publication.monitoring.length !== 2 || observed.some((event, index) => {
          const previous = publication.monitoring[index];
          return previous?.batchId !== event.releaseRunId || previous.eventId !== event.id || previous.observedAt !== event.observedAt;
        })))) invalid();
  } else if (publication.monitoring) invalid();
  if (consumption !== undefined && monitoringVerified !== true) invalid();
  const consumptionBatches = consumption === undefined ? undefined : compareConsumption(consumption,ordered,item.consumption,invalid);

  return {
    scope: "OFFLINE_ATTACHMENT_COMPARISON", attachmentSha256: createHash("sha256").update(file.text).digest("hex"),
    releaseStatus: release.status,
    monitoring: monitoringVerified === true ? "MATCHED" : openAlerts || ordered.some(run => run.status === "FAILED") ? "NEEDS_ATTENTION" : "UNCONFIRMED",
    batches: ordered.map(({sequence,status,schedulerTriggered}) => ({sequence,status,schedulerTriggered})),
    ...(consumptionBatches ? {consumption:{scope:"OFFLINE_PLATFORM_OBSERVATION",batches:consumptionBatches}} : {}),
    openAlerts, authenticatedReadbackRequired: true,
  };
}
