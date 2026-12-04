import {checkedDistributionConsumption} from './distribution-consumption-read.ts';
import {checkedFundConsumption} from './fund-consumption-read.ts';
import {checkedPublication} from './publication-selection.ts';
import type {PublicationSelector} from './publication-selection';
import {serviceSourceScope,validServiceSourceBinding} from './service-source-binding.ts';
import type {ServiceSourceBinding} from './service-source-binding';
import type {TaskConsumption} from './agent-journey';
import {sqlValueLineageShapeValid,type SqlValueLineage} from '../../src/v2/sql-value-lineage-view.mjs';
export type RollbackTarget={id:string;packageDigest:string;metadataHash:string;sourceRevisionId:string;successfulRunCount:number;taskId?:string};
export type Release={id:string;status:string;health:string;modelMode?:string;sourceKind?:string;sourceRunId?:string;reviewDigest?:string;agentIndependentE2E?:boolean;packageId?:string;packageDigest?:string;verificationId?:string;sourceAgentTaskId?:string;sourceRevisionId?:string;sourceCodeHash?:string;runCount?:number;fundBusinessDate?:string;rolledBackToReleaseId?:string;rolledBackToTaskId?:string;restoredAt?:string;outputContract?:{id:string;metadataHash:string}};
export type Publication={monitoringVerified?:boolean;readMode?:'SAVED_HISTORY';rollbackTargets?:RollbackTarget[];historyRunCount?:number;release?:Release;runs:{id:string;status:string;sequence:number;schedulerTriggered?:boolean;stage?:unknown;resultUnknown?:boolean;durationMs?:number;triggeredAt?:string;finishedAt?:string;fieldLineage?:SqlValueLineage}[];alerts:{id:string;status:string;message:string;recoveryRunId?:string}[];events:{id:string;type:string;observedAt:string;releaseId?:string;releaseRunId?:string;packageDigest?:string}[]};
const record=(v:unknown):v is Record<string,unknown>=>Boolean(v&&typeof v==='object'&&!Array.isArray(v));
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const optional=(v:unknown,check:(v:unknown)=>boolean)=>v===undefined||check(v);
const date=(v:unknown)=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const count=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const uniqueIds=(rows:Record<string,unknown>[])=>new Set(rows.map(r=>r.id)).size===rows.length;
const invalidPublication=()=>Error('发布与监控回执的记录结构或确切来源未确认；保留原记录，只读重查，不自动发布。');

export type ExactPublicationSource={taskId:string;revisionId:string;revisionHash:string;runId:string;packageId:string;
 packageDigest:string;verificationId:string;reviewDigest:string};

export function checkedExactPublicationApproval(value:unknown, expected:ExactPublicationSource, window:{startsAt:string;expiresAt:string}) {
 if(!record(value)||value.protocol!=="shuduo-cloud-publication-approval/v1"||value.status!=="APPROVED"||!id(value.approvalId)||!id(value.reviewId)||
  value.taskId!==expected.taskId||value.sourceRevisionId!==expected.revisionId||value.sourceCodeHash!==expected.revisionHash||
  value.sourceRunId!==expected.runId||value.packageId!==expected.packageId||value.packageDigest!==expected.packageDigest||
  value.verificationId!==expected.verificationId||value.reviewDigest!==expected.reviewDigest||value.releaseId!==undefined||
  typeof value.approvedAt!=="string"||typeof value.expiresAt!=="string"||Date.parse(value.expiresAt)!==Date.parse(window.expiresAt)||
  !(Date.parse(window.startsAt)<=Date.parse(value.approvedAt)&&Date.parse(value.approvedAt)<Date.parse(window.expiresAt)))throw invalidPublication();
 const background=value.background;
 if(background!==undefined&&(!record(background)||!id(background.wakeId)||!(background.state==='QUEUED'||background.state==='DELIVERY_UNKNOWN')))throw invalidPublication();
 return {approvalId:value.approvalId as string,expiresAt:value.expiresAt,
  ...(background?{background:{wakeId:background.wakeId as string,state:background.state as 'QUEUED'|'DELIVERY_UNKNOWN'}}:{})};
}

