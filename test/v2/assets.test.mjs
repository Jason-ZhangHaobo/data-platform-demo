import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MetadataStore } from "../../src/v2/store.mjs";
import {
  IngestionManager,
  LandingStore,
  identityPositionMapping,
} from "../../src/v2/ingestion.mjs";
import { RealtimeManager, StreamStateStore } from "../../src/v2/realtime.mjs";
import { BusinessQueryStore, DataServiceManager } from "../../src/v2/data-services.mjs";
import { AssetCatalogManager } from "../../src/v2/assets.mjs";
import { QualityManager } from "../../src/v2/quality.mjs";
import { ReportDataStore, ReportManager } from "../../src/v2/reports.mjs";
import { kafkaFlinkAdapter } from "../../src/v2/realtime-kafka-flink.mjs";
import { generateAssetInsight } from "../../src/v2/model.mjs";
import { PROJECT } from "../../src/v2/server.mjs";

const csv =
  "position_id,client_id,security_code,asset_class,industry,market_value,trade_date\n" +
  "POS-001,CLIENT-001,SEC-DEMO-001,股票,金融,1000.00,2026-09-10\n" +
  "POS-002,CLIENT-001,SEC-DEMO-002,债券,公共事业,500.00,2026-09-10\n";
const events =
  '{"event_id":"EVT-Q-001","sequence":1,"security_code":"SEC-DEMO-001","event_time":"2026-09-14T09:30:00.000Z","price":"10.00","volume":100}\n' +
  '{"event_id":"EVT-Q-002","sequence":2,"security_code":"SEC-DEMO-002","event_time":"2026-09-14T09:30:01.000Z","price":"101.50","volume":200}\n';

