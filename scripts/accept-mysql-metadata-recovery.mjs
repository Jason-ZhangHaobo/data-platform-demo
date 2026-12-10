import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { LocalArtifactStore } from "../src/v2/artifact-store.mjs";
import { AuthManager } from "../src/v2/auth.mjs";
import { startCloudV2Listener } from "../src/v2/cloud-server.mjs";
import { contextIds, referenceSql, validationContractId } from "../src/v2/context.mjs";
import { createDeliveryPackage, sha256 } from "../src/v2/delivery.mjs";
import { ReplicatedMetadataStore } from "../src/v2/metadata-replica.mjs";
import { runPreparedServiceRace } from "../test/v2/fixtures/prepared-service-race.mjs";
import { MySqlMetadataBackend } from "../src/v2/mysql-metadata-backend.mjs";
import { OssDataStateBackend } from "../src/v2/oss-data-state-backend.mjs";
import { PROJECT } from "../src/v2/request-scope.mjs";
import { readServiceDraftRequest, serviceDraftRequestPath } from "../src/v2/service-draft-request.mjs";
import { readServiceSwitchRequest, serviceSwitchRequestPath } from "../src/v2/service-switch-request.mjs";
import { readPersistedWriters } from "./read-persisted-writers.mjs";

const fixtureFile = fileURLToPath(import.meta.url);
const ownerEmail = "metadata-owner@example.invalid";
const otherEmail = "metadata-peer@example.invalid";
const fixtureAccountPassword = "FixturePassword!2026";
const applications = "/data-services/applications";