export function checkedExactPublicationReceipt(value:unknown, expected:ExactPublicationSource, approvalId?:string) {
 if(!record(value)||value.protocol!=="shuduo-cloud-publication-receipt/v1"||!record(value.release)||!Array.isArray(value.runs))throw invalidPublication();
 const release=value.release,runs=value.runs;
 if(!id(release.id)||!id(release.reviewId)||!id(release.approvalId)||approvalId!==undefined&&release.approvalId!==approvalId||release.scope!=="PRIVATE_CLOUD_TEST"||
  release.taskId!==expected.taskId||release.sourceRevisionId!==expected.revisionId||release.sourceCodeHash!==expected.revisionHash||
  release.sourceRunId!==expected.runId||release.packageId!==expected.packageId||release.packageDigest!==expected.packageDigest||
  release.verificationId!==expected.verificationId||release.reviewDigest!==expected.reviewDigest||runs.length!==2||
  !runs.every((batch,index)=>record(batch)&&id(batch.id)&&batch.sequence===index+1&&typeof batch.schedulerTriggered==="boolean")||!uniqueIds(runs))throw invalidPublication();
 return release.id as string;
}

export function reviewedBatchPair(release: unknown, runs: unknown[]) {
 if (!record(release) || !id(release.id) || !id(release.packageId) || !hash(release.packageDigest) ||
     !hash(release.reviewDigest) || !id(release.sourceRunId) || !id(release.sourceAgentTaskId) || runs.length !== 2) return;
 const first = runs.find(b => record(b) && b.sequence === 1);
 const second = runs.find(b => record(b) && b.sequence === 2);
 if (!record(first) || !record(second) || !id(first.id) || !id(second.id) || first.id === second.id) return;
 const pair = [first, second];
 if (!pair.every(b => b.releaseId === release.id && ['reviewDigest','packageId','packageDigest','sourceAgentTaskId','sourceRunId'].every(k => b[k] === release[k]))) return;
 const flagsKnown = pair.every(b => typeof b.schedulerTriggered === 'boolean' &&
   (b.status !== 'SCHEDULED' || !b.schedulerTriggered) &&
   (!['RUNNING','SUCCEEDED'].includes(String(b.status)) || b.schedulerTriggered));
 return {firstBatchId:first.id as string, secondBatchId:second.id as string,
   triggered:flagsKnown ? pair.filter(b => b.schedulerTriggered === true).length : undefined};
}

