import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {validStoredAgentDerivation} from './agent-context-derivation.mjs';
import {verifiedStoredCloudDevelopment} from './agent-development-workflow.mjs';
import {readOwnedInvitedTask} from './invited-task-context.mjs';
import {liveEvidenceAttribution} from './live-lifecycle-provenance.mjs';
import {buildSqlRepairFeedback} from './sql-repair-feedback.mjs';
import {assertSqlClarificationTask} from './sql-clarification.mjs';

const uuid = value => typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const terminal = new Set(['SUCCEEDED','VALIDATION_FAILED','FAILED','CANCELLED','INTERRUPTED']);
const skipped = new Set(['REQUIREMENT_CLARIFICATION_REQUIRED','REQUIREMENT_EVIDENCE_INVALID','NO_SQL_CHANGE']);

// These are the same source boundaries the native task must satisfy. A
// snapshot or manual version cannot substitute for an invited Agent version.
function sameTaskSource(record,task) {
  return [undefined,'AGENT'].includes(record.sourceKind) && !record.manualProvenance && !record.sourceAttribution &&
    record.syncInput===undefined && isDeepStrictEqual(record.fundPreparation,task.fundPreparation) &&
    record.humanClarified===task.humanClarified && record.clarificationOriginTaskId===task.clarificationOriginTaskId;
}

function matchesPreparedRun(prepared,run,revision) {
  const job=prepared?.job;
  if (job?.jobId!==run.id || (job.projectId!==undefined && job.projectId!==run.projectId)) return false;
  try {
    if (prepared.serialized!==undefined && !isDeepStrictEqual(JSON.parse(prepared.serialized),job)) return false;
    if (job.body!==undefined) {
      const body=JSON.parse(job.body);
      if (body.requestId!==run.id || body.sql!==revision.sql || body.context?.id!==run.contextId) return false;
    }
  } catch {return false;}
  return true;
}

function savedChecks(task,revision,run,family,source) {
  const result={state:'UNCONFIRMED',contractId:family.id,checks:[]};
  const validation=run.validation;
  if (!terminal.has(run.status) || run.engine!=='Apache Spark' || run.mainSqlExecuted!==true ||
      validation?.contractId!==family.id || !Array.isArray(validation.regressions) ||
      validation.regressions.length!==family.contextIds.length) return result;
  const checks=[];
  for (const contextId of family.contextIds) {
    const row=validation.regressions.find(check=>check?.contextId===contextId);
    if (typeof row?.passed!=='boolean') return result;
    checks.push({contextId,passed:row.passed,fields:[],issueKinds:[]});
  }
  const feedback=buildSqlRepairFeedback(run,task.contextId,{currentSql:revision.sql});
  result.checks=feedback?.checks??checks;
  if (source==='STORED_METADATA') {
    if (run.status==='VALIDATION_FAILED' && validation.passed===false && checks.some(check=>!check.passed))
      result.state='FAILED';
    else if (checks.every(check=>check.passed) && verifiedStoredCloudDevelopment(task,revision,run))
      result.state='PASSED';
  }
  return result;
}

