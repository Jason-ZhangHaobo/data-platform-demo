import {distributionTaskConsumption} from './distribution-task-consumption.mjs';
import {privateTaskConsumption} from './private-task-consumption.mjs';
import {validateDeliveryPackage} from './delivery.mjs';
import {localServiceSources} from './local-service-sources.mjs';
import {fundAgentTaskConsumption} from './fund-agent-task-consumption.mjs';
import {readSyncSqlPaginationCoverage} from './sync-sql-service-source.mjs';
const fail=()=>Object.assign(new Error('任务、交付包与本机发布来源不一致'),{status:409,code:'LOCAL_CONSUMPTION_SOURCE_MISMATCH'});
const unsupportedBatch=()=>Object.assign(new Error('此类本机发布尚未开放精确批次消费读取'),{status:422,code:'LOCAL_BATCH_SCOPE_UNSUPPORTED'});
const agentSource=record=>record&&[undefined,'AGENT'].includes(record.sourceKind)&&record.sourceAttribution===undefined;

// The HTTP route is local-only; every relationship is rebuilt from stored records.
// No mutations, credential creation, model calls or Spark execution occur here.
export async function localTaskConsumption({store,project,agent,packageDigest,releaseId,callIdDigest,batchId,nativeVersionHistory=false,manager,timeUnitMs,fundSignedExecutionFor,syncSourcesFor}) {
 if(batchId && !releaseId) throw fail();
 if(nativeVersionHistory && (!batchId || !releaseId || agent.syncInput || agent.fundPreparation)) throw fail();
 if(agent.fundPreparation){
  if(batchId) throw unsupportedBatch();
  if(!releaseId)throw Object.assign(Error('基金消费须指定原发布编号和包摘要'),{status:422,code:'FUND_AGENT_RELEASE_REQUIRED'});
  return fundAgentTaskConsumption({store,project,agent,packageDigest,releaseId,callIdDigest,manager,timeUnitMs,fundSignedExecutionFor});
 }
 if(agent.syncInput && !releaseId) throw fail();
 if(releaseId!==undefined){
  const stored=store.get('agent',agent.id,project);
  if(!stored||agent.status!=='SUCCEEDED'||!agentSource(agent)||JSON.stringify(agent.attempts)!==JSON.stringify(stored.attempts))throw fail();
  const selectedRelease=store.get('release',releaseId,project),selectedPackage=selectedRelease&&store.get('delivery_package',selectedRelease.packageId,project);
  if(selectedPackage?.manifest?.source?.outputContract){
   if(batchId) throw unsupportedBatch();
   if(callIdDigest!==undefined)throw Object.assign(new Error('分布消费使用原固定批次核验'),{status:422,code:'EXACT_DISTRIBUTION_CALL_UNSUPPORTED'});
   return distributionTaskConsumption({store,project,agent,packageDigest,releaseId,manager});
  }
  const sync = selectedPackage?.manifest?.source?.syncInput;
  if (Boolean(agent.syncInput) !== Boolean(sync)) throw fail();
  const selection={taskId:agent.id,packageDigest,releaseId},sources=sync ? syncSourcesFor(selection) : localServiceSources({store,project,selection}),ids=new Set(sources.map(source=>source.id));
  if (((sync || nativeVersionHistory) && sources.length !== 2) || (batchId && !ids.has(batchId))) throw fail();
  const getRelease=id=>id===releaseId&&sources.length?{...store.get('release',id,project),sourceAgentTaskId:agent.id,sourceKind:'AGENT'}:undefined;
  const report = await privateTaskConsumption({taskId:agent.id,packageDigest,releaseId,callIdDigest,batchId,
   includeRetiredBatchVersions:Boolean(sync&&batchId)||nativeVersionHistory,registeredBatchCatalog:nativeVersionHistory,scope:'LOCAL_TEST_ONLY',services:manager.list(),
   getPackage:id=>store.get('delivery_package',id,project),
   ownedService:id=>manager.detail(id),getVersion:id=>store.get('data_service_version',id,project),getRelease,
   source:id=>{if(!ids.has(id)||batchId&&id!==batchId)throw fail();return store.get('release_run',id,project);},
   application:id=>store.get('service_app',id,project),calls:id=>manager.listCalls(id),recheckCall:(id,callId,options)=>manager.recheckCall(id,callId,options)});
  if (!sync || callIdDigest && !batchId) return report;
  if (!callIdDigest) {
    const savedCalls = manager.listCalls(), expectedRows = new Map(sources.map(source=>[source.id,source.rowCount]));
    for (const entry of report.services) {
      const coverage = await readSyncSqlPaginationCoverage({ entry,expectedRows:expectedRows.get(entry.sourceRunIds[0]),calls:savedCalls,
        application:id=>store.get('service_app',id,project),recheckCall:(id,callId,options)=>manager.recheckCall(id,callId,options) });
      if (coverage) entry.paginationCoverage=coverage;
    }
  }
  let monitoring;
  if (batchId) {
    if (callIdDigest && report.services.length !== 1) throw fail();
    const source = syncSourcesFor(selection).find(item=>item.id===batchId);
    const event = store.list('monitor_event',project).find(item=>item.releaseId===releaseId&&item.releaseRunId===batchId&&
      item.packageDigest===packageDigest&&item.type==='BATCH_SUCCEEDED'&&item.status==='SUCCEEDED'&&item.schedulerTriggered===true);
    if (!source || !event) throw fail();
    monitoring = { eventId:event.id, observedAt:event.observedAt, sequence:source.sequence, businessDate:source.sourceEvidence.businessDate };
  }
  const verified = (id, type) => report.services.some(service => service.sourceRunIds.length === 1 &&
    service.sourceRunIds[0] === id && service.serviceType === type && service.status === "VERIFIED" &&
    service.paginationCoverage?.status === "COMPLETE" && (type === "DAPI" || service.fullAssetComposition));
  const requestedBatches = batchId ? [batchId] : [...ids];
  const verifiedBatchIds = requestedBatches.filter(id => verified(id, "DAPI") && verified(id, "XAPI"));
  return { ...report, status: verifiedBatchIds.length === requestedBatches.length && !report.truncated ? "VERIFIED" : "PENDING",
    verifiedBatchIds, snapshotHash: sync.snapshotHash, ...(monitoring ? {monitoring} : {}) };
 }
 const attempt=agent.attempts?.at(-1);
 const deliveries=store.list('agent_delivery_task',project).filter(d=>d.sourceAgentTaskId===agent.id&&d.packageDigest===packageDigest&&d.sourceRevisionId===attempt?.revisionId&&d.sourceRunId===attempt?.runId);
 if(agent.status!=='SUCCEEDED'||!agentSource(agent)||releaseId!==undefined&&deliveries.length!==1)throw fail();
 const delivery=deliveries[0];
 const bundle=delivery&&store.get('delivery_package',delivery.packageId,project);
 if(!bundle||bundle.digest!==packageDigest||bundle.manifest.source.revisionId!==attempt.revisionId||bundle.manifest.source.runId!==attempt.runId||
   !agentSource(delivery)||!agentSource(bundle)||bundle.manifest.source.attribution!==undefined)throw fail();
 validateDeliveryPackage(bundle,packageDigest);
 const getRelease=id=>{
  const release=store.get('release',id,project),approval=release&&store.get('release_approval',release.approvalId,project);
  if(!release||release.mode==='DURABLE_PRIVATE_RELEASE_V1'||!agentSource(release)||!agentSource(approval)||release.packageId!==bundle.id||release.packageDigest!==packageDigest||release.sourceRevisionId!==attempt.revisionId||approval?.status!=='APPROVED'||approval.packageDigest!==packageDigest||approval.packageId!==bundle.id)return undefined;
  return {...release,sourceAgentTaskId:agent.id,sourceKind:'AGENT'};
 };
 const source=id=>{
  const run=store.get('release_run',id,project),release=run&&getRelease(run.releaseId);
  if(!release||!agentSource(run)||run.status!=='SUCCEEDED'||!run.published||!run.schedulerTriggered||run.engine!=='Apache Spark'||run.mainSqlExecuted!==true||run.testDouble===true||!run.validation?.passed||!run.testSqlValidation?.passed||run.packageDigest!==packageDigest||run.source?.revisionId!==attempt.revisionId||run.source?.runId!==attempt.runId)throw fail();
  return run;
 };
 return privateTaskConsumption({taskId:agent.id,packageDigest,releaseId,scope:'LOCAL_TEST_ONLY',services:manager.list(),
  getPackage:id=>store.get('delivery_package',id,project),
  ownedService:id=>manager.detail(id),getVersion:id=>store.get('data_service_version',id,project),source,getRelease,
  application:id=>store.get('service_app',id,project),calls:id=>manager.listCalls(id),recheckCall:(id,callId)=>manager.recheckCall(id,callId)});
}
