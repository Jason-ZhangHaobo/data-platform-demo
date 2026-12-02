import {verifyOutputRows,outputContractForContext} from './output-contracts.mjs';
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createDeliveryPackage, validateDeliveryPackage, resolveDeliverySchedule, validationMatchesFamily } from "./delivery.mjs";
import { getContext, validationContractId, validationFamilyForContext } from "./context.mjs";
import { deliveryArtifactValue } from "./artifact-store.mjs";
import { resolveExplicitSqlRepairSource } from "./sql-repair-source.mjs";
import { isRetainableLocalSqlFailure } from "./sql-repair-progress.mjs";
import { validationDetails, equalValidationNumber } from "./validation-details.mjs";
import {assistedSqlDeliverySource} from './assisted-sql-delivery-source.mjs';
import {sameAssistedDevelopmentReference} from './assisted-development-reference.mjs';
import {resolveManualContinuation} from './manual-sql-continuation.mjs';
import {verifiedSqlRequirementForRevision,assertSqlRequirementPackageSource,sqlRequirementBinding} from './sql-requirements.mjs';
import {assertSqlClarificationTask} from './sql-clarification.mjs';
import { liveEvidenceProvenance, nonLiveModelLabel } from "./live-lifecycle-provenance.mjs";
import { validStoredAgentDerivation } from "./agent-context-derivation.mjs";
import { storedWorkerBatchResult, verifiedWorkerResultDigest } from "./worker-result-evidence.mjs";
import { isFundContext } from "./fund-contexts.mjs";
import { createFundTestSql, fundDevelopmentBinding, fundRehearsalMatchesPlan, fundRunMatchesRegisteredResult, fundValidationMatches, recheckFundDevelopmentReceipt, verifiedFundRun } from "./fund-delivery.mjs";
import { syncSqlColumnsMatch, syncSqlContractId, syncSqlRowsMatch } from "./sync-sql-input.mjs";
import {rehearsalWakeFor,rehearsalWakeMatches,validRehearsalSettlementEvidence} from './rehearsal-wake.mjs';
import {agentCalendarMatches, agentCalendarScheduledFor} from './agent-calendar-preparation.mjs';

export const durableDeliveryMode = "DURABLE_AGENT_DELIVERY_V1";
export const standaloneManualDeliveryMode='DURABLE_MANUAL_DELIVERY_V1';
const terminal = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const hash = value => createHash("sha256").update(value).digest("hex");
const fail = (status, message) => Object.assign(new Error(message), { status });
export function publicDeliveryTask(task) {
  if (!task) return task;
  const { remoteSubmission, submittedBy, preparationRequestId, rehearsalWakeId, rehearsalSettlementTrigger, ...visible } = task;
  return visible;
}

export function storedFileRehearsal(task, verification) {
  if (!verification || verification.id !== task.verificationId || verification.agentDeliveryTaskId !== task.id ||
      verification.packageId !== task.packageId || verification.packageDigest !== task.packageDigest ||
      !["RUNNING","SUCCEEDED","FAILED","CANCELLED"].includes(verification.status) ||
      !Number.isFinite(verification.reservedDurationMs) || verification.reservedDurationMs <= 0) return;
  return {id:verification.id, status:verification.status, reservedDurationMs:verification.reservedDurationMs,
    ...(Number.isFinite(verification.durationMs) && verification.durationMs >= 0 ? {durationMs:verification.durationMs} : {})};
}

export function storedFileRehearsalFailure(store,project,task,verification) {
  if (task.stage!=="FILE_REHEARSAL_FAILED" || task.status!=="FAILED" || task.actualExecution!==false ||
      !(task.sourcePinned||task.rehearsalPinned) || !storedFileRehearsal(task,verification) ||
      verification.status!=="FAILED" || verification.mode!=="CLOUD_ISOLATED_FILE_REHEARSAL" ||
      verification.isolation!=="FUNCTION_PROCESS" || verification.actualExecution!==false ||
      verification.finishedAt!==task.finishedAt)
    return;
  return storedFileRehearsalResult(store,project,task,verification);
}

export function storedFileRehearsalResult(store,project,task,verification) {
  if (!storedFileRehearsal(task,verification) || verification.finishedAt !== task.finishedAt) return;
  return storedWorkerBatchResult(store,verification,task.remoteSubmission?.prepared?.job,
    `${project}:cloud-rehearsal-result:${verification.id}`);
}

export function storedRehearsalSettlementEvidence(store,project,task,verification) {
  const evidence=verification?.settlementEvidence;
  if (!evidence || task?.rehearsalSettlementTrigger!==evidence.trigger ||
      !validRehearsalSettlementEvidence(evidence,task,verification)) return;
  const result=storedFileRehearsalResult(store,project,task,verification);
  if (result?.resultDigest===evidence.workerResultDigest) return evidence;
}

export function storedBackgroundRehearsalEvidence(store,project,task,verification) {
  if (!task?.rehearsalWakeId || task.sourcePinned!==true || task.rehearsalPinned!==true || task.status!=='SUCCEEDED' ||
      task.stage!=='AWAITING_ENGINEER_REVIEW' || task.actualExecution!==true || verification?.status!=='SUCCEEDED') return;
  const wake=rehearsalWakeFor(store,project,task.id),result=storedFileRehearsalResult(store,project,task,verification);
  if (!result || wake?.id!==task.rehearsalWakeId || !rehearsalWakeMatches(wake,task) ||
      wake.verificationId!==undefined&&wake.verificationId!==verification.id) return;
  return {trigger:'SIGNED_BACKGROUND_EVENT',taskId:task.sourceAgentTaskId,revisionId:task.sourceRevisionId,revisionHash:task.sourceSqlHash,developmentRunId:task.sourceRunId,
    deliveryId:task.id,packageId:task.packageId,packageDigest:task.packageDigest,verificationId:verification.id,
    wakeId:wake.id,workerResultDigest:result.resultDigest};
}