export function invitedTaskDebug(input) {
  const {task,read,family}=readOwnedInvitedTask(input),{store,project,taskId,requestId}=input;
  const scope={protocol:'shuduo-invited-sql-debug/v1',scope:'INVITED_TASK_READ_ONLY',readOnly:true,taskId,contextId:task.contextId,
    ...(requestId!==undefined && {requestId})};
  const unknown=attempt=>({attempt,state:'UNCONFIRMED',source:'UNCONFIRMED'});
  let validTask=validStoredAgentDerivation(task,read);
  if(task.clarification!==undefined) {
    try {assertSqlClarificationTask(task,{store,project});} catch {validTask=false;}
  }
  const attempts=task.attempts.map((a,i)=>{
    const seq=i+1, current=seq===task.attempts.length;
    if (!validTask || !a || (a.attempt!==undefined && a.attempt!==seq) ||
        task.attempts.some((other,index)=>index!==i && other?.attempt===seq)) return unknown(seq);
    const {revisionId,runId}=a;
    const sourceOf=(...records)=>liveEvidenceAttribution(a,...records,
      {testDouble:task.testDouble,synthetic:task.synthetic,executionEvidenceMode:task.executionEvidenceMode}).synthetic?'TEST_HARNESS':'STORED_METADATA';
    if (revisionId===undefined && runId===undefined) {
      if (a.computationSkipped===true && skipped.has(a.status)) return {attempt:seq,state:'NO_RUN',source:sourceOf()};
      if (a.status==='MODEL_IN_FLIGHT' && current && task.stage==='MODEL_IN_FLIGHT') return {attempt:seq,state:'PENDING',source:sourceOf()};
      return unknown(seq);
    }
    const unique=(field,id)=>task.attempts.filter(item=>item?.[field]===id).length===1;
    if (!uuid(revisionId) || !unique('revisionId',revisionId) ||
        (runId!==undefined && (!uuid(runId)||!unique('runId',runId)))) return unknown(seq);
    const revision=read('revision',revisionId);
    if (revision?.id!==revisionId || revision.projectId!==project || revision.author!==task.submittedBy ||
        revision.contextId!==task.contextId || revision.source!=='LIVE_MODEL' || typeof revision.sql!=='string' ||
        !revision.sql.trim() || revision.sql.length>20000 || createHash('sha256').update(revision.sql).digest('hex')!==revision.hash ||
        !sameTaskSource(revision,task) ||
        (current && (task.revisionId!==revisionId || task.sql!==revision.sql))) return unknown(seq);
    const registered=store.deduplicatedId(project+':durable-agent-revision:'+taskId+':'+seq);
    if (registered!==undefined && registered!==revisionId) return unknown(seq);
    const code={id:revisionId,hash:revision.hash,sql:revision.sql};
    if (runId===undefined)
      return current && task.stage==='READY_FOR_RUN' && a.status==='GENERATED' && registered===revisionId ?
        {attempt:seq,state:'PENDING',source:sourceOf(revision),revision:code} : unknown(seq);
    const run=read('run',runId), linked=store.deduplicatedId(project+':durable-agent-run:'+taskId+':'+seq);
    if (run?.id!==runId || run.projectId!==project || run.agentTaskId!==taskId || run.contextId!==task.contextId ||
        run.revisionId!==revisionId || run.revisionHash!==revision.hash || run.mode!=='DURABLE_REMOTE_SUBMISSION' ||
        run.isolation!=='FUNCTION_PROCESS' || run.validationContractId!==family.id || !matchesPreparedRun(run.remoteSubmission?.prepared,run,revision) ||
        (current && task.runId!==undefined && task.runId!==runId) || (linked!==undefined && linked!==runId) ||
        !sameTaskSource(run,task) || run.code==='REMOTE_SPARK_TIMEOUT') return unknown(seq);
    const settled=terminal.has(run.status);
    if (settled ? a.status!==run.status : !current || !['QUEUED','RUNNING'].includes(run.status)) return unknown(seq);
    if (current && (task.status==='SUCCEEDED' && run.status!=='SUCCEEDED' ||
        ['FAILED','VALIDATION_FAILED'].includes(task.status) && !['FAILED','VALIDATION_FAILED'].includes(run.status))) return unknown(seq);
    const source=sourceOf(revision,run);
    return {attempt:seq,state:settled?'RECORDED':'PENDING',source,revision:code,run:{
      id:runId,revisionId,revisionHash:revision.hash,status:run.status,
      ...(run.engine==='Apache Spark' && {engine:run.engine}),
      ...(typeof run.engineVersion==='string' && /^\d+\.\d+\.\d+$/.test(run.engineVersion) && {engineVersion:run.engineVersion}),
      validation:savedChecks(task,revision,run,family,source),
    }};
  });
  return {...scope,attempts};
}
