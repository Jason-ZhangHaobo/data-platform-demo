import {agentCalendarBody,checkedAgentCalendarSource} from '../../src/v2/agent-calendar-client.mjs';
import type {CalendarSource} from '../../src/v2/agent-calendar-client.mjs';
import type {CalendarSelection} from '../../src/v2/trading-calendar-client.mjs';
import {distributionMetadataForContext} from '../../src/v2/output-contract-metadata.mjs';
import type {ValidationDetailsReport} from './validation-details';
import type {ServiceSourceBinding} from './service-source-binding';
import {deliveryFileGuide} from './delivery-presentation.ts';
import {checkedAssistedDevelopmentReference,sameAssistedDevelopmentReference} from '../../src/v2/assisted-development-reference.mjs';
import type {AssistedDevelopmentReference} from '../../src/v2/assisted-development-reference.mjs';
import {sqlRequirementProtocol,sqlRequirementReportMatches} from '../../src/v2/sql-requirement-contract.mjs';
import type {SqlRequirementReport} from '../../src/v2/sql-requirement-contract.mjs';
import type {FundExecutionBinding} from '../../src/v2/fund-preparation-client.mjs';
import {holdingsContextIds,holdingsValidationContractId,stockCashContextIds,stockCashValidationContractId} from '../../src/v2/holdings-validation-catalog.mjs';

export type Delivery = {calendarSelection?:CalendarSelection;id:string;version:number;status:string;stage:string;mode?:string;sourceKind?:string;packageId?:string;packageDigest?:string;verificationId?:string;sourceRevisionId?:string;sourceRunId?:string;sourcePinned?:boolean;rehearsalPinned?:boolean;error?:string;
 recoveredFromStoredVerification?:true;
 rehearsalBackground?:{wakeId:string;state:'DELIVERY_UNKNOWN'|'QUEUED'|'BATCH_RESERVED'}};
type PreparationSource = {revisionId:string;revisionHash:string;runId:string;requirementBinding?:{protocol:string;taskId:string;basisDigest:string;reportDigest:string}};
export type FundReviewBasis = {status:"READY";digest:string} | {status:"UNAVAILABLE"};
type FundSqlReview = {revisionId:string;stages:{positionRows:string;allocationRows:string;coveredAmounts:string}};
export type RehearsalSettlementEvidence = {
 trigger:"SIGNED_RESULT_EVENT"|"SIGNED_REHEARSAL_WAKE"|"OWNER_RECONCILIATION";
 deliveryId:string;packageId:string;packageDigest:string;verificationId:string;workerResultDigest:string;
};
export type FileReview={id:string;status:"REVIEWED";packageId:string;packageDigest:string;verificationId:string;reviewedAt:string;scope:"LOCAL_FILE_REVIEW";fundRehearsalDigest?:string};
export type Workflow = {
 preparationRequest?:{requestId:string;status:'FOUND'|'NOT_FOUND';deliveryId?:string};
 calendarPreparation?:{scope:"LOCAL_NATIVE_SQL";source:CalendarSource;businessDate:string};
 invitedCalendars?: (CalendarSelection & {name:string;scheduledFor:string})[];
 preparationSource?:PreparationSource;
 eventDrivenRehearsal?:true;
 localFundRehearsalResume?:true;
 fundSqlReview?:FundSqlReview;
 holdingsSqlReview?:{revisionId:string;positionRowsSql:string};
 invitedRehearsalEvidence?:'VERIFIED'|'FAILED'|'PENDING'|'UNCONFIRMED';
 backgroundRehearsalAvailable?:true;
 fileReview?:FileReview;
 report:{developmentReference?:AssistedDevelopmentReference;taskId:string;sourceKind?:string;agentIndependentE2E?:boolean;contextId?:string;validationContractId?:string;validationDetails?:ValidationDetailsReport;status:string;summary:string;definition?:string;checks:{id:string;label:string;passed:boolean}[];revisionId?:string;revisionHash?:string;runId?:string;rowCount:number;engine?:string;engineVersion?:string;notice:string};
 delivery?:Delivery;
 package?:{id:string;digest:string;manifest:unknown;files:Record<string,string>};
 verification?:{id:string;status:string;engine?:string;engineVersion?:string;mainSqlExecuted?:boolean;durationMs?:number;error?:string;workerResult?:"CONFIRMED"|"PENDING";testSqlValidation?:{passed:boolean};validation?:{passed:boolean;regressions?:{contextId:string;passed:boolean}[]};fundReview?:FundReviewBasis;settlementEvidence?:RehearsalSettlementEvidence};
 publication:{available:boolean;previewAvailable?:true;scope:string;reason:string};
};
export type WorkflowSelection={preparationRequestId?:string;deliveryId?:string;taskId:string;contextId?:string;revisionId?:string;runId?:string;manual:boolean;assisted?:boolean;expectedSourceBinding?:ServiceSourceBinding;fundPreparation?:FundExecutionBinding};
const record=(v:unknown):v is Record<string,unknown>=>Boolean(v&&typeof v==='object'&&!Array.isArray(v));
const id=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const text=(v:unknown)=>typeof v==='string';
const optional=(v:unknown,check:(v:unknown)=>boolean)=>v===undefined||check(v);
const nonnegative=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const canonical=(v:unknown)=>JSON.stringify(v,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const digest=async(v:string)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v)))].map(n=>n.toString(16).padStart(2,'0')).join('');
const bad=()=>Error('核验与交付回执的结构、原任务或版本关系未确认；保留原记录，重新读取，不自动计算或发布。');
export function exactDeliveryAdvance(workflow: Workflow | undefined, delivery: Delivery) {
 const expectedVersion = delivery.version;
 if ((!delivery.sourcePinned && !delivery.rehearsalPinned) || delivery.stage === "PACKAGE_PERSISTING") return {expectedVersion};
 const bundle = workflow?.package;
 if (!bundle || workflow.delivery?.id !== delivery.id || workflow.delivery.version !== expectedVersion ||
   bundle.id !== delivery.packageId || bundle.digest !== delivery.packageDigest || workflow.verification?.id !== delivery.verificationId) throw bad();
 return {expectedVersion,rehearsal:{packageId:bundle.id,packageDigest:bundle.digest,
   ...(delivery.verificationId ? {verificationId:delivery.verificationId} : {})}};
}

