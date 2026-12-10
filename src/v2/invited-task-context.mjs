import {getContext,validationFamilyForContext} from './context.mjs';
import {holdingsContextIds,stockCashContextIds} from './holdings-validation-catalog.mjs';
import {formatCents,observedAssetRows,sumAssetRows} from './derived-amounts.mjs';
import {validStoredAgentDerivation} from './agent-context-derivation.mjs';
import {durableDeliveryMode,verifiedStoredCloudDevelopment} from './agent-development-workflow.mjs';
import {storedExecutionStages,checkedLiveExecutionProjection} from './live-lifecycle-execution.mjs';
import {fundAgentDeliveryAttribution} from './fund-delivery.mjs';
import {assertSqlClarificationTask} from './sql-clarification.mjs';

const taskStatuses=new Set(['QUEUED','RUNNING','SUCCEEDED','FAILED','INTERRUPTED','CANCELLED','VALIDATION_FAILED']);
const stages=new Set([...taskStatuses,'READY_FOR_MODEL','READY_FOR_RUN','WAITING_FOR_RUN','CANCELLING',
  'MODEL_IN_FLIGHT','MODEL_NOT_SENT','MODEL_OUTCOME_UNKNOWN','REQUIREMENT_CLARIFICATION_REQUIRED',
  'REQUIREMENT_EVIDENCE_INVALID','CLARIFICATION_SOURCE_CHANGED','NO_SQL_CHANGE']);
const pending=status=>status==='QUEUED'||status==='RUNNING';
const invalid=()=>Object.assign(Error('原开发任务的登记信息尚未核实'),{status:409,code:'INVITED_TASK_CONTEXT_UNCONFIRMED'});
const missing=()=>Object.assign(Error('没有找到本人在当前项目的原生 SQL 开发任务'),{status:404,code:'INVITED_TASK_CONTEXT_NOT_FOUND'});

// Called only after verifiedStoredCloudDevelopment compares each measured row with
// the registered independent answers and validates all five scenarios for this revision.
function measuredAssetSummary(task,revision,run,family) {
  const contextId=task.contextId;
  const scope=holdingsContextIds.includes(contextId)?'ALL_HOLDINGS_AND_AVAILABLE_CASH':
    stockCashContextIds.includes(contextId)?'STOCK_HOLDINGS_AND_AVAILABLE_CASH':undefined;
  if (!scope || task.sourceRunId!==undefined || task.fundPreparation || run.syncInput || run.fundPreparation) return;
  const conflicts=(recorded,expected)=>recorded!==undefined && recorded!==expected;
  if (conflicts(run.submittedBy,task.submittedBy) || conflicts(run.remoteSubmission.prepared.job.projectId,task.projectId) ||
      conflicts(run.resultUnknown,false) || conflicts(run.validation.selectedPassed,true) ||
      (run.testSqlValidation!==undefined && run.testSqlValidation?.passed!==true)) return;
  const context=getContext(contextId);
  if ([task,revision,run].some(record=>conflicts(record.businessDate,context.businessDate) || conflicts(record.advisorId,context.advisorId)) ||
      (run.inputEvidence!==undefined && run.inputEvidence?.contextId!==contextId)) return;
  if ([run.truncated,run.rowsTruncated].some(value=>conflicts(value,false)) ||
      [run.rowCount,run.totalRows].some(count=>conflicts(count,run.rows.length))) return;
  for (const check of [run.validation,...run.validation.regressions]) {
    if (check.issues!==undefined && (!Array.isArray(check.issues) || check.issues.length)) return;
    if (check.comparison!==undefined && (check.comparison?.schema!=='shuduo-result-comparison/v1' ||
        check.comparison.truncated!==false || check.comparison.totalMismatches!==0 ||
        !Array.isArray(check.comparison.mismatches) || check.comparison.mismatches.length)) return;
  }
  const rows=observedAssetRows(run.rows);
  if (!rows) return;
  const amounts=sumAssetRows(rows);
  return {protocol:'shuduo-invited-asset-summary/v1',taskId:task.id,revisionId:revision.id,revisionHash:revision.hash,
    runId:run.id,contextId,validationContractId:family.id,businessDate:context.businessDate,scope,customerCount:rows.size,
    holdingMarketValue:formatCents(amounts.holding_market_value),availableCash:formatCents(amounts.available_cash),
    totalAssets:formatCents(amounts.total_assets)};
}

export function supportsInvitedSqlContext(task) {
  return task?.executionMode==='DURABLE_SQL_AGENT_V1' && task.language==='SPARK_SQL' && task.mode==='LIVE_MODEL' &&
    [undefined,'AGENT'].includes(task.sourceKind) && !task.manualProvenance && !task.sourceAttribution && !task.syncInput;
}

