import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pinInvitedPublication,pinInvitedBatch,pinInvitedPagesGrant,invitedTaskSelection,invitedEditorLocation} from '../../web/src/invited-task-location.ts';
import {issueInvitedApplication,prepareInvitedServices,readInvitedServiceCatalog,checkedInvitedApplications,invitedConsumptionRequestId,invitedConsumptionRequests,invitedConsumptionWritable} from '../../web/src/invited-batch-services.ts';
import {runInvitedConsumptionPages,runInvitedFundConsumptionPages,checkedConsumerPage,invitedPagePlan,invitedPaginationStatus} from '../../web/src/invited-consumption-pages.ts';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import {fundContractId} from '../../web/src/service-composition.ts';

const uuid=randomUUID;

test('batch overview needs complete bearer pages on the same grant and pinned DAPI child before counting revocation',()=>{
  const applicationId=uuid(),otherId=uuid(),serviceId=uuid(),versionId=uuid(),configHash='a'.repeat(64);
  const page={status:'COMPLETE',applicationId,totalPages:2,pageSize:1,verifiedPages:[1,2]};
  const call={verified:true,applicationId,applicationStatus:'REVOKED'};
  const dapi={status:'VERIFIED',serviceType:'DAPI',serviceId,versionId,configHash,call,paginationCoverage:page};
  const xapi={status:'VERIFIED',serviceType:'XAPI',fullAssetComposition:true,
    sourceVersions:[{serviceId,versionId,configHash}],call,paginationCoverage:page};
  const read=(services=[dapi,xapi],truncated=false)=>invitedPaginationStatus({services,truncated});
  assert.equal(read(),'COMPLETE');
  assert.equal(read([dapi,{...xapi,call:{...call,applicationStatus:'EXPIRED'}}]),'REVOCATION_PENDING');
  assert.equal(read([dapi,{...xapi,paginationCoverage:{...page,status:'INCOMPLETE',verifiedPages:[2]}}]),'PENDING');
  assert.equal(read([dapi,{...xapi,call:{...call,coverage:'SINGLE_CUSTOMER'}}]),'PENDING');
  assert.equal(read([dapi,{...xapi,call:{...call,applicationId:uuid()}}]),'PENDING');
  assert.equal(read([dapi,{...xapi,call:{...call,applicationId:otherId},paginationCoverage:{...page,applicationId:otherId}}]),'PENDING');
  assert.equal(read([dapi,{...xapi,fullAssetComposition:false}]),'PENDING');
  assert.equal(read([{...dapi,versionId:uuid()},xapi]),'PENDING');
  assert.equal(read([dapi,{...xapi,paginationHistoryTruncated:true}]),'UNCONFIRMED');
  assert.equal(read([dapi,xapi],true),'UNCONFIRMED');
});

test('the selected batch and original request survive an editor round trip without binding a different batch',()=>{
  const source={taskId:uuid(),contextId:'holdings-t1',revisionId:uuid(),revisionHash:'a'.repeat(64),runId:uuid()};
  const releaseId=uuid(),pair=[uuid(),uuid()],request=uuid();
  const start='https://demo.invalid/v2/?module=agent-center&task='+source.taskId+'#agent-chat';
  const published=pinInvitedPublication(start,source,uuid(),undefined,releaseId);
  const selected=pinInvitedBatch(published.href,releaseId,pair,pair[1],request);
  const returned=invitedEditorLocation(selected.href,source,source);
  assert.equal(returned.searchParams.get('invited_batch'),pair[1]);
  assert.equal(returned.searchParams.get('invited_consume_request'),request);
  assert.equal(pinInvitedBatch(returned.href,releaseId,pair,pair[0]).searchParams.has('invited_consume_request'),false);
  const pagesKey='invited-pages-'+uuid();
  const issuance=pinInvitedPagesGrant(selected.href,releaseId,pair,pair[1],pagesKey);
  assert.equal(issuance.searchParams.get('invited_pages_grant'),pagesKey.slice('invited-pages-'.length));
  assert.equal(pinInvitedBatch(issuance.href,releaseId,pair,pair[1],request).searchParams.get('invited_pages_grant'),
    issuance.searchParams.get('invited_pages_grant'));
  assert.equal(pinInvitedBatch(issuance.href,releaseId,pair,pair[0]).searchParams.has('invited_pages_grant'),false);
  assert.throws(()=>pinInvitedPagesGrant(issuance.href,releaseId,pair,pair[1],'invited-pages-'+uuid()));
  for(const field of ['invited_batch','invited_release']){
    const wrong=new URL(issuance);wrong.searchParams.delete(field);assert.equal(invitedTaskSelection(wrong.href),null);
  }
  assert.throws(()=>pinInvitedBatch(selected.href,releaseId,pair,uuid()));
  assert.throws(()=>pinInvitedBatch(selected.href,uuid(),pair,pair[1]));
  for(const mutate of [q=>q.delete('invited_release'),q=>q.delete('invited_batch'),q=>q.append('invited_consume_request',request)]){
    const copy=new URL(selected);mutate(copy.searchParams);assert.equal(invitedTaskSelection(copy.href),null);
  }
});

