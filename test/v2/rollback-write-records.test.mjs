import test from "node:test";
import assert from "node:assert/strict";
import { rollbackWriteRecords } from "../../src/v2/rollback-write-records.mjs";

test("rollback evidence separates registered future schedules, active records and unknown states", () => {
  const documents = {};
  const metadata = { healthy: true, dirty: false, remoteRevision: 2 };
  const persistence = { healthy: true, dataState: { healthy: true, dirty: false, remoteRevision: 3 } };
  const snapshot = (activeOperations = 0) => rollbackWriteRecords({ store: { list: kind => documents[kind] ?? [] },
    project: "fictional-project", metadata, persistence, activeOperations, now: 1000 });
  assert.equal(snapshot().status, "NO_PENDING_RECORDS");
  documents.agent_background = [{ status: "ACTIVE", expiresAt: 999 }, { status: "COMPLETED" }];
  documents.agent_wake = [{ status: "DONE" }];
  documents.release_run = [{ status: "SCHEDULED" }, { status: "FAILED", remoteSubmission: {} }];
  assert.equal(snapshot().status, "NO_PENDING_RECORDS");
  assert.equal(snapshot().scheduledBatches, 1);
  documents.agent_background.push({ status: "ACTIVE", expiresAt: 1001 });
  documents.agent_wake.push({ status: "PREPARED" }, { status: "CLAIMED" });
  documents.run = [{ status: "INTERRUPTED", remoteSubmission: {} }];
  documents.agent_delivery_task = [{ status: "RUNNING", remoteSubmission: {} }];
  documents.release_run.push({ status: "CANCELLED", resultUnknown: true });
  documents.rehearsal_wake = [{ state: "BATCH_RESERVED" }, { state: "QUEUED" }];
  documents.agent_consumption_wake = [{ state: "COMPLETED" }];
  documents.cloud_release_tick = [{ status: "RUNNING" }, { status: "COMPLETED" }];
  documents.agent = [{ stage: "MODEL_OUTCOME_UNKNOWN" }];
  documents.service_agent_plan = [{ stage: "MODEL_IN_FLIGHT" }];
  const observed = snapshot(1);
  assert.equal(observed.status, "PENDING_RECORDS");
  assert.deepEqual(observed.pending, { activeOperations: 1, activeBackgroundGrants: 1, agentWakes: 2, signedWakes: 1,
    releaseTicks: 1, modelResults: 2, remoteResults: 3, persistencePending: false });
  documents.agent_wake.push({ status: "fictional-unknown" });
  assert.equal(snapshot().status, "UNCONFIRMED");
  assert.equal(snapshot().unrecognizedStates, 1);
  assert.equal(JSON.stringify(snapshot()).includes("fictional"), false);
  delete persistence.dataState.dirty;
  assert.equal(snapshot().status, "UNCONFIRMED");
  assert.equal(snapshot().pending, undefined);
});
