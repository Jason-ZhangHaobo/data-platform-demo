import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {getContext,referenceSqlForContext,validationFamilyForContext} from '../../src/v2/context.mjs';
import {distributionMetadataForContext} from '../../src/v2/output-contract-metadata.mjs';
import {sqlRequirementBasis,sqlRequirementReport,bindSqlRequirementRevision,verifiedSqlRequirementReport,frozenSqlRequirements} from '../../src/v2/sql-requirements.mjs';
import {validSqlRequirementInterpretation} from '../../src/v2/sql-requirement-contract.mjs';
import {developmentVerificationReport} from '../../src/v2/agent-development-workflow.mjs';
import {buildSqlRepairFeedback} from '../../src/v2/sql-repair-feedback.mjs';
import {generateSql} from '../../src/v2/model.mjs';
import {compileDistributionRows} from '../../src/v2/distribution-sql-stages.mjs';
import {syntheticSqlRequirement} from './fixtures/sql-requirement.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
function fixture(contextId='holdings-industry-t1'){
 const context=getContext(contextId),sql=referenceSqlForContext(contextId),family=validationFamilyForContext(contextId);
 const revision={id:randomUUID(),projectId:'synthetic-project',author:'synthetic-engineer',source:'LIVE_MODEL',sql,hash:hash(sql),contextId};
 const task={id:randomUUID(),projectId:revision.projectId,submittedBy:revision.author,mode:'LIVE_MODEL',language:'SPARK_SQL',status:'SUCCEEDED',contextId,message:'按持仓分类加工并核验占比，不含现金',sql,revisionId:revision.id,validationContractId:family.id};
 const run={id:randomUUID(),projectId:revision.projectId,agentTaskId:task.id,status:'SUCCEEDED',contextId,revisionId:revision.id,revisionHash:revision.hash,mainSqlExecuted:true,engine:'Apache Spark',engineVersion:'3.5.9',rows:context.expected,validationContractId:family.id,
 validation:{passed:true,contractId:family.id,regressions:family.contextIds.map(contextId=>({contextId,passed:true}))}};
 task.runId=run.id;task.attempts=[{attempt:1,model:'SYNTHETIC_SCHEMA_FIXTURE',status:'SUCCEEDED',revisionId:revision.id,runId:run.id}];
 task.requirements=bindSqlRequirementRevision(sqlRequirementReport({task,message:task.message,context,attempt:1,generated:{model:task.attempts[0].model,...syntheticSqlRequirement({message:task.message,context})}}),revision);
 return {context,task,revision,run,family};
}
test('both distribution proposals use six metadata-bound fields and the correct composite grain; unknown schemas fail closed',()=>{
 for(const id of ['holdings-asset-class-t1','holdings-industry-t1']){
  const {context,task}=fixture(id),b=task.requirements.basis,c=distributionMetadataForContext(id);
  assert.equal(b.metrics.length,6);assert.equal(b.grain,c.grain);assert.equal(verifiedSqlRequirementReport(task.requirements,task),true);
  assert.equal(validSqlRequirementInterpretation(task.requirements.interpretation,b),true);
  for(const change of [v=>v.grain='CLIENT_TRADE_DATE',v=>v.metrics.pop(),v=>v.constraints=v.constraints.filter(x=>x!=='HOLDINGS_ONLY_DENOMINATOR')]){
   const v=structuredClone(task.requirements.interpretation);change(v);assert.equal(validSqlRequirementInterpretation(v,b),false);
  }
  for(const change of [v=>v.validationContractId='unregistered',v=>v.metrics[5].sourceFields=['cash.available_cash'],v=>v.grain='CLIENT_TRADE_DATE',v=>v.definition='现金作为分母']){
   const basis=structuredClone(b);change(basis);assert.equal(validSqlRequirementInterpretation(task.requirements.interpretation,basis),false);
  }
  assert.equal(sqlRequirementReport({task,message:task.message,context,attempt:1,generated:{sql:'SELECT 1',model:'SYNTHETIC'}}).status,'INVALID');
 }
 const meta=readFileSync(new URL('../../src/v2/output-contract-metadata.json',import.meta.url),'utf8');assert(!meta.includes('"expected"'));assert(!meta.includes('"rows"'));assert(!meta.includes('0.666667'));
});
test('production model adapter requests a registered distribution without rows/answers or fixed five-field instructions',async()=>{
 for(const id of ['holdings-asset-class-t1','holdings-industry-t1']){
  const context=getContext(id),input={message:'加工持仓分布',context,currentSql:'SELECT client_id FROM accounts'};let calls=0;
  const generated=await generateSql(input,{DASHSCOPE_API_KEY:'SYNTHETIC_TEST_ONLY'},async(_url,init)=>{
   calls++;const body=JSON.parse(init.body),prompt=JSON.parse(body.messages[1].content),b=sqlRequirementBasis(input.message,context);
   assert.match(body.messages[0].content,/market_value_ratio/);assert(!body.messages[0].content.includes('total_assets'));
   assert.match(body.messages[0].content,/accounts 没有 trade_date.*positions\.trade_date/);
   assert.match(body.messages[0].content,/'\{\{trade_date\}\}' AS trade_date/);
   assert.ok(prompt.executionContract.grainReview.some(note=>note.includes('保留其他分类')));
   assert.ok(prompt.executionContract.grainReview.some(note=>note.includes('LEFT JOIN 分类汇总')));
   assert.equal(prompt.requirementResponse.development.grain,b.grain);assert.match(prompt.requirementResponse.development.metrics,/全部6项/);
   assert.equal(prompt.context.outputContract.fields.length,6);assert(prompt.context.tables.every(t=>!Object.hasOwn(t,'rows')));
   assert(!init.body.includes('0.666667'));assert(!init.body.includes('CLIENT-001'));assert(!init.body.includes('"expected"'));
   return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sql:referenceSqlForContext(id),explanation:'合成响应，待执行核验',requirement:syntheticSqlRequirement(input).requirement})}}],usage:{total_tokens:100}}));
  });
  assert.equal(calls,1);assert(validSqlRequirementInterpretation(generated.requirement,sqlRequirementBasis(input.message,context)));
 }
});
test('distribution repair points to the missing customer set and pre-aggregation classification',async()=>{
 const f=fixture(), id=f.context.id;
 const run={...f.run,status:'VALIDATION_FAILED',validation:{passed:false,contractId:f.family.id,
   regressions:f.family.contextIds.map(contextId=>({contextId,passed:!(/-cash-only$|-unclassified-zero$/.test(contextId)),
     issues:contextId.endsWith('-cash-only')?['分组记录数不符']:contextId.endsWith('-unclassified-zero')?
       ['缺少登记分组','分组数值不符或精度/范围不合法：market_value_ratio']:[]}))}};
 const input={message:'按原顾问范围修正虚构行业分布',context:f.context,currentSql:f.revision.sql,error:'独立分组断言失败',
   repairFeedback:buildSqlRepairFeedback(run,id,{currentSql:f.revision.sql})};
 await generateSql(input,{DASHSCOPE_API_KEY:'SYNTHETIC_TEST_ONLY'},async(_url,init)=>{
  const body=JSON.parse(init.body),prompt=JSON.parse(body.messages[1].content);
  assert.match(prompt.distributionRepairFocus.customerSet,/accounts.*LEFT JOIN.*COALESCE.*未持仓.*COALESCE 到 0/);
  assert.match(prompt.distributionRepairFocus.classification,/TRIM\(industry\).*未分类.*GROUP BY/);
  assert.match(prompt.distributionRepairFocus.ratio,/COALESCE.*ELSE 0.*DECIMAL\(20,6\)/);
  assert.equal(prompt.repairFeedback.passedCaseCount,3);
  assert.doesNotMatch(init.body,/0\.666667|CLIENT-001|"expected"/);
  return Response.json({choices:[{message:{content:JSON.stringify({sql:referenceSqlForContext(id),
   explanation:'合成响应，仅验证上送契约',requirement:syntheticSqlRequirement(input).requirement})}}],usage:{total_tokens:100}});
 });
});