function fixture(t,total=2,{revokeFault,fund=false,corruptFundPage=false}={}){
  const now=Date.now(),source={taskId:uuid(),packageDigest:'b'.repeat(64),releaseId:uuid(),runId:uuid(),revisionId:uuid(),
    scope:'PRIVATE_CLOUD_TEST',sourceKind:'AGENT'},batchId=uuid(),limits={timeoutMs:2000,rateLimitPerMinute:6},
    dapis=['holdings','cash'].map((slug,index)=>({slug,name:'测试 '+slug,fields:['client_id',index?'total_assets':'holding_market_value'],...limits})),
    xapi={name:'测试组合',slug:'summary',steps:dapis.map(s=>({alias:s.slug,dapiSlug:s.slug})),...limits};
  const scope={taskId:source.taskId,pilotId:'c'.repeat(64),startsAt:new Date(now-1000).toISOString(),expiresAt:new Date(now+120000).toISOString(),
    plan:{taskId:source.taskId,packageDigest:source.packageDigest,sourceReleaseRunId:batchId,applicationName:'虚构应用',dapis,xapi,agentConsumptionAvailable:true}};
  if(fund)scope.plan.outputContractId=fundContractId;
  const all=dapis.map(spec=>{
    const version={id:uuid(),sourceReleaseRunId:batchId,sourcePackageDigest:source.packageDigest,fields:spec.fields,configHash:'e'.repeat(64),...limits,...(fund?{outputContractId:fundContractId}:{})};
    return {scope:source.scope,serviceType:'DAPI',slug:spec.slug,id:uuid(),pilotId:scope.pilotId,name:spec.name,status:'PUBLISHED',currentVersion:version,publishedVersion:version};
  });
  const steps=all.map(s=>({alias:s.slug,dapiId:s.id,dapiVersionId:s.currentVersion.id}));
  const xv={id:uuid(),configHash:'f'.repeat(64),steps,...limits,...(fund?{outputContractId:fundContractId}:{})};
  all.push({scope:source.scope,serviceType:'XAPI',slug:xapi.slug,id:uuid(),name:xapi.name,pilotId:scope.pilotId,status:'PUBLISHED',currentVersion:xv,publishedVersion:xv});
  const run={id:batchId,releaseId:source.releaseId,sourceAgentTaskId:source.taskId,scope:source.scope,sourceRevisionId:source.revisionId,sourceRunId:source.runId,
    status:'SUCCEEDED',published:true,schedulerTriggered:true,engine:'Apache Spark',mainSqlExecuted:true,testSqlValidation:{passed:true},validation:{passed:true},packageDigest:source.packageDigest,rowCount:total};
  const date='2026-09-11',sourceEvidence={protocol:'shuduo-fund-consumption-source/v1',businessDate:date,
    batchId,releaseId:source.releaseId,packageDigest:source.packageDigest,contractId:fundContractId,rowCount:total};
  if(fund)Object.assign(run,{businessDate:date,sourceEvidence});
  const rows={DAPI:[{client_id:'A',holding_market_value:'5.00'},{client_id:'B',holding_market_value:'6.00'}],
    XAPI:[{client_id:'A',holdings:{holding_market_value:'5.00'},cash:{total_assets:'8.00'}},{client_id:'B',holdings:{holding_market_value:'6.00'},cash:{total_assets:'9.00'}}]};
  for(const type of ['DAPI','XAPI'])rows[type]=Array.from({length:total},(_,i)=>({...rows[type][i%2],client_id:i<2?'AB'[i]:'CLIENT-'+i}));
  if(fund){
    const group=i=>({portfolio_id:'FUND-'+i,trade_date:date});
    rows.DAPI=Array.from({length:total},(_,i)=>({...group(i%2+1),asset_class:'asset-'+i,exposure_amount:'1.00'}));
    rows.XAPI=[1,2].map(i=>({...group(i),exposures:rows.DAPI.filter(row=>row.portfolio_id==='FUND-'+i)}));
  }
  const unit=type=>type==='DAPI'?'FUND_EXPOSURE_ROWS':'PORTFOLIO_DATE_GROUPS';
  const app={id:uuid(),scope:source.scope,pilotId:scope.pilotId,pilotStartsAt:Date.parse(scope.startsAt),name:scope.plan.applicationName,
    expiresAt:scope.expiresAt,status:'ACTIVE',serviceIds:[all[0].id,all[2].id]};
  let issued=false,grantKey,requestId,posts=0,badRows=false,checks=0,revokeAttempts=0,revocationReads=0;
  const api=async(path,body,options)=>{
    if(body===undefined){
      if(path.startsWith('/data-services/applications/requests/')){
        if(!issued || !grantKey?.startsWith('invited-pages-') || path.split('/').at(-1)!==grantKey)
          throw Object.assign(Error('no matching fixture request'),{status:404,code:'INVITED_PAGES_GRANT_NOT_FOUND'});
        return {protocol:'shuduo-invited-pages-grant/v1',requestId:grantKey,applicationId:app.id,status:app.status,
          pilotId:scope.pilotId,startsAt:scope.startsAt,expiresAt:scope.expiresAt,
          sourceBinding:{taskId:source.taskId,releaseId:source.releaseId,packageDigest:source.packageDigest,sourceReleaseRunId:batchId},
          dapiServiceId:all[0].id,dapiVersionId:all[0].currentVersion.id,xapiServiceId:all[2].id,xapiVersionId:all[2].currentVersion.id};
      }
      if(path.startsWith('/data-services/sources?'))return [run];
      if(path.endsWith('applications')){
        if(revokeAttempts)revocationReads++;
        return issued?[app]:[];
      }
      if(path.endsWith('dapis'))return all.slice(0,2);
      if(path.endsWith('xapis'))return all.slice(2);
    }else{
      posts++;
      if(path.endsWith('/applications')){
        assert.equal(issued,false);issued=true;grantKey=options.idempotencyKey;
        return {application:app,tokenShownOnce:true,token:'sz_'+'private_'+'x'.repeat(32)};
      }
      if(path.endsWith('/consumption-jobs')){
        assert.equal(options.idempotencyKey,requestId);
        return {...body,requestId,wakeId:uuid(),protocol:'shuduo-agent-consumption-wake/v1',state:'COMPLETED',agentInitiated:true,externalSystemVerified:false,
          calls:await Promise.all([all[0],all[2]].map(async s=>({type:s.serviceType,versionId:s.publishedVersion.id,serviceId:s.id,rowCount:rows[s.serviceType].length,...(fund?{paginationUnit:unit(s.serviceType)}:{}),
            rowsDigest:await reportEvidenceDigest(rows[s.serviceType]),callIdDigest:await reportEvidenceDigest(s.id),paginationDigest:'d'.repeat(64)})))};
      }
      if(path==='/data-services/applications/'+app.id+'/revoke'){
        revokeAttempts++;
        if(revokeFault==='BEFORE')throw new TypeError('The revoke request did not reach the service');
        app.status='REVOKED';
        if(revokeFault==='AFTER')throw new TypeError('The revocation response did not return');
        return app;
      }
    }
    throw Error('Unexpected management request');
  };
  const original=Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('https://demo.invalid/v2/')});
  t.after(()=>original?Object.defineProperty(globalThis,'location',original):delete globalThis.location);
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.ok(options.headers.Authorization);
    const url=new URL(path,location);assert.equal(url.origin,location.origin);assert.equal(url.searchParams.size,fund?3:2);
    if(fund)assert.equal(url.searchParams.get('trade_date'),date);
    const s=url.pathname.includes('/dapis/')?all[0]:all[2],page=Number(url.searchParams.get('page'));
    const {pageSize,totalPages,total:pageTotal}=invitedPagePlan(rows[s.serviceType].length);assert.equal(Number(url.searchParams.get('page_size')),pageSize);
    checks++;
    if(app.status==='REVOKED')return Response.json({code:'TOKEN_INVALID'},{status:401});
    return Response.json({scope:source.scope,localTestOnly:false,callId:uuid(),service:{type:s.serviceType,id:s.id,slug:s.slug,versionId:s.publishedVersion.id,...(s.serviceType==='XAPI'?{steps}:{})},
      ...(fund?{resultContract:{id:fundContractId,paginationUnit:unit(s.serviceType)},sourceEvidence:s.serviceType==='DAPI'?
        {...sourceEvidence,...(corruptFundPage?{batchId:uuid()}:{})}:{protocol:'shuduo-fund-composition-source/v1',children:[sourceEvidence,sourceEvidence]}}:{}),
      data:badRows?[{client_id:'wrong'}]:rows[s.serviceType].slice((page-1)*pageSize,page*pageSize),pagination:{page,pageSize,total:pageTotal,totalPages}});
  });
  const perform=(transport=api,rememberGrant,retry)=>(fund?runInvitedFundConsumptionPages:runInvitedConsumptionPages)(transport,scope,source,batchId,()=>{},id=>{requestId=id;},()=>{},rememberGrant,retry);
  return {source,scope,batchId,perform,app,api,services:all,counts:()=>[posts,checks],
    revocationTraffic:()=>[revokeAttempts,revocationReads],badRows:()=>{badRows=true;}};
}
test('one short grant binds the signed request, four credential-only pages, revocation and refusal',async t=>{
  const f=fixture(t);
  assert.deepEqual(await f.perform(),[{clientId:'A',assets:'8.00'},{clientId:'B',assets:'9.00'}]);
  assert.deepEqual(f.counts(),[3,5]);assert.equal(f.app.status,'REVOKED');
  await assert.rejects(f.perform());assert.deepEqual(f.counts(),[3,5]);
  const reopened=await readInvitedServiceCatalog(f.api,f.scope,f.source,f.batchId);
  assert.equal(reopened.grantCurrent,true);assert.equal(JSON.stringify(reopened).includes('token'),false);
  const altered={...f.scope,startsAt:new Date(Date.parse(f.scope.startsAt)+1).toISOString()};
  assert.equal((await readInvitedServiceCatalog(f.api,altered,f.source,f.batchId)).grantCurrent,false);
  assert.equal(invitedConsumptionWritable(f.scope,f.source,f.batchId,{canConsume:true,sessionExpiresAt:f.scope.expiresAt}),true);
  assert.equal(invitedConsumptionWritable(f.scope,f.source,uuid(),{canConsume:true,sessionExpiresAt:f.scope.expiresAt}),false);
  assert.equal(invitedConsumptionWritable(f.scope,f.source,f.batchId,{canConsume:true,sessionExpiresAt:f.scope.expiresAt},Date.parse(f.scope.expiresAt)),false);
});

