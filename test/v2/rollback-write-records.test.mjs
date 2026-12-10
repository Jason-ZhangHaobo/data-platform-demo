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
    releaseTicks: 1, dispatchTicks: 0, serviceCalls: 0, serviceTests: 0, modelResults: 2, remoteResults: 3, persistencePending: false });
  documents.agent_wake.push({ status: "fictional-unknown" });
  assert.equal(snapshot().status, "UNCONFIRMED");
  assert.equal(snapshot().unrecognizedStates, 1);
  assert.equal(JSON.stringify(snapshot()).includes("fictional"), false);
  delete persistence.dataState.dirty;
  assert.equal(snapshot().status, "UNCONFIRMED");
  assert.equal(snapshot().pending, undefined);
});

test("the rollback inventory counts standalone rehearsal, unfinished dispatch and admitted queries", () => {
  const documents = {
    manual_delivery_task: [{ status: "RUNNING", remoteSubmission: {} }],
    agent_tick: [{ startedAt: 900 }, { finishedAt: 950, result: { state: "ADVANCED" } }],
    service_call: [{ outcome: "PENDING" }, { outcome: "SUCCEEDED" }],
  };
  const snapshot = () => rollbackWriteRecords({ store: { list: kind => documents[kind] ?? [] }, project: PROJECT, now: 1000,
    metadata: { healthy: true, dirty: false, remoteRevision: 4 },
    persistence: { healthy: true, dataState: { healthy: true, dirty: false, remoteRevision: 5 } }, activeOperations: 0 });
  const observed = snapshot();
  assert.equal(observed.status, "PENDING_RECORDS");
  assert.equal(observed.pending.dispatchTicks, 1);
  assert.equal(observed.pending.serviceCalls, 1);
  assert.equal(observed.pending.remoteResults, 1);
  documents.manual_delivery_task[0].status = "FAILED";
  documents.agent_tick[0] = { finishedAt: 990, result: { state: "STEP_FAILED" } };
  documents.service_call[0].outcome = "TIMED_OUT";
  assert.equal(snapshot().status, "NO_PENDING_RECORDS");
  documents.agent_tick.push({ finishedAt: 995 });
  documents.service_call.push({ outcome: "UNRECOGNIZED" });
  assert.equal(snapshot().status, "UNCONFIRMED");
  assert.equal(snapshot().unrecognizedStates, 2);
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
    assert.match(sql, /'run','agent_delivery_task','manual_delivery_task','release_run'/);
    assert.match(sql, /'agent','service_agent_plan'/);
    assert.match(sql, /'SUCCEEDED','FAILED','VALIDATION_FAILED','CANCELLED'/);
    assert.match(sql, /'data_service_test' AND .* IN \('PASSED','FAILED'\)/);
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
  rows = [
    { ...first, kind: "run", job_status: "SUCCEEDED", job_stage: "COMPLETED", unknown_kind: "BOOLEAN", result_unknown: 1 },
    { ...first, kind: "release_run", job_status: "FAILED", job_stage: "WORKER_RESULT_UNCONFIRMED" },
    { ...first, kind: "agent", job_status: "SUCCEEDED", job_stage: "MODEL_OUTCOME_UNKNOWN" },
  ];
  const late = await observed();
  assert.equal(late.status, "PENDING_RECORDS");
  assert.equal(late.pending.remoteResults, 2);
  assert.equal(late.pending.modelResults, 1);
  rows = [
    { ...first, kind: "manual_delivery_task", job_status: "RUNNING", remote_kind: "OBJECT" },
    { ...first, kind: "agent_tick", tick_result_kind: null, tick_result_state: null, tick_finished_kind: null, tick_finished_at: null },
    { ...first, kind: "agent_tick", tick_result_kind: "OBJECT", tick_result_state: "ADVANCED", tick_finished_kind: "UNSIGNED INTEGER", tick_finished_at: "1796316000000" },
    { ...first, kind: "service_call", call_outcome: "PENDING" },
  ];
  const admitted = await observed();
  assert.equal(admitted.status, "PENDING_RECORDS");
  assert.equal(admitted.pending.dispatchTicks, 1);
  assert.equal(admitted.pending.serviceCalls, 1);
  assert.equal(admitted.pending.remoteResults, 1);
  rows = [{ ...first, kind: "data_service_test", job_status: "RUNNING" }];
  const testing = await observed();
  assert.equal(testing.status, "PENDING_RECORDS");
  assert.equal(testing.pending.serviceTests, 1);
  rows[0].job_status = "PASSED";
  assert.equal((await observed()).status, "NO_PENDING_RECORDS");
  rows[0].job_status = "UNKNOWN";
  assert.equal((await observed()).status, "UNCONFIRMED");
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

test("the rollback inventory counts an admitted test until its receipt has a known result", () => {
  const row = {status:"RUNNING"};
  const list = kind => kind === "data_service_test" ? [row,{status:"PASSED"},{status:"FAILED"}] : [];
  const clean = {healthy:true, dirty:false, remoteRevision:1};
  const read = () => rollbackWriteRecords({store:{list}, project:PROJECT, metadata:clean,
    persistence:{healthy:true,dataState:clean}, activeOperations:0});
  assert.equal(read().status, "PENDING_RECORDS");
  assert.equal(read().pending.serviceTests, 1);
  for (const settled of ["PASSED","FAILED"]) {
    row.status = settled;
    assert.equal(read().status, "NO_PENDING_RECORDS");
    assert.equal(read().pending.serviceTests, 0);
  }
  row.status = "UNKNOWN";
  assert.equal(read().status, "UNCONFIRMED");
});
