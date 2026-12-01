import {distributionMetadataForContext} from '../../src/v2/output-contract-metadata.mjs';
import {fundRequirementScope} from '../../src/v2/fund-requirement-contract.mjs';
import { deliveryFilePresentation } from "./delivery-presentation.ts";
import { publicationStopped } from "./publication-read.ts";
import {reviewedBatchPair} from './agent-delivery-evidence-read.ts';
import type {Release} from './agent-delivery-evidence-read.ts';
import {validationFamilyForContextId,regressionsMatchFamily} from "./validation-family.ts";
import {syncSqlContractId} from '../../src/v2/sync-sql-contract.mjs';
export type JourneyState = "DONE" | "PENDING" | "ATTENTION" | "STALE";
export type JourneyStep = { id: string; label: string; state: JourneyState; detail: string; target: string };
export type EvidenceReadState = "LOADING" | "READY" | "ERROR";
type VerificationPresentation = {title:string;detail:string;currentChecks:boolean;unpassedCheckLabel?:"待核验"|"未通过"};
export function verificationPresentation(current: boolean, verified: boolean, readState: EvidenceReadState, reportStatus?: string):VerificationPresentation {
  if (readState === "ERROR") return { title: "读取未确认", detail: "无法读取最新核验记录；已有报告仅供参考。重试只读取记录，不重新运行模型或 Spark。", currentChecks: false };
  if (readState === "LOADING") return { title: "正在核对记录", detail: "正在读取当前任务与版本的证据；读取完成前不能审阅发布。", currentChecks: false };
  if (!current) return { title: "原版本报告", detail: "报告与当前代码或批次不一致；请运行当前代码后重新核验，原报告保留供对照。", currentChecks: false };
  if (!verified && reportStatus === "PENDING") return { title: "等待执行核验", detail: "任务仍在执行或等待回执；刷新只读取原记录，不重复提交模型或 Spark。", currentChecks: true, unpassedCheckLabel:"待核验" };
  return { title: verified ? "核验通过" : "需要处理", detail: verified ? "当前版本的独立核验通过，可继续准备交付文件。" : "请先处理未通过的检查项，再重新核验；SQL 跑通不等于结果正确。", currentChecks: true, unpassedCheckLabel:"未通过" };
}
export function publicationEvidenceText(release: { status: string; health: string }, current: boolean, monitored: boolean): string {
  if (!current) return "历史发布记录 · 不代表当前版本上线";
  if (release.status === "CANCELLED") return "已停止后续批次";
  if (["ROLLED_BACK", "ROLLED_BACK_LOCAL"].includes(release.status)) return "已回滚 · 历史记录保留";
  if (release.status === "SUPERSEDED_LOCAL") return "已被新版本替代 · 历史记录保留";
  if (["FAILED", "FAILED_LOCAL"].includes(release.status)) return "发布失败 · 请检查发布记录";
  if (monitored) return "计划批次与监控证据核对通过 · 仅本次测试范围";
  if (release.health === "CRITICAL") return "存在运行异常 · 请检查批次与告警";
  if (release.status === "WAITING_SCHEDULER") return "已审阅 · 等待调度器实际执行";
  if (release.health === "RECOVERED_WITH_FAILURE") return "后续批次已恢复 · 历史失败保留";
  return "发布记录已保存 · 批次或监控证据尚未齐备";
}
export function deliveryStageText(stage: string, publicationCurrent: boolean, releaseStatus?: string, current = true, deliveryStatus?:string): string {
  if (!current) return "原版本交付记录；当前修改待核验";
  if(deliveryStatus==='FAILED')return stage.startsWith('FILE_REHEARSAL')?'文件演练失败，待处理':'交付准备失败，待处理';
  if(deliveryStatus==='CANCELLED')return '交付准备已停止';
  if(deliveryStatus==='INTERRUPTED')return '交付已中断，结果待核对';
  if (stage === "PACKAGE_PERSISTING") return "正在保存版本化交付包；记录保留，可继续确认";
  if (publicationCurrent) return publicationStopped(releaseStatus)
    ? "交付文件已演练；发布已停止"
    : "交付文件已演练并完成发布审阅";
  const labels: Record<string, string> = { PACKAGE_READY: "调度与部署文件已生成", FILE_REHEARSAL_SUBMITTING: "正在提交文件演练", FILE_REHEARSAL_RUNNING: "Spark 正在按交付文件演练", FILE_REHEARSAL_UNCONFIRMED: "原演练结果待核对", AWAITING_ENGINEER_REVIEW: "演练通过，待审阅交付", FILE_REHEARSAL_FAILED: "文件演练需要处理", CANCELLED: "交付准备已停止" };
  return labels[stage] ?? stage;
}
export type TaskConsumption = {
  protocol: string; taskId: string; packageDigest: string; releaseId?:string;sourceKind?:string; scope: string; status: string; truncated: boolean;
  outputContractId?:string;metadataHash?:string;
  checkedAt: string; notice: string; externalSystemVerified: boolean; agentIndependentE2E: boolean;
  services: { serviceId: string; serviceType: string; name: string; versionId: string; configHash: string;
    releaseId?:string;sourceKind?:string;agentIndependentE2E?:boolean;versionStatus?:"PUBLISHED"|"RETIRED";
    paginationCoverage?:{status:"COMPLETE"|"INCOMPLETE";applicationId:string;pageSize:number;totalPages:number;verifiedPages:number[]};
    paginationHistoryTruncated?:boolean;
    status: string; code?: string; notice: string; sourceRunIds: string[]; fullAssetComposition?: boolean;distributionComposition?:boolean;fundExposureComposition?:boolean;
    sourceVersions?:{serviceId:string;versionId:string;configHash:string}[];
    source?:{modelClassification?:string;modelMode?:string;engineClassification?:string};checkedCalls?:unknown[];
    call?: { callId: string; versionId: string; verified: boolean;independentResultVerified?:boolean; coverage?:"SINGLE_CUSTOMER"; resultHash: string; rowCount: number; applicationId: string; applicationStatus: string; finishedAt: string } }[];
};
export function manualConsumptionEntryMatches(entry:{releaseId?:string;sourceKind?:string;agentIndependentE2E?:boolean;sourceRunIds?:string[]},releaseId:string,batches:{id:string;status:string;schedulerTriggered?:boolean}[],developmentRunId?:string){
  if(entry.releaseId!==releaseId||entry.sourceKind!=="MANUAL"||entry.agentIndependentE2E!==false||!Array.isArray(entry.sourceRunIds)||entry.sourceRunIds.length!==1)return false;
  const id=entry.sourceRunIds[0],matches=batches.filter(batch=>batch.id===id);
  return typeof id==="string"&&id.length>0&&id!==developmentRunId&&matches.length===1&&matches[0].status==="SUCCEEDED"&&matches[0].schedulerTriggered===true;
}
type Evidence = {
  taskId: string; contextId?:string; fund?: boolean; revisionId?: string; runId?: string; dirty: boolean; evidenceReadable?: boolean; publicationReadable?: boolean; publicationAvailable?: boolean; monitoringVerified?: boolean;
  report?: { taskId?: string; contextId?:string; validationContractId?:string; revisionId?: string; runId?: string; status: string; checks: { id: string; passed: boolean }[] };
  delivery?: { status: string; packageId?: string; packageDigest?: string; verificationId?: string; sourceRevisionId?: string; sourceRunId?: string };
  bundle?: { id: string; digest: string; files: Record<string, string> };
  verification?: { id: string; status: string; mainSqlExecuted?: boolean; testSqlValidation?: { passed: boolean }; validation?: { passed: boolean; contractId?:string; regressions?: { contextId: string; passed: boolean }[] } };
  release?: Release & {scope?:string};
  batches?: { id: string; status: string; schedulerTriggered?: boolean; stage?:unknown; resultUnknown?:boolean }[];
  alerts?: { status: string }[];
  events?: { releaseId?: string; releaseRunId?: string; packageDigest?: string; type: string }[];
  consumption?: TaskConsumption;
};

