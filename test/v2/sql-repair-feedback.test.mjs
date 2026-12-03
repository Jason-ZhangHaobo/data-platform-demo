import test from "node:test";
import assert from "node:assert/strict";
import { buildSqlRepairFeedback, fundSqlRepairMessage, safeSqlRepairFeedback } from "../../src/v2/sql-repair-feedback.mjs";
import { fundContextId } from "../../src/v2/fund-contexts.mjs";
import { validationFamilyForContext } from "../../src/v2/context.mjs";
import { generateSql } from "../../src/v2/model.mjs";
import { getContext, referenceSqlForContext } from "../../src/v2/context.mjs";
import { syncSqlContextId, syncSqlContractId } from "../../src/v2/sync-sql-contract.mjs";
import{createHash}from'node:crypto';import{sqlLineageSchemaHash}from'../../src/v2/sql-column-lineage.mjs';

const contextId = "stock-cash-t1", family = validationFamilyForContext(contextId);

test("fund repair names a registered unresolved field without returning Spark diagnostics", () => {
  const run = {contextId:fundContextId,status:"FAILED",
    error:"[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column or function parameter with name `SECRET_ALIAS`.`manager_id` cannot be resolved. [PRIVATE_ROW] \n SELECT PRIVATE_SQL"};
  const guidance = fundSqlRepairMessage(run,fundContextId);
  assert.match(guidance,/portfolios\.manager_id/);
  assert.doesNotMatch(guidance,/SECRET_ALIAS|PRIVATE_ROW|PRIVATE_SQL/);
  for (const record of [
    {...run,error:run.error.replace("manager_id","SECRET_COLUMN")},
    {...run,error:"unrecognized response containing manager_id and SECRET_COLUMN"},
    {...run,contextId},
  ]) assert.doesNotMatch(fundSqlRepairMessage(record,fundContextId),/manager_id|SECRET|PRIVATE/);
  const grouped = fundSqlRepairMessage({...run,error:"[MISSING_AGGREGATION] The expression PRIVATE_SQL is not grouped."},fundContextId);
  assert.match(grouped,/再关联每个组合当日唯一的基金持仓市值/);
  assert.doesNotMatch(grouped,/PRIVATE_SQL/);
  const analysis = {...run,code:"FUND_SQL_GROUPING_ANALYSIS_FAILED",mainSqlExecuted:false,error:"Spark analysis failed",
    sparkAnalysis:{errorClass:"MISSING_AGGREGATION",line:38,expression:"PRIVATE_EXPRESSION"}};
  const analysisMessage = fundSqlRepairMessage(analysis,fundContextId);
  assert.match(analysisMessage,/SQL 第 38 行/);
  assert.match(analysisMessage,/先按组合、交易日和资产类别汇总敞口/);
  assert.doesNotMatch(analysisMessage,/PRIVATE_EXPRESSION/);
  assert.doesNotMatch(fundSqlRepairMessage({...analysis,mainSqlExecuted:true},fundContextId),/SQL 第 38 行/);
  assert.doesNotMatch(fundSqlRepairMessage({...analysis,sparkAnalysis:{...analysis.sparkAnalysis,line:"PRIVATE_TEXT"}},fundContextId),/PRIVATE_TEXT|SQL 第/);
  const preflight = { ...run, code: "FUND_SQL_FIELD_UNRESOLVED", preflightField: "asset_class", mainSqlExecuted: false };
  assert.match(fundSqlRepairMessage(preflight, fundContextId), /提交前字段检查.*fund_allocations\.asset_class/);
  assert.doesNotMatch(fundSqlRepairMessage({...preflight, preflightField: "PRIVATE_FIELD"}, fundContextId), /PRIVATE_FIELD|asset_class/);
});
function receipt() {
  return { contextId, status: "VALIDATION_FAILED", rows: [{ secret: "SYNTHETIC_ROW_DO_NOT_SEND" }],
    validation: { passed: false, contractId: family.id, regressions: family.contextIds.map(id => ({ contextId: id,
      passed: !id.includes("duplicate-position"), issues: id.includes("duplicate-position") ? ["SYNTHETIC_CLIENT_ID.holding_market_value 结果不符", "SYNTHETIC_CLIENT_ID.total_assets 结果不符"] : [],
      expected: "SYNTHETIC_EXPECTED_DO_NOT_SEND", actual: "SYNTHETIC_ACTUAL_DO_NOT_SEND" })) } };
}
test("repair feedback describes the failed check and preserves the four successful cases without rows or answers", () => {
  const result = buildSqlRepairFeedback(receipt(), contextId);
  assert.equal(result.failedCaseCount, 1); assert.equal(result.passedCaseCount, 4);
  assert.deepEqual(result.checks[2], { contextId: family.contextIds[2], passed: false,
    fields: ["holding_market_value", "total_assets"], issueKinds: ["VALUE_MISMATCH"] });
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_|expected|actual|rows|referenceSql/);
});
test("a wrong contract, mixed or incomplete family, success and other-context receipts cannot become repair evidence", () => {
  for (const change of [r => r.contextId = "holdings-t1", r => r.status = "SUCCEEDED", r => r.validation.passed = true,
    r => r.validation.contractId = "wrong", r => r.validation.regressions.pop(),
    r => r.validation.regressions[2] = r.validation.regressions[0], r => r.validation.regressions[2].contextId = "duplicate-position",
    r => r.validation.regressions[2].passed = "false", r => r.validation.regressions[2].issues = Array(101).fill("bad")]) {
    const run = receipt(); change(run); assert.equal(buildSqlRepairFeedback(run, contextId), undefined);
  }
});
test("model-bound feedback is rebuilt from allowlisted fields even when the caller adds arbitrary values", () => {
  const good = buildSqlRepairFeedback(receipt(), contextId);
  good.extra = "SYNTHETIC_SECRET"; good.checks[2].expected = "SYNTHETIC_EXPECTED";
  assert.doesNotMatch(JSON.stringify(safeSqlRepairFeedback(good, contextId)), /SYNTHETIC_|expected|extra/);
  good.checks[2].fields.push("arbitrary_sql"); assert.equal(safeSqlRepairFeedback(good, contextId), undefined);
});
test("frozen holdings retries preserve their contract and signal duplicate customer grain without business rows", async () => {
  const context=getContext(syncSqlContextId), registered=validationFamilyForContext(context.id);
  const run={contextId:context.id, status:"VALIDATION_FAILED", validationContractId:syncSqlContractId,
    syncInput:{snapshotHash:"a".repeat(64)}, rows:[{client_id:"SYNTHETIC_CLIENT_DO_NOT_SEND"}],
    validation:{passed:false,contractId:syncSqlContractId,regressions:registered.contextIds.map(contextId=>({contextId,passed:false,
      issues:["SYNTHETIC_CLIENT_DO_NOT_SEND 客户记录重复","客户记录数不符"]}))}};
  const feedback=buildSqlRepairFeedback(run,context.id);
  assert.equal(feedback.contractId,syncSqlContractId);
  assert.ok(feedback.checks.every(check=>check.issueKinds.includes("DUPLICATE_CLIENT")));
  assert.equal(buildSqlRepairFeedback({...run,syncInput:undefined},context.id),undefined);
  assert.equal(buildSqlRepairFeedback({...run,validationContractId:registered.id},context.id),undefined);
  assert.equal(safeSqlRepairFeedback({...feedback,contextId:"stock-cash-t1"},"stock-cash-t1"),undefined);
  await generateSql({message:"使用清仓后的虚构同步快照",context,currentSql:"SELECT client_id FROM accounts",repairFeedback:feedback,
    remainingBudget:16000},{DASHSCOPE_API_KEY:"sk-synthetic-test-only"},async (_url,options)=>{
    const body=JSON.parse(options.body),prompt=JSON.parse(body.messages[1].content);
    assert.equal(prompt.repairFeedback.contractId,syncSqlContractId);
    assert.match(prompt.duplicateClientRepairFocus.instruction,/SELECT DISTINCT client_id FROM accounts.*最终 FROM 必须读取该集合/);
    assert.match(body.messages[0].content,/按 duplicateClientRepairFocus 修正最终客户粒度/);
    assert.doesNotMatch(body.messages[1].content,/SYNTHETIC_CLIENT_DO_NOT_SEND/);
    return Response.json({choices:[{message:{content:JSON.stringify({sql:referenceSqlForContext(context.id),explanation:"合成测试响应"})}}],
      usage:{total_tokens:1000}});
  });
});
test("the model request includes bounded real check outcomes but cannot receive fixture values through repair metadata", async () => {
  const feedback = buildSqlRepairFeedback(receipt(), contextId); feedback.expected = "SYNTHETIC_EXPECTED_DO_NOT_SEND";
  let body;
  await generateSql({ message: "修正股票持仓重复问题", context: getContext(contextId), currentSql: "SELECT client_id FROM accounts",
    error: "重复持仓：holding_market_value 结果不符", repairFeedback: feedback, remainingBudget: 16000 },
  { DASHSCOPE_API_KEY: "sk-synthetic-test-only" }, async (_url, options) => {
    body = JSON.parse(options.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ sql: referenceSqlForContext(contextId), explanation: "合成响应，仅验证请求契约" }) } }], usage: { total_tokens: 1000 } }));
  });
  const prompt = JSON.parse(body.messages[1].content);
  assert.equal(prompt.repairFeedback.passedCaseCount, 4);
  assert.equal(prompt.repairFeedback.failedCaseCount, 1);
  assert.equal(prompt.repairFocus.check, "stock-cash-duplicate-position");
  assert.equal(prompt.repairFocus.field, "holding_market_value");
  assert.match(prompt.repairFocus.instruction, /SELECT DISTINCT position_id.*SUM\(market_value\).*直接读此 CTE.*同额持仓/);
  assert.match(body.messages[0].content, /按 repairFocus 核对/);
  assert.equal(Object.hasOwn(prompt, "cashOnlyRepairFocus"), false);
  assert.doesNotMatch(body.messages[1].content, /SYNTHETIC_EXPECTED|SYNTHETIC_CLIENT|SYNTHETIC_ROW|SYNTHETIC_ACTUAL/);
  assert.equal(Object.hasOwn(prompt.context, "expected"), false);
});
test("holding and cash guidance follow exact failed fields in the original validation family", async () => {
  const unrelated = receipt();
  unrelated.validation.regressions.find(row => !row.passed).issues = ["security_count 结果不符"];
  const otherContextId = "stock-cash-cash-change";
  const differentContext = buildSqlRepairFeedback({ ...receipt(), contextId: otherContextId }, otherContextId);
  assert.ok(differentContext);
  const cash = receipt();
  for (const row of cash.validation.regressions) {
    row.passed = row.contextId !== "stock-cash-cash-only-client";
    row.issues = row.passed ? [] : ["total_assets 结果不符"];
  }
  for (const [repairFeedback,cashOnly] of [[undefined,false],[buildSqlRepairFeedback(unrelated, contextId),false],
    [differentContext,false],[buildSqlRepairFeedback(cash, contextId),true]]) {
    let body;
    await generateSql({ message: "核验虚构持仓", context: getContext(contextId), currentSql: "SELECT client_id FROM accounts",
      error: "重复持仓：holding_market_value 结果不符", repairFeedback, remainingBudget: 16000 },
    { DASHSCOPE_API_KEY: "sk-synthetic-test-only" }, async (_url, options) => {
      body = JSON.parse(options.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({
        sql: referenceSqlForContext(contextId), explanation: "合成响应，仅验证请求契约",
      }) } }], usage: { total_tokens: 1000 } }));
    });
    const prompt=JSON.parse(body.messages[1].content);
    assert.equal(Object.hasOwn(prompt, "repairFocus"), false);
    assert.doesNotMatch(body.messages[0].content, /按 repairFocus 核对/);
    assert.equal(Object.hasOwn(prompt, "cashOnlyRepairFocus"), cashOnly);
    if (cashOnly) {
      assert.equal(prompt.cashOnlyRepairFocus.field, "total_assets");
      assert.match(prompt.cashOnlyRepairFocus.instruction, /COALESCE.+COALESCE/);
      assert.match(body.messages[0].content, /按 cashOnlyRepairFocus/);
    }
  }
});