test('fund pagination uses separate group and exposure totals, then checks the revoked token',async t=>{
  const f=fixture(t,7,{fund:true,revokeFault:'AFTER'});
  assert.deepEqual(await f.perform(),{dapiPages:2,exposures:7,xapiPages:2,groups:2});
  assert.deepEqual(f.counts(),[3,5]);
  assert.equal(f.app.status,'REVOKED');
  assert.deepEqual(f.revocationTraffic(),[1,1]);
});

test('fund pages with an unrelated batch are rejected even when their rows match, and the original app is revoked',async t=>{
  const f=fixture(t,7,{fund:true,corruptFundPage:true});
  await assert.rejects(f.perform(),/原批次/);
  assert.equal(f.app.status,'REVOKED');
  assert.deepEqual(f.counts(),[3,1]);
});

test('the batch verifies the original token refusal after losing the committed revocation response',async t=>{
  const f=fixture(t,2,{revokeFault:'AFTER'});
  assert.deepEqual(await f.perform(),[{clientId:'A',assets:'8.00'},{clientId:'B',assets:'9.00'}]);
  assert.equal(f.app.status,'REVOKED');
  assert.deepEqual(f.counts(),[3,5]);
  assert.deepEqual(f.revocationTraffic(),[1,1]);
});

test('a missing revoke leaves the exact application active and does not replay or run the denial probe',async t=>{
  const f=fixture(t,2,{revokeFault:'BEFORE'});
  await assert.rejects(f.perform(),{code:'SERVICE_REVOCATION_UNCONFIRMED'});
  assert.equal(f.app.status,'ACTIVE');
  assert.deepEqual(f.counts(),[3,4]);
  assert.deepEqual(f.revocationTraffic(),[1,1]);
});

