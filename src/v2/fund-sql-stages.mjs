import { createHash } from "node:crypto";
import { layoutTokens } from "./sql-repair-progress.mjs";

export const fundSqlStagesProtocol = "shuduo-fund-sql-stages/v1";
const stages = {
  positionRows: "用 p 表示 fund_positions、a 表示 authorized_portfolios，按 portfolio_id 内连接。输出 p 的 position_id、portfolio_id、fund_code、market_value，只用 p.trade_date = '{{trade_date}}' 和 p.currency = 'CNY' 筛选。a 只有 portfolio_id，授权已筛好。",
  allocationRows: "从 fund_allocations 输出 fund_code、underlying_id、asset_class、allocation_weight，只用 trade_date = '{{trade_date}}' 筛选。",
  coveredAmounts: "用 f 表示 fund_values、w 表示 category_weights，按 fund_code 内连接。输出 f.portfolio_id、w.asset_class 和 f.fund_value * w.weight AS amount。这一段只连接和计算明细，不再筛选、分组或计算占比。",
};
export const fundSqlStagesInstructions = {
  description: "分别写三个普通 SELECT。输出列名和别名按说明。平台已筛选管理人，三个阶段均不使用 manager_id 或具体业务日。去重、精度、组合分母、未穿透敞口、合并汇总和占比由平台编译。",
  stages,
  availableRelations: {
    authorized_portfolios: ["portfolio_id"],
    fund_values: ["portfolio_id", "fund_code", "fund_value"],
    category_weights: ["fund_code", "asset_class", "weight"],
  },
};
export const fundSqlStagesSchema = {
  type: "object",
  properties: Object.fromEntries(Object.keys(stages).map(name => [name, { type: "string", minLength: 8, maxLength: 1200 }])),
  required: Object.keys(stages),
  additionalProperties: false,
};
const digest = value => createHash("sha256").update(value).digest("hex");

function readStage(value) {
  if (typeof value !== "string" || value.length > 1200) throw new Error("Invalid fund SQL stage");
  const sql = value.trim();
  const tokens = layoutTokens(sql);
  if (tokens?.[0]?.[0].toUpperCase() !== "SELECT") throw new Error("Invalid fund SQL stage");
  let depth = 0;
  for (const [token] of tokens) {
    if (token === ";" || token.startsWith("--") || token.startsWith("/*"))
      throw new Error("Invalid fund SQL stage delimiter");
    if (token === "(") depth++;
    if (token === ")" && --depth < 0) throw new Error("Invalid fund SQL stage boundary");
  }
  if (depth !== 0) throw new Error("Invalid fund SQL stage boundary");
  return sql;
}

export function compileFundSqlStages(input, basisDigest) {
  if (!input || Array.isArray(input) || !/^[a-f0-9]{64}$/.test(basisDigest) ||
      Object.keys(input).length !== Object.keys(stages).length)
    throw new Error("Invalid fund SQL stages");
  const modelStages = Object.fromEntries(Object.keys(stages).map(name => [name, readStage(input[name])]));
  const sql = `WITH authorized_portfolios AS (
  SELECT DISTINCT portfolio_id FROM portfolios WHERE manager_id = '{{manager_id}}'
), model_positions AS (
  ${modelStages.positionRows}
), distinct_positions AS (
  SELECT DISTINCT position_id, portfolio_id, fund_code, CAST(market_value AS DECIMAL(18, 2)) AS market_value
  FROM model_positions
), fund_values AS (
  SELECT portfolio_id, fund_code, CAST(SUM(market_value) AS DECIMAL(20, 2)) AS fund_value
  FROM distinct_positions GROUP BY portfolio_id, fund_code
), portfolio_totals AS (
  SELECT portfolio_id, SUM(market_value) AS total_value
  FROM distinct_positions GROUP BY portfolio_id
), model_allocations AS (
  ${modelStages.allocationRows}
), distinct_allocations AS (
  SELECT DISTINCT fund_code, underlying_id, asset_class, CAST(allocation_weight AS DECIMAL(9, 6)) AS allocation_weight
  FROM model_allocations
), category_weights AS (
  SELECT fund_code, asset_class, CAST(SUM(allocation_weight) AS DECIMAL(9, 6)) AS weight
  FROM distinct_allocations GROUP BY fund_code, asset_class
), fund_coverage AS (
  SELECT fund_code, CAST(SUM(weight) AS DECIMAL(9, 6)) AS weight
  FROM category_weights GROUP BY fund_code
), model_covered AS (
  ${modelStages.coveredAmounts}
), contributions AS (
  SELECT portfolio_id, asset_class, amount FROM model_covered
  UNION ALL
  SELECT f.portfolio_id, '未穿透' AS asset_class, f.fund_value * (1 - COALESCE(c.weight, 0)) AS amount
  FROM fund_values f LEFT JOIN fund_coverage c ON f.fund_code = c.fund_code
  WHERE COALESCE(c.weight, 0) < 1
), grouped_exposure AS (
  SELECT portfolio_id, asset_class, SUM(amount) AS amount
  FROM contributions GROUP BY portfolio_id, asset_class
)
SELECT e.portfolio_id, '{{trade_date}}' AS trade_date, e.asset_class,
  CAST(e.amount AS DECIMAL(20, 2)) AS exposure_amount,
  CAST(CASE WHEN t.total_value > 0 THEN ROUND(e.amount / t.total_value, 6) ELSE 0 END AS DECIMAL(12, 6)) AS exposure_ratio
FROM grouped_exposure e JOIN portfolio_totals t ON e.portfolio_id = t.portfolio_id
ORDER BY e.portfolio_id, e.asset_class`;
  const source = { protocol: fundSqlStagesProtocol, basisDigest, stageDigest: digest(JSON.stringify(modelStages)), sqlHash: digest(sql) };
  return { sql, modelStages, source };
}

export function verifiedFundSqlGeneration(saved, sql, basisDigest) {
  if (saved?.protocol !== fundSqlStagesProtocol || Object.keys(saved).length !== 5 ||
      saved.basisDigest !== basisDigest) return;
  try {
    const compiled = compileFundSqlStages(saved.stages, basisDigest);
    if (compiled.sql === sql && compiled.source.sqlHash === saved.sqlHash &&
        compiled.source.stageDigest === saved.stageDigest) return compiled.source;
  } catch {
    // Invalid staged SQL must not be dispatched or included in a delivery.
  }
}