export type CloudPublicationPreflight = {reviewDigest:string;businessDate:string;businessScheduledFor:string;plannedBatchCount:2;approvalRequestId?:string;backgroundPublicationSupported?:true;approvalAndDispatchSupported?:true};
export function invitedPublicationPreviewAvailable(workflow:Workflow,contextId:string){
  const {publication,report}=workflow;
  return publication.previewAvailable===true&&publication.scope==='PRIVATE_CLOUD_TEST'&&report.status==='PASSED'&&
    report.contextId===contextId&&(
      holdingsContextIds.includes(contextId)&&report.validationContractId===holdingsValidationContractId||
      stockCashContextIds.includes(contextId)&&report.validationContractId===stockCashValidationContractId);
}
export async function checkedCloudPublicationPreflight(value:unknown, workflow:Workflow, purpose:'approve'|'preview'='approve'):Promise<CloudPublicationPreflight> {
 const {report,delivery,package:bundle,verification}=workflow;
 if(!delivery||!bundle||!verification||!record(bundle.manifest)||!record(bundle.manifest.files)||!record(bundle.manifest.source)||
  !record(value)||value.protocol!=="shuduo-cloud-publication-preflight/v1"||typeof value.schedulerAvailable!=='boolean'||
  (!value.schedulerAvailable&&(purpose!=='preview'||value.approvalRequestId!==undefined))||!hash(value.reviewDigest)||
  !record(value.basis)||!record(value.package)||value.approvalRequestId!==undefined&&
  (typeof value.approvalRequestId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(value.approvalRequestId))||
  value.backgroundPublicationSupported!==undefined&&(value.backgroundPublicationSupported!==true||!value.approvalRequestId)||
  value.approvalAndDispatchSupported!==undefined&&(value.approvalAndDispatchSupported!==true||value.backgroundPublicationSupported!==true))throw bad();
 const basis=value.basis, evidence=basis.evidence, source=bundle.manifest.source;
 if(basis.scope!=="PRIVATE_CLOUD_TEST"||basis.plannedBatchCount!==2||!record(evidence)||evidence.status!=="REVIEW_EVIDENCE_READY"||
  evidence.scope!==basis.scope||evidence.taskId!==report.taskId||evidence.deliveryId!==delivery.id||evidence.contextId!==report.contextId||
  evidence.validationContractId!==report.validationContractId||!hash(evidence.requestSha256)||
  canonical(evidence.requirementBinding)!==canonical(source.requirement)||!record(evidence.development)||
  evidence.development.revisionId!==report.revisionId||evidence.development.revisionHash!==report.revisionHash||evidence.development.runId!==report.runId||
  !record(evidence.delivery)||evidence.delivery.packageId!==bundle.id||evidence.delivery.packageDigest!==bundle.digest||
  evidence.delivery.verificationId!==verification.id||!record(evidence.delivery.fileHashes)||
  canonical(value.package)!==canonical({digest:bundle.digest,manifest:bundle.manifest,files:bundle.files}))throw bad();
 if(source.fundDevelopment!==undefined){
  const fund=evidence.fund, lookthrough=source.fundLookthrough;
  if(!record(fund)||!record(lookthrough)||fund.businessDate!==lookthrough.businessDate||fund.businessDate!==basis.businessDate||
     fund.modelMode!=="LIVE_MODEL"||canonical(fund.development)!==canonical(source.fundDevelopment)||
     !record(fund.rehearsal)||Object.keys(fund.rehearsal).length!==2||
     !hash(fund.rehearsal.jobDigest)||!hash(fund.rehearsal.resultDigest))throw bad();
 }else if(evidence.fund!==undefined)throw bad();
 const fileHashes=evidence.delivery.fileHashes, manifestFiles=bundle.manifest.files;
 if(Object.keys(fileHashes).length!==deliveryFileGuide.length||!deliveryFileGuide.every(({name})=>{
   const file=manifestFiles[name];return record(file)&&fileHashes[name]===file.sha256;
 }))throw bad();
 const schedule=JSON.parse(bundle.files['schedule.json']),calendar=JSON.parse(bundle.files['calendar.json']),fixtures=JSON.parse(bundle.files['fixtures.json']);
 const businessDate=fixtures.context?.businessDate, days=calendar.tradingDays;
 const index=Array.isArray(days)?days.indexOf(businessDate):-1;
 const businessScheduledFor=index>=0&&days[index+1]?`${days[index+1]}T${schedule.at}+08:00`:undefined;
 if(typeof businessDate!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)||!businessScheduledFor||
  !Number.isFinite(Date.parse(businessScheduledFor))||basis.businessDate!==businessDate||basis.businessScheduledFor!==businessScheduledFor||
  await digest(JSON.stringify(basis))!==value.reviewDigest)throw bad();
 const basisView={reviewDigest:value.reviewDigest,businessDate,businessScheduledFor,plannedBatchCount:2 as const};
 if(purpose==='preview')return basisView;
 return {...basisView,approvalRequestId:value.approvalRequestId as string|undefined,
  backgroundPublicationSupported:value.backgroundPublicationSupported===true?true:undefined,
  approvalAndDispatchSupported:value.approvalAndDispatchSupported===true?true:undefined};
}
export function frozenRequirementProposal(bundle:Workflow['package'],taskId:string):SqlRequirementReport|undefined{
 if(!bundle||!record(bundle.manifest)||!record(bundle.manifest.source))return;
 const source=bundle.manifest.source;let proof:unknown;
 try{proof=JSON.parse(bundle.files['validation.json']);}catch{throw bad();}
 if(!record(proof))throw bad();const report=proof.requirements,binding=source.requirement;
 if(report===undefined&&binding===undefined)return;
 if(!record(binding)||Object.keys(binding).length!==4||!['protocol','taskId','basisDigest','reportDigest'].every(k=>Object.hasOwn(binding,k))||
  binding.protocol!=='shuduo-sql-requirements/v1'||binding.taskId!==taskId||!hash(binding.basisDigest)||!hash(binding.reportDigest)||!record(report)||
  report.status!=='MODEL_PROPOSED'||report.contextId!==source.contextId||report.sqlHash!==source.sqlHash||report.revisionId!==source.revisionId||
  !sqlRequirementReportMatches(report,{id:taskId,contextId:String(source.contextId),message:String(report.request),revisionId:String(source.revisionId),
    humanClarified:report.humanClarified===true,directAutonomousEligible:report.directAutonomousEligible===false?false:undefined,clarificationOriginTaskId:typeof report.clarificationOriginTaskId==='string'?report.clarificationOriginTaskId:undefined,
    clarification:report.clarification,
    attempts:[{attempt:report.attempt,revisionId:source.revisionId,model:report.model}]})||report.basis.digest!==binding.basisDigest)throw bad();
 return report;
}

