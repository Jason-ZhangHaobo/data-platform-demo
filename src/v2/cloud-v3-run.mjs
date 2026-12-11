import { isDeepStrictEqual } from "node:util";
import { isAbsolute } from "node:path";
import { sha256 } from "./delivery.mjs";
import { checkpointCaseScope, readCheckpoint, stop, uuid } from "./live-lifecycle-checkpoint.mjs";
import { currentLiveLifecycleContract, liveCaseRequestDigest, liveLifecyclePlan } from "./live-lifecycle-evaluation.mjs";
import { liveEvidenceProvenance, nonLiveModelLabel } from "./live-lifecycle-provenance.mjs";
import { validSettledDevelopmentFailure } from "./agent-execution-evidence.mjs";
import { validStoredWorkerBatchResult } from "./worker-result-evidence.mjs";
import { validationFamilyForContext } from "./context.mjs";
import { sqlRequirementProtocol } from "./sql-requirement-contract.mjs";
import { cloudV3BaseCases, cloudV3CheckpointCase, cloudV3PredecessorApprovals, cloudV3UsageKeys, validCloudV3UsageFloor } from "./cloud-v3-case-selection.mjs";
import { validStoredCloudV3DevelopmentDrivers, validOriginCaptureState, requiredOriginMode } from "./cloud-v3-development-drivers.mjs";
import { validStoredPublicationObservation, validStoredPublicationSchedule } from "./cloud-release-evidence.mjs";
import { validBackgroundPreparationEvidence } from "./delivery-preparation-evidence.mjs";
import { validPublicationInitiation } from "./publication-initiation-evidence.mjs";
import {validBatchConsumptionAttribution} from './service-consumption-attribution.mjs';
import {cloudV3PhaseAttribution} from './cloud-v3-phase-attribution.mjs';
import {validBackgroundRehearsalEvidence, validRehearsalSettlementEvidence} from './rehearsal-wake.mjs';
import {storedAgentConsumptionProofs,validStoredAgentConsumption} from './cloud-v3-agent-consumption.mjs';

const digest = value => typeof value==="string" && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value==="string" && uuid.test(value);
const failureProtocol="shuduo-cloud-v3-settled-failure/v1";
const completionProtocol="shuduo-cloud-v3-completion/v1";
const date = value => typeof value==="string" && Number.isFinite(Date.parse(value));
const billingMonth=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit"});
const hasCloudApplication=state=>digest(state.submission?.windowApprovalDigest) &&
  state.submission?.application?.applicationSource===state.reviewedSource &&
  digest(state.submission?.application?.inspectionDigest);

export function cloudV3CompletionScope(state,proofs) {
  if (!Array.isArray(proofs) || proofs.length!==2) stop("完成回执须核验两个原发布批次");
  if (new URL(state.origin).protocol==="http:" && proofs.every(proof=>proof?.status==="MATCHED_ONLY"))
    return "LOCAL_MATCHED_ONLY";
  if (new URL(state.origin).protocol==="https:" && proofs.every(proof=>proof?.status==="MATCHED") &&
      hasCloudApplication(state))
    return "INVITED_CLOUD_MATCHED";
  stop("原开发窗口、验包或消费范围未获确认");
}

export function validDownstreamFailure(item,failure) {
  const {delivery,rehearsal,publication}=item.actions, code=item.code;
  if (!code || code.taskId!==item.taskId || !id(code.revisionId) || !id(code.runId) ||
      !digest(code.revisionHash) || !Number.isSafeInteger(code.accountedTokens) ||
      code.accountedTokens!==code.reportedTokens || code.reservedTokens!==0 || code.unattributedTokens!==0 ||
      delivery?.status!=="CONFIRMED" || !id(delivery.id) || !id(failure.packageId) || !digest(failure.packageDigest) ||
      failure.packageId!==delivery.packageId || failure.packageDigest!==delivery.packageDigest ||
      !id(failure.verificationId) || (item.rehearsal && item.rehearsal.id!==failure.verificationId) ||
      !Array.isArray(failure.batches) || item.consumption)
    return false;
  if (failure.kind==="FILE_REHEARSAL") {
    const [batch]=failure.batches;
    return Object.keys(failure).length===5 && !publication && failure.batches.length===1 &&
      rehearsal && ["SUBMITTING","UNKNOWN","CONFIRMED"].includes(rehearsal.status) &&
      rehearsal.deliveryId===delivery.id && rehearsal.packageId===failure.packageId && rehearsal.packageDigest===failure.packageDigest &&
      (rehearsal.id===undefined||rehearsal.id===failure.verificationId) &&
      validStoredWorkerBatchResult(batch) && batch.id===failure.verificationId && batch.status==="FAILED";
  }
  if (failure.kind!=="PUBLICATION" || Object.keys(failure).length!==7 || !publication ||
      !["SUBMITTING","UNKNOWN","CONFIRMED"].includes(publication.status) ||
      !id(failure.releaseId) || !digest(failure.reviewDigest) || failure.reviewDigest!==publication.reviewDigest ||
      failure.packageId!==publication.packageId || failure.packageDigest!==publication.packageDigest ||
      failure.verificationId!==publication.verificationId || item.rehearsal?.status!=="SUCCEEDED" ||
      (publication.id!==undefined&&publication.id!==failure.releaseId) || failure.batches.length!==2 ||
      !failure.batches.every(batch=>{
        if (!batch || !id(batch.eventId)) return false;
        const {eventId,...result}=batch;
        return validStoredWorkerBatchResult(result);
      }))
    return false;
  const batches=failure.batches.map(batch=>batch.id);
  return new Set(batches).size===2 && new Set(failure.batches.map(batch=>batch.eventId)).size===2 &&
    failure.batches.some(batch=>batch.status==="FAILED") &&
    (publication.batchIds===undefined||isDeepStrictEqual(publication.batchIds,batches));
}

