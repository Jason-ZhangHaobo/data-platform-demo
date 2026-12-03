import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {publishedReportHash} from '../../src/v2/published-report-source.mjs';
import {checkedCustomerAssetAnalysis,readCustomerAssetAnalysis} from '../../src/v2/customer-asset-analysis-client.mjs';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';

function signed(body) {
  const {digest,...fields}=body;
  return {...fields,digest:publishedReportHash(fields)};
}

function fixture() {
  const report={requestId:randomUUID(),reportId:randomUUID(),versionId:randomUUID(),runId:randomUUID(),reportSnapshotId:randomUUID(),resultHash:'a'.repeat(64)};
  const source={taskId:randomUUID(),releaseId:randomUUID(),batchId:randomUUID(),sequence:2,packageDigest:'b'.repeat(64),
    revisionId:randomUUID(),developmentRunId:randomUUID(),sourceType:'SERVER_MYSQL',syncTaskId:randomUUID(),syncRunId:randomUUID(),
    sourceRevisionId:randomUUID(),metadataVersionId:randomUUID(),landingReceiptHash:'c'.repeat(64),landingSnapshotHash:'d'.repeat(64),
    snapshotHash:'e'.repeat(64),businessDate:'2026-09-10',advisorId:'ADVISOR-DEMO-A'};
  const customer={customerKey:'f'.repeat(64),clientLabel:'CLI***001',holdingMarketValue:'3.00',availableCash:'2.00',totalAssets:'5.00',
    securityCount:2,nullMarketValueCount:0,assetClasses:[{label:'股票',marketValue:'2.00',ratio:'0.666667'},
      {label:'基金',marketValue:'1.00',ratio:'0.333333'}],industries:[{label:'金融',marketValue:'3.00',ratio:'1.000000'}]};
  return signed({protocol:'shuduo-customer-asset-analysis/v1',scope:'LOCAL_TEST_ONLY',readOnly:true,report,source,customers:[customer]});
}

test('interfaces read the same original report and reject an unrelated batch or report run', async()=>{
  const receipt=fixture(),{source:s,report:r}=receipt;
  const expected={requestId:r.requestId,reportRunId:r.runId,reportSnapshotId:r.reportSnapshotId,
    source:{kind:'AGENT',taskId:s.taskId,releaseId:s.releaseId,revisionId:s.revisionId,runId:s.developmentRunId,packageDigest:s.packageDigest,batchId:s.batchId}};
  const reads=[];
  const client={request:async (path,opts)=>{assert.equal(opts?.method??'GET','GET');reads.push(path);return receipt;}};
  assert.deepEqual(await readCustomerAssetAnalysis(client,expected),receipt);
  let cli;
  assert.equal(await runV2Cli(['reports','customer-analysis','--request-id',r.requestId],{},
    {client,output:value=>{cli=JSON.parse(value);},error:()=>{}}),0);
  assert.deepEqual(cli,receipt);
  const mcp=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'report_customer_asset_analysis',arguments:{requestId:r.requestId,source:expected.source}}},{client}));
  assert.deepEqual(mcp.result.structuredContent,receipt);
  assert.deepEqual(reads,Array(3).fill('/reports/published/requests/'+r.requestId+'/customer-analysis'));
  await assert.rejects(checkedCustomerAssetAnalysis(receipt,{...expected,reportRunId:randomUUID()}));
  await assert.rejects(checkedCustomerAssetAnalysis(receipt,{...expected,source:{...expected.source,batchId:randomUUID()}}));
});

test('even internally rehashed amounts, ratios and projections must match the declared report rules', async()=>{
  const receipt=fixture(), expected={requestId:receipt.report.requestId};
  for(const mutate of [
    r=>{r.customers[0].totalAssets='7.00';},
    r=>{r.customers[0].assetClasses[0].ratio='0.400000';},
    r=>{r.customers[0].industries[0].marketValue='2.00';},
    r=>{r.customers[0].assetClasses[1].label='股票';},
    r=>{r.customers[0].clientLabel='CLIENT-001';},
    r=>{r.customers[0].securityCode='SEC-DEMO-001';},
    r=>{r.customers.push(r.customers[0]);},
    r=>{r.source.sourceType='LOCAL_CSV';},
  ]){
    const changed=structuredClone(receipt);mutate(changed);
    await assert.rejects(checkedCustomerAssetAnalysis(signed(changed),expected));
  }
  await assert.rejects(checkedCustomerAssetAnalysis({...receipt,digest:'0'.repeat(64)},expected));
});