test("only complete stopped Kafka windows with matching artifacts are executable assets",t=>{
  const root=mkdtempSync(join(tmpdir(),"shuduo-window-assets-")),store=new MetadataStore(":memory:");
  t.after(()=>{store.close();rmSync(root,{force:true,recursive:true});});
  const hash=value=>createHash("sha256").update(value).digest("hex");
  const sqlDigest=hash(readFileSync(new URL("../../scripts/realtime-lab/live-windows.sql",import.meta.url)));
  const job=store.create("stream_job",PROJECT,{adapter:kafkaFlinkAdapter,name:"虚构实时窗口"});
  const make=(rows,count,previous)=>{
    const run=store.create("stream_run",PROJECT,{jobId:job.id,adapter:kafkaFlinkAdapter,status:"STOPPED",
      actualExecution:true,publicDeployed:false,liveSqlDigest:sqlDigest,...(previous && {liveSourceRunId:previous.run.id})});
    const directory=join(root,"run-"+run.id,"session","run"),savepoint=join(directory,"savepoints","savepoint-test");
    mkdirSync(savepoint,{recursive:true});
    const plan=JSON.stringify({sqlDigest,offsets:[{partition:0,offset:5}]});
    const state="fictional Flink savepoint "+run.id;
    writeFileSync(join(directory,"live-plan.json"),plan);
    writeFileSync(join(savepoint,"_metadata"),state);
    const liveWindow={protocol:"shuduo-live-window-stream/v1",state:"STOPPED",sourcePartitions:1,
      flinkJobId:"1".repeat(32),planDigest:hash(plan),savepointDigest:hash(state),committedWindowCount:count,windowRows:rows,
      ...(previous && {restoredSavepointDigest:previous.run.liveWindow.savepointDigest})};
    const receipt=join(directory,"evidence.json");
    writeFileSync(receipt,JSON.stringify({...liveWindow,sqlDigest}));
    return {run:store.update("stream_run",run.id,PROJECT,{liveWindow}),receipt};
  };
  const rows=Array.from({length:24},(_,i)=>({
    security_code:"SEC-DEMO-001",window_start_utc:new Date(Date.UTC(2026,10,1,0,0,i*10)).toISOString().slice(0,19).replace("T"," "),
    event_count:1,total_volume:i+2,
  }));
  const original=make(rows.slice(0,2),2),resumed=make(rows.slice(2,3),1,original),truncated=make(rows,25);
  const options={store,project:PROJECT,allowLocalPublishedEvidence:false,landingStore:{},stateStore:{state:()=>assert.fail("JSONL state must not supply window rows")}};
  const assets=new AssetCatalogManager({...options,liveWindowRoot:root});
  const id="stream-window:"+resumed.run.id;
  const list=()=>assets.listAssets({kind:"STREAM_WINDOW_SNAPSHOT"});
  assert.deepEqual(list().map(asset=>asset.rowCount).sort(),[1,2]);
  assert.equal(new AssetCatalogManager(options).listAssets({kind:"STREAM_WINDOW_SNAPSHOT"}).length,0);
  const found=assets.executionRows(id);
  assert.equal(found.asset.versionId,resumed.run.id);
  assert.deepEqual(found.rows,rows.slice(2,3));
  assert.deepEqual(assets.reportRows(id).rows,found.rows);
  const edges=assets.lineage(id).edges;
  assert.ok(edges.some(edge=>edge.type==="FLINK_WINDOW"&&edge.to===id));
  assert.ok(edges.some(edge=>edge.type==="FLINK_SAVEPOINT_RESTORE"&&edge.from==="stream-window:"+original.run.id&&edge.to===id));
  assert.throws(()=>assets.executionRows("stream-window:"+truncated.run.id),{code:"ASSET_NOT_FOUND"});
  const quality=new QualityManager({store,assets,project:PROJECT});
  const rule=quality.createRule({name:"窗口成交量范围",code:"window_volume_range",assetId:id,field:"total_volume",
    type:"VALUE_RANGE",config:{min:"0.00",max:"100.00"},description:"核对原窗口的独立阈值"});
  const checked=quality.runRule(rule.id).run;
  assert.equal(checked.status,"PASSED");
  assert.equal(checked.evaluatedCount,1);
  assert.equal(checked.assetVersionId,resumed.run.id);
  assert.equal(checked.assetEvidenceHash,found.asset.evidenceHash);
  const context=assets.agentContext(),request={answer:"引用原窗口核对成交量",assetIds:[id]};
  const insight=assets.validateAgentInsight(request,context);
  const citation={assetId:id,runId:resumed.run.id,savepointDigest:resumed.run.liveWindow.savepointDigest,
    evidenceHash:found.asset.evidenceHash,rowCount:1};
  assert.deepEqual(insight.streamCitations,[citation]);
  assert.deepEqual(assets.validateAgentInsight({answer:"查看窗口血缘",assetIds:["fixture:positions"],lineageFocusAssetId:id},context).streamCitations,[citation]);
  const reportStore=new ReportDataStore();
  t.after(()=>reportStore.close());
  const reportOptions={store,reportStore,assets,project:PROJECT};
  const reports=new ReportManager(reportOptions);
  const input={name:"原成交量窗口",code:"original_window",assetId:id,fields:["total_volume"]};
  const dataset=reports.createDataset(input);
  const snapshot=reports.refreshDataset(dataset.id).currentSnapshot;
  const report=reports.createReport({name:"原窗口成交量",code:"original_volume",datasetId:dataset.id,description:"核对原窗口成交量",
    widgets:[{id:"volume",type:"KPI",title:"成交量",aggregation:"SUM",field:"total_volume"}]});
  const run=reports.runReport(report.id).run;
  assert.deepEqual(snapshot.windowCitation,citation);
  assert.equal(run.widgets[0].value,"4.00");
  const source=()=>reports.reportDetail(report.id).runs.find(item=>item.id===run.id).windowSource;
  assert.deepEqual(source(),{status:"VERIFIED",citation});
  const restricted=new ReportManager({...reportOptions,allowLocalPublishedEvidence:false});
  assert.throws(()=>restricted.createDataset(input),{code:"REPORT_WINDOW_LOCAL_ONLY"});
  assert.deepEqual(restricted.listDatasets(),[]);
  assert.deepEqual(restricted.listReports(),[]);
  const changed={...resumed.run.liveWindow,sqlDigest,windowRows:[{...rows[2],total_volume:999}]};
  writeFileSync(resumed.receipt,JSON.stringify(changed));
  assert.throws(()=>assets.executionRows(id),{code:"ASSET_NOT_FOUND"});
  assert.throws(()=>assets.validateAgentInsight(request,context),{code:"ASSET_STREAM_CITATION_CHANGED"});
  assert.throws(()=>quality.runRule(rule.id),{code:"ASSET_NOT_FOUND"});
  assert.equal(store.list("quality_run",PROJECT).length,1);
  assert.throws(()=>reports.refreshDataset(dataset.id),{code:"REPORT_WINDOW_SOURCE_CHANGED"});
  assert.deepEqual(source(),{status:"UNCONFIRMED",citation});
  assert.equal(reports.runReport(report.id).run.widgets[0].value,"4.00");
  assert.equal(reports.datasetDetail(dataset.id).currentSnapshot.id,snapshot.id);
  store.update("stream_run",resumed.run.id,PROJECT,{liveWindow:{...resumed.run.liveWindow,windowRows:changed.windowRows}});
  assert.notEqual(assets.detail(id).evidenceHash,citation.evidenceHash);
  assert.throws(()=>assets.validateAgentInsight(request,context),{code:"ASSET_STREAM_CITATION_CHANGED"});
  assert.deepEqual(insight.streamCitations,[citation]);
  assert.throws(()=>reports.refreshDataset(dataset.id),{code:"REPORT_WINDOW_SOURCE_CHANGED"});
  assert.deepEqual(source(),{status:"UNCONFIRMED",citation});
  store.update("stream_run",resumed.run.id,PROJECT,{liveWindow:resumed.run.liveWindow});
  writeFileSync(resumed.receipt,JSON.stringify({...resumed.run.liveWindow,sqlDigest}));
  assert.deepEqual(source(),{status:"VERIFIED",citation});
  store.update("report_snapshot",snapshot.id,PROJECT,{windowCitation:undefined});
  store.update("report_dataset",dataset.id,PROJECT,{windowCitation:undefined});
  assert.deepEqual(source(),{status:"HISTORICAL_UNBOUND"});
  assert.deepEqual(reports.refreshDataset(dataset.id).currentSnapshot.windowCitation,citation);
  assert.deepEqual(source(),{status:"HISTORICAL_UNBOUND"});
  reportStore.db.prepare("UPDATE report_snapshots SET rows_json='[]' WHERE id=?").run(snapshot.dataSnapshotId);
  assert.throws(()=>reports.runReport(report.id),{code:"REPORT_WINDOW_SNAPSHOT_CHANGED"});
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "shuduo-assets-")),
    sourceRoot = join(root, "sources"),
    streamRoot = join(root, "streams"),
    store = new MetadataStore(join(root, "platform.sqlite")),
    landingStore = new LandingStore(join(root, "landing.sqlite")),
    stateStore = new StreamStateStore(join(root, "state.sqlite")),
    businessStore = new BusinessQueryStore(":memory:");
  mkdirSync(sourceRoot, { recursive: true });
  mkdirSync(streamRoot, { recursive: true });
  writeFileSync(join(sourceRoot, "positions.csv"), csv);
  writeFileSync(join(streamRoot, "quotes.jsonl"), events);
  const ingestion = new IngestionManager({
      store,
      landingStore,
      project: PROJECT,
      fixtureRoot: sourceRoot,
    }),
    source = ingestion.createSource({
      name: "虚构证券持仓源",
      sourceType: "LOCAL_CSV",
      fileName: "positions.csv",
    });
  ingestion.testConnection(source.id);
  ingestion.collectMetadata(source.id);
  const task = ingestion.createTask({
    name: "持仓全量落地",
    sourceId: source.id,
    targetTable: "raw_positions",
    mode: "FULL",
    mapping: identityPositionMapping,
    keyFields: ["position_id"],
    watermarkField: "trade_date",
  });
  ingestion.runTask(task.id);
  const realtime = new RealtimeManager({
      store,
      stateStore,
      project: PROJECT,
      fixtureRoot: streamRoot,
      eventDelayMs: 0,
    }),
    streamSource = realtime.createSource({
      name: "虚构证券行情源",
      adapter: "local-event-log-v1",
      topic: "market.quotes.demo",
      fileName: "quotes.jsonl",
    }),
    streamJob = realtime.createJob({
      name: "行情状态同步",
      sourceId: streamSource.id,
      targetTable: "realtime_quotes",
      checkpointEvery: 1,
      maxOutOfOrderSeconds: 1,
    });
  realtime.startJob(streamJob.id);
  const dataServices = new DataServiceManager({
      store,
      businessStore,
      project: PROJECT,
      releaseRunFor: () => undefined,
    }),
    assets = new AssetCatalogManager({
      store,
      landingStore,
      stateStore,
      dataServices,
      project: PROJECT,
    });
  return {
    store,
    landingStore,
    stateStore,
    businessStore,
    realtime,
    assets,
    source,
    task,
    streamSource,
    streamJob,
    async ready() {
      await realtime.waitForIdle();
    },
    close() {
      realtime.shutdown();
      businessStore.close();
      stateStore.close();
      landingStore.close();
      store.close();
    },
  };
}