export function cloudV3FailureReceipt(original,item,failure,checkedAt) {
  const {state,text}=original, protocol=new URL(state.origin).protocol;
  if (!validOriginCaptureState(state,item) || item.pendingDevelopmentOrigins)
    stop("原开发来源采集尚未结算或记录不一致");
  const startedAt=state.previousCase ? state.submission?.submittedAt : item.evaluationStartedAt;
  const provenance=liveEvidenceProvenance(item);
  const downstream=failure?.kind!==undefined;
  const valid=downstream?validDownstreamFailure(item,failure):
    Object.keys(item.actions).length===1 && !item.code && !item.rehearsal && !item.consumption &&
    validSettledDevelopmentFailure(failure);
  const finishes=valid&&downstream?failure.batches.map(batch=>batch.finishedAt):[failure?.finishedAt];
  if (provenance.synthetic || provenance.nonNative || provenance.unconfirmed || item.developmentObservation?.provenance==="TEST_HARNESS" ||
      item.actions.agent.status!=="CONFIRMED" || !id(item.taskId) || item.actions.agent.id!==item.taskId ||
      !valid || !finishes.every(time=>Date.parse(startedAt)<=Date.parse(time) && Date.parse(time)<=Date.parse(checkedAt)) ||
      !(protocol==="http:" || (protocol==="https:" && hasCloudApplication(state))))
    stop("原案例尚无已结算的失败证据");
  const body={protocol:failureProtocol,scope:protocol==="https:"?"INVITED_CLOUD_SETTLED_FAILURE":"LOCAL_SETTLED_FAILURE_ONLY",
    checkedAt,checkpointDigest:sha256(text),evaluationRunId:state.evaluationRunId,caseSetDigest:state.caseSetDigest,
    caseId:item.caseId,requestDigest:item.requestDigest,taskId:item.taskId,failure};
  return {...body,completionDigest:sha256(JSON.stringify(body))};
}

export function validCloudV3ApprovalTiming(timing) {
  return Boolean(timing && Object.keys(timing).length===3 && ["readyAt","reviewedAt","approvedAt"].every(key=>date(timing[key])) &&
    Date.parse(timing.readyAt)<=Date.parse(timing.reviewedAt) && Date.parse(timing.reviewedAt)<=Date.parse(timing.approvedAt));
}

export function validCloudV3Monitoring(publication) {
  const {status,batchIds,monitoring,approvalTiming}=publication??{};
  return status==="CONFIRMED" && Array.isArray(batchIds) && batchIds.length===2 &&
    new Set(batchIds).size===2 && batchIds.every(id) &&
    Array.isArray(monitoring) && monitoring.length===2 && monitoring[0]?.eventId!==monitoring[1]?.eventId &&
    monitoring.every((row,index)=>row?.batchId===batchIds[index] && id(row.eventId) && date(row.observedAt)) &&
    Date.parse(monitoring[0].observedAt)<=Date.parse(monitoring[1].observedAt) &&
    (approvalTiming===undefined || validCloudV3ApprovalTiming(approvalTiming) &&
      monitoring.every(row=>Date.parse(approvalTiming.approvedAt)<=Date.parse(row.observedAt))) &&
    (publication.scheduledBatches===undefined || validStoredPublicationSchedule(publication.scheduledBatches,publication));
}

function hasCloudV3ConsumptionDigests(proof,batchId) {
  return proof?.batchId===batchId &&
    [proof.sourceDigest,proof.planDigest,proof.reportDigest,proof.dapiCallIdDigest,proof.xapiCallIdDigest,
      proof.dapiRowsDigest,proof.xapiRowsDigest].every(digest);
}

export function cloudV3ConsumptionReadiness(state,item) {
  const batchIds=item.actions.publication.batchIds;
  const records=item.consumption??{};
  const expectedStatus=new URL(state.origin).protocol==="https:" ? "MATCHED" : "MATCHED_ONLY";
  const missingBatchIds=[];
  const unconfirmed=new Set();
  const owners=new Map();
  const register=(key,batchId)=>{
    const prior=owners.get(key);
    if (prior!==undefined) {
      unconfirmed.add(prior);
      unconfirmed.add(batchId);
    } else owners.set(key,batchId);
  };
  for (const batchId of batchIds) {
    if (!Object.hasOwn(records,batchId)) {
      missingBatchIds.push(batchId);
      continue;
    }
    const proof=records[batchId];
    if (!hasCloudV3ConsumptionDigests(proof,batchId) || proof.status!==expectedStatus ||
        (proof.attribution!==undefined && !validBatchConsumptionAttribution(proof.attribution,proof)) ||
        (proof.agent!==undefined && !validStoredAgentConsumption(proof.agent,proof))) {
      unconfirmed.add(batchId);
      continue;
    }
    for (const callDigest of [proof.dapiCallIdDigest,proof.xapiCallIdDigest,proof.agent?.dapi.callIdDigest,proof.agent?.xapi.callIdDigest])
      if (callDigest!==undefined) register("call:"+callDigest,batchId);
    if (proof.agent) for (const jobId of [proof.agent.requestId,proof.agent.wakeId]) register("job:"+jobId,batchId);
  }
  const unconfirmedBatchIds=batchIds.filter(batchId=>unconfirmed.has(batchId));
  return {missingBatchIds,unconfirmedBatchIds,
    pendingBatchIds:batchIds.filter(batchId=>missingBatchIds.includes(batchId) || unconfirmed.has(batchId))};
}

