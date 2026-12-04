import {syncSqlSelectionFromBinding,archivedSyncInputKind,materializedSyncInputKind} from '../../src/v2/sync-sql-selection.mjs';
import {MaterializedSyncInputPicker,materializedModeLabels} from './MaterializedSyncInputPicker';
import {syncLandingEvidenceMessage} from './sync-landing-evidence';
import {recoverManualRun} from './manual-run-confirmation';
import {frozenDeliveryMode} from './frozen-delivery-mode';
import React, { lazy, Suspense, useEffect, useRef, useState, type ComponentProps } from "react";
import { Bot, CheckCircle2, ChevronDown, Code2, FileCode2, GitCompareArrows, History, LoaderCircle, Play, Plus, RefreshCw, Send, Square, Undo2 } from "lucide-react";
import { developmentRunLog } from "./run-log";
import {nextDevelopmentFeedback,developmentValidationScenarios} from './development-feedback';
import type {DevelopmentFeedback} from './development-feedback';
import { AgentRequirementExample } from "./AgentRequirementExample";
import {AgentRequirementUnderstanding} from './AgentRequirementUnderstanding';
import {AgentClarificationReply} from './AgentClarificationReply';
import {readSqlClarification,sqlClarificationBody,verifiedClarificationReceipt} from '../../src/v2/sql-clarification-client.mjs';
import {clarificationReplyReason} from '../../src/v2/sql-clarification-contract.mjs';
import { manualRunLocation, manualRunRecovery, manualSaveLocation, manualSaveRequest, acknowledgedManualDraft, mayReuseManualRevision,verifiedManualOrigin,manualSourceDisclosure,developmentContextLocked } from "./manual-run-recovery";
import {agentSubmissionRequest,agentSubmissionLocation,createAgentSubmission,agentTaskReceiptValid,emptyAgentDraftSql} from "./agent-submission";
import { fundExecutionBody, fundExecutionReceiptMatches } from "../../src/v2/fund-preparation-client.mjs";
import type { FundExecutionBinding, FundPreparationReceipt } from "../../src/v2/fund-preparation-client.mjs";
import {AgentSubmissionRecovery} from "./AgentSubmissionRecovery";
import {initialAgentTaskId,loadHistoryAfterTarget,mergeTaskHistory,checkedAgentTask,checkedAgentRun,checkedHistoricalRunSql} from "./agent-history-loading";
import {chatEditorSource,clearChatEditorSource} from "./agent-chat-editor-location";
import {invitedEditorSource,invitedEditorLocation,invitedTaskSelection,clearInvitedEditorSource} from "./invited-task-location";
import {readInvitedSqlContext} from '../../src/v2/invited-sql-context-client.mjs';
import {readChatSqlDevelopment} from "./chat-sql-development";
import {agentBackgroundAction,agentBackgroundLabel,agentTaskFinished,mayEditScopedTask} from "./agent-task-scope";
import {AgentRepairAction} from "./AgentRepairAction";
import type {PublicationReadAccess} from "./ops-publication";
import {failedRunRepairAction} from './agent-repair-action';
import {comparisonRepairReceiptMatches} from '../../src/v2/repair-comparison-client.mjs';
import {readAssistedContinuation,assistedContinuationReceiptMatches} from '../../src/v2/assisted-continuation-client.mjs';
import {readManualContinuation,manualContinuationReceiptMatches} from '../../src/v2/manual-continuation-client.mjs';
import {AgentModelRecovery} from "./AgentModelRecovery";
import {AgentContextDerivation} from "./AgentContextDerivation";
import {contextDerivationFromLocation,contextDerivationLocation,clearContextDerivation,contextDerivationReference,contextDerivationAccessReason,readContextDerivationSource,contextDerivationSubmitReason,contextDerivationBody,contextDerivationReceiptMatches,contextDerivationReceiptContent,derivedParentCheckpoint} from "./agent-context-derivation";
import type {ContextDerivationDraft,VerifiedDerivationSource,DerivedFrom} from "./agent-context-derivation";
import {ValidationDetails,ValidationResultScope} from "./ValidationDetails";
import {SyncOutputSchemaDetails} from "./SyncOutputSchemaDetails";
import {checkedSyncSqlOutputSchema,readSyncedPositions,readArchivedSyncedPositions,readMaterializedSyncedPositions} from "../../src/v2/sync-sql-output-schema-client.mjs";
import {ArchivedSyncInputPicker} from './ArchivedSyncInputPicker';
import type {SyncSqlArchiveCandidate,MaterializedSyncSqlCandidate} from '../../src/v2/sync-sql-output-schema-client.mjs';
import type {SyncSqlOutputSchema,SyncedPositionsOffer} from "../../src/v2/sync-sql-output-schema-client.mjs";
import type {ValidationDetailsReport} from "./validation-details";
import type {ServiceSourceBinding} from "./service-source-binding";
import {validServiceSourceBinding,sourceBindingEnvironmentMatches,agentReturnSourceMatches,serviceSourcesPath,currentAgentTaskLocation} from "./service-source-binding";
import {agentResumeDecision,modelRecoveryNeedsAction,pauseModelRecovery,shouldReadAdvanceRecord,submitAgentResume} from "./agent-model-recovery";
import {AgentExecutionWait} from "./AgentExecutionWait";
import {observesModelStart} from "./agent-task-progress";
import {clearAgentArchivePin} from "./agent-archive-location";
import {agentCallHistoryTarget} from "./agent-call-history";
import {AgentCallHistory} from "./AgentCallHistory";
import type { PublicationTarget } from "./AuthDialog";
import type {ValidationFamily} from "./validation-family";
import "./agent-development.css";
const FundAgentPreparation = lazy(() => import("./FundAgentPreparation"));
const SqlEditor = lazy(() => import("./SqlEditor"));
const LazyAgentDeliveryPanel = lazy(async () => ({ default: (await import("./AgentDeliveryPanel")).AgentDeliveryPanel }));
function AgentDeliveryPanel(props: ComponentProps<typeof LazyAgentDeliveryPanel>) {
  return <Suspense fallback={<p id="agent-delivery" role="status">正在加载交付记录…</p>}>
    <LazyAgentDeliveryPanel {...props}/>
  </Suspense>;
}
const ManualDeliveryWorkbench = lazy(async () => ({default:(await import("./DeliveryWorkbench")).DeliveryWorkbench}));
const RunColumnLineagePanel=lazy(()=>import('./RunColumnLineagePanel'));
const RunComparisonPanel=lazy(()=>import('./RunComparisonPanel'));
const DerivedAmountComparison=lazy(()=>import('./DerivedAmountComparison'));
const StandaloneManualDeliveryPanel=lazy(async()=>({default:(await import('./StandaloneManualDeliveryPanel')).StandaloneManualDeliveryPanel}));
const OpsPublicationPanel=lazy(async()=>({default:(await import('./OpsPublicationPanel')).OpsPublicationPanel}));
type Context = { id: string; name: string; definition: string; businessDate?:string; validationFamily?:ValidationFamily; capabilities?:{delivery?:boolean;agentDevelopment?:boolean;fundPreparation?:boolean};outputContract?:{id:string;fields:{name:string;label:string}[]}; tables: { name: string; columns: [string, string][] }[] };
type SyncSelection = import('../../src/v2/sync-sql-selection.mjs').SyncSqlSelection;
type SyncInput = SyncSelection & {metadataVersionId:string;sourceRevisionId:string;rowCount:number;snapshotId:string;snapshotHash:string};
type DevelopmentDriver = { attempt: number; modelTrigger: string; spark?: { runId: string; submissionTriggers: string[] } };
type Task = { requestBound?:true; rehearsalRequested?:true; syncInput?: SyncInput; id: string; version: number; status: string; stage?: string; requirements?:unknown;clarification?:import('../../src/v2/sql-clarification-client.mjs').SqlClarification;humanClarified?:boolean;directAutonomousEligible?:boolean;clarificationOriginTaskId?:string;executionMode?: string; mode?:string;language?:string;fundPreparation?:FundExecutionBinding;sourceKind?:string;sourceAttribution?:unknown;manualContinuation?:import('../../src/v2/manual-continuation-binding.mjs').ManualContinuationBinding;assistedContinuation?:import('../../src/v2/assisted-continuation-binding.mjs').AssistedContinuationBinding;derivedFrom?:DerivedFrom; message: string; contextId: string; sql?: string; initialSql?: string; sourceRunId?: string; explanation?: string; error?: string; revisionId?: string; runId?: string; usedTokens?: number; createdAt?: string; recovery?: { modelLeaseExpiresAt?: string }; background?: {status:string;state?:string;delivery?:string;expiresAt:number;consumedEvents:number;maxEvents:number;code?:string;scopeBlocked?:boolean;prepareFiles?:boolean;rehearseFiles?:boolean;rehearsalDispatch?:{state:string};preparedDelivery?:{deliveryId:string;preparationTrigger?:string}}; developmentDrivers?: DevelopmentDriver[]; attempts: { attempt: number; status: string; startedAt?: string; code?: string; revisionId?: string; runId?: string; sourceRunId?: string; model?: string; explanation?: string; diagnostic?: {code:string;phase:string;httpStatus?:number;elapsedMs:number;requestMayHaveBeenSent:boolean} }[] };
type Run = { syncInput?: SyncInput; id: string; status: string; agentTaskId?:string; contextId?:string; createdAt?: string; startedAt?: string; validationContractId?: string; validationDetails?:ValidationDetailsReport; syncOutputSchema?:unknown; revisionId?: string; revisionHash?: string; engine?: string; engineVersion?: string; mainSqlExecuted?:boolean;columnLineage?:unknown;testDouble?:boolean;sourceKind?:string;sourceAttribution?:unknown; rows?: Record<string, unknown>[]; columns?: { name: string; type: string }[]; error?: string; log?: string; stage?: string; validation?: { passed: boolean; contractId?:string; issues?: string[]; regressions?: { contextId: string; name: string; passed: boolean }[] } };
type Api = <T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) => Promise<T>;
type FundTakeoverSource = { runId: string; revisionId: string; revisionHash: string };
type SavedRevision = {syncInput?:SyncInput;id:string;sql:string;hash?:string;contextId:string;source?:string;manualProvenance?:{originAgentTaskId?:string;kind:string;agentIndependentE2E:boolean;fundTakeover?:FundTakeoverSource & { preparation:FundExecutionBinding }}};
const terminal = (s?: string) => Boolean(s && ["SUCCEEDED", "FAILED", "CANCELLED", "VALIDATION_FAILED","INTERRUPTED"].includes(s));
function confirmFundTakeoverReceipt(saved: SavedRevision, source?: FundTakeoverSource) {
  const receipt = saved.manualProvenance?.fundTakeover;
  if (source && (receipt?.runId !== source.runId || receipt?.revisionId !== source.revisionId || receipt?.revisionHash !== source.revisionHash))
    throw Error("保存回执与原基金失败批次不一致，请查询原保存记录。");
}
const driverLabels: Record<string, string> = {
  SIGNED_BACKGROUND_EVENT: "签名后台事件",
  OWNER_ADVANCE: "任务创建者发起推进",
  PRIVATE_TICK: "私有调度调用",
};
const driverLabel = (trigger: string) => Object.hasOwn(driverLabels,trigger) ? driverLabels[trigger] : "未记录";
const stageText: Record<string, string> = { READY_FOR_MODEL: "准备生成 / 修正", MODEL_IN_FLIGHT: "等待模型回执", MODEL_OUTCOME_UNKNOWN: "模型结果待确认", MODEL_NOT_SENT:"模型请求未发送，等待修复后重试", READY_FOR_RUN: "代码已保存，待执行", WAITING_FOR_RUN: "Spark 执行与校验中", CANCELLING: "正在停止", SUCCEEDED: "SQL 验证通过", FAILED: "需要处理", CANCELLED: "已停止", QUEUED: "等待执行", RUNNING: "执行中", INTERRUPTED: "执行中断，记录保留", VALIDATION_FAILED: "业务断言未通过", NO_SQL_CHANGE:"模型未修改代码（未重复执行）", FUND_REPAIR_SQL_UNCHANGED:"模型未修改代码（保留原失败运行）" };
const preExecutionAttemptText: Record<string, { status: string; action: string }> = {
  FUND_SQL_FIELD_UNRESOLVED: { status: "提交前字段检查未通过", action: "字段检查" },
  FUND_SQL_GROUPING_ANALYSIS_FAILED: { status: "Spark 分析未通过", action: "分析" },
};
Object.assign(stageText,{REQUIREMENT_CLARIFICATION_REQUIRED:'等待需求澄清（未执行）',REQUIREMENT_EVIDENCE_INVALID:'需求理解未确认（未执行）'});
stageText.CLARIFICATION_SOURCE_CHANGED='澄清依据已变化，原记录保留';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const resultFieldLabels: Record<string,string> = { client_id:"客户", holding_market_value:"持仓市值（元）", available_cash:"可用现金（元）", total_assets:"总资产（元）", security_count:"证券数量" };

type WorkbenchProps = {
  initialContextId?:string;
  publicationReadAccess: PublicationReadAccess;
  invitedChatLink?:{current:string|undefined};
  onReturnToInvitedChat?:()=>void;
  api: Api; contexts: Context[]; canWrite: boolean; canPublish?: boolean; publicationTarget?: PublicationTarget; ready: boolean; readinessReason?:string; loading: boolean; privatePreview: boolean; runtimeMode?: "LOCAL_DEVELOPMENT" | "PUBLIC_INVITATION"; backgroundAvailable?:boolean; backgroundFileRehearsalAvailable?:boolean; fundPilotAvailable?:boolean; readOnly?:boolean; taskOnly?:boolean; targetTaskId?:string; onLogin: () => void; onDirtyChange: (dirty: boolean) => void; onOpenServices?: (source:ServiceSourceBinding) => void;
  expectedSourceBinding?:ServiceSourceBinding;expectedManualSource?:import("./service-source-binding").StandaloneServiceSourceBinding;expectedSourceError?:string;
};

export function AgentDevelopmentWorkbench(props: WorkbenchProps) {
  const url = new URL(location.href);
  if (url.hash === "#agent-publication-history")
    return <Suspense fallback={<p role="status">正在打开原发布记录…</p>}><OpsPublicationPanel key={url.href} api={props.api} access={props.publicationReadAccess} onLogin={props.onLogin} agent /></Suspense>;
  const taskId = url.searchParams.get("task") ?? "";
  const target = agentCallHistoryTarget(url.href, taskId);
  if (target !== undefined)
    return <AgentCallHistory key={url.href} api={props.api} target={target} loading={props.loading} onLogin={props.onLogin}/>;
  return <DevelopmentWorkspace {...props}/>;
}