test('incremental report source evidence and CSV display the confirmed retained rows together', async()=>{
  const { customerAnalysisCsv } = await import('../../web/src/customer-analysis-csv.ts');
  const original = fixture(), expected = {requestId:original.report.requestId};
  const receipt = signed({...original,source:{...original.source,syncMode:'INCREMENTAL_UPSERT',retainedRows:1}});
  const confirmed = await checkedCustomerAssetAnalysis(receipt,expected);
  assert.match(customerAnalysisCsv(confirmed,confirmed.customers[0].customerKey,confirmed.digest).content,
    /MySQL 增量持仓归档（保留 1 行）/);
  for (const source of [{...receipt.source,syncMode:'FULL'}, {...receipt.source,retainedRows:501},
    {...original.source,retainedRows:1}])
    await assert.rejects(checkedCustomerAssetAnalysis(signed({...receipt,source}),expected));
});

test('colliding masked customers export separate numbers and only their own five indicators', async()=>{
  const { customerAnalysisCsv, customerAnalysisLabels } = await import('../../web/src/customer-analysis-csv.ts');
  const receipt = fixture(), first = receipt.customers[0];
  const second = {
    ...first, customerKey:'f'.repeat(8)+'e'.repeat(56), totalAssets:'7.25', holdingMarketValue:'6.25',
    availableCash:'1.00', securityCount:1,
    assetClasses:[{label:'债券',marketValue:'6.25',ratio:'1.000000'}],
    industries:[{label:'公共事业',marketValue:'6.25',ratio:'1.000000'}],
  };
  const verified = await checkedCustomerAssetAnalysis(signed({...receipt,customers:[first,second]}),{
    requestId:receipt.report.requestId,
  });
  const one = customerAnalysisCsv(verified,first.customerKey,verified.digest);
  const two = customerAnalysisCsv(verified,second.customerKey,verified.digest);
  assert.match(one.content,/CLI\*\*\*001（1）,2026-09-10,客户总资产,,5\.00/);
  assert.match(two.content,/CLI\*\*\*001（2）,2026-09-10,客户总资产,,7\.25/);
  assert.notEqual(one.name,two.name);
  assert.doesNotMatch(one.content,/7\.25|公共事业|ffffffff/);
  assert.doesNotMatch(two.content,/5\.00|金融|ffffffff/);
  const labels = customerAnalysisLabels(verified.customers);
  assert.deepEqual([...labels],[[first.customerKey,'CLI***001（1）'],[second.customerKey,'CLI***001（2）']]);
  assert.deepEqual(verified.customers.map(item=>item.clientLabel),['CLI***001','CLI***001']);
  assert.throws(()=>customerAnalysisCsv(verified,second.customerKey,receipt.digest),/依据已变化/);
  const single = customerAnalysisCsv(receipt,first.customerKey,receipt.digest);
  assert.match(single.content,/CLI\*\*\*001,2026-09-10,客户总资产,,5\.00/);
  assert.ok(single.name.endsWith('-ffffffff.csv'));
});

test('the materialized cash-only report binds the original change state and exports no holding ratio',async()=>{
  const {customerAnalysisCsv}=await import('../../web/src/customer-analysis-csv.ts');
  const value=fixture(),expected={requestId:value.report.requestId};
  delete value.source.landingReceiptHash;
  Object.assign(value.source,{sourceType:'LOCAL_CSV',syncMode:'INCREMENTAL_CHANGELOG',targetTable:'positions_changes',targetRows:0,
    targetHash:'1'.repeat(64),changeEpochId:randomUUID(),changeStateHash:'2'.repeat(64)});
  const zero=[{label:'未持仓',marketValue:'0.00',ratio:'0.000000'}];
  Object.assign(value.customers[0],{holdingMarketValue:'0.00',totalAssets:'2.00',securityCount:0,assetClasses:zero,industries:zero});
  const checked=await checkedCustomerAssetAnalysis(signed(value),expected);
  const csv=customerAnalysisCsv(checked,checked.customers[0].customerKey,checked.digest).content;
  assert.match(csv,/CSV 完整持仓快照（0 行）/);
  assert.equal((csv.match(/未持仓/g)??[]).length,2);
  assert.equal((csv.match(/不适用/g)??[]).length,2);
  for(const change of [
    row=>{delete row.source.changeStateHash;},
    row=>{row.source.landingReceiptHash='3'.repeat(64);},
    row=>{row.source.syncMode='FULL';},
    row=>Object.assign(row.customers[0],{securityCount:1,assetClasses:[{...zero[0],label:'股票'}],industries:[{...zero[0],label:'金融'}]}),
  ]){
    const invalid=structuredClone(value);change(invalid);
    await assert.rejects(checkedCustomerAssetAnalysis(signed(invalid),expected));
  }
});
