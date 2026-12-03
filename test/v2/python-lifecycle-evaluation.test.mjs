import test from "node:test";
import assert from "node:assert/strict";
import { getContext } from "../../src/v2/context.mjs";
import { normalizedServiceSourceRows, serviceHash } from "../../src/v2/data-services.mjs";
import {
  checkPythonDapiBatch,
  pythonLifecycleCases,
  pythonLifecycleContract,
  pythonLifecycleStages,
  summarizePythonLifecycleEvaluation,
  validatePythonLifecycleCases,
} from "../../src/v2/python-lifecycle-evaluation.mjs";

test("Python DAPI consumption requires the original batch and independently expected complete result", () => {
  const expectedRows = normalizedServiceSourceRows(getContext("cash-change").expected);
  const resultHash = serviceHash(expectedRows);
  const input = {
    batchId: "original-batch", applicationId: "original-app", expectedRows,
    version: { id: "original-version", serviceId: "original-service", sourceEngine: "CPython",
      sourceReleaseRunId: "original-batch", snapshotHash: resultHash },
    invocation: { callId: "original-call", data: structuredClone(expectedRows), localTestOnly: true,
      service: { id: "original-service", type: "DAPI", versionId: "original-version" },
      pagination: { page: 1, total: expectedRows.length, totalPages: 1 } },
    call: { id: "original-call", serviceId: "original-service", serviceVersionId: "original-version",
      applicationId: "original-app", outcome: "SUCCEEDED", statusCode: 200, rowCount: expectedRows.length,
      resultHash, invocationEvidence: { channel: "BEARER_HTTP" } },
  };
  assert.equal(checkPythonDapiBatch(input).resultHash, resultHash);
  for (const change of [
    value => { value.version.sourceReleaseRunId = "other-batch"; },
    value => { value.invocation.data[0].available_cash = "0.00"; value.call.resultHash = serviceHash(value.invocation.data); },
    value => { value.invocation.data.pop(); },
    value => { value.invocation.pagination.totalPages = 2; },
    value => { value.call.applicationId = "other-app"; },
    value => { delete value.call.invocationEvidence; },
  ]) {
    const changed = structuredClone(input);
    change(changed);
    assert.throws(() => checkPythonDapiBatch(changed), /未通过核对/);
  }
});

test("Python lifecycle freezes five contexts separately from SQL evidence", () => {
  const cases = pythonLifecycleCases(),
    validated = validatePythonLifecycleCases(cases);
  assert.equal(cases.length, 5);
  assert.equal(new Set(cases.map((item) => item.caseId)).size, 5);
  assert.equal(pythonLifecycleContract.targetRate, 0.85);
  assert.equal(validated.caseSetDigest.length, 64);
  assert.deepEqual(Object.values(validated.perContext), [1, 1, 1, 1, 1]);
});

test("Python lifecycle requires every stage and every frozen case", () => {
  const cases = pythonLifecycleCases(),
    passedStages = Object.fromEntries(
      pythonLifecycleStages.map((stage) => [
        stage,
        { status: "PASSED", evidenceIds: [stage] },
      ]),
    ),
    outcomes = cases.map((item) => ({
      caseId: item.caseId,
      stages: structuredClone(passedStages),
      localFullLifecycleE2E: true,
      publicDeployed: false,
      modelAttemptCount: 1,
      reportedTokens: 100,
      scheduledBatchCount: 2,
    }));
  const complete = summarizePythonLifecycleEvaluation(cases, outcomes);
  assert.equal(complete.succeededCaseCount, 5);
  assert.equal(complete.targetMet, true);
  assert.equal(complete.totalScheduledBatches, 10);
  assert.equal(complete.agentIndependentE2E, false);
  const partial = summarizePythonLifecycleEvaluation(cases, outcomes.slice(0, 4));
  assert.equal(partial.finalRateAvailable, false);
  assert.equal(partial.targetMet, false);
  outcomes[0].stages.dapiConsumption.status = "FAILED";
  const failed = summarizePythonLifecycleEvaluation(cases, outcomes);
  assert.equal(failed.succeededCaseCount, 4);
  assert.equal(failed.targetMet, false);
});

