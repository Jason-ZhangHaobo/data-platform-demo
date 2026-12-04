import { createHash, randomUUID } from "node:crypto";
import { reconcileDurableDevelopment } from "./durable-development.mjs";
import { safeModelDiagnostic, modelFailure as diagnosticFailure } from "./model-diagnostics.mjs";
import { sameSqlIgnoringLayout } from "./sql-repair-progress.mjs";
import { buildSqlRepairFeedback, fundSqlRepairMessage } from "./sql-repair-feedback.mjs";
import { resolveExplicitSqlRepairSource } from "./sql-repair-source.mjs";
import { resolveAgentContextDerivation } from "./agent-context-derivation.mjs";
import {resolveSqlRepairComparison,repairComparisonAttribution,explicitRepairAttribution} from './sql-repair-comparison.mjs';
import {resolveAssistedContinuation} from './assisted-sql-delivery-source.mjs';
import {resolveManualContinuation} from './manual-sql-continuation.mjs';
import {sqlRequirementReport,bindSqlRequirementRevision,sqlRequirementBinding,holdingsSqlGenerationForRevision} from './sql-requirements.mjs';
import {resolveSqlClarification,assertSqlClarificationTask} from './sql-clarification.mjs';
import {clarificationAttribution} from './sql-clarification-contract.mjs';
import {liveEvidenceProvenance} from './live-lifecycle-provenance.mjs';
import {isDeepStrictEqual} from "node:util";
import {isFundContext} from "./fund-contexts.mjs";
import {createFundTestSql} from "./fund-delivery.mjs";
import {createFundPreparations} from "./fund-preparation.mjs";
import {agentExecutionTrigger} from "./agent-execution-drivers.mjs";
import {fundSqlStagesProtocol, verifiedFundSqlGeneration} from "./fund-sql-stages.mjs";
import {holdingsSqlStagesProtocol, verifiedHoldingsSqlGeneration} from "./holdings-sql-stages.mjs";
import {otherHoldingsScope} from "./context.mjs";

export const durableSqlAgentMode = "DURABLE_SQL_AGENT_V1";
const terminal = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const fundPreparationChanged=()=>fail(409,"FUND_PREPARATION_SOURCE_CHANGED","原基金准备或登记交易日发生变化");
function assertFundPreparation(task,store,project) {
  const binding=task.fundPreparation;
  if (!binding || task.executionMode!==durableSqlAgentMode ||
      !isDeepStrictEqual(binding,createFundPreparations({store,project,scope:"PRIVATE_CLOUD_TEST"}).bindExecution(
        {requestId:binding.requestId,basisDigest:binding.basisDigest,confirm:true},task.submittedBy,
        {contextId:task.contextId,message:task.message,requestKey:binding.requestId}))) throw fundPreparationChanged();
}

function assertFundRevision(task, revision) {
  if (task.fundSqlProtocol === undefined && revision?.fundSqlGeneration === undefined) return;
  const generation = revision?.fundSqlGeneration;
  if (task.fundSqlProtocol !== fundSqlStagesProtocol || task.mode !== "LIVE_MODEL" ||
      revision?.id !== task.revisionId || revision?.sql !== task.sql || revision?.hash !== generation?.sqlHash ||
      revision?.source !== task.mode || revision?.author !== task.submittedBy || revision?.contextId !== task.contextId ||
      !verifiedFundSqlGeneration(generation, task.sql, task.fundPreparation?.basisDigest))
    throw fail(409, "FUND_SQL_GENERATION_CHANGED", "原基金 SQL 阶段与保存版本不一致");
}

function settledDevelopmentPatch(task,run,now) {
  const attempts=task.attempts.map((attempt,index)=>index===task.attempts.length-1 ? {...attempt,status:run.status} : attempt);
  const finish=(status,error)=>({attempts,status,stage:status,error,finishedAt:new Date(now).toISOString()});
  if (run.status==="SUCCEEDED") return finish("SUCCEEDED");
  if (run.status==="CANCELLED") return finish("CANCELLED","计算任务已取消");
  if (run.code==="REMOTE_SPARK_TIMEOUT") return finish("FAILED","计算任务超时；已保留原批次，请检查执行环境，不自动触发模型重写");
  if (!["FAILED","VALIDATION_FAILED"].includes(run.status))
    throw fail(409,"AGENT_RUN_STATE_INVALID","运行状态需要人工核查");
  if (attempts.length>=task.maxAttempts || task.usedTokens>=task.tokenBudget)
    return finish("FAILED","已达到修正次数或预算上限，请人工检查");
  return {attempts,stage:"READY_FOR_MODEL",status:"QUEUED",
    durable:{...task.durable,validationError:task.fundSqlProtocol === fundSqlStagesProtocol
      ? fundSqlRepairMessage(run, task.contextId)
      : String(run.error ?? run.validation?.issues?.join("；") ?? "执行失败").slice(0,8000)}};
}

