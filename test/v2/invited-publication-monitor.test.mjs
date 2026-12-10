import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {component} from './fixtures/delivery-component.mjs';
import {invitedPublicationPreviewAvailable} from '../../web/src/agent-workflow-read.ts';
import {holdingsValidationContractId,stockCashValidationContractId} from '../../src/v2/holdings-validation-catalog.mjs';
import {invitedApprovalProgress,invitedBatchAssertions,invitedPublicationMonitor,shouldObserveInvitedPublication} from '../../web/src/invited-publication-monitor.ts';

test('a verified ordinary invited holding has a passive publication preview only when its saved workflow advertises one',async()=>{
  const workflow={report:{contextId:'cash-change',validationContractId:holdingsValidationContractId,status:'PASSED',
    revisionId:randomUUID(),runId:randomUUID()},verification:{id:randomUUID()},package:{digest:'e'.repeat(64)},
    publication:{previewAvailable:true,available:false,scope:'PRIVATE_CLOUD_TEST'}};
  assert.equal(invitedPublicationPreviewAvailable(workflow,'cash-change'),true);
  const stock={...workflow,report:{...workflow.report,contextId:'stock-cash-t1',validationContractId:stockCashValidationContractId}};
  assert.equal(invitedPublicationPreviewAvailable(stock,'stock-cash-t1'),true);
  assert.equal(invitedPublicationPreviewAvailable(stock,'cash-change'),false);
  for(const change of [
    w=>{delete w.publication.previewAvailable;},w=>{w.publication.previewAvailable='true';},
    w=>{w.publication.scope='LOCAL_TEST_RELEASE';},w=>{w.report.validationContractId='other';},
    w=>{w.report.status='PENDING';},w=>{w.report.contextId='fund-lookthrough';},
  ]){
    const changed=structuredClone(workflow);change(changed);
    assert.equal(invitedPublicationPreviewAvailable(changed,changed.report.contextId),false);
  }
  const basis={reviewDigest:'a'.repeat(64),businessDate:'2026-09-10',businessScheduledFor:'2026-09-11T09:00:00+08:00',plannedBatchCount:2};
  const Preview=await component('InvitedPublicationPreview','default'),Contents=await component('InvitedPublicationPreview','PublicationPreviewContents');
  const inactive=()=>assert.fail('rendering a preview must not perform an operation');
  const closed=renderToStaticMarkup(createElement(Preview,{workflow,read:inactive,onVerified:inactive}));
  assert.match(closed,/预览发布依据/);assert.doesNotMatch(closed,/type="checkbox"|本次审阅摘要/);
  const html=renderToStaticMarkup(createElement(Contents,{workflow,basis,onClose:inactive}));
  for(const text of ['加工 SQL','断言与演练','调度与部署文件','两批测试范围','关闭预览',workflow.package.digest,
    workflow.verification.id,workflow.report.revisionId,workflow.report.runId,basis.reviewDigest,basis.businessDate])assert.ok(html.includes(text),text);
  assert.doesNotMatch(html,/type="checkbox"|保存此版本的批准|确认并发布|委托后台/);
});

test('an original approval retains a continuation or waits for its known queued event',()=>{
  assert.equal(invitedApprovalProgress().action,'审阅并发布两个测试批次');
  assert.equal(invitedApprovalProgress({}).action,'继续原批准');
  const uncertain=invitedApprovalProgress({background:{state:'DELIVERY_UNKNOWN'}});
  assert.equal(uncertain.action,'继续原批准');
  assert.match(uncertain.notice,/送达待核对/);
  assert.equal(uncertain.queued,false);
  const queued=invitedApprovalProgress({background:{state:'QUEUED'}});
  assert.equal(queued.action,undefined);
  assert.match(queued.notice,/等待测试发布登记/);
  assert.equal(shouldObserveInvitedPublication(undefined,queued.queued),true);
});
import {validationFamilyForContextId} from '../../web/src/validation-family.ts';

test('registered, scheduled and independently monitored invited test releases remain distinct',()=>{
  const release={id:randomUUID(),packageId:randomUUID(),packageDigest:'d'.repeat(64),reviewDigest:'b'.repeat(64),
    runCount:2,sourceAgentTaskId:randomUUID(),sourceRunId:randomUUID(),status:'COMPLETED_CLOUD_TEST',health:'HEALTHY'};
  const runs=[1,2].map(sequence=>({...release,id:randomUUID(),releaseId:release.id,sequence,status:'SUCCEEDED',schedulerTriggered:true}));
  const events=runs.map(r=>({type:'BATCH_SUCCEEDED',releaseId:release.id,releaseRunId:r.id,packageDigest:release.packageDigest}));
  const history={release,runs,alerts:[],events,monitoringVerified:true};
  assert.equal(invitedPublicationMonitor(history).complete,true);
  for(const patch of [{release:{...release,health:'PENDING'}},{monitoringVerified:undefined},{alerts:[{status:'OPEN'}]},
    {runs:[runs[0],{...runs[1],status:'SCHEDULED',schedulerTriggered:false}]},
    {events:[events[0],{...events[1],releaseRunId:runs[0].id}]},{events:[events[0],{...events[1],packageDigest:'e'.repeat(64)}]},
    {runs:[runs[0],{...runs[1],reviewDigest:'a'.repeat(64)}]}])
    assert.equal(invitedPublicationMonitor({...history,...patch}).complete,false);
  const waiting=invitedPublicationMonitor({...history,runs:runs.map(r=>({...r,status:'SCHEDULED',schedulerTriggered:false})),events:[],monitoringVerified:false});
  assert.equal(waiting.pair.triggered,0);assert.equal(waiting.complete,false);
  for(const status of ['WAITING_SCHEDULER','RUNNING_CLOUD_TEST','ACTIVE_CLOUD_TEST'])
    assert.equal(shouldObserveInvitedPublication({...history,release:{...release,status}},false),true);
  for(const status of ['COMPLETED_CLOUD_TEST','FAILED_CLOUD_TEST','CANCELLED'])
    assert.equal(shouldObserveInvitedPublication({...history,release:{...release,status}},true),false);
  assert.equal(shouldObserveInvitedPublication({...history,release:{...release,status:'RUNNING_CLOUD_TEST'},runs:runs.slice(0,1)},false),false);
  assert.equal(shouldObserveInvitedPublication(undefined,true),true);
  assert.equal(shouldObserveInvitedPublication(undefined,false),false);
});

test('only a triggered Spark batch supplies its own complete registered assertion count',()=>{
  const family=validationFamilyForContextId('cash-change'),regressions=family.contextIds.map((contextId,i)=>({contextId,passed:i>0}));
  const batch={status:'FAILED',schedulerTriggered:true,engine:'Apache Spark',mainSqlExecuted:true,testSqlValidation:{passed:false},
    validation:{contractId:family.id,regressions}};
  assert.deepEqual(invitedBatchAssertions(batch,'cash-change'),{testSql:false,regression:{passed:4,total:5}});
  assert.equal(invitedBatchAssertions({...batch,schedulerTriggered:false},'cash-change'),undefined);
  for(const validation of [{contractId:'other',regressions},{contractId:family.id,regressions:regressions.slice(1)},
    {contractId:family.id,regressions:[regressions[1],...regressions.slice(1)]}])
    assert.equal(invitedBatchAssertions({...batch,validation},'cash-change').regression,undefined);
});