function DevelopmentWorkspace({ api, contexts: availableContexts, initialContextId, canWrite:originalCanWrite, canPublish, publicationTarget, ready, readinessReason, loading, privatePreview, runtimeMode, backgroundAvailable=false, backgroundFileRehearsalAvailable=false, fundPilotAvailable=false, readOnly:requestedReadOnly=false, taskOnly=false, targetTaskId, expectedSourceBinding,expectedManualSource,expectedSourceError,onLogin, onDirtyChange, invitedChatLink, onReturnToInvitedChat, onOpenServices }: WorkbenchProps) {
  const contexts=availableContexts.filter(context=>context.capabilities?.agentDevelopment!==false);
  const chatSource=typeof location==='undefined'?undefined:chatEditorSource(location.href);
  const invitedSource=typeof location==='undefined'?undefined:invitedEditorSource(location.href);
  const editorSource=chatSource??invitedSource;
  const pinnedEditor=chatSource!==undefined||invitedSource!==undefined;
  const [chatEditorError,setChatEditorError]=useState('');
  const [chatEditorVerified,setChatEditorVerified]=useState(false);
  const fundContexts=availableContexts.filter(context=>context.capabilities?.fundPreparation===true);
  const [fundDirty,setFundDirty]=useState(false);
  const sourceReturnActive=Boolean(expectedSourceBinding||expectedManualSource||expectedSourceError),readOnly=requestedReadOnly||sourceReturnActive;
  const [returnSourceError,setReturnSourceError]=useState("");
  const [tasks, setTasks] = useState<Task[]>([]), [task, setTask] = useState<Task>(), [contextId, setContextId] = useState(initialContextId ?? "holdings-t1");
  const [modelObservation,setModelObservation] = useState<Task>();
  const [syncOffer,setSyncOffer]=useState<SyncedPositionsOffer>(),[syncOfferState,setSyncOfferState]=useState("");
  const syncChoiceSequence=useRef(0);
  const [syncRequested,setSyncRequested]=useState(false);
  const [message, setMessage] = useState(""), [draft, setDraft] = useState(""), [baseline, setBaseline] = useState("");
  const [run, setRunValue] = useState<Run>(), [tab, setTab] = useState("结果"), [diff, setDiff] = useState(false);
  const [runRead,setRunRead]=useState<{state:"IDLE"|"LOADING"|"ERROR";message?:string}>({state:"IDLE"});
  const feedbackSelection = useRef<DevelopmentFeedback|undefined>(undefined);
  function setRun(value:Run|undefined){
    setRunValue(value);setRunRead({state:"IDLE"});
    if(!value)return;
    const selection=nextDevelopmentFeedback(feedbackSelection.current,value)!;
    feedbackSelection.current=selection;
    setTab(selection.tab);
  }
  function chooseFeedback(name:string){
    if(feedbackSelection.current)feedbackSelection.current={...feedbackSelection.current,tab:name,manual:true};
    setTab(name);
  }
  const [baselineRevisionId, setBaselineRevisionId] = useState<string>();
  const [historyCode,setHistoryCode]=useState<{taskId:string;runId:string;sql?:string}>();
  const historyCodeRegion=useRef<HTMLElement>(null);
  const selectedHistoryCode=historyCode?.taskId===task?.id&&historyCode?.runId===run?.id?historyCode:undefined;
  const historyExplanation=selectedHistoryCode&&task?.attempts.find(item=>item.runId===selectedHistoryCode.runId)?.explanation;
  useEffect(()=>{if(selectedHistoryCode)historyCodeRegion.current?.focus();},[selectedHistoryCode]);
  const [automatic, setAutomatic] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [retryConsent, setRetryConsent] = useState(false);
  const initialDerivation=typeof window==="undefined"?{status:"ABSENT" as const}:contextDerivationFromLocation(window.location.href);
  const [derivationActive,setDerivationActive]=useState(initialDerivation.status!=="ABSENT");
  const [derivationDraft,setDerivationDraft]=useState<ContextDerivationDraft|undefined>(()=>initialDerivation.status==="VALID"?initialDerivation.draft:undefined);
  const [derivationSource,setDerivationSource]=useState<VerifiedDerivationSource>();
  const [derivationState,setDerivationState]=useState<"LOADING"|"READY"|"ERROR">(initialDerivation.status==="INVALID"?"ERROR":"LOADING");
  const [derivationError,setDerivationError]=useState(initialDerivation.status==="INVALID"?initialDerivation.error:"");
  const derivationRef=useRef(derivationDraft),derivationSourceRef=useRef(derivationSource),derivationActiveRef=useRef(derivationActive);
  derivationRef.current=derivationDraft;derivationSourceRef.current=derivationSource;derivationActiveRef.current=derivationActive;
  const derivationAutomaticMessage=useRef<string|undefined>(undefined),messageRef=useRef(message);messageRef.current=message;
  const initialManual=typeof window==="undefined"?undefined:manualRunRecovery(window.location.href);
  const [manualUnconfirmed, setManualUnconfirmed] = useState(()=>Boolean(initialManual?.requestKey)), [originTaskId, setOriginTaskId] = useState<string>();
  const [manualDeliveryOpen, setManualDeliveryOpen] = useState(false);
  const [pendingSaveKey, setPendingSaveKey] = useState<string|undefined>(()=>typeof window==="undefined"?undefined:manualSaveRequest(window.location.href));
  const [fundTakeoverRunId, setFundTakeoverRunId] = useState<string>();
  const [saveNotFound, setSaveNotFound] = useState(false);
  const revisionRequest = useRef<{key:string;sql:string;contextId:string;originAgentTaskId?:string;fundTakeover?:FundTakeoverSource} | undefined>(undefined);
  const confirmedManualRevision = useRef<SavedRevision | undefined>(undefined);
  const [backgroundConsent,setBackgroundConsent]=useState(true);
  const [prepareFilesTask,setPrepareFilesTask]=useState<string>();
  const [rehearseFilesTask,setRehearseFilesTask]=useState<string>();
  const [derivationRehearsal,setDerivationRehearsal]=useState(false);
  const pendingBackground = useRef(new Set<string>());
  const [historyState,setHistoryState]=useState<"loading"|"loaded"|"deferred"|"error">("loading"),[historyError,setHistoryError]=useState("");
  const historyFlight=useRef<Promise<void>|undefined>(undefined),startupStarted=useRef(false);
  const restoredManual=useRef<string|undefined>(undefined),draftRef=useRef(draft);draftRef.current=draft;
  const epoch = useRef(0), selectedId = useRef<string | undefined>(undefined);
  const taskRead = useRef<{ epoch: number } | undefined>(undefined);
  const [taskReadFailure, setTaskReadFailure] = useState<{ id: string; message: string }>();
  const alive = useRef(true), manualRequest = useRef<{ revisionId: string; key: string } | undefined>(initialManual?.revisionId&&initialManual.requestKey?{revisionId:initialManual.revisionId,key:initialManual.requestKey}:undefined);
  const [pendingAgentKey,setPendingAgentKey]=useState<string|undefined>(()=>typeof window==="undefined"?undefined:agentSubmissionRequest(window.location.href));
  const scopeEditable=mayEditScopedTask(taskOnly,targetTaskId,task?.id,originTaskId);
  const canWrite=originalCanWrite&&!readOnly&&!publicationTarget&&!pendingAgentKey&&scopeEditable;
  const submission=useRef<ReturnType<typeof createAgentSubmission<Task>>|undefined>(undefined);
  function submissionController(){
    if(!submission.current||submission.current.snapshot().closed)submission.current=createAgentSubmission<Task>({api,initialKey:agentSubmissionRequest(location.href),onPending:key=>{
      setPendingAgentKey(key);if(key)history.replaceState(null,"",derivationActiveRef.current&&derivationRef.current?contextDerivationLocation(location.href,derivationRef.current,key):agentSubmissionLocation(location.href,key));
    }});
    return submission.current;
  }
  const fundTask = Boolean(task?.fundPreparation);
  const fundScope = fundTask || fundContexts.some(item => item.id === contextId);
  const cloudFundScope = fundPilotAvailable || (fundTask && runtimeMode === "PUBLIC_INVITATION");
  const context = (fundScope ? fundContexts : contexts).find(c => c.id === contextId), dirty = draft !== baseline;
  const scopedLabels=context?.outputContract?context.validationFamily?.metricLabels:context?.validationFamily?.id==="securities-stock-cash-five-fixtures-v1"?context.validationFamily.metricLabels:undefined;
  const resultLabel=(field:string)=>context?.outputContract?context.outputContract.fields.find(f=>f.name===field)?.label??field:scopedLabels?.[field]
    ? scopedLabels[field]+(["holding_market_value","available_cash","total_assets"].includes(field)?"（元）":"")
    :resultFieldLabels[field]??field;
  const localManualDelivery = runtimeMode === "LOCAL_DEVELOPMENT" && !privatePreview;
  const frozenInput = task?.syncInput ?? run?.syncInput ?? (!task && baselineRevisionId ? confirmedManualRevision.current?.syncInput : undefined);
  const frozenDelivery=frozenDeliveryMode({task,run,revisionId:baselineRevisionId});
  let syncSchema:SyncSqlOutputSchema|undefined;
  const hasSyncSchema = Boolean(frozenInput && run?.syncOutputSchema !== undefined);
  if (hasSyncSchema && run?.revisionId && run.revisionHash && frozenInput) {
    try {
      syncSchema = checkedSyncSqlOutputSchema(run.syncOutputSchema,{
        runId:run.id, revisionId:run.revisionId, revisionHash:run.revisionHash, snapshotHash:frozenInput.snapshotHash,
        syncRunId:frozenInput.runId, metadataVersionId:frozenInput.metadataVersionId, sourceRevisionId:frozenInput.sourceRevisionId,
      });
    } catch { /* Keep the current SQL and results if the optional details do not match. */ }
  }
  const schemaBlocksDelivery = hasSyncSchema && syncSchema?.status !== "MATCHED";
  const displayedRunStatus = schemaBlocksDelivery
    ? syncSchema?.status === "MISMATCH" ? "输出结构不符合约定" : "输出结构未确认"
    : run && (stageText[run.status] ?? run.status);
  const maySelectSync = localManualDelivery && originalCanWrite && !readOnly && !publicationTarget && !taskOnly && !derivationActive &&
    contextId === "holdings-t1" && !task && !baselineRevisionId;
  const selectedSync = maySelectSync ? syncOffer?.selection : undefined;
  const syncSelectionPending = maySelectSync && syncRequested && !selectedSync;
  function useRegisteredPositions(){
    syncChoiceSequence.current++;
    setSyncRequested(false);setSyncOffer(undefined);setSyncOfferState("");
  }
  useEffect(()=>{if(!maySelectSync)useRegisteredPositions();},[maySelectSync]);
  const syncOfferError = (cause: unknown) =>
    syncLandingEvidenceMessage((cause as { code?: unknown } | undefined)?.code) ??
    (cause instanceof Error ? cause.message : "同步持仓批次尚未确认。");
  async function selectLatestSync(){
    const token=epoch.current;
    const sequence=++syncChoiceSequence.current;
    setSyncRequested(true);
    setSyncOffer(undefined);setSyncOfferState("正在核对最近提交的持仓批次…");
    try{
      const offer=await readSyncedPositions({request:path=>api<unknown>(path)});
      if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current){setSyncOffer(offer);setSyncOfferState("");}
    }catch(cause){
      if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current)setSyncOfferState(syncOfferError(cause));
    }
  }
  async function selectArchivedSync(candidate:SyncSqlArchiveCandidate){
    const token=epoch.current,sequence=++syncChoiceSequence.current;
    setSyncRequested(true);setSyncOffer(undefined);setSyncOfferState('正在核对原持仓批次…');
    try{const offer=await readArchivedSyncedPositions({request:path=>api(path)},candidate);
      if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current){setSyncOffer(offer);setSyncOfferState('原批次已核对。提交开发时将再次核对并冻结。');}}
    catch(cause){if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current)setSyncOfferState(syncOfferError(cause));}
  }
  async function selectMaterializedSync(candidate:MaterializedSyncSqlCandidate){
    const token=epoch.current,sequence=++syncChoiceSequence.current;setSyncRequested(true);setSyncOffer(undefined);setSyncOfferState('正在核对完整目标快照…');
    try{const offer=await readMaterializedSyncedPositions({request:path=>api(path)},candidate);if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current){setSyncOffer(offer);setSyncOfferState('完整目标快照已核对。提交时再次核对并冻结，不使用原始事件或当前表替代。');}}
    catch(cause){if(alive.current&&epoch.current===token&&sequence===syncChoiceSequence.current)setSyncOfferState(syncOfferError(cause));}
  }
  const runPending = Boolean(run && !terminal(run.status));
  const working = automatic || busy, durable = task?.executionMode === "DURABLE_SQL_AGENT_V1";
  const showEditor = Boolean(task || draft || baselineRevisionId || originalCanWrite && !readOnly);
  const displayedTask = task && automatic && modelObservation && observesModelStart(task,modelObservation) ? modelObservation : task;
  useEffect(() => {
    if (!automatic || !task || task.executionMode !== "DURABLE_SQL_AGENT_V1" ||
        task.stage !== "READY_FOR_MODEL" || task.background?.status === "ACTIVE") return;
    const original = task;
    const token = epoch.current;
    let stopped = false, reads = 0, timer:ReturnType<typeof setTimeout>;
    const watching = () => !stopped && token === epoch.current;
    async function readOriginal() {
      if (!watching()) return;
      reads++;
      try {
        const current = checkedAgentTask<Task>(await api<unknown>(`/agent/tasks/${original.id}`),original.id);
        if (watching() && observesModelStart(original,current)) {
          setModelObservation(current);
          return;
        }
      } catch {
        // The result of the original advance request still owns task state.
      }
      if (watching() && reads < 3) timer = setTimeout(readOriginal,4000);
    }
    timer = setTimeout(readOriginal,1200);
    return () => { stopped = true; clearTimeout(timer); };
  },[api,automatic,task]);
  const takeoverEligible = Boolean(fundTask && localManualDelivery && canWrite && !derivationActive &&
    task?.status === "FAILED" && run && ["FAILED", "VALIDATION_FAILED"].includes(run.status) &&
    task.runId === run.id && task.revisionId === run.revisionId && baselineRevisionId === run.revisionId && run.revisionHash && baseline.trim());
  const takeoverEditing = takeoverEligible && fundTakeoverRunId === run?.id;
  const savedFundTakeover = !task && baselineRevisionId ? confirmedManualRevision.current?.manualProvenance?.fundTakeover : undefined;
  const recoveringFundSave = Boolean(pendingSaveKey && new URLSearchParams(location.search).get("fund_takeover_save") === "1");
  const contextLocked=developmentContextLocked({readOnly,publicationOnly:Boolean(publicationTarget),taskOnly,working,hasTask:Boolean(task)||sourceReturnActive,hasSavedRevision:Boolean(baselineRevisionId||initialManual?.revisionId),pendingSubmission:Boolean(pendingAgentKey||pendingSaveKey||manualUnconfirmed),runPending});
  const submissionAccess=useRef({canWrite,ready,taskOnly});submissionAccess.current={canWrite,ready,taskOnly};
  const unknown = task?.stage === "MODEL_OUTCOME_UNKNOWN";
  const modelNotSent = task?.stage === "MODEL_NOT_SENT";
  const clarificationReason=task?.stage==='REQUIREMENT_CLARIFICATION_REQUIRED'?clarificationReplyReason(task):undefined;
  const backgroundUnconfirmed = Boolean(task && pendingBackground.current.has(task.id));
  const resumeInput = task ? {task,canWrite,working,dirty,
    pendingResult:manualUnconfirmed||Boolean(pendingSaveKey)||Boolean(pendingAgentKey)||backgroundUnconfirmed,retryConsent} : undefined;
  const resumeReason = resumeInput ? agentResumeDecision(resumeInput).reason : undefined;
  const filesPending = task?.status==="SUCCEEDED" && task.background?.prepareFiles===true &&
    (!task.background.preparedDelivery||task.background.rehearseFiles===true&&
      (!task.background.rehearsalDispatch||task.background.rehearsalDispatch.state==="DELIVERY_UNKNOWN"));
  const backgroundResumeInput = resumeInput && {...resumeInput,filesOnly:filesPending};
  const backgroundResumeReason = backgroundResumeInput ? agentResumeDecision(backgroundResumeInput).reason : undefined;
  const backgroundAction = task && backgroundAvailable && canWrite && agentBackgroundAction(task);
  const backgroundDisabled = Boolean(resumeReason || !ready || runPending);
  const backgroundLabel = task?.background && agentBackgroundLabel(task.background);
  const repairInput = {taskOnly,taskStatus:task?.status,ready,canWrite,working,dirty,
    pendingResult:manualUnconfirmed||Boolean(pendingSaveKey)||Boolean(pendingAgentKey)||runPending,
    hasContext:Boolean(context),baselineRevisionId,run};
  const derivationAccess={canWrite:originalCanWrite,readOnly,taskOnly,sourceLocked:sourceReturnActive,publicationOnly:Boolean(publicationTarget),working,
    pending:manualUnconfirmed||Boolean(pendingSaveKey)||Boolean(pendingAgentKey)||runPending,dirty};
  const derivationReference=fundTask?undefined:contextDerivationReference(task,run,baselineRevisionId);
  const derivedParent=task&&derivedParentCheckpoint(task.derivedFrom,task.id,task.contextId);
  const comparisonScopeVisible=!loading&&!working&&!dirty&&!taskReadFailure&&!returnSourceError&&!expectedSourceError&&
    runRead.state==="IDLE"&&(!taskOnly||task?.id===targetTaskId)&&(!publicationTarget||task?.id===publicationTarget.taskId);
  const derivationStartReason=contextDerivationAccessReason({...derivationAccess,unsentMessage:Boolean(message.trim())})||(!derivationReference?"请选择当前已成功核验的原生SQL Agent版本，人工版本与历史失败批次不适用。":"");
  const derivationSubmitReason=derivationRehearsal&&(!backgroundConsent||!backgroundFileRehearsalAvailable)
    ?"当前窗口未开放自动演练，可取消该选择后继续。"
    :derivationState!=="READY"?derivationError||"原冻结来源尚未核验，请等待或重新读取。":contextDerivationSubmitReason(derivationDraft,derivationSource,derivationAccess,ready,draft);
  function accept(current: Task) {
    setTask(current); setTasks(old => [current, ...old.filter(t => t.id !== current.id)]);
  }
  async function restoreDerivation(selection:ContextDerivationDraft){
    const token=++epoch.current,key=JSON.stringify(selection);setAutomatic(false);setBusy(true);setError("");
    setDerivationRehearsal(false);
    setDerivationActive(true);derivationActiveRef.current=true;setDerivationDraft(selection);derivationRef.current=selection;
    setDerivationSource(undefined);derivationSourceRef.current=undefined;setDerivationState("LOADING");setDerivationError("");
    selectedId.current=undefined;setTask(undefined);setRun(undefined);setDraft("");setBaseline("");setBaselineRevisionId(undefined);setDiff(false);setContextId(selection.targetContextId);
    const current=()=>alive.current&&epoch.current===token&&JSON.stringify(derivationRef.current)===key;
    try{
      if(sourceReturnActive||taskOnly||publicationTarget)throw Error("当前只读返程或限定窗口不允许新口径草稿；请返回原任务查看，未创建任务。");
      const source=await readContextDerivationSource(selection,<T,>(path:string)=>api<T>(path));
      if(!current())return false;
      setDerivationSource(source);derivationSourceRef.current=source;setDerivationState("READY");
      setDraft(source.sql);setBaseline(source.sql);setBaselineRevisionId(source.source.revisionId);
      const suggested="请基于原已验证SQL，按选定的新口径改写并重新验证。";
      if(!messageRef.current)derivationAutomaticMessage.current=suggested;
      setMessage(previous=>previous||suggested);
      setNotice("已只读恢复原SQL与成功证据；新需求文字不写入链接。选择不同口径并确认后，才会创建新任务。");return true;
    }catch(cause){if(current()){setDerivationState("ERROR");setDerivationError((cause as Error).message);}return false;}
    finally{if(current())setBusy(false);}
  }
  async function beginDerivation(){
    if(derivationStartReason||!derivationReference||!task){setNotice(derivationStartReason);return;}
    const selection={source:derivationReference,targetContextId:task.contextId};
    history.replaceState(null,"",contextDerivationLocation(location.href,selection));
    await restoreDerivation(selection);
  }
  function chooseDerivationTarget(targetContextId:string){
    if(!derivationDraft||derivationState!=="READY"||contextDerivationAccessReason(derivationAccess)||!contexts.some(context=>context.id===targetContextId))return;
    const selection={...derivationDraft,targetContextId};setDerivationDraft(selection);derivationRef.current=selection;setContextId(targetContextId);
    setDerivationRehearsal(false);
    history.replaceState(null,"",contextDerivationLocation(location.href,selection));
  }
  async function exitDerivation(){
    if(working||pendingAgentKey||manualUnconfirmed||pendingSaveKey){setNotice("原请求尚未确认，请先按原编号查询；不会丢弃待确认的提交。");return;}
    if(message.trim()&&!confirm("退出口径变更草稿？本页新需求文字不会保存；原成功任务不受影响。"))return;
    const sourceTask=derivationDraft?.source.taskId;
    epoch.current++;rememberSelection();setTask(undefined);setRun(undefined);setDraft("");setBaseline("");setBaselineRevisionId(undefined);setMessage("");
    if(sourceTask)await selectTask(sourceTask,false);
  }
  function loadHistory() {
    if(historyFlight.current)return historyFlight.current;
    const pending=loadHistoryOnce().catch(e=>{if(alive.current){setHistoryError((e as Error).message);setHistoryState("error");}}).finally(()=>{if(historyFlight.current===pending)historyFlight.current=undefined;});
    historyFlight.current=pending;return pending;
  }
  async function loadHistoryOnce() {
    setHistoryError("");setHistoryState("loading");
    if(pinnedEditor){
      if(editorSource&&(invitedSource===undefined||runtimeMode==='PUBLIC_INVITATION')&&(!taskOnly||targetTaskId===editorSource.taskId)&&!sourceReturnActive&&
        (!publicationTarget||publicationTarget.taskId===editorSource.taskId)){
        await selectTask(editorSource.taskId,false);
      }else setChatEditorError('会话链接不完整，或当前窗口无法查看这项开发任务。');
      if(alive.current)setHistoryState("deferred");
      return;
    }
    if(sourceReturnActive&&!expectedManualSource){
      if(expectedSourceError||!expectedSourceBinding||!validServiceSourceBinding(expectedSourceBinding)||expectedSourceBinding.sourceKind!=="AGENT"||
        !sourceBindingEnvironmentMatches(expectedSourceBinding,runtimeMode==="PUBLIC_INVITATION",runtimeMode)){
        setReturnSourceError(expectedSourceError??"返程来源或运行环境未确认，未采用当前任务的其他版本。");setHistoryState("deferred");return;
      }
      const linkedId=initialAgentTaskId(location.href);
      if(linkedId&&linkedId!==expectedSourceBinding.taskId){setReturnSourceError("返程任务编号与发布来源不一致，未采用其他任务。");setHistoryState("deferred");return;}
      await selectTask(expectedSourceBinding.taskId,false);if(alive.current)setHistoryState("deferred");return;
    }
    const deriving=contextDerivationFromLocation(location.href);
    if(deriving.status!=="ABSENT"){
      if(deriving.status==="INVALID"){setDerivationActive(true);setDerivationState("ERROR");setDerivationError(deriving.error);setHistoryState("deferred");return;}
      if(await restoreDerivation(deriving.draft))if(agentSubmissionRequest(location.href))await recoverAgentSubmission();
      if(alive.current)setHistoryState("deferred");return;
    }
    if(agentSubmissionRequest(location.href)){await recoverAgentSubmission();if(alive.current)setHistoryState("deferred");return;}
    const saveKey=manualSaveRequest(location.href);
    if (saveKey) { setPendingSaveKey(saveKey); await recoverSavedRevision(saveKey); if(alive.current)setHistoryState("deferred"); return; }
    const { revisionId, runId, requestKey, originTaskId: origin } = manualRunRecovery(location.href);
    if(expectedManualSource&&(!validServiceSourceBinding(expectedManualSource)||!sourceBindingEnvironmentMatches(expectedManualSource,runtimeMode==='PUBLIC_INVITATION',runtimeMode)||revisionId!==expectedManualSource.revisionId||runId!==expectedManualSource.runId||origin!==undefined||initialAgentTaskId(location.href))){setReturnSourceError('独立手工返程的原代码、运行或环境未确认，未采用其他版本。');setHistoryState('deferred');return;}
    const manualTarget=!selectedId.current&&revisionId&&/^[a-f0-9-]{36}$/.test(revisionId),manualKey=JSON.stringify([revisionId,runId,requestKey]);
    if (manualTarget && restoredManual.current!==manualKey && !dirty) {
      const recoveryEpoch=epoch.current,draftAtStart=draftRef.current;
      const saved = await api<SavedRevision>(`/revisions/${revisionId}`);
      const persistedOrigin=verifiedManualOrigin(saved,origin);
      const actual = runId ? await api<Run>(`/runs/${runId}`) : requestKey ? undefined : (await api<Run[]>("/runs")).find(r => r.revisionId === saved.id);
      if(expectedManualSource&&(saved.source!=='MANUAL'||saved.hash!==expectedManualSource.revisionHash||actual?.revisionHash!==expectedManualSource.revisionHash||actual.revisionId!==expectedManualSource.revisionId))throw Error('独立手工返程的保存字节与运行不一致，未采用其他版本');
      if (actual && actual.revisionId !== saved.id) throw new Error("运行与代码版本不匹配，请重新选择任务。");
      if (!alive.current || epoch.current!==recoveryEpoch || selectedId.current) return;
      if(draftRef.current!==draftAtStart){setHistoryState("deferred");setNotice("读取期间的编辑已保留；没有用已保存版本覆盖当前代码。");return;}
      setTask(undefined); setContextId(saved.contextId); setDraft(saved.sql); setBaseline(saved.sql); setBaselineRevisionId(saved.id); setRun(actual);
      confirmedManualRevision.current = saved;
      manualRequest.current = requestKey ? {revisionId:saved.id, key:requestKey} : undefined;
      setManualUnconfirmed(Boolean(requestKey)); setOriginTaskId(persistedOrigin);
      rememberManual(saved.id, actual?.id, requestKey, persistedOrigin);
      setNotice(requestKey ? "原提交结果未确认，恢复编号已保留；不会自动重跑，也不会用其他批次替代原请求。" : actual ? "已恢复手工保存的代码版本及其运行，没有重新提交。" : "已恢复保存的代码，尚未确认对应运行；没有自动重新提交。");
      setHistoryState("deferred");
      return;
    }
    const id=manualTarget?undefined:initialAgentTaskId(location.href);
    await loadHistoryAfterTarget<Task>({
      restoreTarget:id&&(!selectedId.current||(!task&&selectedId.current===id))?()=>selectTask(id,false):undefined,
      readHistory:()=>api<Task[]>("/agent/tasks"),isCurrent:()=>alive.current,
      acceptHistory:list=>{setTasks(old=>mergeTaskHistory(list,old.find(item=>item.id===selectedId.current)));setHistoryState("loaded");},
      onHistoryError:e=>{setHistoryError((e as Error).message);setHistoryState("error");},
    });
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++; submission.current?.close(); }; }, []);
  useEffect(() => {
    if (initialContextId && contextId === initialContextId && contexts.length && !contexts.some(item => item.id === contextId))
      setContextId(contexts[0].id);
  }, [initialContextId, contextId, availableContexts]);
  useEffect(() => {
    if (!readOnly && originalCanWrite && !publicationTarget) return;
    const previousEpoch = epoch.current++;
    setAutomatic(false);
    // A same-session permission recheck pauses writes but can finish the exact GET.
    if (taskRead.current?.epoch === previousEpoch) taskRead.current.epoch = epoch.current;
    else setBusy(false);
  }, [readOnly, originalCanWrite, publicationTarget?.taskId]);
  // The parent mounts this view only after identity/capabilities are confirmed.
  // Initialize its read/write epoch above before starting the first task read.
  // Context or worker readiness updates must not refetch the same task/history.
  useEffect(() => { if(startupStarted.current)return;startupStarted.current=true;void loadHistory(); }, []);
  useEffect(() => { onDirtyChange(dirty || Boolean(message.trim()) || manualUnconfirmed || Boolean(pendingSaveKey) || Boolean(pendingAgentKey) || fundDirty); }, [fundDirty, dirty, message, manualUnconfirmed, pendingSaveKey, pendingAgentKey, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(""), 9000); return () => clearTimeout(timer); }, [notice]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (fundDirty || dirty || message.trim() || manualUnconfirmed || pendingSaveKey || pendingAgentKey) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [fundDirty, dirty, message, manualUnconfirmed, pendingSaveKey,pendingAgentKey]);
  useEffect(() => { setManualDeliveryOpen(false); }, [run?.id, baselineRevisionId]);
  useEffect(() => { setRetryConsent(false); }, [task?.id, task?.stage]);
  useEffect(() => {
    if (!run || terminal(run.status) || automatic) return;
    let active = true, polling = false;
    const id = run.id, timer = setInterval(async () => {
      if (polling) return; polling = true;
      try { const next = await api<Run>(`/runs/${id}`); if (active) setRun(next); }
      catch (e) { if (active) setError((e as Error).message); }
      finally { polling = false; }
    }, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [run?.id, run?.status, automatic]);
  const rememberSelection = (id?: string, keepChatSource=false) => {
    selectedId.current = id;
    setTaskReadFailure(undefined);
    const url = clearContextDerivation(location.href);
    if(!keepChatSource)clearInvitedEditorSource(clearChatEditorSource(url));
    if (url.searchParams.get("task") !== id) clearAgentArchivePin(url);
    if (id) url.searchParams.set("task", id); else url.searchParams.delete("task");
    setDerivationActive(false);derivationActiveRef.current=false;setDerivationDraft(undefined);derivationRef.current=undefined;setDerivationRehearsal(false);
    setDerivationSource(undefined);derivationSourceRef.current=undefined;setDerivationError("");
    url.searchParams.delete("revision"); url.searchParams.delete("run");
    url.searchParams.delete("run_request"); url.searchParams.delete("origin_task");
    url.searchParams.delete("save_request"); url.searchParams.delete("fund_takeover_save"); setPendingSaveKey(undefined); revisionRequest.current=undefined;
    setFundTakeoverRunId(undefined); setSaveNotFound(false);
    url.searchParams.delete("agent_request");setPendingAgentKey(undefined);
    manualRequest.current = undefined; setManualUnconfirmed(false); setOriginTaskId(undefined);
    setManualDeliveryOpen(false);
    history.replaceState(null, "", url);
  };
  const rememberManual = (revisionId: string, runId?: string, requestKey?: string, origin?:string) => {
    selectedId.current = undefined;
    restoredManual.current=JSON.stringify([revisionId,runId,requestKey]);
    const url = clearInvitedEditorSource(clearChatEditorSource(manualRunLocation(location.href, {revisionId, runId, requestKey, originTaskId:expectedManualSource?undefined:origin})));
    history.replaceState(null, "", url);
  };
  async function selectTask(id: string, protectDraft = true, backgroundFailure?: string) {
    if(derivationActiveRef.current){setNotice("请先退出口径变更草稿；不会丢弃新需求或切换到其他来源。");return;}
    if(sourceReturnActive&&(expectedSourceError||!expectedSourceBinding||id!==expectedSourceBinding.taskId)){setReturnSourceError("此页只定位原发布来源；未切换到其他任务或最新代码。");return;}
    if (manualUnconfirmed || pendingSaveKey || pendingAgentKey) { setNotice("请先确认原提交、保存或运行请求，再切换任务；不会丢弃未确认请求。"); return; }
    const keepDraft = selectedId.current === id && dirty;
    if (protectDraft && dirty && !keepDraft && !confirm("当前代码有未保存修改，是否放弃修改并切换任务？")) return;
    const selection = { epoch: ++epoch.current };
    taskRead.current = selection;
    const isCurrent = () => alive.current && taskRead.current === selection && epoch.current === selection.epoch;
    setAutomatic(false); setBusy(true); setError(""); setRetryConsent(false); setTaskReadFailure(undefined);
    let readingRun = false;
    try {
      if(editorSource?.taskId===id){
        let storedSql:string, taskStatus:string,runStatus:string|undefined;
        if(chatSource){
          const proof=await readChatSqlDevelopment(api,chatSource.intentId,chatSource);
          storedSql=proof.sql;taskStatus=proof.taskStatus;runStatus=proof.runStatus;
        }else{
          const proof=await readInvitedSqlContext({request:path=>api(path)},{taskId:id,requestId:invitedSource?.requestId});
          if(proof.evidenceState==='UNCONFIRMED'||proof.contextId!==editorSource.contextId||!proof.revision||
            proof.revision.id!==editorSource.revisionId||proof.revision.hash!==editorSource.revisionHash||proof.run?.id!==editorSource.runId)
            throw Error('原对话查看的版本或批次已变化，请返回对话核对。');
          storedSql=proof.revision.sql;taskStatus=proof.taskStatus;runStatus=proof.run?.status;
        }
        if(!isCurrent())return;
        // Pending invited runs can reconcile a Worker on the ordinary run endpoint.
        // Show the checked SQL until a terminal saved result is available instead.
        const readRun=editorSource.runId&&(chatSource||terminal(runStatus));
        const [taskValue,runValue]=await Promise.all([api('/agent/tasks/'+id),readRun?api('/runs/'+editorSource.runId):undefined]);
        if(!isCurrent())return;
        const current=checkedAgentTask<Task>(taskValue,id);
        const actual=runValue===undefined?undefined:checkedAgentRun<Run>(runValue,{id,contextId:editorSource.contextId,revisionId:editorSource.revisionId,runId:editorSource.runId});
        const last=current.attempts.at(-1);
        if(current.contextId!==editorSource.contextId||current.revisionId!==editorSource.revisionId||current.sql!==storedSql||
          last?.revisionId!==editorSource.revisionId||last.runId!==editorSource.runId||
          (current.runId!==undefined&&current.runId!==editorSource.runId)||current.status!==taskStatus||
          actual&&(actual.agentTaskId!==id||actual.revisionHash!==editorSource.revisionHash||actual.status!==runStatus))
          throw Error('会话的代码版本与当前任务或运行回执不一致');
        rememberSelection(id,true);accept(current);setContextId(editorSource.contextId);
        if(!keepDraft){setDraft(storedSql);setDiff(false);}
        setBaseline(storedSql);setBaselineRevisionId(editorSource.revisionId);setRun(actual);
        setChatEditorError('');setChatEditorVerified(true);return;
      }
      const current = checkedAgentTask<Task>(await api<unknown>(`/agent/tasks/${id}`),id);
      if (!isCurrent()) return;
      if(expectedSourceBinding){
        if(!expectedSourceBinding.revisionId||!expectedSourceBinding.runId)throw Error("返程链接缺少原代码版本或运行编号，未采用最新版本。");
        const [saved,actual,sources]=await Promise.all([api<SavedRevision>(`/revisions/${expectedSourceBinding.revisionId}`),api<Run>(`/runs/${expectedSourceBinding.runId}`),api<unknown>(serviceSourcesPath(expectedSourceBinding))]);
        if(!isCurrent())return;
        if(!agentReturnSourceMatches(expectedSourceBinding,current,actual,saved,sources))throw Error("原任务的代码、运行或发布来源已变化，无法恢复此冻结版本；未展示最新版本冒充原证据。");
        rememberSelection(id);
        accept(current);setContextId(current.contextId);setDraft(saved.sql);setBaseline(saved.sql);setBaselineRevisionId(saved.id);setDiff(false);setRun(actual);setReturnSourceError("");
        setNotice("已核对原生 Agent、代码、运行和确切发布来源；当前返程只读，不创建人工版本或启动计算。");return;
      }
      rememberSelection(id);
      const checkingBackground = pendingBackground.current.delete(id);
      accept(current); setContextId(current.contextId);
      if (checkingBackground) {
        const grant = current.background;
        setNotice(grant ? `原任务后台状态已核对：${agentBackgroundLabel(grant)}。` :
          "尚未查到原任务的后台委托。" + (backgroundFailure ? ` ${backgroundFailure}` : " 请核对状态后再操作。"));
      }
      if (!keepDraft) { setDraft(current.sql ?? current.initialSql ?? ""); setBaseline(current.sql ?? current.initialSql ?? ""); setBaselineRevisionId(current.revisionId); setDiff(false); }
      setRun(undefined);readingRun=Boolean(current.runId);
      if(readingRun)setRunRead({state:"LOADING"});
      const actual = current.runId ? checkedAgentRun<Run>(await api<unknown>(`/runs/${current.runId}`),current) : undefined;
      if (!isCurrent() || selectedId.current !== id) return;
      setRun(actual);
      if (!checkingBackground) setNotice(keepDraft ? "服务端状态已刷新，未保存的编辑已保留；运行结果仍对应原代码版本。" : "已读取原任务及其保存记录。");
    } catch (e) {
      if (!isCurrent()) return;
      const message = e instanceof Error ? e.message : "暂时无法读取，请重试。";
      if(editorSource?.taskId===id){
        setChatEditorVerified(false);setChatEditorError(message);setRun(undefined);
      }else if (sourceReturnActive) {
        setReturnSourceError(message); setTask(undefined); setRun(undefined); setDraft(""); setBaseline(""); setBaselineRevisionId(undefined);
      } else if (readingRun) setRunRead({ state: "ERROR", message });
      else setTaskReadFailure({ id, message });
    } finally {
      if (isCurrent()) setBusy(false);
      if (taskRead.current === selection) taskRead.current = undefined;
    }
  }
  async function delegateSavedTask() {
    if (!task || !backgroundAction || backgroundDisabled) return;
    const id=task.id;
    const prepareFiles=backgroundAction==="ENABLE"&&prepareFilesTask===id;
    const rehearseFiles=prepareFiles&&rehearseFilesTask===id;
    setPrepareFilesTask(undefined);
    setRehearseFilesTask(undefined);
    await submitBackground(task,prepareFiles,rehearseFiles);
  }
  async function submitBackground({id,version}:Task,prepareFiles:boolean,rehearseFiles:boolean) {
    if(pendingBackground.current.has(id))return;
    const token=++epoch.current;
    pendingBackground.current.add(id);
    setBusy(true);setError("");setNotice("正在提交并核对原任务的后台委托…");
    let failure: string | undefined;
    try { await api(`/agent/tasks/${id}/background`, {expectedVersion:version,...(prepareFiles?{prepareFiles:true}:{}),
      ...(rehearseFiles?{rehearseFiles:true}:{})}); }
    catch (cause) { if (cause instanceof Error) failure = cause.message; }
    if (alive.current && epoch.current === token && selectedId.current === id) await selectTask(id,false,failure);
  }
  async function readAttemptRun(runId:string,revisionId:string|undefined,label:string,source=false,view?:string) {
    if(!task||working)return;
    if (takeoverEditing && dirty) { setNotice("请先保存人工修改，或撤销修改后再查看其他批次。"); return; }
    const token=epoch.current,taskId=task.id,context=task.contextId;
    const active=()=>alive.current&&epoch.current===token&&selectedId.current===taskId;
    setBusy(true);setError("");
    try {
      const actual=checkedAgentRun<Run>(await api<unknown>(`/runs/${runId}`),{...(source?{}:{id:taskId}),contextId:context,runId,revisionId});
      if(!active())return;
      let historical;
      if(actual.id!==task.runId){
        try {
          const revision=actual.revisionId?await api<unknown>(`/revisions/${actual.revisionId}`):undefined;
          const sql=await checkedHistoricalRunSql(revision,actual);
          historical={taskId,runId,sql};
        } catch {
          historical={taskId,runId};
        }
      }
      if(!active())return;
      setHistoryCode(historical);
      setRun(actual);
      chooseFeedback(view??(["FAILED","VALIDATION_FAILED"].includes(actual.status)?"校验":"日志"));
      setNotice(label+" 编辑器保留当前代码；结果以原批次所绑定版本为准，没有新增计算。");
    } catch(cause) {if(active())setError((cause as Error).message+" 已展示的原批次保持不变。");}
    finally {if(active())setBusy(false);}
  }
  function newTask() {
    if (readOnly || !originalCanWrite || publicationTarget || taskOnly || derivationActive) return;
    if (manualUnconfirmed || pendingSaveKey || pendingAgentKey) { setNotice("请先确认原提交、保存或运行请求，再新建任务。"); return; }
    if (dirty && !confirm("当前代码有未保存修改，是否放弃并新建任务？")) return;
    epoch.current++; setAutomatic(false); rememberSelection(); setTask(undefined); setRun(undefined);
    if (fundScope) setContextId(contexts[0]?.id ?? "holdings-t1");
    useRegisteredPositions();
    setDraft(""); setBaseline(""); setBaselineRevisionId(undefined); setMessage(""); setError(""); setNotice(""); setDiff(false);
  }
  async function drive(start: Task, confirmRetry = false, manualTakeover = false) {
    if (readOnly || !originalCanWrite) return;
    if (publicationTarget || !mayEditScopedTask(taskOnly,targetTaskId,start.id,undefined)) return;
    const token = ++epoch.current; setAutomatic(true); setError("");
    let current = start, currentRun = run, started = Date.now();
    let explicitNotSentRetry = manualTakeover && start.stage === "MODEL_NOT_SENT";
    try {
      for (let step = 0; step < 40 && token === epoch.current; step++) {
        if (Date.now() - started > 5 * 60 * 1000) { setNotice("本次自动推进已达5分钟上限；任务记录保留，可稍后继续。"); break; }
        if (agentTaskFinished(current.status)) break;
        if(current.background && !["ACTIVE","COMPLETED"].includes(current.background.status) && !manualTakeover){setNotice("云后台已暂停，检查点保留；请核对原因后明确选择人工继续。");break;}
        if (pauseModelRecovery(current.stage,{explicitNotSentRetry,confirmModelRetry:confirmRetry})) break;
        let advanceReadback = false;
        if (current.executionMode === "DURABLE_SQL_AGENT_V1") {
          if(current.background?.status==="ACTIVE"){
            if(current.background.delivery==="UNCONFIRMED"){setNotice("后台唤醒投递未确认；请刷新原任务后重试同一投递，不重新提交需求。");break;}
            if(Date.now()>=current.background.expiresAt){setNotice("后台授权窗口已到期，任务检查点保留；停止后台后可人工接管。");break;}
            await pause(5000);if(token!==epoch.current)break;
            current=await api<Task>(`/agent/tasks/${current.id}`);
          }else if (current.stage === "MODEL_IN_FLIGHT" && Date.parse(current.recovery?.modelLeaseExpiresAt ?? "") > Date.now()) {
            await pause(5000); if (token !== epoch.current) break;
            current = await api<Task>(`/agent/tasks/${current.id}`);
          } else {
            explicitNotSentRetry = false;
            const original = current;
            const path = `/agent/tasks/${original.id}`;
            let value: unknown;
            try {
              value = await api(path + "/advance", { expectedVersion: original.version, ...(confirmRetry ? { confirmModelRetry: true } : {}) });
            } catch (error) {
              if (!alive.current || token !== epoch.current || !shouldReadAdvanceRecord(error)) throw error;
              value = await api(path);
              advanceReadback = true;
            }
            current = checkedAgentTask<Task>(value, original.id);
            if (current.contextId !== original.contextId || current.version < original.version)
              throw Error("回执与原任务版本或口径不一致，请刷新原任务。");
            confirmRetry = false;
          }
        } else { await pause(2000); if (token !== epoch.current) break; current = await api<Task>(`/agent/tasks/${current.id}`); }
        if (token !== epoch.current) break;
        accept(current);
        if (current.sql) { setDraft(current.sql); setBaseline(current.sql); setBaselineRevisionId(current.revisionId); }
        if (advanceReadback && (currentRun?.id !== current.runId || currentRun?.revisionId !== current.revisionId)) setRun(undefined);
        if (current.runId && (!advanceReadback || agentTaskFinished(current.status))) {
          const actual = checkedAgentRun<Run>(await api<unknown>(`/runs/${current.runId}`), current);
          if (token !== epoch.current) break;
          currentRun = actual;
          setRun(actual);
        }
        if (advanceReadback) {
          setNotice("已核对原任务状态。需要继续时，请先审阅当前保存记录。");
          break;
        }
        if (agentTaskFinished(current.status) || modelRecoveryNeedsAction(current.stage)) break;
        await pause(current.stage === "WAITING_FOR_RUN" ? 5000 : 800);
      }
    } catch (e) {
      if (token === epoch.current) { setError((e as Error).message + " 请先刷新任务确认状态，不要重复新建。"); }
    } finally { if (token === epoch.current) { setAutomatic(false); setRetryConsent(false); } }
  }
  async function acceptSubmissionReceipt(current:Task,key:string,token:number,continueOriginal:boolean){
    if(!alive.current||epoch.current!==token||agentSubmissionRequest(location.href)!==key)return;
    if(!agentTaskReceiptValid(current))throw Error("任务回执不完整或语言不匹配，保留原提交编号");
    const originalBody=submissionController().expectedBody();
    if(originalBody&&Boolean(originalBody.rehearseFiles)!==Boolean(current.rehearsalRequested))
      throw Error("回执中的原包演练选择与本次委托不一致，保留原提交编号。");
    const requestedSync:SyncSelection|undefined=submissionController().expectedBody()?.syncInput;
    if(requestedSync){let same=false;try{same=current.contextId==='holdings-t1'&&JSON.stringify(syncSqlSelectionFromBinding(current.syncInput))===JSON.stringify(requestedSync)&&/^[a-f0-9]{64}$/.test(current.syncInput?.snapshotHash??'');}catch{}if(!same)throw Error('任务回执与所选完整快照不一致，保留原提交编号');}
    if(!manualContinuationReceiptMatches(current,submissionController().expectedBody()))throw Error("手工续改回执与原保存版本、意图或来源不一致，原编号保留。");
    if(!assistedContinuationReceiptMatches(current,submissionController().expectedBody()))throw Error('续改回执与原父版本或人工辅助来源不一致，保留原请求编号。');
    if(!fundExecutionReceiptMatches(current,submissionController().expectedBody(),key))throw Error("基金开发回执与原准备不一致，保留原请求编号。");
    if(!comparisonRepairReceiptMatches(current,submissionController().expectedBody()))throw Error('对照修正回执未绑定原来源、证据或人工辅助归因，保留原提交编号。');
    if(!await verifiedClarificationReceipt(current,submissionController().expectedBody()))throw Error('澄清回执未绑定原问题、答复或输入，保留原请求编号。');
    if(!alive.current||epoch.current!==token||agentSubmissionRequest(location.href)!==key)return;
    if(derivationActiveRef.current&&(!derivationRef.current||!derivationSourceRef.current||!contextDerivationReceiptMatches(current,derivationRef.current,derivationSourceRef.current)))
      throw Error("新任务回执未绑定原成功版本与目标口径，保留提交编号；不会改用其他任务。");
    const derivedReceipt=derivationActiveRef.current,automaticMessage=derivationAutomaticMessage.current;
    // Parse before acknowledging: malformed child SQL must keep the original
    // request and derivation URL, never throw later inside a React updater.
    const derivedContent=derivedReceipt?contextDerivationReceiptContent(current,"",automaticMessage):undefined;
    submissionController().acknowledge(key);rememberSelection(current.id);accept(current);setContextId(current.contextId);setRun(undefined);setBaselineRevisionId(current.revisionId);
    const saved=current.sql??current.initialSql;
    if(saved!==undefined){setDraft(previous=>derivedContent?derivedContent.sql:!continueOriginal&&previous!==baseline?previous:saved);setBaseline(saved);}
    setMessage(previous=>previous.trim()===current.message.trim()||derivedReceipt&&automaticMessage!==undefined&&previous===automaticMessage?"":previous);
    derivationAutomaticMessage.current=undefined;
    if(continueOriginal&&!agentTaskFinished(current.status)){
      setBusy(false);
      if(current.rehearsalRequested&&current.background?.rehearseFiles!==true){
        setNotice("原任务已保存，后台演练委托尚待核对。先读回原任务，再确认如何继续。");
        return;
      }
      setNotice(current.background?.status==="ACTIVE"?"需求已保存并委托云端事件后台；发布仍须审阅。":"需求已保存，将按已确认口径生成代码并执行独立校验。");
      void drive(current);return;
    }
    if(current.runId){
      const actual=await api<Run>(`/runs/${current.runId}`);
      if(!alive.current||epoch.current!==token||selectedId.current!==current.id)return;
      setRun(actual);
    }
    setNotice(current.status==="INTERRUPTED"?"原任务与已有版本已找回，执行中断记录保留；不会自动重跑模型。":"已找回原任务及已有执行结果，未保存的编辑保留；查询没有重新发起模型或计算。需要推进时请审阅后点击继续任务。");
  }
  async function recoverAgentSubmission(retry=false){
    if(retry&&!originalCanWrite)return;
    const key=agentSubmissionRequest(location.href)??pendingAgentKey;if(!key)return;
    const token=++epoch.current;setAutomatic(false);setPendingAgentKey(key);setBusy(true);setError("");
    try{
      const controller=submissionController();
      const current=await (retry?controller.retry():controller.recover());
      await acceptSubmissionReceipt(current,key,token,false);
    }catch(cause){if(alive.current&&epoch.current===token)setError((cause as Error).message+(agentSubmissionRequest(location.href)?" 原提交编号保留，请用原账号继续查询；不会自动新建任务。":" 原任务已找回，执行结果读取尚未确认，请刷新原任务。"));}
    finally{if(alive.current&&epoch.current===token)setBusy(false);}
  }
  const fundExecutionBlocked = !ready || !canWrite || working || dirty || runPending || Boolean(message.trim()) ||
    manualUnconfirmed || Boolean(pendingSaveKey) || derivationActive;
  const fundBackgroundAvailable = Boolean(fundPilotAvailable && backgroundAvailable && backgroundFileRehearsalAvailable);
  async function startFundExecution(receipt: FundPreparationReceipt, rehearseInBackground: boolean) {
    if (fundExecutionBlocked || rehearseInBackground && (!fundBackgroundAvailable || receipt.scope!=="PRIVATE_CLOUD_TEST")) return;
    const token = ++epoch.current;
    setBusy(true);
    setError("");
    try {
      const created = await submissionController().submit(fundExecutionBody(receipt), receipt.requestId);
      if (created.fundPreparation?.inputDigest !== receipt.execution.inputDigest ||
          created.fundPreparation?.schemaDigest !== receipt.execution.schemaDigest ||
          created.fundPreparation?.assertionDigest !== receipt.execution.assertionDigest)
        throw Error("基金开发回执与已核对的输入或独立断言不一致。");
      await acceptSubmissionReceipt(created, receipt.requestId, token, !rehearseInBackground);
      if (rehearseInBackground && alive.current && epoch.current===token && selectedId.current===created.id &&
          agentBackgroundAction(created)==="ENABLE") await submitBackground(created,true,true);
    } catch (cause) {
      if (alive.current && epoch.current === token) setError((cause as Error).message + " 请先查询原请求，不另建任务。");
    } finally {
      if (alive.current && epoch.current === token) setBusy(false);
    }
  }
  async function send(overrideMessage?: string, expectedRepairSourceId?: string, repairComparison?: import('../../src/v2/repair-comparison-client.mjs').RepairComparisonBasis) {
    if (fundScope || frozenInput || syncSelectionPending) return;
    const requestMessage = (overrideMessage ?? message).trim();
    if(derivationActive){
      if(derivationSubmitReason||!derivationDraft||!derivationSource||expectedRepairSourceId){setNotice(derivationSubmitReason||"口径变更不能混用失败修正来源。");return;}
      const token=++epoch.current;setBusy(true);setError("");
      try{
        const body={...contextDerivationBody(derivationDraft,derivationSource,requestMessage),...(backgroundAvailable?{background:backgroundConsent}:{}),
          ...(derivationRehearsal?{rehearseFiles:true}:{})};
        const controller=submissionController(),created=await controller.submit(body),key=controller.snapshot().key;
        if(key)await acceptSubmissionReceipt(created,key,token,true);
      }catch(e){if(alive.current&&epoch.current===token)setError((e as Error).message+" 原来源与提交编号保留，不自动另建任务。");}
      finally{if(alive.current&&epoch.current===token)setBusy(false);}return;
    }
    if (taskOnly || !ready || !canWrite || working || manualUnconfirmed || pendingSaveKey || pendingAgentKey || runPending || requestMessage.length < 4 || !context) return;
    if(assistedChatReason){setNotice(assistedChatReason);return;}
    const repairSource = run && ["FAILED", "VALIDATION_FAILED"].includes(run.status) && !dirty && run.revisionId === baselineRevisionId ? run.id : undefined;
    if (expectedRepairSourceId && repairSource !== expectedRepairSourceId) { setNotice("失败批次或代码版本已变化，请重新确认当前核验记录；未新建任务。"); return; }
    if(repairComparison&&(repairComparison.sourceRunId!==repairSource||repairComparison.contextId!==contextId||repairComparison.binding.currentRevisionHash!==run?.revisionHash||dirty)){
      setNotice('对照来源或代码已变化，请重读原运行；未新建任务。');return;
    }
    const manualParent=!task&&confirmedManualRevision.current?.source==='MANUAL'&&!repairSource?confirmedManualRevision.current:undefined;
    if(manualParent&&(dirty||!run||run.status!=='SUCCEEDED'||run.revisionId!==manualParent.id||run.revisionId!==baselineRevisionId||!run.revisionHash)){setNotice('请先保存并完整核验当前手工版本；原代码和修改意图保留。');return;}
    const continuationParent=task?.sourceKind==='MANUAL'&&task.status==='SUCCEEDED'&&!repairSource?task:undefined;
    if(continuationParent&&(dirty||!run||run.id!==continuationParent.runId||run.revisionId!==continuationParent.revisionId||baselineRevisionId!==continuationParent.revisionId||!run.revisionHash||run.status!=='SUCCEEDED')){
      setNotice('续改须基于当前成功代码与运行；请先保存核验或恢复当前版本，原需求与草稿保留。');return;
    }
    const token=++epoch.current,submittedSql=draft,submittedContext=contextId,submittedParent=continuationParent?.id,submittedManual=manualParent?.id;
    setBusy(true); setError("");
    const body = { message: requestMessage, sql: repairComparison||continuationParent||manualParent?draft:draft.trim() || emptyAgentDraftSql, contextId, ...(selectedSync ? {syncInput:selectedSync} : backgroundAvailable?{background:backgroundConsent}:{}), ...(repairSource ? { sourceRunId: repairSource } : {}),...(repairComparison?{repairComparison:repairComparison.binding}:{}) };
    try {
      let continuation,manual;
      if(manualParent){
        const proof=await readManualContinuation({request:p=>api<unknown>(p)},{sourceRunId:run!.id,revisionId:manualParent.id,revisionHash:run!.revisionHash,contextId:submittedContext});
        if(!alive.current||epoch.current!==token||selectedId.current!==undefined||confirmedManualRevision.current?.id!==submittedManual||draftRef.current!==submittedSql||messageRef.current.trim()!==requestMessage||!submissionAccess.current.canWrite||!submissionAccess.current.ready||submissionAccess.current.taskOnly){if(alive.current&&epoch.current===token)setNotice("手工版本、意图或权限已变化，本次未提交；请按当前版本重新确认。");return;}
        manual=proof.binding;
      }
      if(continuationParent){
        const proof=await readAssistedContinuation({request:p=>api<unknown>(p)},{taskId:continuationParent.id,revisionId:baselineRevisionId,runId:run!.id,revisionHash:run!.revisionHash,contextId:submittedContext});
        if(!alive.current||epoch.current!==token||selectedId.current!==submittedParent||draftRef.current!==submittedSql||messageRef.current.trim()!==requestMessage||!submissionAccess.current.canWrite||!submissionAccess.current.ready||submissionAccess.current.taskOnly){
          if(alive.current&&epoch.current===token)setNotice('原输入、代码或权限已变化，本次未提交；请按当前版本重新确认。');return;
        }
        continuation=proof.binding;
      }
      const controller=submissionController(),created=await controller.submit({...body,...(continuation?{assistedContinuation:continuation}:{}),...(manual?{manualContinuation:manual}:{})}),key=controller.snapshot().key;
      if(key)await acceptSubmissionReceipt(created,key,token,true);
    } catch (e) {
      if(alive.current&&epoch.current===token){
        const code=(e as {code?:string}).code;
        const landingEvidenceMessage = syncLandingEvidenceMessage(code);
        if(selectedSync && (landingEvidenceMessage || code==="SYNC_SQL_INPUT_STALE" || code==="SYNC_SQL_INPUT_UNAVAILABLE" || code==="SYNC_SQL_INPUT_INVALID")){
          const controller=submissionController(),key=controller.snapshot().key;
          if(key) controller.acknowledge(key);
          rememberSelection();setSyncOffer(undefined);
          setSyncOfferState(landingEvidenceMessage ?? "同步批次未受理。请重新核对批次后提交，原需求已保留。");
          setError(landingEvidenceMessage ? "当前同步持仓未受理，原需求已保留。" : (e as Error).message);
        }else setError((e as Error).message+" 输入仍在本页，原编号已保留在恢复链接中，请先查询原任务。");
      }
    }
    finally { if(alive.current&&epoch.current===token)setBusy(false); }
  }
  async function answerClarification(){
    const parent=task,answer=message.trim(),question=(parent?.requirements as {interpretation?:{question?:string}}|undefined)?.interpretation?.question;
    if(!parent||parent.stage!=='REQUIREMENT_CLARIFICATION_REQUIRED'||clarificationReason||!question||taskOnly||readOnly||publicationTarget||derivationActive||!ready||!canWrite||working||dirty||runPending||!answer||answer.length>1000)return;
    const sourceSql=parent.sql??parent.initialSql;if(!sourceSql){setError('原任务未保存代码输入，请保留历史并新建完整需求；不会猜造原代码。');return;}
    const token=++epoch.current;setBusy(true);setError('');
    try{
      const source=await readSqlClarification({request:p=>api<unknown>(p)},
        {taskId:parent.id,contextId:parent.contextId,question,sql:sourceSql,syncSnapshotHash:parent.syncInput?.snapshotHash});
      if(!alive.current||epoch.current!==token||selectedId.current!==parent.id||messageRef.current.trim()!==answer||!submissionAccess.current.canWrite||!submissionAccess.current.ready||submissionAccess.current.taskOnly)return;
      const body={...sqlClarificationBody(source,answer),...(backgroundAvailable?{background:backgroundConsent}:{})};
      const controller=submissionController(),created=await controller.submit(body),key=controller.snapshot().key;
      if(key)await acceptSubmissionReceipt(created,key,token,true);
    }catch(cause){if(alive.current&&epoch.current===token)setError((cause as Error).message+' 原需求与回答保留，先按原编号查询，不自动重提。');}
    finally{if(alive.current&&epoch.current===token)setBusy(false);}
  }
  async function stop() {
    epoch.current++; setAutomatic(false); setBusy(true); setError(""); setNotice("停止请求已发送；当前调用返回前不会继续发起下一步骤。");
    try { if (task) {
      const stopped = await api<Task>(`/agent/tasks/${task.id}/cancel`, {}); accept(stopped);
      if (stopped.sql && !dirty) { setDraft(stopped.sql); setBaseline(stopped.sql); setBaselineRevisionId(stopped.revisionId); }
      setNotice(stopped.status === "CANCELLED" ? "委托已停止，代码和历史批次保留。" : "任务已结束，停止请求没有撤销已完成的结果。");
    } }
    catch (e) { setError((e as Error).message + " 停止结果未确认，请刷新任务。"); }
    finally { setBusy(false); }
  }
  async function runDraft() {
    if (derivationActive || !draft.trim() || !canWrite || working || runPending || manualUnconfirmed || pendingSaveKey || pendingAgentKey || (fundTask && !takeoverEditing) || maySelectSync && syncRequested) return;
    const submittedSql = draft, saveEpoch = epoch.current;
    const source = takeoverEditing ? run && {runId:run.id,revisionId:run.revisionId!,revisionHash:run.revisionHash!} : savedFundTakeover;
    const fundTakeover = source && {runId:source.runId,revisionId:source.revisionId,revisionHash:source.revisionHash};
    setBusy(true); setError("");
    try {
      let revision: SavedRevision;
      if (!task && !dirty && mayReuseManualRevision(confirmedManualRevision.current, {id:baselineRevisionId,sql:baseline,contextId,originAgentTaskId:originTaskId})) revision=confirmedManualRevision.current!;
      else {
        const key=crypto.randomUUID(), origin=task?.id ?? originTaskId;
        revisionRequest.current={key,sql:draft,contextId,originAgentTaskId:origin,fundTakeover};
        setSaveNotFound(false);
        setPendingSaveKey(key);
        history.replaceState(null,"",clearInvitedEditorSource(clearChatEditorSource(manualSaveLocation(location.href,key,origin,Boolean(fundTakeover)))));
        revision=await api<SavedRevision>("/revisions",{sql:draft,contextId,...(origin ? {originAgentTaskId:origin} : {}),...(fundTakeover ? {fundTakeover} : {})},{idempotencyKey:key});
        if (fundTakeover) {
          verifiedManualOrigin(revision,origin);
          confirmFundTakeoverReceipt(revision,fundTakeover);
        }
        setPendingSaveKey(undefined); revisionRequest.current=undefined;
      }
      if (!alive.current || epoch.current !== saveEpoch) return;
      acknowledgedManualDraft(submittedSql, submittedSql, revision.sql);
      setDraft(current => acknowledgedManualDraft(current, submittedSql, revision.sql));
      confirmedManualRevision.current = revision;
      const origin = task?.id ?? originTaskId;
      setOriginTaskId(origin); setBaseline(revision.sql); setBaselineRevisionId(revision.id); setTask(undefined); setRun(undefined);
      if (manualRequest.current?.revisionId !== revision.id) manualRequest.current = { revisionId: revision.id, key: crypto.randomUUID() };
      rememberManual(revision.id, undefined, manualRequest.current.key, origin); setManualUnconfirmed(true);
      const actual = await api<Run>("/runs", { revisionId: revision.id }, { idempotencyKey: manualRequest.current.key });
      if (!alive.current) return;
      if (actual.revisionId !== revision.id) throw new Error("返回批次与保存版本不一致，保留原提交编号");
      manualRequest.current = undefined; setManualUnconfirmed(false); rememberManual(revision.id, actual.id, undefined, origin);
      setRun(actual); setNotice("人工修改已另存版本并提交Spark；不会改写原Agent任务的验证结论。");
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function resumeManualRun() {
    const pending = manualRequest.current;
    if (!pending || !canWrite || working) return;
    const recoveryEpoch=++epoch.current,draftAtStart=draftRef.current;
    const hadConfirmedVersion=confirmedManualRevision.current?.id===pending.revisionId;
    const current=()=>alive.current&&epoch.current===recoveryEpoch&&manualRequest.current?.revisionId===pending.revisionId&&manualRequest.current?.key===pending.key;
    setBusy(true); setError("");
    try {
      const restored=await recoverManualRun(pending,{
        href:location.href,isCurrent:current,
        readRevision:id=>api<SavedRevision>(`/revisions/${id}`),
        submitRun:(revisionId,key)=>api<Run>("/runs",{revisionId},{idempotencyKey:key}),
        acceptRevision:(saved,origin)=>{
          confirmedManualRevision.current=saved;
          setTask(undefined);setContextId(saved.contextId);setBaseline(saved.sql);setBaselineRevisionId(saved.id);setOriginTaskId(origin);
          setDraft(value=>!hadConfirmedVersion&&!value&&value===draftAtStart?saved.sql:value);
        },
      });
      if(!restored)return;
      setRun(restored.run); setManualUnconfirmed(false); manualRequest.current=undefined;
      rememberManual(pending.revisionId, restored.run.id,undefined,restored.originTaskId);
      setNotice("已按原提交编号确认批次；未保存的编辑保持不变，结果只属于原代码版本。");
    } catch(e) { if(current())setError((e as Error).message + " 原提交编号保留，不会生成新的重试编号。"); }
    finally { if(alive.current&&epoch.current===recoveryEpoch)setBusy(false); }
  }
  async function recoverSavedRevision(key = pendingSaveKey) {
    if (!key) return;
    setBusy(true); setError("");
    try {
      const result=await api<{status:string;revision?:SavedRevision}>(`/revisions/requests/${key}`);
      if (!alive.current || manualSaveRequest(location.href) !== key) return;
      if (result.status !== "SAVED" || !result.revision) { setSaveNotFound(true); setNotice("尚未查到原保存记录，保留编号与输入；可稍后再次查询。不会自动创建版本或执行。"); return; }
      const saved=result.revision, pending=revisionRequest.current;
      const origin=verifiedManualOrigin(saved,pending?.originAgentTaskId??manualRunRecovery(location.href).originTaskId);
      if (recoveringFundSave && !saved.manualProvenance?.fundTakeover) throw Error("原保存记录缺少基金接管来源。");
      confirmFundTakeoverReceipt(saved,pending?.fundTakeover);
      confirmedManualRevision.current = saved;
      setDraft(current => !current || current === pending?.sql ? saved.sql : current);
      setBaseline(saved.sql);setBaselineRevisionId(saved.id);setContextId(saved.contextId);setTask(undefined);setRun(undefined);
      setOriginTaskId(origin);rememberManual(saved.id,undefined,undefined,origin);
      setPendingSaveKey(undefined);revisionRequest.current=undefined;
      setNotice("原代码版本已找回，未保存修改仍保留。尚未提交运行；审阅后再点击保存并运行。");
    } catch(e) { if (alive.current) setError((e as Error).message + " 原保存编号保留，请重试查询，不必重复新建。"); }
    finally { if (alive.current) setBusy(false); }
  }
  async function retrySavedRevision() {
    const pending=revisionRequest.current ?? (pendingSaveKey && draft.trim() ? {key:pendingSaveKey,sql:draft,contextId,originAgentTaskId:manualRunRecovery(location.href).originTaskId} : undefined);
    if (!pending || !canWrite || working || (recoveringFundSave && !pending.fundTakeover)) return;
    revisionRequest.current=pending;
    setBusy(true);setError("");
    try {
      await api<SavedRevision>("/revisions",{sql:pending.sql,contextId:pending.contextId,...(pending.originAgentTaskId ? {originAgentTaskId:pending.originAgentTaskId} : {}),...(pending.fundTakeover ? {fundTakeover:pending.fundTakeover} : {})},{idempotencyKey:pending.key});
      await recoverSavedRevision(pending.key);
    } catch(e) { setError((e as Error).message + " 原内容与编号保留。不会用当前修改覆盖原请求。"); }
    finally { setBusy(false); }
  }
  const codeOriginal = dirty ? baseline : task?.initialSql ?? baseline;
  const manualDisclosure=manualSourceDisclosure(confirmedManualRevision.current,originTaskId);
  const manualSuccessReady=!task&&confirmedManualRevision.current?.source==='MANUAL'&&run?.status==='SUCCEEDED'&&run.revisionId===baselineRevisionId&&run.revisionId===confirmedManualRevision.current.id&&!dirty;
  const assistedChatReason=(task?.sourceKind==='MANUAL'||!task&&confirmedManualRevision.current?.source==='MANUAL')&&!derivationActive&&task?.status!=='SUCCEEDED'&&!manualSuccessReady&&
    !(run&&['FAILED','VALIDATION_FAILED'].includes(run.status)&&run.revisionId===baselineRevisionId&&!dirty)?'当前尚无可续改的成功辅助任务或可引用的失败批次；请先继续原任务，或在编辑器保存核验。新的修改意图保留，不会改作无来源的新任务。':'';
  const resultFields = run?.rows?.[0] ? Object.keys(run.rows[0]) : [];
  useEffect(()=>{
    if(!invitedChatLink||runtimeMode!=='PUBLIC_INVITATION')return;
    const selected=invitedTaskSelection(location.href);
    if(selected&&task?.id===selected.taskId&&run?.agentTaskId===task.id&&run.contextId===task.contextId&&
      task.runId===run.id&&task.revisionId&&baselineRevisionId===task.revisionId&&
      run.revisionId===task.revisionId&&run.revisionHash&&/^[a-f0-9]{64}$/.test(run.revisionHash)){
      const url=invitedEditorLocation(location.href,selected,{...selected,contextId:task.contextId,
        revisionId:task.revisionId,revisionHash:run.revisionHash,runId:run.id});
      url.hash='agent-chat';invitedChatLink.current=url.href;
    }
    return()=>{invitedChatLink.current=undefined;};
  },[invitedChatLink,runtimeMode,task,run,baselineRevisionId]);
  const chatIntent=chatSource?.intentId??invitedSource?.taskId;
  const backToChat=chatSource?'?module=agent-center&chat_intent='+chatSource.intentId+'#agent-chat':
    invitedSource?location.search+'#agent-chat':undefined;
  const returnChatControl=invitedSource&&onReturnToInvitedChat?
    <button className="button" disabled={working||dirty||Boolean(message.trim()||pendingSaveKey||pendingAgentKey)||fundDirty||manualUnconfirmed} onClick={onReturnToInvitedChat}>返回原对话</button>:
    backToChat&&<a className="button" href={backToChat}>返回原对话</a>;
  useEffect(()=>{
    if(!chatIntent||!chatEditorVerified)return;
    const frame=requestAnimationFrame(()=>document.getElementById('agent-code')?.scrollIntoView({block:'start'}));
    return ()=>cancelAnimationFrame(frame);
  },[chatIntent,chatEditorVerified]);
  if(pinnedEditor&&!chatEditorVerified)return <section className="agent-dev" aria-label="会话代码接管">
    <h2>打开会话中的 SQL 版本</h2>
    <p role={chatEditorError?'alert':'status'}>{chatEditorError||'正在核对原会话、任务与运行…'}</p>
    {chatEditorError&&editorSource&&<button className="button" onClick={()=>void loadHistory()}>重新核对原会话</button>}
    {returnChatControl}
  </section>;
  return <section className="agent-dev" aria-label="Agent 数据开发工作台">
    {editorSource&&<div className="agent-dev-notice" aria-label="会话接管来源"><span>原对话 · 版本 {editorSource.revisionId.slice(0,8)}{editorSource.runId&&<> · 批次 {editorSource.runId.slice(0,8)}</>}</span>
      {returnChatControl}</div>}
    <header className="agent-dev-heading">
      <div>
        <div className="eyebrow"><Bot size={14} /> AGENT DEVELOPMENT</div>
        <h1>把需求交给 Agent，<span>把结果握在手里。</span></h1>
        <p>{context?.name ?? "证券数据开发"} · {readOnly ? "查看已登记口径和保存的结果。" : "需求、代码与运行结果在同一页查看。"}</p>
      </div>
      <div className="agent-dev-heading-controls">
        {!derivationActive && <label className="agent-dev-context-picker">
          <span>业务口径与验证数据</span>
          <select aria-label="Agent 验证数据" disabled={contextLocked} value={contextId} onChange={event => {
            if (contextLocked) return;
            epoch.current++;useRegisteredPositions();
            setContextId(event.target.value);
            setRun(undefined);
            setBaselineRevisionId(undefined);
          }}>
            {(fundScope ? fundContexts : contexts).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          {baselineRevisionId && <small>{cloudFundScope ? "交易日已绑定当前开发版本。" : "当前口径绑定已保存版本；新建任务后可另选口径。"}</small>}
        </label>}
        <div className="agent-dev-header-actions">
          {(task || baselineRevisionId) && <a className="button" href="#agent-delivery">核验与交付</a>}
          {task?.status === "SUCCEEDED" && !cloudFundScope && <button className="button" title={derivationStartReason||"以当前成功版本创建新口径草稿，尚不执行"} disabled={Boolean(derivationStartReason)||derivationActive} onClick={()=>void beginDerivation()}>基于此版本变更口径</button>}
          {!cloudFundScope && <button className="button" disabled={derivationActive||taskOnly||!canWrite||working||Boolean(pendingAgentKey)} onClick={newTask}><Plus size={15} />新建任务</button>}
        </div>
      </div>
    </header>
    {sourceReturnActive&&<div className="agent-dev-notice" role={returnSourceError||expectedSourceError?"alert":"status"}><div><strong>{expectedManualSource?"精确发布返程 · 独立手工版本只读定位":"精确发布返程 · 原生 Agent 只读定位"}</strong><p>{returnSourceError||expectedSourceError||(task?"原任务、代码、运行和确切发布来源已核对，当前只读展示冻结来源。":"正在核对原任务、代码版本、运行与确切发布来源；未核对前不展示其他版本。")}</p><small>离开版本定位可查看当前任务；打开链接不会自动调用模型或计算。</small>{expectedSourceBinding?.taskId&&validServiceSourceBinding(expectedSourceBinding)&&<a className="button" href={currentAgentTaskLocation(typeof location==="undefined"?"http://localhost/v2/":location.href,expectedSourceBinding.taskId).href}>打开当前任务继续处理</a>}</div></div>}
    <div className="agent-dev-boundary"><span className="agent-dev-dot" />{publicationTarget||readOnly&&canPublish ? "受邀发布试点 · 开发只读" : readOnly ? "只读验收" : privatePreview ? "私有试用" : runtimeMode === "PUBLIC_INVITATION" ? "受邀云端验证" : runtimeMode === "LOCAL_DEVELOPMENT" ? "本机开发验证" : "环境待确认"} · 仅虚构证券数据与 Spark SQL。{publicationTarget||readOnly&&canPublish ? "本页仅查看原代码与核验记录；只有指定交付包可以在下方审阅后进入两个冻结样例批次，不新建任务或修改代码。" : readOnly ? "仅查看历史任务与已保存结果；本页不会推进任务或提交计算。" : taskOnly ? "先查看指定任务并审阅原检查点，再明确选择继续或恢复后台；打开页面与刷新不会启动计算。" : cloudFundScope ? "仅处理本次获准的基金需求。关闭后可按原编号读取已有检查点和结果。" : backgroundAvailable?"可委托云端事件后台；浏览器只展示进度，不负责触发计算。每个委托有时限、事件与模型预算，发布仍须人工审阅。":"本页打开时自动推进；离开后检查点保留，已提交计算可继续，返回后可恢复。不是永久云调度。"}</div>
    {taskOnly&&<div className="agent-dev-alert" role="status"><div><strong>仅续接指定任务</strong><p>保留原任务编号、业务口径、尝试次数与费用预留。不新建或派生任务，其他历史只读；人工编辑单独标记，不计为 Agent 自主完成。查看任务不会启动计算。</p></div>{targetTaskId&&<button className="button" disabled={working||Boolean(pendingAgentKey)} onClick={()=>void selectTask(targetTaskId)}>查看指定任务</button>}</div>}
    {loading ? <div className="agent-dev-notice" role="status"><LoaderCircle size={14} className="spin" />正在连接服务并读取项目上下文…</div> : !ready && !publicationTarget && <div className="agent-dev-alert">{readinessReason??"模型或执行环境尚未就绪；历史任务仍可查询。"}</div>}
    {!loading && ready && !originalCanWrite && !readOnly && <div className="agent-dev-alert">需要有数据开发权限的账号才能提交任务。<button className="button" onClick={onLogin}>登录 / 查看账号</button></div>}
    {error && <div className="agent-dev-alert error" role="alert">{error}<button onClick={() => setError("")} aria-label="关闭错误提示">×</button></div>}
    {taskReadFailure && <div className="agent-dev-alert error agent-dev-task-read-error" role="alert">
      <div><strong>任务 {taskReadFailure.id.slice(0,8)} 暂未读取</strong><p>{taskReadFailure.message}</p>
        {task && task.id !== taskReadFailure.id && <small>当前显示已读取的任务 {task.id.slice(0,8)}。</small>}</div>
      <button className="button" disabled={working} onClick={() => void selectTask(taskReadFailure.id)}>重新读取此任务</button>
    </div>}
    {notice && <div className="agent-dev-notice" role="status">{notice}</div>}
    {derivationActive&&<AgentContextDerivation draft={derivationDraft} source={derivationSource} state={derivationState} error={derivationError} reason={derivationSubmitReason} contexts={contexts}
      busy={working} pending={Boolean(pendingAgentKey)} locked={Boolean(contextDerivationAccessReason({...derivationAccess,working:false,pending:false,dirty:false}))}
      onTarget={chooseDerivationTarget} onRead={()=>{if(derivationDraft)void restoreDerivation(derivationDraft);}} onExit={()=>void exitDerivation()}/>}
    {pendingAgentKey&&<AgentSubmissionRecovery requestKey={pendingAgentKey} recoveryHref={(derivationActive&&derivationDraft?contextDerivationLocation(location.href,derivationDraft,pendingAgentKey):agentSubmissionLocation(location.href,pendingAgentKey)).href} canRetry={!taskOnly&&originalCanWrite&&Boolean(submission.current?.snapshot().canRetry)} busy={working} onRead={()=>void recoverAgentSubmission()} onRetry={()=>void recoverAgentSubmission(true)}/>}
    {pendingSaveKey && <div className="agent-dev-alert" role="alert"><div><strong>代码保存结果待确认</strong><p>查询当前账号的原保存编号只会读取记录。{recoveringFundSave && !revisionRequest.current ? "如暂未查到，可返回原失败任务重新编辑。" : "恢复链接不含代码。同编号不同内容会被拒绝。"}</p></div><div><button className="button" disabled={working} onClick={() => void recoverSavedRevision()}>查询原保存记录</button>
      {recoveringFundSave && !revisionRequest.current ? saveNotFound && initialManual?.originTaskId && <a className="button" href={`?module=agent-center&task=${initialManual.originTaskId}#agent-code`}>返回原失败任务</a> : <button className="button" disabled={!canWrite || working || (!revisionRequest.current && !draft.trim())} onClick={() => void retrySavedRevision()}>{revisionRequest.current ? "按原编号重试保存" : "按原编号保存填写内容"}</button>}
    </div></div>}
    {manualUnconfirmed && <div className="agent-dev-alert" role="alert"><div><strong>手工运行结果待确认</strong><p>原提交编号已保留在恢复链接中。按原编号重试，不创建新的重试编号；未保存代码不会被覆盖。</p></div><button className="button" disabled={!canWrite || working} onClick={() => void resumeManualRun()}>按原编号重试提交</button></div>}
    {(localManualDelivery || fundPilotAvailable) && !readOnly && !taskOnly && !publicationTarget && fundContexts.length > 0 &&
      <Suspense fallback={<p role="status">正在加载基金准备…</p>}>
        <FundAgentPreparation api={api} contexts={fundContexts} canWrite={originalCanWrite} onDirty={setFundDirty}
          onExecute={startFundExecution} backgroundRehearsalAvailable={fundBackgroundAvailable} executionDisabled={fundExecutionBlocked}
          executionNotice={!ready?readinessReason:dirty||message.trim()?"请先处理未保存的代码或需求。":undefined}
          executionRequestId={task?.fundPreparation?.requestId} />
      </Suspense>}
    <div className="agent-dev-grid">
      <aside className="agent-dev-history"><header><span><History size={15} />任务历史</span><button className="icon-button" aria-label="刷新任务历史" onClick={() => loadHistory().catch(e => setError(e.message))}><RefreshCw size={14} /></button></header>
        {historyState==="loading"&&<p className="agent-dev-empty" role="status">正在读取任务历史；当前任务会优先显示。</p>}
        {historyState==="error"&&<p className="agent-dev-error-text" role="alert">任务历史暂未加载：{historyError} 已读取的任务与编辑内容保留，可点击刷新重试。</p>}
        {historyState==="deferred"&&!tasks.length&&<p className="agent-dev-empty">已优先恢复原请求或代码；需要历史时可点击刷新。</p>}
        {historyState==="loaded"&&!tasks.length&&<p className="agent-dev-empty">还没有委托。<br />从一个明确的证券业务需求开始。</p>}
        {derivationActive&&<p className="agent-dev-empty">正在准备新口径草稿；退出后可切换任务历史。</p>}{tasks.map(t => <button disabled={derivationActive||working||Boolean(pendingAgentKey)} className={t.id === task?.id ? "selected" : ""} key={t.id} onClick={() => void selectTask(t.id)}><strong>{t.message}</strong><span>{stageText[t.stage ?? t.status] ?? t.status}</span><small>{t.id.slice(0,8)}</small></button>)}
      </aside>
      <section id="agent-requirement" className="agent-dev-dialogue"><header><Bot size={17} /><strong>开发助手</strong><span>需求与执行</span></header>
        <div className="agent-dev-conversation">
          {frozenInput && <div className="agent-dev-notice agent-dev-sync-input" role="status"><strong>原同步输入已冻结{syncSchema?.inputMetadata?.sourceType==="SERVER_MYSQL"&&" · MySQL 持仓"}</strong><p>批次 {frozenInput.runId.slice(0,8)} · 元数据 {frozenInput.metadataVersionId.slice(0,8)} · {frozenInput.rowCount} 行 · 快照 {frozenInput.snapshotHash.slice(0,12)}。账户与现金使用登记样例。</p>{frozenInput.kind!==undefined&&<p>来源为原归档 · 同步任务 {frozenInput.taskId.slice(0,8)} · 落地快照 {frozenInput.landingSnapshotHash.slice(0,12)}，不会随当前表变化。</p>}{frozenInput.kind===materializedSyncInputKind&&<p>目标 {frozenInput.targetTable} · {materializedModeLabels[frozenInput.mode]}。{frozenInput.mode==='INCREMENTAL_CHANGELOG'&&<>变更代号 {frozenInput.changeEpochId.slice(0,8)} · 控制摘要 {frozenInput.changeStateHash.slice(0,12)}。</>}{frozenInput.rowCount===0&&'此批持仓为空，登记账户与现金继续参与计算。'}</p>}</div>}
          <details className="agent-dev-context" open={!task}><summary>本次数据与业务口径 <ChevronDown size={14} /></summary>
            {derivationActive && <p>目标口径在上方变更草稿中选择；下方展示其已登记定义与数据结构。</p>}
            {context?.validationFamily&&<small>已登记口径 · {context.validationFamily.name} · V{context.validationFamily.definitionVersion}</small>}
            {maySelectSync && <div className="agent-dev-notice agent-dev-sync-input">
              <strong>{selectedSync?.kind===archivedSyncInputKind ? `已选择 ${syncOffer?.syncMode==="INCREMENTAL_UPSERT"?"MySQL 增量":syncOffer?.sourceType==="SERVER_MYSQL"?"MySQL 全量":"CSV 全量"}持仓快照` : selectedSync ? "已选择同步持仓" : syncRequested ? "同步持仓待确认" : "持仓输入 · 登记样例"}</strong>
              {selectedSync && <p>同步批次 {selectedSync.runId.slice(0,8)} · 元数据 {syncOffer?.metadataVersionId.slice(0,8)} · {syncOffer?.rowCount} 行。账户与现金使用登记样例。</p>}
              {selectedSync && syncOffer?.syncMode==="INCREMENTAL_UPSERT" && <p>整表快照内有 {syncOffer.retainedRows} 行来自已核对的原同步批次。</p>}
              {selectedSync && syncOffer?.verifiedCurrency==="CNY" && <p>币种逐行核验为 CNY。SQL 使用七个已登记的持仓字段。</p>}
              {selectedSync?.kind===archivedSyncInputKind&&syncOffer&&<details className="agent-sync-origin"><summary>查看批次来源</summary><dl>
                <div><dt>同步任务</dt><dd><code>{syncOffer.taskId}</code></dd></div>
                <div><dt>原同步运行</dt><dd><code>{selectedSync.runId}</code></dd></div>
                <div><dt>数据源版本</dt><dd><code>{syncOffer.sourceRevisionId}</code></dd></div>
                <div><dt>元数据版本</dt><dd><code>{syncOffer.metadataVersionId}</code></dd></div>
              </dl></details>}
              <div className="agent-dev-sync-input-actions">
                <button type="button" className="button" disabled={!canWrite||working||syncOfferState.startsWith("正在")} onClick={()=>void selectLatestSync()}>{selectedSync?"核对最新同步批次":"使用已核对的同步持仓"}</button>
                {syncRequested && <button type="button" className="button" disabled={working||Boolean(pendingAgentKey)||syncOfferState.startsWith("正在")} onClick={useRegisteredPositions}>改用登记样例</button>}
              </div>
              {syncOfferState && <p role="status">{syncOfferState}</p>}
              {selectedSync?.kind===materializedSyncInputKind&&<p>目标 {selectedSync.targetTable} · {materializedModeLabels[selectedSync.mode]}。{syncOffer?.rowCount===0?'此批持仓为空；登记账户与现金继续参与资产计算。':'使用完整物化状态，控制列不进入SQL持仓字段。'}</p>}
              <ArchivedSyncInputPicker api={api} disabled={!canWrite||working||Boolean(pendingAgentKey)} onChoose={candidate=>void selectArchivedSync(candidate)}/>
              <MaterializedSyncInputPicker api={api} disabled={!canWrite||working||Boolean(pendingAgentKey)} onChoose={candidate=>void selectMaterializedSync(candidate)}/>
            </div>}
            <p>{context?.definition ?? "正在加载数据上下文…"}</p><div className="agent-dev-tables">{context?.tables.map(t => <details key={t.name}><summary>{t.name} · {t.columns.length}字段</summary><dl>{t.columns.map(([name,type]) => <div key={name}><dt>{name}</dt><dd>{type}</dd></div>)}</dl></details>)}</div>
            <small>输出：{scopedLabels?(context?.outputContract?.fields.map(f=>f.name)??["client_id","holding_market_value","available_cash","total_assets","security_count"]).map(resultLabel).join("、"):"客户、持仓市值、可用现金、总资产、证券数量"}。其他指标请先补充并审阅口径，不默认纳入。</small>
          </details>
          {!task && <div className="agent-dev-intro"><h3>{derivationActive?"说明这次口径变化。":manualSuccessReady?"继续完善这份手工 SQL。":"先说清楚你想得到什么。"}</h3><p>{derivationActive?"确认前只保留本页草稿；新任务会从冻结SQL出发，按目标口径重新生成与验证。":manualSuccessReady?"当前手工版本和成功运行已保存。描述修改意图，Agent会创建独立版本、保留手工来源并重新核验；原代码与运行不变。":"我会引用当前表结构编写 SQL，交给 Spark 执行，并依据独立断言修正错误。代码和失败记录始终可见。"}</p>{!manualSuccessReady&&<AgentRequirementExample readOnly={readOnly||Boolean(publicationTarget)} disabled={taskOnly||derivationActive&&derivationState!=="READY"} scoped={Boolean(scopedLabels)} example={scopedLabels?`请按已选择的“${context?.name}”口径编写Spark SQL。${context?.definition}`:"请计算T+1客户资产，确保现金不重复累计、持仓按position_id去重，并包含只有现金的客户。"} onFill={setMessage}/>}</div>}
          {task && <><div className="agent-dev-message user"><small>你的需求 · {task.id.slice(0,8)}</small><p>{task.message}</p></div>
            <AgentRequirementUnderstanding task={task} dirty={dirty}/>
            {task.sourceKind==='MANUAL'&&<div className="agent-dev-notice agent-dev-assisted" role="status"><strong>人工辅助修正 · 独立开发结果</strong><p>工程师引用了历史开发依据。代码、运行与核验保留人工辅助来源，不计 Agent 自主完成。交付文件与演练使用下方人工辅助流程，须重新审阅确切版本。</p></div>}
            {task.manualContinuation&&<div className="agent-dev-notice agent-dev-assisted" role="status"><strong>基于手工成功版本修改</strong><p>手工版本 {task.manualContinuation.revisionId.slice(0,8)}、运行 {task.manualContinuation.runId.slice(0,8)}。原代码和结果保留；本次由Agent生成独立版本，继续记录人工来源并重新核验交付。</p></div>}
            {task.assistedContinuation&&<div className="agent-dev-notice agent-dev-assisted" role="status"><strong>基于成功版本续改 · 第{task.assistedContinuation.depth}次</strong><p>父任务 {task.assistedContinuation.taskId.slice(0,8)}，父版本 {task.assistedContinuation.revisionId.slice(0,8)}。原文件与批准保留，本任务需重新核验和交付；人工参考归因继续保留。</p><button className="button" disabled={working} onClick={()=>void selectTask(task.assistedContinuation!.taskId)}>查看父任务</button></div>}
            {derivedParent&&<div className="agent-dev-notice" role="status"><strong>已登记口径变更 · 独立新任务</strong><p>来自任务 {derivedParent.taskId.slice(0,8)}、版本 {derivedParent.revisionId.slice(0,8)}。原口径：{contexts.find(item=>item.id===derivedParent.contextId)?.name??derivedParent.contextId}；原任务及批准不变，新任务需重新核验、交付和审阅。</p>
              {comparisonScopeVisible&&!derivationReference&&<small>选中核验通过的新口径运行后，可查看两次运行的金额对照。</small>}
            </div>}
            {derivedParent&&comparisonScopeVisible&&derivationReference&&run?.validationContractId&&<Suspense fallback={null}>
              <DerivedAmountComparison key={JSON.stringify([readOnly,originalCanWrite,canPublish,taskOnly,targetTaskId,publicationTarget,sourceReturnActive])} api={api}
                parent={derivedParent} child={{taskId:task.id,revisionId:derivationReference.revisionId,revisionHash:derivationReference.revisionHash,
                  runId:derivationReference.runId,contextId:task.contextId,validationContractId:run.validationContractId}}/>
            </Suspense>}
            <div className="agent-dev-message assistant"><strong>{automatic ? <LoaderCircle size={15} className="spin" /> : <Bot size={15} />}{automatic && displayedTask?.stage === "READY_FOR_MODEL" ? "正在请求模型生成或修正…" : stageText[displayedTask?.stage ?? task.status] ?? task.status}</strong><p>{task.explanation || "需求已记录，将使用上方已确认的上下文和口径。"}</p>
              {durable && displayedTask && <AgentExecutionWait task={displayedTask} run={run}/>}
              {task.error && <p className="agent-dev-error-text">{task.error}</p>}
              {task.attempts.filter(a=>a.diagnostic).map(a=><p key={`diagnostic-${a.attempt}`} className="agent-dev-error-text">第{a.attempt}次安全诊断：{a.diagnostic!.code} · 阶段 {a.diagnostic!.phase}{a.diagnostic!.httpStatus?` · HTTP ${a.diagnostic!.httpStatus}`:""} · {a.diagnostic!.elapsedMs}ms。{a.diagnostic!.requestMayHaveBeenSent?"请求可能已发送，不能据此确认是否计费。":"失败发生在请求发送前；原预算预留仍保留。"}</p>)}
              {task.sourceRunId && <button className="button" disabled={working} onClick={()=>void readAttemptRun(task.sourceRunId!,undefined,"这里是本次修正引用的原始失败批次。",true)}>查看修正依据 · {task.sourceRunId.slice(0,8)}</button>}
              <ol className="agent-dev-attempts">{task.attempts.map(a => {
                const preExecution = preExecutionAttemptText[a.code ?? ""];
                const status = preExecution?.status ?? (a.status === "FAILED" ? "执行失败（记录保留）" : a.status === "GENERATED" ? "代码已生成" : stageText[a.status] ?? a.status);
                return <li key={a.attempt}>
                  <span>第{a.attempt}次</span><strong>{status}</strong>
                  {a.model && a.model !== "unconfirmed" && <small>{task.mode === "SYNTHETIC_MODEL" ? "模型替身" : `模型：${a.model}`}</small>}
                  {a.status === "NO_SQL_CHANGE"
                    ? a.sourceRunId && <button disabled={working} onClick={() => void readAttemptRun(a.sourceRunId!, undefined, "本次模型未修改代码，正在查看原失败批次。", true, "校验")}>查看原失败批次 · {a.sourceRunId.slice(0,8)}</button>
                    : a.runId && <button disabled={working} onClick={() => void readAttemptRun(a.runId!, a.revisionId, "正在查看这次尝试的记录。")}>查看第{a.attempt}次{preExecution?.action ?? "执行"} · {a.runId.slice(0,8)}</button>}
                </li>;
              })}</ol>
              <small>任务记录版本 {(displayedTask ?? task).version} · {task.mode==="SYNTHETIC_MODEL"?"测试用量":"预算占用"} {(displayedTask ?? task).usedTokens ?? 0} Token{task.mode==="SYNTHETIC_MODEL"?"":"（含未发送或未知结果的保留额度）"} · 结论仅对应当前代码版本</small>
              {task.developmentDrivers?.map(step => <p key={step.attempt}><small>
                第 {step.attempt} 次 · 模型触发 {driverLabel(step.modelTrigger)}
                {step.spark && <> · Spark 提交尝试 {step.spark.submissionTriggers.map(driverLabel).join("、")}</>}
              </small></p>)}
              {task.background&&<p role="status">云后台：{backgroundLabel} · 已处理 {task.background.consumedEvents}/{task.background.maxEvents} 个事件 · 截止 {new Date(task.background.expiresAt).toLocaleTimeString("zh-CN",{timeZone:"Asia/Shanghai"})}。{backgroundLabel==="已委托"?"可以关页，稍后返回同一任务查看结果。":""}{task.background.code&&` ${task.background.code}`}</p>}
            </div>
            <AgentModelRecovery stage={task.stage} consent={retryConsent} disabled={!canWrite||working} onConsent={setRetryConsent} />
            <div className="agent-dev-task-actions"><button className="button" disabled={busy} onClick={() => void selectTask(task.id, false)}><RefreshCw size={14} />{backgroundUnconfirmed ? "核对原后台委托" : durable ? "刷新原任务" : "刷新 / 恢复"}</button>
              {backgroundAction&&<button className="button primary" disabled={backgroundDisabled} onClick={()=>void delegateSavedTask()}>{backgroundAction==="REDRIVE"?"重新投递原唤醒":"委托后台继续"}</button>}
              {task.background?.status==="ACTIVE"&&<button className="button" disabled={!canWrite||busy||backgroundUnconfirmed} onClick={async()=>{epoch.current++;setAutomatic(false);setBusy(true);try{await api(`/agent/tasks/${task.id}/background/cancel`,{});setNotice("已停止后续后台推进；已提交步骤不会重复运行，待当前步骤确认后可人工接管。");await selectTask(task.id,false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}}><Square size={13}/>停止后台自动推进</button>}
              {task.background&&(["NEEDS_CONFIRMATION","EXPIRED","PAUSED","CANCELLED"].includes(task.background.status)||task.background.scopeBlocked||Date.now()>=task.background.expiresAt)&&(!agentTaskFinished(task.status)||filesPending)&&<button className="button primary" title={backgroundResumeReason} disabled={Boolean(backgroundResumeReason)} onClick={()=>backgroundResumeInput&&submitAgentResume(backgroundResumeInput,{explain:setNotice,submit:async confirmModelRetry=>{setBusy(true);try{await api(`/agent/tasks/${task.id}/background/resume`,{expectedVersion:task.version,confirmModelRetry});setRetryConsent(false);setNotice(filesPending?"已续接原交付，可按原编号查看文件与演练回执。":"已审阅并在当前窗口内恢复原任务云后台，最多15分钟；原次数与预算不清零，不自动发布。");await selectTask(task.id,false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}})}>{filesPending?"恢复原交付":modelNotSent?"修复后恢复后台":"审阅并恢复云后台"}</button>}
              {!agentTaskFinished(task.status) && <button className={backgroundAction ? "button" : "button primary"} title={resumeReason} disabled={Boolean(resumeReason)} onClick={()=>resumeInput&&submitAgentResume(resumeInput,{explain:setNotice,submit:confirmModelRetry=>drive(task,confirmModelRetry,true)})}><Play size={14} />{modelNotSent ? "修复后重试原任务" : unknown ? "确认重试" : task.background?.status==="ACTIVE"?"查看后台进度":"继续任务"}</button>}
              {!agentTaskFinished(task.status) && <button className="button" disabled={!canWrite || busy || backgroundUnconfirmed} onClick={() => void stop()}><Square size={13} />停止</button>}
            </div>
            {backgroundAction==="ENABLE"&&!backgroundDisabled&&<>
              <label className="agent-dev-consent">
                <input type="checkbox" checked={prepareFilesTask===task.id} onChange={e=>{
                  setPrepareFilesTask(e.target.checked?task.id:undefined);
                  if(!e.target.checked)setRehearseFilesTask(undefined);
                }}/>
                核验成功后准备同版调度与部署文件
              </label>
              {prepareFilesTask===task.id&&(backgroundFileRehearsalAvailable||rehearseFilesTask===task.id)&&
                <label className="agent-dev-consent">
                  <input type="checkbox" checked={rehearseFilesTask===task.id} onChange={e=>setRehearseFilesTask(e.target.checked?task.id:undefined)}/>
                  委托 Spark 演练原交付包一次，发布另行审阅
                </label>}
            </>}
            {task.background?.preparedDelivery&&<p role="status">交付包可查看 · {task.background.preparedDelivery.preparationTrigger==="SIGNED_BACKGROUND_EVENT"?"签名后台事件":"已存在的原交付"} · {task.background.preparedDelivery.deliveryId.slice(0,8)}</p>}
            {task.background?.rehearsalDispatch&&<p role="status">{task.background.rehearsalDispatch.state==="REVIEW_REQUIRED"?"原包演练须核对后确认。":
              task.background.rehearsalDispatch.state==="DELIVERY_UNKNOWN"?"原包演练投递待核对。":"原包演练已委托。可在交付记录查看同一批次。"} </p>}
            {backgroundUnconfirmed ? <p className="agent-dev-notice" role="status">{busy?"正在核对原任务的后台委托…":"后台委托结果待确认。请先核对原任务状态。"}</p> :
              !agentTaskFinished(task.status)&&resumeReason ? <p className="agent-dev-notice" role="status">{resumeReason}</p> :
              backgroundAction==="ENABLE"&&<p><small>沿当前已保存版本推进，最多 15 分钟、20 个事件。发布仍须审阅。</small></p>}
            {task.status === "SUCCEEDED" && <p className="agent-dev-success"><CheckCircle2 size={16} />{fundTask?(durable?'隔离 Spark 已通过登记基金口径的独立校验。':'本机 Spark 已通过登记基金口径的独立校验。'):context?.capabilities?.delivery===false?'代码已通过当前分布口径核验；可查看五场景结果。调度交付尚未开放。':frozenInput?'代码已通过冻结持仓与登记场景核验，可编辑后使用同一批次重跑。':task.sourceKind==='MANUAL'?'代码已通过当前开发核验。人工辅助归因保留，交付仍需独立审阅。':'代码已通过执行校验。继续查看下方核验报告，并准备调度与部署交付。'}</p>}
          </>}
        </div>
        {frozenInput && task?.stage!=='REQUIREMENT_CLARIFICATION_REQUIRED' ? <p className="agent-dev-notice">可在代码区修改并运行同一份冻结输入。需要重新委托 Agent 时，请新建任务并确认完整需求与同步批次。</p> : fundScope ? <p className="agent-dev-notice">基金开发基于已保存的口径。{durable ? "修改交易日或需求时，须使用对应的受邀开发窗口。" : "需要调整业务需求时，请新建基金准备。"}</p> : task?.stage==='REQUIREMENT_CLARIFICATION_REQUIRED' ? <AgentClarificationReply answer={message} onChange={setMessage} onReply={()=>void answerClarification()} disabled={Boolean(clarificationReason)||taskOnly||readOnly||Boolean(publicationTarget)||!ready||!canWrite||working||dirty||runPending} reason={clarificationReason??(dirty?'请先处理当前代码编辑，回答不会替换未保存代码。':readinessReason)} background={backgroundAvailable&&!taskOnly&&!readOnly&&!publicationTarget?{checked:backgroundConsent,onChange:setBackgroundConsent}:undefined}/> : (
        <form className="agent-dev-compose" onSubmit={e => { e.preventDefault(); void send(); }}><label htmlFor="agent-dev-message">{taskOnly ? "本窗口不创建新的需求任务" : derivationActive?"确认新口径任务的需求":task ? "基于当前代码提出下一次修改" : manualSuccessReady?"描述对手工版本的修改":"描述开发需求"}</label><textarea id="agent-dev-message" value={message} onChange={e => setMessage(e.target.value)} maxLength={2000} placeholder="例如：计算客户总资产，检查现金是否被重复累计…" disabled={taskOnly||readOnly||Boolean(publicationTarget)||working} />{backgroundAvailable&&!taskOnly&&!readOnly&&!publicationTarget&&<label className="agent-dev-consent"><input type="checkbox" checked={backgroundConsent} disabled={working} onChange={e=>{setBackgroundConsent(e.target.checked);if(!e.target.checked)setDerivationRehearsal(false);}}/>委托云后台推进本次开发（15分钟、最多20个事件；沿用模型与执行预算，不自动发布）</label>}
          {derivationActive&&backgroundConsent&&(backgroundFileRehearsalAvailable||derivationRehearsal)&&!taskOnly&&!readOnly&&
            <label className="agent-dev-consent"><input type="checkbox" checked={derivationRehearsal} disabled={working}
              onChange={e=>setDerivationRehearsal(e.target.checked)}/>
              核验新口径后生成自己的调度和部署文件，并用 Spark 演练一次。发布另行审阅。
            </label>}
          <div><small>{taskOnly ? "使用上方原任务的继续／恢复操作，不会清零历史" : readOnly || publicationTarget ? "当前不会调用模型或开发计算" : syncSelectionPending ? "核对通过后才可使用该批次提交。" : derivationActive?"确认后才新建任务并调用模型与 Spark，原批准不继承":"本次将真实调用模型与隔离 Spark"}</small><button className="button primary" type="submit" disabled={taskOnly || !ready || !canWrite || working || runPending || Boolean(assistedChatReason) || syncSelectionPending || message.trim().length < 4 || derivationActive&&Boolean(derivationSubmitReason)}><Send size={14} />{derivationActive?"确认新建口径任务并验证":manualSuccessReady?"基于手工版本修改并验证":"按此口径生成并验证"}</button></div>{assistedChatReason&&<p role="status">{assistedChatReason}</p>}</form>
        )}
      </section>
      <section id="agent-code" className="agent-dev-artifacts"><header><div><FileCode2 size={16} /><strong>main.sql</strong><span>{dirty ? "修改待验证" : baselineRevisionId ? `版本 ${baselineRevisionId.slice(0,8)}` : "等待生成"}</span></div><div><button className="icon-button" aria-label="查看代码差异" disabled={!dirty && !task?.initialSql} title={!dirty && !task?.initialSql ? "没有原始草稿，不能重建历史差异" : "对照原始或未修改版本"} aria-pressed={diff} onClick={() => setDiff(!diff)}><GitCompareArrows size={16} /></button><button className="icon-button" disabled={working || !dirty} aria-label="撤销未保存修改" onClick={() => setDraft(baseline)}><Undo2 size={15} /></button></div></header>
        <div className="agent-dev-editor">{showEditor
          ? <Suspense fallback={<div className="agent-dev-empty">正在加载代码编辑器…</div>}><SqlEditor value={draft} original={codeOriginal} diff={diff} onChange={setDraft} readOnly={derivationActive||readOnly||!scopeEditable||Boolean(publicationTarget)||working||(fundTask&&!takeoverEditing)} /></Suspense>
          : <p className="agent-dev-empty">选择开发任务后可在此查看 SQL。</p>}</div>
        <div className="agent-dev-code-actions"><small><Code2 size={14} />{takeoverEditing?"人工接管 · 使用原准备回执核验":fundTask?"此处展示与准备回执绑定的生成代码":derivationActive?"源SQL已冻结；新任务确认后才按目标口径生成新版本":readOnly ? "代码只读；编辑与执行尚未开放" : !scopeEditable ? "其他任务只读；请查看指定任务续接" : automatic ? "Agent 处理中，可随时停止后接管" : "可直接编辑；修改后需重新验证"}</small>{runPending && !automatic && <button className="button" disabled={!canWrite || busy} onClick={async () => { if (!run) return; setBusy(true); try { setRun(await api<Run>(`/runs/${run.id}/cancel`, {})); setNotice("取消标记已保存；迟到结果不会覆盖已取消状态。"); } catch(e) { setError((e as Error).message); } finally { setBusy(false); } }}><Square size={13} />停止运行</button>}{takeoverEligible && !takeoverEditing && <button className="button" disabled={working || Boolean(pendingSaveKey)} onClick={() => { setFundTakeoverRunId(run!.id); setDiff(false); setNotice("已打开当前失败版本供修改。保存后会用同一交易日和输入运行 Spark。"); }}>接管这次失败</button>}
          {(!fundTask||takeoverEditing)&&<button className="button" disabled={derivationActive||!canWrite || working || runPending || manualUnconfirmed || Boolean(pendingSaveKey) || Boolean(pendingAgentKey) || (maySelectSync && syncRequested) || !draft.trim() || takeoverEditing&&!dirty} onClick={() => void runDraft()}><Play size={14} />保存并运行我的代码</button>}</div>
        {selectedHistoryCode&&task&&run&&<section ref={historyCodeRegion} tabIndex={-1} className="agent-dev-history-code" aria-label="历史运行证据">
          <div className="agent-dev-history-code-title"><strong>历史运行 · {run.id.slice(0,8)}</strong>
            {task.runId&&<button type="button" className="button" disabled={working} onClick={()=>void readAttemptRun(task.runId!,task.revisionId,"已返回当前保存的运行。",false,"结果")}>返回当前运行</button>}
          </div>
          {run.revisionId&&<p>原代码版本 <code>{run.revisionId.slice(0,8)}</code></p>}
          {selectedHistoryCode.sql===undefined?<p role="status">原 SQL 尚未核对，可继续查看该批次的断言和日志。</p>:
            <details><summary>展开原运行 SQL</summary><pre aria-label="历史运行 SQL" tabIndex={0}><code>{selectedHistoryCode.sql}</code></pre></details>}
          {historyExplanation&&<p>{historyExplanation}</p>}
        </section>}
        <div id="agent-development-result" className="agent-dev-result-tabs" role="tablist" aria-label="开发执行反馈">{["结果","字段来源","运行对照","校验","日志"].map(name => <button key={name} role="tab" aria-selected={tab === name} onClick={() => chooseFeedback(name)}>{name}</button>)}<span>{runRead.state==="LOADING"?"正在读取原运行记录":runRead.state==="ERROR"?"运行结果未确认":run ? `${displayedRunStatus} · ${run.id.slice(0,8)}` : "尚未执行"}</span></div>
        <div className={`agent-dev-results ${tab==='运行对照'?'agent-dev-results-compare':''}`}>{!run ? runRead.state!=="IDLE"?<div className="agent-dev-empty" role={runRead.state==="ERROR"?"alert":"status"}>{runRead.state==="LOADING"?"正在核对原任务的运行记录；不重新执行计算。":<>{runRead.message}<p>已读代码与草稿保留，不显示其他任务的结果。</p><button className="button" disabled={working||!task} onClick={()=>task&&void selectTask(task.id,false)}>重新读取原任务与运行</button></>}</div>:<div className="agent-dev-empty">执行后的真实结果、校验与日志会显示在这里。<br />不会预先填入报表结果。</div> : <>
          {run.error && <p className="agent-dev-error-text" role="alert">{run.error}</p>}
          {syncSchema && tab!=="运行对照" && <SyncOutputSchemaDetails schema={syncSchema} dirty={dirty}/>}
          {hasSyncSchema && !syncSchema && <p role="status">输出结构详情未能与原运行对应。当前代码和结果已保留。</p>}
          {tab === "结果" && (resultFields.length ? <><ValidationResultScope contextId={run.contextId} contextName={availableContexts.find(item=>item.id===run.contextId)?.name} runId={run.id} revisionId={run.revisionId} dirty={dirty} /><div className="agent-dev-table-scroll"><table><thead><tr>{resultFields.map(k => <th key={k} title={k}>{resultLabel(k)}</th>)}</tr></thead><tbody>{run.rows?.map((row,i) => <tr key={i}>{resultFields.map(k => <td key={k}>{String(row[k] ?? "—")}</td>)}</tr>)}</tbody></table></div><p>{run.engine} {run.engineVersion} · {run.rows?.length} 行 · 结果绑定版本 {run.revisionId?.slice(0,8)}</p></> : <p className="agent-dev-empty">{terminal(run.status) ? "本次未产生可展示的数据行。请查看校验和日志。" : "Spark 正在执行，结果完成后显示。"}</p>)}
          {tab === "字段来源" && <Suspense fallback={<p role="status">正在加载字段来源视图…</p>}><RunColumnLineagePanel key={run.id} run={run} revisionId={baselineRevisionId} sql={baseline} context={context} dirty={dirty}/></Suspense>}
          {tab === "运行对照" && <Suspense fallback={<p role="status">正在加载已保存运行对照…</p>}><RunComparisonPanel key={run.id} api={api} runId={run.id} revisionHash={run.revisionHash} contextId={run.contextId??contextId} snapshotHash={frozenInput?.snapshotHash} runStatus={run.status} dirty={dirty} repairReason={failedRunRepairAction(repairInput).request?undefined:failedRunRepairAction(repairInput).reason} onRepair={frozenInput ? undefined : basis=>send('参考所选成功基线的已核验差异，修正当前失败 SQL；以实际运行与独立断言验证，不继承发布批准。',basis.sourceRunId,basis)}/></Suspense>}
          {tab === "校验" && <><h4>{run.validation?.passed ? "独立业务断言通过" : "校验尚未通过"}</h4>{run.validation?.issues?.map((x,i) => <p key={i}>{x}</p>)}{developmentValidationScenarios(run.validation?.regressions).map(r => <div className="agent-dev-check" key={r.contextId}><span>{r.name ?? r.contextId}</span><strong className={r.passed?undefined:"agent-dev-error-text"}>{r.passed ? "通过" : "未通过"}</strong></div>)}{!frozenInput&&!context?.outputContract&&<ValidationDetails details={run.validationDetails} expectedSource={{runId:run.id,revisionId:selectedHistoryCode?run.revisionId:baselineRevisionId,contextId,revisionHash:run.revisionHash,contractId:run.validationContractId}} dirty={dirty&&!selectedHistoryCode} historical={Boolean(selectedHistoryCode)} />}{context?.outputContract&&<p className="agent-dev-notice">{fundScope?"按组合、交易日、资产类别核对敞口金额与六位占比，查看每次运行可复核原结果。":"分布按客户/交易日/分类复合键与六位占比独立核验；具体失败见各场景摘要，不套用旧客户级差异表。"}</p>}</>}
          {tab === "日志" && <pre>{developmentRunLog(run)}</pre>}
        </>}</div>
        {run&&!frozenInput&&tab!=='运行对照'&&<AgentRepairAction input={repairInput} onSubmit={request=>send(request.message,request.sourceRunId)} onExplain={setNotice} />}
      </section>
    </div>
    {task?.sourceKind==='MANUAL'&&(task.executionMode==='DURABLE_SQL_AGENT_V1'&&task.status==='SUCCEEDED'&&run?.id===task.runId&&run?.agentTaskId===task.id&&baselineRevisionId===task.revisionId&&run?.revisionId===baselineRevisionId?
      <AgentDeliveryPanel key={`assisted-${task.id}-${run.id}`} manual assisted api={api} taskId={task.id} contextId={task.contextId} revisionId={baselineRevisionId} runId={run.id} dirty={dirty} canWrite={canWrite&&!pendingAgentKey} canPublish={canPublish&&!sourceReturnActive} publicationTarget={publicationTarget} expectedSourceBinding={expectedSourceBinding} codeBusy={working||Boolean(pendingAgentKey)} onOpenServices={onOpenServices} handoffBlocked={Boolean(message.trim())||Boolean(pendingAgentKey)} />:
      <section id="agent-delivery" className="agent-dev-context" aria-label="人工辅助开发交付边界"><h3>人工辅助开发结果</h3><p>先完成持久修正任务并查看其当前已核验代码和运行。交付将独立记录人工辅助来源，不继承历史基线的批准。</p><button className="button" disabled={!run||working} onClick={()=>setTab('校验')}>查看当前独立核验</button></section>)}
    {frozenInput && frozenDelivery==='AGENT' && task && <AgentDeliveryPanel key={`frozen-agent-${task.id}`} mysqlSnapshotHash={syncSchema?.inputMetadata?.sourceType==="SERVER_MYSQL" ? syncSchema.source.snapshotHash : undefined} localCalendarEntry={localManualDelivery} api={api} taskId={task.id} contextId={task.contextId} revisionId={baselineRevisionId} runId={run?.id} dirty={dirty} canWrite={canWrite&&!pendingAgentKey} canPublish={canPublish&&!sourceReturnActive} publicationTarget={publicationTarget} expectedSourceBinding={expectedSourceBinding} codeBusy={working||Boolean(pendingAgentKey)} onOpenServices={onOpenServices} handoffBlocked={Boolean(message.trim())||Boolean(pendingAgentKey)}/>}
    {frozenInput && frozenDelivery!=='AGENT' && <section id="agent-delivery" className="agent-dev-context" aria-label="冻结持仓交付">
      <strong>冻结持仓交付</strong><p>按已核验的代码版本生成调度与部署文件，使用原持仓快照演练。</p>
      {frozenDelivery==='UNCONFIRMED'&&<p role="status">原任务、代码和冻结批次尚未核对一致。请先重读原任务或核验当前代码；不会切换到其他来源交付。</p>}
      {!task&&originTaskId&&<button className="button" disabled={working||manualUnconfirmed} onClick={()=>void selectTask(originTaskId)}>返回原 Agent 任务</button>}
      {!manualDeliveryOpen&&<button className="button" disabled={frozenDelivery!=='MANUAL'||dirty||working||manualUnconfirmed||schemaBlocksDelivery||run?.status!=="SUCCEEDED"||!run.syncInput||run.revisionId!==baselineRevisionId}
        onClick={()=>setManualDeliveryOpen(true)}>打开冻结持仓交付</button>}
      {manualDeliveryOpen&&frozenDelivery==='MANUAL'&&!schemaBlocksDelivery&&run?.status==="SUCCEEDED"&&run.syncInput&&run.revisionId===baselineRevisionId&&<Suspense fallback={<p role="status">正在加载冻结持仓交付…</p>}>
        <ManualDeliveryWorkbench key={run.id} api={api} runs={[{...run,revisionId:run.revisionId!,createdAt:run.createdAt??""}]}
          sourceRunId={run.id} contractId={run.validationContractId} lockSource canWrite={canWrite&&!dirty&&!working&&!manualUnconfirmed}
          onOpenServices={dirty||working ? undefined : onOpenServices} onBack={()=>setManualDeliveryOpen(false)}/>
      </Suspense>}
    </section>}
    {(task||run) && context?.capabilities?.delivery===false&&<section id="agent-delivery" className="agent-dev-notice" role="status"><strong>分布代码阶段</strong><p>可查看需求、代码、结果与五场景核验。调度交付、发布和云端执行尚未适配；当前不计完整E2E。{task?.sourceKind==='MANUAL'?" 本次引用了原失败批次，人工参考归因保留。":""}</p><a className="button" href="#agent-code" onClick={()=>setTab("校验")}>查看本次五场景核验</a></section>}

    {task && !frozenInput && context?.capabilities?.delivery!==false && task.sourceKind!=='MANUAL' && <AgentDeliveryPanel key={task.id} localCalendarEntry={localManualDelivery&&!fundTask} pinPreparation={Boolean((task.requestBound === true || task.derivedFrom) && durable && runtimeMode === "PUBLIC_INVITATION")} fundPreparation={task.fundPreparation} api={api} taskId={task.id} contextId={task.contextId} revisionId={baselineRevisionId} runId={run?.id} dirty={dirty} canWrite={canWrite&&!pendingAgentKey} canPublish={canPublish&&!sourceReturnActive} publicationTarget={publicationTarget} expectedSourceBinding={expectedSourceBinding} codeBusy={working||Boolean(pendingAgentKey)} onOpenServices={onOpenServices} handoffBlocked={Boolean(message.trim())||Boolean(pendingAgentKey)} />}
    {!task && !frozenInput && !derivationActive && baselineRevisionId && context?.capabilities?.delivery!==false && <section id="agent-delivery" className="agent-delivery-panel" aria-label={manualDisclosure.region}><h3>{manualDisclosure.title}</h3><p>{manualDisclosure.description}</p><small>代码版本：{baselineRevisionId}{run ? ` · 运行批次：${run.id}` : " · 运行尚未确认"}</small>
      {originTaskId && <button className="button" disabled={working || manualUnconfirmed || Boolean(message.trim())} onClick={() => void selectTask(originTaskId)}>返回原 Agent 任务</button>}
      {savedFundTakeover ? <p>原失败批次 {savedFundTakeover.runId.slice(0,8)} · 本次使用同一基金口径。此版本可供开发核验，调度与发布尚未开放。</p> : !localManualDelivery ? originTaskId && !expectedManualSource && run?.id ? <AgentDeliveryPanel key={`manual-${baselineRevisionId}-${run.id}`} manual api={api} taskId={originTaskId} contextId={contextId} revisionId={baselineRevisionId} runId={run.id} dirty={dirty} canWrite={canWrite&&!manualUnconfirmed&&!pendingSaveKey} canPublish={canPublish} publicationTarget={publicationTarget} codeBusy={working||runPending} onOpenServices={onOpenServices} handoffBlocked={Boolean(message.trim())} /> : run?.status==='SUCCEEDED'&&run.revisionId===baselineRevisionId?<Suspense fallback={<p role="status">正在读取手工交付流程…</p>}><StandaloneManualDeliveryPanel key={`standalone-${run.id}`} api={api} sourceRunId={run.id} revisionId={baselineRevisionId} revisionHash={run.revisionHash} dirty={dirty} expectedSource={expectedManualSource} onOpenServices={onOpenServices} canPublish={canPublish} canWrite={canWrite&&!manualUnconfirmed&&!pendingSaveKey&&!pendingAgentKey}/></Suspense>:<p>先保存并完整核验当前手工版本；成功后可直接准备文件与演练，模型不是必经步骤。</p> : <><button className="button" disabled={working || dirty || manualUnconfirmed || Boolean(message.trim()) || run?.status !== "SUCCEEDED" || run.revisionId !== baselineRevisionId || !run.validationContractId} onClick={() => setManualDeliveryOpen(true)}>打开本机人工交付流程</button><small>在本页继续生成包、文件演练和审阅；服务端仍核验实际执行与来源。不是自动批准或云端上线。</small>
      {manualDeliveryOpen && run?.validationContractId && run.revisionId === baselineRevisionId && <Suspense fallback={<p role="status">正在加载人工交付流程…</p>}><ManualDeliveryWorkbench key={run.id} api={api} runs={[{...run,revisionId:baselineRevisionId,contextId,createdAt:run.createdAt ?? ""}]} sourceRunId={run.id} contractId={run.validationContractId} lockSource canWrite={canWrite && !working && !dirty && !manualUnconfirmed && !message.trim()} onBack={() => setManualDeliveryOpen(false)} /></Suspense>}</>}
    </section>}
  </section>;
}
