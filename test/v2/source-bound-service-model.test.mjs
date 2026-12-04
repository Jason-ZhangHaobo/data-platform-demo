import test from 'node:test';
import assert from 'node:assert/strict';
import {generateDataServicePlan} from '../../src/v2/model.mjs';
test('source-bound provider prompt carries registered field meaning without data rows or arbitrary source properties',async()=>{
 let prompt;
 const result=await generateDataServicePlan({message:'生成当前来源的接口',services:[],releaseRuns:[{id:'synthetic-batch',releaseId:'synthetic-release',rows:[{client_id:'DO_NOT_SEND_CUSTOMER'}]}],
  sourceContext:{id:'stock-cash-t1',name:'股票持仓与可用现金',definition:'仅股票持仓加现金，不等于客户全资产',validationContractId:'securities-stock-cash-five-fixtures-v1',metricLabels:{total_assets:'股票持仓＋可用现金'},rows:['DO_NOT_SEND_CUSTOMER'],token:'DO_NOT_SEND_KEY'}},
  {DASHSCOPE_API_KEY:'synthetic-provider-key'},async(url,options)=>{
   prompt=JSON.parse(JSON.parse(options.body).messages[1].content);
   return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({serviceType:'DAPI',name:'合成查询',slug:'synthetic-current',sourceReleaseRunId:'synthetic-batch',fields:['client_id','total_assets'],explanation:'只做方案'})}}],usage:{total_tokens:10}}));
  });
 assert.match(prompt.sourceContext.definition,/不等于客户全资产/);assert.equal(prompt.sourceContext.metricLabels.total_assets,'股票持仓＋可用现金');
 assert.equal(JSON.stringify(prompt).includes('DO_NOT_SEND_CUSTOMER'),false);assert.equal(JSON.stringify(prompt).includes('DO_NOT_SEND_KEY'),false);
 assert.equal(prompt.eligibleReleaseRuns[0].id,'synthetic-batch');assert.equal(result.plan.sourceReleaseRunId,'synthetic-batch');
 assert.match(prompt.contract.XAPI,/每步仅有 alias,dapiId,dapiVersionId/);
 assert.match(prompt.contract.XAPI,/同一候选的 id 和 versionId/);
});

test('fund planning binds the model-selected candidates to exact versions and fixed aliases',async()=>{
 const definition={message:'组合本批的基金敞口金额和占比',releaseRuns:[{id:'fund-batch',releaseId:'fund-release'}],
  sourceContext:{id:'fund-fixture',name:'基金敞口',definition:'按组合和交易日分组',validationContractId:'securities-fund-lookthrough-v1'},
  services:['amount','ratio'].map(metric=>({id:'fund-'+metric,serviceType:'DAPI',status:'PUBLISHED',name:metric,
    publishedVersion:{id:'fixed-'+metric,fields:['portfolio_id','trade_date','asset_class','exposure_'+metric]}}))};
 const proposal={serviceType:'XAPI',name:'组合敞口查询',slug:'fund-exposure',amountCandidate:1,ratioCandidate:2};
 const model=(reply)=>async(_url,options)=>{
  const prompt=JSON.parse(JSON.parse(options.body).messages[1].content);
  assert.deepEqual(prompt.availablePublishedDapis.map(x=>x.candidate),[1,2]);
  assert.ok(prompt.availablePublishedDapis.every(x=>!Object.hasOwn(x,'versionId')&&!Object.hasOwn(x,'id')));
  return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
 };
 const env={DASHSCOPE_API_KEY:'synthetic-provider-key'};
 const actual=await generateDataServicePlan(definition,env,model(proposal));
 assert.deepEqual(actual.plan.steps,[{alias:'amount',dapiId:'fund-amount',dapiVersionId:'fixed-amount'},
   {alias:'ratio',dapiId:'fund-ratio',dapiVersionId:'fixed-ratio'}]);
 await assert.rejects(generateDataServicePlan(definition,env,model({...proposal,amountCandidate:2,ratioCandidate:1})),
   {code:'MODEL_RESPONSE_INVALID'});
});