export function storedFundFileRehearsal(store, project, delivery, verification, bundle, plan) {
  const prepared = delivery?.remoteSubmission?.prepared;
  const original = storedFileRehearsalResult(store,project,delivery,verification);
  if (!plan.source.fundDevelopment || !original || !delivery.sourcePinned || !delivery.rehearsalPinned ||
      verification.status !== "SUCCEEDED" || verification.actualExecution !== true ||
      verification.mode !== "CLOUD_ISOLATED_FILE_REHEARSAL" || verification.isolation !== "FUNCTION_PROCESS" ||
      verification.published !== false || verification.id === plan.source.runId ||
      !fundRehearsalMatchesPlan(verification,plan,bundle.files["tests.sql"])) return;
  try {
    const occurrence = resolveDeliverySchedule(plan,verification.scheduledFor);
    const job = JSON.parse(prepared.serialized), input = JSON.parse(job.body);
    if (!occurrence.eligible || occurrence.businessDate !== plan.source.fundLookthrough.businessDate ||
        !isDeepStrictEqual(occurrence,verification.occurrence) || !isDeepStrictEqual(job,prepared.job) ||
        input.requestId !== verification.id || input.sql !== bundle.files["main.sql"] ||
        input.testSql !== bundle.files["tests.sql"] || !isDeepStrictEqual(input.context,plan.fixtures.context) ||
        !isDeepStrictEqual(input.validationContexts,plan.fixtures.validationContexts)) return;
    return {jobDigest:hash(prepared.serialized),resultDigest:original.resultDigest};
  } catch { return; }
}

// Read-only evidence selection. A skipped repair may display only the exact
// earlier failed run it references; this is never a delivery/publication source.
export function resolveEvidenceSource(agent, read, { allowLocal = false } = {}) {
  const attempt = agent.attempts?.at(-1), code = "AGENT_SQL_UNCHANGED_AFTER_FAILURE";
  const retained = agent.code === code || attempt?.code === code || attempt?.status === "NO_SQL_CHANGE";
  if (!retained) return {
    revision: attempt?.revisionId ? read("revision", attempt.revisionId) : undefined,
    run: attempt?.runId ? read("run", attempt.runId) : undefined,
    retainedFailure: false,
  };
  const invalid = () => Object.assign(fail(409, "原失败证据与当前任务不一致，请核对保留的版本和批次；不会重新执行或准备交付"), {code: "AGENT_RETAINED_FAILURE_SOURCE_INVALID"});
  const local = allowLocal && agent.executionMode === undefined;
  if (agent.status !== "FAILED" || (!local && agent.executionMode !== "DURABLE_SQL_AGENT_V1") || agent.language !== "SPARK_SQL" ||
      agent.code !== code || attempt?.status !== "NO_SQL_CHANGE" || attempt.code !== code || attempt.computationSkipped !== true ||
      attempt.runId !== undefined || attempt.revisionId !== undefined ||
      typeof attempt.sourceRunId !== "string" || attempt.sourceRunId !== agent.runId ||
      typeof attempt.sourceRevisionId !== "string" || attempt.sourceRevisionId !== agent.revisionId) throw invalid();
  if (attempt.sourceKind === "EXPLICIT_FAILED_RUN") {
    if (local || agent.sourceRunId !== attempt.sourceRunId || agent.attempts.slice(0,-1).some(item=>item.runId!==undefined)) throw invalid();
    let source;
    try { source=resolveExplicitSqlRepairSource({sourceRunId:agent.sourceRunId,actorId:agent.submittedBy,contextId:agent.contextId,currentSql:agent.sql,project:agent.projectId,read}); }
    catch { throw invalid(); }
    if (source.revision.id!==attempt.sourceRevisionId) throw invalid();
    return {...source,retainedFailure:true,sourceKind:"EXPLICIT_FAILED_RUN"};
  }
  if (attempt.sourceKind !== undefined) throw invalid();
  const previous = agent.attempts.slice(0, -1).findLast(item => item.runId === attempt.sourceRunId && item.revisionId === attempt.sourceRevisionId);
  const run = read("run", attempt.sourceRunId), revision = read("revision", attempt.sourceRevisionId);
  const executionMatches = local
    ? isRetainableLocalSqlFailure(run)
    : run?.remoteSubmission?.prepared?.job?.jobId === run?.id;
  if (!previous || !["FAILED", "VALIDATION_FAILED"].includes(previous.status) || previous.computationSkipped === true ||
      run?.status !== previous.status || run.agentTaskId !== agent.id || run.contextId !== agent.contextId ||
      run.revisionId !== revision?.id || revision?.contextId !== agent.contextId || revision.author !== agent.submittedBy ||
      typeof revision.sql !== "string" || revision.sql !== agent.sql || run.revisionHash !== revision.hash || hash(revision.sql) !== revision.hash ||
      run.engine !== "Apache Spark" || run.testDouble === true || !executionMatches ||
      (run.status === "VALIDATION_FAILED" && run.mainSqlExecuted !== true) ||
      typeof agent.validationContractId !== "string" || run.validationContractId !== agent.validationContractId) throw invalid();
  return {revision, run, retainedFailure: true, sourceKind:"TASK_FAILED_RUN"};
}

