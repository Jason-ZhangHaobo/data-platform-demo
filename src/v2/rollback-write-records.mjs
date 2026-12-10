const protocol = "shuduo-rollback-write-records/v1";
export const settledRemoteJobStatuses = Object.freeze(["SUCCEEDED", "FAILED", "VALIDATION_FAILED", "CANCELLED"]);
const completedJobs = new Set(settledRemoteJobStatuses);
const incompleteJobs = new Set(["QUEUED", "RUNNING", "CANCELLING", "INTERRUPTED", "SCHEDULED"]);
const pendingModelStages = new Set(["MODEL_IN_FLIGHT", "MODEL_OUTCOME_UNKNOWN"]);
const inactiveGrants = new Set(["CANCELLED", "EXPIRED", "PAUSED", "NEEDS_CONFIRMATION", "COMPLETED"]);
const pendingAgentWakes = new Set(["PREPARED", "SENT", "CLAIMED"]);
const completedDispatchStates = new Set(["ADVANCED", "IDLE", "STEP_FAILED"]);
export const settledServiceCallOutcomes = Object.freeze(["SUCCEEDED", "FAILED", "TIMED_OUT", "RATE_LIMITED"]);
export const settledServiceTestStatuses = Object.freeze(["PASSED", "FAILED"]);
const completedSignedWakes = {
  publication_wake: "RELEASED",
  rehearsal_wake: "BATCH_RESERVED",
  agent_consumption_wake: "COMPLETED",
};
export const modelRecordKinds = Object.freeze(["agent", "service_agent_plan"]);
export const remoteRecordKinds = Object.freeze(["run", "agent_delivery_task", "manual_delivery_task", "release_run"]);
export const rollbackRecordKinds = Object.freeze([
  "agent_background", "agent_wake", "agent_tick", "cloud_release_tick", "service_call", "data_service_test", ...Object.keys(completedSignedWakes),
  ...modelRecordKinds, ...remoteRecordKinds,
]);

const validRevision = value => Number.isSafeInteger(value) && value >= 0;
const confirmedStore = value => value?.healthy === true && typeof value.dirty === "boolean" && validRevision(value.remoteRevision);

export function persistedWriteRecords({ store, project, now }) {
  const pending = { activeBackgroundGrants: 0, agentWakes: 0, signedWakes: 0, releaseTicks: 0,
    dispatchTicks: 0, serviceCalls: 0, serviceTests: 0, modelResults: 0, remoteResults: 0 };
  let unrecognizedStates = 0, scheduledBatches = 0;
  for (const grant of store.list("agent_background", project)) {
    if (grant.status === "ACTIVE" && Number.isFinite(grant.expiresAt)) {
      if (grant.expiresAt > now) pending.activeBackgroundGrants++;
    } else if (!inactiveGrants.has(grant.status)) unrecognizedStates++;
  }
  for (const wake of store.list("agent_wake", project)) {
    if (pendingAgentWakes.has(wake.status)) pending.agentWakes++;
    else if (wake.status !== "DONE") unrecognizedStates++;
  }
  for (const [kind, completed] of Object.entries(completedSignedWakes)) {
    for (const wake of store.list(kind, project)) {
      if (wake.state === "DELIVERY_UNKNOWN" || wake.state === "QUEUED") pending.signedWakes++;
      else if (wake.state !== completed) unrecognizedStates++;
    }
  }
  for (const tick of store.list("cloud_release_tick", project)) {
    if (tick.status === "RUNNING") pending.releaseTicks++;
    else if (tick.status !== "COMPLETED") unrecognizedStates++;
  }
  for (const tick of store.list("agent_tick", project)) {
    if (tick.result === undefined && tick.finishedAt === undefined) pending.dispatchTicks++;
    else if (!completedDispatchStates.has(tick.result?.state) ||
        !Number.isSafeInteger(tick.finishedAt) || tick.finishedAt <= 0) unrecognizedStates++;
  }
  for (const call of store.list("service_call", project)) {
    if (call.outcome === "PENDING") pending.serviceCalls++;
    else if (!settledServiceCallOutcomes.includes(call.outcome)) unrecognizedStates++;
  }
  for (const test of store.list("data_service_test", project)) {
    if (test.status === "RUNNING") pending.serviceTests++;
    else if (!settledServiceTestStatuses.includes(test.status)) unrecognizedStates++;
  }
  for (const kind of modelRecordKinds) {
    for (const record of store.list(kind, project)) if (pendingModelStages.has(record.stage)) pending.modelResults++;
  }
  for (const kind of remoteRecordKinds) {
    for (const record of store.list(kind, project)) {
      if (kind === "release_run" && record.status === "SCHEDULED") scheduledBatches++;
      if (record.resultUnknown === true || record.stage === "WORKER_RESULT_UNCONFIRMED" ||
          record.remoteSubmission && incompleteJobs.has(record.status)) pending.remoteResults++;
      else if (record.remoteSubmission && !completedJobs.has(record.status)) unrecognizedStates++;
    }
  }

  return { pending, scheduledBatches, unrecognizedStates };
}

// This inventory describes committed control-plane records and the current
// process. OSS/Worker queues, other instances and future events are unobserved.
export function rollbackWriteRecords({ store, project, metadata, persistence, activeOperations, now = Date.now() }) {
  const scope = "CONTROL_PLANE_RECORDS";
  if (persistence?.healthy !== true || !confirmedStore(metadata) || !confirmedStore(persistence.dataState) ||
      !validRevision(activeOperations) || !Number.isFinite(now)) return { protocol, scope, status: "UNCONFIRMED" };
  const records = persistedWriteRecords({ store, project, now });
  const pending = { activeOperations, ...records.pending, persistencePending: metadata.dirty || persistence.dataState.dirty };
  const status = records.unrecognizedStates ? "UNCONFIRMED"
    : Object.values(pending).some(Boolean) ? "PENDING_RECORDS" : "NO_PENDING_RECORDS";
  return { protocol, scope, status, ...records, pending,
    revisions: { metadata: metadata.remoteRevision, dataState: persistence.dataState.remoteRevision } };
}