// This checks the readable receipt and byte integrity, not execution, approval,
// a signature, or a replacement for the server's full deployment validation.
export async function checkedAgentWorkflow(value:unknown,selection:WorkflowSelection):Promise<Workflow>{
 if(!record(value)||!record(value.report)||!record(value.publication))throw bad();
 const r=value.report,p=value.publication,checks=r.checks;
 if(r.schema!=='shuduo-development-verification/v1'||r.taskId!==selection.taskId||!id(r.taskId)||typeof r.contextId!=='string'||!r.contextId||
  selection.contextId!==undefined&&r.contextId!==selection.contextId||!['PENDING','PASSED','NEEDS_ATTENTION'].includes(String(r.status))||
  ![r.summary,r.notice].every(text)||!nonnegative(r.rowCount)||!['definition','engine','engineVersion','validationContractId'].every(k=>optional(r[k],text))||
  !['revisionId','runId'].every(k=>optional(r[k],id))||!optional(r.revisionHash,hash)||
  !optional(r.sourceKind,v=>v==='AGENT'||v==='MANUAL')||!optional(r.agentIndependentE2E,v=>typeof v==='boolean')||
  !Array.isArray(checks)||!checks.every(c=>record(c)&&typeof c.id==='string'&&c.id&&typeof c.label==='string'&&typeof c.passed==='boolean')||
  new Set(checks.map(c=>c.id)).size!==checks.length||!['revision','execution','results','regressions'].every(k=>checks.some(c=>c.id===k))||
  typeof p.available!=='boolean'||!['LOCAL_TEST_RELEASE','PRIVATE_CLOUD_TEST'].includes(String(p.scope))||typeof p.reason!=='string')throw bad();
 if(r.status==='PASSED'&&(!id(r.revisionId)||!id(r.runId)||!hash(r.revisionHash)||r.engine!=='Apache Spark'||checks.some(c=>!c.passed)))throw bad();
 if(selection.manual?(r.sourceKind!=='MANUAL'||r.agentIndependentE2E!==false||r.runId!==selection.runId||r.revisionId!==selection.revisionId||p.scope!=='PRIVATE_CLOUD_TEST'||p.sourceKind!=='MANUAL'||p.sourceRunId!==selection.runId||p.agentIndependentE2E!==false):r.sourceKind==='MANUAL'||p.sourceKind==='MANUAL')throw bad();
 if(selection.assisted&&(!selection.manual||r.developmentReference===undefined))throw bad();
 const isolatedFund=Boolean(selection.fundPreparation&&p.scope==='PRIVATE_CLOUD_TEST');
 if(selection.fundPreparation&&selection.manual)throw bad();
 if(r.developmentReference!==undefined){if(!selection.manual)throw bad();checkedAssistedDevelopmentReference(r.developmentReference);}
 const frozen=selection.expectedSourceBinding;
 if(frozen&&(frozen.taskId!==r.taskId||frozen.revisionId!==r.revisionId||frozen.runId!==r.runId||(frozen.sourceKind==='MANUAL')!==selection.manual||
  (frozen.scope==='LOCAL_TEST_ONLY'?p.scope!=='LOCAL_TEST_RELEASE':p.scope!=='PRIVATE_CLOUD_TEST')))throw bad();
 const preparation=value.preparationSource;
 if(preparation!==undefined){
  if(selection.manual||p.scope!=='PRIVATE_CLOUD_TEST'||r.status!=='PASSED'||!record(preparation)||
   Object.keys(preparation).some(k=>!['revisionId','revisionHash','runId','requirementBinding'].includes(k))||
   preparation.revisionId!==r.revisionId||preparation.revisionHash!==r.revisionHash||preparation.runId!==r.runId)throw bad();
  const requirement=preparation.requirementBinding;
  if(!optional(requirement,x=>record(x)&&Object.keys(x).length===4&&x.protocol===sqlRequirementProtocol&&
   x.taskId===r.taskId&&hash(x.basisDigest)&&hash(x.reportDigest))||
   (requirement!==undefined)!==checks.some(c=>c.id==='requirement'&&c.passed===true))throw bad();
 }
 const cp=value.calendarPreparation;
 if(cp!==undefined){
  if(!record(cp)||cp.scope!=='LOCAL_NATIVE_SQL'||selection.manual||p.scope!=='LOCAL_TEST_RELEASE'||r.status!=='PASSED'||typeof cp.businessDate!=='string'||!(/^\d{4}-\d{2}-\d{2}$/).test(cp.businessDate)||!record(cp.source)||cp.source.revisionId!==r.revisionId||cp.source.revisionHash!==r.revisionHash||cp.source.runId!==r.runId)throw bad();
  try{checkedAgentCalendarSource(r.taskId as string,cp.source as CalendarSource);}catch{throw bad();}
 }
 const d=value.delivery,b=value.package,v=value.verification;
 const choices=value.invitedCalendars;
 if(choices!==undefined && (!preparation || d!==undefined || !Array.isArray(choices) || !choices.length || choices.length>10 ||
   !choices.every(item=>record(item) && Object.keys(item).length===4 &&
     typeof item.calendarId==='string' && /^[a-z0-9][a-z0-9-]{0,80}$/.test(item.calendarId) &&
     hash(item.calendarDigest) && typeof item.name==='string' && item.name.length>0 && item.name.length<=100 &&
     typeof item.scheduledFor==='string' && /^\d{4}-\d{2}-\d{2}T09:00:00\+08:00$/.test(item.scheduledFor) &&
     Number.isFinite(Date.parse(item.scheduledFor))) ||
   new Set(choices.map(item=>item.calendarId)).size!==choices.length))throw bad();
 if(value.holdingsSqlReview!==undefined)throw bad(); // Derived only from the checked package.
 if(value.fundSqlReview!==undefined&&!record(b))throw bad();
 if(record(d)&&d.recoveredFromStoredVerification!==undefined&&
  (d.recoveredFromStoredVerification!==true||p.scope!=="LOCAL_TEST_RELEASE"||selection.manual||
   d.status!=="SUCCEEDED"||d.stage!=="AWAITING_ENGINEER_REVIEW"||!record(v)||v.status!=="SUCCEEDED"))throw bad();
 if(value.localFundRehearsalResume!==undefined&&(value.localFundRehearsalResume!==true||!selection.fundPreparation||
  p.scope!=="LOCAL_TEST_RELEASE"||r.status!=="PASSED"||!record(d)||!record(b)||
  d.status!=="FAILED"||d.stage!=="PACKAGE_READY"||d.packageId!==b.id||d.packageDigest!==b.digest||d.verificationId!==undefined||v!==undefined))throw bad();
 const pending=value.preparationRequest;
 if(pending!==undefined){if(!record(pending)||!id(pending.requestId)||!['FOUND','NOT_FOUND'].includes(String(pending.status))||p.scope!=='LOCAL_TEST_RELEASE'||(pending.status==='NOT_FOUND'?(d!==undefined||b!==undefined||v!==undefined||pending.deliveryId!==undefined||p.available!==false):!record(d)||pending.deliveryId!==d.id))throw bad();}
 if(selection.preparationRequestId!==undefined&&(!record(pending)||pending.requestId!==selection.preparationRequestId))throw bad();
 if(selection.deliveryId!==undefined&&(!id(selection.deliveryId)||!record(d)||d.id!==selection.deliveryId))throw bad();
 let signedFund=false,nativeSync=false;
 let holdingsSqlReview:Workflow['holdingsSqlReview'];
 if(d!==undefined){
  if(!record(d)||!id(d.id)||!Number.isSafeInteger(d.version)||Number(d.version)<1||!['QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED','INTERRUPTED'].includes(String(d.status))||typeof d.stage!=='string'||!d.stage||
   !['mode','error'].every(k=>optional(d[k],text))||!['packageId','verificationId'].every(k=>optional(d[k],id))||!optional(d.packageDigest,hash)||
   !optional(d.sourceAgentTaskId,x=>x===r.taskId)||d.sourceRevisionId!==r.revisionId||d.sourceRunId!==r.runId||!id(d.sourceRevisionId)||!id(d.sourceRunId)||
   !optional(d.sourceSqlHash,x=>x===r.revisionHash)||(selection.manual?d.sourceKind!=='MANUAL':d.sourceKind==='MANUAL')||
   !['sourcePinned','rehearsalPinned'].every(k=>optional(d[k],v=>typeof v==='boolean'))||
   !optional(d.rehearsalBackground,x=>record(x)&&id(x.wakeId)&&['DELIVERY_UNKNOWN','QUEUED','BATCH_RESERVED'].includes(String(x.state))&&
     d.sourcePinned===true&&(x.state!=='BATCH_RESERVED'||id(d.verificationId)))||
   (d.sourcePinned||d.rehearsalPinned)&&(selection.manual||d.mode!=='DURABLE_AGENT_DELIVERY_V1'))throw bad();
 }
 if(record(d)&&d.calendarSelection!==undefined){try{agentCalendarBody({taskId:r.taskId as string,source:{revisionId:r.revisionId as string,revisionHash:r.revisionHash as string,runId:r.runId as string},calendarSelection:d.calendarSelection as CalendarSelection});}catch{throw bad();}}
 if(record(d)&&!sameAssistedDevelopmentReference(d.developmentReference,r.developmentReference))throw bad();
 if(value.eventDrivenRehearsal!==undefined&&(value.eventDrivenRehearsal!==true||selection.manual||
   p.scope!=='PRIVATE_CLOUD_TEST'||!record(d)||d.sourcePinned!==true))throw bad();
 if(value.backgroundRehearsalAvailable!==undefined&&(value.backgroundRehearsalAvailable!==true||selection.manual||p.scope!=='PRIVATE_CLOUD_TEST'||
   (d?(!record(d)||d.sourcePinned!==true||d.stage!=='PACKAGE_READY'||d.verificationId!==undefined):!preparation)))throw bad();
 if(b!==undefined){
  if(!record(d)||!record(b)||!id(b.id)||!hash(b.digest)||d.packageId!==b.id||d.packageDigest!==b.digest||!record(b.manifest)||!record(b.files))throw bad();
  const manifest=b.manifest,source=manifest.source,names=deliveryFileGuide.map(f=>f.name).sort(),files=b.files,entries=manifest.files;
  if(manifest.format!=='shuduo-delivery/v1'||manifest.releaseState!=='NOT_PUBLISHED'||!record(source)||!record(entries)||
   source.runId!==r.runId||source.revisionId!==r.revisionId||source.contextId!==r.contextId||source.sqlHash!==r.revisionHash||source.validationContractId!==r.validationContractId||
   canonical(Object.keys(files).sort())!==canonical(names)||canonical(Object.keys(entries).sort())!==canonical(names)||
   frozen&&b.digest!==frozen.packageDigest||record(preparation)&&canonical(preparation.requirementBinding)!==canonical(source.requirement))throw bad();
  if(record(d)&&d.calendarSelection!==undefined){let cal;try{cal=JSON.parse(files['calendar.json'] as string);}catch{throw bad();}const selected=d.calendarSelection as CalendarSelection;if(cal.schema!=='shuduo-calendar/v2'||cal.reference?.id!==selected.calendarId||cal.reference?.digest!==selected.calendarDigest)throw bad();}
  const attribution=source.attribution;
  signedFund=source.fundSignedExecution!==undefined;
  nativeSync=p.scope==='LOCAL_TEST_RELEASE'&&!selection.manual&&record(source.syncInput)&&source.syncInput.agentTaskId===selection.taskId&&['LIVE_MODEL','SYNTHETIC_MODEL'].includes(String(source.syncInput.developmentMode));
  if(signedFund&&!selection.fundPreparation)throw bad();
  if (isolatedFund) {
   const origin=source.fundDevelopment;
   if(signedFund||!record(origin)||Object.keys(origin).length!==3||
      !['jobDigest','resultDigest','testSqlDigest'].every(k=>hash(origin[k]))||
      origin.testSqlDigest!==await digest(files['tests.sql'] as string))throw bad();
  } else if(source.fundDevelopment!==undefined)throw bad();
 if(record(attribution)&&!sameAssistedDevelopmentReference(attribution.developmentReference,r.developmentReference))throw bad();
  if(selection.fundPreparation){
   if(!record(attribution)||attribution.kind!=='FUND_AGENT_GENERATED'||attribution.originAgentTaskId!==selection.taskId||
    attribution.agentIndependentE2E!==false||!['LIVE_MODEL','SYNTHETIC_MODEL'].includes(String(attribution.modelMode))||
    canonical(attribution.preparation)!==canonical(selection.fundPreparation))throw bad();
  }else if(selection.manual?(!record(attribution)||attribution.kind!=='ENGINEER_ASSISTED'||attribution.originAgentTaskId!==selection.taskId||attribution.agentIndependentE2E!==false):attribution!==undefined)throw bad();
  const compilation=record(attribution)?attribution.compilation:undefined, review=value.fundSqlReview;
  if(compilation!==undefined&&(!selection.fundPreparation||!record(attribution)||attribution.modelMode!=='LIVE_MODEL'||
   !record(compilation)||Object.keys(compilation).length!==4||compilation.protocol!=='shuduo-fund-sql-stages/v1'||
   compilation.basisDigest!==selection.fundPreparation.basisDigest||compilation.sqlHash!==source.sqlHash||!hash(compilation.stageDigest)))throw bad();
  if(review!==undefined){
   if(!record(compilation)||!record(review)||review.revisionId!==source.revisionId||Object.keys(review).length!==2)throw bad();
   const stages=review.stages,sql=files['main.sql'];
   if(!record(stages)||Object.keys(stages).length!==3||typeof sql!=='string')throw bad();
   const {positionRows,allocationRows,coveredAmounts}=stages;
   if(![positionRows,allocationRows,coveredAmounts].every(stage=>typeof stage==='string'&&stage.length>=8&&stage.length<=1200&&sql.includes(stage))||
      await digest(JSON.stringify({positionRows,allocationRows,coveredAmounts}))!==compilation.stageDigest)throw bad();
  }
  let total=0;
  for(const name of names){const content=files[name],entry=entries[name];if(typeof content!=='string'||!record(entry))throw bad();const bytes=new TextEncoder().encode(content).length;total+=bytes;if(bytes>250000||entry.bytes!==bytes||entry.sha256!==await digest(content))throw bad();}
  if(total>750000||b.digest!==await digest(canonical(manifest))||source.sqlHash!==await digest(files['main.sql'] as string))throw bad();
  const metadata=distributionMetadataForContext(r.contextId as string);
  if(metadata){
   const binding=source.outputContract;
   if(!record(binding)||Object.keys(binding).length!==2||binding.id!==metadata.id||binding.metadataHash!==await digest(canonical(metadata)))throw bad();
   let fixture;try{fixture=JSON.parse(files['fixtures.json'] as string);}catch{throw bad();}
   if(!record(fixture)||canonical(fixture.outputContract)!==canonical(metadata))throw bad();
  }else if(source.outputContract!==undefined)throw bad();
  const requirements=frozenRequirementProposal(b as Workflow['package'],r.taskId);
  if(selection.fundPreparation&&requirements?.basis.digest!==selection.fundPreparation.basisDigest)throw bad();
  if(requirements){
   const {digest:basisDigest,...basis}=requirements.basis;
   if(!record(source.requirement)||await digest(canonical(requirements))!==source.requirement.reportDigest||
    basisDigest!==await digest(JSON.stringify(basis))||await digest(requirements.request)!==(basis as Record<string,unknown>).requestDigest)throw bad();
   if(requirements.clarification){const {digest:cd,...content}=requirements.clarification;if(cd!==await digest(canonical(content)))throw bad();}
  }
  const holdings=source.holdingsCompilation;
  if(holdings!==undefined){
   if(!requirements||selection.manual||selection.fundPreparation||source.attribution!==undefined||source.syncInput!==undefined||
    !record(holdings)||Object.keys(holdings).length!==4||holdings.protocol!=='shuduo-holdings-sql-stages/v1'||
    holdings.basisDigest!==requirements.basis.digest||holdings.sqlHash!==source.sqlHash||
    typeof holdings.positionRowsSql!=='string'||holdings.positionRowsSql.length>1200||
    !['securities-assets-five-fixtures-2026-09-14','securities-stock-cash-five-fixtures-v1'].includes(String(source.validationContractId)))throw bad();
   const projection=holdings.positionRowsSql.trim().replace(/;$/,'').trimEnd();
   if(!projection||!(files['main.sql'] as string).includes(`model_position_rows AS (\n  ${projection}\n),`))throw bad();
   holdingsSqlReview={revisionId:source.revisionId as string,positionRowsSql:holdings.positionRowsSql};
  }
 }
 if(record(d)&&(d.packageId!==undefined&&b===undefined||d.verificationId!==undefined&&v===undefined||d.status==='SUCCEEDED'&&(b===undefined||v===undefined)))throw bad();
 const rehearsalEvidence=value.invitedRehearsalEvidence;
 if(rehearsalEvidence!==undefined && (p.scope!=='PRIVATE_CLOUD_TEST'||!record(v)||!record(d)||
   !['VERIFIED','FAILED','PENDING','UNCONFIRMED'].includes(String(rehearsalEvidence))||
   rehearsalEvidence==='VERIFIED'&&(v.status!=='SUCCEEDED'||d.status!=='SUCCEEDED'||v.mainSqlExecuted!==true||
     !record(v.testSqlValidation)||v.testSqlValidation.passed!==true||!record(v.validation)||v.validation.passed!==true)||
   rehearsalEvidence==='FAILED'&&v.status!=='FAILED'))throw bad();
 if(v!==undefined){
  if(!record(v)||!record(d)||!record(b)||!id(v.id)||v.id!==d.verificationId||!['QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED','INTERRUPTED'].includes(String(v.status))||
   !['engine','engineVersion','error'].every(k=>optional(v[k],text))||!optional(v.mainSqlExecuted,x=>typeof x==='boolean')||!optional(v.durationMs,x=>typeof x==='number'&&Number.isFinite(x)&&x>=0)||
   v.testSqlValidation!==undefined&&(!record(v.testSqlValidation)||typeof v.testSqlValidation.passed!=='boolean')||
   v.validation!==undefined&&(!record(v.validation)||typeof v.validation.passed!=='boolean'||v.validation.regressions!==undefined&&(!Array.isArray(v.validation.regressions)||!v.validation.regressions.every(x=>record(x)&&typeof x.contextId==='string'&&typeof x.passed==='boolean'))))throw bad();
  if(v.workerResult!==undefined&&(p.scope!=="PRIVATE_CLOUD_TEST"||selection.manual||
    !(v.status==="FAILED"&&(v.workerResult==="CONFIRMED"||v.workerResult==="PENDING")||
      v.status==="RUNNING"&&v.workerResult==="PENDING")))throw bad();
  if(v.settlementEvidence!==undefined){
   const proof=v.settlementEvidence;
   if(!record(proof)||!['SIGNED_RESULT_EVENT','SIGNED_REHEARSAL_WAKE','OWNER_RECONCILIATION'].includes(String(proof.trigger))||
      !['SUCCEEDED','FAILED'].includes(String(v.status))||proof.deliveryId!==d.id||proof.packageId!==b.id||
      proof.packageDigest!==b.digest||proof.verificationId!==v.id||!hash(proof.workerResultDigest))throw bad();
  }
  const basis=v.fundReview;
  if(signedFund&&v.status==='SUCCEEDED'){
   if(!record(basis)||!(basis.status==='READY'&&hash(basis.digest)||basis.status==='UNAVAILABLE'&&basis.digest===undefined))throw bad();
  }else if(basis!==undefined)throw bad();
 }
 if(value.fileReview!==undefined){
  const f=value.fileReview;
  if((!nativeSync&&!selection.fundPreparation&&!distributionMetadataForContext(r.contextId as string))||!record(f)||Object.keys(f).length!==(signedFund?8:7)||
   (signedFund?!hash(f.fundRehearsalDigest):f.fundRehearsalDigest!==undefined)||!id(f.id)||f.status!=='REVIEWED'||f.scope!=='LOCAL_FILE_REVIEW'||!text(f.reviewedAt)||
   !record(b)||!record(v)||f.packageId!==b.id||f.packageDigest!==b.digest||f.verificationId!==v.id||v.status!=='SUCCEEDED')throw bad();
 }
 if(frozen&&!record(b))throw bad();
 return holdingsSqlReview?{...value as Workflow,holdingsSqlReview}:value as Workflow;
}
