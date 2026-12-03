import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { getContext } from "./context.mjs";
import { ingestionSchemaHash } from "./ingestion.mjs";
import { mysqlArchiveMetadataMatches, mysqlArchiveRunMatches, mysqlRetainedRowsVerified } from "./mysql-holdings-archive.mjs";
import { checkedSyncSqlInputMetadata } from "./sync-sql-output-schema-client.mjs";
import { equalValidationNumber } from "./validation-number.mjs";
import {syncSqlSelectionFromBinding,archivedSyncInputKind,materializedSyncInputKind} from './sync-sql-selection.mjs';
import {syncSqlContextId,syncSqlContractId} from './sync-sql-contract.mjs';
export {parseSyncSqlSelection} from './sync-sql-selection.mjs';
export {syncSqlContextId,syncSqlContractId} from './sync-sql-contract.mjs';

export const syncSqlOutputColumns = Object.freeze([
  { name: "client_id", type: "string" },
  { name: "holding_market_value", type: "decimal(18,2)" },
  { name: "available_cash", type: "decimal(18,2)" },
  { name: "total_assets", type: "decimal(18,2)" },
  { name: "security_count", type: "bigint" },
].map(Object.freeze));
export const syncSqlOutputSchemaCode = "SYNC_SQL_OUTPUT_SCHEMA_MISMATCH";
export const syncSqlOutputSchemaMessage =
  "冻结持仓输出列或类型不符合约定。按顺序返回客户编号 STRING、持仓市值、可用现金和总资产 DECIMAL(18,2)、证券数量 BIGINT。";
const targetTable = "raw_positions";
const kind = "sync_sql_input";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (status, message, code = "SYNC_SQL_INPUT_INVALID") => Object.assign(Error(message), { status, code });

function cents(value) {
  if (value === null) return 0n;
  const [whole, fraction = ""] = value.split(".");
  const negative = whole.startsWith("-");
  const amount = BigInt(whole.replace(/^-/, "")) * 100n + BigInt(fraction.padEnd(2, "0"));
  return negative ? -amount : amount;
}

