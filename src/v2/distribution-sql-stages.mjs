import { layoutTokens } from "./sql-repair-progress.mjs";

export const distributionRowsInstruction =
  "positionRowsSql 只写一个明细 SELECT，读取已限定在本次交易日和顾问范围的 authorized_positions。明细与最终结果是两个阶段。明细必须投影 position_id、client_id、security_code、market_value 及本次分类字段，沿用原字段名。分类整理、去重、汇总、空持仓和占比由平台组装。";

export function compileDistributionRows(value, dimension) {
  if (!["asset_class", "industry"].includes(dimension) || typeof value !== "string" || value.length > 1200)
    throw new Error("Invalid distribution position stage");
  const sql = value.trim().replace(/;$/, "").trimEnd(), tokens = layoutTokens(sql);
  if (tokens?.[0]?.[0].toUpperCase() !== "SELECT")
    throw new Error("Invalid distribution position stage");
  const words = tokens.map(([token]) => token.toUpperCase());
  const from = words.indexOf("FROM");
  const tail = words.slice(from + 1);
  const alias = /^[A-Z_][A-Z0-9_]*$/;
  const selectedPositions = tail[0] === "AUTHORIZED_POSITIONS" || tail[0] === "`AUTHORIZED_POSITIONS`";
  if (from < 2 || words.lastIndexOf("FROM") !== from || words.lastIndexOf("SELECT") !== 0 || !selectedPositions ||
      !(tail.length === 1 || tail.length === 2 && alias.test(tail[1]) ||
        tail.length === 3 && tail[1] === "AS" && alias.test(tail[2])))
    throw new Error("Invalid distribution position source");
  const qualifier = tail.length === 1 ? "AUTHORIZED_POSITIONS" : tail.at(-1);
  const columns = words.slice(1, from).join(" ").split(",").map(part => {
    const projection = part.trim().split(" . ");
    if (projection.length > 2 || projection.length === 2 && projection[0] !== qualifier)
      throw new Error("Invalid distribution position column");
    return projection.at(-1).replace(/^`([A-Z0-9_]+)`$/, "$1");
  });
  const expected = ["POSITION_ID", "CLIENT_ID", "SECURITY_CODE", "MARKET_VALUE", dimension.toUpperCase()];
  if (columns.length !== expected.length || !expected.every(column => columns.includes(column)))
    throw new Error("Invalid distribution position columns");
  let depth = 0;
  for (const [token] of tokens) {
    if (token === ";" || token.startsWith("--") || token.startsWith("/*"))
      throw new Error("Invalid distribution position stage delimiter");
    if (token === "(") depth++;
    if (token === ")" && --depth < 0) throw new Error("Invalid distribution position stage boundary");
  }
  if (depth !== 0) throw new Error("Invalid distribution position stage boundary");
  return `WITH distribution_clients AS (
  SELECT DISTINCT client_id FROM accounts WHERE advisor_id = '{{advisor_id}}'
), authorized_positions AS (
  SELECT p.position_id, p.client_id, p.security_code, p.market_value, p.${dimension}
  FROM positions p JOIN distribution_clients c ON p.client_id = c.client_id
  WHERE p.trade_date = '{{trade_date}}'
), model_position_rows AS (
  ${sql}
), distribution_positions AS (
  SELECT DISTINCT position_id, client_id,
    CASE WHEN ${dimension} IS NULL OR TRIM(${dimension}) = '' THEN '未分类' ELSE TRIM(${dimension}) END AS category,
    CASE WHEN security_code IS NULL OR TRIM(security_code) = '' THEN NULL ELSE TRIM(security_code) END AS security_code,
    COALESCE(market_value, CAST(0 AS DECIMAL(38,2))) AS market_value
  FROM model_position_rows
), distribution_groups AS (
  SELECT client_id, category, SUM(market_value) AS holding_market_value, COUNT(DISTINCT security_code) AS security_count
  FROM distribution_positions GROUP BY client_id, category
), distribution_totals AS (
  SELECT client_id, SUM(holding_market_value) AS total_value FROM distribution_groups GROUP BY client_id
)
SELECT c.client_id, '{{trade_date}}' AS trade_date, COALESCE(g.category,'未持仓') AS ${dimension},
  CAST(COALESCE(g.holding_market_value,0) AS DECIMAL(38,2)) AS holding_market_value,
  COALESCE(g.security_count,0) AS security_count,
  CAST(CASE WHEN t.total_value > 0 THEN ROUND(g.holding_market_value/t.total_value,6) ELSE 0 END AS DECIMAL(20,6)) AS market_value_ratio
FROM distribution_clients c LEFT JOIN distribution_groups g ON c.client_id=g.client_id
LEFT JOIN distribution_totals t ON c.client_id=t.client_id ORDER BY c.client_id,${dimension}`;
}
