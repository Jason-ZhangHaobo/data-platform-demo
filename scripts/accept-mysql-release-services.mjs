import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runConsumerAcceptance } from "./verify-service-consumer.mjs";

const holdingsFields = ["client_id", "holding_market_value", "security_count"];
const cashFields = ["client_id", "available_cash", "total_assets"];

export async function verifyMysqlCustomerScope({base, api, selector, holdings, cash, combined, expectedRows, restart}) {
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/api\/v2$/);
  assert.equal(expectedRows.length, 2);
  const [allowed, forbidden] = expectedRows;
  assert.notEqual(allowed.client_id, forbidden.client_id);
  assert.notEqual(allowed.holding_market_value, forbidden.holding_market_value);
  const evidencePath = "/data-services/task-evidence?" + selector;
  const requestId = randomUUID();
  const expectedVersionGrants = {[holdings.id]: holdings.versionId, [combined.id]: combined.versionId};
  const grantPath = "/data-services/applications", receiptPath = grantPath + "/requests/" + requestId;
  const grant = {
    name: "虚构单客户授权验收",
    serviceIds: [holdings.id, combined.id],
    expectedVersionGrants,
    customerAccess: {clientId: allowed.client_id, maskedFields: ["client_id", "security_count", "total_assets"]},
    ttlSeconds: 300,
  };
  const {application, token} = await api(grantPath, 201, grant, requestId);
  const invoke = async (path, status) => {
    const response = await fetch(base + "/open/" + path, {
      headers: {Authorization: "Bearer " + token, Connection: "close"}, signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, status, path);
    return response.json();
  };
  const receiptIds = [];
  const services = [
    {path: "dapis/" + holdings.slug, versionId: holdings.versionId, expected: {
      client_id: "******", holding_market_value: allowed.holding_market_value, security_count: "******",
    }},
    {path: "xapis/" + combined.slug, versionId: combined.versionId, expected: {
      client_id: "******", holdings: {holding_market_value: allowed.holding_market_value, security_count: "******"},
      cash: {available_cash: allowed.available_cash, total_assets: "******"},
    }},
  ];
  const checkCalls = async status => {
    const originals = [];
    for (const {callId, versionId} of receiptIds) {
      const digest = createHash("sha256").update(callId).digest("hex");
      const evidence = await api(evidencePath + "&call_id_digest=" + digest, 200);
      assert.equal(evidence.status, "PENDING");
      assert.deepEqual(evidence.verifiedBatchIds, []);
      assert.equal(evidence.services.length, 1);
      const [entry] = evidence.services;
      assert.equal(entry.status, "VERIFIED");
      assert.equal(entry.paginationCoverage, undefined);
      assert.equal(entry.call.callId, callId);
      assert.equal(entry.call.versionId, versionId);
      assert.equal(entry.call.coverage, "SINGLE_CUSTOMER");
      assert.equal(entry.call.independentResultVerified, true);
      assert.equal(entry.call.rowCount, 1);
      assert.equal(entry.call.applicationStatus, status);
      assert.equal(entry.call.data, undefined);
      assert.equal(entry.call.parameters, undefined);
      assert.equal(JSON.stringify(evidence).includes(allowed.client_id), false);
      originals.push(entry.call);
    }
    return originals;
  };
  const originalReceipt = async status => {
    const receipt = await api(receiptPath, 200);
    assert.equal(receipt.application.id, application.id);
    assert.equal(receipt.application.status, status);
    assert.deepEqual(receipt.application.versionGrants, expectedVersionGrants);
    assert.equal(receipt.application.expiresAt, application.expiresAt);
    assert.equal(receipt.token, null);
    assert.equal(receipt.tokenShownOnce, false);
    return receipt;
  };
  try {
    assert.deepEqual(application.versionGrants, expectedVersionGrants);
    const lifetime = Date.parse(application.expiresAt) - Date.parse(application.createdAt);
    assert.ok(lifetime > 0 && lifetime <= 300000);
    for (const {path, versionId, expected} of services) {
      const first = await invoke(path + "?page=1&page_size=1", 200);
      assert.equal(first.service.versionId, versionId);
      assert.deepEqual(first.data, [expected]);
      assert.equal(first.pagination.total, 1);
      assert.equal(first.pagination.totalPages, 1);
      const next = await invoke(path + "?page=2&page_size=1", 200);
      assert.deepEqual(next.data, []);
      assert.equal(next.pagination.total, 1);
      const denied = await invoke(path + "?client_id=" + encodeURIComponent(forbidden.client_id), 403);
      assert.equal(denied.code, "CUSTOMER_SCOPE_FORBIDDEN");
      assert.equal(denied.data, undefined);
      receiptIds.push({callId: first.callId, versionId});
    }
    assert.equal((await invoke("dapis/" + cash.slug, 403)).code, "SERVICE_FORBIDDEN");
    if (restart) {
      const before = await originalReceipt("ACTIVE"), calls = await checkCalls("ACTIVE");
      const applicationIds = (await api(grantPath, 200)).map(app => app.id);
      await restart();
      assert.deepEqual(await originalReceipt("ACTIVE"), before);
      assert.deepEqual(await checkCalls("ACTIVE"), calls);
      const replay = await api(grantPath, 200, grant, requestId);
      assert.equal(replay.application.id, application.id);
      assert.equal(replay.application.expiresAt, application.expiresAt);
      assert.deepEqual(replay.application.versionGrants, expectedVersionGrants);
      assert.equal(replay.token, null);
      assert.equal(replay.tokenShownOnce, false);
      assert.deepEqual((await api(grantPath, 200)).map(app => app.id), applicationIds);
      for (const {path, versionId, expected} of services) {
        const restored = await invoke(path + "?page=1&page_size=1", 200);
        assert.equal(restored.service.versionId, versionId);
        assert.equal(restored.pagination.total, 1);
        assert.deepEqual(restored.data, [expected]);
        assert.equal((await invoke(path + "?client_id=" + encodeURIComponent(forbidden.client_id), 403)).code, "CUSTOMER_SCOPE_FORBIDDEN");
      }
    }
  } finally {
    const revoked = await api(grantPath + "/" + application.id + "/revoke", 200, {}, randomUUID());
    assert.equal(revoked.status, "REVOKED");
  }
  for (const {path} of services) assert.equal((await invoke(path, 401)).code, "TOKEN_INVALID");
  const revokedReceipt = await originalReceipt("REVOKED"), revokedCalls = await checkCalls("REVOKED");
  if (restart) {
    await restart();
    assert.deepEqual(await originalReceipt("REVOKED"), revokedReceipt);
    assert.deepEqual(await checkCalls("REVOKED"), revokedCalls);
    for (const {path} of services) assert.equal((await invoke(path, 401)).code, "TOKEN_INVALID");
  }
  return {customerScopedServicesVerified: receiptIds.length, scopedApplicationRevoked: true, reviewedMultiServiceReceipt: true,
    ...(restart && {activeGrantRecovered: true, originalGrantReplayDeduplicated: true, revokedGrantRecovered: true})};
}

