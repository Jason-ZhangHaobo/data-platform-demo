import{checkedPublishedReportReceipt}from'../../src/v2/published-report-client.mjs';
import test from'node:test';import assert from'node:assert/strict';import{randomUUID}from'node:crypto';
import{distributionPublicationFixture}from'./fixtures/distribution-publication.mjs';import{PROJECT}from'../../src/v2/server.mjs';
import{boundPublishedReports}from'../../web/src/published-report-read.ts';import{resolvePublishedReportSource}from'../../src/v2/published-report-source.mjs';import{publishedReportPlanningContext,validatePublishedReportPlan}from'../../src/v2/published-report-plan.mjs';
import { V2Client } from '../../src/v2/client.mjs';
import { checkedDistributionReportLineage, downloadDistributionReportLineage } from '../../src/v2/distribution-report-lineage-client.mjs';
import { reportEvidenceDigest } from '../../src/v2/report-provenance-client.mjs';
async function setup(t,contextId='holdings-asset-class-t1'){
 const f=await distributionPublicationFixture(t),p=await f.packageSource(contextId,'local-engineer'),{release}=await f.publish(p);await f.runNext(release.id);await f.runNext(release.id);const batch=f.store.list('release_run',PROJECT).find(r=>r.releaseId===release.id),source={kind:'AGENT',taskId:p.agent.id,releaseId:release.id,packageDigest:p.pkg.digest,revisionId:p.revision.id,runId:p.run.id,batchId:batch.id};return{...f,p,release,batch,source};
}
test('published distribution creates actual partitioned reports, recovers the same request and exports masked exact values without cross-customer ratios',async t=>{
 const f=await setup(t),key=randomUUID(),before=f.calls(),body={name:'虚构客户持仓分布分析',source:f.source},created=await f.call('/reports/published',body,key);assert.equal(created.status,200,JSON.stringify(created.body));assert.equal(created.body.status,'SUCCEEDED',JSON.stringify(created.body));assert.equal(created.body.widgetCount,3);assert.equal(created.body.outputContractId,'securities-holdings-asset-class-distribution-v1');
 assert.equal(checkedPublishedReportReceipt(created.body).id,created.body.id);assert.throws(()=>checkedPublishedReportReceipt({...created.body,outputContractId:'unknown'}));assert.throws(()=>checkedPublishedReportReceipt({...created.body,widgetCount:1}));
 assert.equal((await f.call('/reports/published',body,key)).body.id,created.body.id);assert.equal((await f.call('/reports/published/requests/'+key)).body.reportRunId,created.body.reportRunId);
 const overview=(await f.call('/reports/overview')).body,source={...f.source,batchIds:[f.batch.id]};delete source.batchId;const results=boundPublishedReports(overview,source);assert.equal(results.length,1);assert.equal(results[0].widgets.length,3);const money=results[0].widgets.find(w=>w.field==='holding_market_value'),ratio=results[0].widgets.find(w=>w.field==='market_value_ratio');
 assert.equal(new Set(money.series.map(s=>s.partitionKey)).size,2);assert.equal(money.series.length,3);assert.equal(ratio.series.filter(s=>s.clientLabel==='CLI***001').length,2);assert.deepEqual(ratio.series.filter(s=>s.clientLabel==='CLI***001').map(s=>s.value).sort(),['0.333333','0.666667']);assert.equal(JSON.stringify(money).includes('CLIENT-001'),false);
 const exported=(await f.call('/reports/'+created.body.reportId+'/export')).body;assert(exported.content.includes('0.666667'));assert(!exported.content.includes('CLIENT-001'));assert(exported.content.includes('customer_slice'));assert.equal(f.calls(),before);
 const resolved=resolvePublishedReportSource({store:f.store,project:PROJECT,source:f.source,actorId:'local-engineer'}),context=publishedReportPlanningContext(resolved),plan=validatePublishedReportPlan({kind:'PUBLISHED_REPORT',name:'分布方案',metricIds:['asset_class_distribution','distribution_ratio']},context);assert.equal(plan.widgets.length,2);assert(!JSON.stringify(context).includes('CLIENT-001'));assert.throws(()=>validatePublishedReportPlan({kind:'PUBLISHED_REPORT',name:'错误资产',metricIds:['total_assets']},context));
 assert.throws(()=>resolvePublishedReportSource({store:f.store,project:PROJECT,source:f.source,actorId:'other-actor'}),e=>e.status===403);
});
test('industry zero/unclassified reports preserve zero values and never invent global counts, cash or another source',async t=>{
 const f=await setup(t,'holdings-industry-unclassified-zero'),created=await f.call('/reports/published',{name:'零值行业分类',source:f.source});assert.equal(created.body.status,'SUCCEEDED',JSON.stringify(created.body));
 const run=f.store.get('report_run',created.body.reportRunId,PROJECT);assert(run.widgets.every(w=>w.aggregation==='VALUE'&&w.dimension==='industry'));assert(run.widgets.find(w=>w.field==='market_value_ratio').series.some(s=>s.value==='0.000000'));assert.equal(run.fullLifecycleE2E,false);assert.equal(run.sourceEvidence.agentIndependentE2E,false);
 const count=f.store.list('report',PROJECT).length,bad=await f.call('/reports/published',{name:'错误指标',source:f.source,metricIds:['total_assets']});assert.equal(bad.status,422);assert.equal(f.store.list('report',PROJECT).length,count);
 const other=await f.call('/reports/published',{name:'错批次',source:{...f.source,batchId:randomUUID()}});assert(other.status>=400);assert.equal(f.store.list('report',PROJECT).length,count);
});