test('local structured distribution compiles the model-authored scoped rows under the same registered contract',async()=>{
 const f=fixture(), id=f.context.id;
 const rows='SELECT position_id, client_id, security_code, market_value, industry FROM authorized_positions';
 const input={message:'计算顾问虚构行业分布',context:f.context,currentSql:'SELECT 1'};
 const actual=await generateSql(input,{DASHSCOPE_API_KEY:'SYNTHETIC_TEST_ONLY',V2_LOCAL_DEVELOPMENT:'true',
   V2_SQL_MODEL_USE_JSON_SCHEMA:'true',V2_MODEL_BASE_URL:'https://127.0.0.1:17333/v1'},async(_url,init)=>{
  const body=JSON.parse(init.body),prompt=JSON.parse(body.messages[1].content);
  assert.match(body.messages[0].content,/明细 SELECT.*authorized_positions/);
  assert.deepEqual(prompt.executionContract.availableColumns,['position_id','client_id','security_code','market_value','industry']);
  assert.doesNotMatch(init.body,/0\.666667|CLIENT-001|"expected"/);
  assert.ok(body.response_format.schema.anyOf[0].properties.positionRowsSql);
  return Response.json({choices:[{message:{content:JSON.stringify({positionRowsSql:rows,explanation:'明细阶段',
   requirement:syntheticSqlRequirement(input).requirement})}}],usage:{total_tokens:100}});
 });
 assert.equal(actual.sql,compileDistributionRows(rows,'industry'));
 assert.match(actual.sql,/model_position_rows AS \(\s+SELECT position_id.*authorized_positions/);
 assert.match(actual.sql,/COALESCE\(g.category,'未持仓'\).*industry/);
 assert.match(actual.sql,/CASE WHEN t.total_value > 0 THEN ROUND.*ELSE 0 END AS DECIMAL\(20,6\)/);
 assert.match(actual.explanation,/模型编写持仓明细 SQL，平台按登记口径组合/);
 assert.ok(validSqlRequirementInterpretation(actual.requirement,sqlRequirementBasis(input.message,f.context)));
 for (const sql of [rows.replace('authorized_positions','positions'),rows.replace('position_id','trade_date'),rows+'; SELECT 1',
   rows+' JOIN positions p ON p.position_id = position_id', 'SELECT (position_id FROM authorized_positions'])
  assert.throws(()=>compileDistributionRows(sql,'industry'));
 assert.throws(()=>compileDistributionRows(rows,'unregistered'));
});

test('code report checks composite groups and ratio independently and freezes the same requirement without granting delivery',()=>{
 const f=fixture(),{task,revision}=f;assert.equal(developmentVerificationReport(task,f.run,revision).status,'PASSED');
 assert.equal(frozenSqlRequirements({agent:task,run:f.run,revision}).basis.grain,'CLIENT_TRADE_DATE_INDUSTRY');
 for(const change of [v=>v.rows[0].market_value_ratio='0.000000',v=>v.rows.push({...v.rows[0]}),v=>v.rows[0].industry='WRONG_GROUP']){
  const run=structuredClone(f.run);change(run);assert.equal(developmentVerificationReport(task,run,revision).checks.find(c=>c.id==='results').passed,false);
 }
 const old=task.requirements;delete task.requirements;assert.equal(developmentVerificationReport(task,f.run,revision).status,'NEEDS_ATTENTION');task.requirements=old;
 const report=developmentVerificationReport(task,{...f.run,testDouble:true},revision);assert.equal(report.status,'NEEDS_ATTENTION');
});
test('distribution repair feedback includes ratio/group failures, never expected rows, amounts or labels',()=>{
 const f=fixture(),run={...f.run,status:'VALIDATION_FAILED',validation:{passed:false,contractId:f.family.id,regressions:f.family.contextIds.map(contextId=>({contextId,passed:false,issues:['分组数值不符或精度/范围不合法：market_value_ratio','分组复合键重复','包含未登记分组或无效复合键']}))}};
 const feedback=buildSqlRepairFeedback(run,f.context.id,{currentSql:f.revision.sql});assert.equal(feedback.failedCaseCount,5);assert(feedback.checks.every(c=>c.fields.includes('market_value_ratio')&&c.issueKinds.includes('DUPLICATE_KEY')));
 assert(!JSON.stringify(feedback).includes('CLIENT-001'));assert(!JSON.stringify(feedback).includes('0.666667'));
});

test('legacy requirement-basis digests retain published identities',()=>{
 const snapshots={'holdings-t1':'3f72ba0b4e2e74c121e0325ebbcc57c489ac31d2f58890bae0e79018a8cd66fe','stock-cash-t1':'22468c538cb900fc71d856a6a50d99d9bdc62b266f49134cb7a7f5775eaaab25'};
 for(const [id,want] of Object.entries(snapshots))assert.equal(sqlRequirementBasis('Compatibility snapshot',getContext(id)).digest,want);
});