export async function postWithLostResponse(port, path, headers, body, key, expectedStatus) {
  let upstreamStatus, forwarded = 0;
  const target = path === "/invoke" ? path : "/api/v2" + path;
  const proxy = createServer((incoming, downstream) => {
    if (incoming.method !== "POST" || incoming.url !== target || forwarded !== 0) {
      downstream.writeHead(400).end();
      return;
    }
    forwarded++;
    const upstream = request({ host: "127.0.0.1", port, path: target, method: "POST",
      headers: incoming.headers, agent: false }, response => {
      // The control plane writes these headers only after its persistence flush.
      // Discard the complete response including any one-time credential.
      upstreamStatus = response.statusCode;
      response.resume();
      downstream.destroy();
    });
    upstream.on("error", () => downstream.destroy());
    incoming.pipe(upstream);
  });
  try {
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    await assert.rejects(fetch("http://127.0.0.1:" + proxy.address().port + target, {
      method: "POST", headers: { "X-Shuduo-Client": "cli", "Content-Type": "application/json", ...(key && {"Idempotency-Key": key}), ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    }), { name: "TypeError" });
    assert.equal(forwarded, 1);
    assert.equal(upstreamStatus, expectedStatus);
  } finally {
    const closed = once(proxy, "close");
    proxy.close();
    proxy.closeAllConnections();
    await closed;
  }
}

// The real OSS snapshot protocol uses this disposable object transport
// across processes. It never resolves or connects to the fictional host.
export function fileObjects(directory, refuseSnapshot) {
  return new OssDataStateBackend({
    bucket: "fixture-objects", endpoint: "example.invalid", key: "state.json", maxBytes: 1024 * 1024,
    credentials: { accessKeyId: "fixture-id", accessKeySecret: "fixture-key" },
  }, async (url, options) => {
    const key = new URL(url);
    assert.equal(key.hostname, "fixture-objects.example.invalid");
    assert.match(key.pathname, /^\/state\.json(?:\.revisions\/[1-9][0-9]*\.json)?$/);
    const file = join(directory, key.pathname.slice(1).replace("/", "-"));
    if (options.method === "GET") {
      try { return new Response(await readFile(file), { status: 200 }); }
      catch (error) { if (error.code === "ENOENT") return new Response(null, { status: 404 }); throw error; }
    }
    assert.equal(options.method, "PUT");
    assert.equal(options.headers["x-oss-forbid-overwrite"], "true");
    if (refuseSnapshot && JSON.parse(options.body).payload.tables.serviceSnapshots.some(row => row.id === refuseSnapshot.id)) {
      refuseSnapshot.onAttempt();
      return new Response(null, { status: 403 });
    }
    try { await writeFile(file, options.body, { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code === "EEXIST") return new Response(null, { status: 409 }); throw error; }
    return new Response(null, { status: 200 });
  });
}

async function seedPrivatePublication(env, batch) {
  const store = await ReplicatedMetadataStore.open({
    backend: await MySqlMetadataBackend.open(env), project: PROJECT, autoFlush: false,
  });
  try {
    assert.equal(store.remoteVersion, 0, "Metadata recovery requires a fresh disposable schema");
    const auth = new AuthManager({ store, project: PROJECT, env: {} });
    const owner = auth.bootstrapAdmin({ email: ownerEmail, password: fixtureAccountPassword, displayName: "虚构发布工程师" });
    const other = auth.bootstrapAdmin({ email: otherEmail, password: fixtureAccountPassword, displayName: "虚构另一工程师" });
    for (const user of [owner, other]) store.update("auth_user", user.id, PROJECT, {
      memberships: [{ projectId: PROJECT, role: "ENGINEER" }],
    });
    // Only the archived rows were computed by Spark. These records register a
    // fictional, completed private release for the isolated control-plane test.
    const agent = store.create("agent", PROJECT, { submittedBy: owner.id });
    const revision = store.create("revision", PROJECT, { sql: referenceSql, hash: sha256(referenceSql), contextId: "holdings-t1" });
    const validation = { passed: true, contractId: validationContractId, regressions: contextIds.map(contextId => ({ contextId, passed: true })) };
    const sourceRun = store.create("run", PROJECT, {
      revisionId: revision.id, revisionHash: revision.hash, status: "SUCCEEDED", engine: batch.engine,
      engineVersion: batch.engineVersion, mainSqlExecuted: true, isolation: "FUNCTION_PROCESS", rows: batch.rows, validation,
    });
    const bundle = store.create("delivery_package", PROJECT, createDeliveryPackage({ run: sourceRun, revision }));
    const approval = store.create("release_approval", PROJECT, { status: "APPROVED", packageId: bundle.id, packageDigest: bundle.digest });
    const release = store.create("release", PROJECT, {
      mode: "DURABLE_PRIVATE_RELEASE_V1", scope: "PRIVATE_CLOUD_TEST", status: "COMPLETED_CLOUD_TEST", health: "HEALTHY",
      sourceAgentTaskId: agent.id, sourceCodeHash: revision.hash, packageId: bundle.id, packageDigest: bundle.digest,
      approvalId: approval.id, publicDeployed: false,
    });
    const batchRecord = {
      releaseId: release.id, mode: release.mode, scope: release.scope, status: "SUCCEEDED", published: true, publicDeployed: false,
      schedulerTriggered: true, clockMode: "FC_TIMER", engine: batch.engine, engineVersion: batch.engineVersion,
      mainSqlExecuted: true, packageId: bundle.id, packageDigest: bundle.digest, rows: batch.rows, validation,
      testSqlValidation: { passed: true, sqlHash: sha256(bundle.files["tests.sql"]) },
    };
    const [run, failedObjectRun, orphanObjectRun] = [1, 2, 3].map(sequence =>
      store.create("release_run", PROJECT, { ...batchRecord, sequence }));
    return { taskId: agent.id, releaseId: release.id, batchId: run.id, packageDigest: bundle.digest,
      failedObjectBatchId: failedObjectRun.id, orphanObjectBatchId: orphanObjectRun.id };
  } finally {
    await store.closeReplicated();
  }
}

export async function startFixture(directory, objects, env, faults, entryPoint = fixtureFile) {
  await mkdir(directory);
  const child = fork(entryPoint, [directory, objects, JSON.stringify(faults ?? {})],
    { env, execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const stop = async (abrupt = false) => {
    child.kill(abrupt ? "SIGKILL" : "SIGTERM");
    const [code, signal] = await exited;
    if (abrupt) assert.equal(signal, "SIGKILL");
    else assert.equal(code, 0, "Disposable control-plane process did not shut down cleanly");
  };
  try {
    const [ready] = await Promise.race([
      once(child, "message", { signal: AbortSignal.timeout(15000) }),
      exited.then(([code,signal]) => { throw Error("Disposable control plane exited before readiness: "+(signal??code)); }),
    ]);
    assert.equal(ready.pid, child.pid);
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    return { ...ready, stop, async failures() {
      const reading = once(child, "message", { signal: AbortSignal.timeout(5000) });
      child.send("failures");
      const [counts] = await reading;
      return counts;
    } };
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  }
}

function metadataFixtureEnvironment(database = "shuduo_metadata_test") {
  const mysqlPassword = process.env.SHUDUO_TEST_METADATA_PASSWORD;
  assert.ok(mysqlPassword, "Missing disposable CI MySQL metadata credential");
  return { V2_MYSQL_HOST: "127.0.0.1", V2_MYSQL_PORT: process.env.SHUDUO_TEST_MYSQL_PORT,
    V2_MYSQL_DATABASE: database, V2_MYSQL_USER: "shuduo_fixture_metadata",
    V2_MYSQL_PASSWORD: mysqlPassword, V2_MYSQL_CONNECT_ATTEMPTS: "1" };
}

export async function verifyMysqlPreparedServiceRace() {
  const backend = await MySqlMetadataBackend.open(metadataFixtureEnvironment());
  try {
    return {invitedPreparedServiceRace:await runPreparedServiceRace({backend})};
  } finally {await backend.close();}
}

export async function verifyMysqlWriterInventory() {
  const env = metadataFixtureEnvironment("shuduo_writer_inventory_test");
  const inspector = await MySqlMetadataBackend.open(env);
  let reader, queryCode;
  try {
    reader = await mysql.createConnection({ host: env.V2_MYSQL_HOST, port: Number(env.V2_MYSQL_PORT),
      database: env.V2_MYSQL_DATABASE, user: "shuduo_fixture_reader", password: process.env.SHUDUO_TEST_MYSQL_READER_PASSWORD });
    const read = () => readPersistedWriters({ execute: async (...args) => {
      try { return await reader.execute(...args); }
      catch (error) {
        queryCode = /^[A-Z0-9_]{1,60}$/.test(error?.code ?? "") ? error.code : "UNKNOWN";
        throw error;
      }
    }});
    const idleSnapshot = await inspector.load(PROJECT);
    const idleWriters = await read();
    assert.equal(idleWriters.status, "NO_PENDING_RECORDS");
    assert.equal(idleWriters.metadataRevision, idleSnapshot.revision);
    const records = rows => rows.map(([kind, data]) =>
      ({ kind, id: randomUUID(), project: PROJECT, version: 1, data: JSON.stringify(data) }));
    const settledFixture = records([
      ...Array.from({ length: 4097 }, () => ["service_call", { outcome: "SUCCEEDED" }]),
      ...Array.from({ length: 4097 }, (_, index) => ["data_service_test", { status: index % 2 ? "PASSED" : "FAILED" }]),
      ...Array.from({ length: 4097 }, (_, index) => index % 2 === 0
        ? ["run", { status: "SUCCEEDED", stage: "COMPLETED", remoteSubmission: { signedBody: "synthetic job data" } }]
        : ["agent", { status: "SUCCEEDED", stage: "COMPLETED", message: "synthetic settled request" }]),
    ]);
    const historyPayload = { ...idleSnapshot.payload, documents: [...idleSnapshot.payload.documents, ...settledFixture] };
    await inspector.compareAndSwap(PROJECT, idleSnapshot.revision, historyPayload);
    const settledWriters = await read();
    assert.equal(settledWriters.status, "NO_PENDING_RECORDS", [settledWriters.reason, queryCode].filter(Boolean).join(" "));
    assert.equal(settledWriters.metadataRevision, idleSnapshot.revision + 1);
    const [activeTest] = records([["data_service_test", { status: "RUNNING" }]]);
    const testPayload = { ...historyPayload, documents: [...historyPayload.documents, activeTest] };
    await inspector.compareAndSwap(PROJECT, settledWriters.metadataRevision, testPayload);
    const liveTest = await read();
    assert.equal(liveTest.status, "PENDING_RECORDS", [liveTest.reason, queryCode].filter(Boolean).join(" "));
    assert.equal(liveTest.pending.serviceTests, 1);
    const completeTest = { ...activeTest, version: 2, data: JSON.stringify({ status: "PASSED" }) };
    await inspector.compareAndSwap(PROJECT, liveTest.metadataRevision,
      { ...historyPayload, documents: [...historyPayload.documents, completeTest] });
    const settledTest = await read();
    assert.equal(settledTest.status, "NO_PENDING_RECORDS");
    assert.equal(settledTest.pending.serviceTests, 0);
    const writerFixture = records([
      ["release_run", { status: "SCHEDULED" }],
      ["run", { status: "RUNNING", remoteSubmission: { signedBody: "synthetic job data" } }],
      ["manual_delivery_task", { status: "RUNNING", remoteSubmission: { signedBody: "synthetic rehearsal data" } }],
      ["run", { status: "SUCCEEDED", stage: "COMPLETED", resultUnknown: true }],
      ["release_run", { status: "FAILED", stage: "WORKER_RESULT_UNCONFIRMED" }],
      ["agent", { status: "SUCCEEDED", stage: "MODEL_OUTCOME_UNKNOWN", message: "synthetic hidden request" }],
      ["agent_background", { status: "ACTIVE", expiresAt: Date.now() + 60000 }],
      ["agent_tick", { startedAt: Date.now() }],
      ["agent_tick", { finishedAt: Date.now(), result: { state: "ADVANCED" } }],
      ["service_call", { outcome: "PENDING" }],
    ]);
    await inspector.compareAndSwap(PROJECT, settledTest.metadataRevision,
      { ...historyPayload, documents: [...historyPayload.documents, ...writerFixture] });
    const pendingWriters = await read();
    assert.equal(pendingWriters.status, "PENDING_RECORDS", [pendingWriters.reason, queryCode].filter(Boolean).join(" "));
    assert.equal(pendingWriters.metadataRevision, settledTest.metadataRevision + 1);
    assert.equal(pendingWriters.scheduledBatches, 1);
    assert.equal(pendingWriters.pending.remoteResults, 4);
    assert.equal(pendingWriters.pending.modelResults, 1);
    assert.equal(pendingWriters.pending.activeBackgroundGrants, 1);
    assert.equal(pendingWriters.pending.dispatchTicks, 1);
    assert.equal(pendingWriters.pending.serviceCalls, 1);
    assert.doesNotMatch(JSON.stringify(pendingWriters), /synthetic|signedBody/);
    assert.equal((await inspector.load(PROJECT)).revision, pendingWriters.metadataRevision);
    const malformed = records([["manual_delivery_task", { status: "SUCCEEDED", remoteSubmission: [] }]]);
    await inspector.compareAndSwap(PROJECT, pendingWriters.metadataRevision,
      { ...historyPayload, documents: [...historyPayload.documents, ...malformed] });
    const unknown = await read();
    assert.equal(unknown.status, "UNCONFIRMED");
    assert.equal(unknown.reason, "METADATA_RECORD_UNCONFIRMED");
    await inspector.compareAndSwap(PROJECT, pendingWriters.metadataRevision + 1, idleSnapshot.payload);
    const restored = await read();
    assert.equal(restored.status, "NO_PENDING_RECORDS");
    assert.equal(restored.metadataRevision, pendingWriters.metadataRevision + 2);
    console.log("MySQL read-only writer inventory verified with retained history");
  } finally {
    reader?.destroy();
    await inspector.close();
  }
}

export async function verifyMysqlMetadataRecovery({ batch, expectedRows }) {
  assert.equal(batch.engine, "Apache Spark");
  assert.equal(batch.engineVersion, "3.5.9");
  assert.deepEqual(batch.rows, expectedRows);
  assert.equal(batch.testSqlValidation.passed, true);
  const env = metadataFixtureEnvironment();
  const root = await mkdtemp(join(tmpdir(), "shuduo-mysql-metadata-"));
  const objects = join(root, "objects");
  let instance, inspector, bootCount = 0;
  const instanceIds = new Set();
  try {
    await mkdir(objects);
    const source = await seedPrivatePublication(env, batch);
    inspector = await MySqlMetadataBackend.open(env);
    const [[{ version }]] = await inspector.pool.query("SELECT VERSION() AS version");
    assert.match(version, /^8\./);
    const metadataFailureSlug = "metadata-incomplete-draft", dataFailureSlug = "object-incomplete-draft";
    const refusedSnapshotId = "release-run:" + source.failedObjectBatchId;
    const orphanSnapshotId = "release-run:" + source.orphanObjectBatchId;
    const boot = async faults => {
      if (instance) {
        await instance.stop(faults?.readOnly!==true);
        instance = undefined;
      }
      instance = await startFixture(join(root, "instance-" + ++bootCount), objects, env, faults);
      assert.ok(!instanceIds.has(instance.pid));
      instanceIds.add(instance.pid);
    };
    await boot({ refusedSnapshotId, metadataFailureSlug });
    const call = async (path, status, { body, headers, key = randomUUID() } = {}) => {
      const response = await fetch("http://127.0.0.1:" + instance.port + "/api/v2" + path, {
        method: body === undefined ? "GET" : "POST", signal: AbortSignal.timeout(8000),
        headers: { "X-Shuduo-Client": "cli", Connection: "close", "Content-Type": "application/json",
          ...(body !== undefined && { "Idempotency-Key": key }), ...headers },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      const value = await response.json();
      assert.equal(response.status, status, String(value.code ?? path));
      return { value, cookies: response.headers.getSetCookie() };
    };
    const login = async email => {
      const { value, cookies } = await call("/auth/login", 200, { body: { email, password: fixtureAccountPassword } });
      assert.equal(value.role, "ENGINEER");
      return { Cookie: cookies.map(cookie => cookie.split(";")[0]).join("; "), "X-CSRF-Token": value.csrfToken };
    };
    const owner = await login(ownerEmail), other = await login(otherEmail);
    const read = async (path, status = 200, headers = owner) => (await call(path, status, { headers })).value;
    const write = async (path, body, status = 200, key) => (await call(path, status, { headers: owner, body, key })).value;
    const publish = async (type, slug, fields) => {
      const route = "/data-services/" + type + "s";
      const draft = await write(route, { name: slug, slug, ...fields }, 201);
      const path = route + "/" + draft.id;
      const tested = await write(path + "/test", { pageSize: 1 });
      assert.equal(tested.test.status, "PASSED");
      const { service, version } = await write(path + "/publish", { configHash: draft.currentVersion.configHash });
      return { id: service.id, versionId: version.id, path: "/open/" + type + "s/" + slug };
    };
    const holdings = await publish("dapi", "metadata-holdings", {
      sourceReleaseRunId: source.batchId, fields: ["client_id", "holding_market_value", "security_count"],
    });
    const cash = await publish("dapi", "metadata-cash", {
      sourceReleaseRunId: source.batchId, fields: ["client_id", "available_cash", "total_assets"],
    });
    const steps = [
      { alias: "holdings", dapiId: holdings.id, dapiVersionId: holdings.versionId },
      { alias: "cash", dapiId: cash.id, dapiVersionId: cash.versionId },
    ];
    const combined = await publish("xapi", "metadata-combined", { steps });
    const versionGrants = { [holdings.id]: holdings.versionId, [combined.id]: combined.versionId };
    const [allowed, denied] = expectedRows;
    const requestId = randomUUID(), input = { name: "虚构同批应用", serviceIds: [holdings.id, combined.id],
      expectedVersionGrants: versionGrants, customerAccess: { clientId: allowed.client_id, maskedFields: ["client_id", "security_count"] } };
    const issued = await write(applications, input, 201, requestId);
    assert.deepEqual(issued.application.versionGrants, versionGrants);
    const consumer = { Authorization: "Bearer " + issued.token };
    const endpoints = [
      { ...holdings, expected: { client_id: "******", holding_market_value: allowed.holding_market_value, security_count: "******" } },
      { ...combined, expected: { client_id: "******", holdings: { holding_market_value: allowed.holding_market_value, security_count: "******" },
        cash: { available_cash: allowed.available_cash, total_assets: allowed.total_assets } } },
    ];
    const query = async item => {
      const result = await read(item.path + "?page=1&page_size=1", 200, consumer);
      assert.equal(result.service.versionId, item.versionId);
      assert.equal(result.pagination.total, 1);
      assert.deepEqual(result.data, [item.expected]);
      return result.callId;
    };
    const callIds = [];
    for (const item of endpoints) callIds.push(await query(item));
    const drafts = "/data-services/dapis";
    const readDraft = (type, requestId) => readServiceDraftRequest({ request: read }, { type, requestId });
    const failedDraft = (slug, sourceReleaseRunId) => ({ name: slug, slug, sourceReleaseRunId, fields: ["client_id", "total_assets"] });
    const dataFailureInput = failedDraft(dataFailureSlug, source.failedObjectBatchId);
    const metadataFailureInput = failedDraft(metadataFailureSlug, source.orphanObjectBatchId);
    const dataFailureKey = randomUUID(), metadataFailureKey = randomUUID();
    const checkAbsentInMysql = async (key, slug, revision) => {
      const state = await inspector.load(PROJECT);
      assert.equal(state.revision, revision);
      assert.ok(!state.payload.idempotency.some(item => item.key.endsWith(":" + key)));
      assert.ok(!state.payload.documents.some(item => item.kind === "data_service" && JSON.parse(item.data).slug === slug));
    };
    const checkUnavailable = async slug => {
      assert.ok(!(await read(drafts)).some(item => item.slug === slug));
      await read("/open/dapis/" + slug, 404, consumer);
    };
    const beforeDataFailure = await inspector.load(PROJECT), initialObjects = await fileObjects(objects).load(PROJECT);
    assert.equal((await write(drafts, dataFailureInput, 503, dataFailureKey)).code, "CLOUD_DATA_STATE_UNAVAILABLE");
    await checkUnavailable(dataFailureSlug);
    await checkAbsentInMysql(dataFailureKey, dataFailureSlug, beforeDataFailure.revision);
    assert.equal((await fileObjects(objects).load(PROJECT)).revision, initialObjects.revision);
    for (const item of endpoints) await query(item);
    const history = async status => {
      const original = [];
      for (const callId of callIds) {
        const params = new URLSearchParams({ agent_task_id: source.taskId, package_digest: source.packageDigest,
          release_id: source.releaseId, call_id_digest: sha256(callId) });
        const receipt = await read("/data-services/task-evidence?" + params);
        assert.equal(receipt.status, "PENDING");
        assert.equal(receipt.services.length, 1);
        const call = receipt.services[0].call;
        assert.equal(call.callId, callId);
        assert.equal(call.verified, true);
        assert.equal(call.coverage, "SINGLE_CUSTOMER");
        assert.equal(call.applicationStatus, status);
        assert.equal(call.data, undefined);
        original.push(call);
      }
      return original;
    };
    const receiptPath = applications + "/requests/" + requestId, initial = await read(receiptPath);
    assert.equal(initial.application.id, issued.application.id);
    assert.equal(initial.token, null);
    const checkDatabaseGrant = ({ payload }, id, status) => {
      assert.equal(payload.documents.filter(item => item.kind === "service_app").length, 2);
      const grant = payload.documents.find(item => item.kind === "service_app" && item.id === id);
      assert.ok(grant);
      const record = JSON.parse(grant.data);
      assert.equal(record.status, status);
      assert.deepEqual(record.versionGrants, versionGrants);
      assert.equal(payload.idempotency.filter(item => item.result_id === id).length, 1);
    };
    const lostRequestId = randomUUID(), lostInput = { ...input, name: "虚构签发响应中断" };
    await postWithLostResponse(instance.port, applications, owner, lostInput, lostRequestId, 201);
    const lostXapiKey = randomUUID(), lostXapiInput = { name: "虚构草稿响应中断", slug: "metadata-xapi-response-lost", steps };
    await postWithLostResponse(instance.port, "/data-services/xapis", owner, lostXapiInput, lostXapiKey, 201);
    const originalCalls = await history("ACTIVE"), activeState = await inspector.load(PROJECT);
    const lostClaim = activeState.payload.idempotency.filter(item => item.key.endsWith(":" + lostRequestId));
    assert.equal(lostClaim.length, 1);
    const lostApplicationId = lostClaim[0].result_id;
    checkDatabaseGrant(activeState, issued.application.id, "ACTIVE");
    checkDatabaseGrant(activeState, lostApplicationId, "ACTIVE");
    const activeRevision = activeState.revision;
    assert.equal((await write(drafts, metadataFailureInput, 409, metadataFailureKey)).code, "CLOUD_METADATA_CONFLICT");
    await checkAbsentInMysql(metadataFailureKey, metadataFailureSlug, activeRevision);
    const orphanObjects = await fileObjects(objects).load(PROJECT);
    assert.equal(orphanObjects.revision, initialObjects.revision + 1);
    const orphan = orphanObjects.payload.tables.serviceSnapshots.find(row => row.id === orphanSnapshotId);
    assert.ok(orphan && orphan.row_count === expectedRows.length);
    assert.deepEqual(await instance.failures(), { data: 1, metadata: 1 });
    await boot();
    await checkUnavailable(metadataFailureSlug);
    await checkUnavailable(dataFailureSlug);
    assert.equal((await readDraft("dapi", metadataFailureKey)).state, "NOT_FOUND");
    assert.equal((await readDraft("dapi", dataFailureKey)).state, "NOT_FOUND");
    const originalXapi = await readDraft("xapi", lostXapiKey);
    assert.equal(originalXapi.state, "SAVED");
    assert.equal(originalXapi.draft.slug, lostXapiInput.slug);
    assert.deepEqual(originalXapi.draft.steps, steps);
    const xapiPath = serviceDraftRequestPath("xapi", lostXapiKey);
    assert.equal((await read(xapiPath, 200, other)).state, "NOT_FOUND");
    await read(xapiPath, 401, consumer);
    assert.deepEqual(await read(receiptPath), initial);
    assert.deepEqual(await history("ACTIVE"), originalCalls);
    await read(receiptPath, 404, other);
    await read(receiptPath, 401, consumer);
    const lostReceiptPath = applications + "/requests/" + lostRequestId;
    await read(lostReceiptPath, 404, other);
    await read(lostReceiptPath, 401, consumer);
    const recovered = await read(lostReceiptPath);
    assert.equal(recovered.application.id, lostApplicationId);
    assert.deepEqual(recovered.application.versionGrants, versionGrants);
    assert.equal(recovered.token, null);
    const lostReplay = await write(applications, lostInput, 200, lostRequestId);
    assert.equal(lostReplay.application.id, lostApplicationId);
    assert.equal(lostReplay.token, null);
    const replay = await write(applications, input, 200, requestId);
    assert.equal(replay.application.id, issued.application.id);
    assert.equal(replay.token, null);
    assert.deepEqual(new Set((await read(applications)).map(application => application.id)), new Set([issued.application.id, lostApplicationId]));
    assert.equal((await inspector.load(PROJECT)).revision, activeRevision);
    const recoveredDraft = await write(drafts, metadataFailureInput, 201, metadataFailureKey);
    assert.equal(recoveredDraft.status, "DRAFT");
    assert.equal(recoveredDraft.currentVersion.snapshotId, orphanSnapshotId);
    assert.equal(recoveredDraft.currentVersion.snapshotHash, orphan.content_hash);
    assert.equal((await write(drafts, metadataFailureInput, 200, metadataFailureKey)).id, recoveredDraft.id);
    const savedDapi = await readDraft("dapi", metadataFailureKey);
    assert.equal(savedDapi.state, "SAVED");
    assert.equal(savedDapi.draft.versionId, recoveredDraft.currentVersion.id);
    assert.equal(savedDapi.draft.sourceReleaseRunId, source.orphanObjectBatchId);
    assert.deepEqual(await fileObjects(objects).load(PROJECT), orphanObjects);
    const freshDraft = await write(drafts, dataFailureInput, 201, dataFailureKey);
    assert.equal(freshDraft.status, "DRAFT");
    assert.equal(freshDraft.currentVersion.snapshotId, refusedSnapshotId);
    assert.equal((await write(drafts, dataFailureInput, 200, dataFailureKey)).id, freshDraft.id);
    const objectRevision = (await fileObjects(objects).load(PROJECT)).revision;
    assert.equal(objectRevision, orphanObjects.revision + 1);
    for (const draft of [recoveredDraft, freshDraft]) {
      const tested = await write(drafts + "/" + draft.id + "/test", { pageSize: 1 });
      assert.equal(tested.test.status, "PASSED");
    }
    assert.equal((await write(applications + "/" + lostApplicationId + "/revoke", {})).status, "REVOKED");
    for (const item of endpoints) {
      await query(item);
      const refusal = await read(item.path + "?client_id=" + denied.client_id, 403, consumer);
      assert.equal(refusal.code, "CUSTOMER_SCOPE_FORBIDDEN");
    }
    assert.equal((await read(cash.path, 403, consumer)).code, "SERVICE_FORBIDDEN");
    const switchService = drafts + "/" + recoveredDraft.id;
    await write(switchService + "/publish", {configHash:recoveredDraft.currentVersion.configHash});
    const secondVersion = await write(switchService + "/versions", {
      sourceReleaseRunId: recoveredDraft.currentVersion.sourceReleaseRunId, fields: ["client_id","available_cash"],
    }, 201);
    assert.equal((await write(switchService + "/test", {pageSize:1})).test.status,"PASSED");
    await write(switchService + "/publish", {configHash:secondVersion.configHash});
    const switchBody={versionId:recoveredDraft.currentVersion.id,expectedPublishedVersionId:secondVersion.id,
      configHash:recoveredDraft.currentVersion.configHash};
    const switchRequest={type:"dapi",serviceId:recoveredDraft.id,requestId:randomUUID(),...switchBody};
    const switchRead=()=>readServiceSwitchRequest({request:read},switchRequest);
    assert.equal((await switchRead()).state,"NOT_FOUND");
    await postWithLostResponse(instance.port,switchService+"/activate",owner,switchBody,switchRequest.requestId,200);
    await postWithLostResponse(instance.port, applications + "/" + issued.application.id + "/revoke", owner, {}, randomUUID(), 200);
    const saved = await inspector.load(PROJECT);
    checkDatabaseGrant(saved, issued.application.id, "REVOKED");
    checkDatabaseGrant(saved, lostApplicationId, "REVOKED");
    assert.ok(saved.revision > activeRevision);
    await boot();
    assert.deepEqual(await readDraft("xapi", lostXapiKey), originalXapi);
    assert.deepEqual(await readDraft("dapi", metadataFailureKey), savedDapi);
    const originalSwitch=await switchRead();
    assert.equal(originalSwitch.state,"APPLIED");
    assert.equal(originalSwitch.publishedVersionId,switchBody.versionId);
    await read(serviceSwitchRequestPath(switchRequest),403,other);
    await read(serviceSwitchRequestPath(switchRequest),401,consumer);
    const revoked = await read(receiptPath);
    assert.deepEqual(revoked, { ...initial, application: { ...initial.application, status: "REVOKED" } });
    assert.equal((await read(lostReceiptPath)).application.status, "REVOKED");
    assert.deepEqual(await history("REVOKED"), originalCalls.map(call => ({ ...call, applicationStatus: "REVOKED" })));
    for (const item of endpoints) assert.equal((await read(item.path, 401, consumer)).code, "TOKEN_INVALID");
    await assert.rejects(inspector.compareAndSwap(PROJECT, activeRevision, saved.payload), { code: "CLOUD_METADATA_CONFLICT" });
    assert.equal((await inspector.load(PROJECT)).revision, saved.revision);
    await write(switchService+"/activate",{versionId:secondVersion.id,expectedPublishedVersionId:switchBody.versionId,
      configHash:secondVersion.configHash});
    const afterSwitch = await inspector.load(PROJECT);
    assert.equal(afterSwitch.payload.documents.filter(item=>item.kind==="service_version_switch").length,2);
    assert.deepEqual(await switchRead(),{...originalSwitch,publishedVersionId:secondVersion.id});
    const oldReplay = await write(switchService+"/activate",switchBody,200,switchRequest.requestId);
    assert.equal(oldReplay.targetStillActive,false);
    assert.equal(oldReplay.service.publishedVersionId,secondVersion.id);
    assert.equal((await inspector.load(PROJECT)).revision,afterSwitch.revision);
    assert.equal((await fileObjects(objects).load(PROJECT)).revision, objectRevision);
    await boot({readOnly:true});
    assert.deepEqual(await switchRead(),{...originalSwitch,publishedVersionId:secondVersion.id});
    assert.equal((await write(switchService+"/activate",switchBody,403,switchRequest.requestId)).code,"PUBLIC_READ_ONLY");
    assert.equal((await inspector.load(PROJECT)).revision,afterSwitch.revision);
    return { mysqlMetadataRecovery: true, mysqlVersion: version, cloudRuntimeProcesses: instanceIds.size,
      abruptRestarts: 2, activeGrantRecovered: true, staleRevisionRejected: true, originalCallsRetained: callIds.length,
      ownerIsolationVerified: true, revokedGrantRecovered: true, duplicateApplications: 0,
      lostIssueResponseRecovered: true, lostRevocationResponseRecovered: true,
      partialDraftCommitRecovery: true, objectFailureHidden: true, metadataFailureHidden: true,
      immutableOrphanReused: true, originalDraftRequestsRecovered: 2,
      originalDraftReceiptVerified: true, lostXapiDraftResponseRecovered: true,
      lostServiceSwitchRecovered: true, laterServiceVersionPreserved: true, switchReceiptReadOnlyVerified: true,
      duplicateServiceSwitches: 0,
      persistedWriterEvidenceVerified: true,
      realSparkRowsReused: true, dataTransport: "FILE_BACKED_OSS_PROTOCOL_FIXTURE" };
  } finally {
    try { await instance?.stop(); }
    finally {
      await inspector?.close();
      await rm(root, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] === fixtureFile) {
  const [instanceRoot, objects, faultInput] = process.argv.slice(2);
  assert.ok(instanceRoot && objects && process.send, "Use the disposable MySQL metadata acceptance harness");
  const { refusedSnapshotId, metadataFailureSlug, readOnly = false } = JSON.parse(faultInput ?? "{}");
  const failures = { data: 0, metadata: 0 };
  const listener = startCloudV2Listener({ ...process.env, V2_FC_PUBLIC_HTTP_ENABLED: "true", V2_FC_PUBLIC_READ_ONLY: String(readOnly),
    V2_PROVISIONING_ONLY: "true", V2_PRIVATE_SMOKE_ENABLED: "true", V2_PRIVATE_DATA_SERVICES_ENABLED: String(!readOnly),
    V2_ALLOW_INSECURE_PUBLIC_COOKIES: "true" }, {
    host: "127.0.0.1", port: 0, root: instanceRoot, createRunner: () => undefined,
    createArtifactStore: () => new LocalArtifactStore(join(instanceRoot, "artifacts")),
    createDataBackend: () => fileObjects(objects, refusedSnapshotId && { id: refusedSnapshotId, onAttempt: () => failures.data++ }),
    openMetadataBackend: async env => {
      const backend = await MySqlMetadataBackend.open(env);
      if (metadataFailureSlug) {
        const save = backend.compareAndSwap.bind(backend);
        backend.compareAndSwap = (project, revision, payload) => {
          const fail = payload.documents.some(row => row.kind === "data_service" && JSON.parse(row.data).slug === metadataFailureSlug);
          if (fail) failures.metadata++;
          return save(project, fail ? revision - 1 : revision, payload);
        };
      }
      return backend;
    },
  });
  const stop = () => void listener.close().then(() => process.exit(0), () => process.exit(1));
  process.once("SIGTERM", stop);
  process.once("disconnect", stop);
  process.on("message", message => { if (message === "failures") process.send(failures); });
  await listener.ready;
  process.send({ port: listener.server.address().port, pid: process.pid });
}
