import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {component} from './fixtures/delivery-component.mjs';
import {invitedTaskSelection,invitedEditorSource,invitedEditorLocation,clearInvitedEditorSource,pinInvitedClarificationReply,clarifiedTaskLocation} from '../../web/src/invited-task-location.ts';

const selection={taskId:randomUUID(),requestId:randomUUID()};
const source={...selection,contextId:'stock-cash-t1',revisionId:randomUUID(),revisionHash:'a'.repeat(64),runId:randomUUID()};
const origin='https://example.invalid/v2/';

test('the native task survives a cold invitation link, with its own optional request, SQL and run references',()=>{
  const plain=invitedEditorLocation(origin,selection);
  assert.deepEqual(invitedTaskSelection(plain.href),selection);
  assert.equal(invitedEditorSource(plain.href),undefined);
  const linked=invitedEditorLocation(origin+'?chat_intent=another#agent-chat',selection,source);
  assert.equal(linked.searchParams.has('chat_intent'),false);
  assert.deepEqual(invitedEditorSource(linked.href),source);
  assert.equal(linked.hash,'#agent-code');
  linked.hash='agent-chat';
  assert.deepEqual(invitedTaskSelection(linked.href),selection);
  assert.deepEqual(invitedEditorSource(linked.href),source);
  assert.throws(()=>invitedEditorLocation(origin,{...selection,requestId:'different'},source));
  assert.equal(clearInvitedEditorSource(linked).searchParams.get('task'),selection.taskId);
  assert.equal(invitedEditorSource(linked.href),undefined);
});

test('a mixed or partial native editor link cannot be mistaken for a normal task-only selection',()=>{
  for(const corrupt of [q=>q.delete('invited_revision'),q=>q.set('invited_hash','old'),
    q=>q.set('save_request',randomUUID()),q=>q.set('chat_intent',randomUUID()),
    q=>q.append('task',randomUUID()),q=>q.set('invited_run',''),q=>q.set('module','development')]){
    const url=invitedEditorLocation(origin,selection,source);
    corrupt(url.searchParams);
    assert.equal(invitedTaskSelection(url.href),null);
    assert.equal(invitedEditorSource(url.href),null);
  }
});

const Evidence=await component('InvitedTaskChat','InvitedTaskEvidence');
const backgroundState=await component('InvitedTaskChat','invitedBackgroundState');
test('only a current acknowledged grant for the original task can drive the visible progress observer',()=>{
  const now=Date.now(),base={protocol:'shuduo-agent-event-driver/v1',taskId:selection.taskId,status:'ACTIVE',delivery:'ACKNOWLEDGED',expiresAt:now+60000};
  assert.equal(backgroundState(base,selection.taskId,now),'ACTIVE');
  for(const [fields,expected] of [
    [{scopeBlocked:true},'PAUSED'],[{expiresAt:now},'PAUSED'],[{taskId:randomUUID()},'UNKNOWN'],
    [{delivery:'UNCONFIRMED'},'UNKNOWN'],[{status:'INACTIVE'},'INACTIVE'],[{status:'NEEDS_CONFIRMATION'},'UNKNOWN']
  ])assert.equal(backgroundState({...base,...fields},selection.taskId,now),expected);
});
const markup=value=>renderToStaticMarkup(createElement(Evidence,{value}));
const pending={message:'统计虚构账户的可用现金',contextId:source.contextId,taskStatus:'QUEUED',attemptCount:0,
  evidenceState:'PENDING',evidenceSource:'UNCONFIRMED'};
const recorded={...pending,evidenceState:'RECORDED',evidenceSource:'STORED_METADATA',taskStatus:'SUCCEEDED',
  revision:{id:source.revisionId,hash:source.revisionHash,sql:'SELECT cash FROM balances'},
  run:{id:source.runId,status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'4',
    validation:{state:'PASSED',contractId:'cash',regressions:[{contextId:source.contextId,passed:true}]}}};

test('the evidence panel renders the persisted request and SQL, identifying the exact revision and run',()=>{
  const html=markup(recorded);
  for(const text of [pending.message,recorded.revision.sql,source.revisionId,source.runId,'Apache Spark','核验结果','通过'])assert.ok(html.includes(text));
  const waiting=markup(pending);
  assert.match(waiting,/正在等待下一条执行记录/);
  assert.match(markup({...pending,taskStage:'WAITING_FOR_RUN'}),/等待 Spark 结果/);
  assert.doesNotMatch(waiting,/已保存的 SQL|运行批次|核验结果|通过/);
  const unknown=markup({...pending,evidenceState:'UNCONFIRMED'});
  assert.match(unknown,/原版本和运行依据尚待核对/);
});

test('an unconfirmed test-harness receipt discloses its source beside the run and assertion result',()=>{
  const html=markup({...recorded,evidenceSource:'TEST_HARNESS',
    run:{...recorded.run,validation:{...recorded.run.validation,state:'UNCONFIRMED',regressions:[]}}});
  assert.match(html,/测试执行记录/);
  assert.match(html,/核验结果<\/dt><dd>待核对/);
  assert.doesNotMatch(html,/核验结果<\/dt><dd>通过/);
});