export function developmentVerificationReport(task, run, revision, syncContext) {
  const context = syncContext ?? getContext(task.contextId), expected = context?.expected ?? [];
  const registeredFamily = validationFamilyForContext(task.contextId), legacy = registeredFamily?.id === validationContractId;
  const family = syncContext ? { ...registeredFamily, id: syncSqlContractId, name: syncContext.name } : registeredFamily;
  const rows = run?.rows ?? [], fields = ["holding_market_value", "available_cash", "total_assets", "security_count"];
  const numericEqual = equalValidationNumber;
  const distribution=outputContractForContext(task.contextId);
  const fund = isFundContext(task.contextId);
  const fundCloud = fund && task.executionMode==="DURABLE_SQL_AGENT_V1";
  const fundResult = fundCloud ? Boolean(task.fundPreparation) && run?.isolation==="FUNCTION_PROCESS" && run.engineVersion==="3.5.9" &&
    run.testSqlValidation?.passed===true && run.testSqlValidation.sqlHash===hash(createFundTestSql(expected,task.contextId)) &&
    isDeepStrictEqual(task.fundPreparation,revision?.fundPreparation) && isDeepStrictEqual(task.fundPreparation,run.fundPreparation) &&
    fundRunMatchesRegisteredResult(run,task.contextId) : fund && verifiedFundRun(run,task.contextId);
  const resultsMatch = task.syncInput ? Boolean(syncContext && run?.validation?.selectedPassed && syncSqlRowsMatch(rows, syncContext)) : fund ? fundResult : distribution ? verifyOutputRows(rows,context) : rows.length === expected.length && expected.every(want => {
    const matches = rows.filter(row => row.client_id === want.client_id);
    return matches.length === 1 && fields.every(field => numericEqual(matches[0][field], want[field]));
  });
  const checks = [
    { id: "revision", label: "结果对应当前代码版本", passed: Boolean(revision && revision.contextId === task.contextId &&
      (run?.contextId === undefined || run.contextId === task.contextId) && run?.revisionId === revision.id && run.revisionHash === revision.hash && hash(revision.sql) === revision.hash) },
    { id: "execution", label: "Spark 实际执行完成", passed: ["SUCCEEDED", "VALIDATION_FAILED"].includes(run?.status) && run.engine === "Apache Spark" && run.mainSqlExecuted === true && run.testDouble !== true },
    { id: "results", label: fund ? "组合、交易日、资产类别和敞口匹配独立预期" : distribution?"客户/交易日/分类、市值和占比匹配独立预期":"客户、金额与证券数量匹配独立预期", passed: resultsMatch },
    { id: "regressions", label: fund ? "登记交易日、输入和独立断言一致" : distribution?"持仓去重、现金客户、未分类及零分母等五场景通过":legacy ? "重复持仓、现金变化及现金客户等五场景通过" : "股票持仓、现金变化及现金客户等五场景通过", passed:
      (task.validationContractId === undefined || task.validationContractId === family?.id) &&
      (run?.validationContractId === undefined || run.validationContractId === family?.id) &&
      (fund ? fundValidationMatches(run?.validation, undefined, task.contextId) : validationMatchesFamily(run?.validation, family, { requireContract: true })) },
  ];
  if (task.syncInput)
    checks.push({ id: "outputSchema", label: "冻结持仓输出的字段、顺序和 Spark 类型一致", passed: syncSqlColumnsMatch(run?.columns) });
  if(task.fundPreparation || (task.requirements!==undefined||distribution)&&revision?.source==='LIVE_MODEL')checks.push({id:'requirement',label:'结构化理解绑定当前需求与代码，结果另行核验',
    passed:verifiedSqlRequirementForRevision(task.requirements,task,revision)});
  const passed = run?.status === "SUCCEEDED" && checks.every(check => check.passed);
  return {
    schema: "shuduo-development-verification/v1", taskId: task.id, revisionId: revision?.id,
    revisionHash: revision?.hash, runId: run?.id, contextId: task.contextId,
    status: passed ? "PASSED" : !run || ![...terminal, "VALIDATION_FAILED"].includes(run.status) ? "PENDING" : "NEEDS_ATTENTION",
    summary: passed ? fund ? (fundCloud ? "隔离 Spark 已通过登记交易日的基金结果与测试 SQL 核验。" : "基金 SQL 与登记交易日的独立结果核验通过，可生成同一版本的本机交付文件。") : distribution?"持仓分布的代码、真实执行、复合键与五场景核验通过；占比不含现金，可准备本机交付文件并独立演练。":legacy ? "当前证券业务口径下，代码版本、真实执行、结果和五场景核验均通过，可以准备交付。" : "股票持仓＋可用现金口径的代码、执行、结果和五场景核验均通过；结果不等于客户全资产。" : "尚未形成完整核验结论，请先查看未通过项。",
    definition: context?.definition, checks, rowCount: rows.length, engine: run?.engine, engineVersion: run?.engineVersion,
    validationDetails: fund || task.syncInput ? undefined : validationDetails(run, revision, task.contextId),
    finishedAt: run?.finishedAt, validationContractId: family?.id, validationFamily: family, completionScope: "KNOWN_SECURITIES_CONTRACT",
    notice: "核验仅覆盖所选数据与已登记口径；新增指标需要新的独立预期。",
  };
}

export function verifiedStoredCloudDevelopment(task, revision, run) {
  const attempts = Array.isArray(task.attempts) ? task.attempts : [];
  const attempt = attempts.at(-1), family = validationFamilyForContext(task.contextId);
  if (!family || task.status !== "SUCCEEDED" || attempt?.status !== "SUCCEEDED" ||
      typeof attempt.model !== "string" || !attempt.model || attempt.model.length > 200 || nonLiveModelLabel(attempt.model) ||
      attempts.length > 3 || !Number.isSafeInteger(task.usedTokens) || task.usedTokens < 0 || task.usedTokens > 32000 ||
      revision?.source !== "LIVE_MODEL" || revision.id !== attempt.revisionId || revision.author !== task.submittedBy ||
      typeof revision.sql !== "string" || revision.sql !== task.sql ||
      !run || run.id !== attempt.runId || run.agentTaskId !== task.id || run.contextId !== task.contextId ||
      run.mode !== "DURABLE_REMOTE_SUBMISSION" || run.isolation !== "FUNCTION_PROCESS" || run.engineVersion !== "3.5.9" ||
      run.remoteSubmission?.prepared?.job?.jobId !== run.id ||
      !Array.isArray(run.rows) || run.rows.some(row => !row || typeof row !== "object" || Array.isArray(row)))
    return;
  try {
    if (developmentVerificationReport(task, run, revision).status === "PASSED") return {attempt, attempts, family};
  } catch {
    return;
  }
}

export function pinnedCloudDeliverySource(agent, revision, run, read) {
  const proof = liveEvidenceProvenance(agent,revision,run);
  if (agent.fundPreparation) {
    try {
      fundDevelopmentBinding({agent, run, revision});
      if (proof.nonNative || proof.unconfirmed || developmentVerificationReport(agent, run, revision).status !== "PASSED") return;
      return {revisionId:revision.id, revisionHash:revision.hash, runId:run.id,
        requirementBinding:sqlRequirementBinding(agent.requirements)};
    } catch { return; }
  }
  if (proof.synthetic || proof.nonNative || proof.unconfirmed || agent.sourceRunId !== undefined ||
      !validStoredAgentDerivation(agent,read) || !verifiedStoredCloudDevelopment(agent,revision,run)) return;
  return {revisionId:revision.id,revisionHash:revision.hash,runId:run.id,
    ...(agent.requirements ? {requirementBinding:sqlRequirementBinding(agent.requirements)} : {})};
}