test("cash grouping failures tell the model to sum cash in its own customer aggregation", async () => {
  const context = getContext("stock-cash-duplicate-position");
  for (const error of [
    "[MISSING_AGGREGATION] The non-aggregating expression \"available_cash\" is based on columns not in GROUP BY.\nPRIVATE_DIAGNOSTIC",
    "[MISSING_AGGREGATION] The expression \"market_value\" is not grouped.",
    undefined,
  ]) {
    let body;
    await generateSql({message:"核验虚构股票持仓和现金", context, currentSql:"SELECT client_id FROM accounts", error, remainingBudget:16000},
      {DASHSCOPE_API_KEY:"sk-synthetic-test-only"}, async (_url, options) => {
        body = JSON.parse(options.body);
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
          sql:referenceSqlForContext(context.id), explanation:"仅核对本次模型输入",
        })}}], usage:{total_tokens:1000}}));
      });
    const prompt = JSON.parse(body.messages[1].content);
    assert.ok(prompt.executionContract.grainReview.some(rule => /GROUP BY client_id.+SUM\(available_cash\)/.test(rule)));
    if (error?.includes("available_cash")) {
      assert.equal(prompt.cashGroupingRepairFocus.field, "available_cash");
      assert.match(prompt.cashGroupingRepairFocus.instruction, /SUM\(available_cash\) AS available_cash/);
      assert.doesNotMatch(prompt.error, /PRIVATE_DIAGNOSTIC/);
      assert.match(body.messages[0].content, /按 cashGroupingRepairFocus/);
    } else {
      assert.equal(prompt.cashGroupingRepairFocus, undefined);
      assert.equal(prompt.error, error);
    }
  }
});

