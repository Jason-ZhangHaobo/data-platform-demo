import test from "node:test";
import assert from "node:assert/strict";
import { assetAgentRecoveryLocation, assetAgentRecoveryMarker, createAssetAgentSubmission } from "../../web/src/asset-agent-submission.ts";

const requestId = "7b1eebb0-4abe-4f5b-b9c9-b57699ad5000";
const taskId = "38f8c2f2-2784-4128-afcb-dea606081111";
const message = "请核对虚构持仓的来源";
const correct = { id: taskId, requestId, message, status: "QUEUED" };

test("asset question submission writes the request key first and restores it through a clean link", async () => {
  const recorded = [], api = async (path, body, options) => {
    recorded.push([path, body, options?.idempotencyKey]);
    if (body) { assert.equal(recorded[0], requestId); throw Error("lost acknowledgement"); }
    return correct;
  };
  const original = createAssetAgentSubmission({ api, makeKey: () => requestId, onPending: key => recorded.push(key) });
  await assert.rejects(original.submit({ message }), /lost acknowledgement/);
  assert.equal(original.snapshot().key, requestId);
  assert.equal(recorded[1][2], requestId);
  original.close();
  const link = assetAgentRecoveryLocation("https://example.invalid/v2/?module=assets&unrelated=0", requestId);
  assert.equal(link.searchParams.has("unrelated"), false);
  assert.doesNotMatch(link.href, /message|token/);
  const marker = assetAgentRecoveryMarker(link.href);
  assert.deepEqual(marker, { state: "VALID", requestId });
  const restored = createAssetAgentSubmission({ api, initialKey: marker.requestId, onPending: () => {} });
  assert.equal(restored.snapshot().canRetry, false);
  assert.deepEqual(await restored.recover(), correct);
  assert.equal(recorded.at(-1)[0], `/assets/agent/requests/${requestId}`);
  assert.equal(recorded.filter(item => Array.isArray(item) && item[1]).length, 1);
  assert.equal(assetAgentRecoveryMarker(link.href + "&asset_agent_request=" + requestId).state, "INVALID");
});

test("explicit retry requires an authoritative missing record and keeps the original question", async () => {
  let failure, wrong = false, writes = 0;
  const controller = createAssetAgentSubmission({ makeKey: () => requestId, onPending: () => {}, api: async (path, body) => {
    if (body) { writes++; assert.equal(body.message, message); if (writes === 1) throw Error("lost response"); return correct; }
    if (failure) throw failure;
    return wrong ? { ...correct, requestId: taskId } : correct;
  } });
  await assert.rejects(controller.submit({ message }), /lost response/);
  failure = Object.assign(Error("missing legacy route"), { status: 404 });
  await assert.rejects(controller.retry(), /尚未确认/);
  assert.equal(writes, 1);
  failure = undefined; wrong = true;
  await assert.rejects(controller.recover(), /与原问答不一致/);
  assert.equal(controller.snapshot().key, requestId);
  failure = Object.assign(Error("original missing"), { status: 404, code: "ASSET_AGENT_REQUEST_MISSING" });
  assert.deepEqual(await controller.retry(), correct);
  assert.equal(writes, 2);
});
