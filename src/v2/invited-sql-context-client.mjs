import {uuid,digest} from './chat-change-resource.mjs';
import {isFundContext} from './fund-contexts.mjs';
import {holdingsContextIds,holdingsValidationContractId,stockCashContextIds,stockCashValidationContractId} from './holdings-validation-catalog.mjs';

const requestKey=id=>typeof id==='string' && /^[A-Za-z0-9_-]{1,100}$/.test(id);
const contextKey=id=>typeof id==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id);
const stage=value=>typeof value==='string' && /^[A-Z][A-Z0-9_]{0,95}$/.test(value);
const text=(value,limit)=>typeof value==='string' && value.trim().length>0 && value.length<=limit;
const only=(object,fields)=>object!==null && typeof object==='object' && !Array.isArray(object) &&
  Object.keys(object).every(key=>fields.includes(key));
const invalid=()=>Error('原任务的身份、代码版本或已存运行回执未能核对，请重新读取该任务。');

const assetFamilies=[
  {contexts:holdingsContextIds,contract:holdingsValidationContractId,scope:'ALL_HOLDINGS_AND_AVAILABLE_CASH'},
  {contexts:stockCashContextIds,contract:stockCashValidationContractId,scope:'STOCK_HOLDINGS_AND_AVAILABLE_CASH'},
];
const assetFamily=contextId=>assetFamilies.find(f=>f.contexts.includes(contextId));
export function supportsInvitedAssetSummary(contextId){return Boolean(assetFamily(contextId));}
const centsAmount=value=>typeof value==='string' && value!=='-0.00' && /^-?(?:0|[1-9]\d{0,40})\.\d{2}$/.test(value);
function exactDate(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const ms=Date.parse(value+'T00:00:00.000Z');
  return Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value;
}

function matchesAssetSummary(summary,receipt){
  const {revision,run}=receipt,family=assetFamily(receipt.contextId);
  if(!family || !only(summary,['protocol','taskId','contextId','revisionId','revisionHash','runId','validationContractId','businessDate',
    'scope','customerCount','holdingMarketValue','availableCash','totalAssets']) ||
    summary.protocol!=='shuduo-invited-asset-summary/v1' || summary.taskId!==receipt.taskId || summary.contextId!==receipt.contextId ||
    summary.runId!==run.id || summary.revisionId!==revision.id || summary.revisionHash!==revision.hash ||
    summary.scope!==family.scope || summary.validationContractId!==family.contract || !exactDate(summary.businessDate) ||
    receipt.evidenceState!=='RECORDED' || receipt.evidenceSource!=='STORED_METADATA' || run.validation.state!=='PASSED' ||
    run.validation.contractId!==family.contract || run.validation.regressions.length!==family.contexts.length ||
    !family.contexts.every(id=>run.validation.regressions.some(check=>check.contextId===id&&check.passed)) ||
    !Number.isSafeInteger(summary.customerCount)||summary.customerCount<1||summary.customerCount>1000 ||
    ![summary.holdingMarketValue,summary.availableCash,summary.totalAssets].every(centsAmount))return false;
  const cents=value=>BigInt(value.replace('.',''));
  return cents(summary.holdingMarketValue)+cents(summary.availableCash)===cents(summary.totalAssets);
}