test('altered page rows stop the run and revoke the new grant; original requests cannot cross batches',async t=>{
  const f=fixture(t);f.badRows();await assert.rejects(f.perform(),/原批次/);
  assert.equal(f.app.status,'REVOKED');assert.deepEqual(f.counts(),[3,2]);
  const sourceBinding={taskId:f.source.taskId,releaseId:f.source.releaseId,packageDigest:f.source.packageDigest,sourceReleaseRunId:f.batchId};
  const body={sourceBinding,applicationId:f.app.id,dapiVersionId:uuid(),xapiVersionId:uuid()},requestId=await invitedConsumptionRequestId(body);
  assert.equal(await invitedConsumptionRequestId(body),requestId);
  assert.notEqual(await invitedConsumptionRequestId({...body,applicationId:uuid()}),requestId);
  assert.deepEqual(invitedConsumptionRequests([{...body,requestId}],f.source,f.batchId),[{...body,requestId}]);
  assert.throws(()=>invitedConsumptionRequests([{...body,requestId}],f.source,uuid()));
  assert.throws(()=>checkedConsumerPage({}, {},1,invitedPagePlan(2)));
});

for(const count of [1,3,100])test('the original signed '+count+' rows require at most two complete pages per interface',async t=>{
  const f=fixture(t,count);
  assert.equal((await f.perform()).length,count);
  assert.deepEqual(f.counts(),[3,count===1?3:5]);
});
test('row counts outside the signed query limit cannot issue a pagination grant',async t=>{
  const f=fixture(t,101);await assert.rejects(f.perform(),/1–100/);
  assert.deepEqual(f.counts(),[0,0]);
});

