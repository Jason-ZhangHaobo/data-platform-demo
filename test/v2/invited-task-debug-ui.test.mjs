import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {component} from './fixtures/delivery-component.mjs';

const Disclosure=await component('InvitedTaskChat','InvitedDebugDisclosure');
const History=await component('InvitedTaskDebug','InvitedDebugHistory');
const contexts=[{id:'cash-change',name:'现金变更'}];
const view=attempts=>renderToStaticMarkup(createElement(History,{receipt:{attempts},contexts}));
const row=(attempt,sql,passed)=>({
  attempt,state:'RECORDED',source:'STORED_METADATA',
  revision:{id:'version-'+attempt,hash:sql,sql},
  run:{id:'batch-'+attempt,status:passed?'SUCCEEDED':'VALIDATION_FAILED',engine:'Apache Spark',engineVersion:'3.5.9',
    validation:{contractId:'registered',state:passed?'PASSED':'FAILED',checks:[{contextId:'cash-change',passed,
      fields:passed?[]:['available_cash'],issueKinds:passed?[]:['VALUE_MISMATCH']}]},
  },
});

test('the invited conversation opens debugging explicitly and does not request history on the initial render',()=>{
  const html=renderToStaticMarkup(createElement(Disclosure,{api:()=>assert.fail('unexpected read'),task:{attemptCount:1}}));
  assert.match(html,/查看调试过程/);
  assert.match(html,/aria-expanded="false"/);
  assert.doesNotMatch(html,/调试尝试|SQL 差异/);
});

test('the two saved attempts show the failed field, later recovery and the original SQL versions',()=>{
  const html=view([row(1,'SELECT first_query',false),row(2,'SELECT corrected_query',true)]);
  for(const label of ['第 1 次尝试','断言未通过','现金变更','available_cash','数值不一致','第 2 次尝试','独立断言通过',
    '这些场景在上次尝试中未通过','SELECT first_query','SELECT corrected_query','查看第 1 次 → 第 2 次 SQL 差异'])
    assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/正在加载代码差异/);
});

test('an unconfirmed or unsubmitted attempt does not create a comparison or mark a repair',()=>{
  const html=view([{attempt:1,state:'NO_RUN',source:'STORED_METADATA'},
    {attempt:2,state:'UNCONFIRMED',source:'UNCONFIRMED'},row(3,'SELECT reviewed_query',true)]);
  assert.match(html,/未提交 Spark/);
  assert.match(html,/记录待核对/);
  assert.doesNotMatch(html,/SQL 差异|这些场景在上次尝试中未通过/);
  assert.match(view([]),/尚无开发尝试/);
});

test('pending execution and synthetic results stay distinct, and identical SQL is not shown as a code change',()=>{
  const pending={attempt:1,state:'PENDING',source:'STORED_METADATA',revision:{id:'version-1',hash:'same',sql:'SELECT x'}};
  const current=row(2,'SELECT x',true);
  current.revision.hash=pending.revision.hash;
  current.source='TEST_HARNESS';
  current.run.validation.state='UNCONFIRMED';
  const html=view([pending,current]);
  for(const label of ['等待运行记录','测试执行记录','独立断言待核对','与上次保存的 SQL 相同'])assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/SQL 差异|独立断言通过/);
});
