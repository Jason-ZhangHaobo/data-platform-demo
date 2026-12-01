import { compileHoldingsRows } from "./holdings-sql-stages.mjs";

export { holdingsPositionFields as stockCashPositionFields } from "./holdings-sql-stages.mjs";

export function compileStockCashRows(positionRowsSql) {
  return compileHoldingsRows(positionRowsSql, { stockOnly: true });
}