test('original distribution report resumes after a lost snapshot checkpoint and corruption cannot produce another successful run',async t=>{
 let lost=false;const f=await distributionPublicationFixture(t,{publishedReportAfterStep:(step)=>{if(step==='snapshot'&&!lost){lost=true;throw Error('synthetic checkpoint response lost')}}}),p=await f.packageSource('holdings-asset-class-t1','local-engineer'),{release}=await f.publish(p);await f.runNext(release.id);await f.runNext(release.id);
 const batch=f.store.list('release_run',PROJECT).find(r=>r.releaseId===release.id),source={kind:'AGENT',taskId:p.agent.id,releaseId:release.id,packageDigest:p.pkg.digest,revisionId:p.revision.id,runId:p.run.id,batchId:batch.id},key=randomUUID(),first=await f.call('/reports/published',{name:'恢复原分布报表',source},key);assert.equal(first.body.status,'PARTIAL');assert.equal(f.store.list('report_dataset',PROJECT).length,1);assert.equal(f.store.list('report_snapshot',PROJECT).length,1);
 const done=await f.call('/reports/published/'+first.body.id+'/advance',{});assert.equal(done.body.status,'SUCCEEDED');assert.equal((await f.call('/reports/published/requests/'+key)).body.id,first.body.id);assert.equal(f.store.list('report_dataset',PROJECT).length,1);assert.equal(f.store.list('report_snapshot',PROJECT).length,1);assert.equal(f.store.list('report_run',PROJECT).length,1);
 const meta=f.store.get('report_snapshot',done.body.snapshotId,PROJECT),data=f.app.reportStore.db.prepare('SELECT rows_json FROM report_snapshots WHERE id=?').get(meta.dataSnapshotId);f.app.reportStore.db.prepare('UPDATE report_snapshots SET rows_json=? WHERE id=?').run('[]',meta.dataSnapshotId);
 assert.equal((await f.call('/reports/'+done.body.reportId+'/run',{})).status,409);assert.equal(f.store.list('report_run',PROJECT).length,1);f.app.reportStore.db.prepare('UPDATE report_snapshots SET rows_json=? WHERE id=?').run(data.rows_json,meta.dataSnapshotId);
 const v=f.store.get('report_version',done.body.reportVersionId,PROJECT);f.store.update('report_version',v.id,PROJECT,{outputContractId:undefined});assert.equal((await f.call('/reports/'+done.body.reportId+'/run',{})).status,409);assert.equal(f.calls(),2);
});

test('both distribution families retain registered values across all ten frozen cases',async t=>{
 const {distributionMetadataForContext}=await import('../../src/v2/output-contract-metadata.mjs');
 for(const contextId of [...distributionMetadataForContext('holdings-asset-class-t1').contextIds,...distributionMetadataForContext('holdings-industry-t1').contextIds])await t.test(contextId,async sub=>{
  const f=await setup(sub,contextId),created=await f.call('/reports/published',{name:'合成分布全场景',source:f.source});assert.equal(created.body.status,'SUCCEEDED',JSON.stringify(created.body));const run=f.store.get('report_run',created.body.reportRunId,PROJECT);assert.equal(run.distributionValidation.passed,true);assert.equal(run.widgets[0].series.length,f.p.run.rows.length);assert.equal(run.widgets.find(w=>w.field==='market_value_ratio').series.some(s=>s.zeroDenominator),f.p.run.rows.some(r=>r.market_value_ratio==='0.000000'&&r.holding_market_value==='0.00'));
  const overview=(await f.call('/reports/overview')).body,source={...f.source,batchIds:[f.batch.id]};delete source.batchId;assert.equal(boundPublishedReports(overview,source).length,1);
  const bad=structuredClone(overview);bad.reports[0].runs[0].widgets[0].series[0].partitionKey='bad';assert.throws(()=>boundPublishedReports(bad,source));
  const grain=structuredClone(overview);grain.datasets[0].snapshots[0].fields=['asset_class','holding_market_value'];assert.throws(()=>boundPublishedReports(grain,source));assert.equal(f.calls(),2);
 });
});