function preparationFixture(t,{loseTest=false,losePublish=false,testError,alterTest,afterTest,reviewedFund=false}={}){
  const f=fixture(t,2,{fund:reviewedFund}),drafts=[],tests=new Map(),creates=[],testRequests=[],publishes=[];
  if(reviewedFund){
    drafts.push(...f.services.map(service=>({...service,authorizedPilotId:f.scope.pilotId})));
    const composition=drafts[2];
    composition.status='DRAFT';composition.publishedVersion=undefined;
    f.scope.plan.reviewedFundDraft={planId:uuid(),proposalHash:'9'.repeat(64),serviceId:composition.id,
      versionId:composition.currentVersion.id,configHash:composition.currentVersion.configHash};
  }
  const api=async(path,body,options)=>{
    if(path.includes('/sources?')||path.endsWith('/applications'))return f.api(path,body,options);
    const [,resource,id,action]=path.split('/').slice(1),kind=resource==='dapis'?'DAPI':'XAPI';
    if(body===undefined)return id?drafts.find(s=>s.id===id):drafts.filter(s=>s.serviceType===kind);
    if(!id){
      const src=f.services.find(s=>s.slug===body.slug);
      assert.ok(src);assert.ok(!drafts.some(s=>s.id===src.id));
      const draft={...src,status:'DRAFT',publishedVersion:undefined};
      drafts.push(draft);creates.push(options.idempotencyKey);return draft;
    }
    const draft=drafts.find(s=>s.id===id);assert.ok(draft);
    const version=draft.currentVersion;
    const binding={pilotId:f.scope.pilotId,startsAt:f.scope.startsAt,expiresAt:f.scope.expiresAt,
      sourceReleaseRunId:f.batchId,versionId:version.id,configHash:version.configHash};
    if(action==='test'){
      assert.deepEqual(body,{preparation:binding});testRequests.push(id);
      if(testError)throw Object.assign(Error('saved preparation test did not pass'),{code:testError});
      const replayed=tests.has(id);
      if(!replayed)tests.set(id,{id:uuid(),status:'PASSED',serviceId:id,versionId:version.id,
        configHash:version.configHash,rowCount:2,resultHash:'7'.repeat(64),parameters:{page:1,pageSize:20},durationMs:1});
      if(loseTest){loseTest=false;throw Error('Test response unavailable');}
      afterTest?.();
      return {test:alterTest?alterTest(tests.get(id)):tests.get(id),replayed};
    }
    assert.equal(action,'publish');const test=tests.get(id);
    assert.deepEqual(body,{configHash:version.configHash,preparation:binding,testId:test.id});
    draft.status='PUBLISHED';draft.currentVersionId=version.id;draft.publishedVersionId=version.id;
    draft.endpoint='/api/v2/open/'+resource+'/'+draft.slug;
    draft.publishedVersion={...version,serviceId:id,serviceType:kind,status:'PUBLISHED',testId:test.id,publishedAt:new Date().toISOString()};
    publishes.push(id);
    if(losePublish){losePublish=false;throw Error('Publish response unavailable');}
    return {service:draft,version:draft.publishedVersion,test};
  };
  return {...f,drafts,tests,creates,testRequests,publishes,prepare:(guard=()=>{},progress)=>
    prepareInvitedServices(api,f.scope,f.source,f.batchId,guard,progress)};
}

