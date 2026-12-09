import {uuid, digest} from './chat-change-resource.mjs';
import {sqlRepairContract} from './sql-repair-vocabulary.mjs';

const requestKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
const contextKey = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
const only = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(key=>keys.includes(key));
const unconfirmed = () => Error('调试记录与原任务、代码版本或运行批次不一致，请重新读取原任务。');
const terminal = ['SUCCEEDED','VALIDATION_FAILED','FAILED','CANCELLED','INTERRUPTED'];
const uniqueList = (list, test) => Array.isArray(list) && list.length <= 64 &&
  list.every(test) && new Set(list).size === list.length;

function checkValidation(value, contract, source, run) {
  if (!only(value,['state','contractId','checks']) || value.contractId!==contract.id ||
      !['FAILED','PASSED','UNCONFIRMED'].includes(value.state) || !Array.isArray(value.checks))
    throw unconfirmed();
  if (!value.checks.length) {
    if (value.state!=='UNCONFIRMED') throw unconfirmed();
    return;
  }
  if (value.checks.length!==contract.contextIds.length ||
      new Set(value.checks.map(check=>check?.contextId)).size!==value.checks.length) throw unconfirmed();
  for (const check of value.checks) {
    if (!only(check,['contextId','passed','fields','issueKinds']) || !contract.contextIds.includes(check.contextId) ||
        typeof check.passed!=='boolean' || !uniqueList(check.fields,key=>contract.fields.includes(key)) ||
        !uniqueList(check.issueKinds,key=>contract.issueKinds.includes(key)) ||
        (check.passed && (check.fields.length || check.issueKinds.length))) throw unconfirmed();
  }
  if (value.state==='UNCONFIRMED') return;
  if (source!=='STORED_METADATA' || run.engine!=='Apache Spark')
    throw unconfirmed();
  if (value.state==='PASSED' ? run.status!=='SUCCEEDED' || run.engineVersion!=='3.5.9' || !value.checks.every(c=>c.passed)
                              : run.status!=='VALIDATION_FAILED' || !value.checks.some(c=>!c.passed)) throw unconfirmed();
}

export async function readInvitedSqlDebug(client, selection) {
  if (!only(selection,['taskId','requestId','contextId','attemptCount','revisionId','revisionHash','runId'])) throw unconfirmed();
  const {taskId,requestId,contextId,attemptCount,revisionId,revisionHash,runId}=selection;
  if (!uuid(taskId) || (requestId!==undefined&&!requestKey(requestId)) ||
      (contextId!==undefined&&!contextKey(contextId)) || (attemptCount!==undefined&&(!Number.isInteger(attemptCount)||attemptCount<0||attemptCount>3)) ||
      (revisionId!==undefined&&!uuid(revisionId)) || (revisionHash!==undefined&&!digest(revisionHash)) ||
      (runId!==undefined&&!uuid(runId))) throw unconfirmed();
  const path='/agent/tasks/'+taskId+'/chat-debug'+(requestId===undefined?'':'?'+new URLSearchParams({request_id:requestId}));
  const value=await client.request(path);
  if (!only(value,['protocol','scope','readOnly','taskId','contextId','requestId','attempts']) ||
      value.protocol!=='shuduo-invited-sql-debug/v1' || value.scope!=='INVITED_TASK_READ_ONLY' || value.readOnly!==true ||
      value.taskId!==taskId || value.requestId!==requestId || !contextKey(value.contextId) ||
      (contextId!==undefined && value.contextId!==contextId) || !Array.isArray(value.attempts) || value.attempts.length>3 ||
      (attemptCount!==undefined && value.attempts.length!==attemptCount)) throw unconfirmed();
  const revisions=new Set(),runs=new Set();
  const contract=sqlRepairContract(value.contextId);
  if (!contract) throw unconfirmed();
  for (const [i,row] of value.attempts.entries()) {
    if (!only(row,['attempt','state','source','revision','run']) || row.attempt!==i+1 ||
        !['RECORDED','PENDING','NO_RUN','UNCONFIRMED'].includes(row.state) ||
        !['STORED_METADATA','TEST_HARNESS','UNCONFIRMED'].includes(row.source)) throw unconfirmed();
    const {revision,run}=row;
    if ((row.state==='UNCONFIRMED')!==(row.source==='UNCONFIRMED') ||
        (['NO_RUN','UNCONFIRMED'].includes(row.state) && (revision!==undefined||run!==undefined)) ||
        (row.state==='RECORDED' && (!revision||!run))) throw unconfirmed();
    if (revision!==undefined) {
      if (!only(revision,['id','hash','sql']) || !uuid(revision.id) || !digest(revision.hash) ||
          revisions.has(revision.id) || typeof revision.sql!=='string' || !revision.sql.trim() || revision.sql.length>20000) throw unconfirmed();
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(revision.sql));
      if (Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('')!==revision.hash) throw unconfirmed();
      revisions.add(revision.id);
    }
    if (run!==undefined) {
      if (!revision || !only(run,['id','status','revisionId','revisionHash','engine','engineVersion','validation']) ||
          !uuid(run.id) || runs.has(run.id) || run.revisionId!==revision.id || run.revisionHash!==revision.hash ||
          !(row.state==='PENDING'?['QUEUED','RUNNING']:terminal).includes(run.status) ||
          (run.engine!==undefined && run.engine!=='Apache Spark') ||
          (run.engineVersion!==undefined && (typeof run.engineVersion!=='string' || run.engineVersion.length>100 || !/^\d+\.\d+\.\d+$/.test(run.engineVersion)))) throw unconfirmed();
      checkValidation(run.validation,contract,row.source,run);
      runs.add(run.id);
    }
  }
  const last=value.attempts.at(-1);
  if ((revisionId!==undefined && last?.revision?.id!==revisionId) ||
      (revisionHash!==undefined && last?.revision?.hash!==revisionHash) ||
      (runId!==undefined && last?.run?.id!==runId)) throw unconfirmed();
  return value;
}