test('classic distribution export pins the selected run and rejects an inconsistent stored result', async t => {
  const f = await setup(t, 'holdings-industry-t1');
  const requestId = randomUUID();
  const {body: report} = await f.call('/reports/published', {name:'行业分布导出核验', source:f.source}, requestId);
  assert.equal(report.status, 'SUCCEEDED');
  const base = '/reports/' + report.reportId;
  const path = base + '/export';
  const pinned = path + '?run_id=' + report.reportRunId;
  const {body: original} = await f.call(pinned);
  assert.equal(original.runId, report.reportRunId);
  assert.equal((await f.call(base + '/run', {}, randomUUID())).status, 201);
  assert.notEqual((await f.call(path)).body.runId, report.reportRunId);
  assert.deepEqual((await f.call(pinned)).body, original);
  assert.equal((await f.call(path + '?run_id=' + randomUUID())).status, 409);
  assert.equal((await f.call(pinned + '&run_id=' + randomUUID())).status, 422);

  const record = f.store.get('report_run', report.reportRunId, PROJECT);
  const widgets = structuredClone(record.widgets);
  widgets[0].series[0].value = '9999.00';
  f.store.update('report_run', record.id, PROJECT, {widgets});
  const inconsistent = await f.call(pinned);
  assert.equal(inconsistent.status, 409);
  assert.equal(inconsistent.body.code, 'REPORT_RUN_CORRUPT');
  assert.equal((await f.call('/reports/published/requests/' + requestId + '/export')).status, 409);
  assert.equal((await f.call(path)).status, 200);

  f.store.update('report_run', record.id, PROJECT, {widgets:record.widgets, outputContractId:undefined});
  const wrongContract = await f.call(pinned);
  assert.equal(wrongContract.status, 409);
  assert.equal(wrongContract.body.code, 'REPORT_RUN_CORRUPT');
  assert.equal(f.calls(), 2);
});

test('distribution lineage binds the original owner, snapshot, report and scheduled batch', async t => {
  const f = await setup(t, 'holdings-industry-t1');
  const requestId = randomUUID();
  const {body: receipt} = await f.call('/reports/published', {name:'行业分布溯源', source:f.source}, requestId);
  assert.equal(receipt.status, 'SUCCEEDED');
  const path = '/reports/published/requests/' + requestId + '/lineage';
  const response = await f.call(path);
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const lineage = await checkedDistributionReportLineage(response.body, {receipt});
  assert.equal(lineage.batch.id, f.batch.id);
  assert.equal(lineage.batch.monitorEvent.type, 'BATCH_SUCCEEDED');
  assert.equal(lineage.report.runId, receipt.reportRunId);
  assert.equal(lineage.release.engineClassification, 'TEST_HARNESS');
  assert.doesNotMatch(JSON.stringify(lineage), /CLIENT-|position_id|rows_json/);

  const baseUrl = 'http://127.0.0.1:' + f.app.server.address().port + '/api/v2';
  const client = new V2Client({baseUrl});
  const attachment = await downloadDistributionReportLineage(client, {requestId, downloadDigest:lineage.digest});
  assert.deepEqual(JSON.parse(attachment.bytes), lineage);
  assert.equal((await f.call(path + '?download_digest=' + '0'.repeat(64))).status, 409);
  await assert.rejects(checkedDistributionReportLineage({...lineage, digest:'0'.repeat(64)}, {receipt}));
  const {digest, ...changed} = structuredClone(lineage);
  changed.report.resultHash = '0'.repeat(64);
  const rehashed = {...changed, digest:await reportEvidenceDigest(changed)};
  await assert.rejects(checkedDistributionReportLineage(rehashed, {digest}));
  await assert.rejects(checkedDistributionReportLineage(rehashed, {receipt}));

  const account={email:'distribution-reader@example.invalid',password:'SyntheticDistributionReader!2026',displayName:'虚构其他工程师'};
  f.app.auth.bootstrapAdmin(account);
  const login=f.app.auth.sessionResponse(f.app.auth.login(account), false);
  const cookie=login.cookies.map(line=>line.split(';',1)[0]).join('; ');
  for (const suffix of ['', '?download_digest=' + digest]) {
    assert.equal((await fetch(baseUrl + path + suffix, {headers:{cookie}})).status, 404);
    assert.equal((await fetch(baseUrl + path + suffix, {headers:{Authorization:'Bearer sz_local_' + 'a'.repeat(32)}})).status, 403);
  }
  f.store.update('monitor_event', lineage.batch.monitorEvent.id, PROJECT, {schedulerTriggered:false});
  assert.equal((await f.call(path)).status, 409);
  assert.equal((await f.call(path + '?download_digest=' + digest)).status, 409);
  assert.equal(f.store.list('report_run', PROJECT).length, 1);
  assert.equal(f.calls(), 2);
});