export function savedInvitedTaskDelivery({store,project,actorId,selection}) {
  const {taskId,revisionId,revisionHash,runId,deliveryId}=selection;
  const context=invitedTaskContext({store,project,actorId,taskId});
  const changed=()=>Object.assign(Error('原任务的版本、批次或所选交付已变化，请重新核对原任务'),{status:409,code:'INVITED_DELIVERY_SOURCE_CHANGED'});
  if (context.revision?.id!==revisionId || context.revision.hash!==revisionHash || context.run?.id!==runId)
    throw changed();
  const matching=store.list('agent_delivery_task',project).filter(d=>d.sourceAgentTaskId===taskId &&
    d.sourceRevisionId===revisionId && d.sourceRunId===runId && (!deliveryId || d.id===deliveryId));
  if(matching.length>1 || (deliveryId && matching.length!==1))throw changed();
  const [delivery]=matching;
  if(delivery && (delivery.projectId!==project || delivery.submittedBy!==actorId ||
    delivery.mode!==durableDeliveryMode || ![undefined,'AGENT'].includes(delivery.sourceKind) ||
    delivery.sourceSqlHash!==revisionHash))throw changed();
  return {context,delivery};
}

export function invitedDeliveryRecord(delivery) {
  const fields=['id','version','mode','status','stage','sourceAgentTaskId','sourceRevisionId','sourceSqlHash','sourceRunId',
    'sourcePinned','rehearsalPinned','packageId','packageDigest','verificationId','calendarSelection'];
  return Object.fromEntries(fields.filter(k=>delivery[k]!==undefined).map(k=>[k,delivery[k]]));
}

export function invitedRehearsalChecks(verification,contextId) {
  const {testSqlValidation,validation}=verification;
  const regressions=validation?.regressions;
  if(regressions!==undefined){
    const family=validationFamilyForContext(contextId);
    if(!Array.isArray(regressions) || !family || regressions.some(row=>!family.contextIds.includes(row?.contextId) || typeof row.passed!=='boolean') ||
      new Set(regressions.map(row=>row.contextId)).size!==regressions.length)
      throw Object.assign(Error('原演练的回归记录不属于当前业务口径'),{status:409});
  }
  return {
    ...(typeof testSqlValidation?.passed==='boolean' ? {testSqlValidation:{passed:testSqlValidation.passed,
      ...(/^[a-f0-9]{64}$/.test(testSqlValidation.sqlHash??'')?{sqlHash:testSqlValidation.sqlHash}:{})}} : {}),
    ...(typeof validation?.passed==='boolean' ? {validation:{passed:validation.passed,
      ...(regressions?{regressions:regressions.map(({contextId,passed})=>({contextId,passed}))}:{})}} : {}),
  };
}

// This read deliberately does not call the development run endpoint: that path
// can reconcile outstanding Worker results. SQL and checks are only projected
// from the task's own saved revision and run.
export function readOwnedInvitedTask({store,project,actorId,taskId,requestId}) {
  const read=(kind,id)=>store.get(kind,id,project);
  const task=read('agent',taskId);
  if (!actorId || !task || task.id!==taskId || task.submittedBy!==actorId || task.projectId!==project ||
      !supportsInvitedSqlContext(task) ||
      (requestId!==undefined && store.deduplicatedId(project+':durable-agent:'+actorId+':'+requestId)!==taskId)) throw missing();
  const family=validationFamilyForContext(task.contextId);
  if (!family || !taskStatuses.has(task.status) || !Array.isArray(task.attempts) || task.attempts.length>3 ||
      typeof task.message!=='string' || !task.message.trim() || task.message.length>2000) throw invalid();
  return {task,read,family};
}

