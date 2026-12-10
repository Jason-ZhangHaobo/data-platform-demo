import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorkbenchBoundary } from "./WorkbenchBoundary";
import {validationFamilyForContextId} from "./validation-family";
import {invitedTaskReadHeaders} from "../../src/v2/invited-sql-context-preference.mjs";
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Bot,
  Boxes,
  Braces,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleDollarSign,
  CircleHelp,
  Clock3,
  Code2,
  Database,
  FileCode2,
  FolderKanban,
  GitBranch,
  GitCompareArrows,
  History,
  Layers3,
  ListChecks,
  LoaderCircle,
  Menu,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Package,
  Play,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Square,
  Table2,
  Terminal,
  Undo2,
  Workflow,
  X,
  AlertCircle,
  Radio,
  Save,
} from "lucide-react";
import "./styles.css";
import {agentDevelopmentReadiness,workbenchEnvironment,mayWriteServices} from "./workbench-environment";
import type { AuthSession, PublicationTarget } from "./AuthDialog";
import { consumptionWindowOpen, type ConsumptionScope } from "./service-consumption-window";
import{manualPublicationSourceConfirmed,manualPublicationSourceHref}from'./standalone-manual-publication-navigation';
import {publicationSourceLocation,serviceSourceFromLocation,serviceHandoffLocation,serviceSourceKey,validServiceSourceBinding,sourceBindingEnvironmentMatches} from "./service-source-binding";
import type {ServiceSourceBinding} from "./service-source-binding";
import { agentStartupContextsPath, loadModuleStartup, moduleStartupPaths, startupReadCurrent } from "./startup-loading";
import type { StartupReadState } from "./startup-loading";
const PlannedModuleCard = lazy(()=>import("./PlannedModuleCard"));
const SqlEditor = lazy(() => import("./SqlEditor"));
const RunLogContent = lazy(async () => ({ default: (await import("./run-log")).RunLogContent }));
const DataServicesWorkbench = lazy(async () => ({ default: (await import("./DataServicesWorkbench")).DataServicesWorkbench }));
const BatchServiceHistory = lazy(() => import("./BatchServiceHistory"));
const IngestionWorkbench = lazy(async () => ({ default: (await import("./IngestionWorkbench")).IngestionWorkbench }));
const DeliveryWorkbench = lazy(async () => ({ default: (await import("./DeliveryWorkbench")).DeliveryWorkbench }));
const AssetWorkbench = lazy(async () => ({ default: (await import("./AssetWorkbench")).AssetWorkbench }));
const QualityWorkbench = lazy(async () => ({ default: (await import("./QualityWorkbench")).QualityWorkbench }));
const SecurityWorkbench = lazy(async () => ({ default: (await import("./SecurityWorkbench")).SecurityWorkbench }));
const MemberSecurity = lazy(() => import("./MemberSecurityWorkbench").then(m=>({default:m.MemberSecurityWorkbench})));
const ReportsWorkbench = lazy(async () => ({ default: (await import("./ReportsWorkbench")).ReportsWorkbench }));
const OperationsWorkbench = lazy(async () => ({ default: (await import("./OperationsWorkbench")).OperationsWorkbench }));
const AgentReportHistory = lazy(() => import("./AgentReportHistory").then(module => ({ default: module.AgentReportHistory })));
const AgentCenter = lazy(async () => ({ default: (await import("./AgentCenter")).AgentCenter }));
const SqlContractScope = lazy(async () => ({ default: (await import("./SqlContractScope")).SqlContractScope }));
const AgentDevelopmentWorkbench = lazy(async () => ({ default: (await import("./AgentDevelopmentWorkbench")).AgentDevelopmentWorkbench }));
const PythonWorkbench = lazy(async () => ({ default: (await import("./PythonWorkbench")).PythonWorkbench }));
const CloudReadinessPanel = lazy(async () => ({ default: (await import("./CloudReadinessPanel")).CloudReadinessPanel }));
const loadAuth = () => import("./AuthDialog");
const AuthDialog = lazy(() => loadAuth().then(module => ({ default: module.AuthDialog })));
const AuthSessionControls = lazy(() => loadAuth().then(module => ({ default: module.AuthSessionControls })));
const ChangePasswordPanel = lazy(() => loadAuth().then(module => ({ default: module.ChangePasswordPanel })));
const InvitationPanel = lazy(() => loadAuth().then(module => ({ default: module.InvitationPanel })));
// This marker narrows the UI only; proxy and application authorize requests.
const privatePreview = Boolean(document.querySelector('meta[name="shuduo-private-preview"]'));
let opening: typeof import("./AgentStartupPreview") | undefined;
const agentDevelopmentPreview = privatePreview && Boolean(document.querySelector('meta[name="shuduo-agent-development"]'));
const privateServicesPreview=privatePreview && Boolean(document.querySelector('meta[name="shuduo-private-services"]'));
const privateServiceAgentPreview=privateServicesPreview&&Boolean(document.querySelector('meta[name="shuduo-private-service-agent"]'));
const previewModuleAllowed=(id:string)=>!privatePreview || id==="development" || ((agentDevelopmentPreview||privateServiceAgentPreview)&&id==="agent-center") || (privateServicesPreview&&id==="services");

function WorkbenchLoading({ label = "正在加载工作台…" }: { label?: string }) {
  return <div className="workbench-loading" role="status"><LoaderCircle className="spin" size={16} />{label}</div>;
}
type Column = { name: string; type: string };
type Context = {
  id: string;
  name: string;
  definition: string;
  advisorId?: string;
  businessDate: string;
  referenceSql?: string;
  capabilities?:{classicSql:boolean;agentDevelopment:boolean;delivery:boolean;scope:string};
  outputContract?:{id:string;name:string;grain:string;keyFields:string[];fields:{name:string;label:string}[];referenceFile?:string};
  tables: {
    name: string;
    label?: string;
    columns: [string, string][];
    rows?: (string | null)[][];
  }[];
};
type Capability = {
  id: string;
  name: string;
  group: string;
  stage: string;
  description: string;
  features: string[];
};
type Status = {
  dataServices?: { privateEnabled: boolean; localSourcesEnabled?: boolean; sourceBoundAgentPlansEnabled?:boolean; sourceBoundAgentContextEnabled?:boolean; durableServiceAgentEnabled?:boolean;durableServiceAgentReadEnabled?:boolean;scope: string };
  site?: { registeredName: string; icpNumber: string; icpUrl: string };
  agentDevelopment?: { durableEnabled: boolean; eventBackgroundAvailable?: boolean; backgroundFileRehearsalAvailable?:boolean; invitedSqlStartSupported?:boolean; invitedTaskDeliverySupported?:boolean; invitedTaskPublicationSupported?:boolean; fundPilotAvailable?: boolean; fundContexts?: Context[] };
  validationContract?: { id: string; fixtureCount: number };
  mode: string;
  projectId: string;
  model: {
    configured: boolean;
    model: string;
    connectionVerified?: boolean;
    verifiedAt?: string | null;
  };
  spark: {
    available: boolean;
    engine: string;
    isolation: string;
    healthVerified?: boolean;
    publicWriteEnabled?: boolean;
  };
  python?: {
    available: boolean;
    isolation: string;
    memoryLimitRequired: boolean;
    cloudVerified: boolean;
    publicWriteEnabled: boolean;
  };
  metadata: { driver: string; cloudVerified: boolean };
  persistence?: {
    mode: string;
    healthy: boolean;
    dataState?: { driver: string; healthy: boolean };
  };
  artifacts?: {
    driver: string;
    durable: boolean;
    cloudVerified: boolean;
    lastVerifiedAt?: string;
  };
  ingestion?: {
    availableSourceTypes?: string[];
    serverMysql?: { configured: boolean; supportsOfflineSync: boolean; allowTableCount: number; credentialMode: string };
  };
  publicReady: boolean;
  authentication?: {
    users?: number;
    pendingInvitations?: number;
    activeSessions?: number;
    mode: string;
    publicSessionEnforced: boolean;
  };
  budget?: {
    month: string;
    preferredTotalCny: number;
    hardLimitCny: number;
    enforced: "ALLOW" | "RESOURCE_STOP" | "HARD_STOP";
    model: {
      estimatedCostCny: number;
      limitCny: number;
      recordedCalls: number;
    };
    remoteSpark: {
      runCount: number;
      runLimit: number;
      seconds: number;
      secondsLimit: number;
    };
    account: {
      observedSpendCny?: number;
      source: string;
    };
  };
  capabilities: Capability[];
};
type Revision = {
  id: string;
  sql: string;
  hash: string;
  createdAt: string;
  contextId: string;
  source: string;
};
type Run = {
  stage?: string;
  submittedAt?: string;
  finishedAt?: string;
  stdout?: string;
  stderr?: string;
  validationContractId?: string;
  id: string;
  status: string;
  revisionId: string;
  contextId: string;
  createdAt: string;
  engine?: string;
  engineVersion?: string;
  durationMs?: number;
  rows?: Record<string, string | number | null>[];
  columns?: Column[];
  validation?: {
    contractId?: string;
    passed: boolean;
    issues: string[];
    assertions: string[];
    regressions?: { contextId: string; name: string; passed: boolean }[];
  };
  error?: string;
  log?: string;
};
type AgentTask = {
  validationContractId?: string;
  contextId?:string;
  id: string;
  status: string;
  message: string;
  sql?: string;
  explanation?: string;
  error?: string;
  revisionId?: string;
  attempts: { attempt: number; status: string; runId: string }[];
};
type AgentJourney = {
  taskId: string;
  stages: {
    id: string;
    label: string;
    actor: string;
    status: "SUCCEEDED" | "WAITING" | "FAILED" | "HISTORICAL" | "UNVERIFIED";
    evidence: Record<string, string | number | boolean | undefined>;
    note: string;
  }[];
  localEvidenceComplete: boolean;
  agentIndependentE2E: boolean;
  publicDeployed: boolean;
  notice: string;
};
type AgentDeliveryTask = {
  id: string;
  sourceAgentTaskId: string;
  sourceRunId: string;
  status: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED" | "INTERRUPTED";
  stage: string;
  packageId?: string;
  packageDigest?: string;
  verificationId?: string;
  actualExecution?: boolean;
  error?: string;
  notice?: string;
  fullLifecycleE2E: boolean;
  agentIndependentE2E: boolean;
  publicDeployed: boolean;
};
const journeyActors: Record<string, string> = {
  ENGINEER_AND_AGENT: "工程师明确口径 · Agent读取上下文",
  DATA_AGENT_THEN_ENGINEER: "Agent生成 · 工程师审阅",
  DATA_AGENT_AND_SPARK: "Agent修正 · Spark执行",
  ENGINEER_VIA_DELIVERY_API: "工程师或受控接口生成",
  AGENT_DELIVERY_ORCHESTRATOR: "Agent受控编排 · 工程师审阅",
  ENGINEER_AND_SPARK: "工程师确认 · Spark演练",
  AGENT_ORCHESTRATOR_AND_SPARK: "Agent编排 · Spark真实演练",
  ENGINEER_APPROVAL_THEN_SCHEDULER: "工程师审批 · 调度器执行",
  SCHEDULER_AND_ENGINEER: "调度器监控 · 工程师处置",
};
const deliveryStageLabels: Record<string, string> = {
  QUEUED: "等待串行执行",
  PACKAGE_READY: "调度与部署文件已保存",
  FILE_REHEARSAL_RUNNING: "按文件执行Spark测试",
  FILE_REHEARSAL_UNCONFIRMED: "原演练结果待核对",
  AWAITING_ENGINEER_REVIEW: "真实演练通过 · 等待工程师审阅",
};
const icons: Record<string, React.ComponentType<{ size?: number }>> = {
  sources: Database,
  sync: GitBranch,
  development: Code2,
  schedules: Workflow,
  assets: Layers3,
  quality: ListChecks,
  security: ShieldCheck,
  services: Braces,
  reports: Table2,
  ops: Activity,
  settings: Settings2,
};
const labels: Record<string, string> = {
  QUEUED: "排队中",
  RUNNING: "执行中",
  SUCCEEDED: "验证通过",
  VALIDATION_FAILED: "结果不符",
  FAILED: "运行失败",
  CANCELLED: "已取消",
  INTERRUPTED: "已中断",
};
const isPending = (s?: string) => s === "QUEUED" || s === "RUNNING";
const time = (s: string) =>
  new Date(s).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