function money(value) {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

function buildContext(rows) {
  const context = getContext(syncSqlContextId);
  const positions = context.tables.find(table => table.name === "positions");
  const accounts = context.tables.find(table => table.name === "accounts").rows;
  const cash = context.tables.find(table => table.name === "cash").rows;
  const knownClients = new Set(accounts.map(([client]) => client));
  // The repository's synchronized securities fixture also registers fund holdings
  // in diversified financials. Other inputs still go through the same allowlists.
  const classes = new Set([...positions.rows.map(row => row[3]), "基金"]);
  const industries = new Set([...positions.rows.map(row => row[4]), "多元金融"]);
  const positionIds = new Set();
  positions.rows = rows.map(row => {
    const { position_id, client_id, security_code, asset_class, industry, market_value, trade_date } = row;
    if (typeof position_id !== "string" || !/^POS-[A-Z0-9-]{1,32}$/.test(position_id) || positionIds.has(position_id) ||
        !knownClients.has(client_id) || typeof security_code !== "string" || !/^SEC-DEMO-[A-Z0-9-]{1,24}$/.test(security_code) ||
        !classes.has(asset_class) || !industries.has(industry) || trade_date !== context.businessDate ||
        !(market_value === "" || market_value === null || typeof market_value === "string" && /^-?\d{1,13}(?:\.\d{1,2})?$/.test(market_value)))
      throw fail(422, "落地持仓须符合登记的虚构客户、证券、交易日及金额结构");
    positionIds.add(position_id);
    return [position_id, client_id, security_code, asset_class, industry, market_value || null, trade_date];
  });
  const totals = new Map(accounts.filter(([, advisor]) => advisor === context.advisorId)
    .map(([client]) => [client, { holdings: 0n, cash: 0n, codes: new Set() }]));
  for (const [, client, code, , , amount] of positions.rows) {
    const total = totals.get(client);
    if (!total) continue;
    total.holdings += cents(amount);
    total.codes.add(code);
  }
  for (const [client, amount, date] of cash) {
    const total = totals.get(client);
    if (total && date === context.businessDate) total.cash += cents(amount);
  }
  context.name = "客户资产 T+1 · 冻结同步持仓";
  context.expected = [...totals].map(([client_id, total]) => ({
    client_id, holding_market_value: money(total.holdings), available_cash: money(total.cash),
    total_assets: money(total.holdings + total.cash), security_count: total.codes.size,
  }));
  return context;
}

export function syncSqlLandingContext(rows, fieldNames) {
  const required = getContext(syncSqlContextId).tables.find(table => table.name === "positions").columns.map(([name]) => name);
  const fields = new Set(fieldNames);
  const hasCurrency = fields.has("currency");
  if (fields.size !== fieldNames.length || fields.size !== required.length + Number(hasCurrency) ||
      !required.every(name => fields.has(name)))
    throw fail(409, "持仓批次需包含七个合同字段，仅支持新增人民币币种列", "SYNC_SQL_INPUT_UNAVAILABLE");
  if (rows.some(({ rowKey, sourceHash, syncedAt, ...row }) =>
    Object.keys(row).length !== fields.size || fieldNames.some(name => !Object.hasOwn(row, name))))
    throw fail(409, "确认的字段映射与实际落地行不一致", "SYNC_SQL_INPUT_UNAVAILABLE");
  if (hasCurrency && rows.some(row => row.currency !== "CNY"))
    throw fail(422, "持仓币种须逐行为 CNY。本口径尚不支持其他币种或缺失币种。");
  return buildContext(rows);
}

export function currentSyncSqlInput({ assets, landingStore, store, project }) {
  const unavailable = () => fail(409, "尚无符合此口径的已核对全量虚构持仓同步批次", "SYNC_SQL_INPUT_UNAVAILABLE");
  let asset;
  try { asset = assets.detail(`landing:${targetTable}`); }
  catch (cause) { if (cause.code === "ASSET_NOT_FOUND") throw unavailable(); throw cause; }
  const source = asset.syncSource;
  if (["SYNC_LANDING_RECEIPT_MISSING", "SYNC_LANDING_RECEIPT_MISMATCH", "SYNC_LANDING_RESULT_UNCONFIRMED"].includes(source?.evidenceCode))
    throw fail(409, "当前批次的落地回执待核对，请查询原同步请求", source.evidenceCode);
  const syncTask = source?.taskId && store.get("offline_sync_task", source.taskId, project);
  if (source?.status !== "VERIFIED" || source.mode !== "FULL" || syncTask?.sourceType !== "LOCAL_CSV" ||
      !asset.rowCount || asset.rowCount > 500) throw unavailable();
  const metadata = store.get("source_metadata", source.metadataVersionId, project);
  if (!Array.isArray(metadata?.columns) || metadata.schemaHash !== ingestionSchemaHash(metadata.columns) ||
      !Object.keys(syncTask.mapping).every(field => metadata.columns.some(column => column.name === field))) throw unavailable();
  const snapshot = landingStore.inspectTarget(targetTable, { includeRows: true });
  if (snapshot.runId !== source.runId || snapshot.targetHash !== source.targetHash || snapshot.rowCount !== asset.rowCount)
    throw unavailable();
  const fieldNames = asset.fields.map(field => field.name);
  return {
    selection: { targetTable, runId: source.runId, targetHash: source.targetHash },
    source: { taskId: source.taskId, sourceRevisionId: source.sourceRevisionId, metadataVersionId: source.metadataVersionId,
      rowCount: snapshot.rowCount },
    context: syncSqlLandingContext(snapshot.rows, fieldNames),
    ...(fieldNames.includes("currency") ? { verifiedCurrency: "CNY" } : {}),
  };
}

export function freezeSyncSqlInput({ store, project, actorId, selection, current }) {
  if (!isDeepStrictEqual(selection,current.selection))
    throw fail(409, "所选同步批次已变化，请重新核对后选择", "SYNC_SQL_INPUT_STALE");
  const { context, source } = current;
  const payload = { actorId, selection, source, context };
  const contentHash = hash(payload);
  const record = store.create(kind, project, { payload, contentHash });
  return { ...selection, ...source, snapshotId: record.id, snapshotHash: contentHash };
}

export function readSyncSqlInput({ store, project, actorId, binding }) {
  const record = typeof binding?.snapshotId === "string" && uuid.test(binding.snapshotId)
    ? store.get(kind, binding.snapshotId, project) : undefined;
  const payload = record?.payload;
  if (payload?.actorId !== actorId || !payload || payload.context?.id !== syncSqlContextId ||
      hash(payload) !== record.contentHash || record.contentHash !== binding.snapshotHash ||
      hash(binding) !== hash({ ...payload.selection, ...payload.source, snapshotId: record.id, snapshotHash: record.contentHash }))
    throw fail(409, "同步冻结输入缺失或已变化，未执行计算", "SYNC_SQL_INPUT_CHANGED");
  return payload.context;
}

export function syncSqlDeliverySource({ agent, run, revision }) {
  const binding = revision?.syncInput;
  const manual = revision?.source === "MANUAL";
  const attempt = agent?.attempts?.at(-1);
  if (!binding || !isDeepStrictEqual(run?.syncInput, binding) || !isDeepStrictEqual(agent?.syncInput, binding) ||
      agent.submittedBy !== revision.author || agent.projectId !== revision.projectId ||
      agent.contextId !== syncSqlContextId || revision.contextId !== syncSqlContextId || run.contextId !== syncSqlContextId ||
      run.validationContractId !== syncSqlContractId || run.mainSqlExecuted !== true || run.testDouble === true ||
      !Number.isFinite(Date.parse(run.finishedAt)) ||
      run.remoteSubmission !== undefined || ![undefined, "LOCAL_PROCESS"].includes(run.isolation) ||
      (manual ? revision.manualProvenance?.originAgentTaskId !== agent.id || run.agentTaskId !== undefined ||
        revision.manualProvenance?.kind !== "ENGINEER_EDIT" || revision.manualProvenance?.actorId !== revision.author ||
        revision.manualProvenance?.agentIndependentE2E !== false :
        !["LIVE_MODEL", "SYNTHETIC_MODEL"].includes(revision.source) || agent.mode !== revision.source ||
        agent.status !== "SUCCEEDED" || agent.runId !== run.id || agent.revisionId !== revision.id ||
        run.agentTaskId !== agent.id || attempt?.runId !== run.id || attempt.revisionId !== revision.id || attempt.status !== "SUCCEEDED"))
    throw fail(409, "交付须绑定原同步快照、确切代码及真实本机运行");
  return { ...binding, actorId: revision.author, agentTaskId: agent.id, developmentMode: revision.source };
}

export function validateSyncSqlDeliveryContext(binding, context) {
  const invalid = () => fail(422, "交付输入、同步快照摘要或独立预期不一致");
  if (!binding || typeof binding !== "object" || Object.keys(binding).length !== (binding.kind===materializedSyncInputKind?
    (binding.mode==='INCREMENTAL_CHANGELOG'?17:binding.mode==='INCREMENTAL_MIRROR'?16:15):binding.kind===archivedSyncInputKind?14:12)) throw invalid();
  const { targetTable: target, runId, targetHash, taskId, sourceRevisionId, metadataVersionId, rowCount, snapshotId,
    snapshotHash, actorId, agentTaskId, developmentMode } = binding;
  const selection = syncSqlSelectionFromBinding(binding);
  if (![taskId, sourceRevisionId, metadataVersionId, snapshotId, agentTaskId].every(id => typeof id === "string" && uuid.test(id)) ||
      typeof snapshotHash !== "string" || !digest.test(snapshotHash) ||
      typeof actorId !== "string" || !(actorId === "local-engineer" || uuid.test(actorId)) ||
      !["LIVE_MODEL", "SYNTHETIC_MODEL", "MANUAL"].includes(developmentMode) ||
      !Number.isInteger(rowCount) || rowCount < (binding.kind===materializedSyncInputKind?0:1) || rowCount > 500) throw invalid();
  const positions = Array.isArray(context?.tables) && context.tables.find(table => table?.name === "positions");
  const columns = getContext(syncSqlContextId).tables.find(table => table.name === "positions").columns;
  if (!Array.isArray(positions?.rows) || positions.rows.length !== rowCount ||
      positions.rows.some(row => !Array.isArray(row) || row.length !== columns.length)) throw invalid();
  const reconstructed = buildContext(positions.rows.map(row => Object.fromEntries(columns.map(([name], index) => [name, row[index]]))));
  const source = { taskId, sourceRevisionId, metadataVersionId, rowCount };
  if (!isDeepStrictEqual(reconstructed, context) || hash({ actorId, selection, source, context }) !== snapshotHash)
    throw invalid();
}

export function syncSqlRowsMatch(rows, context) {
  return Array.isArray(rows) && rows.length === context.expected.length && context.expected.every(expected => {
    const matches = rows.filter(row => row?.client_id === expected.client_id);
    return matches.length === 1 && Object.keys(matches[0]).length === Object.keys(expected).length &&
      Object.keys(expected).every(field => field === "client_id" || equalValidationNumber(matches[0][field], expected[field]));
  });
}

export function syncSqlColumnsMatch(columns) {
  return Array.isArray(columns) && columns.length === syncSqlOutputColumns.length &&
    syncSqlOutputColumns.every(({ name, type }, index) => columns[index]?.name === name && columns[index]?.type === type);
}

export function assertSyncSqlOutputSchema(columns) {
  if (!syncSqlColumnsMatch(columns))
    throw fail(409, syncSqlOutputSchemaMessage, syncSqlOutputSchemaCode);
}

export function syncSqlRepairMessage(run) {
  if (run.status === "FAILED" && typeof run.error === "string" && run.error.startsWith("[MISSING_AGGREGATION]"))
    return "Spark MISSING_AGGREGATION：同一聚合层使用了未分组表达式。持仓先按客户和持仓编号去重，再按客户汇总。现金单独按客户汇总。最终 SELECT 只关联各客户唯一的汇总行并转换金额类型，不在这一层再次聚合。";
  const { status, differences } = syncSqlColumnDifferences(run.columns);
  const businessFailure = run.code === syncSqlOutputSchemaCode ? [] : [
    "当前 SQL 未通过冻结批次或登记回归断言，请核对交易日、客户范围、持仓去重与金额聚合。",
  ];
  if (status !== "MISMATCH") return businessFailure[0] ?? syncSqlOutputSchemaMessage;
  const types = differences
    .filter(({ expected, actual, issues }) => expected && actual?.type && issues.includes("TYPE"))
    .map(({ expected, actual }) => `${expected.name} 实际为 ${actual.type}，要求 ${expected.type}`);
  return [...businessFailure, syncSqlOutputSchemaMessage, ...types,
    "在最外层 SELECT 对最终金额表达式使用 CAST(... AS DECIMAL(18,2))；在 SUM 前转换仍会扩大精度。",
  ].join(" ");
}

function readInputMetadata(resources, binding, actorId) {
  const { store, project, ingestion } = resources;
  try { readSyncSqlInput({ store, project, actorId, binding }); }
  catch (cause) { if (cause.code !== "SYNC_SQL_INPUT_CHANGED") throw cause; return null; }

  const read = (kind, id) => id && store.get(kind, id, project);
  const sync = read("offline_sync_run", binding.runId);
  const task = read("offline_sync_task", binding.taskId);
  const frozen = read("source_metadata", binding.metadataVersionId);
  if (sync?.status !== "SUCCEEDED" || sync.actualExecution !== true || sync.taskId !== task?.id ||
      sync.sourceRevisionId !== binding.sourceRevisionId || sync.metadataVersionId !== binding.metadataVersionId ||
      sync.targetHash !== binding.targetHash || sync.targetTable !== binding.targetTable || sync.finalCount !== binding.rowCount ||
      !task || frozen?.sourceId !== task.sourceId)
    return null;
  const mysql = task.sourceType === "SERVER_MYSQL";
  const materialized = !mysql && binding.kind === materializedSyncInputKind;
  if (mysql) {
    const mirror = task.mode==='INCREMENTAL_MIRROR';
    if ((mirror ? binding.kind!==materializedSyncInputKind || binding.mode!==task.mode ||
        sync.landingReceiptHash!==binding.landingReceiptHash : binding.kind!==archivedSyncInputKind) ||
        sync.landingSnapshotHash !== binding.landingSnapshotHash ||
        !mysqlArchiveRunMatches(resources, task, sync, frozen)) return null;
    try {
      const retained = ingestion?.retainedRunSnapshot(task.id, sync.id, {includeMysqlOrigins:true});
      if (retained?.status !== "VERIFIED" || !mirror && !mysqlRetainedRowsVerified(resources, task, sync, retained)) return null;
    } catch { return null; }
  } else if (task.sourceType !== "LOCAL_CSV" || sync.sourceHash !== frozen.contentHash) return null;
  if (materialized) {
    if (task.mode !== binding.mode || sync.landingSnapshotHash !== binding.landingSnapshotHash ||
        (binding.mode === 'INCREMENTAL_CHANGELOG' && (task.changeConfig?.epochId !== binding.changeEpochId ||
          sync.changeState?.epochId !== binding.changeEpochId || sync.changeState?.changeStateHash !== binding.changeStateHash ||
          sync.changeState?.specHash !== task.changeSpecHash))) return null;
    try { if (ingestion?.retainedRunSnapshot(task.id, sync.id).status !== 'VERIFIED') return null; }
    catch { return null; }
  }
  const source = read("ingestion_source", task.sourceId);
  const describe = (metadata, revisionId) => {
    const revision = read("source_revision", revisionId);
    if (revision?.sourceId !== task.sourceId || !metadata || metadata.status !== "COLLECTED" ||
        (mysql ? !mysqlArchiveMetadataMatches(resources, task, revisionId, metadata) : metadata.classification !== "ACTUAL_FILE_SCAN") ||
        metadata.sourceId !== task.sourceId || metadata.revisionId !== revisionId ||
        !Array.isArray(metadata.columns) || metadata.columns.some(field => !field || typeof field.type !== "string") ||
        metadata.schemaHash !== ingestionSchemaHash(metadata.columns)) return null;
    return { metadataVersionId:metadata.id, sourceRevisionId:revision.id, schemaHash:metadata.schemaHash,
      columns:metadata.columns.map(({ name, type, nullable }, index) => ({ name, type:type.toLowerCase(), nullable, position:index+1 })) };
  };
  const input = describe(frozen, binding.sourceRevisionId);
  if (!input) return null;
  const report = { syncRunId:binding.runId, ...(mysql || materialized ? {sourceType:task.sourceType} : {}), frozen:input, current:null };
  try { checkedSyncSqlInputMetadata(report); } catch { return null; }
  const current = describe(read("source_metadata", source?.currentMetadataId), source?.currentRevisionId);
  try { return checkedSyncSqlInputMetadata({ ...report, current }); }
  catch { return checkedSyncSqlInputMetadata(report); }
}

export function syncSqlOutputSchemaDetails(run, revision, sourceStore) {
  if (!["SUCCEEDED", "VALIDATION_FAILED"].includes(run?.status) ||
      run.engine !== "Apache Spark" || run.mainSqlExecuted !== true || !run.syncInput ||
      run.contextId !== syncSqlContextId || run.validationContractId !== syncSqlContractId ||
      !revision || revision.projectId !== run.projectId || revision.contextId !== run.contextId ||
      revision.id !== run.revisionId || revision.hash !== run.revisionHash ||
      typeof revision.sql !== "string" || createHash("sha256").update(revision.sql).digest("hex") !== revision.hash ||
      !isDeepStrictEqual(run.syncInput, revision.syncInput) || !digest.test(run.syncInput.snapshotHash ?? ""))
    return undefined;
  const source = { runId: run.id, revisionId: revision.id, revisionHash: revision.hash, snapshotHash: run.syncInput.snapshotHash };
  return { protocol: "shuduo-sync-sql-output-schema/v1", source, readOnly: true, ...syncSqlColumnDifferences(run.columns),
    ...(sourceStore ? { inputMetadata: readInputMetadata(sourceStore, run.syncInput, revision.author) } : {}) };
}

export function syncSqlColumnDifferences(columns) {
  if (!Array.isArray(columns) || columns.length === 0 || columns.length > 25 ||
      columns.some(column => typeof column?.name !== "string" || typeof column?.type !== "string"))
    return { status: "UNAVAILABLE", differences: [] };
  const differences = [], used = new Set();
  const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
  const sparkType = /^(?:string|boolean|tinyint|smallint|int|bigint|float|double|binary|date|timestamp|timestamp_ntz|void|decimal\(\d{1,2},\d{1,2}\))$/;
  const observed = (column, index) => ({
    name: identifier.test(column.name) ? column.name : null,
    type: sparkType.test(column.type) ? column.type : null,
    position: index + 1,
  });
  syncSqlOutputColumns.forEach((column, index) => {
    const expected = { ...column, position: index + 1 };
    const at = columns.findIndex(item => item.name === column.name);
    if (at < 0) {
      differences.push({ expected, actual: null, issues: ["MISSING"] });
      return;
    }
    used.add(at);
    const issues = [];
    if (columns[at].type !== column.type) issues.push("TYPE");
    if (at !== index) issues.push("ORDER");
    if (issues.length) differences.push({ expected, actual: observed(columns[at], at), issues });
  });
  columns.forEach((column, index) => {
    if (used.has(index)) return;
    const original = syncSqlOutputColumns.findIndex(item => item.name === column.name);
    const expected = original < 0 ? null : { ...syncSqlOutputColumns[original], position: original + 1 };
    differences.push({ expected, actual: observed(column, index), issues: [expected ? "DUPLICATE" : "EXTRA"] });
  });
  return { status: differences.length ? "MISMATCH" : "MATCHED", differences };
}
