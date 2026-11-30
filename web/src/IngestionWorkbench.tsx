import {csvChangeMode,csvChangeConfig} from '../../src/v2/csv-changelog-client.mjs';
import { checkedSyncRunRequest, readSyncRunRequest, settleSyncRunRequest, validSyncRunRequestKey } from "../../src/v2/sync-run-request.mjs";
import type { SyncRunRequestReceipt } from "../../src/v2/sync-run-request.mjs";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronRight,
  Database,
  FileSpreadsheet,
  GitBranch,
  LoaderCircle,
  Network,
  Play,
  Radio,
  RefreshCw,
  ScanSearch,
  Send,
  Table2,
} from "lucide-react";
import { RealtimeWorkbench } from "./RealtimeWorkbench";
import { SyncRecoveryPanel } from "./SyncRecoveryPanel";
import {SyncRunSnapshotPanel} from './SyncRunSnapshotPanel';
import {SyncTaskMappingEditor} from './SyncTaskMappingEditor';
import {newSyncMappingDraft,syncMappingProblem,syncTaskMappingFields} from './sync-task-mapping';
import type {SyncMappingDraft} from './sync-task-mapping';
import { createIngestionReader } from "./ingestion-read";
import type { IngestionReadStatus } from "./ingestion-read";
import { syncRunSelectionFromLocation, syncRunSelectionLocation } from "./sync-run-request";
import type { SyncRunSelection } from "./sync-run-request";

type Api = <T>(path: string, body?: unknown,options?:{idempotencyKey?:string}) => Promise<T>;
type Column = {
  name: string;
  ordinal: number;
  type: string;
  nullable: boolean;
  distinctCount?: number;
};
type Metadata = {
  id: string;
  revisionId: string;
  status: string;
  classification: string;
  rowCount: number;
  bytes?: number;
  contentHash?: string;
  schemaHash: string;
  columns: Column[];
  change: {
    changed: boolean;
    added: string[];
    removed: string[];
    typeChanged: { name: string; from: string; to: string }[];
  };
};
type Source = {
  id: string;
  name: string;
  sourceType: string;
  supportsOfflineSync: boolean;
  status: string;
  currentRevisionId: string;
  currentMetadataId?: string;
  currentRevision: {
    id: string;
    revisionNumber: number;
    fileName?: string;
    tableName?: string;
    connectionProfile?: string;
  };
  revisions: { id: string; revisionNumber: number; fileName?: string; tableName?: string }[];
  metadataVersions: Metadata[];
  tests: { id: string; status: string; rowCount?: number; durationMs: number }[];
};
type SyncRun = {
  id: string;
  status: string;
  readCount?: number;
  inserted?: number;
  updated?: number;
  unchanged?: number;
  finalCount?: number;
  targetHash?: string;
  watermark?: string;
  durationMs: number;
  error?: string;
  errorCode?: string;
  contractCheck?: { status: string; evaluatedRows?: number; rowFailureCount?: number; missing?: string[];
    typeMismatch?: { field: string }[]; unexpected?: string[]; nullViolations?: string[]; freshnessPassed?: boolean };
  requestKey?:string;configHash?:string;taskId?:string;
  deleted?:number;changeState?:{epochId:string;changeStateHash:string;appliedEvents:number;deleteEvents:number;duplicateEvents:number;staleEvents:number};
  actualExecution: boolean;
};
type SyncTask = {
  id: string;
  name: string;
  sourceId: string;
  sourceRevisionId: string;
  metadataVersionId: string;
  targetTable: string;
  mode: string;
  status: string;
  lastRunId?: string;
  keyFields: string[];
  mapping?: Record<string,string>;
  watermarkField?: string;
  configHash: string;
  contractSelection?: {contractId:string;versionId:string};
  changeConfig?:{epochId:string;operationField:string;sequenceField:string};
  recovery?: { previousTaskId:string; failedRunId:string; basisDigest:string };
  runs: SyncRun[];
};
type OriginalRun = {
  requestKey: string;
  receipt?: SyncRunRequestReceipt;
  reading?: boolean;
  error?: string;
  showSnapshot?: boolean;
};
const mysqlMirrorMode = 'INCREMENTAL_MIRROR';
const originalRunLabels = {
  SUCCEEDED: "同步已成功",
  FAILED: "同步失败已确认",
  LANDING_COMMITTED: "数据已落地，运行回执待结算",
  UNCONFIRMED: "原执行结果待核对",
};
const terminalReceipt = (receipt: OriginalRun["receipt"]) =>
  receipt?.state === "SUCCEEDED" || receipt?.state === "FAILED";
const receiptCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
type AgentPlan = {
  id: string;
  message: string;
  status: string;
  proposal?: {
    kind: string;
    name: string;
    sourceId: string;
    sourceRevisionId: string;
    metadataVersionId: string;
    targetTable: string;
    mode: string;
    keyFields: string[];
    watermarkField?: string;
    configHash: string;
  };
  explanation?: string;
  error?: string;
  syncTaskId?: string;
};

const fixtureFiles = [
  ["positions_baseline.csv", "持仓全量 · 4行/7字段"],
  ["positions_incremental.csv", "持仓增量 · 2行/7字段"],
  ["positions_schema_change.csv", "结构变化 · 新增currency"],
  ["positions_aliased.csv", "异名持仓 · 手工字段映射"],
  ["positions_aliased_incremental.csv", "异名持仓增量 · 2行"],
] as const;
const statusLabels: Record<string, string> = {
  NOT_TESTED: "待测试",
  CONNECTED: "已连接",
  READY: "已就绪",
  SCHEMA_CHANGED: "结构变化",
  RUNNING: "运行中",
  SUCCEEDED: "成功",
  FAILED: "失败",
  UNCONFIRMED:"原结果待核对",
  QUEUED: "排队中",
  APPLIED: "草稿已创建",
};

