import {Fragment, useEffect, useRef, useState} from "react";
import {FileUp,RefreshCw} from "lucide-react";

type Execution = {
  state: "RECORDED" | "UNCONFIRMED";
  evidence?: "TEST_HARNESS" | "STORED_METADATA";
  model?: {state:string; usage:string; attempts:number; unconfirmedAttempts:number;
    ledgerTokens:number|null; reportedTokens:number|null; reservedTokens:number|null; unattributedTokens:number|null};
  spark?: {state:string; revisionId?:string; runId?:string; pinned?:boolean; resultStatus?:string};
};
type EvaluationCase = {
  caseId: string;
  context: string;
  kind: "FRESH" | "DERIVED";
  sourceCaseId?: string;
  sourceStatus?: string;
  expectation?: {
    scope: "REGISTERED_FIXTURE";
    businessDate: string;
    definition: string;
    rows: {clientId:string; holdingMarketValue:string; availableCash:string; totalAssets:string; securityCount:number}[];
  };
  status: string;
  phase: string;
  taskUrl?: string;
  servicesUrl?: string;
  execution?: Execution;
};
type BusinessBatch = {
  sequence:number; customers:number; totalAssets:string; holdingMarketValue:string; availableCash:string;
  requestCount:number; consume:"PASSED"; revoked:"PASSED";
};
type BusinessOutcome = {status:"UNCONFIRMED"} | {
  status:"VERIFIED"; basis:"EXPECTED_ROWS_MATCHED_TO_SAVED_RESPONSES"; currency:"CNY";
  assetScope:"ALL_HOLDINGS_AND_AVAILABLE_CASH"|"STOCK_HOLDINGS_AND_AVAILABLE_CASH"; batches:BusinessBatch[];
};
type CloudCase = {caseId:string;status:string;stage?:string;businessOutcome?:BusinessOutcome;
  monitoringObservation?:{observedAt:string;batches:{status:string;stage?:string}[]};
  stageEvidence?:{
    outcome:string;executionEvidence:string;intervention:string;ownerAdvanceRecorded:boolean;
    approval:{status:string;waitMs?:number};stages:{phase:string;origin:string;matched:boolean}[];
  };
};
type Overview = {
  runs: {id:string; startedAt:string; caseLimit:number}[];
  selectedId: string | null;
  legacyCount: number;
  unreadableCount: number;
  measurementStatus: "NOT_RUN" | "TEST_HARNESS" | "RECORDED_EVIDENCE_ONLY";
  verifiedCaseCount: number;
  attemptedCaseCount: number;
  caseCount: number;
  autonomousCompletionRate: null;
  cases: EvaluationCase[];
  invitedCloud?: {status:"UNCONFIRMED"} | {
    status:"VERIFIED"; caseCount:number; verifiedCaseCount:number; directAutonomousSuccesses:number;
    directAutonomousCompletionRate:number|null; targetRequired:number; targetRate:number; nextCaseId:string|null;
    directAutonomousProgress:{settled:number;unconfirmedCompleted:number;additionalRequired:number;highestPossible:number;reachable:boolean};
    publicationAttachmentCheck?:{caseId:string;maxBytes:number};
    businessEvidenceStatus?:"UNCONFIRMED";
    cases:CloudCase[];
  };
};
type Api = <T>(path: string,body?:unknown) => Promise<T>;

const statuses: Record<string, string> = {
  NOT_RUN:"未执行", OUTSIDE_RUN:"未纳入本轮", RUNNING:"已进入执行",
  AWAITING_SOURCE:"等待来源案例", BLOCKED_SOURCE:"来源未通过",
  AWAITING_ENGINEER_REVIEW:"待审阅发布", AWAITING_MONITORING:"待监控",
  AWAITING_CONSUMPTION:"待消费", SUBMISSION_UNKNOWN:"提交待确认", DELIVERY_SUBMISSION_UNKNOWN:"交付回执待确认",
  PAUSED:"已暂停", FAILED:"未通过", UNCONFIRMED:"证据未确认",
  RECORDED_PASS:"记录核验通过", TEST_HARNESS:"测试记录",
};
const phases: Record<string, string> = {
  REQUIREMENT:"需求", SOURCE_CONTEXT:"来源口径", CODE_AND_DEBUG:"代码与调试",
  DELIVERY_PREPARATION:"调度部署文件", ENGINEER_REVIEW_AND_PUBLICATION:"审阅与发布",
  POST_RELEASE_MONITORING:"发布后监控", CONSUMPTION:"接口消费", COMPLETE:"完成",
};
const measurement = {
  NOT_RUN:"未实测", TEST_HARNESS:"测试记录", RECORDED_EVIDENCE_ONLY:"本机记录",
};

