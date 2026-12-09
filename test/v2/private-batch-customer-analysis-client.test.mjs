import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import {checkedPrivateBatchReport} from '../../src/v2/private-batch-report-client.mjs';
import {privateBatchCustomerAnalysisPath} from '../../src/v2/private-batch-report-request.mjs';
import {checkedPrivateBatchCustomerAnalysis,readPrivateBatchCustomerAnalysis} from '../../src/v2/private-batch-customer-analysis-client.mjs';

async function signed(fields) {
  const {digest,...body}=fields;
  return {...body,digest:await reportEvidenceDigest(body)};
}

async function fixture() {
  const source={kind:'AGENT',taskId:randomUUID(),releaseId:randomUUID(),batchId:randomUUID(),
    revisionId:randomUUID(),runId:randomUUID(),packageDigest:'a'.repeat(64)};
  const context={id:'cash-change',name:'现金变更',definition:'虚构客户持仓与可用现金'};
  const provenance={publicationReviewDigest:'b'.repeat(64),codeDigest:'c'.repeat(64),monitorEventId:randomUUID(),
    observedAt:'2026-09-11T00:00:00Z',businessDate:'2026-09-10',snapshotId:'release-run:'+source.batchId,
    snapshotDigest:'d'.repeat(64),rowCount:2};
  const metrics=[
    ['total_assets','总资产','total_assets','3250.00'],
    ['holding_value','持仓市值','holding_market_value','2250.00'],
    ['available_cash','可用现金','available_cash','1000.00'],
  ].map(([id,title,field,value])=>({id,title,field,value,type:'KPI',aggregation:'SUM',evaluatedCount:2}));
  const summary=await checkedPrivateBatchReport(await signed({protocol:'shuduo-private-batch-summary/v1',
    scope:'PRIVATE_CLOUD_TEST',source,context,provenance,metrics,reportReview:'NOT_INCLUDED'}),{source});
  const customers=[
    {customerKey:'1'.repeat(64),clientLabel:'CLI***001',totalAssets:'2300.00',holdingMarketValue:'1500.00',
      availableCash:'800.00',securityCount:2,nullMarketValueCount:0,
      assetClasses:[{label:'股票',marketValue:'1000.00',ratio:'0.666667'},{label:'债券',marketValue:'500.00',ratio:'0.333333'}],
      industries:[{label:'金融',marketValue:'1000.00',ratio:'0.666667'},{label:'公共事业',marketValue:'500.00',ratio:'0.333333'}]},
    {customerKey:'2'.repeat(64),clientLabel:'CLI***002',totalAssets:'950.00',holdingMarketValue:'750.00',
      availableCash:'200.00',securityCount:1,nullMarketValueCount:0,
      assetClasses:[{label:'股票',marketValue:'750.00',ratio:'1.000000'}],
      industries:[{label:'金融',marketValue:'750.00',ratio:'1.000000'}]},
  ];
  const analysis=await signed({protocol:'shuduo-private-batch-customer-analysis/v1',scope:'PRIVATE_CLOUD_TEST',
    source,context,provenance:{...provenance,fixturesSha256:'e'.repeat(64)},summaryDigest:summary.digest,customers});
  return {summary,analysis};
}

test('one scoped GET returns masked customers and distributions bound to the original batch summary',async()=>{
  const {summary,analysis}=await fixture(),requests=[];
  assert.deepEqual(await readPrivateBatchCustomerAnalysis({request:async(...args)=>{
    requests.push(args);return analysis;
  }},summary),analysis);
  assert.deepEqual(requests,[[privateBatchCustomerAnalysisPath(summary.source)]]);
});

test('a different publication, snapshot, aggregate amount, customer identity or distribution cannot render as verified',async()=>{
  const {summary,analysis}=await fixture();
  for (const change of [
    v=>{v.source.batchId=randomUUID();},
    v=>{v.provenance.businessDate='2026-09-09';},
    v=>{v.provenance.snapshotDigest='0'.repeat(64);},
    v=>{v.context.id='stock-cash-t1';},
    v=>{v.summaryDigest='0'.repeat(64);},
    v=>{delete v.provenance.fixturesSha256;},
    v=>{v.customers.pop();},
    v=>{v.customers[0].clientLabel='CLIENT-001';},
    v=>{v.customers[0].customerKey=v.customers[1].customerKey;},
    v=>{v.customers[0].totalAssets='1800.00';v.customers[0].availableCash='300.00';},
    v=>{v.customers[0].assetClasses[0].ratio='1.000000';},
    v=>{v.customers[0].industries[1].marketValue='550.00';},
    v=>{v.customers[0].positions=[];},
  ]){
    const changed=structuredClone(analysis);
    change(changed);
    await assert.rejects(checkedPrivateBatchCustomerAnalysis(await signed(changed),summary));
  }
  await assert.rejects(checkedPrivateBatchCustomerAnalysis({...analysis,digest:'0'.repeat(64)},summary));
});
