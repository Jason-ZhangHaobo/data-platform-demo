import { checkedPositionProjection } from "./authorized-position-rows.mjs";

export const holdingsPositionFields = Object.freeze(["position_id", "client_id", "security_code", "market_value"]);

export function compileHoldingsRows(positionRowsSql, { stockOnly = false } = {}) {
  const sql = checkedPositionProjection(positionRowsSql, holdingsPositionFields);
  return `WITH eligible_clients AS (
  SELECT DISTINCT client_id FROM accounts WHERE advisor_id = '{{advisor_id}}'
), authorized_positions AS (
  SELECT p.position_id, p.client_id, p.security_code, p.market_value
  FROM positions p JOIN eligible_clients c ON p.client_id = c.client_id
  WHERE p.trade_date = '{{trade_date}}'${stockOnly ? " AND p.asset_class = '股票'" : ""}
), model_position_rows AS (
  ${sql}
), deduplicated_positions AS (
  SELECT DISTINCT position_id, client_id, security_code, market_value FROM model_position_rows
), position_totals AS (
  SELECT client_id, SUM(COALESCE(market_value, 0)) AS holding_market_value,
    COUNT(DISTINCT security_code) AS security_count
  FROM deduplicated_positions GROUP BY client_id
), cash_totals AS (
  SELECT b.client_id, SUM(COALESCE(b.available_cash, 0)) AS available_cash
  FROM cash b JOIN eligible_clients c ON b.client_id = c.client_id
  WHERE b.trade_date = '{{trade_date}}' GROUP BY b.client_id
)
SELECT c.client_id,
  CAST(COALESCE(p.holding_market_value, 0) AS DECIMAL(18,2)) AS holding_market_value,
  CAST(COALESCE(b.available_cash, 0) AS DECIMAL(18,2)) AS available_cash,
  CAST(COALESCE(p.holding_market_value, 0) + COALESCE(b.available_cash, 0) AS DECIMAL(18,2)) AS total_assets,
  COALESCE(p.security_count, 0) AS security_count
FROM eligible_clients c
LEFT JOIN position_totals p ON c.client_id = p.client_id
LEFT JOIN cash_totals b ON c.client_id = b.client_id
ORDER BY c.client_id`;
}