export function IngestionWorkbench({
  api,
  activeModule,
  canWrite: originalCanWrite,
  serverMysqlConfigured,
  serverMysqlSyncEnabled,
  localChangelog=false,
  onModuleChange,
}: {
  api: Api;
  activeModule: "sources" | "sync";
  canWrite: boolean;
  serverMysqlConfigured: boolean;
  serverMysqlSyncEnabled: boolean;
  localChangelog?:boolean;
  onModuleChange: (module: "sources" | "sync") => void;
}) {
  const [syncView, setSyncView] = useState<"offline" | "realtime">("offline");
  const [catalogRead, setCatalogRead] = useState<IngestionReadStatus>({ state: "LOADING" });
  const [previewRead, setPreviewRead] = useState<IngestionReadStatus>({ state: "LOADING" });
  const catalogReady = catalogRead.state === "READY", previewReady = previewRead.state === "READY";
  const canWrite = originalCanWrite && catalogReady;
  const offlineView = activeModule === "sources" || syncView === "offline";
  const [sources, setSources] = useState<Source[]>([]),
    [tasks, setTasks] = useState<SyncTask[]>([]),
    [plans, setPlans] = useState<AgentPlan[]>([]),
    [targetRows, setTargetRows] = useState<Record<string, unknown>[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState(""),
    [selectedTaskId, setSelectedTaskId] = useState(() => {
      const tasks = new URL(location.href).searchParams.getAll("sync_task");
      return tasks.length === 1 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(tasks[0]) ? tasks[0] : "";
    }),
    [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [sourceName, setSourceName] = useState("证券持仓演示源"),
    [sourceType, setSourceType] = useState<"LOCAL_CSV" | "SERVER_MYSQL">("LOCAL_CSV"),
    [sourceFile, setSourceFile] = useState("positions_baseline.csv"),
    [serverTable, setServerTable] = useState("synthetic_positions"),
    [revisionFile, setRevisionFile] = useState("positions_schema_change.csv");
  const [taskName, setTaskName] = useState("证券持仓全量落地"),
    [taskMode, setTaskMode] = useState("FULL"),
    [taskSourceId, setTaskSourceId] = useState(""),
    [targetTable, setTargetTable] = useState("raw_positions_review");
  const [mappingDrafts,setMappingDrafts]=useState<Record<string,SyncMappingDraft>>({});
  const [contractOptions,setContractOptions]=useState<{
    scope:string; items:{id:string;name:string;currentVersion:{id:string;versionNumber:number}}[];
  }>();
  const [contractChoice,setContractChoice]=useState<{scope:string;contractId:string;versionId:string}>();
  const [changeEpoch,setChangeEpoch]=useState<string>(()=>crypto.randomUUID()),[operationField,setOperationField]=useState('op'),[sequenceField,setSequenceField]=useState('seq');
  const [originalLink] = useState(() => {
    try {
      return { selection: syncRunSelectionFromLocation(location.href) };
    } catch (cause) {
      return { error: (cause as Error).message };
    }
  });
  const [originalRuns, setOriginalRuns] = useState<Record<string, OriginalRun>>(() => {
    const selection = originalLink.selection;
    return selection ? { [selection.taskId]: { requestKey: selection.requestKey } } : {};
  });
  const originalReads = useRef(new Map<string, symbol>());
  useEffect(() => {
    const pending = originalReads.current;
    return () => pending.clear();
  }, [api]);
  const taskCreateRequest=useRef<{signature:string;key:string}|undefined>(undefined);
  const [agentMessage, setAgentMessage] = useState(
      "基于证券持仓增量CSV，生成写入raw_positions的增量合并任务，position_id为主键，trade_date为水位",
    ),
    [agentPlan, setAgentPlan] = useState<AgentPlan>();

  const selectedSource = sources.find((item) => item.id === selectedSourceId),
    selectedMetadata = selectedSource?.metadataVersions.find(
      (item) => item.id === selectedSource.currentMetadataId,
    ),
    selectedTask = tasks.find((item) => item.id === selectedTaskId),
    selectedTaskSource = sources.find((item) => item.id === selectedTask?.sourceId),
    sourceForTask = sources.find((item) => item.id === taskSourceId),
    metadataForTask = sourceForTask?.metadataVersions.find(
      (item) => item.id === sourceForTask.currentMetadataId,
    ),
    successfulRuns = useMemo(
      () => tasks.flatMap((task) => task.runs).filter((run) => run.status === "SUCCEEDED"),
      [tasks],
    );

  const lastRun = selectedTask?.runs[0];
  const original = originalRuns[selectedTaskId];
  const originalCounts = original?.receipt?.state === "LANDING_COMMITTED" ? original.receipt.landingEvidence : original?.receipt?.run;
  const originalReadCount = receiptCount(originalCounts?.readCount), originalFinalCount = receiptCount(originalCounts?.finalCount);
  const pendingLanding = original?.receipt?.state === "LANDING_COMMITTED" ? original.receipt.landingEvidence : undefined;
  const originalSettlement = pendingLanding && typeof pendingLanding.runId === "string" &&
    pendingLanding.runId === original?.receipt?.run.id &&
    typeof pendingLanding.receiptHash === "string" && /^[a-f0-9]{64}$/.test(pendingLanding.receiptHash)
    ? { runId: pendingLanding.runId, receiptHash: pendingLanding.receiptHash } : undefined;
  const originalOperationBusy = busy === "run-task" || busy === "settle-original-run";
  const waitingForOriginal = Boolean(original && !terminalReceipt(original.receipt));
  const hasOutstandingRun = selectedTask?.runs.some(run => ["RUNNING", "UNCONFIRMED"].includes(run.status) ||
    (selectedTask.mode===mysqlMirrorMode&&run.id===selectedTask.lastRunId&&run.status==='INTERRUPTED'));
  const mayResumeMirror = selectedTask?.mode === mysqlMirrorMode && !!original?.receipt &&
    original.receipt.state === 'UNCONFIRMED' && original.receipt.run.status === 'INTERRUPTED' &&
    selectedTask.lastRunId === original.receipt.run.id;
  const mirrorAvailable = localChangelog && sourceForTask?.sourceType === 'SERVER_MYSQL';
  const mappingDraft=mappingDrafts[taskSourceId]??(metadataForTask?newSyncMappingDraft(taskSourceId,metadataForTask):undefined);
  const contractScope=sourceForTask?.sourceType==='SERVER_MYSQL' && ['FULL','INCREMENTAL_UPSERT'].includes(taskMode) && targetTable
    ? JSON.stringify([taskSourceId,taskMode,targetTable]) : '';
  const currentContract=contractScope && contractChoice?.scope===contractScope ? contractChoice : undefined;
  const currentContractOptions=contractScope && contractOptions?.scope===contractScope ? contractOptions.items : undefined;
  let changeProblem:string|undefined;
  if(taskMode===csvChangeMode){try{const cfg=csvChangeConfig({epochId:changeEpoch,operationField,sequenceField});if(!localChangelog||sourceForTask?.sourceType!=='LOCAL_CSV')throw Error('此模式仅支持本机CSV');const fields=new Set(metadataForTask?.columns.map(c=>c.name));if(!fields.has(cfg.operationField)||!fields.has(cfg.sequenceField))throw Error('请在当前源选择操作与序号字段');if(mappingDraft?.mapping[cfg.operationField]?.trim()||mappingDraft?.mapping[cfg.sequenceField]?.trim())throw Error('操作与序号字段仅作控制，目标映射须留空');}catch(cause){changeProblem=(cause as Error).message;}}
  const mappingProblem=syncMappingProblem(mappingDraft,taskSourceId,metadataForTask)||changeProblem||
    (taskMode===mysqlMirrorMode&&!mirrorAvailable?'请选择本机 MySQL 数据源。':undefined);
  useEffect(()=>{if(taskMode!==csvChangeMode||!mappingDraft)return;const d=mappingDraft;if(d.mapping[operationField]?.trim()||d.mapping[sequenceField]?.trim()||d.watermarkSource)setMappingDrafts(previous=>({...previous,[taskSourceId]:{...d,mapping:{...d.mapping,...(Object.hasOwn(d.mapping,operationField)?{[operationField]:''}:{}),...(Object.hasOwn(d.mapping,sequenceField)?{[sequenceField]:''}:{})},watermarkSource:undefined}}));},[taskMode,taskSourceId,metadataForTask?.id,operationField,sequenceField,mappingDraft]);
  const mysqlRecovery=selectedTaskSource?.sourceType==="SERVER_MYSQL";
  const recoverableFailure = (selectedTask?.mode==="FULL"||selectedTask?.mode==="INCREMENTAL_UPSERT")&&
    (mysqlRecovery||selectedTaskSource?.sourceType==="LOCAL_CSV")&&lastRun?.status==="FAILED"&&
    (lastRun.errorCode ? ["SOURCE_REVISION_STALE","METADATA_STALE"].includes(lastRun.errorCode)||mysqlRecovery&&lastRun.errorCode==="SOURCE_CHANGED"
      : ["数据源版本已变化，请新建同步任务版本","元数据版本已变化，请重新配置同步任务"].includes(lastRun.error ?? ""));
  const reader = useRef<ReturnType<typeof createIngestionReader<Source, SyncTask, AgentPlan, Record<string, unknown>>> | undefined>(undefined);
  const reload = () => reader.current?.reload() ?? Promise.resolve(false);
  useEffect(() => {
    const current = createIngestionReader<Source, SyncTask, AgentPlan, Record<string, unknown>>({
    api,
    onCatalog(result) {
      setCatalogRead(result);
      if (result.state !== "READY") return;
      setSources(result.sources); setTasks(result.tasks); setPlans(result.plans);
      setSelectedSourceId(previous => result.sources.some(source => source.id === previous) ? previous : result.sources[0]?.id ?? "");
      const available = result.sources.filter(source => source.supportsOfflineSync);
      setTaskSourceId(previous => available.some(source => source.id === previous) ? previous : available.find(source=>source.currentMetadataId)?.id ?? available[0]?.id ?? "");
      setSelectedTaskId(previous => result.tasks.some(task => task.id === previous)||Boolean(previous&&new URL(location.href).searchParams.get('sync_task')===previous) ? previous : result.tasks[0]?.id ?? "");
      setAgentPlan(previous => previous ?? result.plans[0]);
    },
    onPreview(result) { setPreviewRead(result); if (result.state === "READY") setTargetRows(result.rows); },
    });
    reader.current = current;
    void current.reload().catch(() => {});
    return () => { current.close(); if (reader.current === current) reader.current = undefined; };
  }, [api]);
  useEffect(() => {
    if (!agentPlan || !["QUEUED", "RUNNING"].includes(agentPlan.status)) return;
    const timer = setInterval(async () => {
      try {
        const current = await api<AgentPlan>(
          `/sync/agent/plans/${agentPlan.id}`,
        );
        setAgentPlan(current);
        if (!["QUEUED", "RUNNING"].includes(current.status))
          setPlans(await api<AgentPlan[]>("/sync/agent/plans"));
      } catch (cause) {
        setError((cause as Error).message);
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [agentPlan?.id, agentPlan?.status]);

  const action = async (name: string, work: () => Promise<unknown>, message: string) => {
    if (!canWrite || busy) return;
    setBusy(name);
    setError("");
    try {
      await work();
      await reload();
      setNotice(message);
    } catch (cause) {
      setError((cause as Error).message);
      await reload().catch(() => undefined);
    } finally {
      setBusy("");
    }
  };
  const createSource = () =>
    action(
      "create-source",
      async () => {
        const source = await api<Source>("/sources", {
          name: sourceName,
          sourceType,
          ...(sourceType === "LOCAL_CSV" ? { fileName: sourceFile } : { tableName: serverTable }),
        });
        setSelectedSourceId(source.id);
      },
      "数据源版本已登记，请执行真实连接测试",
    );
  const testSource = () =>
    selectedSource &&
    action(
      "test-source",
      () => api(`/sources/${selectedSource.id}/test`, {}),
      "CSV已真实读取，连接摘要已保存",
    );
  const collectMetadata = () =>
    selectedSource &&
    action(
      "metadata",
      () => api(`/sources/${selectedSource.id}/metadata`, {}),
      "字段类型、基数和结构摘要已实际扫描",
    );
  const createRevision = () =>
    selectedSource &&
    action(
      "revision",
      () =>
        api(`/sources/${selectedSource.id}/revisions`, {
          fileName: revisionFile,
        }),
      "新源版本已建立；旧测试和元数据不会自动复用",
    );
  const createTask = () =>
    action(
      "create-task",
      async () => {
        if(!mappingDraft||mappingProblem)throw Error(mappingProblem??'请先配置字段映射。');
        const {watermarkField,...fields}=syncTaskMappingFields(mappingDraft,taskSourceId,metadataForTask);
        const body={
          name: taskName,
          sourceId: taskSourceId,
          targetTable,
          mode: taskMode,
          ...(currentContract?{contractSelection:{contractId:currentContract.contractId,versionId:currentContract.versionId}}:{}),
          ...(taskMode===csvChangeMode?{changeConfig:csvChangeConfig({epochId:changeEpoch,operationField,sequenceField})}:{}),
          ...fields,
          ...(taskMode!==mysqlMirrorMode&&watermarkField?{watermarkField}:{}),
        };
        const signature=JSON.stringify(body);
        if(taskCreateRequest.current?.signature!==signature)taskCreateRequest.current={signature,key:crypto.randomUUID()};
        const task = await api<SyncTask>("/sync/tasks",body,{idempotencyKey:taskCreateRequest.current.key});
        setSelectedTaskId(task.id);
      },
      "同步任务已绑定当前源与元数据版本",
    );
  function rememberOriginalRun(selection: SyncRunSelection, details: Omit<OriginalRun, "requestKey"> = {}) {
    history.replaceState(null, "", syncRunSelectionLocation(location.href, selection));
    setOriginalRuns(previous => ({ ...previous, [selection.taskId]: { requestKey: selection.requestKey, ...details } }));
  }
  function updateOriginalRun(selection: SyncRunSelection, details: Omit<OriginalRun, "requestKey">) {
    setOriginalRuns(previous => {
      if (previous[selection.taskId]?.requestKey !== selection.requestKey) return previous;
      return { ...previous, [selection.taskId]: { requestKey: selection.requestKey, ...details } };
    });
  }
  async function readOriginalRun(selection: SyncRunSelection) {
    const { taskId, requestKey } = selection;
    const current = originalRuns[taskId];
    if (originalOperationBusy || originalReads.current.has(taskId) ||
      (current && current.requestKey !== requestKey && !terminalReceipt(current.receipt))) return;
    const configHash = taskId === selectedTask?.id ? selectedTask.configHash : undefined;
    const token = Symbol();
    originalReads.current.set(taskId, token);
    rememberOriginalRun(selection, { reading: true });
    try {
      const receipt = await readSyncRunRequest({ request: path => api(path) }, selection);
      if (configHash !== undefined && receipt.run.configHash !== configHash) {
        throw Error("原执行回执与所选任务版本不一致。");
      }
      if (originalReads.current.get(taskId) === token) updateOriginalRun(selection, { receipt });
    } catch (cause) {
      if (originalReads.current.get(taskId) === token) {
        const missing = (cause as { code?: string })?.code === "SYNC_RUN_REQUEST_NOT_FOUND";
        const message = cause instanceof Error ? cause.message : "原执行回执读取未确认。";
        updateOriginalRun(selection, { error: missing ? "暂未查到此原请求，编号已保留。" : message });
      }
    } finally {
      if (originalReads.current.get(taskId) === token) originalReads.current.delete(taskId);
    }
  }
  function runTask(resume = false) {
    if (!selectedTask || (resume ? !mayResumeMirror || !original : waitingForOriginal || hasOutstandingRun) || recoverableFailure ||
      originalReads.current.has(selectedTask.id)) return;
    const task = selectedTask;
    return action("run-task", async () => {
      const selection = { taskId: task.id, requestKey: resume && original ? original.requestKey : crypto.randomUUID() };
      rememberOriginalRun(selection);
      const run = await api<SyncRun>(`/sync/tasks/${task.id}/run`, {}, { idempotencyKey: selection.requestKey });
      if (run?.taskId !== task.id || run.requestKey !== selection.requestKey || run.configHash !== task.configHash) {
        throw Error("执行返回与原请求或任务版本不一致，请按原编号核对。");
      }
      if (!["SUCCEEDED", "FAILED"].includes(run.status)) throw Error("原执行仍待核对，请按原编号查询。");
      const receipt = checkedSyncRunRequest({
        schema: "shuduo-sync-run-request/v1", ...selection, state: run.status, run,
      }, selection);
      updateOriginalRun(selection, { receipt });
      if (run.status === "FAILED") throw Error("原执行失败已确认；请查看原回执。");
    }, "已取得本次执行回执，原请求编号已保留。");
  }
  function settleOriginalRun() {
    if (!canWrite || busy || !selectedTask || !original || !originalSettlement ||
      originalReads.current.has(selectedTask.id)) return;
    const selection = { taskId: selectedTask.id, requestKey: original.requestKey };
    const configHash = selectedTask.configHash;
    const proof = originalSettlement;
    return action("settle-original-run", async () => {
      // Keep the key, but require an exact read before another explicit settlement
      // if this response cannot be confirmed.
      updateOriginalRun(selection, {});
      const receipt = await settleSyncRunRequest({ request: (path, options) => api(path, options?.body) }, selection, proof);
      if (receipt.run.configHash !== configHash) {
        throw Error("补记结果与原任务版本不一致，请按原编号核对。");
      }
      updateOriginalRun(selection, { receipt });
    }, "原执行回执已补记，可查看此批次快照。");
  }
  const planWithAgent = () =>
    action(
      "agent",
      async () => {
        const plan = await api<AgentPlan>("/sync/agent/plans", {
          message: agentMessage,
        });
        setAgentPlan(plan);
      },
      "Data Agent正在读取当前元数据版本",
    );
  const applyPlan = () =>
    agentPlan &&
    action(
      "apply-plan",
      async () => {
        const task = await api<SyncTask>(
          `/sync/agent/plans/${agentPlan.id}/apply`,
          {},
        );
        setSelectedTaskId(task.id);
        setAgentPlan(
          await api<AgentPlan>(`/sync/agent/plans/${agentPlan.id}`),
        );
      },
      "受治理方案已应用为READY草稿，尚未自动运行",
    );

  return (
    <div className="ingestion-workbench">
      <section className="ingestion-hero">
        <div>
          <span className="eyebrow">{activeModule === "sync" && syncView === "realtime" ? "STREAMING CONTROL PLANE · M4B" : "INGESTION CONTROL PLANE · M4A"}</span>
          <h2>{activeModule === "sync" && syncView === "realtime" ? "从事件契约到可恢复实时处理" : "从真实连接证据到可追溯同步"}</h2>
          <p>{activeModule === "sync" && syncView === "realtime" ? "查看虚构行情的实际运行、恢复记录、最新结果和告警。" : `源版本、元数据、字段映射、运行和落地结果逐层绑定；当前以仓库虚构CSV为主${serverMysqlConfigured ? serverMysqlSyncEnabled ? "，服务端MySQL已开放有界白名单同步" : "，服务端MySQL仅开放连接与元数据" : "，服务端MySQL白名单尚未配置"}。`}</p>
        </div>
        {!(activeModule === "sync" && syncView === "realtime") && <div className="ingestion-stats">
            <div><strong>{catalogReady ? sources.length : "—"}</strong><span>数据源</span></div>
            <div><strong>{catalogReady ? tasks.length : "—"}</strong><span>同步任务</span></div>
            <div><strong>{catalogReady ? successfulRuns.length : "—"}</strong><span>成功运行</span></div>
            <div><strong>{previewReady ? targetRows.length : "—"}</strong><span title="仅 raw_positions 的本次预览，不是全平台总行数">默认表预览行</span></div>
            <button className="button ingestion-catalog-refresh" disabled={catalogRead.state === "LOADING" || !!busy} onClick={() => void reload().catch(() => {})}>刷新接入目录</button>
        </div>}
      </section>
      <div className="ingestion-tabs" role="tablist" aria-label="接入与同步">
        <button
          role="tab"
          aria-selected={activeModule === "sources"}
          className={activeModule === "sources" ? "active" : ""}
          onClick={() => onModuleChange("sources")}
        >
          <Database size={16} />数据源与元数据
        </button>
        <button
          role="tab"
          aria-selected={activeModule === "sync" && syncView === "offline"}
          className={activeModule === "sync" && syncView === "offline" ? "active" : ""}
          onClick={() => {
            setSyncView("offline");
            onModuleChange("sync");
          }}
        >
          <GitBranch size={16} />离线同步
        </button>
        <button
          role="tab"
          aria-selected={activeModule === "sync" && syncView === "realtime"}
          className={activeModule === "sync" && syncView === "realtime" ? "active" : ""}
          onClick={() => {
            setSyncView("realtime");
            onModuleChange("sync");
          }}
        >
          <Radio size={16} />实时同步
        </button>
      </div>
      {offlineView && !catalogReady && <section className={catalogRead.state === "ERROR" ? "ingestion-feedback error" : "ingestion-feedback"} role={catalogRead.state === "ERROR" ? "alert" : "status"} aria-label="接入目录读取状态">
        {catalogRead.state === "ERROR" ? <AlertTriangle size={18}/> : <LoaderCircle className="spin" size={18}/>}
        <div><strong>{catalogRead.state === "ERROR" ? catalogRead.loginRequired ? "登录后查看接入目录" : "接入目录尚未确认" : "正在读取数据源、离线任务与方案"}</strong>
          <p>{catalogRead.state === "ERROR" ? catalogRead.message : "确认前不显示零项或使用旧目录操作；原表单和任务保留。"}</p>
          <small>目录与默认表预览分别核对；仅重读，不创建资源或运行模型。</small>
          <button className="button" disabled={catalogRead.state === "LOADING" || !!busy} onClick={() => void reload().catch(() => {})}>重新读取接入目录</button>
        </div>
      </section>}
      {activeModule === "sources" && catalogReady && !previewReady && <section className="ingestion-feedback" role="status" aria-label="默认表预览读取状态">
        {previewRead.state === "LOADING" ? <LoaderCircle className="spin" size={16}/> : <AlertTriangle size={16}/>}
        <div><strong>接入目录已确认，默认表预览{previewRead.state === "LOADING" ? "仍在读取" : "尚未确认"}</strong>
          <p>{previewRead.state === "ERROR" ? previewRead.message : "可以继续查看或配置目录；不会等待默认表预览。"}</p>
          <small>仅 raw_positions 的返回行，不是落地总行数。</small>
          <button className="button" disabled={previewRead.state === "LOADING" || !!busy} onClick={() => void reader.current?.readPreview()}>重读默认表预览</button>
        </div>
      </section>}
      {(notice || error) && (
        <div className={error ? "ingestion-feedback error" : "ingestion-feedback"} role={error ? "alert" : "status"}>
          {error ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
          {error || notice}
        </div>
      )}

      {activeModule === "sources" ? catalogReady && (
        <>
          <div className="source-layout">
            <aside className="source-list">
              <header><div><span className="eyebrow">SOURCE REGISTRY</span><h3>数据源目录</h3></div><span>{sources.length}</span></header>
              {sources.map((source) => (
                <button className={source.id === selectedSourceId ? "active" : ""} key={source.id} onClick={() => setSelectedSourceId(source.id)}>
                  <FileSpreadsheet size={17} />
                  <div><strong>{source.name}</strong><code>{source.currentRevision.fileName ?? source.currentRevision.tableName}</code></div>
                  <span className={"status-pill " + source.status.toLowerCase()}>{statusLabels[source.status] ?? source.status}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
              {!sources.length && <div className="ingestion-empty"><Database size={25} /><p>登记第一个合成CSV数据源。</p></div>}
            </aside>
            <section className="source-detail">
              {selectedSource ? (
                <>
                  <header className="source-detail-head">
                    <div><span className="eyebrow">{selectedSource.sourceType} · REVISION {selectedSource.currentRevision.revisionNumber}</span><h3>{selectedSource.name}</h3><code>{selectedSource.currentRevision.fileName ?? selectedSource.currentRevision.tableName}</code></div>
                    <div><span className={"status-pill " + selectedSource.status.toLowerCase()}>{statusLabels[selectedSource.status] ?? selectedSource.status}</span><small>{selectedSource.supportsOfflineSync ? "可创建离线同步" : "仅连接与元数据"}</small></div>
                  </header>
                  <div className="source-actions">
                    <button className="button" onClick={testSource} disabled={!canWrite || !!busy}>{busy === "test-source" ? <LoaderCircle className="spin" size={15} /> : <Network size={15} />}真实连接测试</button>
                    <button className="button primary" onClick={collectMetadata} disabled={!canWrite || selectedSource.status === "NOT_TESTED" || !!busy}>{busy === "metadata" ? <LoaderCircle className="spin" size={15} /> : <ScanSearch size={15} />}采集元数据</button>
                  </div>
                  {selectedMetadata ? (
                    <>
                      <div className="metadata-proof">
                        <div><span>实际行数</span><strong>{selectedMetadata.rowCount}</strong></div>
                        <div><span>字段数</span><strong>{selectedMetadata.columns.length}</strong></div>
                        <div><span>内容摘要</span><code>{selectedMetadata.contentHash?.slice(0, 12) ?? "元数据模式"}</code></div>
                        <div><span>结构摘要</span><code>{selectedMetadata.schemaHash.slice(0, 12)}</code></div>
                      </div>
                      {selectedMetadata.change.changed && (
                        <div className="schema-change"><AlertTriangle size={16} /><div>
                          <strong>检测到结构变化</strong>
                          {selectedMetadata.change.added.length > 0 && <p>新增字段 {selectedMetadata.change.added.join("、")}</p>}
                          {selectedMetadata.change.removed.length > 0 && <p>删除字段 {selectedMetadata.change.removed.join("、")}</p>}
                          {(selectedMetadata.change.typeChanged ?? []).map(change =>
                            <p key={change.name}><code>{change.name}</code> 类型由 <code>{change.from}</code> 变为 <code>{change.to}</code></p>
                          )}
                        </div></div>
                      )}
                      <div className="metadata-table-wrap">
                        <table><thead><tr><th>#</th><th>字段</th><th>类型</th><th>可空</th><th>基数</th></tr></thead><tbody>
                          {selectedMetadata.columns.map((column, index) => <tr key={column.name}><td>{index + 1}</td><td><code>{column.name}</code></td><td>{column.type}</td><td>{column.nullable ? "是" : "否"}</td><td>{column.distinctCount ?? "—"}</td></tr>)}
                        </tbody></table>
                      </div>
                    </>
                  ) : <div className="ingestion-empty"><ScanSearch size={26} /><p>连接测试后采集实际字段元数据。</p></div>}
                  {selectedSource.sourceType === "LOCAL_CSV" && <div className="source-revision-bar">
                    <label>新数据源版本<select value={revisionFile} onChange={(event) => setRevisionFile(event.target.value)}>{fixtureFiles.map(([file, label]) => <option value={file} key={file}>{label}</option>)}</select></label>
                    <button className="button" onClick={createRevision} disabled={!canWrite || revisionFile === selectedSource.currentRevision.fileName || !!busy}><RefreshCw size={14} />创建新版本</button>
                    <small>{selectedSource.revisions.length}个不可变版本</small>
                  </div>}
                </>
              ) : (
                <section className="source-create">
                  <header><Database size={22} /><div><span className="eyebrow">NEW SOURCE</span><h3>登记受限数据源</h3></div></header>
                  <label>数据源名称<input value={sourceName} onChange={(event) => setSourceName(event.target.value)} /></label>
                  <label>连接类型<select value={sourceType} onChange={(event) => setSourceType(event.target.value as "LOCAL_CSV" | "SERVER_MYSQL")}><option value="LOCAL_CSV">仓库合成CSV</option><option value="SERVER_MYSQL" disabled={!serverMysqlConfigured}>服务端MySQL白名单表{serverMysqlConfigured ? "" : "（未配置）"}</option></select></label>
                  {sourceType === "LOCAL_CSV" ? <label>仓库内文件<select value={sourceFile} onChange={(event) => setSourceFile(event.target.value)}>{fixtureFiles.map(([file, label]) => <option value={file} key={file}>{label}</option>)}</select></label> : <label>白名单表名<input value={serverTable} onChange={(event) => setServerTable(event.target.value)} /></label>}
                  <button className="button primary" onClick={createSource} disabled={!canWrite || !!busy}><Database size={15} />登记数据源</button>
                  <small>{sourceType === "LOCAL_CSV" ? "不接受本机任意路径、上传文件或凭证。" : serverMysqlSyncEnabled ? "凭证只在服务端环境配置；可执行有界FULL和快照差异UPSERT，后者不是CDC。" : "凭证只在服务端环境配置；当前仅测试连接和采集元数据，不开放同步执行。"}{!serverMysqlConfigured && " 当前服务器尚未配置MySQL白名单，因此该类型不可选。"}</small>
                </section>
              )}
            </section>
          </div>
          <details className="source-add-more">
            <summary>登记另一个受限数据源</summary>
            <div><label>名称<input value={sourceName} onChange={(event) => setSourceName(event.target.value)} /></label><label>类型<select value={sourceType} onChange={(event) => setSourceType(event.target.value as "LOCAL_CSV" | "SERVER_MYSQL")}><option value="LOCAL_CSV">仓库合成CSV</option><option value="SERVER_MYSQL" disabled={!serverMysqlConfigured}>服务端MySQL白名单表{serverMysqlConfigured ? "" : "（未配置）"}</option></select></label>{sourceType === "LOCAL_CSV" ? <label>文件<select value={sourceFile} onChange={(event) => setSourceFile(event.target.value)}>{fixtureFiles.map(([file, label]) => <option value={file} key={file}>{label}</option>)}</select></label> : <label>白名单表<input value={serverTable} onChange={(event) => setServerTable(event.target.value)} /></label>}<button className="button" onClick={createSource} disabled={!canWrite || !!busy}>登记</button></div>
          </details>
        </>
      ) : syncView === "realtime" ? (
        <RealtimeWorkbench api={api} canWrite={originalCanWrite} />
      ) : (
        <>
          <section className="ingestion-agent">
            <header><div className="ingestion-agent-icon"><Bot size={20} /></div><div><span className="eyebrow">DATA AGENT · METADATA GROUNDED</span><h3>从实际元数据生成同步草稿</h3><p>模型看字段和版本，不读取CSV行；后端复核后仍不会自动运行。</p></div></header>
            <div className="ingestion-agent-compose"><textarea aria-label="向Data Agent描述同步需求" rows={2} value={agentMessage} onChange={(event) => setAgentMessage(event.target.value)} /><button className="button primary" onClick={planWithAgent} disabled={!canWrite || !!busy || ["QUEUED", "RUNNING"].includes(agentPlan?.status ?? "")}>
              {busy === "agent" || ["QUEUED", "RUNNING"].includes(agentPlan?.status ?? "") ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}生成方案
            </button></div>
            {agentPlan && <div className="ingestion-agent-plan"><span className={"status-pill " + agentPlan.status.toLowerCase()}>{statusLabels[agentPlan.status] ?? agentPlan.status}</span><div><strong>{agentPlan.proposal?.name ?? "正在读取元数据"}</strong><p>{agentPlan.explanation ?? agentPlan.error ?? "生成中…"}</p>{agentPlan.proposal && <code>{agentPlan.proposal.mode} → {agentPlan.proposal.targetTable} · {agentPlan.proposal.configHash.slice(0, 12)}</code>}</div><button className="button" onClick={applyPlan} disabled={!canWrite || agentPlan.status !== "SUCCEEDED" || !!busy}><CheckCircle2 size={14} />确认创建草稿</button></div>}
            <small>{catalogReady ? `${plans.length}条Agent方案` : "方案目录尚未确认"} · 不自动运行</small>
          </section>
          {originalLink.error && !original && <p role="alert" className="ingestion-feedback error">{originalLink.error}</p>}
          {original && <section className="sync-recovery" aria-label="原同步请求">
            <header>
              <h4>原执行回执</h4>
              <button className="button" disabled={original.reading || originalOperationBusy}
                onClick={() => void readOriginalRun({ taskId: selectedTaskId, requestKey: original.requestKey })}>
                <RefreshCw size={14} />核对原执行
              </button>
            </header>
            <p>原请求 <code style={{ overflowWrap: "anywhere" }}>{original.requestKey}</code></p>
            {busy === "settle-original-run" && !original.receipt ? <p role="status">正在补记原执行回执。</p> :
              original.reading ? <p role="status">正在读取此请求的回执。</p> :
              original.error ? <p role="alert">{original.error} 可继续核对原请求。</p> :
              original.receipt ? <>
                <p role="status"><strong>{originalRunLabels[original.receipt.state]}</strong> · 运行 <code>{original.receipt.run.id}</code></p>
                {canWrite && mayResumeMirror && <button className="button" disabled={!!busy}
                  onClick={() => void runTask(true)}>沿原编号恢复镜像</button>}
                {original.receipt.state !== "UNCONFIRMED" && (originalReadCount !== undefined || originalFinalCount !== undefined) &&
                  <p>读取 {originalReadCount ?? "—"} 行 · 批次落地后 {originalFinalCount ?? "—"} 行</p>}
                {original.receipt.state === "LANDING_COMMITTED" && <>
                  <p>落地事务已提交，运行状态待结算。
                    {original.receipt.landingEvidence?.snapshotStatus === "RETAINED" && " 原批次快照已留存。"}</p>
                  {canWrite && originalSettlement && <div>
                    <p>补记只保存原运行状态和计数。</p>
                    <button className="button" disabled={!!busy || original.reading} onClick={() => void settleOriginalRun()}>确认补记原回执</button>
                  </div>}
                </>}
                {original.receipt.state === "SUCCEEDED" && !original.showSnapshot &&
                  <button className="button" onClick={() => updateOriginalRun(
                    { taskId: selectedTaskId, requestKey: original.requestKey }, { receipt: original.receipt, showSnapshot: true },
                  )}>查看此批次快照</button>}
                {original.receipt.state === "SUCCEEDED" && original.showSnapshot &&
                  <SyncRunSnapshotPanel key={original.receipt.run.id} api={api} taskId={selectedTaskId}
                    runs={[{ id: original.receipt.run.id, status: "SUCCEEDED" }]} />}
              </> : <p role="status">原执行结果待核对。</p>}
            <small>核对只读取此编号的回执。未确认时保留原编号。</small>
          </section>}
          {catalogReady && <><div className="sync-layout">
            <aside className="sync-task-list">
              <header><div><span className="eyebrow">OFFLINE JOBS</span><h3>同步任务</h3></div><span>{tasks.length}</span></header>
              {tasks.map((task) => <button className={task.id === selectedTaskId ? "active" : ""} key={task.id} onClick={() => setSelectedTaskId(task.id)}><GitBranch size={16} /><div><strong>{task.name}</strong><code>{task.mode} → {task.targetTable}</code></div><span className={"status-pill " + task.status.toLowerCase()}>{statusLabels[task.status] ?? task.status}</span><ChevronRight size={14} /></button>)}
            </aside>
            <section className="sync-detail">
              {selectedTask ? <>
                <header className="sync-detail-head"><div><span className="eyebrow">{selectedTask.mode===mysqlMirrorMode?'MySQL 快照镜像':selectedTask.mode}</span><h3>{selectedTask.name}</h3><p>{selectedTaskSource?.name} → {selectedTask.targetTable}</p></div><button className="button primary" onClick={() => void runTask()} disabled={!canWrite || !!busy || recoverableFailure || waitingForOriginal || hasOutstandingRun}>{busy === "run-task" ? <LoaderCircle className="spin" size={15} /> : <Play size={15} />}实际执行</button></header>
                {selectedTask.mode===mysqlMirrorMode&&<p>每批按完整快照同步源端删除，并保留原批次快照。</p>}
                {selectedTask.contractSelection&&<p>落地契约版本 <code>{selectedTask.contractSelection.versionId.slice(0,8)}</code></p>}
                {hasOutstandingRun && !original && <p role="status">有运行待核对，请先读取原执行回执。</p>}
                <div className="sync-proof"><div><span>源版本</span><code>{selectedTask.sourceRevisionId.slice(0, 8)}</code></div><div><span>元数据版本</span><code>{selectedTask.metadataVersionId.slice(0, 8)}</code></div><div><span>主键</span><strong>{selectedTask.keyFields.join(", ")}</strong></div><div><span>{selectedTask.changeConfig?"精确序号字段":"水位"}</span><strong>{selectedTask.changeConfig?.sequenceField??selectedTask.watermarkField??"无"}</strong></div></div>
                {selectedTask.changeConfig&&<section className="sync-change-info"><strong>变更批次 · CSV 落地</strong><p>变更代号 {selectedTask.changeConfig.epochId.slice(0,8)} · {selectedTask.changeConfig.operationField} / {selectedTask.changeConfig.sequenceField}</p><button className="button" disabled={!canWrite||!!busy} onClick={()=>{setTaskMode(csvChangeMode);setChangeEpoch(selectedTask.changeConfig!.epochId);setOperationField(selectedTask.changeConfig!.operationField);setSequenceField(selectedTask.changeConfig!.sequenceField);setTargetTable(selectedTask.targetTable);setTaskName('下一批 · '+selectedTask.name.slice(0,65));setNotice('已复用变更代号与目标；请选择下一份已采集CSV，核对映射后创建新任务。');document.querySelector('.sync-create-panel')?.scrollIntoView({behavior:'smooth'});}}>复用此配置创建下一批</button></section>}
                <div className="sync-runs">
                  <header><h4>运行证据</h4><span>{selectedTask.runs.length}次</span></header>
                  {selectedTask.runs.map((run) => <article key={run.id}><span className={"status-pill " + run.status.toLowerCase()}>{statusLabels[run.status] ?? run.status}</span><code>{run.id.slice(0, 8)}</code><div><span>读取 {run.readCount ?? "—"}</span><span>新增 {run.inserted ?? "—"}</span><span>更新 {run.updated ?? "—"}</span><span>删除 {run.deleted??"—"}</span><span>最终 {run.finalCount ?? "—"}</span>{run.changeState&&<><span>接受事件 {run.changeState.appliedEvents}</span><span>删除事件 {run.changeState.deleteEvents}</span><span>重复跳过 {run.changeState.duplicateEvents}</span><span>旧事件跳过 {run.changeState.staleEvents}</span></>}</div><small>{run.error ?? `${run.durationMs}ms · ${run.targetHash?.slice(0, 12)}`}</small>
                    {validSyncRunRequestKey(run.requestKey) && !waitingForOriginal &&
                      <button className="button" disabled={original?.reading || originalOperationBusy}
                        onClick={() => void readOriginalRun({ taskId: selectedTask.id, requestKey: run.requestKey! })}>核对此请求</button>}
                    {run.contractCheck&&<small>
                      候选契约 {run.contractCheck.status==='PASSED'?'通过':run.contractCheck.status==='FAILED'?'未通过':'待核对'}
                      {run.contractCheck.evaluatedRows!==undefined&&` · 检查 ${run.contractCheck.evaluatedRows} 行 · ${run.contractCheck.rowFailureCount} 行未通过`}
                      {!!run.contractCheck.nullViolations?.length&&` · 缺值 ${run.contractCheck.nullViolations.join('、')}`}
                      {!!run.contractCheck.missing?.length&&` · 缺少字段 ${run.contractCheck.missing.join('、')}`}
                      {!!run.contractCheck.typeMismatch?.length&&` · 类型不符 ${run.contractCheck.typeMismatch.map(item=>item.field).join('、')}`}
                      {!!run.contractCheck.unexpected?.length&&` · 额外字段 ${run.contractCheck.unexpected.join('、')}`}
                      {run.contractCheck.freshnessPassed===false&&' · 落地时效未达标'}
                    </small>}
                  </article>)}
                </div>
                {!original && <SyncRunSnapshotPanel key={selectedTask.id} api={api} taskId={selectedTask.id} runs={selectedTask.runs}/>}
                {selectedTask.recovery && <div className="sync-recovery-origin">
                  <p>来自原失败 <code>{selectedTask.recovery.failedRunId.slice(0,8)}</code> <button className="button" onClick={()=>setSelectedTaskId(selectedTask.recovery!.previousTaskId)}>查看原任务</button></p>
                </div>}
                <details className="sync-saved-mapping"><summary>{selectedTask.recovery?'已保存的恢复映射':'已保存的字段映射'}</summary>
                  <p>主键：{selectedTask.keyFields.join(' → ')} · 记录水位：{selectedTask.watermarkField??'未设置'}</p>
                  <small>属于所选任务；下方新建配置不会修改这份已保存记录。</small>
                  <ul>{Object.entries(selectedTask.mapping??{}).map(([source,target])=><li key={source}><code>{source}</code> → <code>{target}</code></li>)}</ul>
                </details>
                {recoverableFailure && lastRun && <SyncRecoveryPanel key={lastRun.id} api={api} taskId={selectedTask.id} failedRunId={lastRun.id}
                  canWrite={canWrite} disabled={Boolean(busy)} onSaved={async id=>{
                    if (!await reload()) throw Error("恢复草稿已保存，目录暂未确认。请重读任务目录。");
                    setSelectedTaskId(id);
                    setNotice("已保存恢复草稿。核对目标表后，可选择实际执行。");
                  }}/>}
              </> : <div className="ingestion-empty"><GitBranch size={26} /><p>创建或选择同步任务。</p></div>}
            </section>
          </div>
          <section className="sync-create-panel">
            <header><div><span className="eyebrow">MANUAL CONFIGURATION</span><h3>手动创建同步任务</h3></div><ArrowRight size={20} /></header>
            <div><label>任务名称<input value={taskName} onChange={(event) => setTaskName(event.target.value)} /></label><label>可同步数据源<select value={taskSourceId} onChange={(event) => {
              setTaskSourceId(event.target.value);
              if(taskMode===mysqlMirrorMode&&sources.find(source=>source.id===event.target.value)?.sourceType!=='SERVER_MYSQL')setTaskMode('FULL');
            }}>{sources.filter((source) => source.supportsOfflineSync).map((source) => <option value={source.id} key={source.id}>{source.name} · V{source.currentRevision.revisionNumber}{source.currentMetadataId?"":" · 待采集元数据"}</option>)}</select></label><label>同步模式<select value={taskMode} onChange={(event) => setTaskMode(event.target.value)}><option value="FULL">FULL全量</option><option value="INCREMENTAL_UPSERT">{sourceForTask?.sourceType === "SERVER_MYSQL" ? "快照差异UPSERT（非CDC）" : "增量UPSERT"}</option>{localChangelog&&<option value="INCREMENTAL_CHANGELOG">CSV显式变更</option>}{mirrorAvailable&&<option value={mysqlMirrorMode}>MySQL 快照镜像（含删除）</option>}</select></label><label>目标表<input value={targetTable} onChange={(event) => setTargetTable(event.target.value)} /></label></div>
            {taskMode===mysqlMirrorMode&&<p role="status">请选择没有历史任务的新目标。每次读取完整 InnoDB 快照，源表中已删除的持仓会同步从目标移除。</p>}
            {taskMode===csvChangeMode&&<section className="sync-change-config" aria-label="CSV变更控制配置"><h4>操作与精确序号</h4><p>仅本机CSV；首次必须是空的新目标和全UPSERT种子批，后续沿用同一变更代号。操作只接受UPSERT/DELETE，序号为规范非负整数文本。删除保留墓碑，旧事件不能复活仓位；冲突整批回滚。</p><div><label>操作源字段<select aria-label="变更操作字段" value={operationField} onChange={e=>setOperationField(e.target.value)}>{!metadataForTask?.columns.some(c=>c.name===operationField)&&<option value={operationField}>{operationField}（当前源缺少）</option>}{metadataForTask?.columns.map(c=><option key={c.name}>{c.name}</option>)}</select></label><label>精确序号源字段<select aria-label="变更序号字段" value={sequenceField} onChange={e=>setSequenceField(e.target.value)}>{!metadataForTask?.columns.some(c=>c.name===sequenceField)&&<option value={sequenceField}>{sequenceField}（当前源缺少）</option>}{metadataForTask?.columns.map(c=><option key={c.name}>{c.name}</option>)}</select></label></div><details><summary>变更代号 {changeEpoch.slice(0,8)}（同目标必须一致）</summary><input aria-label="变更代号" value={changeEpoch} onChange={e=>setChangeEpoch(e.target.value)}/><button className="button" onClick={()=>setChangeEpoch(crypto.randomUUID())}>为新目标生成新代号</button></details></section>}
            <SyncTaskMappingEditor hideWatermark={taskMode===csvChangeMode||taskMode===mysqlMirrorMode} controlFields={taskMode===csvChangeMode?[operationField,sequenceField]:[]} draft={mappingDraft} sourceId={taskSourceId} metadata={metadataForTask} disabled={!canWrite||Boolean(busy)} onChange={draft=>setMappingDrafts(previous=>({...previous,[draft.sourceId]:draft}))}/>
            {contractScope&&<section className="sync-change-config" aria-label="落地前契约">
              <h4>落地前契约</h4>
              <p>可为目标绑定一个已登记版本，逐批检查候选结果。</p>
              <button className="button" type="button" disabled={!!busy||!canWrite} onClick={()=>void action("contract-choices",async()=>{
                const matches=await api<{id:string;name:string;assetId:string;currentVersion:{id:string;versionNumber:number}}[]>("/contracts");
                setContractOptions({scope:contractScope,items:matches.filter(item=>item.assetId==="landing:"+targetTable&&item.currentVersion)});
              },"已读取目标契约")}>读取目标契约</button>
              {currentContractOptions&&<label>落地契约版本<select value={currentContract?.versionId??""} disabled={!!busy||!canWrite}
                onChange={event=>{
                  const picked=currentContractOptions.find(item=>item.currentVersion.id===event.target.value);
                  setContractChoice(picked?{scope:contractScope,contractId:picked.id,versionId:picked.currentVersion.id}:undefined);
                }}>
                <option value="">无绑定</option>
                {currentContractOptions.map(item=><option value={item.currentVersion.id} key={item.id}>{item.name} · V{item.currentVersion.versionNumber}</option>)}
              </select></label>}
              {currentContractOptions?.length===0&&<p role="status">此目标暂无可用的数据契约。</p>}
            </section>}
            <footer><span>{mappingDraft?Object.values(mappingDraft.mapping).filter(value=>value.trim()).length:0}个映射字段 · {mappingDraft?.keySources.length??0}个主键 · 创建后尚未执行</span><button className="button" onClick={createTask} disabled={!canWrite || !metadataForTask || !!busy || Boolean(mappingProblem)}>创建版本化任务</button></footer>
          </section>
          </>}
          <section className="target-preview" aria-label="默认落地表预览"><header><div><Table2 size={18}/><h3>raw_positions 默认表预览</h3></div><span>{previewReady ? `${targetRows.length}行` : "行数待确认"}</span><button className="button" disabled={previewRead.state === "LOADING" || !!busy} onClick={() => void reader.current?.readPreview()}>重读默认表预览</button></header>
            <p>仅展示此固定表的返回行，不代表所有同步目标或落地总行数。其他目标请查看所选任务的实际运行证据。</p>
            {previewRead.state === "LOADING" ? <p role="status">正在读取默认表预览…</p> : previewRead.state === "ERROR" ? <div className="ingestion-feedback error" role="alert"><AlertTriangle size={16}/><span>默认表预览未确认：{previewRead.message}。不影响已确认的接入目录。</span></div> : <div><table><thead><tr><th>持仓ID</th><th>客户</th><th>证券</th><th>类别</th><th>市值</th><th>交易日</th></tr></thead><tbody>{targetRows.map(row => <tr key={String(row.position_id)}><td><code>{String(row.position_id)}</code></td><td>{String(row.client_id)}</td><td>{String(row.security_code)}</td><td>{String(row.asset_class)}</td><td>{String(row.market_value)}</td><td>{String(row.trade_date)}</td></tr>)}</tbody></table>{!targetRows.length && <p>本次读取未返回预览行。</p>}</div>}
          </section>
        </>
      )}
      {!(syncView === "realtime" && activeModule === "sync") && <footer className="ingestion-boundary"><FileSpreadsheet size={15} />{`CSV源真实写入独立落地区；SERVER_MYSQL${serverMysqlConfigured ? serverMysqlSyncEnabled ? "可执行有界FULL/快照差异UPSERT（非CDC）" : "仅做白名单连接与元数据摘要" : "尚未配置"}；真实同VPC业务源仍需云端验收。`}</footer>}
    </div>
  );
}