export function invitedTaskContext(input) {
  const {store,project,actorId,taskId,requestId,includeFundPreparation=false,includeClarification=false,includeAssetSummary=false}=input;
  const {task,read,family}=readOwnedInvitedTask(input);
  let clarification;
  if (includeClarification && task.humanClarified && !task.derivedFrom && !task.clarification) throw invalid();
  if (includeClarification && task.clarification!==undefined) {
    // Re-read each stored parent, so a change to an earlier turn cannot be
    // hidden by a valid digest on the most recent child's historical snapshot.
    let child=task;
    for (let depth=0;child.clarification!==undefined;depth++) {
      if (depth>=3 || !child.clarification || child.humanClarified!==true || child.directAutonomousEligible!==false ||
          child.clarificationOriginTaskId!==child.clarification.originalTaskId) throw invalid();
      assertSqlClarificationTask(child,{store,project});
      const parentId=child.clarification.turns.at(-1).taskId;
      child=read('agent',parentId);
      if (!child || child.id!==parentId || child.submittedBy!==actorId || child.projectId!==project ||
          !supportsInvitedSqlContext(child)) throw invalid();
    }
    clarification=task.clarification;
  }
  const base={protocol:'shuduo-invited-sql-context/v1',scope:'INVITED_TASK_READ_ONLY',readOnly:true,
    fullLifecycleE2E:false,taskId,contextId:task.contextId,message:task.message,taskStatus:task.status,
    taskStage:stages.has(task.stage)?task.stage:'UNCONFIRMED',attemptCount:task.attempts.length,
    ...(requestId!==undefined?{requestId}:{}),...(clarification?{clarification}:{})};
  const unknown={...base,evidenceState:'UNCONFIRMED',evidenceSource:'UNCONFIRMED'};
  if (!validStoredAgentDerivation(task,read)) return unknown;
  const execution=checkedLiveExecutionProjection(storedExecutionStages(task,read),taskId);
  if (execution.state!=='RECORDED') return unknown;
  const view={...base,evidenceSource:execution.evidence};
  const link=execution.spark;
  if (link.state==='NOT_LINKED')
    return {...view,evidenceState:pending(task.status)&&execution.model.state!=='OUTCOME_UNKNOWN'?'PENDING':'UNCONFIRMED'};
  if (['UNCONFIRMED','SUBMISSION_UNCONFIRMED','RESULT_UNCONFIRMED'].includes(link.state)) return unknown;
  const revision=read('revision',link.revisionId);
  if (!revision || revision.projectId!==project || revision.author!==actorId ||
      revision.id!==link.revisionId || revision.id!==task.revisionId ||
      revision.sql!==task.sql || !revision.sql.trim() || revision.sql.length>20000) return unknown;
  const code={id:revision.id,hash:revision.hash,sql:revision.sql};
  if (link.state==='REVISION_RECORDED') return {...view,revision:code,evidenceState:pending(task.status)?'PENDING':'UNCONFIRMED'};
  const run=read('run',link.runId);
  if (!run || run.id!==link.runId || run.projectId!==project || (task.runId!==undefined && task.runId!==run.id) ||
      run.mode!=='DURABLE_REMOTE_SUBMISSION' || run.isolation!=='FUNCTION_PROCESS' ||
      run.remoteSubmission?.prepared?.job?.jobId!==run.id || !taskStatuses.has(run.status)) return unknown;
  const attempt=task.attempts.at(-1), retained=link.state==='RESULT_RECORDED';
  if (task.status==='SUCCEEDED' && (!retained || run.status!=='SUCCEEDED'||attempt?.status!==run.status)) return unknown;
  if ((task.status==='FAILED' || task.status==='VALIDATION_FAILED') &&
      (!retained || !['FAILED','VALIDATION_FAILED'].includes(run.status) || attempt?.status!==run.status)) return unknown;
  // The runner may have finished before the task has consumed the receipt.
  // Keep the task's own status separate from the run's stored terminal status.
  const seen=new Set();
  const regressions=[];
  for(const item of Array.isArray(run.validation?.regressions)?run.validation.regressions:[]){
    if (!family.contextIds.includes(item?.contextId) || typeof item.passed!=='boolean' || seen.has(item.contextId)) return unknown;
    seen.add(item.contextId);regressions.push({contextId:item.contextId,passed:item.passed});
  }
  let state='UNCONFIRMED';
  if (retained && execution.evidence==='STORED_METADATA') {
    if (verifiedStoredCloudDevelopment(task,revision,run)) state='PASSED';
    else if (run.status==='VALIDATION_FAILED' && run.validation?.passed===false &&
        (run.validation.selectedPassed===false || regressions.some(item=>!item.passed))) state='FAILED';
  }
  let fundPreparation;
  if(includeFundPreparation&&state==='PASSED'&&task.fundPreparation){
    try {fundPreparation=fundAgentDeliveryAttribution({agent:task,revision,run}).preparation;}
    catch {return unknown;}
  }
  const assetSummary=includeAssetSummary===true && state==='PASSED'?measuredAssetSummary(task,revision,run,family):undefined;
  return {...view,revision:code,evidenceState:retained?'RECORDED':'PENDING',
    ...(fundPreparation?{fundPreparation}:{}),
    run:{id:run.id,revisionId:revision.id,revisionHash:revision.hash,status:run.status,
      ...(run.engine==='Apache Spark'?{engine:run.engine}:{}),
      ...(typeof run.engineVersion==='string' && /^\d+\.\d+\.\d+$/.test(run.engineVersion)?{engineVersion:run.engineVersion}:{}),
      validation:{state,contractId:family.id,regressions},...(assetSummary?{assetSummary}:{})}};
}