test("advisor scope failures fix the account join without relaying untrusted column diagnostics", async () => {
  const context = getContext("stock-cash-cash-change");
  const errors = [
    "[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column with name `PRIVATE_ALIAS`.`advisor_id` cannot be resolved.\nPRIVATE_DIAGNOSTIC",
    "[UNRESOLVED_COLUMN.WITH_SUGGESTION] A column with name `account_type` cannot be resolved.",
  ];
  for (const [index, error] of errors.entries()) {
    let body;
    await generateSql({message:"核验虚构股票与现金口径", context, currentSql:"SELECT client_id FROM accounts", error, remainingBudget:16000},
      {DASHSCOPE_API_KEY:"sk-synthetic-test-only"}, async (_url, options) => {
        body = JSON.parse(options.body);
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
          sql:referenceSqlForContext(context.id), explanation:"仅核对本次模型输入",
        })}}], usage:{total_tokens:1000}}));
      });
    const prompt = JSON.parse(body.messages[1].content);
    assert.match(body.messages[0].content, /advisor_id 条件仅在 accounts 使用/);
    if (index === 0) {
      assert.equal(prompt.advisorScopeRepairFocus.field, "advisor_id");
      assert.match(prompt.advisorScopeRepairFocus.instruction, /FROM accounts WHERE advisor_id.+通过 client_id.+LEFT JOIN/);
      assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE_ALIAS|PRIVATE_DIAGNOSTIC/);
    } else {
      assert.equal(prompt.advisorScopeRepairFocus, undefined);
      assert.equal(prompt.error, error);
    }
  }
});