// The caller owns the disposable local project. Use its public product routes
// for setup, and a separate bearer-only HTTP client for the actual queries.
export async function verifyMysqlReleaseServices({base, api, taskId, releaseId, packageId, packageDigest, batchIds, expectedRows, slugPrefix = "mysql",
  restartCustomerScope, checkCustomerScope = Boolean(restartCustomerScope)}) {
  const {origin} = new URL(base);
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/api\/v2$/);
  assert.equal(batchIds.length, 2);
  assert.equal(new Set(batchIds).size, 2);
  const selector = new URLSearchParams({agent_task_id:taskId, release_id:releaseId, package_digest:packageDigest});
  const sources = await api("/data-services/sources?"+selector, 200);
  assert.deepEqual(sources.map(item => item.id), batchIds);
  const bundle = await api("/delivery/packages/"+packageId, 200);
  assert.equal(bundle.digest, packageDigest);

  async function publish(type, body, source) {
    const collection = "/data-services/"+type+"s";
    const draft = await api(collection, 201, body, randomUUID());
    const path = collection+"/"+draft.id;
    const tested = await api(path+"/test", 200, {pageSize:1}, randomUUID());
    assert.equal(tested.test.status, "PASSED");
    assert.equal(tested.test.versionId, draft.currentVersion.id);
    const {service,version} = await api(path+"/publish", 200, {configHash:draft.currentVersion.configHash}, randomUUID());
    assert.equal(service.status, "PUBLISHED");
    assert.equal(service.publishedVersionId, draft.currentVersion.id);
    assert.equal(version.testId, tested.test.id);
    assert.deepEqual(version.sourceEvidence, source.sourceEvidence);
    return {id:service.id, slug:service.slug, versionId:version.id, configHash:version.configHash};
  }

  const directory = await mkdtemp(join(tmpdir(), "shuduo-mysql-consumer-"));
  const requests = [], versionIds = new Set(), revokedApps = new Set();
  let customerScope;
  try {
    for (const source of sources) {
      const batchId = source.id, sequence = source.sequence;
      assert.equal(source.scope, "LOCAL_TEST_ONLY");
      assert.equal(source.releaseId, releaseId);
      assert.equal(source.packageDigest, packageDigest);
      assert.equal(source.sourceEvidence.sourceReleaseRunId, batchId);
      assert.equal(source.sourceEvidence.syncRunId, bundle.manifest.source.syncInput.runId);
      assert.equal(source.sourceEvidence.snapshotHash, bundle.manifest.source.syncInput.snapshotHash);

      const holdings = await publish("dapi", {name:"虚构持仓市值查询 "+sequence, slug:slugPrefix+"-holdings-"+sequence,
        sourceReleaseRunId:batchId, fields:holdingsFields, rateLimitPerMinute:12, timeoutMs:3000}, source);
      const cash = await publish("dapi", {name:"虚构可用现金查询 "+sequence, slug:slugPrefix+"-cash-"+sequence,
        sourceReleaseRunId:batchId, fields:cashFields, rateLimitPerMinute:12, timeoutMs:3000}, source);
      const combined = await publish("xapi", {name:"虚构客户资产组合 "+sequence, slug:slugPrefix+"-assets-"+sequence,
        steps:[{alias:"holdings",dapiId:holdings.id,dapiVersionId:holdings.versionId},
          {alias:"cash",dapiId:cash.id,dapiVersionId:cash.versionId}], rateLimitPerMinute:6, timeoutMs:3000}, source);
      for (const service of [holdings,cash,combined]) versionIds.add(service.versionId);

      const selected = new URLSearchParams(selector);
      selected.set("release_batch_id",batchId);
      if (checkCustomerScope && batchId === batchIds[0]) {
        customerScope = await verifyMysqlCustomerScope({base, api, selector: selected, holdings, cash, combined, expectedRows, restart:restartCustomerScope});
        const unverified = await api("/data-services/task-evidence?"+selected, 200);
        assert.equal(unverified.status, "PENDING");
        assert.deepEqual(unverified.verifiedBatchIds, []);
        assert.equal(unverified.services.find(item => item.serviceId === combined.id)?.call?.coverage, "SINGLE_CUSTOMER");
      }

      const sourceIdentity = {schema:"shuduo-service-consumer-source/v1", scope:"LOCAL_TEST_ONLY", sourceKind:"AGENT",
        taskId, revisionId:bundle.manifest.source.revisionId, revisionHash:bundle.manifest.source.sqlHash,
        developmentRunId:bundle.manifest.source.runId, contextId:bundle.manifest.source.contextId,
        validationContractId:bundle.manifest.source.validationContractId, packageDigest, releaseId, sourceReleaseRunId:batchId};
      const planFile = join(directory,"plan-"+sequence+".json"), tokenFile = join(directory,"token-"+sequence);
      const reportFile = join(directory,"report-"+sequence+".json");
      const now = Date.now();
      const plan = {protocol:"SERVICE_CONSUMER_V2", authorized:true, testOnly:true, origin, approvedOrigin:origin,
        source:sourceIdentity, startedAt:new Date(now).toISOString(), deadline:new Date(now+120000).toISOString(),
        timeoutMs:5000, maxRequests:15, expectedRows, reportFile,
        dapis:[{...holdings, alias:"holdings", fields:holdingsFields, granted:true},
          {...cash, alias:"cash", fields:cashFields, granted:false}], xapi:combined,
        ungranted:{type:"DAPI", slug:cash.slug}, rateLimit:{serviceId:combined.id, perMinute:6}};
      await writeFile(planFile, JSON.stringify(plan), {mode:0o600,flag:"wx"});
      const issued = await api("/data-services/applications", 201,
        {name:"虚构持仓只读验收应用 "+sequence, serviceIds:[holdings.id,combined.id]}, randomUUID());
      try {
        assert.deepEqual(issued.application.versionGrants, {[holdings.id]:holdings.versionId,[combined.id]:combined.versionId});
        const lifetime = Date.parse(issued.application.expiresAt)-Date.parse(issued.application.createdAt);
        assert.ok(lifetime > 0 && lifetime <= 3600000);
        await writeFile(tokenFile, issued.token, {mode:0o600,flag:"wx"});
        const consume = await runConsumerAcceptance({planFile,tokenFile,phase:"consume",execute:true});
        assert.equal(consume.result, "PASSED");
      } finally {
        const revoked = await api("/data-services/applications/"+issued.application.id+"/revoke", 200, {}, randomUUID());
        assert.equal(revoked.status, "REVOKED");
        revokedApps.add(revoked.id);
      }
      const done = await runConsumerAcceptance({planFile,tokenFile,phase:"revoked",execute:true});
      assert.deepEqual(done.phases, {consume:"PASSED",revoked:"PASSED"});
      assert.equal(done.requestCount, 15);
      requests.push(done.requestCount);
      await rm(tokenFile);

      const localReport = JSON.parse(await readFile(reportFile,"utf8"));
      const logs = await api("/data-services/calls", 200);
      const byDigest = new Map(logs.map(log => [createHash("sha256").update(log.id).digest("hex"), log]));
      for (const query of localReport.requests.filter(row => row.statusCode === 200)) {
        const saved = byDigest.get(query.callIdDigest);
        assert.ok(saved);
        assert.equal(saved.applicationId, issued.application.id);
        assert.equal(saved.serviceId, query.serviceId);
        assert.equal(saved.serviceVersionId, query.versionId);
        assert.equal(saved.resultHash, query.rowsDigest);
        assert.equal(saved.rowCount, query.rowCount);
      }
      const evidence = await api("/data-services/task-evidence?"+selected, 200);
      assert.equal(evidence.status, "VERIFIED");
      assert.deepEqual(evidence.verifiedBatchIds, [batchId]);
      assert.equal(evidence.monitoring.sequence, sequence);
      for (const service of [holdings,combined]) {
        const entry = evidence.services.find(item => item.serviceId === service.id && item.versionId === service.versionId);
        assert.equal(entry?.status, "VERIFIED");
        assert.deepEqual(entry.source, sourceIdentity);
        assert.deepEqual(entry.sourceRunIds, [batchId]);
        assert.equal(entry.call.independentResultVerified, true);
        assert.equal(entry.call.applicationStatus, "REVOKED");
        assert.deepEqual(entry.paginationCoverage, {status:"COMPLETE", applicationId:issued.application.id,
          pageSize:1, totalPages:2, verifiedPages:[1,2]});
      }
    }
    const both = await api("/data-services/task-evidence?"+selector, 200);
    assert.equal(both.status, "VERIFIED");
    assert.deepEqual(new Set(both.verifiedBatchIds), new Set(batchIds));
    assert.equal(versionIds.size, 6);
    assert.equal(revokedApps.size, 2);
    return {serviceVersions:versionIds.size, verifiedConsumptionBatches:both.verifiedBatchIds.length,
      consumerRequestsPerBatch:requests, verifiedPagesPerService:2, revokedFixtureApplications:revokedApps.size,
      independentHttpScope:"LOCAL_TEST_ONLY", ...customerScope};
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
}
