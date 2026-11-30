import assert from "node:assert/strict";

// The caller provides a disposable source with a nullable fixture_currency and
// one fictional position. Only the test writer changes the source.
export async function verifyMysqlSyncContract({ api, source, metadata, mapping, updateCurrency }) {
  const target = "raw_positions_contract";
  const template = { name: "虚构契约持仓", sourceId: source.id, sourceRevisionId: metadata.revisionId,
    metadataVersionId: metadata.id, targetTable: target, mode: "FULL",
    mapping: { ...mapping, fixture_currency: "fixture_currency" }, keyFields: ["position_id"] };
  const original = await api("/sync/tasks", 201, template, "mysql-contract-original");
  await api("/sync/tasks/" + original.id + "/run", 200, {}, "mysql-contract-seed");
  const targetRows = () => api("/sync/targets/" + target + "/rows", 200);
  const seed = await targetRows();
  assert.equal(seed.length, 1);
  assert.equal(seed[0].fixture_currency, "CNY");

  const contract = await api("/contracts", 201, {
    name: "虚构持仓落地契约", assetId: "landing:" + target, code: "fixture_mysql_contract", owner: "虚构工程师",
    description: "保留已通过的原虚构持仓结果", compatibility: "FULL",
    qualitySlo: { minPassRate: 1, maxFreshnessSeconds: 3600 },
  }, "mysql-contract-create");
  const contractPath = "/contracts/" + contract.id;
  const fields = contract.currentVersion.fields.map(field => field.name === "fixture_currency"
    ? { ...field, nullable: false } : field);
  const assessment = await api(contractPath + "/assess", 201, { fields }, "mysql-contract-assess");
  assert.equal(assessment.change.breaking, true);
  const strict = await api(contractPath + "/versions", 201,
    { assessmentId: assessment.id, acknowledgeBreaking: true }, "mysql-contract-v2");
  const versionId = strict.currentVersion.id;
  const chosen = { contractId: contract.id, versionId };
  const gated = await api("/sync/tasks", 201, { ...template, mode: "INCREMENTAL_UPSERT",
    contractSelection: chosen }, "mysql-contract-gated-task");
  assert.equal(gated.contractSelection.versionId, versionId);
  assert.match(gated.contractSelection.policyHash, /^[a-f0-9]{64}$/);
  const path = "/sync/tasks/" + gated.id;

  await updateCurrency(null);
  const rejected = await api(path + "/run", 409, {}, "mysql-contract-blocked");
  assert.equal(rejected.code, "SYNC_CONTRACT_BLOCKED");
  const originalFailure = await api(path + "/requests?request_key=mysql-contract-blocked", 200);
  assert.equal(originalFailure.run.id, rejected.runId);
  assert.equal(originalFailure.state, "FAILED");
  assert.equal(originalFailure.run.contractCheck.status, "FAILED");
  assert.equal(originalFailure.run.contractCheck.rowFailureCount, 1);
  assert.deepEqual(originalFailure.run.contractCheck.nullViolations, ["fixture_currency"]);
  assert.equal(originalFailure.landingEvidence, undefined);
  assert.deepEqual(await targetRows(), seed);

  await updateCurrency("HKD");
  const repeated = await api(path + "/run", 200, {}, "mysql-contract-blocked");
  assert.equal(repeated.id, rejected.runId);
  assert.equal(repeated.status, "FAILED");
  assert.deepEqual(await targetRows(), seed);
  const committed = await api(path + "/run", 200, {}, "mysql-contract-repaired");
  assert.equal(committed.status, "SUCCEEDED");
  assert.match(committed.contractCheckId, /^[a-f0-9-]{36}$/);
  const fixed = await targetRows();
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].fixture_currency, "HKD");
  const confirmed = await api(path + "/requests?request_key=mysql-contract-repaired", 200);
  assert.equal(confirmed.landingEvidence.contractCheckId, committed.contractCheckId);
  assert.equal(confirmed.run.contractCheck.status, "PASSED");

  const full = await api("/sync/tasks", 201, { ...template, contractSelection: chosen }, "mysql-contract-full-task");
  const fullPath = "/sync/tasks/" + full.id;
  await updateCurrency(null);
  assert.equal((await api(fullPath + "/run", 409, {}, "mysql-contract-full-blocked")).code, "SYNC_CONTRACT_BLOCKED");
  // A failed FULL was ready to replace the entire target. Its transaction
  // must preserve both the old rows and their individual timestamps.
  assert.deepEqual(await targetRows(), fixed);
  await updateCurrency("HKD");
  assert.equal((await api(fullPath + "/run", 200, {}, "mysql-contract-full-accepted")).status, "SUCCEEDED");
  const final = await targetRows();
  assert.equal(final[0].fixture_currency, "HKD");

  const change = await api(contractPath + "/assess", 201, { fields: contract.currentVersion.fields }, "mysql-contract-next-assess");
  await api(contractPath + "/versions", 201, { assessmentId: change.id, acknowledgeBreaking: true }, "mysql-contract-v3");
  const stale = await api(path + "/run", 409, {}, "mysql-contract-previous-policy");
  assert.equal(stale.code, "SYNC_CONTRACT_STALE");
  assert.deepEqual(await targetRows(), final);
  assert.equal((await api(path + "/run", 200, {}, "mysql-contract-repaired")).id, committed.id);
  return { mysqlContractGate: true, failedCandidateRows: 1, originalTargetRetained: true,
    repairedCurrency: fixed[0].fixture_currency, guardedModes: ["FULL", "INCREMENTAL_UPSERT"],
    previousPolicyBlocked: true, historicalReceiptRetained: true };
}