export function manualCloudDeliverySource({store, project, runId, actorId, requireVerified = true}) {
  const run = store.get("run", runId, project), revision = store.get("revision", run?.revisionId ?? "", project),
    provenance = revision?.manualProvenance;
  const assisted=revision?.source==='LIVE_MODEL'?assistedSqlDeliverySource({store,project,run,revision,actorId}):undefined,
    agent=assisted?.agent??store.get("agent",provenance?.originAgentTaskId??"",project);
  if (!assisted&&(!actorId || !agent || agent.executionMode !== "DURABLE_SQL_AGENT_V1" || agent.language !== "SPARK_SQL" ||
      agent.submittedBy !== actorId || revision?.author !== actorId || revision.source !== "MANUAL" ||
      provenance?.kind !== "ENGINEER_EDIT" || provenance.actorId !== actorId || provenance.agentIndependentE2E !== false ||
      revision.contextId !== agent.contextId || run?.contextId !== revision.contextId || run.revisionHash !== revision.hash ||
      hash(revision.sql) !== revision.hash))
    throw fail(403, "人工交付必须属于当前工程师、原任务与同一已保存代码版本");
  const report = {...developmentVerificationReport(agent, run, revision), sourceKind: "MANUAL", agentIndependentE2E: false,
    originAgentStatus: agent.status,...(assisted?{developmentReference:assisted.developmentReference}:{}),
    notice: assisted?'此核验属于人工辅助修正版本；代码仍为模型生成，原参考依据、失败及用量不改写，不计自主完成。':"此核验属于工程师接管版本；原 Agent 的失败、尝试及预算记录保持不变，不计为自主完成。"};
  if (requireVerified && (report.status !== "PASSED" || run.engineVersion !== "3.5.9" || run.isolation !== "FUNCTION_PROCESS" ||
      run.mode !== "DURABLE_REMOTE_SUBMISSION" && run.adapter !== "remote-spark-worker-v1"))
    throw fail(409, "请先完成此人工版本的云端隔离 Spark 执行与五场景独立核验");
  return {agent, revision, run, report,...(assisted?{developmentReference:assisted.developmentReference}:{})};
}