test("asset inventory and lineage derive from actual version bindings", async () => {
  const app = setup();
  try {
    await app.ready();
    const inventory = app.assets.listAssets(),
      source = inventory.find((asset) => asset.id === `source:${app.source.id}`),
      landing = inventory.find((asset) => asset.id === "landing:raw_positions"),
      stream = inventory.find((asset) => asset.id === `stream:${app.streamJob.id}`);
    assert.ok(source);
    assert.equal(source.rowCount, 2);
    assert.equal(landing.rowCount, 2);
    assert.equal(stream.rowCount, 2);
    assert.equal(stream.eventCount, 2);
    assert.ok(
      app.assets
        .listAssets({ q: "market_value" })
        .some((asset) => asset.id === landing.id),
    );
    const lineage = app.assets.lineage(landing.id);
    assert.ok(
      lineage.edges.some(
        (edge) =>
          edge.from === source.id &&
          edge.to === landing.id &&
          edge.fieldMappings.some(
            (mapping) =>
              mapping.source === "market_value" &&
              mapping.target === "market_value",
          ),
      ),
    );
    assert.equal(lineage.sqlColumnLineageParsed, false);
    const streamLineage = app.assets.lineage(stream.id);
    assert.ok(
      streamLineage.edges.some(
        (edge) =>
          edge.from === `stream-source:${app.streamSource.id}` &&
          edge.to === stream.id,
      ),
    );
    const annotated = app.assets.annotate(landing.id, {
      businessName: "证券持仓明细",
      description: "财富顾问资产分析使用的虚构持仓明细",
      domain: "财富管理",
      owner: "数据产品负责人",
      classification: "INTERNAL_DEMO",
      tags: ["持仓", "T+1"],
    });
    assert.equal(annotated.annotation.revision, 1);
    assert.equal(app.assets.detail(landing.id).businessName, "证券持仓明细");
  } finally {
    app.close();
  }
});

