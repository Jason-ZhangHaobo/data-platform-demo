import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {parseCsv} from '../../src/v2/ingestion.mjs';
import {privateBatchCustomerCsv} from '../../src/v2/customer-analysis-csv.mjs';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import {checkedPrivateBatchReport} from '../../src/v2/private-batch-report-client.mjs';
import {privateBatchCustomerAnalysisPath} from '../../src/v2/private-batch-report-request.mjs';
import {checkedPrivateBatchCustomerAnalysis,readPrivateBatchCustomerAnalysis} from '../../src/v2/private-batch-customer-analysis-client.mjs';

async function signed(fields) {
  const {digest,...body}=fields;
  return {...body,digest:await reportEvidenceDigest(body)};
}

async function fixture(configure=()=>{}) {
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
  configure({context,metrics,customers});
  const summary=await checkedPrivateBatchReport(await signed({protocol:'shuduo-private-batch-summary/v1',
    scope:'PRIVATE_CLOUD_TEST',source,context,provenance,metrics,reportReview:'NOT_INCLUDED'}),{source});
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

function readExportRows(file) {
  const pos=file.content.indexOf('\n');
  assert.equal(file.content.slice(0,pos).replace(/^\uFEFF/,''),'客户,业务日,项目,分类,数值,单位,持仓市值占比,口径或来源');
  // The ingestion parser accepts machine headers. It also checks field counts and CSV quoting.
  return parseCsv('client,date,metric,category,value,unit,share,note'+file.content.slice(pos)).rows;
}

test('the exported customer has independent cash, distinct securities and holding-based percentages from the selected batch',async()=>{
  const {summary,analysis}=await fixture(({customers})=>{
    customers[1].clientLabel=customers[0].clientLabel;
    customers[0].industries[0].label='+分类,"甲"';
  });
  const verified=await checkedPrivateBatchCustomerAnalysis(analysis,summary);
  const [a,b]=verified.customers;
  const first=privateBatchCustomerCsv(verified,a.customerKey,verified.digest);
  const second=privateBatchCustomerCsv(verified,b.customerKey,verified.digest);
  const rows=readExportRows(first);
  assert.ok(rows.every(row=>row.client==='CLI***001（1）'&&row.date==='2026-09-10'));
  assert.deepEqual(rows.filter(row=>row.metric!=='来源').map(row=>[row.metric,row.category??'',row.value,row.share??'']),[
    ['客户总资产','','2300.00',''],['持仓市值','','1500.00',''],['可用现金','','800.00',''],['证券数量','','2',''],
    ['资产类别分布','股票','1000.00','66.6667%'],['资产类别分布','债券','500.00','33.3333%'],
    ['行业分布',`'+分类,"甲"`,'1000.00','66.6667%'],['行业分布','公共事业','500.00','33.3333%'],
  ]);
  assert.ok(rows.filter(row=>row.share).every(row=>row.note.includes('持仓市值')));
  assert.deepEqual(Object.fromEntries(rows.filter(row=>row.metric==='来源').map(row=>[row.category,row.value])),{
    '发布批次':verified.source.batchId,'发布版本':verified.source.releaseId,'代码版本':verified.source.revisionId,
    '交付包摘要':verified.source.packageDigest,'服务快照摘要':verified.provenance.snapshotDigest,'冻结输入摘要':verified.provenance.fixturesSha256,
  });
  const other=readExportRows(second);
  assert.ok(other.every(row=>row.client==='CLI***001（2）'));
  assert.deepEqual(other.filter(row=>row.metric!=='来源').map(row=>row.value),['950.00','750.00','200.00','1','750.00','750.00']);
  assert.notEqual(first.name,second.name);
  for(const file of [first,second]) {
    assert.ok(!file.content.includes(a.customerKey)&&!file.content.includes(b.customerKey));
    assert.doesNotMatch(file.content,/CLIENT-|SEC-DEMO-|ADVISOR-DEMO-/);
  }
  assert.throws(()=>privateBatchCustomerCsv(verified,'f'.repeat(64),verified.digest));
  const another=await fixture();
  assert.throws(()=>privateBatchCustomerCsv(verified,a.customerKey,another.analysis.digest));
});

test('the stock-and-cash export labels the agreed scope and the cash-only denominator stays undefined',async()=>{
  const {summary,analysis}=await fixture(({context,metrics,customers:[a,b]})=>{
    Object.assign(context,{id:'stock-cash-cash-only-client',name:'股票与现金',definition:'股票持仓与可用现金'});
    Object.assign(a,{totalAssets:'1800.00',holdingMarketValue:'1000.00',securityCount:1,
      assetClasses:[{label:'股票',marketValue:'1000.00',ratio:'1.000000'}],
      industries:[{label:'金融',marketValue:'1000.00',ratio:'1.000000'}]});
    const empty=[{label:'未持仓',marketValue:'0.00',ratio:'0.000000'}];
    Object.assign(b,{totalAssets:'-0.25',availableCash:'-0.25',holdingMarketValue:'0.00',securityCount:0,assetClasses:empty,industries:empty});
    ['1799.75','1000.00','799.75'].forEach((value,i)=>{metrics[i].value=value;});
  });
  const verified=await checkedPrivateBatchCustomerAnalysis(analysis,summary);
  const [a,b]=verified.customers;
  const stock=readExportRows(privateBatchCustomerCsv(verified,a.customerKey,verified.digest));
  assert.deepEqual(stock.filter(row=>row.metric!=='来源').map(row=>[row.metric,row.value,row.share??'']),[
    ['口径内资产合计','1800.00',''],['股票持仓市值','1000.00',''],['可用现金','800.00',''],['证券数量','1',''],
    ['资产类别分布','1000.00','100%'],['行业分布','1000.00','100%'],
  ]);
  assert.ok(stock.filter(row=>row.share).every(row=>row.note.includes('股票持仓市值')));
  const cash=readExportRows(privateBatchCustomerCsv(verified,b.customerKey,verified.digest));
  assert.equal(cash.find(row=>row.metric==='口径内资产合计').value,'-0.25');
  assert.deepEqual(cash.filter(row=>row.metric.endsWith('分布')).map(row=>[row.category,row.value,row.share]),[
    ['未持仓','0.00','不适用'],['未持仓','0.00','不适用'],
  ]);
});

test('zero market value retains the actual classification and the count of securities in the file',async()=>{
  const {summary,analysis}=await fixture(({metrics,customers:[a]})=>{
    Object.assign(a,{totalAssets:'800.00',holdingMarketValue:'0.00',securityCount:1,nullMarketValueCount:1,
      assetClasses:[{label:'股票',marketValue:'0.00',ratio:'0.000000'}],
      industries:[{label:'未分类',marketValue:'0.00',ratio:'0.000000'}]});
    ['1750.00','750.00','1000.00'].forEach((value,i)=>{metrics[i].value=value;});
  });
  const verified=await checkedPrivateBatchCustomerAnalysis(analysis,summary);
  const rows=readExportRows(privateBatchCustomerCsv(verified,verified.customers[0].customerKey,verified.digest));
  assert.deepEqual(rows.filter(row=>row.metric.endsWith('分布')).map(row=>[row.category,row.value,row.share]),[
    ['股票','0.00','不适用'],['未分类','0.00','不适用'],
  ]);
  assert.equal(rows.find(row=>row.metric==='证券数量').value,'1');
  assert.equal(rows.find(row=>row.metric==='空市值持仓').value,'1');
});