const formalStatuses: Record<string,string> = {
  CLOUD_CHAIN_VERIFIED:"正式链路已核验", CLOUD_FAILURE_SETTLED:"失败已结算", NOT_STARTED:"未启动",
  SOURCE_VERIFIED:"来源已核验", SOURCE_FAILED:"来源未通过", WAITING_FOR_SOURCE:"待来源", ORIGINAL_CHECKPOINT:"已有原检查点",
  PROVENANCE_UNCONFIRMED:"执行来源未确认", TEST_HARNESS:"测试记录", HUMAN_ASSISTED_OR_NON_NATIVE:"有人工介入或执行来源不符",
};
const formalStages: Record<string,string> = {
  PREPARED:"待提交", CREATION_UNCONFIRMED:"原请求待对账", DEVELOPMENT_PENDING:"待开发结果", DELIVERY_PENDING:"待交付文件",
  DEVELOPMENT_ORIGINS_PENDING:"开发已结束，触发来源待核对",
  DELIVERY_UNCONFIRMED:"交付回执待核对", REHEARSAL_PENDING:"待文件演练", REHEARSAL_UNCONFIRMED:"演练回执待核对",
  REHEARSAL_FAILURE_UNSETTLED:"演练失败待结算", REVIEW_PENDING:"待工程师审阅", CANCELLED:"已取消",
  PUBLICATION_UNCONFIRMED:"发布回执待核对", MONITORING_PENDING:"原批次监控待核对", MONITORING_UNCONFIRMED:"监控回执待核对",
  PUBLICATION_FAILURE_UNSETTLED:"原批次失败待结算",
  CONSUMPTION_PENDING:"待授权消费", CONSUMPTION_UNCONFIRMED:"原消费回执待核对", COMPLETION_RECEIPT_PENDING:"待核对完成回执",
};
const observedBatchStatus: Record<string,string> = {
  SCHEDULED:"待调度", RUNNING:"运行中", SUCCEEDED:"已返回成功状态", FAILED:"失败", CANCELLED:"已取消", INTERRUPTED:"已中断",
  SUBMITTING:"提交待确认", WAITING_FOR_WORKER_RESULT:"等待 Worker 结果",
  WORKER_RESULT_UNCONFIRMED:"结果待核对", UNCONFIRMED:"运行阶段待确认",
};
const cloudPhaseLabel:Record<string,string>={
  requirements:"需求理解",code:"代码生成",sparkDebugging:"Spark 调试",deliveryFiles:"调度与部署文件",
  fileRehearsal:"文件演练",publication:"发布发起",schedulingAndMonitoring:"批次调度与监控",authorizedConsumption:"授权消费",
};
const cloudOriginLabel:Record<string,string>={
  STRUCTURED_MODEL_RESULT:"已保存结构化模型结果",SIGNED_BACKGROUND_EVENT:"签名后台事件",
  OWNER_ADVANCE:"任务所属人主动推进",PRIVATE_TICK:"私有调度发起",MULTIPLE_DRIVERS_RECORDED:"记录了多种触发来源",
  OWNER_RECONCILIATION:"任务所属人主动核对",INVITED_SESSION_CONFIRMATION:"受邀工程师发起发布",
  SIGNED_PUBLICATION_WAKE:"签名后台发布委托",FC_TIMER_AND_SIGNED_WORKER_RESULT:"FC 定时触发与签名 Worker 回执",
  SIGNED_AGENT_AND_INDEPENDENT_HTTP:"签名 Agent 查询与独立 HTTP",AUTHENTICATED_HTTP_CALLER_UNCONFIRMED:"HTTP 认证已核对，发起者待确认",
  MATCHED_RESULTS_CALLER_UNCONFIRMED:"结果已核对，发起者待确认",ORIGIN_UNCONFIRMED:"原触发来源待核对",EVIDENCE_PENDING:"待原阶段回执",
};
const cloudAutonomousOutcome:Record<string,string>={
  VERIFIED:"计入直接自主完成",UNCONFIRMED:"正式链路已通过，自主来源待核对",OWNER_ADVANCE:"记录了所属人主动推进",
  SETTLED_FAILURE:"原案例失败已结算",PENDING:"原案例待结算",
};
const cloudInterventionLabel:Record<string,string>={
  NO_RESCUE_RECORDED:"未记录人工救援",ENGINEER_RESCUE:"已有工程师救援记录",BUSINESS_CLARIFICATION:"已有业务澄清记录",
  NON_NATIVE_SOURCE:"来自独立人工交付",UNCONFIRMED:"人工介入归因待核对",
};
function stageSourceStatus(stage:{phase:string;matched:boolean;origin:string},caseStage?:string){
  if(stage.matched)return "来源符合";
  if(["OWNER_ADVANCE","OWNER_RECONCILIATION","INVITED_SESSION_CONFIRMATION"].includes(stage.origin))return "人工发起";
  if(["PRIVATE_TICK","MULTIPLE_DRIVERS_RECORDED"].includes(stage.origin))return "其他触发来源";
  if(caseStage==="DEVELOPMENT_ORIGINS_PENDING"&&["code","sparkDebugging"].includes(stage.phase)&&stage.origin==="EVIDENCE_PENDING")
    return "触发来源待核对";
  return stage.origin==="EVIDENCE_PENDING"?"待回执":"来源待核对";
}
function approvalWaitLabel(milliseconds:number){
  if(milliseconds<60000)return `${(milliseconds/1000).toLocaleString("zh-CN",{maximumFractionDigits:1})} 秒`;
  const minutes=Math.floor(milliseconds/60000),hours=Math.floor(minutes/60);
  return hours>0?`${hours} 小时 ${minutes%60} 分钟`:`${minutes} 分钟`;
}
type PublicationAttachmentResult={
  caseId:string;evidenceScope:string;authenticatedReadbackRequired:boolean;
  monitoring:"MATCHED"|"NEEDS_ATTENTION"|"UNCONFIRMED";openAlerts:number;
  batches:{sequence:number;status:string;schedulerTriggered:boolean;consumption:{status:string;dapiCount?:number;xapiCount?:number}}[];
};
const attachmentStatuses={MATCHED:"原两批监控记录一致",NEEDS_ATTENTION:"原批次有失败或未解除告警",UNCONFIRMED:"已对上原发布，监控记录待核对"};
const consumptionStatuses:Record<string,string>={READ:"附件包含授权调用观察",TRUNCATED:"附件的授权调用记录不完整",
  UNAVAILABLE:"附件中的授权调用未核实",NOT_RECORDED:"附件未提供授权调用观察"};

