import test from "node:test";
import assert from "node:assert/strict";
import { getContext, referenceSqlForContext } from "../../src/v2/context.mjs";
import { generateSql } from "../../src/v2/model.mjs";
import { compileStockCashRows } from "../../src/v2/stock-cash-sql-stages.mjs";
import { compileHoldingsRows, holdingsSqlStagesProtocol } from "../../src/v2/holdings-sql-stages.mjs";
import { liveContextEvaluationCases } from "../../src/v2/live-evaluation-cases.mjs";
import { syntheticSqlRequirement } from "./fixtures/sql-requirement.mjs";

const rows = "SELECT q.market_value, q.client_id, q.position_id, q.security_code FROM authorized_positions AS q";
const stockContext = "stock-cash-cash-change";
const settings = {
  DASHSCOPE_API_KEY: "SYNTHETIC_TEST_ONLY",
  V2_LOCAL_DEVELOPMENT: "true",
  V2_SQL_MODEL_USE_JSON_SCHEMA: "true",
  V2_LOCAL_STOCK_CASH_SQL_STAGES: "true",
  V2_MODEL_BASE_URL: "https://127.0.0.1:17333/v1",
};
const reply = value => Response.json({choices:[{message:{content:JSON.stringify(value)}}], usage:{total_tokens:100}});

test("registered invited holdings use the documented DashScope schema and remain within their token reservation", async () => {
  const calls = [];
  const cases = liveContextEvaluationCases();
  for (const [index, definition] of cases.entries()) {
    const context = getContext(definition.contextId);
    const input = {message:definition.request,context,currentSql:definition.seedSql??referenceSqlForContext(context.id),
      remainingBudget:12000,holdingsSqlProtocol:holdingsSqlStagesProtocol};
    const origin = index % 2 === 0 ? "https://dashscope.aliyuncs.com" : "https://fictional-workspace.cn-beijing.maas.aliyuncs.com";
    const generated = await generateSql(input,{
      DASHSCOPE_API_KEY:"SYNTHETIC_TEST_ONLY",
      V2_MODEL_BASE_URL:origin+"/compatible-mode/v1",
      V2_MODEL:index===0?"qwen3.7-plus-2026-05-26":"qwen3.7-plus",
    },async (url, options)=>{
      calls.push(definition.id);
      assert.equal(url,origin+"/compatible-mode/v1/chat/completions");
      assert.equal(options.redirect,"error");
      const request=JSON.parse(options.body);
      const {type,json_schema:format}=request.response_format;
      assert.equal(type,"json_schema");
      assert.equal(request.response_format.schema,undefined);
      assert.equal(request.enable_thinking,undefined);
      assert.equal(request.max_tokens,undefined);
      assert.equal(format.name,"shuduo_sql_development");
      assert.equal(format.strict,true);
      assert.equal(format.schema.type,"object");
      assert.ok(format.schema.anyOf[0].properties.positionRowsSql);
      assert.equal(format.schema.anyOf[1].properties.positionRowsSql.type,"null");
      const size=value=>Buffer.byteLength(JSON.stringify(value));
      assert.ok(request.max_completion_tokens>=256);
      assert.ok(size(request.messages)+size(request.response_format)+256+request.max_completion_tokens+10<=input.remainingBudget);
      assert.doesNotMatch(options.body,/CLIENT-001|"expected"/);
      return reply({requirement:syntheticSqlRequirement(input).requirement,positionRowsSql:rows,explanation:"提取授权持仓明细"});
    });
    assert.equal(generated.holdingsSqlGeneration.protocol,holdingsSqlStagesProtocol);
    assert.equal(generated.sql,compileHoldingsRows(rows,{stockOnly:context.id.startsWith("stock-cash-")}));
  }
  assert.deepEqual(calls,cases.map(item=>item.id));
});

test("a truncated DashScope structured response stays unconfirmed without a second provider request", async () => {
  const input={message:"核验虚构股票与现金",context:getContext(stockContext),currentSql:"SELECT 1",remainingBudget:12000,
    holdingsSqlProtocol:holdingsSqlStagesProtocol};
  const provider={DASHSCOPE_API_KEY:"SYNTHETIC_TEST_ONLY"};
  const content=JSON.stringify({requirement:syntheticSqlRequirement(input).requirement,positionRowsSql:rows,explanation:"虚构明细"});
  let calls=0;
  await assert.rejects(generateSql(input,provider,async ()=>{
    calls++;
    return Response.json({choices:[{finish_reason:"length",message:{content}}],usage:{total_tokens:3000}});
  }),{code:"MODEL_RESPONSE_INVALID"});
  await assert.rejects(generateSql({...input,remainingBudget:512},provider,async ()=>{
    calls++;
    throw Error("budget checks must run before fetch");
  }),{code:"MODEL_CONTEXT_BUDGET"});
  assert.equal(calls,1);
});