test("metrics and standards execute against actual landing rows", async () => {
  const app = setup();
  try {
    await app.ready();
    const marketValue = app.assets.createMetric({
        name: "持仓市值",
        code: "holding_market_value",
        assetId: "landing:raw_positions",
        aggregation: "SUM",
        field: "market_value",
        groupBy: "asset_class",
        definition: "按资产类别汇总持仓明细market_value，不含现金",
      }),
      metricRun = app.assets.runMetric(marketValue.id);
    assert.equal(metricRun.status, "SUCCEEDED");
    assert.equal(metricRun.rowCount, 2);
    assert.deepEqual(metricRun.values, [
      { group: "股票", value: "1000.00" },
      { group: "债券", value: "500.00" },
    ]);
    const standard = app.assets.createStandard({
        name: "证券代码格式",
        code: "security_code_format",
        assetId: "landing:raw_positions",
        field: "security_code",
        semanticType: "SECURITY_CODE",
        description: "虚构证券代码必须使用SEC-前缀",
      }),
      check = app.assets.checkStandard(standard.id);
    assert.equal(check.status, "PASSED");
    assert.equal(check.evaluatedCount, 2);
    assert.equal(check.failedCount, 0);
    assert.equal(check.actualExecution, true);
  } finally {
    app.close();
  }
});