function PublicationAttachmentCheck({api,caseId,maxBytes}:{api:Api;caseId:string;maxBytes:number}){
  const fileInput=useRef<HTMLInputElement>(null),pending=useRef(false);
  const [checking,setChecking]=useState(false),[error,setError]=useState(""),[result,setResult]=useState<PublicationAttachmentResult>();
  async function check(files:FileList|null) {
    if(!files?.length||pending.current)return;
    setError("");setResult(undefined);
    if(files.length!==1){setError("每次请选择一个原两批 JSON 回执。");return;}
    const file=files[0];
    if(!file.size||file.size>maxBytes){setError("请选择非空 JSON 回执，文件大小上限为 64 KiB。");return;}
    pending.current=true;setChecking(true);
    try {
      const attachment=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      const receipt=await api<PublicationAttachmentResult>("/evaluations/live-lifecycle/check-publication-attachment",{caseId,attachment});
      if(receipt.caseId!==caseId||receipt.evidenceScope!=="OFFLINE_PUBLICATION_COMPARISON"||
        receipt.authenticatedReadbackRequired!==true||!Object.hasOwn(attachmentStatuses,receipt.monitoring)||
        !Array.isArray(receipt.batches)||receipt.batches.length!==2||receipt.batches.some((batch,index)=>batch.sequence!==index+1))
        throw Error("回执与当前续接案例不一致。");
      setResult(receipt);
    } catch (cause) {
      setError(cause instanceof Error && cause.name!=="TypeError"?cause.message:"回执读取失败。请选择原两批 JSON 文件。");
    } finally {pending.current=false;setChecking(false);}
  }
  return <section className="ops-publication-attachment-v2" aria-label="原两批回执核对"
    onDragOver={event=>event.preventDefault()} onDrop={event=>{event.preventDefault();void check(event.dataTransfer.files);}}>
    <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event=>{
      void check(event.target.files);event.target.value="";
    }}/>
    <div><strong>核对原两批回执</strong><p>选择或拖入已下载的 JSON，按当前案例的原检查点核对。</p></div>
    <button className="button" type="button" disabled={checking} onClick={()=>fileInput.current?.click()}><FileUp size={15}/>
      {checking?"正在核对…":"选择 JSON 回执"}
    </button>
    {error&&<p role="alert">{error}</p>}
    {result&&<div className="ops-publication-attachment-result-v2" role="status">
      <strong>{attachmentStatuses[result.monitoring]}</strong>
      {result.openAlerts>0&&<p>{result.openAlerts} 条告警待处理</p>}
      <ul>{result.batches.map(batch=><li key={batch.sequence}>第 {batch.sequence} 批 · {observedBatchStatus[batch.status]??"状态待核对"} ·
        {" "}{batch.consumption.status==="READ"?`附件所列调用 DAPI ${batch.consumption.dapiCount} 次 / XAPI ${batch.consumption.xapiCount} 次`:
          (consumptionStatuses[batch.consumption.status]??"授权调用待核对")}</li>)}</ul>
      <small>此结果是本机附件核对。正式验收仍需从原会话读回证据。</small>
    </div>}
  </section>;
}