export function checkedAgentPublication(value:unknown,{taskId,scope,selector,releaseId,requireRelease=false}:{taskId:string;scope:'LOCAL_TEST_RELEASE'|'PRIVATE_CLOUD_TEST';selector?:PublicationSelector;releaseId?:string;requireRelease?:boolean}):Publication{
 if(!record(value)||!optional(value.monitoringVerified,v=>typeof v==='boolean'&&scope==='PRIVATE_CLOUD_TEST')||!optional(value.scope,v=>v===scope)||!optional(value.readMode,v=>v==='SAVED_HISTORY'&&scope==='PRIVATE_CLOUD_TEST')||
  !Array.isArray(value.runs)||!Array.isArray(value.alerts)||!Array.isArray(value.events))throw invalidPublication();
 const r=value.release,runs=value.runs,alerts=value.alerts,events=value.events;
 if(r!==undefined&&(!record(r)||!id(r.id)||!['ACTIVE_LOCAL','SUPERSEDED_LOCAL','ROLLED_BACK_LOCAL','FAILED_LOCAL','WAITING_SCHEDULER','RUNNING_CLOUD_TEST','ACTIVE_CLOUD_TEST','COMPLETED_CLOUD_TEST','CANCELLED','FAILED','ROLLED_BACK'].includes(String(r.status))||
  !['PENDING','OBSERVING','HEALTHY','CRITICAL','RECOVERED_WITH_FAILURE','RECOVERING','STOPPED'].includes(String(r.health))||!id(r.packageId)||!hash(r.packageDigest)||!id(r.sourceRevisionId)||
  !optional(r.sourceAgentTaskId,v=>v===taskId)||!optional(r.scope,v=>v===scope)||!['sourceRunId','verificationId'].every(k=>optional(r[k],id))||!optional(r.sourceKind,v=>v==='AGENT'||v==='MANUAL')||
  !optional(r.sourceCodeHash,hash)||!optional(r.fundBusinessDate,v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v))||
  !optional(r.agentIndependentE2E,v=>typeof v==='boolean')||r.sourceKind==='MANUAL'&&r.agentIndependentE2E!==false||
  !optional(r.runCount,v=>count(v)&&Number(v)>0)||releaseId!==undefined&&r.id!==releaseId))throw invalidPublication();
 if(!r&&(runs.length||alerts.length||events.length||releaseId||requireRelease))throw invalidPublication();
 if(scope==='PRIVATE_CLOUD_TEST'&&record(r)&&r.reviewDigest!==undefined&&(
  !hash(r.reviewDigest)||r.scope!==scope||r.sourceKind!=='AGENT'||r.sourceAgentTaskId!==taskId||!id(r.sourceRunId)||
  !reviewedBatchPair(r,runs)))throw invalidPublication();
 if(!runs.every(b=>record(b)&&id(b.id)&&(['SCHEDULED','QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED'].includes(String(b.status))||scope==='LOCAL_TEST_RELEASE'&&b.status==='INTERRUPTED')&&count(b.sequence)&&Number(b.sequence)>0&&
  optional(b.resultUnknown,v=>typeof v==='boolean'&&(v===false||scope==='LOCAL_TEST_RELEASE'&&b.status==='INTERRUPTED'&&b.schedulerTriggered===true))&&
  optional(b.schedulerTriggered,v=>typeof v==='boolean')&&optional(b.durationMs,v=>typeof v==='number'&&Number.isFinite(v)&&v>=0)&&['triggeredAt','finishedAt'].every(k=>optional(b[k],date))&&
  optional(b.releaseId,v=>record(r)&&v===r.id)&&optional(b.packageDigest,v=>record(r)&&v===r.packageDigest))||!uniqueIds(runs)||new Set(runs.map(b=>b.sequence)).size!==runs.length||record(r)&&r.runCount!==undefined&&runs.length>Number(r.runCount))throw invalidPublication();
 if(!alerts.every(a=>record(a)&&id(a.id)&&['OPEN','RESOLVED'].includes(String(a.status))&&typeof a.message==='string'&&optional(a.recoveryRunId,id)&&optional(a.releaseId,v=>record(r)&&v===r.id))||!uniqueIds(alerts))throw invalidPublication();
 if(!events.every(e=>record(e)&&id(e.id)&&typeof e.type==='string'&&e.type.length>0&&date(e.observedAt)&&optional(e.releaseId,v=>record(r)&&v===r.id)&&
  optional(e.packageDigest,v=>record(r)&&v===r.packageDigest)&&optional(e.releaseRunId,v=>id(v)&&runs.some(b=>b.id===v)))||!uniqueIds(events))throw invalidPublication();
 if(value.rollbackTargets!==undefined&&(!Array.isArray(value.rollbackTargets)||value.rollbackTargets.length>10||!value.rollbackTargets.every(t=>record(t)&&id(t.id)&&hash(t.packageDigest)&&hash(t.metadataHash)&&id(t.sourceRevisionId)&&count(t.successfulRunCount)&&Number(t.successfulRunCount)>=2&&optional(t.taskId,id))))throw invalidPublication();
 if(!optional(value.historyRunCount,count))throw invalidPublication();
 if(record(r)&&(!optional(r.rolledBackToReleaseId,id)||!optional(r.rolledBackToTaskId,id)||!optional(r.restoredAt,date)||r.outputContract!==undefined&&(!record(r.outputContract)||typeof r.outputContract.id!=='string'||!hash(r.outputContract.metadataHash))))throw invalidPublication();
 let discardedLineage=false;
 const checkedRuns=runs.map(batch=>{
  if(batch.fieldLineage===undefined)return batch;
  const {fieldLineage,...row}=batch;
  const columns=row.columns;
  const matched=scope==='PRIVATE_CLOUD_TEST'&&value.readMode==='SAVED_HISTORY'&&record(r)&&
    hash(r.sourceCodeHash)&&row.status==='SUCCEEDED'&&row.schedulerTriggered===true&&
    Array.isArray(columns)&&columns.every(column=>record(column)&&typeof column.name==='string')&&
    record(fieldLineage)&&fieldLineage.status!=='UNAVAILABLE'&&fieldLineage.runId===row.id&&
    fieldLineage.assetId===`run:${row.id}`&&fieldLineage.revisionId===r.sourceRevisionId&&
    fieldLineage.sourceSqlHash===r.sourceCodeHash&&sqlValueLineageShapeValid(fieldLineage,columns);
  if(matched)return batch;
  discardedLineage=true;
  return row;
 });
 const result=(discardedLineage?{...value,runs:checkedRuns}:value) as Publication;
 return selector?checkedPublication(result,taskId,selector,releaseId,requireRelease):result;
}

const fields=['client_id','holding_market_value','available_cash','total_assets','security_count'];
const invalidConsumption=()=>Error('消费回执的结构、固定版本或原发布来源未确认；只读重查，不创建接口、凭证或调用。');
const pageCoverage=(value:unknown)=>record(value)&&id(value.applicationId)&&
  Number.isSafeInteger(value.pageSize)&&Number(value.pageSize)>=1&&Number(value.pageSize)<=100&&
  Number.isSafeInteger(value.totalPages)&&Number(value.totalPages)>=1&&Number(value.totalPages)<=1000&&
  Array.isArray(value.verifiedPages)&&value.verifiedPages.every((page,index,pages)=>Number.isSafeInteger(page)&&page>=1&&
    page<=Number(value.totalPages)&&(index===0||pages[index-1]<page))&&
  value.status===(value.verifiedPages.length===value.totalPages?"COMPLETE":"INCOMPLETE");