test('resumed preparation tests only the pinned versions and publishes using their original test receipts',async t=>{
  const f=preparationFixture(t,{loseTest:true}),progress=[];
  await assert.rejects(f.prepare(undefined,msg=>progress.push(msg)),/Test response unavailable/);
  assert.equal(f.publishes.length,0);
  await f.prepare(undefined,msg=>progress.push(msg));await f.prepare();
  assert.equal(new Set(f.creates).size,3);
  assert.deepEqual(f.testRequests,[f.drafts[0].id,...f.drafts.map(s=>s.id)]);
  assert.equal(f.tests.size,3);assert.deepEqual(f.publishes,f.drafts.map(s=>s.id));
  assert.ok(progress.some(m=>m.includes('2/3')&&m.includes(f.scope.plan.xapi.name)));
  assert.equal(f.counts()[0],0);
});

test('resuming a lost publish acknowledgement skips the already published version',async t=>{
  const f=preparationFixture(t,{losePublish:true});
  await assert.rejects(f.prepare(),/Publish response unavailable/);
  await f.prepare();
  assert.equal(f.tests.size,3);assert.equal(f.testRequests.length,3);assert.equal(f.publishes.length,3);
});

for (const state of ['SERVICE_PREPARATION_TEST_FAILED','SERVICE_PREPARATION_TEST_UNCONFIRMED']) {
  test('preparation stops at the original draft with '+state,async t=>{
    const f=preparationFixture(t,{testError:state});
    await assert.rejects(f.prepare(),error=>error.code===state&&error.message.includes(f.drafts[0].currentVersion.id.slice(0,8)));
    assert.equal(f.creates.length,1);assert.equal(f.testRequests.length,1);assert.equal(f.publishes.length,0);
  });
}
test('a stale test response stops publication of the pending version',async t=>{
  const wrong=preparationFixture(t,{alterTest:test=>({...test,versionId:uuid()})});
  await assert.rejects(wrong.prepare());assert.equal(wrong.publishes.length,0);
});
test('changing the window after the test stops publication of the pending version',async t=>{
  let open=true;
  const closed=preparationFixture(t,{afterTest:()=>{open=false;}});
  await assert.rejects(closed.prepare(()=>{if(!open)throw Error('changed window');}),/changed window/);
  assert.equal(closed.publishes.length,0);
});

test('a reviewed fund plan only prepares the original composition against its two published child versions',async t=>{
  const f=preparationFixture(t,{reviewedFund:true});
  await f.prepare();
  assert.deepEqual(f.testRequests,[f.drafts[2].id]);assert.deepEqual(f.publishes,[f.drafts[2].id]);
  assert.equal(f.creates.length,0);
});