function hasReviewedCloudEvidence(state,item,checkedAt) {
  const {code,rehearsal,actions:{agent,delivery,publication}}=item, requirement=code.requirementBinding;
  const {monitoring,approvalTiming}=publication;
  return agent.id===item.taskId && code.taskId===item.taskId &&
    code.sourceKind==="AGENT" && typeof code.model==="string" && Boolean(code.model.trim()) && !nonLiveModelLabel(code.model) &&
    requirement?.protocol===sqlRequirementProtocol && requirement.taskId===item.taskId &&
    digest(requirement.basisDigest) && digest(requirement.reportDigest) &&
    Number.isSafeInteger(code.modelAttempts) && code.modelAttempts>=1 && code.modelAttempts<=3 &&
    Number.isSafeInteger(code.accountedTokens) && code.accountedTokens>0 && code.accountedTokens<=32000 &&
    code.accountedTokens===code.reportedTokens && code.reservedTokens===0 && code.unattributedTokens===0 &&
    delivery?.status==="CONFIRMED" && id(delivery.id) && id(delivery.packageId) &&
    delivery.packageId===publication.packageId && delivery.packageDigest===publication.packageDigest &&
    rehearsal?.status==="SUCCEEDED" && rehearsal.stage==="AWAITING_ENGINEER_REVIEW" && rehearsal.id===publication.verificationId &&
    publication.sourceRunId===code.runId && digest(publication.reviewDigest) && id(publication.reviewId) && id(publication.approvalId) &&
    !delivery.cancelled && !publication.cancelled && validCloudV3ApprovalTiming(approvalTiming) &&
    date(code.createdAt) && Date.parse(state.submission.submittedAt??item.evaluationStartedAt)<=Date.parse(code.createdAt) &&
    Date.parse(code.createdAt)<=Date.parse(approvalTiming.readyAt) &&
    validCloudV3Monitoring(publication) &&
    monitoring.every(row=>Date.parse(row.observedAt)<=Date.parse(checkedAt));
}

function storedConsumptionAttribution(item) {
  const batches=item.actions?.publication?.batchIds;
  for(const [batchId,proof] of Object.entries(item.consumption??{})) {
    if (proof?.attribution===undefined) continue;
    if (!Array.isArray(batches) || !batches.includes(batchId) || proof.batchId!==batchId || !validBatchConsumptionAttribution(proof.attribution,proof))
      stop("原授权消费的批次、调用或签发证据不一致");
  }
  return Array.isArray(batches)?batches.flatMap(batchId=>item.consumption?.[batchId]?.attribution??[]):[];
}

export function cloudV3CompletionReceipt(original,first,checkedAt) {
  const {state,text}=original, action=first.actions?.publication, delivery=first.actions?.delivery;
  if (!validOriginCaptureState(state,first) || first.pendingDevelopmentOrigins)
    stop("原开发来源采集尚未结算或记录不一致");
  const batches=action?.batchIds;
  const provenance=liveEvidenceProvenance(first);
  if (provenance.synthetic || provenance.nonNative || provenance.unconfirmed || first.developmentObservation?.provenance==="TEST_HARNESS" ||
      first.actions?.agent?.status!=="CONFIRMED" ||
      action?.status!=="CONFIRMED" || ![first.taskId,first.code?.revisionId,first.code?.runId,action.id,action.verificationId].every(id) ||
      !digest(first.code?.revisionHash) || !digest(action.packageDigest) ||
      !Array.isArray(batches) || batches.length!==2 || new Set(batches).size!==2 || !batches.every(id) ||
      (delivery?.preparationEvidence!==undefined &&
        (delivery.status!=="CONFIRMED" || !validBackgroundPreparationEvidence(delivery.preparationEvidence,first.code,delivery) ||
         delivery.packageId!==action.packageId || delivery.packageDigest!==action.packageDigest)) ||
      (first.rehearsal?.initiationEvidence!==undefined && (!validBackgroundRehearsalEvidence(first.rehearsal.initiationEvidence,first.code,delivery,first.rehearsal) ||
        first.rehearsal.id!==action.verificationId)) ||
      (first.rehearsal?.settlementEvidence !== undefined && (first.rehearsal.id !== action.verificationId ||
        !validRehearsalSettlementEvidence(first.rehearsal.settlementEvidence,delivery,first.rehearsal,first.rehearsal.initiationEvidence))) ||
      (action.scheduledBatches!==undefined && !validStoredPublicationSchedule(action.scheduledBatches,action)) ||
      (action.initiationEvidence!==undefined && (first.code?.taskId!==first.taskId ||
        !validPublicationInitiation(action.initiationEvidence,first.code,action))) ||
      !date(checkedAt))
    stop("完成回执缺少原双批证据");
  const proofs=batches.map(batchId=>first.consumption?.[batchId]);
  if (!proofs.every((proof,index)=>hasCloudV3ConsumptionDigests(proof,batches[index])) ||
      new Set(proofs.flatMap(proof=>[proof.dapiCallIdDigest,proof.xapiCallIdDigest])).size!==4)
    stop("完成回执缺少原双批证据");
  const scope=cloudV3CompletionScope(state,proofs);
  const attribution=storedConsumptionAttribution(first);
  const agent=storedAgentConsumptionProofs(first);
  if(!agent)stop('原签名消费与独立客户端的调用或批次重叠');
  if (scope==="INVITED_CLOUD_MATCHED" && !hasReviewedCloudEvidence(state,first,checkedAt))
    stop("正式云端完成回执缺少原需求、用量、演练、审阅时间或双批监控证据");
  const body={protocol:completionProtocol,scope,checkedAt,
    checkpointDigest:sha256(text),evaluationRunId:state.evaluationRunId,caseSetDigest:state.caseSetDigest,
    caseId:first.caseId,requestDigest:first.requestDigest,taskId:first.taskId,revisionId:first.code?.revisionId,
    developmentRunId:first.code?.runId,packageDigest:action.packageDigest,verificationId:action.verificationId,
    releaseId:action.id,batchIds:batches,consumptionDigest:sha256(JSON.stringify(proofs)),
    ...(delivery?.preparationEvidence ? {deliveryPreparationEvidence:delivery.preparationEvidence} : {}),
    ...(first.rehearsal?.initiationEvidence ? {rehearsalInitiationEvidence:first.rehearsal.initiationEvidence} : {}),
    ...(first.rehearsal?.settlementEvidence ? {rehearsalSettlementEvidence:first.rehearsal.settlementEvidence} : {}),
    ...(action.initiationEvidence ? {publicationInitiationEvidence:action.initiationEvidence} : {}),
    ...(attribution.length?{consumptionAttribution:attribution}:{}),...(agent.length?{agentConsumption:agent}:{})};
  return {...body,completionDigest:sha256(JSON.stringify(body))};
}

