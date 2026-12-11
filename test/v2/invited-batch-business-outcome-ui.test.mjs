import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {component} from './fixtures/delivery-component.mjs';

const Evidence=await component('LiveLifecycleEvaluationPanel','InvitedStageEvidence');
const stageEvidence={stages:[{phase:'code',origin:'SIGNED_BACKGROUND_EVENT',matched:true}],
  outcome:'UNCONFIRMED',intervention:'NO_RESCUE_RECORDED',approval:{status:'RECORDED'}};
const outcome={status:'VERIFIED',basis:'EXPECTED_ROWS_MATCHED_TO_SAVED_RESPONSES',currency:'CNY',
  assetScope:'ALL_HOLDINGS_AND_AVAILABLE_CASH',batches:[1,2].map(sequence=>({
    sequence,customers:2,totalAssets:'2750.00',holdingMarketValue:'2250.00',availableCash:'500.00',
    requestCount:15,consume:'PASSED',revoked:'PASSED',
  }))};
const evidence={caseId:'fixture-a',status:'CLOUD_CHAIN_VERIFIED',stageEvidence,businessOutcome:outcome};
const pending={caseId:'fixture-b',status:'ORIGINAL_CHECKPOINT',stageEvidence};
const view=(row,other=[],nextCaseId=row.caseId)=>renderToStaticMarkup(createElement(Evidence,{
  cases:[row,...other],nextCaseId,label:id=>id,
}));

test('finished development awaiting its original triggers is distinct from known manual or signed execution',()=>{
  const stages=(model,spark)=>[['code',model],['sparkDebugging',spark]].map(([phase,origin])=>({
    phase,origin,matched:origin==='SIGNED_BACKGROUND_EVENT',
  }));
  const row=(phaseStages,stage)=>({...pending,stage,stageEvidence:{...stageEvidence,outcome:'PENDING',stages:phaseStages}});
  const unknown=view(row(stages('EVIDENCE_PENDING','EVIDENCE_PENDING'),'DEVELOPMENT_ORIGINS_PENDING'));
  assert.match(unknown,/开发已结束，触发来源待核对/);
  assert.equal(unknown.match(/>触发来源待核对</g)?.length,2);
  assert.doesNotMatch(unknown,/签名后台事件|人工发起|计入直接自主完成/);
  const manual=view(row(stages('OWNER_ADVANCE','SIGNED_BACKGROUND_EVENT'),'DELIVERY_PENDING'));
  assert.match(manual,/任务所属人主动推进/);assert.match(manual,/人工发起/);
  assert.doesNotMatch(manual,/开发已结束，触发来源待核对|计入直接自主完成/);
  const signed=view(row(stages('SIGNED_BACKGROUND_EVENT','SIGNED_BACKGROUND_EVENT'),'DELIVERY_PENDING'));
  assert.equal(signed.match(/>签名后台事件</g)?.length,2);
  assert.doesNotMatch(signed,/人工发起|开发已结束，触发来源待核对|计入直接自主完成/);
});

test('the selected formal case shows two projected batches with their evidence basis, never their combined assets',()=>{
  const html=view(pending,[evidence],evidence.caseId);
  for(const field of ['第 1 批','第 2 批','全品类持仓','接口应答摘要','覆盖客户','授权消费','应用撤销后调用','已拒绝'])assert.ok(html.includes(field));
  assert.match(html,/客户总资产合计<\/th><td>2,750\.00<\/td><td>2,750\.00<\/td>/);
  assert.match(html,/持仓市值<\/th><td>2,250\.00<\/td><td>2,250\.00<\/td>/);
  assert.match(html,/可用现金<\/th><td>500\.00<\/td><td>500\.00<\/td>/);
  assert.match(html,/验收请求（次）<\/th><td>15<\/td><td>15<\/td>/);
  assert.doesNotMatch(html,/5,500\.00/);
  const old=view(evidence,[pending],pending.caseId);
  assert.match(old,/八阶段来源核对/);
  assert.doesNotMatch(old,/2,750|业务回执待核对|两批金额与消费核验/);
});

test('stock-only wording and exact decimal amounts are retained for other cases',()=>{
  const batches=outcome.batches.map(b=>({...b,totalAssets:'9007199254740993.13',holdingMarketValue:'9007199254740993.12',availableCash:'0.01'}));
  const html=view({...evidence,caseId:'fixture-stock',businessOutcome:{...outcome,assetScope:'STOCK_HOLDINGS_AND_AVAILABLE_CASH',batches}});
  assert.match(html,/口径内资产合计/);assert.match(html,/股票持仓市值/);
  assert.match(html,/9,007,199,254,740,993\.13/);
  assert.doesNotMatch(html,/客户总资产合计/);
});

test('incomplete or inconsistent business evidence leaves stages visible and suppresses amounts',()=>{
  for(const businessOutcome of [{status:'UNCONFIRMED'},{...outcome,currency:'USD'},
    {...outcome,basis:'UNKNOWN'},{...outcome,assetScope:'UNKNOWN'},
    {...outcome,batches:outcome.batches.slice(0,1)},
    ...[{sequence:1},{consume:'FAILED'},{revoked:'PENDING'},{holdingMarketValue:'2250.01'}].map(change=>({
      ...outcome,batches:[outcome.batches[0],{...outcome.batches[1],...change}],
    }))]){
    const html=view({...evidence,businessOutcome});
    assert.match(html,/业务回执待核对/);assert.match(html,/八阶段来源核对/);
    assert.doesNotMatch(html,/2,750|已拒绝|验收请求（次）/);
  }
  assert.doesNotMatch(view({...evidence,status:'ORIGINAL_CHECKPOINT'}),/2,750/);
});
