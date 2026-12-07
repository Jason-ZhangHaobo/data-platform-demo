import { checkedPublicationConsumptionBatches, compareFundAgentConsumption } from "./publication-consumption-check.mjs";

const id = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const time = value => typeof value === "string" ? Date.parse(value) : NaN;
const releaseStatuses = new Set(["WAITING_SCHEDULER", "RUNNING_CLOUD_TEST", "ACTIVE_CLOUD_TEST", "COMPLETED_CLOUD_TEST", "CANCELLED", "FAILED", "ROLLED_BACK"]);
const terminal = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const batchStatuses = new Set(["SCHEDULED", "QUEUED", "RUNNING", ...terminal]);
const bindings = ["packageId", "packageDigest", "reviewDigest", "sourceKind", "sourceAgentTaskId", "sourceRunId"];

function compareConsumption(consumption, runs, saved, invalid) {
  return checkedPublicationConsumptionBatches(consumption,runs,invalid).map((batch,index) => {
    const run = runs[index];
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

export function comparePublicationHistoryEvidence(value, source, publication, savedConsumption, invalid) {
  const { release, runs, alerts, events, monitoringVerified, consumption, agentConsumption } = value ?? {};
  if (value?.readMode !== "SAVED_HISTORY" || !releaseStatuses.has(release?.status) ||
      Object.entries(source).some(([key, value]) => release[key] !== value) ||
      (monitoringVerified !== undefined && typeof monitoringVerified !== "boolean") ||
      !Array.isArray(runs) || runs.length !== 2 || !Array.isArray(events) || !Array.isArray(alerts)) invalid();

  const ordered = publication.batchIds.map((batchId, index) => {
    const run = runs.find(row => row?.id === batchId && row.sequence === index + 1);
    const previous = publication.monitoringObservation?.batches?.find(row => row.id === batchId);
    if (!run || run.releaseId !== release.id || bindings.some(key => run[key] !== release[key]) ||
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
    if (observed[0].id === observed[1].id || time(observed[0].observedAt) > time(ordered[1].triggeredAt) ||
        (publication.monitoring &&
        (publication.monitoring.length !== 2 || observed.some((event, index) => {
          const previous = publication.monitoring[index];
          return previous?.batchId !== event.releaseRunId || previous.eventId !== event.id || previous.observedAt !== event.observedAt;
        })))) invalid();
  } else if (publication.monitoring) invalid();
  if (consumption !== undefined && monitoringVerified !== true) invalid();
  const consumptionBatches = consumption === undefined ? undefined : compareConsumption(consumption,ordered,savedConsumption,invalid);
  if(agentConsumption!==undefined&&(!date(release.fundBusinessDate)||monitoringVerified!==true))invalid();
  const agentBatches=agentConsumption===undefined?undefined:compareFundAgentConsumption(agentConsumption,ordered,consumption,invalid);

  return {
    releaseStatus: release.status,
    monitoring: monitoringVerified === true ? "MATCHED" : openAlerts || ordered.some(run => run.status === "FAILED") ? "NEEDS_ATTENTION" : "UNCONFIRMED",
    batches: ordered.map(({sequence,status,schedulerTriggered}) => ({sequence,status,schedulerTriggered})),
    ...(consumptionBatches ? {consumption:{scope:"OFFLINE_PLATFORM_OBSERVATION",batches:consumptionBatches}} : {}),
    ...(agentBatches ? {agentConsumption:{scope:"OFFLINE_PLATFORM_OBSERVATION",batches:agentBatches}} : {}),
    openAlerts,
  };
}

function date(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time(value)) &&
    new Date(value).toISOString().slice(0,10) === value;
}