const fixedMoney = (value:unknown):value is string =>
  typeof value==="string" && /^-?(?:0|[1-9]\d{0,21})\.\d{2}$/.test(value);
const cents = (value:string) => BigInt(value.replace(".",""));
function displayMoney(value:string) {
  const [whole,fraction]=value.split(".");
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,",")+"."+fraction;
}

function BatchBusinessOutcome({row}:{row:CloudCase}) {
  const outcome=row.businessOutcome;
  if(!outcome)return null;
  if(row.status!=="CLOUD_CHAIN_VERIFIED" || outcome.status!=="VERIFIED" ||
    outcome.basis!=="EXPECTED_ROWS_MATCHED_TO_SAVED_RESPONSES" || outcome.currency!=="CNY" ||
    !["ALL_HOLDINGS_AND_AVAILABLE_CASH","STOCK_HOLDINGS_AND_AVAILABLE_CASH"].includes(outcome.assetScope) ||
    !Array.isArray(outcome.batches) || outcome.batches.length!==2 ||
    !outcome.batches.every((b,index)=>b?.sequence===index+1 && Number.isSafeInteger(b.customers) && b.customers>0 &&
      Number.isSafeInteger(b.requestCount) && b.requestCount>0 && b.consume==="PASSED" && b.revoked==="PASSED" &&
      fixedMoney(b.totalAssets) && fixedMoney(b.holdingMarketValue) && fixedMoney(b.availableCash) &&
      cents(b.totalAssets)===cents(b.holdingMarketValue)+cents(b.availableCash))) {
    return <p role="status">两批业务回执待核对。</p>;
  }
  const batches=outcome.batches, stocks=outcome.assetScope==="STOCK_HOLDINGS_AND_AVAILABLE_CASH";
  const values=(title:string,cell:(batch:BusinessBatch)=>string|number)=><tr>
    <th scope="row">{title}</th>{batches.map(batch=><td key={batch.sequence}>{cell(batch)}</td>)}</tr>;
  return <section aria-label="两批业务结果">
    <h5>两批业务结果</h5>
    <p>{stocks?"股票":"全品类"}持仓与可用现金。表中金额来自逐户验收预期，已与保存的接口应答摘要核对，单位为人民币元。</p>
    <div className="ops-live-table-v2 ops-business-batches"><table aria-label="两批金额与消费核验"><thead>
      <tr><th scope="col">核对项目</th>{batches.map(batch=><th key={batch.sequence} scope="col">第 {batch.sequence} 批</th>)}</tr>
    </thead><tbody>
      {values("覆盖客户（户）",b=>b.customers)}
      {values(stocks?"口径内资产合计":"客户总资产合计",b=>displayMoney(b.totalAssets))}
      {values(stocks?"股票持仓市值":"持仓市值",b=>displayMoney(b.holdingMarketValue))}
      {values("可用现金",b=>displayMoney(b.availableCash))}
      {values("验收请求（次）",b=>b.requestCount)}
      {values("DAPI／XAPI 授权消费",()=>"通过")}
      {values("应用撤销后调用",()=>"已拒绝")}
    </tbody></table></div>
  </section>;
}