// This event path can only settle a previously reserved development job. It
// shares the normal result validation and never has a model or queue writer.
export async function settleAgentDevelopmentResult({id,key},{store,project,runner,persist,validationFamily,now=Date.now,assertResultTarget}) {
  const run=store.get("run",id,project), prepared=run?.remoteSubmission?.prepared;
  if (run?.mode!=="DURABLE_REMOTE_SUBMISSION" || run.isolation!=="FUNCTION_PROCESS" ||
      !run.agentTaskId || prepared?.resultKey!==key || prepared.job?.jobId!==id || prepared.job.projectId!==project) return;
  const task=store.get("agent",run.agentTaskId,project), revision=store.get("revision",run.revisionId,project);
  if (task?.executionMode!==durableSqlAgentMode || task.runId!==id || task.revisionId!==revision?.id ||
      revision?.source!==(task.fundPreparation ? task.mode : "LIVE_MODEL") || revision.author!==task.submittedBy || revision.contextId!==task.contextId ||
      run.contextId!==task.contextId || run.revisionHash!==revision.hash || typeof revision.sql!=="string" ||
      revision.sql!==task.sql || createHash("sha256").update(revision.sql).digest("hex")!==revision.hash ||
      task.attempts?.at(-1)?.runId!==id || task.attempts.at(-1).revisionId!==revision.id ||
      store.deduplicatedId(`${project}:durable-agent-run:${task.id}:${task.attempts.length}`,
        digest({revisionId:revision.id,hash:revision.hash}))!==id) return;
  assertResultTarget?.(task);
  if ((terminal.has(run.status) || run.status==="VALIDATION_FAILED") && task.stage!=="WAITING_FOR_RUN")
    return {state:"DEVELOPMENT_BATCH_ALREADY_SETTLED"};
  if (task.stage!=="WAITING_FOR_RUN") return;
  holdingsSqlGenerationForRevision(task, revision);
  const proof=liveEvidenceProvenance(task,revision,run);
  if (proof.synthetic || proof.nonNative || proof.unconfirmed) return;
  if (isFundContext(task.contextId)) {
    assertFundPreparation(task,store,project);
    assertFundRevision(task,revision);
    if (!isDeepStrictEqual(task.fundPreparation,revision.fundPreparation) ||
        !isDeepStrictEqual(task.fundPreparation,run.fundPreparation)) throw fundPreparationChanged();
  }
  const owner=store.get("auth_user",task.submittedBy,project);
  if (owner?.status!=="ACTIVE" || !owner.memberships?.some(member=>member.projectId===project &&
      ["ADMIN","ENGINEER"].includes(member.role))) return {state:"DEVELOPMENT_BATCH_OWNER_INACTIVE"};
  const family=validationFamily(task.contextId);
  if (!family || family.id!==task.validationContractId || family.id!==run.validationContractId) return;
  let payload;
  try { payload=JSON.parse(prepared.job.body); }
  catch { throw fail(409,"AGENT_RUN_LINK_INVALID","原开发批次正文不合法"); }
  if (payload?.sql!==revision.sql || payload.context?.id!==task.contextId ||
      !Array.isArray(payload.validationContexts) || payload.validationContexts.length!==family.contextIds.length ||
      !family.contextIds.every((contextId,index)=>payload.validationContexts[index]?.id===contextId)) return;
  const saved=await reconcileDurableDevelopment(run,{runner,store,project,persist,contextIds:family.contextIds,
    contractId:family.id,allowSubmit:false,settleResultEvent:result=>{
      store.update("agent",task.id,project,settledDevelopmentPatch(task,result,now()),{expectedVersion:task.version});
    }});
  return {state:saved.workerResultDigest ? "DEVELOPMENT_BATCH_SETTLED" : "DEVELOPMENT_BATCH_RESULT_UNCONFIRMED"};
}

export function publicDurableAgent(task) {
  if (!task || task.executionMode !== durableSqlAgentMode) return task;
  const { durable, submittedBy, ...result } = task;
  return { ...result, recovery: {
    supported: true, driver: "EXPLICIT_ADVANCE", backgroundDispatcherVerified: false,
    confirmationRequired: task.stage === "MODEL_OUTCOME_UNKNOWN",
    modelLeaseExpiresAt: durable?.leaseExpiresAt,
  } };
}