test('the pre-publication asset result shows money exactly in its chosen scope and leaves other contracts alone',()=>{
  const summary={scope:'ALL_HOLDINGS_AND_AVAILABLE_CASH',businessDate:'2026-09-10',
    customerCount:2,holdingMarketValue:'2250.00',availableCash:'1000.00',totalAssets:'3250.00'};
  const render=(contextId,assetSummary)=>markup({...recorded,contextId,run:{...recorded.run,assetSummary}});
  const all=render('cash-change',summary);
  for(const label of ['本次资产结果','2026-09-10','金额单位为元','证券持仓市值','可用现金','客户数',
    '2,250.00','1,000.00','3,250.00','口径内总资产'])assert.ok(all.includes(label),label);
  const stock=render('stock-cash-cash-change',{...summary,scope:'STOCK_HOLDINGS_AND_AVAILABLE_CASH',
    holdingMarketValue:'90071992547409930.00',availableCash:'-0.01',totalAssets:'90071992547409929.99'});
  assert.match(stock,/股票持仓市值/);assert.match(stock,/90,071,992,547,409,929\.99/);assert.match(stock,/-0\.01/);
  assert.doesNotMatch(stock,/证券持仓市值/);
  assert.match(render('cash-change',undefined),/没有可核对的资产汇总/);
  assert.doesNotMatch(render('fund-lookthrough',undefined),/资产汇总|资产结果|口径内总资产/);
});

test('the clarification answer keeps its original request on the parent and opens only the bound child conversation',()=>{
  const parent=invitedEditorLocation(origin,selection), reply=randomUUID(), child=randomUUID();
  const waiting=pinInvitedClarificationReply(parent.href,selection.taskId,reply);
  assert.equal(waiting.hash,'#agent-chat');
  assert.equal(waiting.searchParams.get('invited_clarify_request'),reply);
  assert.deepEqual(invitedTaskSelection(waiting.href),selection);
  assert.throws(()=>pinInvitedClarificationReply(waiting.href,selection.taskId,randomUUID()));
  assert.throws(()=>pinInvitedClarificationReply(waiting.href,child,reply));
  const result=clarifiedTaskLocation(waiting.href,child,reply,selection.taskId);
  assert.equal(result.hash,'#agent-chat');
  assert.equal(result.searchParams.get('invited_clarified_from'),selection.taskId);
  assert.equal(result.searchParams.has('invited_clarify_request'),false);
  assert.deepEqual(invitedTaskSelection(result.href),{taskId:child,requestId:reply});
  assert.throws(()=>clarifiedTaskLocation(waiting.href,child,reply,randomUUID()));
  assert.throws(()=>clarifiedTaskLocation(waiting.href,child,randomUUID(),selection.taskId));
  assert.throws(()=>clarifiedTaskLocation(waiting.href,selection.taskId,reply,selection.taskId));
  for (const [base,mutate] of [
    [result,q=>q.delete('invited_request')],[result,q=>q.append('invited_clarified_from',selection.taskId)],
    [result,q=>q.set('invited_clarified_from',child)],[waiting,q=>q.set('invited_clarify_request','invalid')],
    [waiting,q=>q.set('invited_run',randomUUID())],
  ]){const url=new URL(base);mutate(url.searchParams);assert.equal(invitedTaskSelection(url.href),null);}
});

test('a saved request for business clarification is shown as awaiting a reply without reporting a lost run',()=>{
  const html=markup({...pending,taskStatus:'FAILED',taskStage:'REQUIREMENT_CLARIFICATION_REQUIRED',evidenceState:'UNCONFIRMED'});
  assert.match(html,/等待业务答复/);
  assert.doesNotMatch(html,/原版本和运行依据尚待核对|>失败</);
});

test('a normal child task link shows the verified transcript; a mismatched pinned parent hides the transcript and reply form',async()=>{
  const History=await component('InvitedAnswerHistory');
  const first=randomUUID(),last=randomUUID();
  const history={originalRequest:'原生股票与现金',turns:[
    {taskId:first,question:'只分析当前持仓吗？',answer:'是。'},
    {taskId:last,question:'纳入可用现金吗？',answer:'计入可用现金。'},
  ]};
  const form=createElement('button',{},'答复下一轮');
  const render=(record,parentId)=>renderToStaticMarkup(createElement(History,{history:record,parentId},form));
  const plain=render(history,null);
  for(const text of ['原生股票与现金','只分析当前持仓吗？','纳入可用现金吗？','计入可用现金。','答复下一轮'])assert.ok(plain.includes(text));
  assert.equal(plain,render(history,last));
  for (const bad of [render(history,first),render(undefined,last)]) {
    assert.match(bad,/role="alert"/);
    assert.doesNotMatch(bad,/股票与现金|纳入可用现金|答复下一轮/);
  }
  assert.doesNotMatch(render(undefined,null),/已确认的问答|role="alert"/);
});
