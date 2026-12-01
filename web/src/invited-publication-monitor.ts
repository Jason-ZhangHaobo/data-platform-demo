import {reviewedBatchPair,type Publication} from './agent-delivery-evidence-read.ts';
import {validationFamilyForContextId} from './validation-family.ts';

export function invitedApprovalProgress(approval?:{background?:{state:string}}):{notice:string;action?:string;queued:boolean}{
  if(!approval)return {notice:'此包及演练暂无已登记发布。',action:'审阅并发布两个测试批次',queued:false};
  if(approval.background?.state==='QUEUED')return {notice:'原批准已委托后台，正在等待测试发布登记。',queued:true};
  return {notice:approval.background?'原批准已保存，后台事件送达待核对。':'原批准已保存，尚未发起测试发布。',
    action:'继续原批准',queued:false};
}

export function shouldObserveInvitedPublication(history:Publication|undefined,approvalQueued:boolean) {
  if(!history?.release)return approvalQueued;
  return ['WAITING_SCHEDULER','RUNNING_CLOUD_TEST','ACTIVE_CLOUD_TEST'].includes(history.release.status) &&
    Boolean(reviewedBatchPair(history.release,history.runs));
}

export function invitedPublicationMonitor(history:Publication){
  const {release,runs,events,alerts}=history;
  const pair=reviewedBatchPair(release,runs);
  const complete=Boolean(release&&pair&&release.runCount===2&&release.health==='HEALTHY'&&
    release.status==='COMPLETED_CLOUD_TEST'&&history.monitoringVerified===true&&!alerts.some(alert=>alert.status==='OPEN')&&
    runs.every(batch=>batch.status==='SUCCEEDED'&&batch.schedulerTriggered===true&&events.some(event=>
      event.type==='BATCH_SUCCEEDED'&&event.releaseId===release.id&&event.releaseRunId===batch.id&&event.packageDigest===release.packageDigest)));
  return {pair,complete};
}

type BatchChecks={status:string;schedulerTriggered?:boolean;engine?:unknown;mainSqlExecuted?:unknown;
  testSqlValidation?:{passed?:unknown};validation?:{contractId?:unknown;regressions?:{contextId:string;passed:boolean}[]}};
export function invitedBatchAssertions(batch:BatchChecks,contextId:string){
  if(!['SUCCEEDED','FAILED'].includes(batch.status)||batch.schedulerTriggered!==true||batch.engine!=='Apache Spark'||batch.mainSqlExecuted!==true)return;
  const validation=batch.validation,rows=validation?.regressions;
  const family=validationFamilyForContextId(contextId);
  const regression=family&&(validation?.contractId===undefined||validation.contractId===family.id)&&
    Array.isArray(rows)&&rows.length===family.contextIds.length&&rows.every(row=>typeof row?.passed==='boolean')&&
    family.contextIds.every(id=>rows.some(row=>row.contextId===id))?{passed:rows.filter(row=>row.passed).length,total:rows.length}:undefined;
  const tests=batch.testSqlValidation?.passed;
  return {testSql:typeof tests==='boolean'?tests:undefined,regression};
}
