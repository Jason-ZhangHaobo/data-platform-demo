import assert from "node:assert/strict";
import test from "node:test";
import { getContext } from "../../src/v2/context.mjs";
import { fundContextId } from "../../src/v2/fund-contexts.mjs";
import { compileFundSqlStages } from "../../src/v2/fund-sql-stages.mjs";
import { generateSql } from "../../src/v2/model.mjs";
import { sqlRequirementBasis } from "../../src/v2/sql-requirements.mjs";

const context = getContext(fundContextId), message = "按登记交易日计算人民币基金组合单层穿透";
const basis = sqlRequirementBasis(message, context);
const input = { message, context, fundBasisDigest: basis.digest };
const stages = {
  positionRows: "SELECT p.position_id, p.portfolio_id, p.fund_code, p.market_value FROM fund_positions p JOIN authorized_portfolios a ON p.portfolio_id=a.portfolio_id WHERE p.trade_date='{{trade_date}}' AND p.currency='CNY'",
  allocationRows: "SELECT fund_code, underlying_id, asset_class, allocation_weight FROM fund_allocations WHERE trade_date='{{trade_date}}'",
  coveredAmounts: "SELECT f.portfolio_id, w.asset_class, (f.fund_value * w.weight) AS amount FROM fund_values f JOIN category_weights w ON f.fund_code=w.fund_code",
};
const development = { kind: "DEVELOPMENT", basisDigest: basis.digest, summary: "登记基金组合单层敞口",
  grain: basis.grain, metrics: basis.metrics.map(({field,label,sourceFields}) => ({field,meaning:label,sourceFields})),
  constraints: basis.constraints };
const env = { V2_MODEL_BASE_URL: "https://127.0.0.1:9050/v1", DASHSCOPE_API_KEY: "fictional",
  V2_LOCAL_FUND_SQL_STAGES: "true", V2_LOCAL_DEVELOPMENT: "true", V2_SQL_MODEL_USE_JSON_SCHEMA: "true" };
const reply = body => Response.json({ choices: [{ message: { content: JSON.stringify(body) } }], usage: { total_tokens: 134 } });

test("fund compilation keeps model stages and computes the denominator before joining allocations", () => {
  const outcome = compileFundSqlStages(stages, basis.digest);
  for (const sql of Object.values(stages)) assert.ok(outcome.sql.includes(sql));
  assert.match(outcome.sql, /portfolio_totals AS \(\s*SELECT portfolio_id, SUM\(market_value\) AS total_value\s*FROM distinct_positions GROUP BY portfolio_id/);
  assert.match(outcome.sql, /FROM grouped_exposure e JOIN portfolio_totals t/);
  assert.equal(outcome.source.basisDigest, basis.digest);
  const reordered = compileFundSqlStages({ ...stages, allocationRows: stages.allocationRows.replace("fund_code, underlying_id", "underlying_id, fund_code") }, basis.digest);
  assert.notEqual(outcome.source.stageDigest, reordered.source.stageDigest);
  assert.notEqual(outcome.source.sqlHash, reordered.source.sqlHash);
  for (const invalid of ["SELECT 1; SELECT 2", "SELECT 1), other AS (SELECT 2", "SELECT (1", "SELECT 1 -- escaped wrapper", "SELECT 1 /* open", "CREATE TABLE x"]) {
    assert.throws(() => compileFundSqlStages({ ...stages, coveredAmounts: invalid }, basis.digest));
  }
  assert.throws(() => compileFundSqlStages({ ...stages, extra: "SELECT 1" }, basis.digest));
});

test("the loopback provider authors and can repair stages without seeing sample rows", async () => {
  const mocked = async (_url, options) => {
    const payload = JSON.parse(options.body), prompt = JSON.parse(payload.messages.at(-1).content);
    assert.ok(payload.response_format.schema.anyOf[0].properties.fundStages);
    assert.deepEqual(prompt.previousFundStages, stages);
    assert.equal(prompt.currentSql, undefined);
    assert.deepEqual(prompt.context.parameters, { trade_date: "{{trade_date}}" });
    assert.ok(prompt.context.tables.every(table => !Object.hasOwn(table, "rows")));
    return reply({ requirement: development, fundStages: stages, explanation: "使用独立分母" });
  };
  const expected = compileFundSqlStages(stages, basis.digest);
  const value = await generateSql({ ...input, currentSql: expected.sql, previousFundStages: stages, error: "测试修正" }, env, mocked);
  assert.equal(value.sql, expected.sql);
  assert.equal(value.usage.total_tokens, 134);
  assert.deepEqual(value.fundSqlGeneration, { ...expected.source, stages });
  await assert.rejects(() => generateSql({ ...input, currentSql: "SELECT 1", previousFundStages: stages }, env,
    () => assert.fail("Mismatched stages must not be sent")), { code: "MODEL_CONFIG_INVALID" });
  await assert.rejects(() => generateSql(input, env, () => reply({ requirement: development, sql: "SELECT 1" })),
    { code: "MODEL_RESPONSE_INVALID" });
});

test("fund clarification and ordinary providers keep their existing execution boundaries", async () => {
  const clarified = await generateSql(input, env, () => reply({
    requirement: { kind: "CLARIFICATION_REQUIRED", basisDigest: basis.digest, summary: "粒度待确认", question: "是否按原组合统计？" },
    fundStages: null, explanation: "需要确认粒度",
  }));
  assert.equal(clarified.sql, undefined);
  assert.equal(clarified.fundSqlGeneration, undefined);
  const legacy = await generateSql(input, { ...env, V2_MODEL_BASE_URL: "https://example.invalid" }, (_url, options) => {
    const properties = JSON.parse(options.body).response_format.schema.anyOf[0].properties;
    assert.ok(properties.sql);
    assert.equal(properties.fundStages, undefined);
    return reply({ requirement: development, sql: "SELECT 1", explanation: "原 SQL 协议" });
  });
  assert.equal(legacy.sql, "SELECT 1");
  assert.equal(legacy.fundSqlGeneration, undefined);
});
