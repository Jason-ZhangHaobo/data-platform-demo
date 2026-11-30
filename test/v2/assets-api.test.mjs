import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MetadataStore } from "../../src/v2/store.mjs";
import { LandingStore, identityPositionMapping } from "../../src/v2/ingestion.mjs";
import { StreamStateStore } from "../../src/v2/realtime.mjs";
import { createV2Server, PROJECT } from "../../src/v2/server.mjs";
import { V2Client } from "../../src/v2/client.mjs";
import { runV2Cli } from "../../bin/shuduo.mjs";
import { handleV2Mcp } from "../../bin/shuduo-mcp.mjs";

const csv =
  "position_id,client_id,security_code,asset_class,industry,market_value,trade_date\n" +
  "POS-001,CLIENT-001,SEC-DEMO-001,股票,金融,1000.00,2026-09-10\n" +
  "POS-002,CLIENT-001,SEC-DEMO-002,债券,公共事业,500.00,2026-09-10\n";

async function request(base, path, body, key = "asset-api") {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shuduo-Client": "workbench",
      "Idempotency-Key": key,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}
async function waitForTask(base, id) {
  for (let index = 0; index < 100; index++) {
    const response = await request(base, `/assets/agent/tasks/${id}`);
    if (!["QUEUED", "RUNNING"].includes(response.body.status)) return response.body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("资产Agent任务未完成");
}

test("asset question receipts reconcile the original accepted request across API, CLI and MCP without another call", async t => {
  const store = new MetadataStore(":memory:");
  let plannerCalls = 0;
  const app = createV2Server({ store, env: { V2_LOCAL_DEVELOPMENT: "true", V2_RELEASE_SCHEDULER_MODE: "DISABLED" },
    assetPlanner: async () => {
      plannerCalls++;
      return { insight: { answer: "使用已登记的虚构持仓资产", assetIds: ["fixture:positions"], caveats: [] },
        model: "TEST_DOUBLE", usage: { total_tokens: 12 } };
    } });
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); store.close();
  });
  const base = `http://127.0.0.1:${app.server.address().port}/api/v2`, requestId = randomUUID();
  const message = "请核对虚构财富顾问的持仓来源口径", path = `/assets/agent/requests/${requestId}`;
  assert.equal((await request(base, path)).body.code, "ASSET_AGENT_REQUEST_MISSING");
  const accepted = await fetch(base + "/assets/agent/tasks", { method: "POST", headers: {
    "Content-Type": "application/json", "X-Shuduo-Client": "workbench", "Idempotency-Key": requestId,
  }, body: JSON.stringify({ message }) });
  assert.equal(accepted.status, 202);
  await accepted.body.cancel();
  const earlier = await request(base, path);
  assert.equal(earlier.status, 200);
  assert.equal(earlier.body.requestId, requestId);
  assert.equal(earlier.body.submittedBy, undefined);
  const task = await waitForTask(base, earlier.body.id);
  assert.equal(task.status, "SUCCEEDED");
  const replay = await request(base, "/assets/agent/tasks", { message }, requestId);
  assert.equal(replay.body.id, task.id);
  assert.equal((await request(base, "/assets/agent/tasks", { message: "不同的虚构问答要求" }, requestId)).status, 409);

  const login = { email: "separate-asset-reviewer@example.invalid", password: "SyntheticAssetReviewer!3000" };
  app.auth.bootstrapAdmin({ ...login, displayName: "虚构独立评审员" });
  const session = app.auth.sessionResponse(app.auth.login(login), false);
  const headers = { Cookie: session.cookies.map(value => value.split(";", 1)[0]).join("; "),
    "X-CSRF-Token": session.body.csrfToken, "X-Shuduo-Client": "workbench",
    "Idempotency-Key": requestId, "Content-Type": "application/json" };
  const foreignRead = await fetch(base + path, { headers });
  assert.equal(foreignRead.status, 403);
  assert.equal((await foreignRead.json()).id, undefined);
  assert.equal((await fetch(base + "/assets/agent/tasks", { headers, method: "POST", body: JSON.stringify({ message }) })).status, 403);

  const legacyKey = randomUUID();
  const legacy = store.deduplicate(`${PROJECT}:asset-agent-task:${legacyKey}`,
    createHash("sha256").update(JSON.stringify({ message })).digest("hex"),
    () => store.create("asset_agent_task", PROJECT, { message, status: "FAILED" }));
  assert.equal((await request(base, `/assets/agent/requests/${legacyKey}`)).status, 409);
  assert.equal((await request(base, "/assets/agent/tasks", { message }, legacyKey)).body.id, legacy.id);

  let cliReceipt;
  const client = new V2Client({ baseUrl: base });
  assert.equal(await runV2Cli(["assets", "agent-request", "--request-id", requestId], {},
    { client, output: line => { cliReceipt = JSON.parse(line); } }), 0);
  const mcp = JSON.parse(await handleV2Mcp({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "asset_agent_request", arguments: { requestId } } }, { client }));
  assert.deepEqual(JSON.parse(mcp.result.content[0].text), cliReceipt);
  assert.equal(cliReceipt.id, task.id);
  assert.equal(cliReceipt.usage.total_tokens, 12);
  assert.equal(plannerCalls, 1);
});