async function requestApi<T>(
  path: string,
  body?: unknown,
  requestOptions: { actorId?: string; idempotencyKey?: string } = {},
): Promise<T> {
  let response: Response;
  const reconcilableAdvance = body !== undefined && /^\/agent\/tasks\/[0-9a-f-]{36}\/advance$/.test(path);
  const method=body===undefined?'GET':'POST';
  const outcomeError = (message: string) => Object.assign(new Error(message),
    reconcilableAdvance ? { code: "REQUEST_OUTCOME_UNCONFIRMED" } : {});
  try {
    response = await fetch("/api/v2" + path, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(privatePreview || path.endsWith("/advance") ? 180000 : 15000),
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Shuduo-Client": "workbench",
        ...invitedTaskReadHeaders(method,path),
        ...(requestOptions.actorId
          ? { "X-Actor-Id": requestOptions.actorId }
          : {}),
        ...(body === undefined || !cookieValue("shuduo_csrf")
          ? {}
          : { "X-CSRF-Token": cookieValue("shuduo_csrf") }),
        ...(body === undefined
          ? {}
          : { "Idempotency-Key": requestOptions.idempotencyKey ?? crypto.randomUUID() }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    if (cause instanceof Error && cause.name === "TimeoutError")
      throw outcomeError(
        "请求超时，操作结果尚未确认；输入内容已保留。请先查看运行历史，不要重复提交。",
      );
    throw outcomeError(
      "无法连接服务，输入内容已保留。请检查当前访问通道是否仍在运行。",
    );
  }
  let value;
  try {
    value = await response.json();
  } catch {
    throw outcomeError("服务响应无法解析，操作结果尚未确认；输入内容已保留。");
  }
  if (!response.ok) throw Object.assign(new Error(value?.message ?? "请求失败"),{status:response.status,...(typeof value?.code==="string"&&/^[A-Z0-9_]{1,80}$/.test(value.code)?{code:value.code}:{})});
  return value;
}
function cookieValue(name: string) {
  return document.cookie
    .split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
const navPermission: Record<string, string> = {
  "agent-center": "AGENT",
  sources: "INGESTION",
  sync: "INGESTION",
  development: "DEVELOPMENT",
  schedules: "DELIVERY",
  assets: "ASSETS",
  quality: "QUALITY",
  security: "ADMIN",
  services: "SERVICES",
  reports: "REPORTS",
  ops: "OPS",
  settings: "ADMIN",
};
function App() {
  const authEpoch = useRef(0);
  const viewEpoch = authEpoch.current;
  const verifiedScope = useRef<string|undefined>(undefined);
  const recheckInFlight = useRef<number|undefined>(undefined);
  const scopeVerificationPending = useRef(false);
  const handledAccessFailures = useRef(new Set<string>());
  const accessFailureRef = useRef<(kind:"SESSION"|"SCOPE")=>void>(()=>{});
  const [identityChecking, setIdentityChecking] = useState(false);
  const sessionPolicy = useRef<typeof import("./workbench-session-boundary")|undefined>(undefined);
  const api = useMemo<typeof requestApi>(() => {
    let scoped: typeof requestApi | undefined;
    return async <T,>(...args: Parameters<typeof requestApi>) => {
      const policy = sessionPolicy.current;
      if (!policy) throw new Error("正在核对当前会话权限。");
      scoped ??= policy.createScopedWorkbenchApi(requestApi, viewEpoch, () => authEpoch.current,
        kind => accessFailureRef.current(kind), () => !scopeVerificationPending.current);
      return scoped<T>(...args);
    };
  }, [viewEpoch]);
  const coreRequest = useRef(0), inputRequest = useRef(0);
  const openingContexts = useRef<{request?:Promise<Context[]>; consumed?:boolean; settled?:boolean}>({});
  const [openingContextId, setOpeningContextId] = useState(opening?.selection);
  const readOpeningContexts = () => openingContexts.current.request ??= requestApi<Context[]>(agentStartupContextsPath);
  const [coreReadState, setCoreReadState] = useState<StartupReadState>("LOADING"),
    [coreError, setCoreError] = useState(""), [confirmedCoreEpoch, setConfirmedCoreEpoch] = useState(-1),
    [confirmedCoreRequest, setConfirmedCoreRequest] = useState(0);
  const [moduleRead, setModuleRead] = useState<{ module: string; epoch: number; core: number; state: StartupReadState; error: string }>({ module: "", epoch: -1, core: 0, state: "LOADING", error: "" });
  const [status, setStatus] = useState<Status>(),
    [contexts, setContexts] = useState<Context[]>([]),
    [contextId, setContextId] = useState("holdings-t1");
  const [nav, setNavState] = useState(
      () =>
        (privatePreview && !agentDevelopmentPreview&&!privateServiceAgentPreview ? "development" : new URLSearchParams(window.location.search).get("module")) ??
        "agent-center",
    ),
    [sql, setSql] = useState(""),
    [pythonCode, setPythonCode] = useState<string>(),
    [developmentLanguage, setDevelopmentLanguage] = useState<"SQL" | "PYTHON">("SQL"),
    [original, setOriginal] = useState(""),
    [diff, setDiff] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]),
    [run, setRun] = useState<Run>(),
    [revisions, setRevisions] = useState<Revision[]>([]);
  const [agentTask, setAgentTask] = useState<AgentTask>(),
    [agentJourney, setAgentJourney] = useState<AgentJourney>(),
    [agentDelivery, setAgentDelivery] = useState<AgentDeliveryTask>(),
    [message, setMessage] = useState(""),
    [agentOpen, setAgentOpen] = useState(!privatePreview);
  const [tab, setTab] = useState("结果"),
    [modal, setModal] = useState<"versions" | "search" | null>(null),
    [query, setQuery] = useState("");
  const [busy, updateBusy] = useState(false),
    [notice, updateNotice] = useState(""),
    [error, updateError] = useState(""),
    [expanded, setExpanded] = useState("");
  const setBusy: typeof updateBusy = value => { if (viewEpoch === authEpoch.current) updateBusy(value); };
  const setNotice: typeof updateNotice = value => { if (viewEpoch === authEpoch.current) updateNotice(value); };
  const setError: typeof updateError = value => { if (viewEpoch === authEpoch.current) updateError(value); };
  const sqlRef = useRef(sql);
  const [modelKey, setModelKey] = useState("");
  const [deliverySourceId, setDeliverySourceId] = useState("");
  const [agentHandoff, setAgentHandoff] = useState<{ destination: string; message: string }>();
  const [modelSaveError, setModelSaveError] = useState("");
  const [modelSaved, setModelSaved] = useState(false);
  const [session, setSession] = useState<AuthSession>({ authenticated: false });
  const [publicationClock, setPublicationClock] = useState(Date.now);
  useEffect(() => {
    if(session.developmentOnly&&!session.readOnly){
      const end=Math.min(Date.parse(session.developmentExpiresAt??''),Date.parse(session.expiresAt??''));
      setPublicationClock(Date.now());
      if(Number.isFinite(end)&&end>Date.now()){
        const timer=setTimeout(()=>setPublicationClock(Date.now()),end-Date.now()+1);
        return ()=>clearTimeout(timer);
      }
      return;
    }
    if (!session.publicationOnly && !session.consumptionOnly) return;
    setPublicationClock(Date.now());
    const timer = setInterval(() => setPublicationClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [session.developmentOnly,session.readOnly,session.developmentExpiresAt,session.expiresAt,session.publicationOnly, session.publicationStartsAt, session.publicationExpiresAt, session.consumptionOnly, session.consumptionStartsAt, session.consumptionExpiresAt]);
  const [agentWorkspaceMode, setAgentWorkspaceMode] = useState(()=>{
    if(typeof window==='undefined')return 'development';
    const query=new URL(window.location.href).searchParams;
    if(!privatePreview && location.hash==='#agent-chat')return 'platform';
    return ['release_batch','service_plan_request','service_plan','service_plan_batch'].some(key=>query.has(key))&&serviceSourceFromLocation(location.href).status!=='ABSENT'?'services':'development';
  });
  const invitedChatLink=useRef<string|undefined>(undefined);
  function changeAgentTab(next:'development'|'platform'){
    if(agentDraftDirty)return;
    const url=new URL(location.href);
    if(url.hash==='#agent-services'){location.assign('?module=agent-center'+(next==='platform'?'#agent-chat':''));return;}
    if(!privatePreview&&status?.mode==='PUBLIC_INVITATION'&&url.searchParams.has('task')){
      url.hash=next==='platform'?'agent-chat':'agent-code';
      const comparison=next==='platform'&&invitedChatLink.current?new URL(invitedChatLink.current):undefined;
      history.replaceState(null,'',comparison&&comparison.searchParams.get('task')===url.searchParams.get('task')?comparison:url);
    } else if (!privatePreview && status?.mode==='PUBLIC_INVITATION' && url.searchParams.get('module')==='agent-center') {
      if (next==='platform') url.hash='agent-chat';
      else url.hash='agent-code';
      history.replaceState(null,'',url);
    }
    setAgentWorkspaceMode(next);
  }
  const [serviceLocation,setServiceLocation]=useState(()=>serviceSourceFromLocation(window.location.href));
  const inputModule = nav === "agent-center" && agentWorkspaceMode === "services" ? "services" : nav;
  const inputModuleRef = useRef(inputModule); inputModuleRef.current = inputModule;
  const [agentDraftDirty, setAgentDraftDirty] = useState(false);
  const clearPersonalView = () => {
    invitedChatLink.current=undefined;
    setOpeningContextId(undefined);
    inputRequest.current++; setContexts([]);
    setModuleRead({ module: inputModuleRef.current, epoch: authEpoch.current, core: coreRequest.current, state: "LOADING", error: "" });
    setRuns([]); setRun(undefined); setRevisions([]);
    setAgentTask(undefined); setAgentDelivery(undefined); setAgentJourney(undefined); setAgentHandoff(undefined);
    setSql(""); sqlRef.current = ""; setOriginal(""); setPythonCode(undefined);
    setMessage(""); setDeliverySourceId(""); setAgentDraftDirty(false);
    setModal(null); setQuery(""); setExpanded(""); setModelKey(""); setModelSaveError(""); setModelSaved(false);
    updateBusy(false); updateError(""); updateNotice("");
    handledAccessFailures.current.clear();
    // Opaque recovery IDs in the URL remain; the backend requires the original
    // owner. Do not discard the only reference to an unconfirmed submission.
  };
  const setNav = (next: string) => {
    if (next !== nav && agentDraftDirty && !confirm("放弃未保存的 Agent 草稿并切换模块？")) return;
    if(next==="services")setServiceLocation(serviceSourceFromLocation(window.location.href,true));
    setNavState(next);
  };
  const [authOpen, setAuthOpen] = useState(false);
  sqlRef.current = sql;
  const modalRef = useRef<HTMLElement>(null);
  const resultBodyRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{resultBodyRef.current?.scrollTo({top:0,left:0});},[tab,run?.id]);
  const context = contexts.find((c) => c.id === contextId),
    active = status?.capabilities.find((c) => c.id === nav);
  const totalRows = context?.tables.reduce((s, t) => s + (t.rows?.length ?? 0), 0) ?? 0;
  const groupNames = [...new Set(status?.capabilities.map((c) => c.group))];
  useEffect(() => {
    if (!status) return;
    if (!status.capabilities.some((cap) => cap.id === nav)) {
      setNav("development");
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set("module", nav);
    window.history.replaceState(null, "", url);
  }, [nav, status]);
  const reload = async () => {
    const epoch = authEpoch.current, request = ++coreRequest.current;
    inputRequest.current++; setCoreReadState("LOADING"); setCoreError("");
    const current = () => startupReadCurrent({ authEpoch: epoch, coreRequest: request }, { authEpoch: authEpoch.current, coreRequest: coreRequest.current });
    try {
      let accepted: {status:Status;session:AuthSession} | undefined;
      const policy = await import("./workbench-session-boundary");
      await policy.loadStartupCore<Status, AuthSession>({read:requestApi,isCurrent:current,
        combined:!privatePreview && inputModuleRef.current === "agent-center",accept:value => { accepted=value; }});
      if (!current() || !accepted) return;
      sessionPolicy.current = policy;
      const {status:nextStatus,session:nextSession} = accepted;
      let acceptedEpoch = epoch;
      const scope = policy.workbenchSessionScope(nextStatus, nextSession);
      if (verifiedScope.current !== undefined && verifiedScope.current !== scope) {
        acceptedEpoch = ++authEpoch.current;
        clearPersonalView();
      }
      verifiedScope.current = scope;
      setStatus(nextStatus); setSession(nextSession); setConfirmedCoreEpoch(acceptedEpoch); setConfirmedCoreRequest(request); setCoreReadState("READY");
      scopeVerificationPending.current = false;
      setIdentityChecking(false);
    } catch (cause) { if (current()) { setCoreReadState("ERROR"); setCoreError((cause as Error).message); } }
  };
  const holdIdentityView = () => {
    scopeVerificationPending.current = true;
    setIdentityChecking(true);
  };
  const resetSessionBoundary = () => {
    authEpoch.current++;
    verifiedScope.current = undefined;
    setStatus(undefined);
    clearPersonalView();
    holdIdentityView();
  };
  const recheckIdentity = () => {
    const epoch = authEpoch.current;
    if (recheckInFlight.current === epoch) return;
    recheckInFlight.current = epoch;
    holdIdentityView();
    void reload().finally(() => {
      if (recheckInFlight.current === epoch) recheckInFlight.current = undefined;
    });
  };
  accessFailureRef.current = kind => {
    if (status?.mode !== "PUBLIC_INVITATION" || !session.authenticated ||
        handledAccessFailures.current.has(kind)) return;
    handledAccessFailures.current.add(kind);
    if (kind === "SESSION") {
      resetSessionBoundary();
      setSession({authenticated:false});
      // A rejected session supersedes any earlier in-flight scope check.
      void reload();
    } else recheckIdentity();
  };
  useEffect(() => {
    if (status?.mode !== "PUBLIC_INVITATION") return;
    const onReturn = () => { if (document.visibilityState === "visible") recheckIdentity(); };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [status?.mode, viewEpoch]);
  const reloadModule = async () => {
    if (coreReadState !== "READY" || confirmedCoreEpoch !== authEpoch.current || confirmedCoreRequest !== coreRequest.current) return;
    const epoch = authEpoch.current, core = coreRequest.current, module = inputModuleRef.current, request = ++inputRequest.current;
    const prefetchedContexts = core === 1 && !openingContexts.current.consumed ? openingContexts.current.request : undefined;
    openingContexts.current.consumed = true;
    const current = () => startupReadCurrent({ authEpoch: epoch, coreRequest: core, moduleRequest: request, module }, { authEpoch: authEpoch.current, coreRequest: coreRequest.current, moduleRequest: inputRequest.current, module: inputModuleRef.current });
    setModuleRead({ module, epoch, core, state: "LOADING", error: "" });
    try {
      await loadModuleStartup<Context, Run, Revision, AgentTask, AgentDeliveryTask>({ read: api, module, privatePreview, prefetchedContexts, isCurrent: current, accept: ({ contexts: c, runs: r, revisions: v, agents: a, deliveries: d }) => {
        if (module === "agent-center") openingContexts.current.settled = true;
        if (c) setContexts(c);
        if (r) setRuns(r);
        if (module === "development") {
          setRevisions(v ?? []);
          if (!sqlRef.current) { const initial = v?.[0]?.sql ?? c?.[0]?.referenceSql ?? ""; setSql(initial); setOriginal(initial); if (v?.[0]) setContextId(v[0].contextId); }
          setRun(r?.[0]); setAgentTask(a?.[0]); setAgentDelivery(d?.find(item => item.sourceAgentTaskId === a?.[0]?.id));
        }
        setModuleRead({ module, epoch, core, state: "READY", error: "" });
      } });
    } catch (cause) {
      if (current()) {
        if (module === "agent-center") openingContexts.current.settled = true;
        setModuleRead({ module, epoch, core, state: "ERROR", error: (cause as Error).message });
      }
    }
  };
  useEffect(() => {
    reload().catch((e) => setError(e.message));
    if (!privatePreview && inputModule === "agent-center" && agentWorkspaceMode === "development") {
      // This route serves public fictional fixtures. Only the first confirmed
      // startup may consume it; retries and account changes read again.
      void readOpeningContexts().catch(() => {}); // Preview and module handle failures independently.
    }
  }, []);
  useEffect(() => { void reloadModule(); }, [inputModule, coreReadState, confirmedCoreEpoch, confirmedCoreRequest, session.user?.id]);
  useEffect(() => {
    if (inputModule !== "development" || coreReadState !== "READY" || confirmedCoreEpoch !== authEpoch.current) return;
    if (moduleRead.module !== "development" || moduleRead.epoch !== authEpoch.current || moduleRead.core !== coreRequest.current || moduleRead.state !== "READY") return;
    if (!isPending(run?.status) && !isPending(agentTask?.status) && !isPending(agentDelivery?.status)) return;
    let polling = false, active = true;
    const identity = { authEpoch: authEpoch.current, coreRequest: coreRequest.current, moduleRequest: inputRequest.current, module: "development" };
    const currentView = () => active && startupReadCurrent(identity, { authEpoch: authEpoch.current, coreRequest: coreRequest.current, moduleRequest: inputRequest.current, module: inputModuleRef.current });
    const interval = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        if (run && isPending(run.status)) {
          const current = await api<Run>("/runs/" + run.id);
          if (!currentView()) return;
          setRun(current);
          if (!isPending(current.status)) { const next = await api<Run[]>("/runs"); if (!currentView()) return; setRuns(next); }
        }
        if (agentTask && isPending(agentTask.status)) {
          const current = await api<AgentTask>("/agent/tasks/" + agentTask.id);
          if (!currentView()) return;
          setAgentTask(current);
          if (!isPending(current.status)) {
            const revisions = await api<Revision[]>("/revisions"); if (!currentView()) return; setRevisions(revisions);
            const runs = await api<Run[]>("/runs"); if (!currentView()) return; setRuns(runs);
          }
        }
        if (agentDelivery && isPending(agentDelivery.status)) {
          const current = await api<AgentDeliveryTask>(`/agent/deliveries/${agentDelivery.id}`);
          if (!currentView()) return;
          setAgentDelivery(current);
          if (!isPending(current.status) && agentTask) { const journey = await api<AgentJourney>(`/agent/tasks/${agentTask.id}/journey`); if (!currentView()) return; setAgentJourney(journey); }
        }
      } catch (e) {
        if (currentView()) setError((e as Error).message);
      } finally {
        polling = false;
      }
    }, privatePreview ? 5000 : 1400);
    return () => { active = false; clearInterval(interval); };
  }, [inputModule, coreReadState, confirmedCoreEpoch, confirmedCoreRequest, session.user?.id, moduleRead.module, moduleRead.epoch, moduleRead.core, moduleRead.state, run?.id, run?.status, agentTask?.id, agentTask?.status, agentDelivery?.id, agentDelivery?.status]);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModal(null);
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setModal("search");
      }
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!modal || !modalRef.current) return;
    const previous = document.activeElement,
      container = modalRef.current;
    const focusable = () =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input,select,textarea,a[href],[tabindex="0"]',
        ),
      ).filter((e) => e.offsetParent !== null);
    (
      container.querySelector<HTMLInputElement>("input") ?? focusable()[0]
    )?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = focusable(),
        first = items[0],
        last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    container.addEventListener("keydown", trap);
    return () => {
      container.removeEventListener("keydown", trap);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [modal]);
  const save = async () => {
    if (!canWrite) throw new Error("当前会话不允许修改代码；已保存版本仍可查看。");
    const saved = await api<Revision>("/revisions", { sql, contextId });
    setOriginal(saved.sql);
    setSql(saved.sql);
    setRevisions(await api<Revision[]>("/revisions"));
    return saved;
  };
  const saveClick = async () => {
    if (!canWrite) return;
    setBusy(true);
    setError("");
    try {
      await save();
      setNotice("代码版本已保存");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const execute = async () => {
    if (!canWrite) return;
    setBusy(true);
    setError("");
    try {
      const saved = await save();
      const result = await api<Run>("/runs", { revisionId: saved.id });
      setRun(result);
      setTab("结果");
      setNotice("已提交 Spark 后台执行");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (!canWrite) return;
    setBusy(true);
    setError("");
    try {
      const task = await api<AgentTask>("/agent/tasks", {
        message,
        sql,
        contextId,
      });
      setAgentTask(task);
      setAgentDelivery(undefined);
      setAgentJourney(undefined);
      setMessage("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const download = async () => {
    if (!run) return;
    try {
      const bundle = privatePreview
        ? { scope: "PRIVATE_RUN_RESULT_ONLY", run: await api<Run>("/runs/" + run.id) }
        : await api<unknown>("/runs/" + run.id + "/bundle");
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(bundle, null, 2)], {
          type: "application/json",
        }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "shuduo-verification-" + run.id.slice(0, 8) + ".json";
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const switchContext = (id: string) => {
    setContextId(id);
    setRun(undefined);
    setNotice("已切换输入数据，代码保留；重新运行以验证结果");
  };
  const logout = async () => {
    if ((dirty || agentDraftDirty) && !confirm("退出会清空本页未保存的输入，已保存任务和恢复链接不会丢失。确认退出？")) return;
    try {
      holdIdentityView();
      await api("/auth/logout", {});
      resetSessionBoundary();
      setSession({ authenticated: false, readOnly: session.readOnly, developmentOnly: session.developmentOnly, developmentTaskOnly: session.developmentTaskOnly, publicationOnly: session.publicationOnly, consumptionOnly: session.consumptionOnly });
      updateNotice("已退出受邀会话");
      void reload();
    } catch (cause) {
      setError((cause as Error).message);
      recheckIdentity();
    }
  };
  const coreReady = coreReadState === "READY" && confirmedCoreEpoch === authEpoch.current && confirmedCoreRequest === coreRequest.current;
  const coreSnapshotKnown = Boolean(status) && confirmedCoreEpoch === authEpoch.current;
  const moduleInputsRequired = moduleStartupPaths(inputModule, privatePreview).length > 0;
  const moduleInputsReady = moduleRead.module === inputModule && moduleRead.epoch === authEpoch.current && moduleRead.core === coreRequest.current && moduleRead.state === "READY";
  const needsContexts = inputModule === "development" || inputModule === "agent-center";
  const contextsReady = moduleInputsReady && contexts.length > 0;
  const startupWritable = coreReady && (!moduleInputsRequired || moduleInputsReady) && (!needsContexts || contextsReady);
  const moduleInputError = moduleRead.module === inputModule && moduleRead.epoch === authEpoch.current && moduleRead.core === coreRequest.current && moduleRead.state === "ERROR" ? moduleRead.error : "";
  const startupPreview = opening && !identityChecking && nav === "agent-center" && agentWorkspaceMode === "development" && opening.isOpeningLanding(location.href)
    ? <opening.Preview selected={openingContextId} onSelect={setOpeningContextId}/>
    : undefined;
  const contextReadinessReason = !coreReady ? "等待身份与服务核验。" : !moduleInputsReady
    ? moduleInputError ? "业务上下文读取失败，请点击上方重新读取；原任务与代码保留。" : "正在读取业务上下文；确认表结构与口径前不提交开发任务。"
    : !contexts.length ? "当前项目没有可用业务上下文，不能生成或运行；已保存任务仍可读取。" : undefined;
  const dirty = sql !== original,
    canWrite = Boolean(
      !session.readOnly && !session.publicationOnly && !session.consumptionOnly && !session.servicePlanningOnly && (status?.mode === "LOCAL_DEVELOPMENT" ||
        (session.authenticated &&
          (session.permissions?.includes("*") ||
            session.permissions?.includes(navPermission[nav])))),
    ) && startupWritable;
  const publicationTarget: PublicationTarget | undefined = session.publicationOnly&&!session.manualPublicationOnly ? {
    taskId: session.publicationTaskId ?? "", packageDigest: session.publicationPackageDigest ?? "",
    verificationId: session.publicationVerificationId ?? "", startsAt: session.publicationStartsAt ?? "", expiresAt: session.publicationExpiresAt ?? "",
  } : undefined;
  const publicationWindowOpen = coreReady && (session.manualPublicationOnly?Boolean(manualPublicationSourceConfirmed(session)&&publicationClock >= Date.parse(session.publicationStartsAt??'')&&publicationClock < Date.parse(session.publicationExpiresAt??'')):Boolean(publicationTarget && publicationClock >= Date.parse(publicationTarget.startsAt) && publicationClock < Date.parse(publicationTarget.expiresAt)));
  const canPublish = session.publicationOnly
    ? Boolean(session.authenticated && !session.readOnly && !session.developmentOnly && !session.consumptionOnly && session.permissions?.includes("DELIVERY") && publicationWindowOpen)
    : canWrite && !session.developmentOnly && !session.consumptionOnly;
  const publicationTaskHref = session.manualPublicationOnly?manualPublicationSourceHref(window.location.href,session):publicationTarget?publicationSourceLocation(window.location.href,publicationTarget,session.publicationSource)?.href:undefined;
  const workbench = workbenchEnvironment(status,{privatePreview,privateServicesPreview});
  const localWorkbench = workbench.runtimeMode === 'LOCAL_DEVELOPMENT';
  const publicationReadAccess = !coreReady || identityChecking
    ? "checking" : status?.mode === "PUBLIC_INVITATION" && !session.authenticated ? "sign-in" : "ready";
  const consumptionScope=useMemo<ConsumptionScope|undefined>(()=>session.consumptionOnly ? {pilotId:session.consumptionPilotId,taskId:session.consumptionTaskId,manualDeliveryTaskId:session.manualConsumptionTaskId,plan:session.consumptionPlan,startsAt:session.consumptionStartsAt,expiresAt:session.consumptionExpiresAt} : undefined,[session]);
  const servicesCanWrite = !session.readOnly && !session.publicationOnly && !session.developmentOnly && workbench.servicesAvailable && mayWriteServices(status,session) && (!session.consumptionOnly || consumptionWindowOpen(consumptionScope,publicationClock)) && coreReady;
  const consumptionTaskHref = session.manualConsumptionOnly?(session.manualConsumptionSource?.status==='RESOLVED'&&session.manualConsumptionSource.binding&&validServiceSourceBinding(session.manualConsumptionSource.binding)&&session.manualConsumptionSource.binding.manualDeliveryTaskId===session.manualConsumptionTaskId&&session.manualConsumptionSource.binding.packageDigest===session.consumptionPlan?.packageDigest&&session.manualConsumptionSource.sourceReleaseRunId===session.consumptionPlan.sourceReleaseRunId?serviceHandoffLocation(window.location.href,session.manualConsumptionSource.binding).href:undefined):session.consumptionTaskId && /^[a-f0-9-]{36}$/.test(session.consumptionTaskId)
    ? `/v2/?module=services&task=${encodeURIComponent(session.consumptionTaskId)}` : undefined;
  const sourceBinding=serviceLocation.status==="VALID"?serviceLocation.binding:undefined;
  const sourceBindingError=serviceLocation.status==="INVALID"?serviceLocation.error:undefined;
  const savedServicePlan=Boolean(session.authenticated&&sourceBinding&&status?.dataServices?.durableServiceAgentReadEnabled&&!workbench.agentServiceHandoffAvailable);
  const serviceWorkspaceKey=`${session.user?.id??"anonymous"}:${serviceSourceKey(sourceBinding)||sourceBindingError||"legacy"}`;
  const serviceTaskId=session.consumptionOnly?session.consumptionTaskId:sourceBinding?.taskId??new URLSearchParams(window.location.search).get("task")??undefined;
  const openServiceHandoff=(binding:ServiceSourceBinding)=>{
    if(agentDraftDirty||!validServiceSourceBinding(binding)||!sourceBindingEnvironmentMatches(binding,workbench.cloudServices,workbench.runtimeMode)){setNotice("请核对来源和草稿。");return;}
    const url=serviceHandoffLocation(window.location.href,binding);history.replaceState(null,"",url);setServiceLocation({status:"VALID",binding});
    setAgentWorkspaceMode("services");setNavState("services");
  };
  const runRevision = revisions.find(
    (revision) => revision.id === run?.revisionId,
  );
  const expectedRunContract = context?.outputContract?.id ?? validationFamilyForContextId(contextId)?.id;
  const resultIsCurrent = Boolean(
    run &&
      run.contextId === contextId &&
      expectedRunContract &&
      runRevision?.sql === sql.trim() &&
      (!status?.validationContract ||
        run.validationContractId === expectedRunContract),
  );
  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="/v2/" aria-label="数舵工作台">
          <span className="brand-symbol">
            <Layers3 size={22} />
          </span>
          <strong>
            数舵<span>SHUDUO</span>
          </strong>
          <small>V2</small>
        </a>
        <button
          className="workspace-picker"
          onClick={() => {
            setNav("settings");
          }}
        >
          <FolderKanban size={17} />
          <span>
            证券数据实验室<small>个人工作空间</small>
          </span>
          <ChevronDown size={14} />
        </button>
        <button
          className="nav-search"
          aria-label="搜索功能与模块"
          title="搜索功能与模块"
          onClick={() => setModal("search")}
        >
          <Search size={15} />
          <span>搜索功能与模块</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          aria-label="Data Agent"
          disabled={privatePreview && !agentDevelopmentPreview&&!privateServiceAgentPreview}
          title="Data Agent"
          className={
            "agent-entry " +
            (nav === "agent-center" ? "active" : "")
          }
          onClick={() => {
            setNav("agent-center");
            setAgentOpen(true);
          }}
        >
          <Bot size={17} />
          <span>Data Agent</span>
          <span className="ai-tag">AI</span>
        </button>
        <nav aria-label="主要功能">
          {groupNames.map((group) => (
            <section key={group}>
              <h2>{group}</h2>
              {status?.capabilities
                .filter((c) => c.group === group)
                .map((cap) => {
                  const Icon = icons[cap.id] ?? Boxes;
                  return (
                    <button
                      title={!previewModuleAllowed(cap.id) ? "此私有预览暂未接入；不代表模块已验收" : cap.name}
                      disabled={!previewModuleAllowed(cap.id)}
                      key={cap.id}
                      className={
                        "nav-link " + (nav === cap.id ? "selected" : "")
                      }
                      onClick={() => setNav(cap.id)}
                    >
                      <Icon size={17} />
                      <span>{cap.name}</span>
                      {cap.id === "development" && <span className="nav-dot" />}
                    </button>
                  );
                })}
            </section>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="user-avatar">
            {session.user?.displayName?.slice(0, 1) ?? "数"}
          </span>
          <div>
            <strong>
              {!coreReady ? "身份待核验" : status?.mode === "LOCAL_DEVELOPMENT"
                ? "本地开发者"
                : session.user?.displayName ?? "公开访客"}
            </strong>
            <small>
              {!coreReady ? "连接未确认 · 暂停写入" : status?.mode === "LOCAL_DEVELOPMENT"
                ? "合成数据 · 开发验证"
                : session.authenticated
                  ? `${session.role} · ${session.consumptionOnly ? "受邀接口消费" : session.publicationOnly ? "受邀发布试点" : session.readOnly ? "只读验收" : "受邀项目"}`
                  : "合成数据 · 只读浏览"}
            </small>
          </div>
          <button aria-label="查看运行设置" onClick={() => setNav("settings")}>
            <Settings2 size={16} />
          </button>
        </div>
      </aside>
      <main className={"main" + (nav === "development" ? " development-main" : "")}>
        <header className="topbar">
          <div className="breadcrumb">
            <span>证券数据实验室</span>
            <ChevronRight size={13} />
            <strong>{active?.name ?? "数据开发"}</strong>
          </div>
          <div className="top-actions">
            <span className="env-tag">
              <span />
              {!coreReady ? "身份待核验" : session.consumptionOnly ? "受邀接口消费" : session.publicationOnly ? "受邀发布试点" : session.readOnly ? "只读验收" : privatePreview ? "私有云端预览" : status?.mode === "LOCAL_DEVELOPMENT"
                ? "本地验证"
                : session.authenticated
                  ? "受邀会话"
                  : "公开浏览"}
            </span>
            {status?.mode === "PUBLIC_INVITATION" && <Suspense fallback={null}>
              <AuthSessionControls session={session} ready={coreReady && !identityChecking}
                onLogin={()=>setAuthOpen(true)} onLogout={logout} onRecheck={recheckIdentity}/>
            </Suspense>}
            <button title="帮助与验收标准" onClick={() => setNav("settings")}>
              <CircleHelp size={18} />
            </button>
            <span className="top-avatar">
              {session.user?.displayName?.slice(0, 1) ?? "数"}
            </span>
          </div>
        </header>
        {coreReadState !== "READY" && <div className={coreReadState === "ERROR" ? "error-banner" : "notice-banner"} role={coreReadState === "ERROR" ? "alert" : "status"}><div><strong>{coreReadState === "ERROR" ? "服务或身份读取未确认" : "正在确认服务与身份"}</strong>{coreError && <p>{coreError}</p>}</div>{coreReadState === "ERROR" && <button className="button" onClick={() => void reload()}>重新读取服务与身份</button>}</div>}
        {coreReady && moduleInputsRequired && (!moduleInputsReady || needsContexts && !contexts.length) && <div className={moduleInputError ? "error-banner" : "notice-banner"} role={moduleInputError ? "alert" : "status"}><div><strong>{moduleInputError ? "当前模块数据读取失败" : moduleInputsReady ? "没有可用业务上下文" : "正在读取当前模块所需数据"}</strong><p>{moduleInputError || (needsContexts ? "等待业务口径，暂不可开发。" : "历史列表尚未确认，不把加载中显示为空结果。")}</p></div>{(moduleInputError || moduleInputsReady) && <button className="button" disabled={!coreReady} onClick={() => void reloadModule()}>重新读取当前模块</button>}</div>}
        {session.readOnly && <div className="notice-banner" role="status">只读验收入口 · 已有账号可登录查看已保存结果；创建、运行、发布及新邀请暂未开放。不会因登录自动运行模型或 Spark。</div>}
        {!identityChecking && session.developmentOnly && !session.readOnly && <div className="notice-banner" role="status">受邀开发试点 · {session.developmentTaskOnly ? "仅续接指定既有任务及其关联代码与交付文件，原次数和费用预留不重置；其他任务只读" : "仅限一条新 Agent 任务、SQL 编辑运行及交付文件准备；历史任务只读"}，发布、全平台规划、邀请和接口凭证管理关闭。窗口截止 {session.developmentExpiresAt ? new Date(session.developmentExpiresAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}) : "未确认"}（北京时间），到期停止新计算并保留结果。</div>}
        {!identityChecking && session.publicationOnly && <div className="notice-banner" role="status"><div><strong>受邀发布试点 · 仅指定交付包的两个样例批次</strong><p>代码、需求和交付文件只读，不重新调用模型或演练；同一冻结业务日期运行两批，不代表两个交易日或生产调度。{canPublish ? "请核对下方指定版本并逐项审阅。" : "当前发布窗口未开放、已结束或此账号无发布权限；已有结果仍可查看。"}</p><small>窗口：{session.publicationStartsAt ? new Date(session.publicationStartsAt).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"}) : "未确认"} — {session.publicationExpiresAt ? new Date(session.publicationExpiresAt).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"}) : "未确认"}（北京时间）；邀请码及其他业务模块写入保持关闭。</small>{publicationTaskHref ? <a className="button" href={publicationTaskHref}>查看指定{session.manualPublicationOnly?"独立手工版本":session.publicationSource?.sourceKind==="MANUAL"?"人工版本":"任务"}与审阅范围</a>:<p>{session.manualPublicationOnly?"独立手工发布来源尚未确认，请重新读取身份与交付记录。":"指定发布来源尚未解析；请重新读取身份与包记录，不会回退到原 Agent 的其他版本。"}</p>}</div></div>}
        {!identityChecking && session.consumptionOnly && <aside className="notice-banner consumption-window-notice" aria-label="受邀接口消费窗口">
          <div><strong>受邀接口消费</strong><p>{servicesCanWrite ? "可发布两项 DAPI、一项 XAPI，签发一个测试应用。" : "仅可查看原消费记录。"}</p>
          <details><summary>时间与入口</summary>
            <p>{session.consumptionStartsAt ? new Date(session.consumptionStartsAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}) : "未确认"} 至 {session.consumptionExpiresAt ? new Date(session.consumptionExpiresAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"}) : "未确认"}（北京）。仅限指定批次，凭证到期失效。</p>
            {consumptionTaskHref&&<div className="invited-delivery-actions">{session.consumptionTaskId&&!session.manualConsumptionOnly&&<a className="button" href={`/v2/?module=agent-center&task=${encodeURIComponent(session.consumptionTaskId)}#agent-chat`}>在原对话核对接口消费</a>}<a className="button" href={consumptionTaskHref}>打开指定任务的接口交付</a></div>}
          </details></div>
        </aside>}
        {privatePreview && <div className="notice-banner" role="status">私有云端试用 · {privateServiceAgentPreview?'同源服务规划、原任务恢复和草稿确认':agentDevelopmentPreview ? "Agent 数据开发、SQL 编辑、真实运行与任务恢复" : "SQL 编辑、真实 Spark 运行和结果恢复"}{privateServicesPreview&&!privateServiceAgentPreview ? "、发布结果的数据服务消费" : ""}；具体操作仍受当前账号和窗口约束。临时访问通道到期后入口失效，已保存记录保留，未开放模块不代表已验收。</div>}
        {!identityChecking && session.servicePlanningOnly&&<div className="notice-banner" role="status">受控服务规划窗口 · 仅允许指定来源的规划与草稿确认，SQL/Spark开发、发布、邀请和调用凭证保持关闭。{session.servicePlanning?.enabled?'请在原发布结果的接口交付中保存需求并明确开始。':'当前账号、入口或窗口不允许新模型步骤；原记录仍可读取。'}</div>}
        {error && (
          <div role="alert" className="error-banner">
            <AlertCircle size={16} />
            <span>{error}</span>
            <button onClick={() => setError("")} aria-label="关闭错误提示">
              <X size={15} />
            </button>
          </div>
        )}
        {identityChecking && coreSnapshotKnown && <WorkbenchLoading label="正在核对当前会话权限，暂时隐藏已读内容…" />}
        {!coreSnapshotKnown || (startupPreview && !openingContexts.current.settled)
          ? startupPreview ?? <WorkbenchLoading />
          : <div hidden={identityChecking} inert={identityChecking} style={{display:identityChecking ? "none" : "contents"}}><Suspense key={viewEpoch} fallback={startupPreview ?? <WorkbenchLoading label="正在加载数舵工作台…" />}>
        {!previewModuleAllowed(nav) ? <div className="workbench-loading">此模块尚未接入私有预览。<button onClick={() => setNav("development")}>返回数据开发</button></div> : nav === "agent-center" ? new URLSearchParams(location.search).has("report_request") ?
          <AgentReportHistory api={api} local={localWorkbench} canWrite={canWrite} /> : (
          <>
          {(!privatePreview || privateServicesPreview) && <div className="development-language-v2" role="tablist" aria-label="Agent 工作台范围"><button role="tab" aria-selected={agentWorkspaceMode === "development"} disabled={agentDraftDirty} onClick={() => changeAgentTab("development")}>Agent 数据开发</button>{workbench.agentServiceHandoffAvailable && <button role="tab" aria-selected={agentWorkspaceMode === "services"} disabled={agentDraftDirty} onClick={()=>{setServiceLocation(serviceSourceFromLocation(window.location.href,true));setAgentWorkspaceMode("services");}}>接口交付</button>}{!privatePreview && <button role="tab" aria-selected={agentWorkspaceMode === "platform"} disabled={agentDraftDirty} onClick={() => changeAgentTab("platform")}>{workbench.runtimeMode === "PUBLIC_INVITATION" ? "Agent 对话" : "全平台任务规划"}</button>}{workbench.runtimeMode === "LOCAL_DEVELOPMENT" && !agentDraftDirty &&
          <a className="button" href="?module=agent-center&report_request=">历史报表</a>}</div>}
          {agentWorkspaceMode === "services" ? workbench.agentServiceHandoffAvailable || savedServicePlan ? <DataServicesWorkbench key={serviceWorkspaceKey} savedPlanOnly={savedServicePlan} grantRecoveryScope={serviceWorkspaceKey} api={api} canWrite={servicesCanWrite} privateCloud={workbench.cloudServices} runtimeMode={workbench.runtimeMode} cloudAccess={workbench.cloudAccess} consumptionScope={consumptionScope} sourceAgentTaskId={serviceTaskId} sourceBinding={sourceBinding} sourceBindingError={sourceBindingError} sourceBoundAgentPlansEnabled={status?.dataServices?.sourceBoundAgentPlansEnabled===true} sourceBoundAgentContextEnabled={status?.dataServices?.sourceBoundAgentContextEnabled===true} modelConfigured={status?.model?.configured===true} durableServiceAgentEnabled={status?.dataServices?.durableServiceAgentEnabled===true} durableServiceAgentReadEnabled={status?.dataServices?.durableServiceAgentReadEnabled===true} servicePlanningTransport={privateServiceAgentPreview} servicePlanningOnly={session.servicePlanningOnly===true} servicePlanning={session.servicePlanning} /> : <div className="workbench-loading" role="status">{workbench.unavailableReason}<button className="button" onClick={()=>setAgentWorkspaceMode("development")}>返回原任务</button></div> : agentWorkspaceMode === "development" ? <AgentDevelopmentWorkbench key={session.user?.id ?? "anonymous"} api={api} publicationReadAccess={publicationReadAccess} initialContextId={openingContextId} contexts={contexts.concat(status?.agentDevelopment?.fundContexts??[])} canWrite={canWrite} canPublish={canPublish} publicationTarget={publicationTarget} ready={coreReady && contextsReady && agentDevelopmentReadiness(status).ready} readinessReason={contextReadinessReason ?? agentDevelopmentReadiness(status).reason} backgroundAvailable={Boolean(status?.agentDevelopment?.eventBackgroundAvailable)} readOnly={session.readOnly || session.publicationOnly || session.consumptionOnly} backgroundFileRehearsalAvailable={status?.agentDevelopment?.backgroundFileRehearsalAvailable} fundPilotAvailable={status?.agentDevelopment?.fundPilotAvailable} taskOnly={session.developmentTaskOnly} targetTaskId={session.developmentTaskId} expectedSourceBinding={sourceBinding?.sourceKind==="AGENT"?sourceBinding:undefined} expectedManualSource={sourceBinding?.manualDeliveryTaskId?sourceBinding:undefined} expectedSourceError={sourceBindingError||(sourceBinding?.sourceKind==="MANUAL"&&!sourceBinding.manualDeliveryTaskId?"人工服务来源须从返回原人工版本入口查看，不回退到 Agent 当前版本。":undefined)} loading={coreReadState === "LOADING" || coreReady && !moduleInputsReady && !moduleInputError} privatePreview={privatePreview} runtimeMode={workbench.runtimeMode} onLogin={() => setAuthOpen(true)} onDirtyChange={setAgentDraftDirty} invitedChatLink={invitedChatLink} onReturnToInvitedChat={()=>changeAgentTab("platform")} onOpenServices={workbench.agentServiceHandoffAvailable ? openServiceHandoff : undefined} /> :
          <AgentCenter
            key={viewEpoch} api={api} local={localWorkbench&&!privatePreview}
            invited={!privatePreview&&workbench.runtimeMode==='PUBLIC_INVITATION'?{authenticated:session.authenticated,
              start:{developmentOnly:session.developmentOnly===true,taskOnly:session.developmentTaskOnly===true,requestOnly:session.developmentRequestOnly===true,
                canWrite,ready:coreReady&&contextsReady&&agentDevelopmentReadiness(status).ready&&status?.agentDevelopment?.invitedSqlStartSupported===true,startsAt:session.developmentStartsAt,
                deliverySupported:status?.agentDevelopment?.invitedTaskDeliverySupported===true,targetTaskId:session.developmentTaskId,
                publicationSupported:status?.agentDevelopment?.invitedTaskPublicationSupported===true,publicationTarget:canPublish?publicationTarget:undefined,
                consumptionSupported:workbench.cloudServices||session.readOnly===true,canConsume:servicesCanWrite&&session.consumptionOnly===true,consumptionScope,
                expiresAt:session.developmentExpiresAt,sessionExpiresAt:session.expiresAt,windowTaskId:session.developmentWindowTaskId,used:session.developmentWindowUsed,backgroundAvailable:status?.agentDevelopment?.eventBackgroundAvailable===true,backgroundFileRehearsalAvailable:status?.agentDevelopment?.backgroundFileRehearsalAvailable,contexts},
              observeDevelopment:session.authenticated&&session.developmentOnly===true&&!session.readOnly&&status?.agentDevelopment?.eventBackgroundAvailable===true&&
                publicationClock>=Date.parse(session.developmentStartsAt??'')&&publicationClock<Math.min(Date.parse(session.developmentExpiresAt??''),Date.parse(session.expiresAt??'')),
              onDirtyChange:setAgentDraftDirty,onLogin:()=>setAuthOpen(true),onEditor:href=>{history.replaceState(null,'',href);setAgentWorkspaceMode('development');}}:undefined}
            canWrite={canWrite && !session.developmentOnly}
            modelConfigured={Boolean(status?.model.configured)}
            contextId={contextId}
            currentSql={sql}
            currentPythonCode={pythonCode}
            developmentLanguage={developmentLanguage}
            onDevelopmentLanguageChange={setDevelopmentLanguage}
            onOpenDestination={(destination, handoffMessage, editorHref) => {
              if(editorHref){location.assign(editorHref);return;}
              if (handoffMessage) setAgentHandoff({ destination, message: handoffMessage });
              setNav(destination);
              setNotice(handoffMessage ? "已带入专业Agent草稿；请在模块内审阅后再发起。" : "已进入对应专业模块；后续动作仍需模块内资源与权限校验");
            }}
          />}
          </>
        ) : nav === "development" ? (
          <>
            <div className="development-language-v2" role="tablist" aria-label="数据开发语言">
              <button role="tab" aria-selected={developmentLanguage === "SQL"} className={developmentLanguage === "SQL" ? "active" : ""} onClick={() => setDevelopmentLanguage("SQL")}>Spark SQL</button>
              <button role="tab" disabled={privatePreview || context?.capabilities?.agentDevelopment === false} title={privatePreview ? "云端 Python 尚未接入此预览" : context?.capabilities?.agentDevelopment === false ? "当前口径仅支持 Spark SQL" : undefined} aria-selected={developmentLanguage === "PYTHON"} className={developmentLanguage === "PYTHON" ? "active" : ""} onClick={() => setDevelopmentLanguage("PYTHON")}>Python</button>
              <span>{developmentLanguage === "SQL" ? "Apache Spark 3.5.9" : "受限CPython · 本机实际执行"}</span>
            </div>
            {developmentLanguage === "PYTHON" ? (
              <PythonWorkbench
                api={api}
                contextId={contextId}
                canWrite={canWrite}
                available={status?.python?.available === true}
                code={pythonCode}
                onCodeChange={setPythonCode}
              />
            ) : (
              <>
            <div className="page-heading">
              <div>
                <div className="eyebrow">
                  <span /> DATA DEVELOPMENT
                </div>
                <h1>
                  {context?.outputContract?.name??"客户资产 T+1"} <span className="draft-badge">开发中</span>
                </h1>
                <p>在已知数据与业务口径下，编写、执行并验证 SQL。</p>
              </div>
              <div className="heading-actions">
                <button className="button" onClick={() => setModal("versions")}>
                  <History size={15} />
                  版本 <span>{revisions.length}</span>
                </button>
                <button
                  className="icon-button"
                  disabled={privatePreview}
                  aria-label={context?.outputContract ? (agentOpen?"收起口径说明":"展开口径说明") : (agentOpen ? "收起 Agent" : "展开 Agent")}
                  onClick={() => setAgentOpen(!agentOpen)}
                >
                  {agentOpen ? (
                    <PanelRightClose size={18} />
                  ) : (
                    <PanelRightOpen size={18} />
                  )}
                </button>
              </div>
            </div>
            <div className="journey" aria-label="开发流程">
              <span className="done">
                <Check size={13} />
                选择上下文
              </span>
              <ChevronRight size={12} />
              <span className="current">02 编写与调试</span>
              <ChevronRight size={12} />
              <span
                className={
                  run?.status === "SUCCEEDED" && resultIsCurrent ? "done" : ""
                }
              >
                03 核验结果
              </span>
              <ChevronRight size={12} />
              <span title={context?.outputContract?"此口径的发布能力以交付核验为准":"M2：本机计时发布已验证；云端公网部署仍待验收"}>
                04 发布交付 <small>{context?.outputContract?"待适配":"M2"}</small>
              </span>
              <div className="journey-end">
                <Database size={13} />
                {context?.tables.length ?? 0} 张样例表 · {totalRows} 行
              </div>
            </div>
            <div className={"work-area " + (agentOpen ? "with-agent" : "")}>
              <section className={"studio "+(context?.outputContract?"distribution-studio":"")}>
                <div className="studio-top">
                  <div className="file-tab">
                    <FileCode2 size={15} />
                    <strong>{context?.outputContract ? context.outputContract.referenceFile ?? (context.outputContract.id.includes("industry")?"holdings_industry.sql":"holdings_asset_class.sql") : "customer_assets.sql"}</strong>
                    {dirty && (
                      <span className="unsaved-dot" title="编辑已修改" />
                    )}
                  </div>
                  <span>Spark SQL</span>
                </div>
                <div className="editor-toolbar">
                  <label>
                    <Database size={14} />
                    <select
                      aria-label="输入数据版本"
                      value={contextId}
                      onChange={(e) => switchContext(e.target.value)}
                    >
                      {contexts.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="toolbar-actions">
                    {context?.outputContract && context.referenceSql && <button onClick={()=>{const reference=context.referenceSql;if(!reference)return;if(sql!==original&&!window.confirm("当前代码尚未保存，载入参考 SQL 会替换编辑器内容。继续吗？"))return;setSql(reference);setOriginal(reference);setRun(undefined);setNotice("已载入当前口径的参考 SQL，运行后会核对独立断言。");}}>载入此口径参考 SQL</button>}
                    <button
                      title="查看与参考版本的差异"
                      className={diff ? "on" : ""}
                      onClick={() => setDiff(!diff)}
                    >
                      <GitCompareArrows size={15} />
                      <span>差异</span>
                    </button>
                    <button
                      title="撤销至载入版本"
                      onClick={() => {
                        setSql(original);
                        setNotice("已恢复载入版本");
                      }}
                    >
                      <Undo2 size={15} />
                    </button>
                    <button
                      onClick={saveClick}
                      disabled={busy || !canWrite}
                      title="保存代码版本"
                    >
                      <Save size={15} />
                    </button>
                    <button
                      className="run-button"
                      onClick={execute}
                      disabled={
                        busy ||
                        isPending(run?.status) ||
                        !status?.spark.available ||
                        !canWrite
                      }
                    >
                      {isPending(run?.status) ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <Play size={14} />
                      )}
                      <span>
                        {isPending(run?.status) ? "执行中" : "运行 SQL"}
                      </span>
                    </button>
                  </div>
                </div>
                <div className="editor-region">
                  <Suspense
                    fallback={
                      <textarea
                        aria-label="SQL 编辑器"
                        value={sql}
                        readOnly={!canWrite}
                        onChange={(e) => setSql(e.target.value)}
                      />
                    }
                  >
                    {sql && (
                      <SqlEditor
                        value={sql}
                        original={original}
                        onChange={setSql}
                        diff={diff}
                        readOnly={!canWrite}
                      />
                    )}
                  </Suspense>
                </div>
                <div className="editor-status">
                  <span>
                    <CheckCircle2 size={12} />
                    {canWrite ? "参考 SQL 可人工编辑" : "代码只读；请查看已保存版本"}
                  </span>
                  <span>UTF-8 · Spark SQL · {sql.split("\n").length} 行</span>
                </div>
                <section className="result-panel">
                  <div className="result-toolbar">
                    <div role="tablist" aria-label="运行结果视图">
                      {["结果", "验证", "日志", "运行记录"].map((label) => (
                        <button
                          role="tab"
                          aria-selected={tab === label}
                          className={tab === label ? "active" : ""}
                          key={label}
                          onClick={() => setTab(label)}
                        >
                          {label}
                          {label === "结果" && run?.rows && (
                            <small>{run.rows.length}</small>
                          )}
                        </button>
                      ))}
                    </div>
                    <div className="run-meta">
                      {run && (
                        <span
                          className={
                            "status-pill " +
                            (resultIsCurrent
                              ? run.status.toLowerCase()
                              : "stale")
                          }
                        >
                          {resultIsCurrent
                            ? (labels[run.status] ?? run.status)
                            : "历史结果"}
                        </span>
                      )}
                      {run?.durationMs && (
                        <span>{(run.durationMs / 1000).toFixed(1)}s</span>
                      )}
                      {isPending(run?.status) && (
                        <button
                          aria-label="取消运行"
                          disabled={!canWrite}
                          onClick={async () => {
                            if (!canWrite) return;
                            try {
                              setRun(
                                await api<Run>(
                                  "/runs/" + run?.id + "/cancel",
                                  {},
                                ),
                              );
                            } catch (e) {
                              setError((e as Error).message);
                            }
                          }}
                        >
                          <Square size={13} />
                        </button>
                      )}
                      <button
                        title="导出验证包"
                        aria-label="导出验证包"
                        disabled={run?.status !== "SUCCEEDED"}
                        onClick={download}
                      >
                        <ArrowDownToLine size={15} />
                      </button>
                    </div>
                  </div>
                  <div className="result-body" ref={resultBodyRef}>
                    {run && tab !== "运行记录" && (
                      <div
                        className={
                          "run-reference " + (resultIsCurrent ? "" : "stale")
                        }
                      >
                        <span>
                          版本{" "}
                          {runRevision?.hash.slice(0, 8) ??
                            run.revisionId.slice(0, 8)}{" "}
                          · 批次 {run.id.slice(0, 8)}
                        </span>
                        {!resultIsCurrent && (
                          <strong>
                            代码、上下文或验证范围已变更，请重新运行核验
                          </strong>
                        )}
                      </div>
                    )}
                    {tab === "结果" &&
                      (run?.rows ? (
                        <>
                          <table className={contexts.find(c=>c.id===run.contextId)?.outputContract?"distribution-result-table":undefined}>
                            <thead>
                              <tr>
                                <th>#</th>
                                {run.columns?.map((c) => (
                                  <th key={c.name}>
                                    {contexts.find(v=>v.id===run.contextId)?.outputContract?.fields.find(f=>f.name===c.name)?.label??c.name}
                                    <small>{c.name} · {c.type}</small>
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {run.rows.map((row, i) => (
                                <tr key={i}>
                                  <td>{i + 1}</td>
                                  {run.columns?.map((c) => (
                                    <td key={c.name}>
                                      {String(row[c.name] ?? "NULL")}
                                    </td>
                                  ))}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <div className="table-foot">
                            <span>
                              <ShieldCheck size={12} />
                              {contexts.find(c=>c.id===run.contextId)?.capabilities?.agentDevelopment===false ? "当前样例授权的虚构组合" : "仅当前上下文的合成客户"}
                            </span>
                            <span>
                              {run.engine} {run.engineVersion}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="empty-result">
                          {isPending(run?.status) ? (
                            <LoaderCircle size={27} className="spin" />
                          ) : (
                            <Terminal size={27} />
                          )}
                          <strong>
                            {run?.error ??
                              (isPending(run?.status)
                                ? "Spark 正在后台执行"
                                : "运行代码，查看真实结果")}
                          </strong>
                          <p>
                            {isPending(run?.status)
                              ? "你可以继续浏览；运行状态会自动保存。"
                              : "每次执行会记录代码版本，并用独立业务断言核验结果。"}
                          </p>
                        </div>
                      ))}
                    {tab === "验证" &&
                      (run?.validation ? (
                        <div
                          className={
                            "validation-list " +
                            (run.validation.passed ? "passed" : "failed")
                          }
                        >
                          {contexts.find(c=>c.id===run.contextId)?.outputContract&&<p>{contexts.find(c=>c.id===run.contextId)?.definition}</p>}
                          <h3>
                            {run.validation.passed
                              ? "独立业务断言通过"
                              : "结果需要修正"}
                          </h3>
                          {!run.validation.passed && (
                            <p>
                              以下为本次核验范围，并非全部通过；具体问题见下方。
                            </p>
                          )}
                          {run.validation.regressions?.map((check) => (
                            <div key={check.contextId}>
                              {check.passed ? (
                                <CheckCircle2 size={15} />
                              ) : (
                                <AlertCircle size={15} />
                              )}
                              <span>
                                {check.name} ·{" "}
                                {check.passed ? "通过" : "未通过"}
                              </span>
                            </div>
                          ))}
                          {run.validation.assertions.map((item) => (
                            <div key={item}>
                              {run.validation!.passed ? (
                                <CheckCircle2 size={15} />
                              ) : (
                                <Circle size={15} />
                              )}
                              {item}
                            </div>
                          ))}
                          {run.validation.issues.map((item) => (
                            <p className="validation-error" key={item}>
                              {item}
                            </p>
                          ))}
                        </div>
                      ) : (
                        <div className="empty-result">
                          <ListChecks size={27} />
                          <strong>运行后生成验证报告</strong>
                          <p>按当前业务口径核对输出、范围和独立断言。</p>
                        </div>
                      ))}
                    {tab === "日志" && (
                      <pre className="log-text">
                        <Suspense fallback="正在读取运行日志…"><RunLogContent run={run} /></Suspense>
                      </pre>
                    )}
                    {tab === "运行记录" && (
                      <div className="run-history">
                        {runs.length ? (
                          runs.map((r) => (
                            <button
                              key={r.id}
                              onClick={() => {
                                setRun(r);
                                setTab("结果");
                              }}
                            >
                              <span
                                className={
                                  "status-pill " + r.status.toLowerCase()
                                }
                              >
                                {labels[r.status]}
                              </span>
                              <span>{r.id.slice(0, 8)}</span>
                              <span>{time(r.createdAt)}</span>
                              <ArrowUpRight size={14} />
                            </button>
                          ))
                        ) : (
                          <div className="empty-result">
                            <History size={25} />
                            <strong>还没有执行记录</strong>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              </section>
              {agentOpen && context?.outputContract && <SqlContractScope title={context.outputContract.name}
                definition={context.definition} industry={context.outputContract.id.includes("industry")}
                onDelivery={context.capabilities?.agentDevelopment===false && context.capabilities.delivery && resultIsCurrent && run?.status==="SUCCEEDED"
                  ? () => { setDeliverySourceId(run.id); setNav("schedules"); } : undefined}
                onAgent={context.capabilities?.agentDevelopment===false ? undefined : () => setNav("agent-center")} />}
              {agentOpen && !context?.outputContract && (
                <aside className="agent-panel">
                  <header>
                    <span className="agent-icon">
                      <Bot size={20} />
                    </span>
                    <div>
                      <strong>Data Agent</strong>
                      <small>与当前代码和上下文协作</small>
                    </div>
                    <button
                      aria-label="收起 Agent 面板"
                      onClick={() => setAgentOpen(false)}
                    >
                      <X size={17} />
                    </button>
                  </header>
                  <div className="agent-content">
                    <div className="assistant-message">
                      <span className="mini-agent">
                        <Bot size={15} />
                      </span>
                      <div>
                        <strong>从业务目标，到可验证的代码。</strong>
                        <p>
                          我会基于你选择的表结构与口径编写
                          SQL，读取执行结果，并在限定次数内修正问题。
                        </p>
                      </div>
                    </div>
                    <div className="context-card">
                      <div>
                        <span>
                          <Layers3 size={14} />
                          已关联上下文
                        </span>
                        <small>{context?.tables.length ?? 0} 张表</small>
                      </div>
                      {context?.tables.map((t) => (
                        <button
                          key={t.name}
                          onClick={() => {
                            setExpanded(t.name);
                            setNav("assets");
                          }}
                        >
                          <Table2 size={13} />
                          <code>{t.name}</code>
                          <small>{t.columns.length} 字段</small>
                          <ChevronRight size={12} />
                        </button>
                      ))}
                      <p>
                        <ShieldCheck size={13} />
                        已定义：现金独立聚合、持仓去重
                      </p>
                    </div>
                    <p className="section-caption">你可以这样开始</p>
                    <div className="prompt-list">
                      {[
                        "检查当前 SQL 是否会重复累计现金",
                        "完善客户总资产计算，并执行验证",
                        "检查证券去重逻辑，修正后重新运行",
                      ].map((prompt) => (
                        <button key={prompt} onClick={() => setMessage(prompt)}>
                          <span>{prompt}</span>
                          <ArrowUpRight size={14} />
                        </button>
                      ))}
                    </div>
                    {agentTask && (
                      <div className="agent-task">
                        {status?.validationContract &&
                          agentTask.validationContractId !==
                            validationFamilyForContextId(agentTask.contextId??contextId)?.id && (
                            <p className="validation-error">
                              该委托使用旧验证范围，需要重新核验。
                            </p>
                          )}
                        {isPending(agentTask.status) && (
                          <button
                            className="button"
                            disabled={!canWrite}
                            onClick={async () => {
                              if (!canWrite) return;
                              try {
                                setAgentTask(
                                  await api<AgentTask>(
                                    "/agent/tasks/" + agentTask.id + "/cancel",
                                    {},
                                  ),
                                );
                              } catch (e) {
                                setError((e as Error).message);
                              }
                            }}
                          >
                            停止委托
                            <Square size={13} />
                          </button>
                        )}
                        <div>
                          <strong>最近的委托</strong>
                          <span
                            className={
                              "status-pill " + agentTask.status.toLowerCase()
                            }
                          >
                            {labels[agentTask.status]}
                          </span>
                        </div>
                        <p>{agentTask.message}</p>
                        {agentTask.attempts.map((a) => (
                          <p key={a.attempt}>
                            第 {a.attempt} 次 · {labels[a.status]}
                          </p>
                        ))}
                        <button
                          className="button agent-journey-refresh-v2"
                          onClick={async () => {
                            try {
                              setAgentJourney(
                                await api<AgentJourney>(
                                  `/agent/tasks/${agentTask.id}/journey`,
                                ),
                              );
                            } catch (cause) {
                              setError((cause as Error).message);
                            }
                          }}
                        >
                          查看/刷新七阶段证据
                          <ArrowRight size={13} />
                        </button>
                        {agentJourney?.taskId === agentTask.id && (
                          <section className="agent-journey-v2" aria-label="Agent七阶段证据旅程">
                            <header>
                              <strong>从需求到监控</strong>
                              <span>{agentJourney.localEvidenceComplete ? "本机证据完整" : "仍有待完成阶段"}</span>
                            </header>
                            <ol>
                              {agentJourney.stages.map((item, index) => (
                                <li key={item.id} className={item.status.toLowerCase()}>
                                  <span>{index + 1}</span>
                                  <details>
                                    <summary>
                                      <strong>{item.label}</strong>
                                      <small>{item.status === "SUCCEEDED" ? "完成" : item.status === "HISTORICAL" ? "历史状态" : item.status === "FAILED" ? "失败" : item.status === "UNVERIFIED" ? "证据不足" : "待完成"} · {journeyActors[item.actor] ?? "责任待核对"}</small>
                                    </summary>
                                    <p>{item.note}</p>
                                    <code>{Object.entries(item.evidence)
                                      .filter(([key, value]) => /(?:Id|Hash|model)/.test(key) && typeof value === "string" && value)
                                      .slice(0, 2)
                                      .map(([key, value]) => `${key}:${String(value).slice(0, 12)}`)
                                      .join(" · ")}</code>
                                  </details>
                                </li>
                              ))}
                            </ol>
                            <footer>{agentJourney.notice}</footer>
                          </section>
                        )}
                        {agentTask.status === "SUCCEEDED" &&
                          agentTask.validationContractId === validationFamilyForContextId(agentTask.contextId??contextId)?.id && (
                          <section className="agent-delivery-progress-v2" aria-label="Agent交付准备">
                            <strong>{agentDelivery?.status === "SUCCEEDED" ? "交付文件已准备" : "下一步：交付文件准备"}</strong>
                            <p>复用该委托已验证的代码版本，自动生成不可变调度/部署文件并实际按文件演练；不审批或发布。</p>
                            {(!agentDelivery || agentDelivery.sourceAgentTaskId !== agentTask.id || agentDelivery.status === "FAILED" || agentDelivery.status === "INTERRUPTED") && (
                              <button
                                className="button primary"
                                disabled={!canWrite || busy}
                                onClick={async () => {
                                  setBusy(true);
                                  setError("");
                                  try {
                                    setAgentDelivery(await api<AgentDeliveryTask>(
                                      `/agent/tasks/${agentTask.id}/prepare-delivery`,
                                      {},
                                    ));
                                  } catch (cause) {
                                    setError((cause as Error).message);
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                              >
                                <Package size={13} />Agent继续准备并演练
                              </button>
                            )}
                            {agentDelivery?.sourceAgentTaskId === agentTask.id && (
                              <div className="agent-delivery-status-v2" role="status">
                                <span className={`status-pill ${agentDelivery.status.toLowerCase()}`}>{agentDelivery.status === "SUCCEEDED" ? "准备已验证" : labels[agentDelivery.status]}</span>
                                <small>{deliveryStageLabels[agentDelivery.stage] ?? agentDelivery.stage}</small>
                                {agentDelivery.packageDigest && <code>包摘要 {agentDelivery.packageDigest.slice(0, 12)}</code>}
                                {agentDelivery.error && <p>{agentDelivery.error}</p>}
                                {agentDelivery.status === "SUCCEEDED" && agentDelivery.actualExecution && (
                                  <button className="button" onClick={() => {
                                    setDeliverySourceId(agentDelivery.sourceRunId);
                                    setNav("schedules");
                                  }}>审阅交付包再决定审批<ArrowRight size={13} /></button>
                                )}
                              </div>
                            )}
                          </section>
                        )}
                        {agentTask.explanation && (
                          <p>{agentTask.explanation}</p>
                        )}
                        {agentTask.error && (
                          <p className="validation-error">{agentTask.error}</p>
                        )}
                        {agentTask.status === "SUCCEEDED" &&
                          agentTask.validationContractId ===
                            validationFamilyForContextId(agentTask.contextId??contextId)?.id && (
                            <button
                              className="button"
                              title="基于该委托已验证的代码版本，不包含未保存修改"
                              onClick={() => {
                                setDeliverySourceId(
                                  agentTask.attempts.at(-1)?.runId ?? "",
                                );
                                setNav("schedules");
                              }}
                            >
                              {agentDelivery?.sourceAgentTaskId === agentTask.id && agentDelivery.status === "SUCCEEDED"
                                ? "查看经典手动交付流程"
                                : "生成该版本交付包"}
                              <ArrowRight size={15} />
                            </button>
                          )}
                        {agentTask.sql && !isPending(agentTask.status) && (
                          <button
                            className="button"
                            onClick={async () => {
                              setOriginal(sql);
                              setSql(agentTask.sql!);
                              setDiff(true);
                              setNotice("已打开 Agent 产物差异");
                              const last = agentTask.attempts.at(-1);
                              if (last)
                                try {
                                  setRun(await api<Run>("/runs/" + last.runId));
                                  setTab("结果");
                                } catch (error) {
                                  setError((error as Error).message);
                                }
                            }}
                          >
                            审阅生成代码
                            <GitCompareArrows size={14} />
                          </button>
                        )}
                      </div>
                    )}
                    {!status?.model.configured && (
                      <div className="model-notice">
                        <CircleHelp size={16} />
                        <div>
                          <strong>模型服务待连接</strong>
                          <p>
                            参考 SQL 可直接编辑运行。连接模型后即可委托 Agent
                            自动编写与修正。
                          </p>
                          <button onClick={() => setNav("settings")}>
                            查看配置方法
                            <ArrowRight size={13} />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  <form
                    className="agent-composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      send();
                    }}
                  >
                    <textarea
                      aria-label="向 Data Agent 描述需求"
                      value={message}
                      readOnly={!canWrite}
                      onChange={(e) => setMessage(e.target.value)}
                      placeholder="描述你希望生成、修改或检查的代码…"
                      rows={3}
                    />
                    <div>
                      <span>
                        <span
                          className={
                            "connection-dot " +
                            (status?.model.configured ? "online" : "")
                          }
                        />
                        {status?.model.configured
                          ? status.model.model
                          : "尚未连接模型"}
                      </span>
                      <button
                        type="submit"
                        aria-label="委托 Agent"
                        disabled={
                          busy ||
                          isPending(agentTask?.status) ||
                          !canWrite ||
                          !status?.model.configured ||
                          message.trim().length < 4
                        }
                      >
                        <Send size={15} />
                      </button>
                    </div>
                  </form>
                  <small className="agent-footer">
                    生成 → 执行 → 核验 · 最多 3 次修正
                    <span className="agent-scope-note">
                      {agentDelivery?.sourceAgentTaskId === agentTask?.id && agentDelivery?.status === "SUCCEEDED"
                        ? "代码和交付文件已真实验证；审批、上线与监控仍待审阅"
                        : "当前仅代码阶段；完整 E2E 还需调度、部署、上线与监控"}
                    </span>
                  </small>
                </aside>
              )}
            </div>
              </>
            )}
          </>
        ) : (
          <section className="module-page">
            <div className="eyebrow">
              {active?.group} / {active?.stage}
            </div>
            <h1>{active?.name}</h1>
            <p className="module-subtitle">{active?.description}</p>
            {nav === "services" ? (
              location.hash === "#release-batch-consumption" ? <BatchServiceHistory key={viewEpoch} api={api} workspaceAvailable={workbench.servicesAvailable} /> :
              workbench.servicesAvailable ? <DataServicesWorkbench key={serviceWorkspaceKey} grantRecoveryScope={serviceWorkspaceKey} api={api} canWrite={servicesCanWrite} privateCloud={workbench.cloudServices} runtimeMode={workbench.runtimeMode} cloudAccess={workbench.cloudAccess} consumptionScope={consumptionScope} sourceAgentTaskId={serviceTaskId} sourceBinding={sourceBinding} sourceBindingError={sourceBindingError} sourceBoundAgentPlansEnabled={status?.dataServices?.sourceBoundAgentPlansEnabled===true} sourceBoundAgentContextEnabled={status?.dataServices?.sourceBoundAgentContextEnabled===true} modelConfigured={status?.model?.configured===true} durableServiceAgentEnabled={status?.dataServices?.durableServiceAgentEnabled===true} durableServiceAgentReadEnabled={status?.dataServices?.durableServiceAgentReadEnabled===true} servicePlanningTransport={privateServiceAgentPreview} servicePlanningOnly={session.servicePlanningOnly===true} servicePlanning={session.servicePlanning} /> : <div className="workbench-loading" role="status">{workbench.unavailableReason}</div>
            ) : nav === "sources" || nav === "sync" ? (
              <IngestionWorkbench
                api={api}
                activeModule={nav}
                canWrite={Boolean(canWrite)}
                serverMysqlConfigured={status?.ingestion?.serverMysql?.configured === true}
                serverMysqlSyncEnabled={status?.ingestion?.serverMysql?.supportsOfflineSync === true}
                localChangelog={localWorkbench}
                onModuleChange={setNav}
              />
            ) : nav === "schedules" ? (
              <DeliveryWorkbench
                api={api}
                runs={runs}
                sourceRunId={deliverySourceId || undefined}
                calendarEnabled={localWorkbench}
                canWrite={Boolean(canWrite)}
                onBack={() => setNav("development")}
              />
            ) : nav === "assets" ? (
              <AssetWorkbench
                api={api}
                canWrite={Boolean(canWrite)}
                initialAssetId={expanded ? `fixture:${expanded}` : undefined}
                handoffMessage={agentHandoff?.destination === "assets" ? agentHandoff.message : undefined}
              />
            ) : nav === "quality" ? (
              <QualityWorkbench api={api} canWrite={canWrite} local={localWorkbench} />
            ) : nav === "security" ? (
              <SecurityWorkbench api={api} canWrite={Boolean(canWrite)} />
            ) : nav === "reports" ? (
              <ReportsWorkbench local={localWorkbench&&!privatePreview} api={api} canWrite={Boolean(canWrite)} handoffMessage={agentHandoff?.destination === "reports" ? agentHandoff.message : undefined} />
            ) : nav === "ops" ? (
              <OperationsWorkbench api={api} publicationReadAccess={publicationReadAccess} onLogin={() => setAuthOpen(true)} canWrite={Boolean(canWrite)} showLiveEvaluation={status?.mode === "LOCAL_DEVELOPMENT" && !privatePreview} />
            ) : nav === "settings" ? (
              <>
                <div className="settings-grid">
                  <article>
                    <Code2 size={23} />
                    <h3>SQL 执行引擎</h3>
                    <span
                      className={
                        "status-pill " +
                        (status?.spark.available ? "succeeded" : "failed")
                      }
                    >
                      {status?.spark.available
                        ? runs.some(
                            (r) =>
                              r.status === "SUCCEEDED" &&
                              r.engine === "Apache Spark" &&
                              r.engineVersion !== "TEST_DOUBLE",
                          )
                          ? "已有真实执行记录"
                          : "环境已安装，待运行核验"
                        : "待安装"}
                    </span>
                    <p>
                      Apache Spark · {status?.spark.isolation === "REMOTE_FUNCTION"
                        ? "远程隔离 Worker"
                        : "本地执行单元"}
                    </p>
                    <code>
                      {status?.spark.isolation === "REMOTE_FUNCTION"
                        ? status.spark.healthVerified
                          ? "远程健康检查通过"
                          : "远程端点未通过健康检查"
                        : "npm run v2:bootstrap"}
                    </code>
                  </article>
                  <article>
                    <Bot size={23} />
                    <h3>模型服务</h3>
                    <span
                      className={
                        "status-pill " +
                        (status?.model.configured ? "succeeded" : "queued")
                      }
                    >
                      {status?.model.configured
                        ? status.model.connectionVerified
                          ? "连接已验证"
                          : "已保存，连接未验证"
                        : "尚未保存密钥"}
                    </span>
                    <p>{status?.model.model}</p>
                    <code>DASHSCOPE_API_KEY</code>
                  </article>
                  <article>
                    <Database size={23} />
                    <h3>平台元数据库</h3>
                    <span
                      className={`status-pill ${status?.metadata.cloudVerified ? "succeeded" : "queued"}`}
                    >
                      {status?.metadata.cloudVerified
                        ? "云端持久化已连接"
                        : "本地 SQLite"}
                    </span>
                    <p>
                      {status?.metadata.driver === "mysql-project-snapshot-cas"
                        ? "MySQL元数据 · OSS业务状态"
                        : "独立存储版本和后台运行"}
                    </p>
                    <code>{status?.metadata.driver ?? "sqlite"}</code>
                    <small>
                      {status?.metadata.cloudVerified
                        ? status?.artifacts?.cloudVerified
                          ? "OSS不可变产物已实际核验"
                          : "OSS状态已连接，产物待首次实际核验"
                        : "云端 MySQL / OSS 尚未验收"}
                    </small>
                  </article>
                  <article>
                    <CircleDollarSign size={23} />
                    <h3>月度预算门</h3>
                    {(status?.mode === "LOCAL_DEVELOPMENT" || (session.authenticated && session.role === "ADMIN")) && status?.budget ? <>
                    <span
                      className={`status-pill ${status?.budget?.enforced === "ALLOW" ? "succeeded" : "failed"}`}
                    >
                      {status?.budget?.enforced === "ALLOW"
                        ? "允许"
                        : status?.budget?.enforced === "HARD_STOP"
                          ? "硬停止"
                          : "资源停止"}
                    </span>
                    <p>
                      模型估算 ¥
                      {status?.budget?.model.estimatedCostCny.toFixed(3) ?? "0.000"}
                      / ¥{status?.budget?.model.limitCny ?? 50}
                    </p>
                    <code>
                      Spark {status?.budget?.remoteSpark.runCount ?? 0}/
                      {status?.budget?.remoteSpark.runLimit ?? 200} 次 · 硬上限 ¥
                      {status?.budget?.hardLimitCny ?? 200}
                    </code>
                    <small>
                      {status?.budget?.account.source === "NOT_CONNECTED"
                        ? "账号账单尚未接入，不能证明全站费用"
                        : `账号已核验 ¥${status?.budget?.account.observedSpendCny}`}
                    </small>
                    </> : <p>费用与用量仅项目管理员可见；未读取到数据时不展示金额。</p>}
                  </article>
                </div>
                {coreReady && status?.mode !== "LOCAL_DEVELOPMENT" && !session.readOnly && !session.developmentOnly && !session.publicationOnly && !session.consumptionOnly &&
                  session.role === "ADMIN" && <InvitationPanel api={api} />}
                {coreReady && status?.mode !== "LOCAL_DEVELOPMENT" &&
                  session.authenticated && (
                    <ChangePasswordPanel
                      api={api}
                      businessReadOnly={Boolean(session.readOnly)}
                      onChanged={(next) => {
                        resetSessionBoundary();
                        setSession(next);
                        updateNotice("密码已更新，此前登录会话均已撤销");
                        void reload().catch((cause) => setError(cause.message));
                      }}
                    />
                  )}
                <div className="definition-card">
                  <h3>连接真实模型服务</h3>
                  <p>
                    {status?.mode === "LOCAL_DEVELOPMENT"
                      ? "在百炼北京地域获取本项目专用 API Key，然后在下方粘贴。仅保存密钥，不会自动调用收费模型；不要使用公司凭证。"
                      : "公网部署的模型密钥只能由服务端秘密管理配置，浏览器与受邀用户均不能写入或读取。"}
                  </p>
                  <a
                    className="button"
                    href="https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    打开百炼 API Key 页面
                    <ArrowUpRight size={14} />
                  </a>
                  {status?.mode === "LOCAL_DEVELOPMENT" ? (
                  <form
                    className="model-key-form"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      setBusy(true);
                      setError("");
                      setModelSaveError("");
                      setModelSaved(false);
                      try {
                        const saved = await api<{ configured: boolean }>(
                          "/settings/model-key",
                          { apiKey: modelKey },
                        );
                        if (!saved.configured)
                          throw new Error(
                            "服务未确认保存成功，输入内容已保留。",
                          );
                        setModelKey("");
                        setStatus((previous) =>
                          previous
                            ? {
                                ...previous,
                                model: {
                                  ...previous.model,
                                  configured: true,
                                  connectionVerified: false,
                                  verifiedAt: null,
                                },
                              }
                            : previous,
                        );
                        setModelSaved(true);
                        setNotice("密钥已保存在本机；真实模型能力仍需实测");
                      } catch (e) {
                        setError((e as Error).message);
                        setModelSaveError((e as Error).message);
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <label htmlFor="model-key">百炼 API Key</label>
                    <div>
                      <input
                        id="model-key"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={modelKey}
                        onChange={(event) => setModelKey(event.target.value)}
                        placeholder="只在本机输入，不发送到聊天"
                        disabled={!canWrite}
                      />
                      <button
                        className="button primary"
                        type="submit"
                        disabled={busy || !canWrite}
                      >
                        {busy ? "正在保存…" : "保存到本机"}
                      </button>
                    </div>
                    {modelSaveError && (
                      <p role="alert" className="model-key-error">
                        {modelSaveError}
                      </p>
                    )}
                    {modelSaved && (
                      <p role="status" className="model-key-success">
                        已保存到本机。模型尚未调用验证，可以返回开发页试运行。
                      </p>
                    )}
                    <small>
                      保存为项目内仅本人可读写的
                      .env.local；不回显、不写入任务记录、不提交
                      Git。公网模式禁用此入口。
                    </small>
                  </form>
                  ) : (
                    <div className="public-model-boundary-v2">
                      <ShieldCheck size={17} />
                      <div>
                        <strong>网页密钥入口已关闭</strong>
                        <p>
                          部署管理员在云端秘密管理中配置；项目成员只能看到“已配置/未配置”，不能看到或替换值。
                        </p>
                      </div>
                    </div>
                  )}
                  <p>
                    本地开发运行：npm run
                    v2:dev。公网写入将在邀请认证、隔离执行与预算验收后开放。
                  </p>
                  <small>
                    计划约束：200 元/月以内 · 内地部署与域名备案 · 少量受邀用户
                  </small>
                </div>
                <CloudReadinessPanel api={api} />
              </>
            ) : (
              <PlannedModuleCard active={active} services={nav==="services"} onDevelop={()=>setNav("development")} />
            )}
          </section>
        )}
        </Suspense></div>}
        <footer className="statusbar">
          <span>
            <span className={"connection-dot " + (coreReady ? "online" : "")} />
            {coreReady ? "服务与身份已确认" : coreReadState === "ERROR" ? "连接未确认" : "正在连接服务"}
          </span>
          <span>经典中台 × Data Agent</span>
          <span className="statusbar-right">
            合成证券数据 · {!coreReady ? "身份状态待核验" : status?.mode === "LOCAL_DEVELOPMENT" ? "本地开发验证" : session.authenticated ? "受邀项目会话" : "公开只读演示"}
          </span>
        </footer>
        {status?.site?.icpNumber && (
          <footer className="site-registration" aria-label="网站备案信息">
            {status.site.registeredName && <span>{status.site.registeredName} · 数舵</span>}
            <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{status.site.icpNumber}</a>
          </footer>
        )}
      </main>
      {notice && (
        <div role="status" className="toast">
          <CheckCircle2 size={17} />
          {notice}
        </div>
      )}
      {authOpen && (
        <Suspense fallback={<WorkbenchLoading label="正在加载登录入口…" />}>
          <AuthDialog
            allowRedeem={!privatePreview && !session.readOnly && !session.developmentOnly && !session.publicationOnly && !session.consumptionOnly && !session.servicePlanningOnly}
            readOnly={session.readOnly || !coreReady}
            publicationOnly={session.publicationOnly}
            consumptionOnly={session.consumptionOnly}
            api={api}
            onClose={() => setAuthOpen(false)}
            onAuthenticated={(nextSession) => {
              resetSessionBoundary();
              setSession(nextSession);
              updateNotice("受邀项目会话已建立");
              void reload().catch((cause) => setError(cause.message));
            }}
          />
        </Suspense>
      )}
      {modal && !identityChecking && (
        <div className="modal-overlay" onClick={() => setModal(null)}>
          <section
            ref={modalRef}
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={modal === "versions" ? "代码版本" : "搜索功能"}
            onClick={(e) => e.stopPropagation()}
          >
            <header>
              <h2>{modal === "versions" ? "代码版本" : "快速前往"}</h2>
              <button aria-label="关闭对话框" onClick={() => setModal(null)}>
                <X size={18} />
              </button>
            </header>
            {modal === "search" ? (
              <>
                <input
                  autoFocus
                  aria-label="搜索功能"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索模块、DAPI、质量…"
                />
                {status?.capabilities
                  .filter((c) =>
                    (c.name + c.features.join(""))
                      .toLowerCase()
                      .includes(query.toLowerCase()),
                  )
                  .map((c) => (
                    <button
                      className="search-result"
                      key={c.id}
                      onClick={() => {
                        setNav(c.id);
                        setModal(null);
                        setQuery("");
                      }}
                    >
                      <span>{c.name}</span>
                      <small>{c.description}</small>
                      <ArrowRight size={14} />
                    </button>
                  ))}
              </>
            ) : (
              <div className="versions">
                {revisions.length ? (
                  revisions.map((v, i) => (
                    <button
                      key={v.id}
                      onClick={() => {
                        setOriginal(sql);
                        setSql(v.sql);
                        setContextId(v.contextId);
                        setDiff(true);
                        setModal(null);
                      }}
                    >
                      <FileCode2 size={17} />
                      <div>
                        <strong>
                          版本 {revisions.length - i}{" "}
                          <small>
                            {v.source === "LIVE_MODEL"
                              ? "Agent 生成"
                              : "人工保存"}
                          </small>
                        </strong>
                        <code>{v.hash.slice(0, 12)}</code>
                      </div>
                      <time>{time(v.createdAt)}</time>
                      <GitCompareArrows size={16} />
                    </button>
                  ))
                ) : (
                  <p>点击“保存”创建第一个不可变代码版本。</p>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
const mount = () => createRoot(document.getElementById("root")!).render(<WorkbenchBoundary>{
  new URLSearchParams(location.search).get("module")==="member-data"
    ? <Suspense fallback={<p role="status">正在加载受邀数据…</p>}><MemberSecurity api={requestApi}/></Suspense>
    : <App />
}</WorkbenchBoundary>);
if (document.querySelector("#root .agent-startup-preview")) {
  void import("./AgentStartupPreview").then(module => { opening = module; }).then(mount, mount);
} else mount();