function checkedCompletion(path, original, first) {
  const {state:receipt}=readCheckpoint(path,{privateFile:true});
  const failure=receipt?.protocol===failureProtocol;
  const expected=failure ? cloudV3FailureReceipt(original,first,receipt.failure,receipt.checkedAt)
    : cloudV3CompletionReceipt(original,first,receipt?.checkedAt);
  if (!isDeepStrictEqual(receipt,expected))
    stop(failure ? "失败回执与原检查点或案例不一致" : "完成回执与原检查点、案例或批次不一致");
  return receipt;
}

function validRecordedCreation(item) {
  return id(item?.actions?.agent?.key) && digest(item.actions.agent.bodyHash) &&
    ["PREPARED","SUBMITTING","UNKNOWN","CONFIRMED"].includes(item.actions.agent.status) &&
    ["REQUIREMENT","CODE_AND_DEBUG","DELIVERY_PREPARATION"].includes(item.phase);
}

function caseEvidenceIdentities(item) {
  const publication=item.actions.publication;
  return [item.actions.agent.key,item.taskId,item.code?.revisionId,item.code?.runId,item.actions.delivery?.id,
    item.rehearsal?.id,publication?.id,publication?.reviewId,publication?.approvalId,
    ...(Array.isArray(publication?.batchIds)?publication.batchIds:[]),
    ...(Array.isArray(publication?.scheduledBatches)?publication.scheduledBatches.map(batch=>batch.workerResultDigest):[]),
    ...(Array.isArray(publication?.monitoring)?publication.monitoring.map(event=>event?.eventId):[]),
    ...Object.values(item.consumption??{}).flatMap(proof=>[proof?.dapiCallIdDigest,proof?.xapiCallIdDigest,
      proof?.agent?.wakeId,proof?.agent?.requestId,proof?.agent?.dapi?.callIdDigest,proof?.agent?.xapi?.callIdDigest])]
    .filter(value=>id(value)||digest(value));
}

export function nextCloudV3Definition(fullPlan,entries) {
  const baseCount=cloudV3BaseCases().length;
  if (entries.length<baseCount) return fullPlan.selectedCases[entries.length];
  return fullPlan.selectedCases.slice(baseCount).find(definition=>
    !entries.some(entry=>entry.item.caseId===definition.id) &&
    entries.some(entry=>entry.item.caseId===definition.sourceCaseId && entry.completion && !entry.completion.failure));
}

export function cloudV3DerivationSource(fullPlan,definition,parent) {
  const source=fullPlan.selectedCases.find(entry=>entry.id===definition.sourceCaseId);
  if (!source || parent?.item.caseId!==source.id || !parent.completion || parent.completion.failure)
    stop("派生来源没有原案例成功回执");
  const {item,completion}=parent, code=item.code;
  return {protocol:"shuduo-cloud-v3-derivation-source/v1",sourceCaseId:source.id,
    contextId:source.contextId,validationContractId:validationFamilyForContext(source.contextId).id,
    taskId:item.taskId,revisionId:code.revisionId,runId:code.runId,revisionHash:code.revisionHash,
    completionDigest:completion.completionDigest};
}

