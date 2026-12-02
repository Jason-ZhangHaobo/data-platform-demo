import test from "node:test";
import assert from "node:assert/strict";
import { rollbackWriteRecords } from "../../src/v2/rollback-write-records.mjs";
import { readPersistedWriters } from "../../scripts/read-persisted-writers.mjs";
import { PROJECT } from "../../src/v2/request-scope.mjs";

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

test("legacy metadata can be observed through one bounded SELECT without upgrading the control plane", async () => {
  const first = { revision: "7", observed_at_ms: "1000", snapshot_matches: 1, record_matches: 1, record_valid: 1,
    job_status: "SCHEDULED", job_stage: null, signed_state: null, expires_at: null,
    kind: "release_run", remote_kind: null, unknown_kind: null, result_unknown: null };
  let rows = [first], calls = 0;
  const connection = { execute: async ({ sql, timeout }, params) => {
    calls++;
    assert.match(sql.trim(), /^SELECT /);
    assert.match(sql, /LIMIT 4097/);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|GRANT)\b/i);
    assert.doesNotMatch(sql, /\bas (?:password|token|sql|payload)\b/i);
    assert.equal(timeout, 6000);
    assert.deepEqual(params, [PROJECT]);
    return [rows];
  }};
  const observed = () => readPersistedWriters(connection);
  const idle = await observed();
  assert.equal(calls, 1);
  assert.equal(idle.scope, "PERSISTED_METADATA_ONLY");
  assert.equal(idle.metadataRevision, 7);
  assert.equal(idle.observedAt, "1970-01-01T00:00:01.000Z");
  assert.equal(idle.status, "NO_PENDING_RECORDS");
  assert.equal(idle.scheduledBatches, 1);
  assert.equal(idle.pending.activeOperations, undefined);
  assert.equal(idle.pending.persistencePending, undefined);
  rows.push({ ...first, kind: "run", job_status: "RUNNING", remote_kind: "OBJECT" },
    { ...first, kind: "agent", job_stage: "MODEL_OUTCOME_UNKNOWN" },
    { ...first, kind: "agent_background", job_status: "ACTIVE", expires_at: "1001" });
  const pending = await observed();
  assert.equal(pending.status, "PENDING_RECORDS");
  assert.equal(pending.pending.remoteResults, 1);
  assert.equal(pending.pending.modelResults, 1);
  assert.equal(pending.pending.activeBackgroundGrants, 1);
  rows = [{ ...first, kind: "publication_wake", signed_state: "unrecognized fixture state" }];
  const unrecognized = await observed();
  assert.equal(unrecognized.status, "UNCONFIRMED");
  assert.equal(unrecognized.unrecognizedStates, 1);
  assert.ok(!JSON.stringify(unrecognized).includes("fixture state"));
  rows = [{ ...first, record_matches: 0 }];
  assert.equal((await observed()).reason, "METADATA_RECORD_UNCONFIRMED");
  rows = [{ ...first, observed_at_ms: null }];
  assert.equal((await observed()).reason, "OBSERVATION_TIME_UNAVAILABLE");
  rows = [];
  assert.equal((await observed()).reason, "METADATA_ROW_MISSING");
  rows = Array(4097).fill(first);
  assert.equal((await observed()).reason, "METADATA_RECORD_LIMIT");
  assert.equal((await readPersistedWriters({ execute: async () => { throw Error("unsafe raw driver detail"); } })).reason,
    "METADATA_READ_FAILED");
});