export function checkedAgentConsumption(value:unknown,binding:ServiceSourceBinding,batches:{id:string;status:string;schedulerTriggered?:boolean}[],expectedOutput?:{id:string;metadataHash:string},expectedFund?:{id:string;modelMode:string},allowVersionHistory=false):TaskConsumption{
 if(expectedFund)return checkedFundConsumption(value,binding,batches,expectedFund);
 if(record(value)&&value.protocol==='shuduo-local-distribution-consumption/v1')return checkedDistributionConsumption(value,binding,batches,expectedOutput);
 if(expectedOutput)throw invalidConsumption();
 if(!validServiceSourceBinding(binding)||!record(value)||value.protocol!==(serviceSourceScope(binding)==='LOCAL_TEST_ONLY'?'shuduo-local-task-consumption/v1':'shuduo-private-task-consumption/v1')||value.scope!==serviceSourceScope(binding)||
  value.taskId!==binding.taskId||value.packageDigest!==binding.packageDigest||value.releaseId!==binding.releaseId||
  (binding.sourceKind==='MANUAL'?value.sourceKind!=='MANUAL':value.sourceKind!==undefined&&value.sourceKind!=='AGENT')||
  !['PENDING','VERIFIED'].includes(String(value.status))||typeof value.truncated!=='boolean'||!date(value.checkedAt)||typeof value.notice!=='string'||
  value.publicDeployed!==false||value.externalSystemVerified!==false||value.agentIndependentE2E!==false||!Array.isArray(value.services)||value.services.length>20||!count(value.matchingCount)||Number(value.matchingCount)<value.services.length||value.truncated!==(Number(value.matchingCount)>value.services.length))throw invalidConsumption();
 const services=value.services;
 for(const entry of services){
  if(!record(entry)||!id(entry.serviceId)||!id(entry.versionId)||!hash(entry.configHash)||!['DAPI','XAPI'].includes(String(entry.serviceType))||typeof entry.name!=='string'||typeof entry.notice!=='string'||
   !['PENDING','VERIFIED','NEEDS_ATTENTION'].includes(String(entry.status))||!optional(entry.code,v=>typeof v==='string')||!optional(entry.fullAssetComposition,v=>typeof v==='boolean')||
   !Array.isArray(entry.sourceRunIds)||!entry.sourceRunIds.every(id)||new Set(entry.sourceRunIds).size!==entry.sourceRunIds.length||
   !optional(entry.releaseId,v=>v===binding.releaseId)||!optional(entry.sourceKind,v=>v===binding.sourceKind)||!optional(entry.agentIndependentE2E,v=>v===false)||
   !optional(entry.paginationCoverage,pageCoverage)||!optional(entry.paginationHistoryTruncated,v=>typeof v==='boolean'))throw invalidConsumption();
  const call=entry.call;
  if(call!==undefined&&(!record(call)||!id(call.callId)||call.versionId!==entry.versionId||!hash(call.resultHash)||!count(call.rowCount)||typeof call.verified!=='boolean'||
   !id(call.applicationId)||!['ACTIVE','REVOKED','EXPIRED'].includes(String(call.applicationStatus))||!date(call.finishedAt)||call.configHash!==entry.configHash||
   !optional(call.coverage,coverage=>coverage==='SINGLE_CUSTOMER'&&call.rowCount===1)))throw invalidConsumption();
  if(entry.status==='VERIFIED'){
   const versions=entry.sourceVersions,source=entry.source,sourceRunIds=entry.sourceRunIds;
   if(!record(call)||call.verified!==true||Number(call.rowCount)<1||entry.releaseId!==binding.releaseId||entry.sourceKind!==binding.sourceKind||entry.agentIndependentE2E!==false||!entry.sourceRunIds.length||
    !entry.sourceRunIds.every(runId=>runId!==binding.runId&&batches.some(b=>b.id===runId&&b.status==='SUCCEEDED'&&b.schedulerTriggered===true))||
    !Array.isArray(versions)||versions.length<(entry.serviceType==='XAPI'?2:1)||versions.length>(entry.serviceType==='XAPI'?5:1)||
    !versions.every(v=>record(v)&&id(v.serviceId)&&id(v.versionId)&&hash(v.configHash)&&v.releaseId===binding.releaseId&&v.packageDigest===binding.packageDigest&&v.sourceKind===binding.sourceKind&&sourceRunIds.includes(v.sourceReleaseRunId)&&
      Array.isArray(v.fields)&&v.fields.length>0&&v.fields.every(f=>fields.includes(f))&&new Set(v.fields).size===v.fields.length)||
    !record(source)||source.schema!=='shuduo-service-consumer-source/v1'||source.scope!==serviceSourceScope(binding)||source.taskId!==binding.taskId||source.packageDigest!==binding.packageDigest||source.releaseId!==binding.releaseId||source.sourceKind!==binding.sourceKind||
    !id(source.revisionId)||!hash(source.revisionHash)||!id(source.developmentRunId)||typeof source.contextId!=='string'||typeof source.validationContractId!=='string'||!entry.sourceRunIds.includes(source.sourceReleaseRunId)||source.sourceReleaseRunId===source.developmentRunId||
    binding.revisionId!==undefined&&source.revisionId!==binding.revisionId||binding.runId!==undefined&&source.developmentRunId!==binding.runId)throw invalidConsumption();
   const complete=entry.serviceType==='XAPI'&&fields.every(f=>versions.some(v=>v.fields.includes(f)));
   if(entry.fullAssetComposition!==complete)throw invalidConsumption();
  }
 }
 const keys=services.map(s=>allowVersionHistory?`${s.serviceId}:${s.versionId}`:s.serviceId);
 if(new Set(keys).size!==services.length||value.status==='VERIFIED'&&(value.truncated||!services.some(s=>s.status==='VERIFIED'&&s.fullAssetComposition===true&&s.call?.coverage===undefined)))throw invalidConsumption();
 return value as TaskConsumption;
}