test("V2 asset API searches lineage, executes metrics/standards and grounds Agent", async () => {
  const root = mkdtempSync(join(tmpdir(), "shuduo-assets-api-")),
    fixtureRoot = join(root, "sources"),
    streamRoot = join(root, "streams"),
    store = new MetadataStore(join(root, "platform.sqlite")),
    landingStore = new LandingStore(join(root, "landing.sqlite")),
    stateStore = new StreamStateStore(":memory:");
  mkdirSync(fixtureRoot, { recursive: true });
  mkdirSync(streamRoot, { recursive: true });
  writeFileSync(join(fixtureRoot, "positions.csv"), csv);
  const app = createV2Server({
    store,
    landingStore,
    streamStateStore: stateStore,
    fixtureRoot,
    streamFixtureRoot: streamRoot,
    env: { V2_LOCAL_DEVELOPMENT: "true" },
    assetPlanner: async ({ assets }) => ({
      insight: {
        answer: "证券持仓落地表来自真实CSV同步，可用于持仓市值指标。",
        assetIds: [assets.find((asset) => asset.id === "landing:raw_positions").id],
        lineageFocusAssetId: "landing:raw_positions",
        caveats: ["当前只证明本机版本绑定血缘"],
      },
      model: "TEST_DOUBLE",
      usage: { total_tokens: 100 },
    }),
  });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}/api/v2`;
  try {
    const source = await request(
      base,
      "/sources",
      {
        name: "资产目录持仓源",
        sourceType: "LOCAL_CSV",
        fileName: "positions.csv",
      },
      "asset-source",
    );
    await request(base, `/sources/${source.body.id}/test`, {}, "asset-source-test");
    await request(base, `/sources/${source.body.id}/metadata`, {}, "asset-source-meta");
    const task = await request(
      base,
      "/sync/tasks",
      {
        name: "资产目录持仓落地",
        sourceId: source.body.id,
        targetTable: "raw_positions",
        mode: "FULL",
        mapping: identityPositionMapping,
        keyFields: ["position_id"],
        watermarkField: "trade_date",
      },
      "asset-sync-task",
    );
    const synced = await request(base, `/sync/tasks/${task.body.id}/run`, {}, "asset-sync-run");
    assert.equal(synced.body.status, "SUCCEEDED");
    const draft = await request(base, "/sync/tasks", {
      name: "新草稿", sourceId: source.body.id, targetTable: "raw_positions", mode: "FULL",
      mapping: {...identityPositionMapping, market_value:"draft_amount"}, keyFields: ["position_id"], watermarkField: "trade_date",
    }, "newer-draft");
    assert.equal(draft.status, 201);

    const search = await request(base, "/assets?q=market_value");
    assert.equal(search.status, 200);
    assert.ok(search.body.some((asset) => asset.id === "landing:raw_positions"));
    const encoded = encodeURIComponent("landing:raw_positions"),
      annotation = await request(
        base,
        `/assets/${encoded}/annotation`,
        {
          businessName: "证券持仓明细",
          description: "财富顾问资产分析使用的虚构持仓明细",
          domain: "财富管理",
          owner: "数据产品负责人",
          classification: "INTERNAL_DEMO",
          tags: ["持仓", "T+1"],
        },
        "asset-annotation",
      );
    assert.equal(annotation.status, 201);
    assert.equal(annotation.body.businessName, "证券持仓明细");
    const landed = (await request(base, `/assets/${encoded}`)).body;
    assert.equal(landed.versionId, synced.body.id);
    assert.equal(landed.syncSource.metadataVersionId, synced.body.metadataVersionId);
    assert.equal(landed.evidenceHash, synced.body.targetHash);
    assert.ok(landed.fields.some(field=>field.name==="market_value"));
    assert.ok(!landed.fields.some(field=>field.name==="draft_amount"));
    const lineage = await request(base, `/assets/${encoded}/lineage`);
    assert.deepEqual(lineage.body.edges.map(edge=>[edge.evidenceId,edge.sourceVersionId,edge.targetVersionId]),
      [[synced.body.id,synced.body.metadataVersionId,synced.body.id]]);

    const metric = await request(
        base,
        "/metrics",
        {
          name: "持仓市值",
          code: "holding_market_value",
          assetId: "landing:raw_positions",
          aggregation: "SUM",
          field: "market_value",
          groupBy: "asset_class",
          definition: "按资产类别汇总持仓明细market_value，不含现金",
        },
        "asset-metric",
      ),
      metricRun = await request(
        base,
        `/metrics/${metric.body.id}/run`,
        {},
        "asset-metric-run",
      );
    assert.equal(metricRun.body.status, "SUCCEEDED");
    assert.deepEqual(metricRun.body.values, [
      { group: "股票", value: "1000.00" },
      { group: "债券", value: "500.00" },
    ]);

    const standard = await request(
        base,
        "/standards",
        {
          name: "证券代码格式",
          code: "security_code_format",
          assetId: "landing:raw_positions",
          field: "security_code",
          semanticType: "SECURITY_CODE",
          description: "虚构证券代码必须使用SEC-前缀",
        },
        "asset-standard",
      ),
      check = await request(
        base,
        `/standards/${standard.body.id}/check`,
        {},
        "asset-standard-check",
      );
    assert.equal(check.body.status, "PASSED");
    assert.equal(check.body.evaluatedCount, 2);

    const started = await request(
        base,
        "/assets/agent/tasks",
        { message: "找出能计算持仓市值的资产并解释来源" },
        "asset-agent",
      ),
      completed = await waitForTask(base, started.body.id);
    assert.equal(started.status, 202);
    assert.equal(completed.status, "SUCCEEDED");
    assert.equal(completed.completionScope, "ASSET_DISCOVERY");
    assert.deepEqual(completed.insight.assetIds, ["landing:raw_positions"]);
    assert.deepEqual(completed.insight.syncCitations, [{
      assetId:"landing:raw_positions",runId:synced.body.id,metadataVersionId:synced.body.metadataVersionId,targetHash:synced.body.targetHash,
    }]);
    assert.equal(completed.fullLifecycleE2E, false);
    const captured = app.assets.agentContext();
    const refreshed = await request(base, `/sync/tasks/${task.body.id}/run`, {}, "same-content-new-run");
    assert.equal(refreshed.body.targetHash, synced.body.targetHash);
    assert.notEqual(refreshed.body.id, synced.body.id);
    assert.equal((await request(base, `/assets/${encoded}`)).body.versionId, refreshed.body.id);
    assert.throws(()=>app.assets.validateAgentInsight(completed.insight,captured),{code:"ASSET_SYNC_CITATION_CHANGED"});
    const saved = (await request(base, `/assets/agent/tasks/${started.body.id}`)).body;
    assert.deepEqual(saved.insight.syncCitations,completed.insight.syncCitations);
    landingStore.db.prepare("UPDATE landing_rows SET payload=json_set(payload,'$.market_value','900.00') WHERE target_table='raw_positions'").run();
    const altered = (await request(base, `/assets/${encoded}`)).body;
    assert.equal(altered.syncSource.status,"UNCONFIRMED");
    assert.deepEqual(altered.lineage.edges,[]);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
    stateStore.close();
    landingStore.close();
    store.close();
  }
});