function releaseGuidance(e: Evidence, current: boolean, pair: ReturnType<typeof reviewedBatchPair>) {
  if (e.publicationReadable === false) return {label:"核对发布记录", detail:"当前发布记录尚未确认，请刷新原记录。"};
  if (!e.release) return;
  if (!current) return {label:"核对当前版本", detail:"当前读取的是历史发布，请核对本次交付版本。"};
  if (publicationStopped(e.release.status)) return {label:"查看发布记录",detail:publicationEvidenceText(e.release,true,false)};
  if (!pair) return {label:"核对原批次", detail:"发布记录已保存，请核对原批次的调度和运行记录。"};
  const closed = e.publicationAvailable === false ? "当前任务的发布入口已关闭。" : "";
  const progress = pair.triggered === undefined ? "触发进度待核对。" : `已触发 ${pair.triggered}/2 批。`;
  const unknown = e.batches?.some(b => b.resultUnknown || b.stage === "WORKER_RESULT_UNCONFIRMED");
  const label = !closed && pair.triggered === 0 ? "等待调度" : "查看原批次";
  let action = "";
  if (unknown) action = "请核对原 Worker 结果。";
  else if (e.release.health === "CRITICAL" || e.alerts?.some(a => a.status === "OPEN")) action = "请查看批次异常及告警。";
  else if (pair.triggered === 2) action = "请核对两批的运行结果和监控事件。";
  return {label, detail:`发布已登记，${progress}${closed}${action}`};
}