export function readCloudV3Cases(path,{completionPath,nextPath,nextCompletionPath,recordsPath}={}) {
  const original=readCheckpoint(path,{privateFile:true});
  const {state,text}=original;
  const {plan,contractId}=checkpointCaseScope(state,state?.evaluationRunId);
  const [first]=state.outcomes;
  if (contractId!==currentLiveLifecycleContract.id || state.caseLimit!==1 || state.outcomes.length!==1 ||
      !validRecordedCreation(first))
    stop("须使用原云端首例检查点");
  const fullPlan=liveLifecyclePlan(plan.contract.expectedCaseCount,{contractId});
  const completion=completionPath ? checkedCompletion(completionPath,original,first) : undefined;
  const entries=[], approvals=[], evidence=new Set();
  let reserveCny=0, usageFloor;
  const retainUsage=observed=>{
    if (!validCloudV3UsageFloor(observed)) stop("原评测用量无法核对");
    if (!usageFloor || observed.month>usageFloor.month) usageFloor=observed;
    else if (observed.month===usageFloor.month) {
      for (const key of cloudV3UsageKeys) usageFloor[key]=Math.max(usageFloor[key],observed[key]);
    }
  };
  const record=(checkpoint,item,completed)=>{
    if (!validOriginCaptureState(checkpoint.state,item) || item.pendingDevelopmentOrigins && completed)
      stop("原开发来源采集状态与已登记阶段不一致");
    if (item.developmentDriverEvidence !== undefined &&
        (!id(item.taskId) || item.actions.agent.status !== "CONFIRMED" || item.actions.agent.id !== item.taskId ||
         item.code?.taskId !== item.taskId || !validStoredCloudV3DevelopmentDrivers(item.developmentDriverEvidence,item.code)))
      stop("原任务、版本或批次的执行触发证据不一致");
    const delivery=item.actions.delivery;
    if (delivery?.preparationEvidence!==undefined &&
        (delivery.status!=="CONFIRMED" || item.code?.taskId!==item.taskId ||
         !validBackgroundPreparationEvidence(delivery.preparationEvidence,item.code,delivery)))
      stop("原交付的后台准备证据不一致");
    const publication=item.actions.publication;
    if(item.rehearsal?.initiationEvidence!==undefined && !validBackgroundRehearsalEvidence(item.rehearsal.initiationEvidence,item.code,delivery,item.rehearsal))
      stop('原文件演练的签名委托与原批次不一致');
    if (item.rehearsal?.settlementEvidence !== undefined &&
        !validRehearsalSettlementEvidence(item.rehearsal.settlementEvidence,delivery,item.rehearsal,item.rehearsal.initiationEvidence))
      stop('原文件演练的结算依据与原批次不一致');
    if (publication?.scheduledBatches!==undefined &&
        (publication.status!=="CONFIRMED" || !id(publication.id) || !digest(publication.packageDigest) ||
          !validStoredPublicationSchedule(publication.scheduledBatches,publication)))
      stop("原发布批次的调度证据不一致");
    if (publication?.monitoringObservation!==undefined &&
        !validStoredPublicationObservation(publication.monitoringObservation,publication))
      stop("原发布批次的上次观察与发布不一致");
    if (publication?.initiationEvidence!==undefined &&
        (publication.status!=="CONFIRMED" || item.code?.taskId!==item.taskId ||
          !validPublicationInitiation(publication.initiationEvidence,item.code,publication)))
      stop("原发布请求的发起证据与批准不一致");
    storedConsumptionAttribution(item);
    if(!storedAgentConsumptionProofs(item))stop('原签名消费与独立客户端的调用或批次重叠');
    const approval=checkpoint.state.submission?.windowApprovalDigest;
    if (approval!==undefined) {
      if (!digest(approval) || approvals.includes(approval)) stop("同一评测不能复用开发窗口审批");
      approvals.push(approval);
    }
    const failure=completed?.failure;
    const identities=[...caseEvidenceIdentities(item),...(failure?.sparkRunIds??[]),
      ...(failure?.batches??[]).map(batch=>batch.id),...(failure?.releaseId?[failure.releaseId]:[])];
    if (identities.some(identity=>evidence.has(identity))) stop("同一评测不能复用其他案例的任务、批次或调用回执");
    for (const identity of identities) evidence.add(identity);
    for (const attempt of [checkpoint.state.submission,...Object.values(item.actions)]) {
      const bill=attempt?.bill;
      if (bill?.unsettledReserveCny!==undefined) {
        if (!Number.isFinite(bill.unsettledReserveCny) || bill.unsettledReserveCny<0 || bill.unsettledReserveCny>=200)
          stop("原评测预留无法核对");
        reserveCny=Math.max(reserveCny,bill.unsettledReserveCny);
      }
      if (attempt?.usage!==undefined) retainUsage({...attempt.usage,month:bill?.month});
    }
    if (item.workbenchUsage !== undefined) retainUsage(item.workbenchUsage);
    const submission=checkpoint.state.submission;
    if (failure?.batches) {
      const attempt=failure.kind==="PUBLICATION"?item.actions.publication:item.actions.rehearsal;
      const sameMonth=failure.batches.filter(batch=>billingMonth.format(new Date(batch.createdAt))===attempt.bill?.month);
      if (attempt.usage && sameMonth.length) retainUsage({...attempt.usage,month:attempt.bill.month,
        remoteSparkRuns:attempt.usage.remoteSparkRuns+sameMonth.length,
        remoteSparkSeconds:attempt.usage.remoteSparkSeconds+sameMonth.reduce((sum,batch)=>sum+batch.durationMs,0)/1000});
    } else if (failure && submission?.usage && [checkpoint.state.previousCase?submission.submittedAt:item.evaluationStartedAt,failure.finishedAt]
        .every(time=>billingMonth.format(new Date(time))===submission.bill.month)) {
      retainUsage({...submission.usage,month:submission.bill.month,
        modelCalls:submission.usage.modelCalls+failure.modelAttempts,
        remoteSparkRuns:submission.usage.remoteSparkRuns+failure.sparkRunIds.length,
        remoteSparkSeconds:submission.usage.remoteSparkSeconds+failure.sparkDurationMs/1000});
    }
    entries.push({checkpoint,item,completion:completed});
  };
  record(original,first,completion);
  if ((nextCompletionPath && !nextPath) || (recordsPath && (nextPath || nextCompletionPath)))
    stop("请选择续接文件列表或第二例的原路径");
  const files=recordsPath?readCheckpoint(recordsPath,{privateFile:true}).state:
    nextPath?[{checkpoint:nextPath,...(nextCompletionPath?{completion:nextCompletionPath}:{})}]:[];
  if (!Array.isArray(files) || files.length>=fullPlan.selectedCases.length ||
      files.some(file=>!file || typeof file.checkpoint!=="string" || !isAbsolute(file.checkpoint) ||
        Object.keys(file).some(key=>!["checkpoint","completion"].includes(key)) ||
        (Object.hasOwn(file,"completion") && (typeof file.completion!=="string" || !isAbsolute(file.completion)))))
    stop("续接列表仅接受按案例顺序排列的检查点和完成回执路径");
  for (const file of files) {
    const next=readCheckpoint(file.checkpoint,{privateFile:true}), {item}=cloudV3CheckpointCase(next.state);
    const previous=next.state.previousCase;
    const parent=entries.at(-1), definition=nextCloudV3Definition(fullPlan,entries);
    if(parent.item.developmentOriginMode===requiredOriginMode && item.developmentOriginMode!==requiredOriginMode)
      stop("续接案例未继承上一例的开发来源采集模式");
    if (!parent.completion || !previous || item.caseId!==definition?.id ||
        next.state.evaluationRunId!==state.evaluationRunId ||
        next.state.startedAt!==state.startedAt || next.state.origin!==state.origin || next.state.projectId!==state.projectId ||
        previous.checkpointDigest!==sha256(parent.checkpoint.text) || previous.completionDigest!==parent.completion.completionDigest ||
        previous.approvalDigest!==(parent.checkpoint.state.submission?.windowApprovalDigest??null) ||
        !isDeepStrictEqual(cloudV3PredecessorApprovals(previous),approvals) || previous.reserveCny!==reserveCny ||
        !isDeepStrictEqual(previous.usageFloor,next.state.caseLimit>2||parent.completion.failure||parent.item.workbenchUsage?usageFloor:undefined) ||
        !validRecordedCreation(item))
      stop("续接案例与原评测、审批历史或上一例完成回执不一致");
    if (definition.kind==="DERIVED" && !isDeepStrictEqual(item.derivationSource,cloudV3DerivationSource(fullPlan,definition,
      entries.find(entry=>entry.item.caseId===definition.sourceCaseId))))
      stop("派生案例与固定父版本或成功回执不一致");
    record(next,item,file.completion?checkedCompletion(file.completion,next,item):undefined);
  }
  return {original,fullPlan,entries,approvals,reserveCny,usageFloor};
}

