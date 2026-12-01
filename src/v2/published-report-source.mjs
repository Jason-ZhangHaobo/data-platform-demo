import {resolveFundConsumptionSource} from "./fund-consumption-source.mjs";
import {fundContext} from "./fund-lookthrough.mjs";
import {fundDapiContract} from "./fund-dapi-contract.mjs";
import {fundAgentAttributionKind} from "./fund-delivery.mjs";
import {resolveDistributionReportSource} from './distribution-reports.mjs';
import {isDeepStrictEqual as same} from 'node:util';
import {createHash} from 'node:crypto';
import {validateDeliveryPackage,validationMatchesFamily,sha256} from './delivery.mjs';
import {developmentVerificationReport} from './agent-development-workflow.mjs';
import {localServiceSources} from './local-service-sources.mjs';
import {getContext} from './context.mjs';
import {publishedReportSource} from './published-report-request.mjs';
import { certifiedSyncSqlSource } from "./sync-sql-service-source.mjs";
import { syncReportAsset } from "./sync-sql-report.mjs";
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
const canonical=v=>JSON.stringify(v&&typeof v==='object'?Array.isArray(v)?v.map(x=>JSON.parse(canonical(x))):Object.fromEntries(Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>[k,JSON.parse(canonical(v[k]))])):v);
export const publishedReportHash=value=>createHash('sha256').update(canonical(value)).digest('hex');
export function resolvePublishedReportSource({store,project,source,actorId,allowFund=true,allowSync=false,timeUnitMs,fundSignedExecutionFor,historyReleaseId}){
 source=publishedReportSource(source);
 const read=(kind,id)=>{const value=store.get(kind,id,project);if(!value||value.projectId!==project)throw fail(409,'REPORT_SOURCE_UNAVAILABLE','原发布来源缺失，未改用其他批次');return value;};
 const revision=read('revision',source.revisionId),code=read('run',source.runId),release=read('release',source.releaseId),bundle=read('delivery_package',release.packageId),batch=read('release_run',source.batchId);
 if (bundle.manifest?.source?.syncInput || release.syncInput || batch.source?.syncInput) {
  if (!allowSync || revision.author !== actorId || bundle.manifest?.source?.syncInput?.actorId !== actorId)
   throw fail(403,"REPORT_SOURCE_OWNER","冻结持仓报表仅供原工程师在本机核对");
  const proof = certifiedSyncSqlSource({store,project,run:batch,enabled:allowSync,timeUnitMs,historyReleaseId});
  const evidence = proof?.sourceEvidence;
  if (!evidence || evidence.releaseId!==source.releaseId || evidence.packageDigest!==source.packageDigest ||
      evidence.sourceRevisionId!==source.revisionId || evidence.sourceRunId!==source.runId ||
      (source.kind==="AGENT" ? evidence.developmentMode==="MANUAL" || evidence.sourceTaskId!==source.taskId : evidence.developmentMode!=="MANUAL"))
   throw fail(409,"REPORT_SOURCE_UNPROVEN","原冻结持仓版本与指定批次不一致");
  const context = getContext(revision.contextId);
  return {asset:syncReportAsset(batch,proof,publishedReportHash),rows:structuredClone(batch.rows),expected:proof.expected,
   context:{id:context.id,name:"冻结持仓客户资产 T+1",definition:context.definition},source,sourceEvidence:evidence};
 }
 if (bundle.manifest?.source?.fundLookthrough) {
  if (!allowFund) throw fail(403, "REPORT_SOURCE_UNSUPPORTED", "基金报表仅在本机 Spark 环境开放");
  const attribution = bundle.manifest.source.attribution;
  const fromAgent = source.kind === "AGENT";
  const ownerMatches = revision.author === actorId && (fromAgent
   ? attribution?.kind === fundAgentAttributionKind && attribution.actorId === actorId &&
     attribution.originAgentTaskId === source.taskId && code.agentTaskId === source.taskId && revision.source === attribution.modelMode
   : revision.source === "MANUAL" && revision.manualProvenance?.actorId === actorId);
  if (!ownerMatches)
   throw fail(403, "REPORT_SOURCE_OWNER", "基金报表须属于原开发工程师");
  const { evidence, rows } = resolveFundConsumptionSource({ store, project, fundSignedExecutionFor,
   selection: { releaseId: source.releaseId, packageDigest: source.packageDigest, batchId: source.batchId }, timeUnitMs });
  if (!rows || !evidence.eligibleForService || evidence.revisionId !== source.revisionId || evidence.developmentRunId !== source.runId ||
      fromAgent && (evidence.agentTaskId !== source.taskId || evidence.modelMode !== attribution.modelMode))
   throw fail(409, "FUND_REPORT_SOURCE_UNPROVEN", "基金报表需要同一版本的真实 Spark 发布结果");
  const contract = fundDapiContract, context = fundContext(revision.contextId);
  return {
   asset: { id: "dataset:" + contract.id, versionId: batch.id, evidenceHash: publishedReportHash(rows), fields: contract.fields, outputContractId: contract.id },
   rows, context: { id: context.id, name: context.name, definition: context.definition }, source,
   sourceEvidence: { ...evidence, ...(fromAgent ? {sourceTaskId:source.taskId,
    modelClassification:evidence.modelMode==="SYNTHETIC_MODEL"?"SYNTHETIC_UPSTREAM":"MODEL_NAME_RECORDED"} : {}),
    outputContractId: contract.id, sourceRevisionId: revision.id,
    sourceRunId: code.id, sourceReleaseRunId: batch.id },
  };
 }
 if(bundle.manifest?.source?.outputContract)return resolveDistributionReportSource({store,project,source,actorId,hash:publishedReportHash,historyReleaseId});
 if(source.kind==='MANUAL'){
  if(revision.source!=='MANUAL'||revision.author!==actorId||revision.manualProvenance?.actorId!==actorId)throw fail(403,'REPORT_SOURCE_OWNER','手工报表来源须属于当前工程师');
 }else{
  const agent=read('agent',source.taskId);
  if(agent.submittedBy!==actorId&&!(actorId==='local-engineer'&&agent.submittedBy===undefined))throw fail(403,'REPORT_SOURCE_OWNER','报表来源不属于当前任务发起人');
  if(!localServiceSources({store,project,selection:{taskId:source.taskId,releaseId:source.releaseId,packageDigest:source.packageDigest}}).some(r=>r.id===source.batchId))throw fail(409,'REPORT_SOURCE_UNPROVEN','原Agent发布批次尚未通过完整来源核验');
 }
 const plan=validateDeliveryPackage(bundle,source.packageDigest),p=plan.source,family={id:p.validationContractId,contextIds:plan.fixtures.validationContexts.map(c=>c.id)},
  approval=read('release_approval',release.approvalId),review=read('delivery_review',approval.reviewId),verification=read('delivery_verification',approval.rehearsalId);
 const files=r=>r.status==='SUCCEEDED'&&r.testDouble!==true&&r.engine==='Apache Spark'&&r.engineVersion===plan.deployment.runtime.version&&r.mainSqlExecuted===true&&r.packageId===bundle.id&&r.packageDigest===bundle.digest&&same(r.source,p)&&
  same(r.fileHashes,Object.fromEntries(Object.entries(bundle.manifest.files).map(([k,v])=>[k,v.sha256])))&&r.testSqlValidation?.passed===true&&r.testSqlValidation.sqlHash===sha256(bundle.files['tests.sql'])&&validationMatchesFamily(r.validation,family);
 if(bundle.digest!==source.packageDigest||release.packageDigest!==source.packageDigest||p.projectId!==project||p.contextId!==revision.contextId||p.revisionId!==revision.id||p.runId!==code.id||
  p.sqlHash!==revision.hash||sha256(revision.sql)!==revision.hash||bundle.files['main.sql']!==revision.sql||release.sourceRevisionId!==revision.id||(release.sourceCodeHash??release.sourceSqlHash)!==revision.hash||
  developmentVerificationReport({id:source.taskId??code.id,contextId:revision.contextId},code,revision).status!=='PASSED'||release.publicDeployed!==false||release.mode!==undefined||release.adapter!=='local-spark-v1'||release.environment!=='local-rehearsal'||
  approval.status!=='APPROVED'||approval.packageId!==bundle.id||approval.packageDigest!==bundle.digest||approval.scope!=='LOCAL_TEST_RELEASE'||approval.publicDeploymentApproved!==false||approval.consumedByReleaseId!==release.id||
  review.status!=='REVIEWED'||review.packageId!==bundle.id||review.packageDigest!==bundle.digest||review.verificationId!==verification.id||review.scope!=='LOCAL_TEST_RELEASE'||review.publicDeploymentApproved!==false||!['code','assertions','deliveryFiles','localScope'].every(k=>review.attestations?.[k]===true)||!files(verification)||
  batch.releaseId!==release.id||batch.mode!=='LOCAL_SCHEDULED_RELEASE'||batch.clockMode!=='WALL_CLOCK_TIMER'||!files(batch)||batch.published!==true||batch.publicDeployed!==false||batch.schedulerTriggered!==true||
  !Array.isArray(batch.rows)||batch.rows.length>1000||!developmentVerificationReport({contextId:revision.contextId},{rows:batch.rows},revision).checks.find(c=>c.id==='results')?.passed||
  !store.list('monitor_event',project).some(e=>e.type==='BATCH_SUCCEEDED'&&e.releaseId===release.id&&e.releaseRunId===batch.id&&e.packageDigest===bundle.digest&&e.schedulerTriggered===true&&e.status==='SUCCEEDED'&&Number.isFinite(Date.parse(e.observedAt))&&Date.parse(e.observedAt)>=Date.parse(batch.finishedAt)))
   throw fail(409,'REPORT_SOURCE_UNPROVEN','报表的代码、审阅或成功批次证据未确认；未创建新快照');
 const fields=['client_id','holding_market_value','available_cash','total_assets','security_count'];
 if(batch.rows.some(r=>!r||typeof r!=='object'||Array.isArray(r)||fields.some(f=>!Object.hasOwn(r,f))))throw fail(409,'REPORT_SOURCE_FIELDS','已发布结果缺少证券客户资产字段');
 const rows=batch.rows.map(r=>Object.fromEntries(fields.map(f=>[f,r[f]]))),evidenceHash=publishedReportHash(rows),context=getContext(revision.contextId);
 return{asset:{id:'dataset:customer_assets_t1',versionId:batch.id,evidenceHash,fields:fields.map(name=>({name,type:name==='client_id'?'STRING':'DECIMAL'}))},rows:structuredClone(rows),context:{id:context.id,name:context.name,definition:context.definition},source};
}