export function InvitedStageEvidence({cases,nextCaseId,label}:{cases:CloudCase[];nextCaseId:string|null;label:(id:string)=>string}){
  const [picked,setPicked]=useState<string>();
  const available=cases.filter(row=>row.stageEvidence || row.businessOutcome);
  const row=available.find(item=>item.caseId===picked)??available.find(item=>item.caseId===nextCaseId)??available[0];
  const evidence=row?.stageEvidence;
  if(!row)return null;
  const matched=evidence?.stages.filter(stage=>stage.matched).length;
  return <section className="ops-stage-evidence-v2" aria-label="正式自主执行证据">
    <div><h5>各阶段执行来源</h5><label>正式案例<select value={row.caseId} onChange={event=>setPicked(event.target.value)}>
      {available.map(item=><option key={item.caseId} value={item.caseId}>{label(item.caseId)}</option>)}
    </select></label></div>
    <BatchBusinessOutcome row={row}/>
    {row.stage==="DEVELOPMENT_ORIGINS_PENDING"&&<p role="status">{formalStages[row.stage]}。可按原检查点只读核对模型和 Spark 的触发记录。</p>}
    {evidence&&<><p><strong>{cloudAutonomousOutcome[evidence.outcome]??"自主结果待核对"}</strong> · <span><b className="ops-stage-count-v2">{matched} / {evidence.stages.length}</b> 个阶段符合来源要求</span></p>
    <ul className="ops-stage-grid-v2" aria-label="八阶段来源核对">
      {evidence.stages.map(stage=><li key={stage.phase}>
        <strong>{cloudPhaseLabel[stage.phase]??"原阶段"}</strong>
        <span className={stage.matched?"pill success":"pill"}>{stageSourceStatus(stage,row.stage)}</span>
        {!["ORIGIN_UNCONFIRMED","EVIDENCE_PENDING"].includes(stage.origin)&&
          <span className="ops-stage-origin-v2">{cloudOriginLabel[stage.origin]??"原触发来源待核对"}</span>}
      </li>)}
    </ul>
    <p>{evidence.approval.status==="RECORDED"?"工程师审批已登记":"工程师审批待核对"}
      {typeof evidence.approval.waitMs==="number"&&` · 等待 ${approvalWaitLabel(evidence.approval.waitMs)}`}
      {" · "}{cloudInterventionLabel[evidence.intervention]??"人工介入归因待核对"}
      {evidence.ownerAdvanceRecorded&&" · 已记录任务所属人推进"}
      {evidence.executionEvidence==="TEST_HARNESS"&&" · 测试记录"}
      {evidence.executionEvidence==="UNCONFIRMED"&&" · 记录来源待核对"}
    </p></>}
  </section>;
}