export function readCloudV3Run(path,options) {
  return summarizeCloudV3Run(readCloudV3Cases(path,options),options);
}

export function summarizeCloudV3Run({original,fullPlan,entries},options) {
  const {state,text}=original, contractId=fullPlan.contract.id, completion=entries[0].completion;
  if(options?.requireHttps && new URL(state.origin).protocol!=="https:") stop("正式回执须来自 HTTPS 受邀入口");
  const cases=cloudV3CaseProgress(fullPlan,entries);
  const last=entries.at(-1);
  const nextCaseId=(last.completion ? nextCloudV3Definition(fullPlan,entries)?.id : last.item.caseId) ?? null;
  return {protocol:"shuduo-cloud-v3-run/v1",verificationMode:"STORED_CHECKPOINT_AND_RECEIPT_ONLY",
    evaluationRunId:state.evaluationRunId,caseSetDigest:state.caseSetDigest,originalCheckpointDigest:sha256(text),
    expectedCaseCount:fullPlan.contract.expectedCaseCount,
    verifiedCloudCaseCount:cases.filter(item=>item.status==="CLOUD_CHAIN_VERIFIED").length,
    ...(entries.some(entry=>entry.completion?.failure)?{settledCloudFailureCount:cases.filter(item=>item.status==="CLOUD_FAILURE_SETTLED").length}:{}),
    nextCaseId, score:summarizeCloudV3Progress(fullPlan.contract,cases),
    ...(completion ? {completionDigest:completion.completionDigest} : {}),
    cases,willExecute:false,executionAuthorized:false,agentIndependentE2E:false,publicDeployed:false};
}

function checkpointStage(state,item) {
  const {agent,delivery,rehearsal,publication}=item.actions;
  if (item.status==="CANCELLED" || item.developmentObservation?.stage==="CANCELLED" ||
      delivery?.cancelled || item.rehearsal?.status==="CANCELLED" || publication?.cancelled)
    return "CANCELLED";
  if (agent.status==="PREPARED") return "PREPARED";
  if (agent.status!=="CONFIRMED") return "CREATION_UNCONFIRMED";
  if (!item.code) return item.pendingDevelopmentOrigins ? "DEVELOPMENT_ORIGINS_PENDING" :
    item.developmentObservation?.stage ?? "DEVELOPMENT_PENDING";
  if (!delivery) return "DELIVERY_PENDING";
  if (delivery.status!=="CONFIRMED") return "DELIVERY_UNCONFIRMED";
  if (item.rehearsal?.status!=="SUCCEEDED")
    return item.rehearsal?.status==="FAILED" ? "REHEARSAL_FAILURE_UNSETTLED" :
      rehearsal?.status==="UNKNOWN" || rehearsal?.status==="SUBMITTING" ? "REHEARSAL_UNCONFIRMED" : "REHEARSAL_PENDING";
  if (!publication) return "REVIEW_PENDING";
  if (publication.status!=="CONFIRMED") return "PUBLICATION_UNCONFIRMED";
  const failureConfirmed=publication.monitoringObservation?.failureConfirmed;
  if (failureConfirmed!==undefined) return failureConfirmed ? "PUBLICATION_FAILURE_UNSETTLED" : "MONITORING_UNCONFIRMED";
  if (!publication.monitoring) return "MONITORING_PENDING";
  if (!validCloudV3Monitoring(publication)) return "MONITORING_UNCONFIRMED";
  const {missingBatchIds,unconfirmedBatchIds}=cloudV3ConsumptionReadiness(state,item);
  if (unconfirmedBatchIds.length) return "CONSUMPTION_UNCONFIRMED";
  return missingBatchIds.length ? "CONSUMPTION_PENDING" : "COMPLETION_RECEIPT_PENDING";
}