test("asset Agent accepts only known asset citations", async () => {
  const app = setup();
  try {
    await app.ready();
    const insight = app.assets.validateAgentInsight({
      answer: "证券持仓落地表可用于持仓市值指标，来源是版本化CSV同步。",
      assetIds: ["landing:raw_positions"],
      lineageFocusAssetId: "landing:raw_positions",
      caveats: ["当前为本机合成数据"],
    });
    assert.deepEqual(insight.assetIds, ["landing:raw_positions"]);
    assert.throws(
      () =>
        app.assets.validateAgentInsight({
          answer: "虚构答案",
          assetIds: ["company:secret"],
        }),
      { status: 422, code: "UNKNOWN_AGENT_ASSET" },
    );
  } finally {
    app.close();
  }
});

test("asset model adapter receives summaries and never business rows", async () => {
  let requestBody;
  const generated = await generateAssetInsight(
    {
      message: "找出持仓市值可用资产并解释来源",
      assets: [
        {
          id: "landing:raw_positions",
          name: "raw_positions",
          kind: "LANDING_TABLE",
          fields: [{ name: "market_value", type: "DECIMAL(18,2)" }],
          hiddenRows: [{ client_id: "CLIENT-SHOULD-NOT-LEAK" }],
        },
        {
          id: "stream-window:synthetic",
          name: "verified_window",
          kind: "STREAM_WINDOW_SNAPSHOT",
          rowCount: 32,
          fields: [{ name: "total_volume", type: "BIGINT" }],
          streamCitation: { evidenceHash: "WINDOW_HASH_MUST_STAY_LOCAL", savepointDigest: "SAVEPOINT_MUST_STAY_LOCAL" },
          windowRows: [{ security_code: "RAW_WINDOW_MUST_NOT_LEAK" }],
        },
      ],
      lineage: [
        {
          from: "source:positions",
          to: "landing:raw_positions",
          type: "FULL",
        },
      ],
      contracts: [
        {
          id: "contract-positions-v1",
          code: "positions_contract",
          assetId: "landing:raw_positions",
          compatibility: "BACKWARD",
          schemaHash: "schema-evidence",
          fields: [
            { name: "market_value", type: "DECIMAL(18,2)", nullable: false },
          ],
          latestCheck: { status: "PASSED", missing: [], typeMismatch: [] },
          downstreamCount: 1,
          hiddenRows: [{ client_id: "CLIENT-CONTRACT-MUST-NOT-LEAK" }],
        },
      ],
    },
    { DASHSCOPE_API_KEY: "sk-test", V2_MODEL: "test-model" },
    async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: "使用raw_positions计算持仓市值。",
                  assetIds: ["landing:raw_positions"],
                  lineageFocusAssetId: "landing:raw_positions",
                  caveats: ["当前为版本绑定血缘"],
                }),
              },
            },
          ],
          usage: { total_tokens: 210 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  );
  const sent = requestBody.messages[1].content;
  assert.match(sent, /landing:raw_positions/);
  assert.match(sent, /positions_contract/);
  assert.match(sent, /schema-evidence/);
  assert.match(sent, /VERIFIED_STOPPED_RUN_ARCHIVE/);
  assert.doesNotMatch(sent, /WINDOW_HASH_MUST_STAY_LOCAL|SAVEPOINT_MUST_STAY_LOCAL|RAW_WINDOW_MUST_NOT_LEAK/);
  assert.doesNotMatch(sent, /CLIENT-SHOULD-NOT-LEAK/);
  assert.doesNotMatch(sent, /CLIENT-CONTRACT-MUST-NOT-LEAK/);
  assert.equal(generated.insight.assetIds[0], "landing:raw_positions");
});