function InvitedCloudReceipts({overview,api}:{overview:Overview;api:Api}) {
  const cloud=overview.invitedCloud;
  if (!cloud) return null;
  if (cloud.status==="UNCONFIRMED") return <section aria-label="正式受邀云端回执">
    <h4>正式受邀云端回执</h4><p role="status">原回执暂未核验，请核对本机证据后重新读取。</p>
  </section>;
  const next=cloud.cases.find(row=>row.caseId===cloud.nextCaseId);
  const catalog=new Map(overview.cases.map(row=>[row.caseId,row]));
  const label=(id:string)=>catalog.get(id)?.context ?? "冻结案例";
  const state=(row:typeof cloud.cases[number])=>row.stage
    ? formalStages[row.stage]??"阶段待核对" : formalStatuses[row.status]??"证据未确认";
  const scoring=cloud.directAutonomousProgress;
  return <section aria-label="正式受邀云端回执">
    <h4>正式受邀云端回执</h4>
    <p>已保存的正式回执，经本机离线核验。</p>
    <div className="ops-live-summary-v2">
      <div><span>正式链路通过</span><strong>{cloud.verifiedCaseCount} / {cloud.caseCount}</strong></div>
      <div><span>已证实自主完成</span><strong>{cloud.directAutonomousSuccesses}</strong></div>
      <div><span>自主完成率</span><strong>{cloud.directAutonomousCompletionRate===null?"未测全":`${Math.round(cloud.directAutonomousCompletionRate*100)}%`}</strong></div>
      <div><span>自主完成目标 {Math.round(cloud.targetRate*100)}%</span><strong>{cloud.targetRequired} / {cloud.caseCount}</strong></div>
    </div>
    {scoring&&<p>自主结果已判定 {scoring.settled} / {cloud.caseCount} 例 · 达到目标还需 {scoring.additionalRequired} 例自主通过
      {scoring.unconfirmedCompleted>0&&` · ${scoring.unconfirmedCompleted} 例正式链路已通过，自主来源待核对`}
      {!scoring.reachable&&` · 按当前已结算结果最多可通过 ${scoring.highestPossible} 例`}</p>}
    {next&&<p><strong>续接 · {label(next.caseId)}</strong> · {state(next)}</p>}
    {next?.monitoringObservation&&<p>
      留存回读 {new Date(next.monitoringObservation.observedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false})}
      {next.monitoringObservation.batches.map((batch,index)=><Fragment key={index}>
        {" · 第 "}{index+1}{" 批 "}{observedBatchStatus[batch.stage ?? batch.status]??"状态待核对"}
      </Fragment>)}
    </p>}
    {next&&cloud.publicationAttachmentCheck?.caseId===next.caseId&&
      <PublicationAttachmentCheck key={next.caseId} api={api} {...cloud.publicationAttachmentCheck}/>}
    {cloud.businessEvidenceStatus==="UNCONFIRMED"&&<p role="status">已配置的批次业务回执清单待核对。</p>}
    {cloud.cases.some(row=>row.stageEvidence || row.businessOutcome)&&<details>
      <summary>查看各阶段自主执行证据{cloud.cases.some(row=>row.businessOutcome)&&"与两批业务结果"}</summary>
      <InvitedStageEvidence cases={cloud.cases} nextCaseId={cloud.nextCaseId} label={label}/>
    </details>}
    <details><summary>查看 {cloud.caseCount} 例正式回执状态</summary><div className="ops-live-table-v2">
      <table aria-label="正式受邀云端逐例回执"><thead><tr><th scope="col">案例</th><th scope="col">留存状态</th></tr></thead>
        <tbody>{cloud.cases.map(row=><tr key={row.caseId}><th scope="row">{label(row.caseId)}<small>
          {catalog.get(row.caseId)?.kind==="DERIVED"?"口径变更":"新任务"}</small></th><td>{state(row)}</td></tr>)}</tbody>
      </table>
    </div></details>
  </section>;
}

function workbenchLink(href: string | undefined, module: string) {
  if (!href) return undefined;
  try {
    const url = new URL(href);
    if (url.origin === window.location.origin && url.pathname === "/v2/" &&
        url.searchParams.get("module") === module)
      return url.pathname + url.search;
  } catch {
    return undefined;
  }
}

function caseNavigation(row: EvaluationCase) {
  const task = workbenchLink(row.taskUrl, "agent-center");
  const services = workbenchLink(row.servicesUrl, "services");
  const section = row.status === "AWAITING_ENGINEER_REVIEW" ? "#agent-delivery"
    : row.status === "AWAITING_MONITORING" ? "#agent-publication" : "";
  return <div className="ops-live-links-v2">
    {task && <a href={task + section}>原任务</a>}
    {services && <a href={services}>同源接口</a>}
    {row.taskUrl && !task && <span>需打开原评测入口</span>}
  </div>;
}