function cloudV3CaseProgress(fullPlan,entries) {
  const contractId=fullPlan.contract.id;
  const recorded=new Map(entries.map(entry=>[entry.item.caseId,entry]));
  const verified=entry=>entry?.completion?.scope==="INVITED_CLOUD_MATCHED";
  const cloudFailure=entry=>entry?.completion?.scope==="INVITED_CLOUD_SETTLED_FAILURE";
  const localFailure=entry=>entry?.completion?.scope==="LOCAL_SETTLED_FAILURE_ONLY";
  return fullPlan.selectedCases.map(definition=>{
    const item={caseId:definition.id,kind:definition.kind,contextId:definition.contextId,
      requestDigest:liveCaseRequestDigest(definition,contractId),
      ...(definition.kind==="DERIVED"?{sourceCaseId:definition.sourceCaseId}:{})};
    const existing=recorded.get(definition.id);
    if (existing) {
      const proof=liveEvidenceProvenance(existing.item), stage=checkpointStage(existing.checkpoint.state,existing.item);
      const observation=existing.item.developmentObservation;
      const status=verified(existing) ? "CLOUD_CHAIN_VERIFIED" : cloudFailure(existing) ? "CLOUD_FAILURE_SETTLED"
        : localFailure(existing) ? "LOCAL_FAILURE_SETTLED_ONLY" : existing.completion ? "LOCAL_MATCHED_ONLY"
        : proof.synthetic || observation?.provenance==="TEST_HARNESS" ? "TEST_HARNESS" : proof.nonNative ? "HUMAN_ASSISTED_OR_NON_NATIVE"
        : proof.unconfirmed ? "PROVENANCE_UNCONFIRMED" : "ORIGINAL_CHECKPOINT";
      const publication=existing.item.actions.publication;
      const attribution=storedConsumptionAttribution(existing.item);
      const agent=storedAgentConsumptionProofs(existing.item);
      const phaseAttribution=cloudV3PhaseAttribution(existing.item,{approvalTimingVerified:validCloudV3ApprovalTiming(publication?.approvalTiming),
        verifiedCompletionScope:existing.completion?.scope});
      const evidenceScope=existing.completion?.scope;
      const monitoringObservation=!existing.completion ? publication?.monitoringObservation : undefined;
      const directAutonomousOutcome=directAutonomousOutcomeFor({status,evidenceScope,phaseAttribution});
      return {...item,status,creationStatus:existing.item.actions.agent.status,phase:existing.item.phase,
        ...(existing.completion ? {evidenceScope:existing.completion.scope} : {checkpointStage:stage}),
        ...(monitoringObservation ? {monitoringObservation} : {}),
        ...(existing.item.developmentDriverEvidence ? {developmentDriverEvidence:existing.item.developmentDriverEvidence} : {}),
        ...(existing.item.actions.delivery?.preparationEvidence ?
          {deliveryPreparationEvidence:existing.item.actions.delivery.preparationEvidence} : {}),
        ...(existing.item.rehearsal?.initiationEvidence ? {rehearsalInitiationEvidence:existing.item.rehearsal.initiationEvidence} : {}),
        ...(existing.item.rehearsal?.settlementEvidence ? {rehearsalSettlementEvidence:existing.item.rehearsal.settlementEvidence} : {}),
        ...(publication?.scheduledBatches ? {publicationScheduleEvidence:{
          releaseId:publication.id,packageDigest:publication.packageDigest,batches:publication.scheduledBatches,
        }} : {}),
        ...(publication?.initiationEvidence ? {publicationInitiationEvidence:publication.initiationEvidence} : {}),
        ...(attribution.length?{consumptionAttribution:attribution}:{}),
        ...(agent?.length?{agentConsumption:agent}:{}),
        ...(phaseAttribution?{phaseAttribution}:{}),
        ...(directAutonomousOutcome?{directAutonomousOutcome}:{}),
        ...(status==="CLOUD_CHAIN_VERIFIED" ? {approvalWaitMs:Date.parse(existing.item.actions.publication.approvalTiming.approvedAt)-
          Date.parse(existing.item.actions.publication.approvalTiming.readyAt)} : {})};
    }
    if (definition.kind==="DERIVED") {
      const parent=recorded.get(definition.sourceCaseId), parentVerified=verified(parent);
      return {...item,status:parentVerified ? "SOURCE_VERIFIED"
        : cloudFailure(parent) ? "SOURCE_FAILED" : localFailure(parent) ? "LOCAL_SOURCE_FAILED"
        : parent?.completion?.scope==="LOCAL_MATCHED_ONLY" ? "LOCAL_SOURCE_MATCHED" : "WAITING_FOR_SOURCE",
        ...(parentVerified ? {source:{evaluationRunId:parent.completion.evaluationRunId,requestDigest:parent.item.requestDigest,
          taskId:parent.item.taskId,revisionId:parent.item.code.revisionId,revisionHash:parent.item.code.revisionHash,
          developmentRunId:parent.item.code.runId,completionDigest:parent.completion.completionDigest}} : {})};
    }
    return {...item,status:"NOT_STARTED"};
  });
}

