import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { V2Client } from "../src/v2/client.mjs";
import { readNativeSyncPublication } from "../src/v2/native-sync-publication-client.mjs";

const fixtureFile = fileURLToPath(import.meta.url);

async function readLifecycle(client, publishRequest, expected) {
  const read = path => client.request(path);
  const [publication, batches, monitoring, calls, applications, overview] = await Promise.all([
    readNativeSyncPublication({ request: read }, publishRequest),
    read("/release/runs"),
    read("/monitoring/overview"),
    read("/data-services/calls"),
    read("/data-services/applications"),
    read("/reports/overview"),
  ]);
  assert.equal(publication.phase, "RELEASED");
  assert.equal(publication.monitor.completed, true);
  assert.equal(publication.monitor.releaseId, expected.releaseId);
  assert.deepEqual(publication.monitor.runs.map(batch => batch.id), expected.batchIds);
  batches.sort((a, b) => a.sequence - b.sequence);
  assert.deepEqual(batches.map(batch => batch.id), expected.batchIds);
  for (const batch of batches) {
    assert.equal(batch.packageDigest, expected.packageDigest);
    assert.equal(batch.engine, "Apache Spark");
    assert.deepEqual(batch.rows, expected.rows);
  }
  const events = monitoring.recentEvents.filter(event => event.type === "BATCH_SUCCEEDED");
  assert.deepEqual(events.map(event => event.releaseRunId).sort(), [...expected.batchIds].sort());

  const consumption = [];
  for (const [index, batchId] of expected.batchIds.entries()) {
    const query = new URLSearchParams({ agent_task_id: expected.taskId, release_id: expected.releaseId,
      package_digest: expected.packageDigest, release_batch_id: batchId });
    const evidence = await read("/data-services/task-evidence?" + query);
    assert.equal(evidence.status, "VERIFIED");
    assert.deepEqual(evidence.verifiedBatchIds, [batchId]);
    assert.equal(evidence.monitoring.sequence, index + 1);
    const versions = evidence.services.filter(item => item.status === "VERIFIED");
    assert.deepEqual(versions.map(item => item.serviceType).sort(), ["DAPI", "XAPI"]);
    for (const item of versions) {
      assert.equal(item.call.applicationStatus, "REVOKED");
      assert.equal(item.call.independentResultVerified, true);
    }
    // This response rechecks saved calls on each read. Only its observation
    // timestamp is fresh; the saved call and result digests must stay identical.
    const { checkedAt, ...receipt } = evidence;
    assert.ok(Number.isFinite(Date.parse(checkedAt)));
    consumption.push(receipt);
  }
  assert.equal(applications.length, 2);
  assert.ok(applications.every(app => app.status === "REVOKED"));
  assert.ok(calls.some(call => call.statusCode === 200));

  const requestIds = overview.reports.flatMap(report =>
    report.runs.flatMap(run => run.customerAnalysisRequestId ? [run.customerAnalysisRequestId] : []));
  assert.equal(requestIds.length, 2);
  const reports = await Promise.all(requestIds.map(id => read("/reports/published/requests/" + id + "/customer-analysis")));
  reports.sort((a, b) => a.source.sequence - b.source.sequence);
  assert.deepEqual(reports.map(report => report.source.batchId), expected.batchIds);
  for (const report of reports) {
    assert.equal(report.source.packageDigest, expected.packageDigest);
    assert.equal(report.source.sourceType, "SERVER_MYSQL");
    assert.deepEqual(report.customers.map(customer => customer.totalAssets).sort(), ["1300.00", "700.00"]);
  }
  return { publication, batches, events, consumption, applications, calls, reports };
}

export async function verifyMysqlLifecycleRestart({ root, client, stop, publishRequest, expected }) {
  const before = await readLifecycle(client, publishRequest, expected);
  await stop();
  // A new process gets the same fixture stores and no upstream credentials.
  const child = fork(fixtureFile, [root], { env: {}, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  try {
    const [{ port, pid }] = await once(child, "message", { signal: AbortSignal.timeout(15000) });
    assert.ok(Number.isInteger(port) && port > 0);
    assert.equal(pid, child.pid);
    assert.notEqual(pid, process.pid);
    const recovered = new V2Client({ baseUrl: "http://127.0.0.1:" + port + "/api/v2" });
    const request = (path, options) => {
      assert.equal(options?.method ?? "GET", "GET");
      return recovered.request(path, options);
    };
    const after = await readLifecycle({ request }, publishRequest, expected);
    assert.ok(isDeepStrictEqual(after, before), "Original lifecycle evidence changed after restarting the control plane");
    const [activity] = await Promise.all([
      once(child, "message", { signal: AbortSignal.timeout(10000) }).then(([value]) => value),
      new Promise((ok, reject) => child.send("activity", error => error ? reject(error) : ok())),
    ]);
    assert.deepEqual(activity, { sparkStarts: 0, modelStarts: 0, writes: 0 });
    return { coldProcessRestart: true, recoveredSparkBatches: after.batches.length,
      recoveredConsumptionBatches: after.consumption.length, recoveredReports: after.reports.length,
      revokedApplicationsRetained: after.applications.length, originalCallReceipts: after.calls.length,
      newSparkStarts: 0, newModelStarts: 0, newBusinessWrites: 0 };
  } finally {
    child.kill();
    await exited;
  }
}

if (process.argv[1] === fixtureFile) {
  const root = process.argv[2];
  assert.ok(root && process.send, "Use the individual disposable MySQL fixture harness");
  const activity = { sparkStarts: 0, modelStarts: 0, writes: 0 };
  const { createV2Server } = await import("../src/v2/server.mjs");
  const app = createV2Server({ root, env: { V2_LOCAL_DEVELOPMENT: "true", V2_RELEASE_SCHEDULER_MODE: "LOCAL_TIMER" },
    runner: async () => { activity.sparkStarts++; throw Error("Restart requested additional Spark execution"); },
    generator: async () => { activity.modelStarts++; throw Error("Restart requested additional model execution"); },
  });
  app.server.on("request", request => { if (request.method !== "GET") activity.writes++; });
  process.on("message", message => { if (message === "activity") process.send(activity); });
  process.once("disconnect", () => process.exit());
  app.server.listen(0, "127.0.0.1", () => process.send({ port: app.server.address().port, pid: process.pid }));
}
