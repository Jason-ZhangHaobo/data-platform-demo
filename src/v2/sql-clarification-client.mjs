import {sqlClarificationProtocol,clarificationUuid,clarificationReceiptMatches,validSqlClarification} from './sql-clarification-contract.mjs';
const canonical=value=>JSON.stringify(value,(_k,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
const sha=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('');
const bad=()=>Object.assign(Error('澄清回执与原问题、回答或输入未确认；保留原请求编号，不自动重提'),{code:'CLARIFICATION_RECEIPT_INVALID'});
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export async function readSqlClarification(client,selection){
 if(!selection||Object.keys(selection).some(k=>!['taskId','contextId','question','sql','evidenceDigest','syncSnapshotHash'].includes(k))||!clarificationUuid(selection.taskId))throw bad();
 const s=await client.request(`/agent/tasks/${selection.taskId}/clarification-source`);
 if(s?.protocol!==sqlClarificationProtocol||s.binding?.taskId!==selection.taskId||!digest(s.binding.evidenceDigest)||
  typeof s.contextId!=='string'||typeof s.sql!=='string'||!s.sql.trim()||s.sql.length>20000||typeof s.question!=='string'||!s.question||s.question.length>300||
  typeof s.originalRequest!=='string'||!s.originalRequest||s.originalRequest.length>2000||!Number.isSafeInteger(s.depth)||s.depth<0||s.depth>=3||!Number.isSafeInteger(s.historicalTokens)||s.historicalTokens<0||
  s.syncSnapshotHash!==undefined&&!digest(s.syncSnapshotHash)||
  ['contextId','sql','question','syncSnapshotHash'].some(k=>selection[k]!==undefined&&selection[k]!==s[k])||selection.evidenceDigest!==undefined&&selection.evidenceDigest!==s.binding.evidenceDigest)throw bad();
 return s;
}
export function sqlClarificationBody(source,answer){
 if(source?.protocol!==sqlClarificationProtocol||!clarificationUuid(source.binding?.taskId)||!digest(source.binding.evidenceDigest)||typeof answer!=='string'||!answer.trim()||answer.length>1000)throw bad();
 return {message:answer.trim(),sql:source.sql,contextId:source.contextId,clarification:source.binding};
}
export async function verifiedClarificationDialogue(history,{taskId,contextId,message}) {
 if(!validSqlClarification(history)||history.contextId!==contextId||
    history.turns.some(turn=>turn.taskId===taskId)||history.turns.at(-1).answer!==message)return false;
 const {digest,...content}=history;
 return await sha(canonical(content))===digest;
}
export async function verifiedClarificationReceipt(task,body){
 if(!clarificationReceiptMatches(task,body))return false;
 if(task?.clarification===undefined)return true;
 return await verifiedClarificationDialogue(task.clarification,{taskId:task.id,contextId:task.contextId,message:task.message})&&
  await sha(task.initialSql)===task.clarification.sourceSqlHash;
}
export async function createSqlClarification(client,input){
 if(!input||Object.keys(input).some(k=>!['taskId','answer','evidenceDigest','requestId','confirm','background'].includes(k))||input.confirm!==true||(input.background!==undefined&&input.background!==true)||!clarificationUuid(input.requestId)||!digest(input.evidenceDigest))throw bad();
 const source=await readSqlClarification(client,{taskId:input.taskId,evidenceDigest:input.evidenceDigest}),body=sqlClarificationBody(source,input.answer);
 const task=await client.request('/agent/tasks',{method:'POST',body:input.background?{...body,background:true}:body,idempotencyKey:input.requestId});
 if(!await verifiedClarificationReceipt(task,body)||task.clarification.originalRequest!==source.originalRequest||task.clarification.depth!==source.depth+1||
  task.clarification.syncSnapshotHash!==source.syncSnapshotHash||task.clarification.turns.at(-1).question!==source.question)throw bad();
 return task;
}