function directAutonomousOutcomeFor(item) {
  if(item.status==='CLOUD_FAILURE_SETTLED'&&item.evidenceScope==='INVITED_CLOUD_SETTLED_FAILURE')return 'SETTLED_FAILURE';
  if(item.status!=='CLOUD_CHAIN_VERIFIED'||item.evidenceScope!=='INVITED_CLOUD_MATCHED')return;
  const phase=item.phaseAttribution;
  if(phase?.executionEvidence!=='STORED'||phase.intervention!=='NO_RESCUE_RECORDED')return 'UNCONFIRMED';
  if(phase.ownerAdvanceRecorded===true)return 'OWNER_ADVANCE';
  return phase.directAutonomousEligible===true&&phase.approval?.status==='RECORDED'&&
    Array.isArray(phase.unconfirmedAutonomousStages)&&phase.unconfirmedAutonomousStages.length===0?'VERIFIED':'UNCONFIRMED';
}

export function summarizeCloudV3Progress(contract,cases) {
  const denominator=contract.expectedCaseCount, targetRate=contract.targetRate;
  if (cases.length!==denominator || new Set(cases.map(item=>item.caseId)).size!==denominator)
    stop("计分必须保留完整且唯一的冻结案例分母");
  const requiredSuccesses=Math.ceil(denominator*targetRate);
  const count=(...statuses)=>cases.filter(item=>statuses.includes(item.status)).length;
  const reviewedCloudSuccesses=count("CLOUD_CHAIN_VERIFIED");
  const settledCloudFailures=count("CLOUD_FAILURE_SETTLED");
  const cloudSourceBlocked=count("SOURCE_FAILED");
  const settled=reviewedCloudSuccesses+settledCloudFailures;
  const measured=settled===denominator;
  const pendingCloudCases=denominator-settled-cloudSourceBlocked;
  const highestPossibleCloudSuccesses=reviewedCloudSuccesses+pendingCloudCases;
  const phaseEvidence=cases.flatMap(item=>item.phaseAttribution??[]);
  const directOutcomes=cases.map(directAutonomousOutcomeFor);
  const directAutonomousSuccesses=directOutcomes.filter(value=>value==='VERIFIED').length;
  const ownerAdvancedCloudCases=directOutcomes.filter(value=>value==='OWNER_ADVANCE').length;
  const highestPossibleDirectAutonomousSuccesses=highestPossibleCloudSuccesses-ownerAdvancedCloudCases;
  const unconfirmedAutonomousCloudCases=directOutcomes.filter(value=>value==='UNCONFIRMED').length;
  const directSettled=directAutonomousSuccesses+ownerAdvancedCloudCases+directOutcomes.filter(value=>value==='SETTLED_FAILURE').length;
  const directMeasured=directSettled===denominator;
  return {denominator,targetRate,requiredSuccesses,
    reviewedCloudSuccesses,settledCloudFailures,cloudSourceBlocked,
    localOnlySuccesses:count("LOCAL_MATCHED_ONLY"),localOnlyFailures:count("LOCAL_FAILURE_SETTLED_ONLY"),
    testHarnessCases:count("TEST_HARNESS"),humanAssistedOrNonNativeCases:count("HUMAN_ASSISTED_OR_NON_NATIVE"),
    unconfirmedProvenanceCases:count("PROVENANCE_UNCONFIRMED"),
    pendingCloudCases,
    highestPossibleCloudSuccesses,
    reviewedCloudCountTargetReachable:highestPossibleCloudSuccesses>=requiredSuccesses,
    additionalCloudSuccessesRequired:Math.max(0,requiredSuccesses-reviewedCloudSuccesses),
    notStartedCases:count("NOT_STARTED","SOURCE_VERIFIED","LOCAL_SOURCE_MATCHED","WAITING_FOR_SOURCE","LOCAL_SOURCE_FAILED")+
      cases.filter(item=>item.checkpointStage==="PREPARED").length,
    cancelledCases:cases.filter(item=>item.checkpointStage==="CANCELLED").length,
    uncertainCases:cases.filter(item=>item.status==="PROVENANCE_UNCONFIRMED" || item.checkpointStage?.endsWith("_UNCONFIRMED")).length,
    cloudCoverage:settled/denominator,reviewedCloudCompletionRate:measured ? reviewedCloudSuccesses/denominator : null,
    reviewedCloudTargetStatus:measured ? (reviewedCloudSuccesses>=requiredSuccesses ? "MET" : "NOT_MET")
      : cloudSourceBlocked ? "INCOMPLETE_BLOCKED_SOURCE" : "INCOMPLETE",
    recordedPhaseAttributionCases:phaseEvidence.length,
    engineerRescueObserved:phaseEvidence.filter(item=>item.intervention==='ENGINEER_RESCUE').length,
    businessClarificationObserved:phaseEvidence.filter(item=>item.businessClarificationRecorded).length,
    ownerAdvanceObserved:phaseEvidence.filter(item=>item.ownerAdvanceRecorded).length,
    directAutonomousSuccesses,ownerAdvancedCloudCases,unconfirmedAutonomousCloudCases,
    highestPossibleDirectAutonomousSuccesses,
    directAutonomousCountTargetReachable:highestPossibleDirectAutonomousSuccesses>=requiredSuccesses,
    directAutonomousSettledCases:directSettled,directAutonomousCoverage:directSettled/denominator,
    additionalDirectAutonomousSuccessesRequired:Math.max(0,requiredSuccesses-directAutonomousSuccesses),
    directAutonomousCompletionRate:directMeasured?directAutonomousSuccesses/denominator:null,
    directAutonomousTargetStatus:directMeasured?(directAutonomousSuccesses>=requiredSuccesses?'MET':'NOT_MET'):
      cloudSourceBlocked?'INCOMPLETE_BLOCKED_SOURCE':'INCOMPLETE',fullGoalTargetMet:false};
}
