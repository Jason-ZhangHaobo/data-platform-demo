import {agentTaskReceiptValid} from '../../src/v2/invited-sql-start.mjs';
import {readInvitedSqlContext} from '../../src/v2/invited-sql-context-client.mjs';
import {sqlClarificationBody,verifiedClarificationReceipt,type SqlClarification,type SqlClarificationSource} from '../../src/v2/sql-clarification-client.mjs';

export type ClarifiedChild={id:string;executionMode?:string;mode?:string;language?:string;clarification?:SqlClarification;contextId:string;message:string;initialSql?:string};
export async function checkedAnswer(child:ClarifiedChild,source:SqlClarificationSource,body?:unknown) {
  const c=child.clarification,turn=c?.turns?.at(-1);
  if(!agentTaskReceiptValid(child)||child.executionMode!=='DURABLE_SQL_AGENT_V1'||child.mode!=='LIVE_MODEL'||
    child.language!=='SPARK_SQL'||!c||!turn||!await verifiedClarificationReceipt(child,body)||
    child.contextId!==source.contextId||child.initialSql!==source.sql||c.originalRequest!==source.originalRequest||
    c.depth!==source.depth+1||c.syncSnapshotHash!==source.syncSnapshotHash||
    turn.taskId!==source.binding.taskId||turn.sourceDigest!==source.binding.evidenceDigest||turn.question!==source.question)
    throw Error('后续任务与原问题和代码输入不一致，请保留原请求编号。');
  return c;
}

export async function readClarifiedChild(client:{request(path:string):Promise<unknown>}, child:ClarifiedChild,
  source:SqlClarificationSource, requestId:string, active:()=>boolean, body?:unknown) {
  const history=await checkedAnswer(child,source,body);
  if(!active())return;
  const context=await readInvitedSqlContext(client,{taskId:child.id,requestId});
  if(!active())return;
  if(context.contextId!==source.contextId||context.message!==child.message)throw Error('原请求与后续任务不一致。');
  return history;
}

type FingerprintStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const slot=(parent:string,key:string)=>'shuduo:invited-clarification:v1:'+parent+':'+key;

export async function answerFingerprint(key:string,source:SqlClarificationSource,answer:string,consent:boolean) {
  if(!consent)throw Error('请确认是否委托后台继续开发。');
  const body={...sqlClarificationBody(source,answer),background:true};
  const bytes=new TextEncoder().encode(JSON.stringify(['invited-clarification/v1',key,body]));
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return {body,digest:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')};
}
export function readAnswerFingerprint(storage:FingerprintStorage|undefined,parent:string,key:string) {
  let saved:string|null;
  try{saved=storage?.getItem(slot(parent,key))??null;}catch{return null;}
  if(saved!==null&&!/^[a-f0-9]{64}$/.test(saved))throw Error('当前标签保存的答复指纹无法核对，请保留原请求编号。');
  return saved;
}
export function rememberAnswerFingerprint(storage:FingerprintStorage|undefined,parent:string,key:string,digest:string) {
  if(!/^[a-f0-9]{64}$/.test(digest))throw Error('答复指纹格式无效。');
  if(!storage)return false;
  const old=readAnswerFingerprint(storage,parent,key);
  if(old!==null&&old!==digest)throw Error('同一请求已有不同的答复指纹。');
  try{storage.setItem(slot(parent,key),digest);}catch{return false;}
  const stored=readAnswerFingerprint(storage,parent,key);
  if(stored!==null&&stored!==digest)throw Error('同一请求的答复指纹发生了变化。');
  return stored===digest;
}
export function forgetAnswerFingerprint(storage:FingerprintStorage|undefined,parent:string,key:string) {
  try{storage?.removeItem(slot(parent,key));}catch{/* The tab may have lost storage access after readback. */}
}

export async function restoreClarificationAnswer(storage:FingerprintStorage|undefined,controller:{restoreVerifiedBody(key:string,body:unknown):void},
  key:string,source:SqlClarificationSource,answer:string,consent:boolean,active:()=>boolean){
  const {body,digest}=await answerFingerprint(key,source,answer,consent);
  if(!active())throw Error('原请求或当前窗口已变化，请查询原回执。');
  if(readAnswerFingerprint(storage,source.binding.taskId,key)!==digest)
    throw Error('输入内容与原答复指纹不一致，请核对后重新输入。');
  controller.restoreVerifiedBody(key,body);
}
