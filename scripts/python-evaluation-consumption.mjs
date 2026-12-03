import { createHash } from "node:crypto";
import { getContext } from "../src/v2/context.mjs";
import { normalizedServiceSourceRows, serviceHash } from "../src/v2/data-services.mjs";
import { checkPythonDapiBatch } from "../src/v2/python-lifecycle-evaluation.mjs";

function grantRequestId(key) {
  const digest = createHash("sha256").update(key).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export async function verifyPythonEvaluationConsumption({
  request, store, project, item, releaseRuns, caseNumber, evaluationRunId, key, stage,
}) {
  const expectedRows = normalizedServiceSourceRows(getContext(item.contextId).expected);
  const resultHash = serviceHash(expectedRows);
  for (const batch of releaseRuns) {
    const label = `${caseNumber}-${batch.sequence}`;
    const dapi = await request("/data-services/dapis", {
      body: {
        name: `Python资产查询 ${label}`,
        slug: `python-assets-${label}-${evaluationRunId.slice(0, 8)}`,
        sourceReleaseRunId: batch.id,
        fields: Object.keys(expectedRows[0]),
        timeoutMs: 1000,
        rateLimitPerMinute: 10,
      },
      idempotencyKey: key(item.caseId, "dapi-" + label),
    });
    const current = await request(`/data-services/dapis/${dapi.id}`);
    const candidate = current.currentVersion;
    if (candidate?.sourceReleaseRunId !== batch.id || candidate.sourceEngine !== "CPython" ||
        candidate.snapshotHash !== resultHash) throw new Error("Python DAPI 草稿与原批次或结果摘要不一致");
    const verifiedTest = test => test?.serviceId === dapi.id && test.versionId === candidate.id &&
      test.configHash === candidate.configHash && test.resultHash === resultHash &&
      test.rowCount === expectedRows.length && test.status === "PASSED";
    const savedTest = store.list("data_service_test", project).find(verifiedTest);
    const test = savedTest ?? (await request(`/data-services/dapis/${dapi.id}/test`, {
      body: { page: 1, page_size: 10 },
      idempotencyKey: key(item.caseId, "dapi-test-" + label),
    })).test;
    if (!verifiedTest(test)) throw new Error("Python DAPI 未通过同一草稿版本的独立结果测试");
    const { service, version } = await request(`/data-services/dapis/${dapi.id}/publish`, {
      body: { configHash: test.configHash }, idempotencyKey: key(item.caseId, "dapi-publish-" + label),
    });
    const { application, token } = await request("/data-services/applications", {
      body: { name: `Python评测调用方 ${label}`, serviceIds: [dapi.id],
        expectedVersionGrants: { [dapi.id]: version.id } },
      idempotencyKey: grantRequestId(key(item.caseId, "application-" + label)),
    });
    const open = () => request(`/open/dapis/${service.slug}?page=1&page_size=10`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    let proof;
    try {
      const invocation = await open();
      proof = checkPythonDapiBatch({ batchId: batch.id, version, applicationId: application.id,
        expectedRows, invocation, call: store.get("service_call", invocation.callId, project) });
    } finally {
      const revoked = await request(`/data-services/applications/${application.id}/revoke`, { body: {} });
      if (revoked.status !== "REVOKED") throw new Error("Python评测应用撤销未确认");
    }
    try {
      await open();
      throw new Error("已撤销的 Python 评测应用仍可调用");
    } catch (error) {
      if (error.status !== 401 || error.body?.code !== "TOKEN_INVALID") throw error;
    }
    stage.batches.push({ ...proof, applicationId: application.id, revoked: true, revokedCallDenied: true });
    stage.evidenceIds.push(proof.serviceId, proof.callId);
  }
  stage.status = "PASSED";
}