function caseExpectation(row: EvaluationCase, parent?: EvaluationCase) {
  const expected = row.expectation;
  if (!expected || expected.scope !== "REGISTERED_FIXTURE") return <p role="status">冻结样例预期暂不可用。</p>;
  return <>
    <div className="ops-live-case-heading-v2">
      <strong>冻结样例预期</strong>
      <span>交易日 {expected.businessDate} · {expected.rows.length} 位虚构客户</span>
    </div>
    <p>{expected.definition}</p>
    {row.sourceCaseId && <p>
      父案例 <strong>{parent?.context ?? row.sourceCaseId}</strong> · {statuses[row.sourceStatus ?? ""] ?? "状态未确认"}
      <small>{row.sourceStatus === "RECORDED_PASS" ? "提交派生前会复核父案例的原任务。" : "派生依赖同一评测中已完成并核验的父案例。"}</small>
    </p>}
    <div className="ops-live-expected-table-v2">
      <table aria-label="冻结样例的独立结果预期">
        <thead><tr><th scope="col">客户</th><th scope="col">持仓市值（元）</th><th scope="col">可用现金（元）</th><th scope="col">合计（元）</th><th scope="col">证券数</th></tr></thead>
        <tbody>{expected.rows.map(item => <tr key={item.clientId}>
          <th scope="row">{item.clientId}</th>
          <td>{item.holdingMarketValue}</td><td>{item.availableCash}</td><td>{item.totalAssets}</td><td>{item.securityCount}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}

const modelState: Record<string,string> = {
  READY:"待调用", IN_FLIGHT:"调用中", OUTCOME_UNKNOWN:"结果待确认", NOT_SENT:"发送前停止", OUTPUT_RECORDED:"输出已记录",
};
const sparkState: Record<string,string> = {
  NOT_LINKED:"尚无关联批次", REVISION_RECORDED:"代码版本已记录", QUEUED:"已排队", RUNNING:"运行中",
  WAITING_FOR_RESULT:"等待结果", SUBMISSION_UNCONFIRMED:"提交待确认", RESULT_UNCONFIRMED:"结果待确认", RESULT_RECORDED:"结果已记录",
};
const runStatus: Record<string,string> = {
  SUCCEEDED:"成功", VALIDATION_FAILED:"校验失败", FAILED:"失败", CANCELLED:"已取消", INTERRUPTED:"已中断",
};
const tokenAmount = (amount: number|null) => amount === null ? "未确认" : amount.toLocaleString("zh-CN");
function executionDetails(execution: Execution) {
  const {model,spark} = execution;
  if (execution.state !== "RECORDED" || !model || !spark) return <small>原任务执行记录待核对</small>;
  return <details className="ops-live-execution-v2">
    <summary>模型 {modelState[model.state] ?? "状态待确认"} · Spark {sparkState[spark.state] ?? "关联待确认"}</summary>
    <div>
      <small>{execution.evidence === "TEST_HARNESS" ? "测试记录" : "已保存记录"}</small>
      <small>模型 {model.attempts} 次 · {model.unconfirmedAttempts} 次用量待确认</small>
      <small>已报告 {tokenAmount(model.reportedTokens)} Token · 预留 {tokenAmount(model.reservedTokens)} Token</small>
      <small>账本 {tokenAmount(model.ledgerTokens)} Token · 未分配 {tokenAmount(model.unattributedTokens)} Token
        {model.usage === "UNCONFIRMED" && " · 账本待核对"}</small>
      {spark.revisionId && <small title={spark.revisionId}>{spark.pinned ? "冻结版本" : "代码版本"} {spark.revisionId.slice(0,8)}</small>}
      {spark.runId && <small title={spark.runId}>运行 {spark.runId.slice(0,8)}{spark.resultStatus && " · " + runStatus[spark.resultStatus]}</small>}
    </div>
  </details>;
}

export function LiveLifecycleEvaluationPanel({api}:{api:Api}) {
  const [selection, setSelection] = useState("");
  const [revision, setRevision] = useState(0);
  const [casesOpen, setCasesOpen] = useState(false);
  const [reviewCase, setReviewCase] = useState<string>();
  const [response, setResponse] = useState<{key:string; overview?:Overview; error?:string}>();
  const request = useRef(api);
  request.current = api;
  const key = selection + ":" + revision;
  const current = response?.key === key ? response : undefined;
  const overview = current?.overview;
  useEffect(() => {
    let active = true;
    const query = selection ? "?" + new URLSearchParams({run_id:selection}) : "";
    request.current<Overview>("/evaluations/live-lifecycle/overview" + query).then(
      value => { if (active) setResponse({key, overview:value}); },
      (error:Error) => { if (active) setResponse({key, error:error.message || "读取失败"}); },
    );
    return () => { active = false; };
  }, [key, selection]);
  useEffect(() => {
    if (overview && casesOpen && reviewCase)
      document.getElementById("case-expectation-" + reviewCase)?.scrollIntoView({block:"nearest"});
  }, [overview, casesOpen, reviewCase]);

  return <section className="ops-live-evaluation-v2" aria-labelledby="ops-live-evaluation-title">
    <header>
      <div><h3 id="ops-live-evaluation-title">新任务端到端验收 · v3</h3>
        <p>固定 20 例，覆盖新任务和口径变更，追踪至授权接口消费。</p></div>
      <button className="button" disabled={!current} onClick={() => setRevision(value => value + 1)}>
        <RefreshCw size={14}/>读取评测记录
      </button>
    </header>
    {!current && <p role="status">正在读取评测记录…</p>}
    {current?.error && <p role="alert">评测记录读取失败。{current.error}
      {selection && <button className="button" onClick={() => setSelection("")}>查看最新记录</button>}</p>}
    {overview && <>
      <InvitedCloudReceipts overview={overview} api={api}/>
      {overview.invitedCloud&&<h4>本机评测记录</h4>}
      <div className="ops-live-summary-v2">
        <div><span>记录核验通过</span><strong>{overview.verifiedCaseCount} / {overview.caseCount}</strong></div>
        <div><span>有提交记录</span><strong>{overview.attemptedCaseCount}</strong></div>
        <div><span>自主完成率</span><strong>未测</strong></div>
        <div><span>证据范围</span><strong>{measurement[overview.measurementStatus]}</strong></div>
      </div>
      {overview.runs.length > 0 && <label className="ops-live-run-v2">评测运行
        <select value={selection} onChange={event => setSelection(event.target.value)}>
          <option value="">最新记录</option>
          {overview.runs.map(run => <option key={run.id} value={run.id}>
            {new Date(run.startedAt).toLocaleString("zh-CN")} · {run.caseLimit} 例 · {run.id.slice(0,8)}
          </option>)}
        </select>
        {overview.selectedId && <code>{overview.selectedId.slice(0,8)}</code>}
      </label>}
      {overview.legacyCount > 0 && <p>另有 {overview.legacyCount} 份旧版记录，按原评测口径保留。</p>}
      {overview.unreadableCount > 0 && <p role="status">{overview.unreadableCount} 份记录待核对。</p>}
      <details open={casesOpen} onToggle={event => setCasesOpen(event.currentTarget.open)}>
        <summary>查看 {overview.caseCount} 例的阶段与原任务</summary>
        <div className="ops-live-table-v2">
          <table aria-label="v3 逐例验收">
            <thead><tr><th scope="col">案例与口径</th><th scope="col">记录状态</th><th scope="col">查看</th></tr></thead>
            <tbody>{overview.cases.map(row => {
              const parent = overview.cases.find(item => item.caseId === row.sourceCaseId);
              const expanded = reviewCase === row.caseId;
              const panelId = "case-expectation-" + row.caseId;
              return <Fragment key={row.caseId}>
                <tr>
                  <th scope="row"><span>{row.context}</span><small>{row.kind === "FRESH" ? "新任务" : "口径变更"}
                    {parent && " · 来源 " + parent.context}</small></th>
                  <td><strong>{statuses[row.status] ?? "证据未确认"}</strong>
                    {!["NOT_RUN","OUTSIDE_RUN"].includes(row.status) && <small>{phases[row.phase] ?? "阶段未确认"}</small>}
                    {row.execution && executionDetails(row.execution)}</td>
                  <td><button className="button ops-live-case-review-v2" type="button" aria-expanded={expanded}
                    aria-controls={expanded ? panelId : undefined}
                    aria-label={row.context + (row.kind === "FRESH" ? " 新任务" : " 口径变更") + (expanded ? " 收起预期" : " 核对预期")}
                    onClick={() => setReviewCase(expanded ? undefined : row.caseId)}>{expanded ? "收起预期" : "核对预期"}</button>
                    {caseNavigation(row)}</td>
                </tr>
                {expanded && <tr><td colSpan={3} className="ops-live-case-expectation-v2" id={panelId}>
                  {caseExpectation(row, parent)}
                </td></tr>}
              </Fragment>;
            })}</tbody>
          </table>
        </div>
      </details>
    </>}
  </section>;
}