export function checkedBatchConsumption(value:unknown,binding:ServiceSourceBinding,batchId:string,fund=false,versionHistory=false) {
 if(!record(value)||value.sourceReleaseRunId!==batchId||
   value.protocol!==(fund?"shuduo-private-fund-agent-consumption/v1":"shuduo-private-task-consumption/v1")||
   value.versionHistory!==(versionHistory?"original":undefined)||fund&&versionHistory||
   binding.scope!=="PRIVATE_CLOUD_TEST"||binding.sourceKind!=="AGENT")throw invalidConsumption();
 const proof=checkedAgentConsumption(value,binding,[{id:batchId,status:"SUCCEEDED",schedulerTriggered:true}],
   undefined,fund?{id:"securities-fund-lookthrough-v1",modelMode:"LIVE_MODEL"}:undefined,versionHistory);
 if(proof.services.some(service=>service.sourceRunIds.some(id=>id!==batchId)||
   versionHistory&&!["PUBLISHED","RETIRED"].includes(service.versionStatus??"")))throw invalidConsumption();
 return proof;
}

export function checkedLocalSyncBatchConsumption(value:unknown,binding:ServiceSourceBinding,batchId:string,snapshotHash:string,sequence:number) {
 const monitor=record(value)?value.monitoring:undefined;
 if(!record(value)||binding.scope!=="LOCAL_TEST_ONLY"||binding.sourceKind!=="AGENT"||
   value.sourceReleaseRunId!==batchId||value.snapshotHash!==snapshotHash||!record(monitor)||
   !id(monitor.eventId)||!date(monitor.observedAt)||monitor.sequence!==sequence||
   typeof monitor.businessDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(monitor.businessDate))throw invalidConsumption();
 const proof=checkedAgentConsumption(value,binding,[{id:batchId,status:"SUCCEEDED",schedulerTriggered:true}],undefined,undefined,true);
 if(proof.services.some(service=>service.sourceRunIds.some(runId=>runId!==batchId)||
   !optional(service.versionStatus,status=>status==="PUBLISHED"||status==="RETIRED")))throw invalidConsumption();
 const active=proof.services.filter(service=>service.versionStatus!=="RETIRED").map(service=>service.serviceId);
 if(new Set(active).size!==active.length)throw invalidConsumption();
 const verified=proof.services.filter(service=>service.status==="VERIFIED"&&service.sourceRunIds[0]===batchId&&
   service.paginationCoverage?.status==="COMPLETE");
 const passed=!proof.truncated&&verified.some(service=>service.serviceType==="DAPI")&&
   verified.some(service=>service.serviceType==="XAPI"&&service.fullAssetComposition===true);
 const batches=value.verifiedBatchIds;
 if((proof.status==="VERIFIED")!==passed||!Array.isArray(batches)||
   batches.length>1||batches.some(runId=>runId!==batchId)||passed&&batches.length!==1)throw invalidConsumption();
 return {proof,monitor};
}