test("an ambiguous client id points the model to qualified projection and grouping", async () => {
  const context = getContext("stock-cash-cash-change");
  const errors = [
    "[AMBIGUOUS_REFERENCE] Reference `client_id` is ambiguous, could be: [`cash`.`client_id`, `PRIVATE_ALIAS`.`client_id`].\nPRIVATE_DIAGNOSTIC",
    "[AMBIGUOUS_REFERENCE] Reference `trade_date` is ambiguous.",
  ];
  for (const [index, error] of errors.entries()) {
    let body;
    await generateSql({message:"核验虚构股票与现金口径", context, currentSql:"SELECT client_id FROM accounts", error, remainingBudget:16000},
      {DASHSCOPE_API_KEY:"sk-synthetic-test-only"}, async (_url, options) => {
        body = JSON.parse(options.body);
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
          sql:referenceSqlForContext(context.id), explanation:"仅核对本次模型输入",
        })}}], usage:{total_tokens:1000}}));
      });
    const prompt = JSON.parse(body.messages[1].content);
    assert.ok(prompt.executionContract.grainReview.some(rule => /JOIN.+别名限定 client_id/.test(rule)));
    if (index === 0) {
      assert.equal(prompt.clientIdAliasRepairFocus.field, "client_id");
      assert.match(prompt.clientIdAliasRepairFocus.instruction, /c\.client_id AS client_id.+GROUP BY.+c\.client_id/);
      assert.doesNotMatch(JSON.stringify(prompt), /PRIVATE_ALIAS|PRIVATE_DIAGNOSTIC/);
    } else {
      assert.equal(prompt.clientIdAliasRepairFocus, undefined);
      assert.equal(prompt.error, error);
    }
  }
});