// One explicit POST advances one durable boundary. GET never starts paid work.
// A background dispatcher is intentionally not implied by this implementation.
export function createDurableSqlAgent({ store, project, runner, generator, persist,
  getContext, contextIds, contractId, resolveValidationFamily, assertModelBudget = () => {}, assertRunBudget = () => {}, assertExecutionScope = () => {},
  tokenBudget = 32000, requestTokenLimit = 12000, maxAttempts = 3, fundSqlStages = false, invitedHoldingsSqlStages = false,
  now = Date.now, modelLeaseMs = 90000, waitForModel = start => start() }) {
  for (const value of [tokenBudget, requestTokenLimit, maxAttempts, modelLeaseMs])
    if (!Number.isSafeInteger(value) || value < 1) throw new Error("持久 Agent 配置不合法");
  if (!runner?.prepare || !runner?.submit || !runner?.read || !runner?.cancel)
    throw new Error("持久 Agent 需要可恢复的执行器");
  const active = new Map();
  const stamp = () => new Date(now()).toISOString();
  const get = id => {
    const task = store.get("agent", id, project);
    if (!task || task.executionMode !== durableSqlAgentMode)
      throw fail(404, "DURABLE_AGENT_NOT_FOUND", "未找到当前项目的持久任务");
    return task;
  };
  const change = (task, patch) => store.update("agent", task.id, project, patch, { expectedVersion: task.version });
  const validationFamily = id => {
    const family=resolveValidationFamily?resolveValidationFamily(id):{id:contractId,contextIds};
    if(!family||typeof family.id!=="string"||!family.id||!Array.isArray(family.contextIds)||family.contextIds.length<1||family.contextIds.length>5||
      new Set(family.contextIds).size!==family.contextIds.length||!family.contextIds.includes(id)||family.contextIds.some(key=>!getContext(key)))
      throw fail(409,"AGENT_VALIDATION_FAMILY_INVALID","业务口径或验证用例族不可用，请复核后再执行");
    return family;
  };
  const contextDigest = id => {const family=validationFamily(id);return digest({context:getContext(id),validation:family.contextIds.map(getContext),contractId:family.id});};
  const ownedLease = (id, token) => {
    const task = get(id);
    return task.stage === "MODEL_IN_FLIGHT" && task.durable.leaseToken === token && !terminal.has(task.status);
  };
  const finish = async (task, status, error) => {
    const saved = change(task, { status, stage: status, error, finishedAt: stamp() });
    await persist(); return publicDurableAgent(saved);
  };
  const replaceAttempt = (task, patch) => task.attempts.map((a, i) => i === task.attempts.length - 1 ? { ...a, ...patch } : a);
  const explicitRepairSource = (sourceRunId, actorId, contextId, currentSql) => resolveExplicitSqlRepairSource({sourceRunId, actorId, contextId, currentSql, project,
    read:(kind,id)=>store.get(kind,id,project)});
  const contextDerivation = (derivation, actorId, targetContextId, currentSql) => resolveAgentContextDerivation({derivation, actorId, targetContextId, currentSql, project,
    read:(kind,id)=>store.get(kind,id,project)});
  const markUnknown = async (task, diagnostic = safeModelDiagnostic(diagnosticFailure("MODEL_INTERRUPTED", "LEASE"))) => {
    const saved = change(task, { status: "INTERRUPTED", stage: "MODEL_OUTCOME_UNKNOWN",
      attempts: replaceAttempt(task, { status: "MODEL_OUTCOME_UNKNOWN", usageEstimated: true,
        diagnostic: { ...diagnostic, recordedAt: stamp() } }),
      error: "模型调用结果未确认；已保留预算预留，不会自动重复调用。确认后可在剩余额度内重试。",
      durable: { ...task.durable, leaseToken: undefined, leaseExpiresAt: undefined } });
    active.get(task.id)?.controller.abort();
    await persist(); return saved;
  };
  const markNotSent = async (task, diagnostic) => {
    const saved = change(task, {status:"INTERRUPTED",stage:"MODEL_NOT_SENT",
      attempts:replaceAttempt(task,{status:"MODEL_NOT_SENT",usageEstimated:true,diagnostic:{...diagnostic,recordedAt:stamp()}}),
      error:"模型请求在发送前停止；请先处理配置或预算问题，再选择继续原任务。本次未发起模型请求，此前尝试与保守预算预留保持不变。",
      durable:{...task.durable,leaseToken:undefined,leaseExpiresAt:undefined}});
    active.get(task.id)?.controller.abort();
    await persist();return saved;
  };

  const comparisonBasis=(binding,task)=>resolveSqlRepairComparison({store,project,actorId:task.submittedBy??task.actorId,sourceRunId:task.sourceRunId,
    contextId:task.contextId,currentSql:task.initialSql??task.currentSql,binding});
  const continuationBasis=task=>resolveAssistedContinuation({store,project,actorId:task.submittedBy??task.actorId,binding:task.assistedContinuation,contextId:task.contextId,currentSql:task.initialSql??task.currentSql});
  const manualBasis=task=>resolveManualContinuation({store,project,actorId:task.submittedBy??task.actorId,binding:task.manualContinuation,contextId:task.contextId,currentSql:task.initialSql??task.currentSql});
  async function create({ message, currentSql, contextId, actorId, idempotencyKey, sourceRunId, sourceError, derivation, repairComparison, assistedContinuation, manualContinuation, clarification:clarificationRef, requestBound = false, fundPreparation, mode="LIVE_MODEL", chatSubmission, rehearsalRequested=false, invitedBackgroundDerivation=false }) {
    assertExecutionScope(undefined);
    if (!getContext(contextId) || typeof message !== "string" || !message.trim() || message.length > 2000 ||
        typeof currentSql !== "string" || (!fundPreparation && !currentSql.trim()) || currentSql.length > 20000 ||
        typeof actorId !== "string" || !actorId || typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 100 ||
        !["LIVE_MODEL","SYNTHETIC_MODEL"].includes(mode) || mode==="SYNTHETIC_MODEL" && !fundPreparation)
      throw fail(422, "DURABLE_AGENT_INPUT_INVALID", "持久任务输入不合法");
    if (isFundContext(contextId)!==Boolean(fundPreparation) ||
        fundPreparation && (!requestBound || fundPreparation.requestId!==idempotencyKey ||
          [sourceRunId,sourceError,derivation,repairComparison,assistedContinuation,manualContinuation,clarificationRef].some(value=>value!==undefined)))
      throw fundPreparationChanged();
    if (fundPreparation) assertFundPreparation({fundPreparation,contextId,message,submittedBy:actorId,executionMode:durableSqlAgentMode},store,project);
    if(clarificationRef!==undefined&&[sourceRunId,sourceError,derivation,repairComparison,assistedContinuation,manualContinuation].some(v=>v!==undefined))throw fail(422,'CLARIFICATION_INPUT_CONFLICT','澄清答复不能混用修正、人工或口径派生来源');
    const clarification=clarificationRef===undefined?undefined:resolveSqlClarification({store,project,actorId,binding:clarificationRef,contextId,currentSql,answer:message}).clarification;
    if(manualContinuation!==undefined&&[sourceRunId,sourceError,derivation,repairComparison,assistedContinuation].some(v=>v!==undefined))throw fail(422,'MANUAL_CONTINUATION_CONFLICT','手工成功版本续改不能混用其他来源');
    if(assistedContinuation!==undefined&&[sourceRunId,sourceError,derivation,repairComparison].some(v=>v!==undefined))throw fail(422,'ASSISTED_CONTINUATION_CONFLICT','成功版本续改不能混用失败来源、对照或口径派生');
    if (derivation !== undefined && (sourceRunId !== undefined || sourceError !== undefined || repairComparison !== undefined))
      throw fail(422, "AGENT_CONTEXT_DERIVATION_CONFLICT", "成功版本口径变更不能同时引用失败修正来源");
    const derivedFrom = derivation === undefined ? undefined : contextDerivation(derivation, actorId, contextId, currentSql);
    if ((sourceRunId !== undefined || sourceError !== undefined) &&
        (typeof sourceRunId !== "string" || !/^[a-f0-9-]{36}$/.test(sourceRunId) || typeof sourceError !== "string" || !sourceError || sourceError.length > 8000))
      throw fail(422, "DURABLE_AGENT_REPAIR_INVALID", "修正任务必须绑定有效失败批次及其错误");
    if (sourceRunId) {
      const {run}=explicitRepairSource(sourceRunId,actorId,contextId,currentSql);
      const actualError=String(run.error || run.validation?.issues?.join("；") || "独立业务校验未通过").slice(0,8000);
      if (sourceError!==actualError) throw fail(409,"AGENT_REPAIR_SOURCE_INVALID","修正错误必须来自同一已保存失败批次，不能替换诊断内容");
    }
    const basis=repairComparison===undefined?undefined:comparisonBasis(repairComparison,{actorId,sourceRunId,contextId,currentSql});
    const continuation=assistedContinuation===undefined?undefined:continuationBasis({actorId,assistedContinuation,contextId,currentSql});
    const manual=manualContinuation===undefined?undefined:manualBasis({actorId,manualContinuation,contextId,currentSql});
    const family=validationFamily(contextId);
    const derivedHoldings=invitedBackgroundDerivation&&!requestBound&&!chatSubmission&&Boolean(derivedFrom&&otherHoldingsScope(derivedFrom.contextId));
    const signature = digest({ message, currentSql, contextId, ...(fundPreparation ? {fundPreparation} : {}), ...(sourceRunId ? { sourceRunId, sourceError } : {}), ...(derivedFrom ? {derivation:derivedFrom} : {}),...(basis?{repairComparison:basis.binding}:{}),...(continuation?{assistedContinuation:continuation.binding}:{}),...(manual?{manualContinuation:manual.binding}:{}),...(clarification?{clarification:clarification.digest}:{}),...(rehearsalRequested?{rehearsalRequested:true}:{}) });
    const result = store.deduplicate(`${project}:durable-agent:${actorId}:${idempotencyKey}`, chatSubmission?.signature ?? signature, () =>
      store.create("agent", project, { message, sql: currentSql, initialSql: currentSql, sourceRunId, language: "SPARK_SQL", contextId,
        ...(chatSubmission?{chatChange:chatSubmission.marker}:{}),
        ...(requestBound ? {requestBound:true} : {}),
        ...(rehearsalRequested?{rehearsalRequested:true}:{}),
        ...(fundPreparation ? {fundPreparation} : {}),
        ...(fundPreparation && fundSqlStages && mode === "LIVE_MODEL" ? {fundSqlProtocol:fundSqlStagesProtocol} : {}),
        ...((requestBound||derivedHoldings) && invitedHoldingsSqlStages && mode === "LIVE_MODEL" && otherHoldingsScope(contextId)
          ? {holdingsSqlProtocol:holdingsSqlStagesProtocol,...(derivedHoldings?{holdingsSqlScope:"INVITED_DERIVATION"}:{})} : {}),
        ...(clarification?{clarification,...clarificationAttribution({clarification})}:derivedFrom?clarificationAttribution(store.get('agent',derivedFrom.taskId,project)):{}),
        ...(derivedFrom ? {derivedFrom} : {}),...(sourceRunId?explicitRepairAttribution(sourceRunId):{}),...(basis?{repairComparison:basis.binding,...basis.attribution}:{}),
        ...(continuation?{assistedContinuation:continuation.binding,...continuation.attribution}:{}),...(manual?{manualContinuation:manual.binding,...manual.attribution}:{}),
        submittedBy: actorId, status: "QUEUED", stage: "READY_FOR_MODEL", attempts: [], usedTokens: 0,
        maxAttempts, tokenBudget, requestTokenLimit, executionMode: durableSqlAgentMode, mode,
        completionScope: "SQL_DEVELOPMENT", fullLifecycleE2E: false, validationContractId: family.id,
        durable: { contextDigest: contextDigest(contextId), ...(sourceError ? { validationError: sourceError } : {}) } }));
    await persist(); return publicDurableAgent(get(result.id));
  }

  async function generate(task, trigger) {
    if (task.fundPreparation) assertFundPreparation(task,store,project);
    const previousFundRevision = task.fundSqlProtocol && task.revisionId ? store.get("revision", task.revisionId, project) : undefined;
    if (task.fundSqlProtocol && task.revisionId) assertFundRevision(task, previousFundRevision);
    if (task.holdingsSqlProtocol && task.revisionId)
      holdingsSqlGenerationForRevision(task, store.get("revision", task.revisionId, project));
    if(task.clarification){try{assertSqlClarificationTask(task,{store,project});}catch(cause){return finish(change(task,{code:'CLARIFICATION_SOURCE_CHANGED'}),'FAILED',cause.message);}}
    if(task.manualContinuation)manualBasis(task);
    if(task.assistedContinuation)continuationBasis(task);
    const comparison=task.repairComparison?comparisonBasis(task.repairComparison,task):undefined;
    if (task.derivedFrom !== undefined && task.revisionId === undefined) {
      const {kind, taskId, revisionId, runId, revisionHash} = task.derivedFrom;
      const checked = contextDerivation({kind, taskId, revisionId, runId, revisionHash}, task.submittedBy, task.contextId, task.sql);
      if (JSON.stringify(checked) !== JSON.stringify(task.derivedFrom) || task.initialSql !== task.sql)
        throw fail(409, "AGENT_CONTEXT_SOURCE_INVALID", "原成功来源与保存的派生关系不一致，未启动模型");
    }
    const explicitSource = !task.runId && task.sourceRunId
      ? explicitRepairSource(task.sourceRunId,task.submittedBy,task.contextId,task.sql) : undefined;
    const remaining = task.tokenBudget - task.usedTokens;
    if (remaining < 1 || task.attempts.length >= task.maxAttempts)
      return finish(task, "FAILED", "已达到模型预算或尝试次数上限");
    assertModelBudget();
    const reserved = Math.min(task.requestTokenLimit, remaining), token = randomUUID();
    task = change(task, { status: "RUNNING", stage: "MODEL_IN_FLIGHT", error: undefined, startedAt: task.startedAt ?? stamp(),
      usedTokens: task.usedTokens + reserved,
      attempts: [...task.attempts, { attempt: task.attempts.length + 1, status: "MODEL_IN_FLIGHT", startedAt: stamp(),
        model: "unconfirmed", modelTrigger: trigger, usage: { total_tokens: reserved }, usageEstimated: true }],
      durable: { ...task.durable, leaseToken: token, leaseExpiresAt: new Date(now() + modelLeaseMs).toISOString() } });
    await persist(); // Never call a model before its attempt and budget are durable.
    if (!ownedLease(task.id, token)) return publicDurableAgent(get(task.id));
    const leaseDeadline = Date.parse(task.durable.leaseExpiresAt);
    if (now() >= leaseDeadline) return publicDurableAgent(await markUnknown(get(task.id)));
    const controller = new AbortController();
    const flight = { controller, token, receivedAt: undefined };
    active.set(task.id, flight);
    let onAbort;
    const interrupted = new Promise((_, reject) => {
      onAbort = () => reject(new Error("Model step interrupted"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    const watchdog = setTimeout(() => controller.abort(), Math.max(1, Math.min(modelLeaseMs, leaseDeadline - now())));
    watchdog.unref?.();
    let generated;
    const modelStarted = now();
    try {
      const startModel = async () => {
        if (controller.signal.aborted || now() >= leaseDeadline || !ownedLease(task.id, token)) throw new Error("Model step no longer owned");
        if(task.clarification){try{assertSqlClarificationTask(get(task.id),{store,project});}catch{throw Object.assign(Error('原澄清依据已变化；没有发送模型请求'),{clarificationSourceChanged:true});}}
        if (task.fundPreparation) {
          try { assertFundPreparation(get(task.id),store,project); }
          catch { throw Object.assign(diagnosticFailure("FUND_PREPARATION_SOURCE_CHANGED","PREPARE"),{fundPreparationChanged:true}); }
        }
        const previousRun = store.get("run", task.runId ?? "", project);
        const feedbackRun = previousRun?.agentTaskId===task.id && previousRun.revisionId===task.revisionId ? previousRun : explicitSource?.run;
        const result = await generator({ message: task.message, context: getContext(task.contextId),
          ...(task.clarification?{clarification:task.clarification}:{}),
          ...(task.fundPreparation?{fundBasisDigest:task.fundPreparation.basisDigest}:{}),
          ...(task.fundSqlProtocol?{fundSqlProtocol:task.fundSqlProtocol,
            ...(previousFundRevision ? {previousFundStages:previousFundRevision.fundSqlGeneration.stages} : {})}:{}),
          ...(task.holdingsSqlProtocol ? {holdingsSqlProtocol:task.holdingsSqlProtocol} : {}),
          currentSql: task.sql, error: task.durable.validationError,
          repairFeedback: feedbackRun ? buildSqlRepairFeedback(feedbackRun, task.contextId,{currentSql:task.sql}) : undefined,
          ...(!task.runId&&comparison?{repairComparison:comparison.summary}:{}),
          remainingBudget: reserved, signal: controller.signal,
          modelBudgetReservation: { taskId: task.id, attempt: task.attempts.length, leaseToken: token } });
        const receivedAt = now();
        if (receivedAt < leaseDeadline && !controller.signal.aborted) {
          // Receipt may have to wait for the stateful request lane. Keep it
          // associated with this lease without extending the durable deadline.
          flight.receivedAt = receivedAt;
          clearTimeout(watchdog);
        }
        return result;
      };
      // Reacquire the request lane even when cancellation or the watchdog wins.
      // Budget and source checks run synchronously before the lane can yield.
      generated = await waitForModel(() => Promise.race([startModel(), interrupted]));
    } catch (error) {
      if (ownedLease(task.id, token)) {
        const current=get(task.id),deadline=Date.parse(current.durable?.leaseExpiresAt);
        if(error?.clarificationSourceChanged || error?.fundPreparationChanged){
          const code=error.fundPreparationChanged ? "FUND_PREPARATION_SOURCE_CHANGED" : "CLARIFICATION_SOURCE_CHANGED";
          const saved=change(current,{attempts:replaceAttempt(current,{status:code,modelRequestSent:false,usageEstimated:true}),
            durable:{...current.durable,leaseToken:undefined,leaseExpiresAt:undefined},code});
          return finish(saved,'FAILED',error.fundPreparationChanged ? "基金准备已变化，模型请求未发送。" :
            '原澄清依据已变化；没有发送模型请求，原尝试与保留额度仍在。请回答当前问题后新建任务。');
        }
        const interrupted=controller.signal.aborted || !Number.isFinite(deadline) || now()>=deadline;
        const diagnostic=safeModelDiagnostic(interrupted
          ? diagnosticFailure("MODEL_INTERRUPTED", "LEASE", {elapsedMs:now()-modelStarted}) : error,now()-modelStarted);
        if (diagnostic.phase==="PREPARE" && diagnostic.requestMayHaveBeenSent===false) await markNotSent(current,diagnostic);
        else await markUnknown(current,diagnostic);
      }
      return publicDurableAgent(get(task.id));
    } finally {
      clearTimeout(watchdog);
      controller.signal.removeEventListener("abort", onAbort);
      if (active.get(task.id) === flight) active.delete(task.id);
    }
    if (!ownedLease(task.id, token)) return publicDurableAgent(get(task.id));
    task = get(task.id);
    if (flight.receivedAt === undefined) return publicDurableAgent(await markUnknown(task));
    const reported = Number(generated?.usage?.total_tokens);
    const spent = Number.isSafeInteger(reported) && reported > 0 ? reported : reserved;
    const attempts = replaceAttempt(task, { model: generated?.model ?? "unconfirmed",
      usage: generated?.usage && Number.isSafeInteger(reported) && reported > 0 ? generated.usage : { total_tokens: reserved },
      usageEstimated: !(Number.isSafeInteger(reported) && reported > 0), status: "GENERATED", modelFinishedAt: new Date(flight.receivedAt).toISOString() });
    const completedPatch = { usedTokens: task.usedTokens - reserved + spent, attempts,
      durable: { ...task.durable, leaseToken: undefined, leaseExpiresAt: undefined } };
    const modelFailure = (code, message) => finish(change(task, { ...completedPatch,
      attempts: attempts.map((a, i) => i === attempts.length - 1 ? { ...a, status: code } : a) }), "FAILED", message);
    if (spent > reserved || completedPatch.usedTokens > task.tokenBudget)
      return modelFailure("MODEL_BUDGET_EXCEEDED", "模型返回的用量超出本次预算，未提交计算任务");
    if(task.clarification){try{assertSqlClarificationTask(task,{store,project});}catch{return modelFailure('CLARIFICATION_SOURCE_CHANGED','原澄清依据在模型返回前发生变化；本次用量保留，未提交计算。');}}
    if (task.fundPreparation) {
      try { assertFundPreparation(task,store,project); }
      catch { return modelFailure("FUND_PREPARATION_SOURCE_CHANGED","原基金依据在模型返回前发生变化；本次用量保留，未提交计算。"); }
    }
    const requirements=sqlRequirementReport({task,message:task.message,context:getContext(task.contextId),generated,attempt:attempts.length});
    if(requirements&&requirements.status!=='MODEL_PROPOSED'){
      const code=requirements.status==='CLARIFICATION_REQUIRED'?'REQUIREMENT_CLARIFICATION_REQUIRED':'REQUIREMENT_EVIDENCE_INVALID';
      const saved=change(task,{...completedPatch,requirements,status:'FAILED',stage:code,code,finishedAt:stamp(),
        error:requirements.interpretation?.question??requirements.reason,
        attempts:attempts.map((a,i)=>i===attempts.length-1?{...a,status:code,computationSkipped:true}:a)});
      await persist();return publicDurableAgent(saved);
    }
    if (typeof generated?.sql !== "string" || !generated.sql.trim() || generated.sql.length > 20000 ||
        typeof generated?.model !== "string" || !generated.model || generated.model.length > 200)
      return modelFailure("MODEL_OUTPUT_INVALID", "模型未返回有效 SQL 或模型标识，未提交计算任务");
    const previous = task.attempts.slice(0, -1).findLast(attempt => attempt.runId === task.runId && attempt.revisionId === task.revisionId);
    let failedRun = store.get("run", previous?.runId ?? "", project),
      failedRevision = store.get("revision", previous?.revisionId ?? "", project);
    const sameFailedSource = previous && ["FAILED", "VALIDATION_FAILED"].includes(previous.status) && failedRun?.status === previous.status &&
      failedRun.agentTaskId === task.id && failedRun.id === task.runId && failedRun.contextId === task.contextId &&
      failedRun.engine === "Apache Spark" && failedRun.testDouble !== true && failedRun.remoteSubmission?.prepared?.job?.jobId === failedRun.id &&
      (failedRun.status !== "VALIDATION_FAILED" || failedRun.mainSqlExecuted === true) &&
      failedRevision?.id === task.revisionId && failedRun.revisionId === failedRevision.id && failedRevision.contextId === task.contextId &&
      failedRevision.author === task.submittedBy && typeof failedRevision.sql === "string" && failedRevision.sql === task.sql &&
      failedRun.revisionHash === failedRevision.hash && createHash("sha256").update(failedRevision.sql).digest("hex") === failedRevision.hash;
    if (explicitSource) {
      try { const source=explicitRepairSource(task.sourceRunId,task.submittedBy,task.contextId,task.sql);failedRun=source.run;failedRevision=source.revision; }
      catch { return modelFailure("AGENT_REPAIR_SOURCE_INVALID","原失败来源已变化，本次模型调用已计入历史，但未提交新的计算任务"); }
    }
    if ((sameFailedSource || explicitSource) && sameSqlIgnoringLayout(generated.sql, failedRevision.sql)) {
      const code = "AGENT_SQL_UNCHANGED_AFTER_FAILURE";
      return finish(change(task, { ...completedPatch, code, sql:failedRevision.sql, revisionId:failedRevision.id, runId:failedRun.id,
        attempts: attempts.map((attempt, index) => index === attempts.length - 1 ? { ...attempt, status: "NO_SQL_CHANGE", code,
          sourceRevisionId: failedRevision.id, sourceRunId: failedRun.id, computationSkipped: true,
          ...(explicitSource ? {sourceKind:"EXPLICIT_FAILED_RUN"} : {}) } : attempt),
      }), "FAILED", "模型本次未对已失败的 SQL 作出有效修改，已停止重复计算。原失败版本和批次保留，请人工修改后重新核验；本次模型调用与费用仍计入历史。");
    }
    if(task.repairComparison){
      try{comparisonBasis(task.repairComparison,task);}catch(cause){
        task=change(task,completedPatch);await persist();return finish(task,'FAILED',cause.message);
      }
    }
    if(task.assistedContinuation){try{continuationBasis(task);}catch(cause){return modelFailure('ASSISTED_CONTINUATION_CHANGED',cause.message);}}
    if(task.manualContinuation){try{manualBasis(task);}catch(cause){return modelFailure('MANUAL_CONTINUATION_CHANGED',cause.message);}}
    const fundSqlGeneration = generated.fundSqlGeneration;
    if ((task.fundSqlProtocol !== undefined || fundSqlGeneration !== undefined) &&
        (task.fundSqlProtocol !== fundSqlStagesProtocol ||
          !verifiedFundSqlGeneration(fundSqlGeneration, generated.sql, task.fundPreparation?.basisDigest)))
      return modelFailure("FUND_SQL_GENERATION_INVALID", "模型未提供与本次需求绑定的分段 SQL，未提交计算。");
    const holdingsSqlGeneration = generated.holdingsSqlGeneration;
    if ((task.holdingsSqlProtocol !== undefined || holdingsSqlGeneration !== undefined) &&
        (task.holdingsSqlProtocol !== holdingsSqlStagesProtocol || !requirements ||
          !verifiedHoldingsSqlGeneration(holdingsSqlGeneration, generated.sql, requirements.basis)))
      return modelFailure("HOLDINGS_SQL_GENERATION_INVALID", "模型未提供与当前需求绑定的持仓明细，未提交计算。");
    // Revision creation and task linkage share an atomic local transaction.
    const linked = store.deduplicate(`${project}:durable-agent-revision:${task.id}:${attempts.length}`,
      digest(generated.sql), () => {
        const rev = store.create("revision", project, { sql: generated.sql.trim(), contextId: task.contextId,
          source: task.mode, author: task.submittedBy, ...(task.fundPreparation?{fundPreparation:task.fundPreparation}:{}),
          ...(fundSqlGeneration ? {fundSqlGeneration} : {}), ...(holdingsSqlGeneration ? {holdingsSqlGeneration} : {}),
          ...repairComparisonAttribution(task),...clarificationAttribution(task), hash: createHash("sha256").update(generated.sql.trim()).digest("hex") });
        if(requirements)store.update('revision',rev.id,project,{requirementBinding:sqlRequirementBinding(bindSqlRequirementRevision(requirements,rev))});
        change(task, { ...completedPatch, stage: "READY_FOR_RUN", sql: rev.sql, revisionId: rev.id,
          ...(requirements?{requirements:bindSqlRequirementRevision(requirements,rev)}:{}),
          explanation: typeof generated.explanation === "string" ? generated.explanation.slice(0,8000) : "",
          attempts: attempts.map((a, i) => i === attempts.length - 1 ? { ...a, revisionId: rev.id } : a) });
        return rev;
      });
    if (get(task.id).revisionId !== linked.id) throw fail(409, "AGENT_REVISION_LINK_INVALID", "代码版本关联不一致");
    await persist(); return publicDurableAgent(get(task.id));
  }

  async function runStep(task, trigger) {
    if (task.fundPreparation) assertFundPreparation(task,store,project);
    if(task.clarification&&task.stage==='READY_FOR_RUN'){try{assertSqlClarificationTask(task,{store,project});}catch(cause){return finish(change(task,{code:'CLARIFICATION_SOURCE_CHANGED'}),'FAILED',cause.message);}}
    if(task.manualContinuation&&task.stage==='READY_FOR_RUN')manualBasis(task);
    if(task.assistedContinuation&&task.stage==='READY_FOR_RUN')continuationBasis(task);
    if(task.repairComparison&&task.stage==='READY_FOR_RUN')comparisonBasis(task.repairComparison,task);
    const family=validationFamily(task.contextId);
    if(task.validationContractId!==family.id)throw fail(409,"AGENT_VALIDATION_CONTRACT_CHANGED","任务绑定的业务口径版本与当前验证契约不一致");
    if (task.stage === "READY_FOR_RUN") {
      const rev = store.get("revision", task.revisionId, project);
      if (!rev) throw fail(409, "AGENT_REVISION_MISSING", "任务代码版本缺失");
      if (task.fundPreparation) assertFundRevision(task, rev);
      holdingsSqlGenerationForRevision(task, rev);
      store.deduplicate(`${project}:durable-agent-run:${task.id}:${task.attempts.length}`,
        digest({ revisionId: rev.id, hash: rev.hash }), () => {
          assertRunBudget();
          const run = store.create("run", project, { status: "QUEUED", revisionId: rev.id,
            revisionHash: rev.hash, contextId: task.contextId, validationContractId: family.id,
            agentTaskId: task.id,...(task.fundPreparation?{fundPreparation:task.fundPreparation}:{}),...repairComparisonAttribution(task),...clarificationAttribution(task), mode: "DURABLE_REMOTE_SUBMISSION", isolation: "FUNCTION_PROCESS", durationMs: 30000 });
          const context=getContext(task.contextId);
          const prepared = runner.prepare({ sql: rev.sql, context, validationContexts: family.contextIds.map(getContext),
            ...(task.fundPreparation?{testSql:createFundTestSql(context.expected,context.id)}:{}) }, run.id);
          if (prepared?.job?.jobId !== run.id) throw new Error("持久运行标识不一致");
          store.update("run", run.id, project, {
            stage: "SUBMITTING", remoteSubmission: { prepared, submitted: false, agentSubmissionTriggers: [] },
          });
          change(task, { stage: "WAITING_FOR_RUN", runId: run.id,
            attempts: replaceAttempt(task, { runId: run.id, status: "QUEUED" }) });
          return run;
        });
      await persist(); task = get(task.id);
    }
    if (terminal.has(task.status) || task.stage === "CANCELLING") return publicDurableAgent(task);
    let run = store.get("run", task.runId, project);
    if (!run || run.agentTaskId !== task.id) throw fail(409, "AGENT_RUN_LINK_INVALID", "运行批次关联不一致");
    // Reconcile reads an existing receipt before considering a resubmission.
    // This also recovers a completed job after its submission deadline elapsed.
    const guarded=task.clarification||task.fundPreparation||task.holdingsSqlProtocol?{read:(...a)=>runner.read(...a),submit:p=>{
      const current=get(task.id);
      if (task.clarification) assertSqlClarificationTask(current,{store,project});
      if (task.fundPreparation) {
        if (!isDeepStrictEqual(current.fundPreparation,task.fundPreparation) || !isDeepStrictEqual(run.fundPreparation,task.fundPreparation))
          throw fundPreparationChanged();
        assertFundPreparation(current,store,project);
        assertFundRevision(current,store.get("revision",run.revisionId,project));
        if (current.fundSqlProtocol && JSON.parse(p.job.body).sql !== current.sql)
          throw fail(409, "FUND_SQL_GENERATION_CHANGED", "原执行任务的 SQL 与保存版本不一致");
      }
      if (task.holdingsSqlProtocol) {
        holdingsSqlGenerationForRevision(current,store.get("revision",run.revisionId,project));
        if (JSON.parse(p.job.body).sql !== current.sql)
          throw fail(409, "HOLDINGS_SQL_GENERATION_CHANGED", "原执行任务的 SQL 与保存版本不一致");
      }
      return runner.submit(p);
    }}:runner;
    if (task.fundPreparation) {
      if (!isDeepStrictEqual(run.fundPreparation,task.fundPreparation)) throw fundPreparationChanged();
      assertFundRevision(task, store.get("revision",run.revisionId,project));
    }
    holdingsSqlGenerationForRevision(task, store.get("revision",run.revisionId,project));
    try{run = await reconcileDurableDevelopment(run, { runner:guarded, store, project, persist, contextIds:family.contextIds,
      contractId:family.id, agentSubmissionTrigger:trigger });}
    catch(cause){if(!String(cause.code??'').startsWith('CLARIFICATION_'))throw cause;
      task=change(get(task.id),{status:'INTERRUPTED',stage:'CLARIFICATION_SOURCE_CHANGED',code:'CLARIFICATION_SOURCE_CHANGED',
        error:'原澄清依据已变化，停止新增提交；原运行编号保留，请先查询已有回执，不能据此假定计算失败。'});await persist();return publicDurableAgent(task);}
    task = get(task.id);
    if (terminal.has(task.status) || task.stage === "CANCELLING") return publicDurableAgent(task);
    if (["QUEUED", "RUNNING"].includes(run.status)) return publicDurableAgent(task);
    const saved=change(task,settledDevelopmentPatch(task,run,now()));
    await persist(); return publicDurableAgent(saved);
  }

  async function advance(id, { expectedVersion, confirmModelRetry = false, executionTrigger } = {}) {
    let task = get(id);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
      throw fail(422, "AGENT_VERSION_REQUIRED", "请提供已读取的任务版本");
    if (typeof confirmModelRetry !== "boolean")
      throw fail(422, "AGENT_RETRY_CONFIRMATION_INVALID", "重试确认必须为布尔值");
    if (task.version !== expectedVersion)
      throw fail(409, "STALE_AGENT_VERSION", "任务已推进，请刷新后再操作");
    if (terminal.has(task.status)) return publicDurableAgent(task);
    assertExecutionScope(task);
    if (task.durable.contextDigest !== contextDigest(task.contextId))
      throw fail(409, "AGENT_CONTEXT_CHANGED", "任务上下文或验证契约已变化，请审阅后创建新任务");
    if (task.stage === "MODEL_IN_FLIGHT") {
      const flight = active.get(task.id);
      if (flight && flight.token === task.durable.leaseToken && flight.receivedAt !== undefined)
        throw fail(409, "AGENT_STEP_BUSY", "已收到模型回执，正在保存原结果，请稍候");
      if (now() < Date.parse(task.durable.leaseExpiresAt))
        throw fail(409, "AGENT_STEP_BUSY", "模型步骤仍有有效租约，不能重复发起");
      task = await markUnknown(task);
    }
    if (task.stage === "MODEL_OUTCOME_UNKNOWN") {
      if (!confirmModelRetry) return publicDurableAgent(task);
      task = change(task, { status: "QUEUED", stage: "READY_FOR_MODEL" }); await persist();
    }
    if (task.stage === "CANCELLING") return cancel(id);
    // Only an explicit advance reaches MODEL_NOT_SENT. Background callers must
    // leave it paused; generate rechecks all existing limits before mutation.
    const trigger = agentExecutionTrigger(executionTrigger);
    if (["READY_FOR_MODEL", "MODEL_NOT_SENT"].includes(task.stage)) return generate(task, trigger);
    if (["READY_FOR_RUN", "WAITING_FOR_RUN"].includes(task.stage)) return runStep(task, trigger);
    throw fail(409, "AGENT_STAGE_INVALID", "无法自动推进当前阶段");
  }

  // Review only: persist a new checkpoint, never call a model from this endpoint.
  async function prepareResume(id, { expectedVersion, confirmModelRetry = false } = {}) {
    const task = get(id);
    assertExecutionScope(task);
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion !== task.version)
      throw fail(409, "STALE_AGENT_VERSION", "任务已变化，请刷新后审阅");
    if (typeof confirmModelRetry !== "boolean") throw fail(422, "AGENT_RETRY_CONFIRMATION_INVALID", "重试确认必须为布尔值");
    if (task.durable.contextDigest !== contextDigest(task.contextId))
      throw fail(409, "AGENT_CONTEXT_CHANGED", "上下文已变化，不能沿用旧任务批准");
    if (!["MODEL_OUTCOME_UNKNOWN", "MODEL_NOT_SENT", "READY_FOR_MODEL", "READY_FOR_RUN", "WAITING_FOR_RUN"].includes(task.stage) || terminal.has(task.status))
      throw fail(409, "AGENT_STAGE_INVALID", "当前步骤不可恢复后台");
    if (task.stage === "MODEL_OUTCOME_UNKNOWN" && !confirmModelRetry)
      throw fail(409, "AGENT_RETRY_CONFIRMATION_REQUIRED", "请审阅未知调用和预算后明确确认重试");
    if (["MODEL_OUTCOME_UNKNOWN", "MODEL_NOT_SENT", "READY_FOR_MODEL"].includes(task.stage)) {
      if (task.attempts.length >= task.maxAttempts || task.usedTokens >= task.tokenBudget)
        throw fail(409, "AGENT_RETRY_LIMIT", "原任务尝试次数或预算已耗尽");
      assertModelBudget();
    }
    const saved = change(task, { ...(["MODEL_OUTCOME_UNKNOWN", "MODEL_NOT_SENT"].includes(task.stage) ? { status: "QUEUED", stage: "READY_FOR_MODEL" } : {}),
      durable: { ...task.durable, resumeReview: { version: task.version, reviewedAt: stamp(), confirmModelRetry } } });
    await persist(); return publicDurableAgent(saved);
  }

  async function cancel(id) {
    let task = get(id);
    if (terminal.has(task.status)) return publicDurableAgent(task);
    assertExecutionScope(task);
    task = change(task, { stage: "CANCELLING", durable: { ...task.durable, leaseToken: undefined, leaseExpiresAt: undefined } });
    await persist(); active.get(id)?.controller.abort();
    const run = task.runId && store.get("run", task.runId, project);
    if (run && !terminal.has(run.status) && run.status !== "VALIDATION_FAILED") {
      if (run.remoteSubmission?.prepared) await runner.cancel(run.remoteSubmission.prepared);
      store.update("run", run.id, project, { status: "CANCELLED", finishedAt: stamp() });
    }
    return finish(get(id), "CANCELLED", "用户取消任务");
  }
  return { create, advance, prepareResume, cancel, get: id => publicDurableAgent(get(id)) };
}