for(const mismatch of ['version','digest','child']){
  test('a fund review with a changed '+mismatch+' stops before any writes',async t=>{
    const f=preparationFixture(t,{reviewedFund:true});
    if(mismatch==='version')f.scope.plan.reviewedFundDraft.versionId=uuid();
    if(mismatch==='digest')f.scope.plan.reviewedFundDraft.configHash='8'.repeat(64);
    if(mismatch==='child')f.drafts[0].publishedVersion={...f.drafts[0].currentVersion,configHash:'8'.repeat(64)};
    await assert.rejects(f.prepare());
    assert.deepEqual([f.creates.length,f.testRequests.length,f.publishes.length],[0,0,0]);
  });
}

test('issued applications show only allowlisted details for the selected service set',()=>{
  const serviceId=uuid(),applicationId=uuid(),now=new Date().toISOString();
  const app={applicationId,name:'历史测试应用',serviceIds:[serviceId],status:'REVOKED',expiresAt:now,createdAt:now,revokedAt:now,
    tokenPrefix:'private-field',unrelated:'unknown-field'};
  const safe=checkedInvitedApplications([app],[serviceId],false);
  assert.equal(safe[0].applicationId,applicationId);assert.equal(safe[0].revokedAt,now);
  assert.doesNotMatch(JSON.stringify(safe),/private-field|unknown-field/);
  assert.throws(()=>checkedInvitedApplications([app],[uuid()],false));
});

for(const fault of ['catalog disconnect','catalog app changed','issuance response lost','neighboring window response','idempotent replay']){
  test('pagination cleanup uses only the confirmed original issuance after '+fault,async t=>{
    const f=fixture(t),revoked=[],neighbor=uuid();
    let issued=false;
    const transport=async(path,body,options)=>{
      if(body===undefined&&issued&&path.endsWith('/applications')){
        if(fault==='catalog disconnect')throw Error('Read interrupted');
        if(fault==='catalog app changed')return [{...f.app,id:neighbor}];
      }
      if(path.endsWith('/revoke'))revoked.push(path);
      const response=await f.api(path,body,options);
      if(body!==undefined&&path.endsWith('/applications')){
        issued=true;
        if(fault==='issuance response lost')throw Error('Issuance response unavailable');
        if(fault==='neighboring window response')return {...response,application:{...f.app,id:neighbor,pilotStartsAt:f.app.pilotStartsAt+1}};
        if(fault==='idempotent replay')return {application:f.app,tokenShownOnce:false,token:null};
      }
      return response;
    };
    await assert.rejects(f.perform(transport));
    assert.deepEqual(revoked,['/data-services/applications/'+f.app.id+'/revoke']);
    assert.equal(f.app.status,'REVOKED');
    const recovered=await readInvitedServiceCatalog(f.api,f.scope,f.source,f.batchId);
    assert.equal(recovered.target.application.id,f.app.id);
    await assert.rejects(f.perform());
    assert.deepEqual(f.counts(),[2,0]);
  });
}

test('the first pagination write pins the exact request, release, services, versions and window',async t=>{
  const f=fixture(t),writes=[];
  const transport=async(path,body,options)=>{
    if(path==='/data-services/applications'&&body){
      const requestId=options.idempotencyKey;
      const [dapi,,xapi]=f.services;
      const fingerprint=await reportEvidenceDigest({requestId,pilotId:f.scope.pilotId,startsAt:f.scope.startsAt,expiresAt:f.scope.expiresAt,
        sourceBinding:{taskId:f.source.taskId,releaseId:f.source.releaseId,packageDigest:f.source.packageDigest,sourceReleaseRunId:f.batchId},
        dapiServiceId:dapi.id,dapiVersionId:dapi.publishedVersion.id,xapiServiceId:xapi.id,xapiVersionId:xapi.publishedVersion.id});
      assert.deepEqual(body,{name:f.scope.plan.applicationName,serviceIds:[dapi.id,xapi.id],pagesGrantDigest:fingerprint});
      writes.push(fingerprint);
    }
    return f.api(path,body,options);
  };
  let saved;await f.perform(transport,(_requestId,fingerprint)=>{saved=fingerprint;});
  assert.deepEqual(writes,[saved]);
});