test('stopping a distribution release preserves original lineage and closes DAPI and XAPI reads', async t => {
  const f = await setup(t, 'holdings-industry-t1');
  const requestId = randomUUID();
  const input = {name:'虚构停用前报表', source:f.source};
  const {body: receipt} = await f.call('/reports/published', input, requestId);
  assert.equal(receipt.status, 'SUCCEEDED');
  const path = '/reports/published/requests/' + requestId + '/lineage';
  const first = await f.call(path);
  assert.equal(first.status, 200);
  const lineage = await checkedDistributionReportLineage(first.body, {receipt});

  const manager = f.app.dataServices;
  const values = manager.createDapi({name:'虚构分布金额', slug:'stop-distribution-values',
    sourceReleaseRunId:f.batch.id, fields:['holding_market_value']});
  const ratios = manager.createDapi({name:'虚构分布比例', slug:'stop-distribution-ratios',
    sourceReleaseRunId:f.batch.id, fields:['market_value_ratio']});
  for (const service of [values, ratios]) {
    await manager.test(service.id);
    manager.publish(service.id);
  }
  const combined = manager.createXapi({name:'虚构分布组合', slug:'stop-distribution-combined',
    steps:[{alias:'values',dapiId:values.id}, {alias:'ratios',dapiId:ratios.id}]});
  await manager.test(combined.id);
  manager.publish(combined.id);
  const {token} = manager.createApplication({name:'虚构停用验收调用方', serviceIds:[values.id, combined.id]});
  const baseUrl = 'http://127.0.0.1:' + f.app.server.address().port + '/api/v2';
  const authorized = {headers:{Authorization:'Bearer ' + token}};
  const endpoints = ['/open/dapis/' + values.slug, '/open/xapis/' + combined.slug];
  for (const endpoint of endpoints) assert.equal((await fetch(baseUrl + endpoint, authorized)).status, 200);

  const engine = manager.executeDapi;
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  manager.executeDapi = async (...args) => { entered.resolve(); await resume.promise; return engine.apply(manager, args); };
  const inFlight = assert.rejects(manager.invoke('DAPI', values.slug, authorized.headers.Authorization),
    error => error.code === 'DISTRIBUTION_RELEASE_UNAVAILABLE');
  await entered.promise;
  try {
    const stopped = await f.call('/releases/' + f.release.id + '/cancel', {packageDigest:f.p.pkg.digest});
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.status, 'CANCELLED');
  } finally {
    resume.resolve();
  }
  await inFlight;
  manager.executeDapi = engine;
  for (const endpoint of endpoints) {
    const stopped = await fetch(baseUrl + endpoint, authorized);
    assert.equal(stopped.status, 409);
    assert.equal((await stopped.json()).code, 'DISTRIBUTION_RELEASE_UNAVAILABLE');
  }
  assert.throws(() => manager.publish(combined.id), error => error.code === 'DISTRIBUTION_RELEASE_UNAVAILABLE');
  assert.equal((await f.call('/reports/published', input, randomUUID())).status, 409);
  assert.deepEqual((await f.call(path)).body, lineage);
  const attachment = await downloadDistributionReportLineage(new V2Client({baseUrl}), {requestId, downloadDigest:lineage.digest});
  assert.deepEqual(JSON.parse(attachment.bytes), lineage);
  assert.equal((await fetch(baseUrl + path, authorized)).status, 403);

  const stop = f.store.list('monitor_event', PROJECT).find(event => event.type === 'RELEASE_CANCELLED');
  f.store.update('monitor_event', stop.id, PROJECT, {packageDigest:'0'.repeat(64)});
  assert.equal((await f.call(path)).status, 409);
  assert.equal((await f.call(path + '?download_digest=' + lineage.digest)).status, 409);
  assert.equal(f.store.list('report_run', PROJECT).length, 1);
  assert.equal(f.calls(), 2);
});