test("stock cash compiler keeps the model SELECT inside the scoped position stage", () => {
  const sql = compileStockCashRows(rows);
  assert.ok(sql.includes(rows));
  assert.match(sql, /accounts WHERE advisor_id = '\{\{advisor_id\}\}'/);
  assert.match(sql, /p\.trade_date = '\{\{trade_date\}\}' AND p\.asset_class = '股票'/);
  assert.match(sql, /SELECT DISTINCT position_id, client_id, security_code, market_value FROM model_position_rows/);
  assert.match(sql, /SUM\(COALESCE\(b\.available_cash, 0\)\)[\s\S]*GROUP BY b\.client_id/);
  assert.match(sql, /FROM eligible_clients c\s+LEFT JOIN position_totals[\s\S]*LEFT JOIN cash_totals/);
  for (const unsafe of [
    rows.replace("authorized_positions", "positions"), rows.replace("q.market_value", "q.security_code"),
    rows + " WHERE q.client_id = 'A'", rows + " JOIN cash ON true", rows + "; SELECT 1",
    rows.replace("q.market_value", "SUM(q.market_value)"), rows.replace("q.client_id", "cash.client_id"),
    rows.replace("q.market_value", "*"), rows + " -- comment",
  ]) assert.throws(() => compileStockCashRows(unsafe));
});

test("local stock cash model uses the registered projection contract without sending fixture rows", async () => {
  const input = {message:"核验虚构股票与现金", context:getContext(stockContext), currentSql:"SELECT 1"};
  const proposal = syntheticSqlRequirement(input).requirement;
  const output = await generateSql(input, settings, async (_url, request) => {
    const body = JSON.parse(request.body);
    const prompt = JSON.parse(body.messages[1].content);
    assert.ok(body.response_format.schema.anyOf[0].properties.positionRowsSql);
    assert.equal(prompt.executionContract.source, "authorized_positions");
    assert.deepEqual(prompt.executionContract.availableColumns, ["position_id","client_id","security_code","market_value"]);
    assert.doesNotMatch(request.body, /CLIENT-001|"expected"/);
    return reply({requirement:proposal,positionRowsSql:rows,explanation:"提取授权股票明细"});
  });
  assert.deepEqual(output.requirement, proposal);
  assert.equal(output.sql, compileStockCashRows(rows));
  assert.match(output.explanation, /模型编写持仓明细 SQL.+平台按登记口径组合/);
  assert.equal(output.mode, "LIVE_MODEL");
  const clarify = {kind:"CLARIFICATION_REQUIRED",basisDigest:proposal.basisDigest,summary:"需确认日期",question:"要使用哪一日的持仓？"};
  const pending = await generateSql(input, settings, async () => reply({requirement:clarify,positionRowsSql:null,explanation:"需先澄清"}));
  assert.equal(pending.sql, null);
  for (const wrong of [
    {requirement:clarify,positionRowsSql:rows},
    {requirement:proposal,positionRowsSql:rows,sql:"SELECT 1"},
    {requirement:proposal,sql:referenceSqlForContext(stockContext)},
    {requirement:proposal,positionRowsSql:rows.replace("authorized_positions","cash")},
  ]) await assert.rejects(generateSql(input, settings, async () => reply(wrong)), {code:"MODEL_RESPONSE_INVALID"});
});

test("freeform response contracts stay available outside the opt-in local stock scope", async () => {
  for (const [contextId, env] of [
    ["holdings-t1", settings],
    [stockContext, {...settings,V2_LOCAL_STOCK_CASH_SQL_STAGES:"false"}],
    [stockContext, {...settings,V2_MODEL_BASE_URL:"https://model.example.invalid/v1"}],
    [stockContext, {...settings,V2_LOCAL_DEVELOPMENT:"false"}],
    ["cash-only-client", {...settings,V2_LOCAL_HOLDINGS_SQL_STAGES:"true",V2_LOCAL_DEVELOPMENT:"false"}],
  ]) {
    const input = {message:"核验虚构持仓", context:getContext(contextId), currentSql:"SELECT 1"};
    const sql = referenceSqlForContext(contextId);
    const output = await generateSql(input, env, async (_url, request) => {
      const properties = JSON.parse(request.body).response_format.schema.anyOf[0].properties;
      assert.ok(properties.sql);
      assert.equal(properties.positionRowsSql, undefined);
      return reply({requirement:syntheticSqlRequirement(input).requirement,sql,explanation:"原自由 SQL"});
    });
    assert.equal(output.sql, sql);
  }
});

test("the opt-in holdings stage compiles the registered all-product or stocks-only scope", async () => {
  for (const [contextId, stockOnly] of [["cash-only-client",false], [stockContext,true]]) {
    const input = {message:"保留虚构现金客户",context:getContext(contextId),currentSql:"SELECT 1"};
    const output = await generateSql(input,{...settings,V2_LOCAL_STOCK_CASH_SQL_STAGES:"false",V2_LOCAL_HOLDINGS_SQL_STAGES:"true"},
      async (_url, request) => {
        const body = JSON.parse(request.body);
        assert.ok(body.response_format.schema.anyOf[0].properties.positionRowsSql);
        assert.doesNotMatch(request.body, /CLIENT-004|"expected"/);
        return reply({requirement:syntheticSqlRequirement(input).requirement,positionRowsSql:rows,explanation:"授权持仓明细"});
      });
    assert.equal(output.sql, compileHoldingsRows(rows,{stockOnly}));
    assert.equal(output.sql.includes("p.asset_class = '股票'"), stockOnly);
    assert.match(output.sql, /FROM eligible_clients c\s+LEFT JOIN position_totals p.+\s+LEFT JOIN cash_totals b/);
    assert.match(output.sql, /COALESCE\(p\.holding_market_value, 0\) \+ COALESCE\(b\.available_cash, 0\)/);
  }
});