test("stock cash SQL binds the registered stock predicate and directs broad holding drift to the missing filter", async () => {
  const stockContext = getContext("stock-cash-t1"), fullContext = getContext("holdings-t1");
  const run = receipt();
  for (const row of run.validation.regressions) {
    row.passed = false;
    row.issues = ["holding_market_value 结果不符", "security_count 结果不符"];
  }
  const feedback = buildSqlRepairFeedback(run, stockContext.id);
  for (const [context, currentSql] of [
    [stockContext, "SELECT client_id FROM accounts"],
    [stockContext, referenceSqlForContext(stockContext.id)],
    [fullContext, "SELECT client_id FROM accounts"],
  ]) {
    let body;
    await generateSql({message:"核验虚构持仓与现金", context, currentSql, repairFeedback:feedback, remainingBudget:16000},
      {DASHSCOPE_API_KEY:"sk-synthetic-test-only"}, async (_url, options) => {
        body = JSON.parse(options.body);
        return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({
          sql:referenceSqlForContext(context.id), explanation:"仅核对本次模型输入",
        })}}], usage:{total_tokens:1000}}));
      });
    const prompt = JSON.parse(body.messages[1].content);
    assert.equal(body.messages[0].content.includes("asset_class = '股票'"), context === stockContext);
    if (context === stockContext && !currentSql.includes("asset_class")) {
      assert.equal(prompt.stockHoldingRepairFocus.field, "positions.asset_class");
      assert.match(prompt.stockHoldingRepairFocus.instruction, /asset_class = '股票'.+现金不使用资产类别筛选/);
      assert.equal(prompt.repairFocus, undefined);
    } else {
      assert.equal(prompt.stockHoldingRepairFocus, undefined);
    }
  }
});
test('current-code value dependencies are summarized without expressions, values or other input fields',async()=>{
 const currentSql=referenceSqlForContext(contextId),digest=createHash('sha256').update(currentSql).digest('hex'),run=receipt();run.engine='Apache Spark';run.mainSqlExecuted=true;run.revisionHash=digest;
 run.columnLineage={protocol:'shuduo-sql-value-lineage/v1',contextId,sourceSqlHash:digest,schemaHash:sqlLineageSchemaHash(getContext(contextId)),analysis:'STATIC_VALUE_DEPENDENCIES',rowSetImpactAnalyzed:false,status:'COMPLETE',fields:['client_id','holding_market_value','available_cash','total_assets','security_count'].map(target=>({target,status:'RESOLVED',sources:[{table:'accounts',column:'client_id',actual:'SYNTHETIC_SOURCE_VALUE'}],expression:'SYNTHETIC_LITERAL_EXPRESSION',expected:'SYNTHETIC_EXPECTED'}))};
 const feedback=buildSqlRepairFeedback(run,contextId,{currentSql});assert.equal(feedback.valueLineage.fields.length,5);assert.equal(feedback.valueLineage.rowSetImpactAnalyzed,false);assert.doesNotMatch(JSON.stringify(feedback),/SYNTHETIC_|expression|expected|actual/);
 assert.equal(buildSqlRepairFeedback(run,contextId,{currentSql:currentSql+'\n-- changed'}).valueLineage,undefined);assert.equal(safeSqlRepairFeedback(feedback,contextId,{currentSql:'SELECT different'}).valueLineage,undefined);
 feedback.valueLineage.fields[0].sources[0].column='unregistered_column';assert.equal(safeSqlRepairFeedback(feedback,contextId,{currentSql}).valueLineage,undefined);
});
test('the model adapter rechecks and transmits only the actual-code source summary, never raw analysis data',async()=>{
 const currentSql=referenceSqlForContext(contextId),digest=createHash('sha256').update(currentSql).digest('hex'),feedback=buildSqlRepairFeedback(receipt(),contextId);feedback.valueLineage={protocol:'shuduo-sql-value-lineage-summary/v1',analysis:'STATIC_VALUE_DEPENDENCIES',rowSetImpactAnalyzed:false,sourceSqlHash:digest,schemaHash:sqlLineageSchemaHash(getContext(contextId)),fields:['client_id','holding_market_value','available_cash','total_assets','security_count'].map(target=>({target,status:'RESOLVED',sources:[{table:'positions',column:'market_value',secret:'SYNTHETIC_ROW'}],expression:'SYNTHETIC_PRIVATE_EXPRESSION'}))};
 feedback.valueLineage.conditionReferences={protocol:'shuduo-sql-condition-references/v1',analysis:'STATIC_CONDITION_REFERENCES',sourceSqlHash:digest,schemaHash:feedback.valueLineage.schemaHash,semanticImpactAnalyzed:false,status:'COMPLETE',scopeCount:1,totalClauses:1,truncated:false,clauses:[{id:'C1',scopeId:'S1',scopeLabel:'private_cte',kind:'DISTINCT',status:'RESOLVED',expression:'SYNTHETIC_PRIVATE_CONDITION',sources:[{table:'positions',column:'position_id'}]}]};let prompt;
 await generateSql({message:'修正虚构证券金额口径',context:getContext(contextId),currentSql,error:'金额断言失败',repairFeedback:feedback,remainingBudget:16000},{DASHSCOPE_API_KEY:'sk-synthetic-test-only'},async(_url,options)=>{prompt=JSON.parse(JSON.parse(options.body).messages[1].content);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sql:currentSql,explanation:'合成响应，只验证请求'})}}],usage:{total_tokens:1000}}));});
 assert.equal(prompt.repairFeedback.valueLineage.sourceSqlHash,digest);assert.equal(prompt.repairFeedback.valueLineage.fields.length,5);assert.equal(prompt.repairFeedback.valueLineage.conditionReferences.protocol,'shuduo-sql-condition-reference-summary/v1');assert.equal(prompt.repairFeedback.valueLineage.conditionReferences.clauses[0].sources[0].column,'position_id');assert.doesNotMatch(JSON.stringify(prompt.repairFeedback),/SYNTHETIC_|expression|secret|scopeLabel|private_cte/);
});
test('condition-reference repair metadata is rebound and rebuilt twice without expressions, labels or diagnostic content',async()=>{
 const currentSql=referenceSqlForContext(contextId),sourceSqlHash=createHash('sha256').update(currentSql).digest('hex'),schemaHash=sqlLineageSchemaHash(getContext(contextId)),run=receipt();Object.assign(run,{engine:'Apache Spark',mainSqlExecuted:true,revisionHash:sourceSqlHash,columnLineage:{protocol:'shuduo-sql-value-lineage/v1',status:'COMPLETE',analysis:'STATIC_VALUE_DEPENDENCIES',rowSetImpactAnalyzed:false,contextId,sourceSqlHash,schemaHash,fields:['client_id','holding_market_value','available_cash','total_assets','security_count'].map(target=>({target,status:'RESOLVED',sources:[{table:'positions',column:'market_value'}]})),conditionReferences:{protocol:'shuduo-sql-condition-references/v1',analysis:'STATIC_CONDITION_REFERENCES',sourceSqlHash,schemaHash,semanticImpactAnalyzed:false,status:'COMPLETE',scopeCount:1,totalClauses:1,truncated:false,clauses:[{id:'C1',scopeId:'S1',scopeLabel:'private_alias',kind:'DISTINCT',status:'RESOLVED',expression:'SYNTHETIC_PRIVATE_EXPRESSION',reason:'SYNTHETIC_PRIVATE_REASON',sources:[{table:'positions',column:'position_id',value:'SYNTHETIC_PRIVATE_VALUE'}]}]}}});
 const built=buildSqlRepairFeedback(run,contextId,{currentSql}),first=built.valueLineage.conditionReferences;assert.equal(first.protocol,'shuduo-sql-condition-reference-summary/v1');assert.deepEqual(first.clauses[0].sources,[{table:'positions',column:'position_id'}]);assert.doesNotMatch(JSON.stringify(first),/expression|scopeLabel|reason|SYNTHETIC_|private_alias/);
 const second=safeSqlRepairFeedback(built,contextId,{currentSql});assert.deepEqual(second.valueLineage.conditionReferences,first);built.valueLineage.conditionReferences.sourceSqlHash='a'.repeat(64);assert.equal(safeSqlRepairFeedback(built,contextId,{currentSql}).valueLineage.conditionReferences,undefined);
});