// Each POST crosses one durable boundary; GET only reads a signed Worker receipt.
export function createDurableAgentDelivery({ store, project, runner, artifactStore, persist, assertRunBudget = () => {}, assertExecutionScope = () => {}, reservationSeconds = 30, standaloneManual = false }) {
  const resource=standaloneManual?'manual_delivery_task':'agent_delivery_task',mode=standaloneManual?standaloneManualDeliveryMode:durableDeliveryMode;
  if (!Number.isFinite(reservationSeconds) || reservationSeconds < 1 || reservationSeconds > 300) throw new Error("交付计算预留无效");
  const standaloneSource=(runId,actorId,binding)=>{
    const proof=resolveManualContinuation({store,project,actorId,sourceRunId:runId,binding}),run=store.get('run',proof.binding.runId,project),revision=store.get('revision',proof.binding.revisionId,project);
    return {...proof,run,revision};
  };
  const get = id => {
    const item = store.get(resource, id, project);
    if (!item || item.mode !== mode) throw fail(404, "未找到持久交付任务");
    return item;
  };
  const change = (item, patch) => store.update(resource, item.id, project, patch, { expectedVersion: item.version });
  const source = agent => {
    if(agent.clarification)assertSqlClarificationTask(agent,{store,project});
    if(agent.repairComparison!==undefined||agent.sourceKind==='MANUAL'||agent.sourceAttribution!==undefined)throw fail(409,'人工辅助修正须独立记录来源并重新审阅交付，不能从原生Agent入口继承发布');
    const attempt = agent.attempts?.at(-1), revision = store.get("revision", attempt?.revisionId ?? "", project), run = store.get("run", attempt?.runId ?? "", project);
    if (agent.fundPreparation) {
      if (!pinnedCloudDeliverySource(agent,revision,run)) throw fail(409,"基金交付须绑定原登记交易日、开发版本与签名回执");
      return {revision,run};
    }
    if (agent.status !== "SUCCEEDED" || agent.mode !== "LIVE_MODEL" || attempt?.status !== "SUCCEEDED" || !attempt.model || /TEST_DOUBLE|unconfirmed/.test(attempt.model) || developmentVerificationReport(agent, run, revision).status !== "PASSED")
      throw fail(409, "请先完成真实模型、Spark 与独立结果核验");
    return { revision, run };
  };
  const checkPinnedSource = (agent, {revision,run}, expected) => {
    const actual = pinnedCloudDeliverySource(agent,revision,run,(kind,id)=>store.get(kind,id,project));
    if (!actual || actual.revisionId !== expected.revisionId || actual.revisionHash !== expected.revisionHash ||
        actual.runId !== expected.runId || !isDeepStrictEqual(actual.requirementBinding,expected.requirementBinding))
      throw fail(409,"交付准备的代码版本、Spark 批次或需求依据已变化");
  };
  const checkCalendarPlan = (plan, choice) => {
    if ((plan.calendar.schema === "shuduo-calendar/v2") !== (choice !== undefined))
      throw fail(409, "已保存的交易日历与交付包不一致");
    if (choice !== undefined) agentCalendarScheduledFor(plan, choice);
  };
  const bundleFor = async task => {
    const item = store.get("delivery_package", task.packageId, project);
    if (!item || item.digest !== task.packageDigest || item.manifest.source.sqlHash !== task.sourceSqlHash)
      throw fail(409, "交付文件与已核验源版本不一致");
    await artifactStore.verify(item.artifact, "delivery-package", item.digest, deliveryArtifactValue(item));
    const plan = validateDeliveryPackage(item, task.packageDigest);
    checkCalendarPlan(plan, task.calendarSelection);
    if (plan.source.fundDevelopment) {
      const agent = store.get("agent",task.sourceAgentTaskId,project);
      const {revision,run} = source(agent);
      const {evidence} = fundDevelopmentBinding({agent,revision,run});
      if (task.submittedBy !== agent.submittedBy || plan.source.runId !== run.id ||
          plan.source.revisionId !== revision.id || !isDeepStrictEqual(plan.source.fundDevelopment,evidence))
        throw fail(409,"基金演练包与原开发证据不一致");
    }
    if (task.sourceKind === "MANUAL" && (plan.source.attribution?.kind !== (standaloneManual?"ENGINEER_AUTHORED":"ENGINEER_ASSISTED") ||
        (!standaloneManual&&plan.source.attribution.originAgentTaskId !== task.sourceAgentTaskId) || plan.source.attribution.actorId !== task.submittedBy ||
        plan.source.attribution.agentIndependentE2E !== false||!sameAssistedDevelopmentReference(plan.source.attribution.developmentReference,task.developmentReference))) throw fail(409, "人工交付来源与不可变清单不一致");
    return { item, plan };
  };
  const assertTaskScope = task => {
    if(standaloneManual){
      const source=standaloneSource(task.sourceRunId,task.submittedBy,task.sourceBinding);
      assertExecutionScope(source.revision);
      if(source.revision.id!==task.sourceRevisionId||source.revision.hash!==task.sourceSqlHash||!sameAssistedDevelopmentReference(source.developmentReference,task.developmentReference))throw fail(409,'手工交付来源已变化');
      return;
    }
    const agent = store.get("agent", task.sourceAgentTaskId, project);
    assertExecutionScope(agent);
    const derivation=store.get("delivery_package",task.packageId,project)?.manifest?.source?.derivation;
    if (derivation!==undefined && !isDeepStrictEqual(derivation,agent?.derivedFrom))
      throw fail(409,"交付文件与原派生父版本不一致");
    if (task.sourcePinned) {
      if (!agent || agent.submittedBy !== task.submittedBy) throw fail(409,"交付原任务身份已变化");
      checkPinnedSource(agent,source(agent),{revisionId:task.sourceRevisionId,revisionHash:task.sourceSqlHash,
        runId:task.sourceRunId,requirementBinding:task.sourceRequirementBinding});
    }
    if(agent?.clarification)assertSqlClarificationTask(agent,{store,project});
    if (task.sourceKind === "MANUAL") {
      const source = manualCloudDeliverySource({store, project, runId: task.sourceRunId, actorId: task.submittedBy});
      if (source.agent.id !== task.sourceAgentTaskId || source.revision.id !== task.sourceRevisionId || source.revision.hash !== task.sourceSqlHash||
        !sameAssistedDevelopmentReference(source.developmentReference,task.developmentReference))
        throw fail(409, "人工交付来源已变化");
    }
    const revision=store.get('revision',task.sourceRevisionId,project),run=store.get('run',task.sourceRunId,project);
    if(task.sourceRequirementBinding||(revision?.source==='LIVE_MODEL'&&agent?.requirements)||revision?.requirementBinding){
      if(JSON.stringify(task.sourceRequirementBinding)!==JSON.stringify(agent?.requirements?sqlRequirementBinding(agent.requirements):undefined))throw fail(409,'交付恢复的需求依据已变化');
      assertSqlRequirementPackageSource(store.get('delivery_package',task.packageId,project),{agent,run,revision});
    }
  };
  async function persistDeliveryArtifact(task) {
    if (task.stage !== "PACKAGE_PERSISTING") return task;
    const item = store.get("delivery_package", task.packageId, project);
    assertTaskScope(task);
    if (!item || item.digest !== task.packageDigest) throw fail(409, "交付包检查点不完整");
    if (task.calendarSelection !== undefined || !agentCalendarMatches(item, undefined))
      checkCalendarPlan(validateDeliveryPackage(item, task.packageDigest), task.calendarSelection);
    validateDeliveryPackage(item, task.packageDigest);
    const value = deliveryArtifactValue(item);
    if (item.artifact) await artifactStore.verify(item.artifact,"delivery-package",item.digest,value);
    const artifact = item.artifact ?? await artifactStore.put("delivery-package", item.digest, value);
    task = get(task.id);
    if (task.stage !== "PACKAGE_PERSISTING") return task;
    assertTaskScope(task);
    if (!task.sourcePinned && task.sourceKind !== "MANUAL") {
      const agent = store.get("agent",task.sourceAgentTaskId,project);
      assertSqlRequirementPackageSource(item,{agent,...source(agent)});
    }
    const saved = store.get("delivery_package", item.id, project);
    if (saved?.version !== item.version) throw fail(409,"交付包检查点已变化");
    if (!saved.artifact) store.update("delivery_package", item.id, project, {artifact}, {expectedVersion:item.version});
    task = change(task, {stage: "PACKAGE_READY"}); await persist(); return task;
  }
  async function createManual({runId, actorId, key, sourceBinding}) {
    const source=standaloneManual?standaloneSource(runId,actorId,sourceBinding):manualCloudDeliverySource({store,project,runId,actorId});
    const {agent,revision,run,developmentReference}=source;
    assertExecutionScope(standaloneManual?revision:agent);
    if (typeof key !== "string" || !key || key.length > 100) throw fail(422, "人工交付缺少有效幂等编号");
    const existing = store.list(resource, project).find(t => t.sourceKind === "MANUAL" && (standaloneManual?t.submittedBy===actorId:t.sourceAgentTaskId===agent.id) &&
      t.sourceRunId === run.id && t.sourceRevisionId === revision.id && t.sourceSqlHash === revision.hash && sameAssistedDevelopmentReference(t.developmentReference,developmentReference)&&
      JSON.stringify(t.sourceRequirementBinding)===JSON.stringify(revision.source==='LIVE_MODEL'&&agent?.requirements?sqlRequirementBinding(agent.requirements):undefined)&&["QUEUED", "RUNNING", "SUCCEEDED"].includes(t.status));
    if(existing)assertSqlRequirementPackageSource(store.get('delivery_package',existing.packageId,project),{agent:revision.source==='LIVE_MODEL'?agent:undefined,run,revision});
    const dedup = store.deduplicate(`${project}:${standaloneManual?"standalone-manual-delivery":"manual-cloud-delivery"}:${actorId}:${key}`, hash(JSON.stringify({runId: run.id, revisionHash: revision.hash, ...(standaloneManual?{sourceBinding:source.binding}:{origin:agent.id}),...(developmentReference?{developmentReference}:{}),...(revision.source==='LIVE_MODEL'&&agent?.requirements?{requirement:sqlRequirementBinding(agent.requirements)}:{})})), () => {
      if (existing) return existing;
      const bundle = createDeliveryPackage({run, revision,agent:revision.source==='LIVE_MODEL'?agent:undefined,developmentReference,manualAuthor:standaloneManual, name: standaloneManual?'手工开发 · 已核验证券加工交付':developmentReference?'人工辅助修正 · 已核验证券加工交付':"工程师接管 · 已核验证券加工交付"});
      const task = store.create(resource, project, {mode, sourceKind: "MANUAL",...(standaloneManual?{source:{kind:"MANUAL_RUN",runId:run.id,revisionId:revision.id,revisionHash:revision.hash},sourceBinding:source.binding}:{sourceAgentTaskId:agent.id}),
        sourceRunId: run.id, sourceRevisionId: revision.id, sourceSqlHash: revision.hash,...(standaloneManual?{sourceAttribution:'ENGINEER_AUTHORED',modelRequired:false}:{}), submittedBy: actorId, status: "QUEUED", stage: "PACKAGE_PERSISTING",
        packageDigest: bundle.digest,...(bundle.manifest.source.requirement?{sourceRequirementBinding:bundle.manifest.source.requirement}:{}),...(developmentReference?{developmentReference}:{}), completionScope: standaloneManual?'CLASSIC_MANUAL_DELIVERY_PREPARATION':"MANUAL_DELIVERY_PREPARATION", agentIndependentE2E: false, fullLifecycleE2E: false, publicDeployed: false});
      const item = store.create("delivery_package", project, {...bundle, sourceRunId: run.id, ...(standaloneManual?{manualDeliveryTaskId:task.id}:{agentDeliveryTaskId:task.id}), sourceKind: "MANUAL", agentIndependentE2E: false, stage: "M2A", published: false});
      return change(task, {packageId: item.id});
    });
    await persist(); // Persist the exact package before OSS; an unknown PUT resumes its digest.
    const task = get(dedup.id);
    return publicDeliveryTask(terminal.has(task.status) ? task : await persistDeliveryArtifact(task));
  }
  async function create(agent, key, expected, {preparationTrigger, calendarSelection}={}) {
    if(standaloneManual)throw fail(422,'独立手工交付不能接受Agent任务作为来源');
    assertExecutionScope(agent);
    const { run, revision } = source(agent);
    if (agent.fundPreparation && !expected) throw fail(422,"基金交付须提供已核对的确切开发来源");
    if (expected) checkPinnedSource(agent,{revision,run},expected);
    if (calendarSelection !== undefined && (!expected || agent.fundPreparation || preparationTrigger))
      throw fail(403, "所选交易日历须由原工程师在受邀窗口明确提交");
    const requirement = agent.requirements ? sqlRequirementBinding(agent.requirements) : undefined;
    const findExisting = () => store.list(resource, project).find(t => t.mode === durableDeliveryMode && t.sourceAgentTaskId === agent.id &&
      t.sourceRevisionId === revision.id && t.sourceRunId === run.id && t.sourceSqlHash === revision.hash &&
      isDeepStrictEqual(t.sourceRequirementBinding,requirement) &&
      (t.calendarSelection !== undefined || calendarSelection !== undefined || ["QUEUED","RUNNING","SUCCEEDED"].includes(t.status)));
    const namespace = `${project}:durable-delivery:${agent.id}:${key}`;
    const signature = hash(JSON.stringify({runId:run.id, revisionHash:revision.hash, ...(requirement ? {requirement} : {}),
      ...(calendarSelection !== undefined ? {calendarSelection} : {})}));
    const existing = findExisting();
    const checkExisting = item => {
      if (!isDeepStrictEqual(item.calendarSelection, calendarSelection))
        throw fail(409, "原版本已有交付，交易日历与本次请求不同");
      const saved = store.get("delivery_package", item.packageId, project);
      if (calendarSelection !== undefined && !agentCalendarMatches(saved, calendarSelection))
        throw fail(409, "交付包与原交易日历不符");
      assertSqlRequirementPackageSource(saved, {agent,run,revision});
    };
    if (existing) checkExisting(existing);
    let bundle, artifact;
    if (!existing && !store.deduplicatedId(namespace)) {
      const family = validationFamilyForContext(revision.contextId);
      bundle = createDeliveryPackage({run,revision,agent,calendarSelection,invitedRegisteredCalendar:calendarSelection !== undefined,
        name:agent.fundPreparation ? undefined : family?.id === validationContractId
        ? "客户资产 T+1 · Agent交付" : "股票持仓＋可用现金（非客户全资产）· Agent交付"});
      if (calendarSelection !== undefined) agentCalendarScheduledFor(validateDeliveryPackage(bundle, bundle.digest), calendarSelection);
      if (agent.fundPreparation) {
        await recheckFundDevelopmentReceipt({agent,run,revision},bundle.manifest.source.fundDevelopment,runner);
        const fresh = store.get("agent",agent.id,project);
        assertExecutionScope(fresh);
        const current = source(fresh);
        checkPinnedSource(fresh,current,expected);
        if (!isDeepStrictEqual(fundDevelopmentBinding({agent:fresh,...current}).evidence,bundle.manifest.source.fundDevelopment))
          throw fail(409,"原基金开发证据已变化");
      }
      if (!expected) {
        artifact = await artifactStore.put("delivery-package",bundle.digest,bundle);
        const freshAgent = store.get("agent",agent.id,project);
        assertSqlRequirementPackageSource(bundle,{agent:freshAgent,...source(freshAgent)});
      }
    }
    const dedup = store.deduplicate(namespace, signature, () => {
      const equivalent = existing ?? findExisting();
      if (equivalent) { checkExisting(equivalent); return equivalent; }
      const task = store.create(resource, project, { mode, sourceAgentTaskId: agent.id, sourceRunId: run.id, sourceRevisionId: revision.id, sourceSqlHash: revision.hash, submittedBy: agent.submittedBy, status: "QUEUED",
        stage:artifact?"PACKAGE_READY":"PACKAGE_PERSISTING", packageDigest: bundle.digest,...(requirement?{sourceRequirementBinding:requirement}:{}),
        ...(calendarSelection !== undefined ? {calendarSelection} : {}),
        ...(preparationTrigger==="SIGNED_BACKGROUND_EVENT"?{preparationTrigger}:{}),
        ...(expected?{sourcePinned:true,preparationRequestId:key}:{}), completionScope: "DELIVERY_PREPARATION", fullLifecycleE2E: false, publicDeployed: false });
      const item = store.create("delivery_package", project, { ...bundle, ...(artifact?{artifact}:{}), sourceRunId: run.id, agentDeliveryTaskId:task.id, stage: "M2A", published: false });
      return change(task, { packageId: item.id });
    });
    await persist();
    const task = get(dedup.id);
    if (calendarSelection !== undefined || task.calendarSelection !== undefined) checkExisting(task);
    return publicDeliveryTask(expected ? await persistDeliveryArtifact(task) : task);
  }
  async function reconcile(id, {passive=false, resultEvent=false, rehearsalWakeId, ownerReconciliationActor} = {}) {
    let task = get(id);
    if (terminal.has(task.status) || !task.remoteSubmission) return publicDeliveryTask(task);
    const verificationId = task.verificationId, prepared = task.remoteSubmission.prepared;
    if (passive && (prepared?.job?.jobId !== verificationId ||
        !storedFileRehearsal(task,store.get("delivery_verification",verificationId,project))))
      throw fail(409,"演练批次与原交付包不一致");
    const { item, plan } = await bundleFor(task);
    let receipt;
    try { receipt = await runner.read(prepared,passive ? {cancelOnTimeout:false} : undefined); }
    catch (error) { if (passive || error.code !== "REMOTE_SPARK_TIMEOUT") throw error; receipt = { status: "FAILED", error: "交付文件演练超时" }; }
    if (!receipt) {
      if (resultEvent) throw fail(503,"原演练结果对象暂不可读取");
      return publicDeliveryTask(task);
    }
    task = get(id); if (terminal.has(task.status)) return publicDeliveryTask(task);
    if (passive && (task.verificationId !== verificationId || task.packageId !== item.id || task.packageDigest !== item.digest))
      throw fail(409,"演练批次或交付包已变化");
    const family = { id: plan.source.validationContractId, contextIds: plan.fixtures.validationContexts.map(context => context.id) };
    const fund = plan.source.fundDevelopment !== undefined;
    const proof = verifiedWorkerResultDigest(receipt);
    if (fund && (!proof || typeof prepared.serialized !== "string" ||
        receipt.queueJobDigest !== hash(prepared.serialized))) throw fail(409,"基金演练回执与原签名演练任务不一致");
    if (fund && receipt.status === "SUCCEEDED" &&
        !fundRehearsalMatchesPlan(receipt,plan,item.files["tests.sql"])) throw fail(409,"基金演练结果与原交易日或独立预期不一致");
    const passed = receipt.status === "SUCCEEDED" && receipt.engine === "Apache Spark" && receipt.engineVersion === plan.deployment.runtime.version && receipt.mainSqlExecuted === true && receipt.testDouble !== true && receipt.testSqlValidation?.passed === true && receipt.testSqlValidation.sqlHash === hash(item.files["tests.sql"]) && (fund || validationMatchesFamily(receipt.validation, family));
    const verification = store.get("delivery_verification", task.verificationId, project);
    // Whitelist receipt fields; a Worker cannot overwrite package/source identifiers.
    const result = Object.fromEntries(["engine", "engineVersion", "mainSqlExecuted", "testSqlValidation", "validation", "rows", "columns", "log", "durationMs", "error", "testDouble", "inputEvidence"].filter(k => receipt[k] !== undefined).map(k => [k, receipt[k]]));
    const workerResultDigest=!standaloneManual && (task.sourcePinned||task.rehearsalPinned) &&
      prepared?.job?.jobId===verification.id && prepared.job.projectId===project && storedFileRehearsal(task,verification)
      ? proof : undefined;
    const jobBound=typeof prepared.serialized==="string" && receipt.queueJobDigest===hash(prepared.serialized);
    if (resultEvent && (!workerResultDigest || !jobBound)) return publicDeliveryTask(task);
    if (workerResultDigest && !(Number.isFinite(result.durationMs) && result.durationMs>0)) delete result.durationMs;
    const record = () => {
      const finishedAt=new Date().toISOString(), status=passed?"SUCCEEDED":"FAILED";
      let trigger;
      if (workerResultDigest) {
        if (resultEvent) trigger='SIGNED_RESULT_EVENT';
        else if (jobBound && rehearsalWakeId && rehearsalWakeId===task.rehearsalWakeId) trigger='SIGNED_REHEARSAL_WAKE';
        else if (ownerReconciliationActor && ownerReconciliationActor===task.submittedBy) trigger='OWNER_RECONCILIATION';
      }
      const settlementEvidence=trigger && {trigger,deliveryId:task.id,packageId:task.packageId,
        packageDigest:task.packageDigest,verificationId:verification.id,workerResultDigest};
      const saved=store.update("delivery_verification",verification.id,project,{...result,status,finishedAt,
        ...(workerResultDigest?{workerResultDigest}:{}),...(settlementEvidence?{settlementEvidence}:{}),
        mode:"CLOUD_ISOLATED_FILE_REHEARSAL",actualExecution:passed,published:false});
      change(task,{status,stage:passed?"AWAITING_ENGINEER_REVIEW":"FILE_REHEARSAL_FAILED",actualExecution:passed,finishedAt,
        ...(trigger?{rehearsalSettlementTrigger:trigger}:{}),
        ...(passed?{}:{error:"演练未通过真实执行、测试SQL或独立回归，请检查演练记录。"})});
      return saved;
    };
    if (workerResultDigest) store.deduplicate(`${project}:cloud-rehearsal-result:${verification.id}`,workerResultDigest,record);
    else record();
    task=get(id);
    await persist(); return publicDeliveryTask(task);
  }

  async function settleRehearsal({id,key}, assertResultTarget) {
    const verification=store.get("delivery_verification",id,project);
    const task=verification && store.get("agent_delivery_task",verification.agentDeliveryTaskId ?? "",project);
    const prepared=task?.remoteSubmission?.prepared;
    if (standaloneManual || task?.mode!==durableDeliveryMode || task.sourcePinned!==true || task.rehearsalPinned!==true ||
        (task.sourceKind!==undefined && task.sourceKind!=="AGENT") || task.verificationId!==id ||
        prepared?.resultKey!==key || prepared.job?.jobId!==id || prepared.job.projectId!==project ||
        !storedFileRehearsal(task,verification) ||
        store.deduplicatedId(`${project}:delivery-rehearsal:${task.id}`,task.packageDigest)!==task.id)
      return;
    const agent=store.get("agent",task.sourceAgentTaskId,project);
    if (agent?.submittedBy!==task.submittedBy || typeof task.submittedBy!=="string") return;
    assertResultTarget?.(agent,task);
    if (terminal.has(task.status)) return {state:"REHEARSAL_ALREADY_SETTLED"};
    if (task.status!=="RUNNING" || !["FILE_REHEARSAL_SUBMITTING","FILE_REHEARSAL_RUNNING"].includes(task.stage) ||
        verification.status!=="RUNNING") return;
    const owner=store.get("auth_user",task.submittedBy,project);
    if (owner?.status!=="ACTIVE" || !owner.memberships?.some(member=>member.projectId===project &&
        ["ADMIN","ENGINEER"].includes(member.role))) return {state:"REHEARSAL_OWNER_INACTIVE"};
    // The original POST has already reserved this exact job. A signed result
    // can settle a lost submit acknowledgement, even after the write window.
    // This path never calls advance, submit, cancel, or publication.
    const settled=await reconcile(task.id,{passive:true,resultEvent:true});
    return {state:terminal.has(settled.status) ? "REHEARSAL_SETTLED" : "REHEARSAL_RESULT_UNCONFIRMED"};
  }
  async function advance(id, expectedVersion, expectedRehearsal, {rehearsalWakeId,assertWakeAuthority,ownerActor}={}) {
    let task = get(id);
    const wake=!standaloneManual && rehearsalWakeFor(store,project,task.id);
    if (rehearsalWakeId && (!assertWakeAuthority || wake?.id!==rehearsalWakeId || !rehearsalWakeMatches(wake,task) ||
        task.sourcePinned!==true || !expectedRehearsal || (task.remoteSubmission && task.rehearsalWakeId!==wake.id)))
      throw fail(409,"演练委托与原交付或批次不一致");
    if (wake && !rehearsalWakeId && !task.remoteSubmission && !terminal.has(task.status))
      throw fail(409,"原交付已委托后台演练，请读取原任务");
    if (expectedRehearsal && (task.sourceKind === "MANUAL" || standaloneManual ||
        task.packageId !== expectedRehearsal.packageId || task.packageDigest !== expectedRehearsal.packageDigest ||
        task.verificationId !== expectedRehearsal.verificationId ||
        (expectedRehearsal.verificationId && !task.sourcePinned && !task.rehearsalPinned)))
      throw fail(409,"演练须绑定原交付包和批次");
    if (terminal.has(task.status)) return publicDeliveryTask(task);
    assertTaskScope(task);
    if (expectedVersion !== task.version) throw fail(409, "交付任务已更新，请刷新后继续");
    const protectedRehearsal = Boolean(expectedRehearsal || task.sourcePinned || task.rehearsalPinned);
    if (expectedRehearsal && (task.stage === "PACKAGE_PERSISTING" || expectedRehearsal.verificationId && !task.remoteSubmission))
      throw fail(409,"原交付包或演练批次尚未就绪");
    if (task.sourcePinned && isFundContext(store.get("agent",task.sourceAgentTaskId,project)?.contextId) && !expectedRehearsal)
      throw fail(422,"基金演练须确认原交付包及摘要");
    if (protectedRehearsal && task.remoteSubmission) return reconcile(id,{passive:true,rehearsalWakeId,
      ownerReconciliationActor:expectedRehearsal?.verificationId ? ownerActor : undefined});
    if (task.sourceKind === "MANUAL") task = await persistDeliveryArtifact(task);
    else if (task.stage === "PACKAGE_PERSISTING") return publicDeliveryTask(await persistDeliveryArtifact(task));
    if (terminal.has(task.status)) return publicDeliveryTask(task);
    if (task.sourceKind === "MANUAL" && task.remoteSubmission && !task.remoteSubmission.submitted) {
      await reconcile(task.id); task = get(task.id);
      if (terminal.has(task.status)) return publicDeliveryTask(task);
    }
    const { item, plan } = await bundleFor(task);
    const fund = plan.source.fundDevelopment;
    if (fund) {
      const agent = store.get("agent",task.sourceAgentTaskId,project);
      await recheckFundDevelopmentReceipt({agent,...source(agent)},fund,runner);
    }
    const refreshed=get(id);
    if(terminal.has(refreshed.status))return publicDeliveryTask(refreshed);
    if(refreshed.version!==task.version)throw fail(409,'交付任务已更新，请读取原任务后继续');
    task=refreshed;
    if (!task.remoteSubmission) {
      if (rehearsalWakeId) assertWakeAuthority(wake.binding);
      assertTaskScope(task); // Storage reads may outlive the selected source or session.
      assertRunBudget();
      const businessIndex = plan.calendar.tradingDays.indexOf(plan.fixtures.context.businessDate), nextDay = plan.calendar.tradingDays[businessIndex + 1];
      if (!nextDay) throw fail(422, "日历中缺少下一交易日，无法演练");
      const scheduledFor = `${nextDay}T${plan.schedule.at}+08:00`, occurrence = resolveDeliverySchedule(plan, scheduledFor);
      if (!occurrence.eligible || occurrence.businessDate !== plan.fixtures.context.businessDate) throw fail(422, "调度业务日与冻结输入不一致");
      const reserve = () => {
        const verification = store.create("delivery_verification", project, { packageId: item.id, packageDigest: item.digest, ...(standaloneManual?{manualDeliveryTaskId:task.id}:{agentDeliveryTaskId:task.id}), scheduledFor, occurrence, status: "RUNNING", mode, isolation: "FUNCTION_PROCESS", reservedDurationMs: reservationSeconds * 1000, published: false });
        const prepared = runner.prepare({ sql: item.files["main.sql"], testSql: item.files["tests.sql"], context: plan.fixtures.context, validationContexts: plan.fixtures.validationContexts }, verification.id);
        return change(task, { status: "RUNNING", stage: "FILE_REHEARSAL_SUBMITTING", verificationId: verification.id,
          ...(rehearsalWakeId?{rehearsalWakeId}:{}),
          ...(protectedRehearsal ? {rehearsalPinned:true} : {}), remoteSubmission: { prepared, submitted: false } });
      };
      if (protectedRehearsal) {
        if (task.stage !== "PACKAGE_READY" || task.verificationId) throw fail(409,"原演练批次待核对");
        const saved = store.deduplicate(`${project}:delivery-rehearsal:${task.id}`,item.digest,reserve);
        if (saved.replayed) return reconcile(id,{passive:true,rehearsalWakeId});
        task = get(saved.id);
      } else {
        task = reserve();
      }
      await persist();
    }
    task=get(id);
    if(terminal.has(task.status))return publicDeliveryTask(task);
    if (!task.remoteSubmission.submitted) {
      if (rehearsalWakeId) assertWakeAuthority(wake.binding);
      assertTaskScope(task); // Recheck after durable persistence, before new computation.
      await runner.submit(task.remoteSubmission.prepared,protectedRehearsal?{retry:false}:undefined);
      task = get(id); if (terminal.has(task.status)) return publicDeliveryTask(task);
      task = change(task, { stage: "FILE_REHEARSAL_RUNNING", remoteSubmission: { ...task.remoteSubmission, submitted: true } });
      await persist();
    }
    return reconcile(id,{passive:protectedRehearsal,rehearsalWakeId});
  }
  async function cancel(id) {
    let task = get(id); if (terminal.has(task.status)) return publicDeliveryTask(task);
    if(standaloneManual){const revision=store.get("revision",task.sourceRevisionId,project);assertExecutionScope(revision);}else assertExecutionScope(store.get("agent", task.sourceAgentTaskId, project));
    task = change(task, { status: "CANCELLED", stage: "CANCELLED", finishedAt: new Date().toISOString() });
    if (task.verificationId) store.update("delivery_verification", task.verificationId, project, { status: "CANCELLED", finishedAt: task.finishedAt });
    await persist();
    if (task.remoteSubmission) await runner.cancel(task.remoteSubmission.prepared);
    return publicDeliveryTask(task);
  }
  return { create, createManual, advance, reconcile, settleRehearsal, cancel, bundleFor };
}

export function createStandaloneManualDelivery(options){
  const engine=createDurableAgentDelivery({...options,standaloneManual:true});
  return {create:engine.createManual,advance:engine.advance,reconcile:engine.reconcile,cancel:engine.cancel,bundleFor:engine.bundleFor};
}