for(const fault of ['no POST','wrong application','wrong version','catalog conflict','unconfirmed','window closed']){
  test('an unresolved pagination issuance does not revoke or retry after '+fault,async t=>{
    const f=fixture(t),writes=[],queries=[];let posted=false;
    const transport=async(path,body,options)=>{
      if(body!==undefined){
        writes.push(path);
        if(path==='/data-services/applications'){
          posted=true;
          if(fault!=='no POST')await f.api(path,body,options);
          throw Error('unconfirmed issuance response');
        }
      }
      if(path.includes('/applications/requests/')){
        queries.push(path);
        if(fault==='unconfirmed'||fault==='window closed')
          throw Object.assign(Error('receipt unavailable'),{status:fault==='window closed'?403:503});
        const receipt=await f.api(path,body,options);
        if(fault==='wrong application')return {...receipt,applicationId:uuid()};
        if(fault==='wrong version')return {...receipt,xapiVersionId:uuid()};
        return receipt;
      }
      if(posted&&path==='/data-services/applications'&&body===undefined&&fault==='catalog conflict')return [];
      return f.api(path,body,options);
    };
    await assert.rejects(f.perform(transport));
    assert.deepEqual(writes,['/data-services/applications']);assert.equal(queries.length,1);
    assert.deepEqual(f.counts(),[fault==='no POST'?0:1,0]);
  });
}
test('standalone issuance preserves its identity and active grant after its response is lost', async t=>{
  const f=fixture(t),actions=[];
  const transport=async(path,body,options)=>{
    if(body!==undefined){
      actions.push([path,options?.idempotencyKey]);
      if(path==='/data-services/applications')assert.equal(Object.hasOwn(body,'pagesGrantDigest'),false);
    }
    const response=await f.api(path,body,options);
    if(body&&path==='/data-services/applications')throw Error('single grant response interrupted');
    return response;
  };
  await assert.rejects(issueInvitedApplication(transport,f.scope,f.source,f.batchId,()=>{}));
  assert.deepEqual(actions,[['/data-services/applications','invited-'+f.scope.pilotId+'-application']]);
  assert.equal(f.app.status,'ACTIVE');assert.deepEqual(f.counts(),[1,0]);
});

for (const recovery of ['same original','late grant','changed fingerprint','unrelated 404','lost original fingerprint']){
 test('explicit missing grant recovery: '+recovery,async t=>{
  const f=fixture(t),writes=[],queries=[];let original;
  const marker=(requestId,fingerprint)=>{original={requestId,fingerprint};};
  const notDelivered=async(path,body,options)=>{
    if(path==='/data-services/applications'&&body){
      assert.equal(body.pagesGrantDigest,original.fingerprint);
      assert.equal(options.idempotencyKey,original.requestId);
      throw Error('dropped before send');
    }
    return f.api(path,body,options);
  };
  await assert.rejects(f.perform(notDelivered,marker),/尚未找到此编号/);
  assert.match(original.requestId,/^invited-pages-[a-f0-9-]{36}$/);
  assert.match(original.fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(f.counts(),[0,0]);
  const second=async(path,body,options)=>{
    if(body){
      writes.push({path,key:options?.idempotencyKey});
      if(path==='/data-services/applications')assert.equal(body.pagesGrantDigest,original.fingerprint);
    }
    if(path.includes('/applications/requests/')){
      queries.push(path);
      if(recovery==='unrelated 404')throw Object.assign(Error('route missing'),{status:404});
      if(recovery==='late grant')await f.api('/data-services/applications',{}, {idempotencyKey:original.requestId});
    }
    return f.api(path,body,options);
  };
  const retry={...original};
  if(recovery==='changed fingerprint')retry.fingerprint='0'.repeat(64);
  if(recovery==='lost original fingerprint')retry.fingerprint=undefined;
  const run=f.perform(second,(requestId,fingerprint)=>{assert.deepEqual({requestId,fingerprint},original);},retry);
  if(recovery==='same original'){
    assert.equal((await run).length,2);
    assert.deepEqual(writes.map(r=>r.path),['/data-services/applications','/data-services/agent/consumption-jobs','/data-services/applications/'+f.app.id+'/revoke']);
    assert.equal(writes[0].key,original.requestId);assert.equal(f.app.status,'REVOKED');
  }else{
    await assert.rejects(run);assert.deepEqual(writes,[]);
    if(recovery==='late grant')assert.equal(f.app.status,'ACTIVE');
  }
  assert.equal(queries.length,['same original','late grant','unrelated 404'].includes(recovery)?1:0);
 });
}