export async function readInvitedSqlContext(client,{taskId,requestId,includeFundPreparation=false,includeClarification=false}) {
  if (!uuid(taskId) || (requestId!==undefined && !requestKey(requestId)) || typeof includeClarification!=='boolean') throw invalid();
  const query=new URLSearchParams();
  if(requestId!==undefined)query.set('request_id',requestId);
  const include=[...(includeFundPreparation?['fund-preparation']:[]),...(includeClarification?['clarification']:[])];
  if(include.length)query.set('include',include.join(','));
  const value=await client.request('/agent/tasks/'+taskId+'/chat-context'+(query.size?'?'+query:''));
  if (!only(value,['protocol','scope','taskId','contextId','message','taskStatus','taskStage','attemptCount','evidenceState','evidenceSource',
      'readOnly','fullLifecycleE2E','requestId','revision','run','fundPreparation','clarification']) ||
      value.protocol!=='shuduo-invited-sql-context/v1' || value.scope!=='INVITED_TASK_READ_ONLY' || value.readOnly!==true ||
      value.fullLifecycleE2E!==false || value.taskId!==taskId || !contextKey(value.contextId) ||
      !text(value.message,2000) || !stage(value.taskStatus) || !stage(value.taskStage) ||
      !Number.isSafeInteger(value.attemptCount) || value.attemptCount<0 ||
      !['PENDING','RECORDED','UNCONFIRMED'].includes(value.evidenceState) ||
      !['STORED_METADATA','TEST_HARNESS','UNCONFIRMED'].includes(value.evidenceSource) ||
      (value.requestId!==undefined && !requestKey(value.requestId)) || (requestId!==undefined && value.requestId!==requestId)) throw invalid();

  if(value.clarification!==undefined) {
    if(!includeClarification || value.fundPreparation!==undefined || value.clarification?.syncSnapshotHash!==undefined)throw invalid();
    const {verifiedClarificationDialogue}=await import('./sql-clarification-client.mjs');
    if(!await verifiedClarificationDialogue(value.clarification,value))throw invalid();
  }
  const {revision,run,fundPreparation}=value;
  const fundDigests=['basisDigest','inputDigest','schemaDigest','assertionDigest'];
  if(fundPreparation!==undefined && (!includeFundPreparation||!isFundContext(value.contextId)||run?.validation?.state!=='PASSED'||
    !only(fundPreparation,['requestId',...fundDigests])||!uuid(fundPreparation.requestId)||
    (value.requestId!==undefined&&value.requestId!==fundPreparation.requestId)||!fundDigests.every(key=>digest(fundPreparation[key]))))throw invalid();
  if (value.evidenceState==='RECORDED' && (!revision || !run || value.evidenceSource==='UNCONFIRMED')) throw invalid();
  if (revision!==undefined) {
    if (!only(revision,['id','hash','sql']) || !uuid(revision.id) || !digest(revision.hash) || !text(revision.sql,20000)) throw invalid();
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(revision.sql));
    const hash=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    if (hash!==revision.hash) throw invalid();
  }
  if (run!==undefined) {
    if (!revision || !only(run,['id','revisionId','revisionHash','status','engine','engineVersion','validation','assetSummary']) || !uuid(run.id) ||
        run.revisionId!==revision.id || run.revisionHash!==revision.hash || !stage(run.status) ||
        (run.engine!==undefined && !text(run.engine,100)) || (run.engineVersion!==undefined && !text(run.engineVersion,100))) throw invalid();
    const v=run.validation;
    if (!only(v,['state','contractId','regressions']) || !['UNCONFIRMED','PASSED','FAILED'].includes(v.state) ||
        !contextKey(v.contractId) || !Array.isArray(v.regressions) ||
        v.regressions.some(c=>!only(c,['contextId','passed'])||!contextKey(c.contextId)||typeof c.passed!=='boolean') ||
        new Set(v.regressions.map(c=>c.contextId)).size!==v.regressions.length) throw invalid();
    if (v.state==='PASSED' && (value.evidenceSource!=='STORED_METADATA' || value.evidenceState!=='RECORDED' ||
        value.taskStatus!=='SUCCEEDED' || run.status!=='SUCCEEDED' || run.engine!=='Apache Spark' ||
        !text(run.engineVersion,100) || !v.regressions.some(c=>c.contextId===value.contextId) ||
        v.regressions.some(c=>!c.passed))) throw invalid();
    if (v.state==='FAILED' && (value.evidenceSource!=='STORED_METADATA' || value.evidenceState!=='RECORDED' ||
        run.status!=='VALIDATION_FAILED')) throw invalid();
    if(Object.hasOwn(run,'assetSummary')&&!matchesAssetSummary(run.assetSummary,value)){
      const {assetSummary,...verifiedRun}=run;
      return {...value,run:verifiedRun};
    }
  }
  return value;
}