// A display projection, not a replacement for server-side approval or an E2E score.
export function agentJourney(e: Evidence) {
  const contextId = e.contextId ?? e.report?.contextId;
  const fund = e.fund ? fundRequirementScope(contextId) : undefined;
  const family = fund && contextId ? { id: fund.id, contextIds: [contextId] } : validationFamilyForContextId(contextId,e.report?.validationContractId);
  const current = e.evidenceReadable !== false && !e.dirty && Boolean(e.revisionId && e.runId && e.report?.taskId === e.taskId && e.report.revisionId === e.revisionId && e.report.runId === e.runId&&(!e.contextId||e.report.contextId===e.contextId));
  const required = ["revision", "execution", "results", "regressions", ...(family?.id===syncSqlContractId?['outputSchema']:[]), ...(fund ? ["requirement"] : [])];
  const verified = current && Boolean(family) && e.report?.status === "PASSED" && (e.report.validationContractId===undefined||e.report.validationContractId===family?.id) && required.every(id => e.report?.checks.some(c => c.id === id && c.passed === true));
  const codeExecuted = current && Boolean(family) && (e.report?.validationContractId===undefined||e.report.validationContractId===family?.id) &&
    ["PASSED", "NEEDS_ATTENTION"].includes(e.report?.status ?? "") &&
    ["revision", "execution"].every(id => e.report?.checks.some(check => check.id === id && check.passed === true));
  const codeFailed = current && e.report?.status === "NEEDS_ATTENTION" && !codeExecuted;
  const files = Boolean(current && e.bundle && e.delivery?.sourceRevisionId === e.revisionId && e.delivery?.sourceRunId === e.runId && e.delivery?.packageId === e.bundle.id && e.delivery.packageDigest === e.bundle.digest && deliveryFilePresentation(e.bundle.files, "").missing.length === 0);
  const fileVerified = Boolean(verified && files && e.delivery?.status === "SUCCEEDED" && e.delivery.verificationId === e.verification?.id && e.verification?.status === "SUCCEEDED" && e.verification.mainSqlExecuted === true && e.verification.testSqlValidation?.passed === true && regressionsMatchFamily(e.verification.validation,family));
  const publicationCurrent = Boolean(fileVerified && e.release && e.release.packageId === e.bundle?.id &&
    e.release.packageDigest === e.bundle?.digest && e.release.sourceRevisionId === e.revisionId &&
    (e.release.sourceRunId === undefined || e.release.sourceRunId === e.runId) &&
    (e.release.verificationId === undefined || e.release.verificationId === e.verification?.id) &&
    (e.release.sourceAgentTaskId === undefined || e.release.sourceKind !== "AGENT" || e.release.sourceAgentTaskId === e.taskId));
  const stopped = publicationStopped(e.release?.status);
  const batches = e.batches ?? [];
  const reviewedCloud = e.release?.scope === "PRIVATE_CLOUD_TEST" && e.release.sourceKind === "AGENT" && e.release.reviewDigest !== undefined;
  const pair = publicationCurrent && e.publicationReadable === true && e.release && reviewedCloud &&
    e.release.sourceAgentTaskId === e.taskId && e.release.sourceRunId === e.runId &&
    e.release.verificationId === e.verification?.id && e.release.runCount === 2 ? reviewedBatchPair(e.release,batches) : undefined;
  const guidance = releaseGuidance(e,publicationCurrent,pair);
  const executionEvidence = !reviewedCloud || pair?.triggered !== undefined;
  const executed = e.publicationReadable !== false && publicationCurrent && !stopped && executionEvidence && batches.some(b => b.status === "SUCCEEDED" && b.schedulerTriggered === true);
  const healthy = e.monitoringVerified !== false && executed && e.release?.health === "HEALTHY" &&
    (!reviewedCloud || e.release.status === "COMPLETED_CLOUD_TEST") &&
    Number.isSafeInteger(e.release.runCount) && e.release.runCount! > 0 && batches.length === e.release.runCount && new Set(batches.map(b => b.id)).size === batches.length && batches.every(b => b.status === "SUCCEEDED" && b.schedulerTriggered === true && e.events?.some(event => event.type === "BATCH_SUCCEEDED" && event.releaseId === e.release?.id && event.releaseRunId === b.id && event.packageDigest === e.bundle?.digest)) && !(e.alerts ?? []).some(a => a.status === "OPEN");
  const state = (done: boolean, failed = false): JourneyState => e.dirty ? "STALE" : done ? "DONE" : failed ? "ATTENTION" : "PENDING";
  const distribution=distributionMetadataForContext(e.contextId??e.report?.contextId);
  const distributionReceipt=Boolean(distribution&&e.consumption?.protocol==='shuduo-local-distribution-consumption/v1'&&e.consumption.outputContractId===distribution.id&&e.consumption.agentIndependentE2E===false);
  const fundReceipt=Boolean(fund&&["shuduo-local-fund-agent-consumption/v1","shuduo-private-fund-agent-consumption/v1"].includes(e.consumption?.protocol??"")&&e.consumption?.outputContractId===fund.id&&e.consumption.agentIndependentE2E===false);
  const consumptionScopeMatches = e.release?.status === "ACTIVE_LOCAL"
    ? (fund?fundReceipt:distribution?distributionReceipt:e.consumption?.protocol === "shuduo-local-task-consumption/v1") && e.consumption?.scope === "LOCAL_TEST_ONLY"
    : (fund?fundReceipt:e.consumption?.protocol === "shuduo-private-task-consumption/v1") && e.consumption?.scope === "PRIVATE_CLOUD_TEST";
  const consumptionCurrent = current && consumptionScopeMatches && e.consumption?.taskId === e.taskId && e.consumption.packageDigest === e.bundle?.digest&&
    (e.release?.sourceKind==="MANUAL"?e.consumption.releaseId===e.release.id&&e.consumption.sourceKind==="MANUAL"&&e.consumption.agentIndependentE2E===false:e.consumption.releaseId===undefined||e.consumption.releaseId===e.release?.id);
  const consumed = Boolean(healthy && consumptionCurrent && !e.consumption?.truncated && e.consumption?.status === "VERIFIED" && e.consumption.services.some(s => s.serviceType === "XAPI" && s.status === "VERIFIED" && (fund?fundReceipt&&s.fundExposureComposition===true&&s.call?.independentResultVerified===true:distribution?distributionReceipt&&s.distributionComposition===true&&s.fullAssetComposition===false&&s.call?.independentResultVerified===true:s.fullAssetComposition === true) && s.call?.verified === true && s.call.coverage===undefined && s.call.versionId === s.versionId && s.call.rowCount > 0&&
    (e.release?.sourceKind!=="MANUAL"||manualConsumptionEntryMatches(s,e.release.id,batches,e.runId))));
  const singleCustomerVerified=consumptionCurrent&&e.consumption?.services.some(s=>s.status==="VERIFIED"&&s.call?.verified===true&&s.call.coverage==="SINGLE_CUSTOMER");
  const requirementCheck=e.report?.taskId===e.taskId?e.report.checks.find(check=>check.id==='requirement'):undefined;
  const steps: JourneyStep[] = [
    { id: "requirement", label: "需求与口径", state:requirementCheck?state(Boolean(current&&requirementCheck.passed),current&&!requirementCheck.passed):"DONE",
      detail:requirementCheck?(!current?'当前版本的需求理解尚未确认，原记录仅供对照。':requirementCheck.passed?'结构化理解已绑定需求与代码；语义和结果仍须独立核验。':'需求理解与原版本的绑定未通过；不能沿用原交付与批准。'):
       "需求已记录；按已登记证券口径执行，不代表模型已理解任意需求。", target: "agent-requirement" },
    { id: "code", label: "代码与调试", state: state(codeExecuted, codeFailed), detail: e.dirty ? "未保存修改不继承旧结论。" : codeExecuted ? `代码版本 ${e.revisionId!.slice(0, 8)} 已完成实际执行；业务正确性另见独立结果核验。` : codeFailed ? "当前代码执行尚未通过，请查看报错并修正。" : e.revisionId ? `代码版本 ${e.revisionId.slice(0, 8)} 已生成，等待核对执行与调试回执。` : "等待生成代码，可随时人工接管。", target: "agent-code" },
    { id: "validation", label: "独立结果核验", state: state(verified, current && e.report?.status === "NEEDS_ATTENTION"), detail: verified ? (e.fund?"版本、真实执行和登记基金断言通过。":"版本、真实执行、结果和五场景断言通过。") : "查看未通过项；SQL跑通不等于完整核验。", target: "agent-verification" },
    { id: "files", label: "调度与部署文件", state: state(fileVerified, e.delivery?.status === "FAILED"), detail: fileVerified ? "同一版本的交付文件演练通过。" : files ? "文件已生成，仍需实际演练。" : "核验通过后准备版本化交付。", target: "agent-files" },
    { id: "publication", label: "审阅与发布", state: state(executed, publicationCurrent && stopped), detail: executed ? `当前交付包已由调度器执行 · ${e.release?.id.slice(0, 8)}` : guidance?.detail ?? "请审阅本次交付的代码、断言和文件。", target: "agent-publication" },
    { id: "monitoring", label: "上线后监控", state: state(Boolean(healthy), publicationCurrent && (e.release?.health === "CRITICAL" || (e.alerts ?? []).some(a => a.status === "OPEN"))), detail: healthy ? "所有计划批次成功，无未解除告警。仅本次测试范围。" : "请核对批次结果、监控事件和告警。", target: "agent-publication" },
    { id: "services", label: "DAPI / XAPI消费", state: state(consumed, Boolean(consumptionCurrent && e.consumption?.services.some(s => s.status === "NEEDS_ATTENTION"))), detail: consumed ? "当前包的组合接口、历史授权调用与实际快照对照通过；不是外部系统验收。" : singleCustomerVerified ? "单客户授权调用已核验，批次消费验收待核对。" : "到同任务服务工作台核对来源、授权调用与日志；本视图尚未核验消费。", target: "agent-service-handoff" },
  ];
  const pending: JourneyStep = steps.find(step => step.state !== "DONE") ?? { id:"evidence",label:"查看完整证据",state:"DONE",detail:"当前任务的测试范围证据已齐；仍不代表自主E2E或公网验收。",target:"agent-service-handoff" };
  const next = guidance && (pending.id === "publication" || pending.id === "monitoring") ? {...pending,...guidance} : pending;
  return { steps, next, current, fileVerified, publicationCurrent, reviewedBatches:pair };
}
