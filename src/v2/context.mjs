import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { encodingPreferences } from "./static-response.mjs";
import {distributionContextIds,distributionContext,distributionFamilyForContext,distributionReferenceSql,outputContractForContext} from "./output-contracts.mjs";
import { fundContext, fundFamily, fundOutputContract, fundReferenceSql } from "./fund-lookthrough.mjs";
import { isFundContext, fundContextIds } from "./fund-contexts.mjs";
const base = JSON.parse(
  readFileSync(
    new URL("../../fixtures/holdings/context.json", import.meta.url),
  ),
);
export const referenceSql = readFileSync(
  new URL("../../fixtures/holdings/reference.sql", import.meta.url),
  "utf8",
);
const stockCashReferenceSql = readFileSync(
  new URL("../../fixtures/holdings/stock-cash-reference.sql", import.meta.url),
  "utf8",
);
const stockCashDefinition =
  "股票持仓＋可用现金 = 去重股票持仓市值 + 客户可用现金，不等于客户全资产。仅统计 asset_class = '股票' 的持仓；按客户与交易日聚合，股票证券数量按代码去重，现金独立聚合后关联，保留仅有现金客户，空金额按 0 处理。";
// Reviewed answers are literal fixtures, independent of either reference SQL.
const stockCashVariants = {
  "stock-cash-t1": {
    sourceId: "holdings-t1",
    name: "股票持仓＋可用现金 T+1（非客户全资产）",
    expected: [
      { client_id: "CLIENT-001", holding_market_value: "1000.00", available_cash: "300.00", total_assets: "1300.00", security_count: 1 },
      { client_id: "CLIENT-002", holding_market_value: "750.00", available_cash: "200.00", total_assets: "950.00", security_count: 1 },
    ],
  },
  "stock-cash-cash-change": {
    sourceId: "cash-change",
    name: "股票持仓＋可用现金 · 现金变更（非客户全资产）",
    expected: [
      { client_id: "CLIENT-001", holding_market_value: "1000.00", available_cash: "800.00", total_assets: "1800.00", security_count: 1 },
      { client_id: "CLIENT-002", holding_market_value: "750.00", available_cash: "200.00", total_assets: "950.00", security_count: 1 },
    ],
  },
  "stock-cash-duplicate-position": {
    sourceId: "duplicate-position",
    name: "股票持仓＋可用现金 · 重复持仓（非客户全资产）",
    expected: [
      { client_id: "CLIENT-001", holding_market_value: "1000.00", available_cash: "300.00", total_assets: "1300.00", security_count: 1 },
      { client_id: "CLIENT-002", holding_market_value: "750.00", available_cash: "200.00", total_assets: "950.00", security_count: 1 },
    ],
  },
  "stock-cash-equal-value-positions": {
    sourceId: "equal-value-positions",
    name: "股票持仓＋可用现金 · 同额不同持仓（非客户全资产）",
    expected: [
      { client_id: "CLIENT-001", holding_market_value: "2000.00", available_cash: "300.00", total_assets: "2300.00", security_count: 1 },
      { client_id: "CLIENT-002", holding_market_value: "750.00", available_cash: "200.00", total_assets: "950.00", security_count: 1 },
    ],
  },
  "stock-cash-cash-only-client": {
    sourceId: "cash-only-client",
    name: "股票持仓＋可用现金 · 仅有现金客户（非客户全资产）",
    expected: [
      { client_id: "CLIENT-001", holding_market_value: "1000.00", available_cash: "300.00", total_assets: "1300.00", security_count: 1 },
      { client_id: "CLIENT-002", holding_market_value: "750.00", available_cash: "200.00", total_assets: "950.00", security_count: 1 },
      { client_id: "CLIENT-004", holding_market_value: "0.00", available_cash: "100.00", total_assets: "100.00", security_count: 0 },
    ],
  },
};
export function getContext(id = "holdings-t1") {
  if (isFundContext(id)) return fundContext(id);
  if (distributionContextIds.includes(id)) return distributionContext(id,getContext);
  if (Object.hasOwn(stockCashVariants, id)) {
    const variant = stockCashVariants[id];
    const value = getContext(variant.sourceId);
    value.id = id;
    value.name = variant.name;
    value.definition = stockCashDefinition;
    value.expected = structuredClone(variant.expected);
    return value;
  }
  const value = structuredClone(base);
  if (id === "cash-change") {
    value.id = id;
    value.name = "客户资产 · 现金变更";
    value.tables.find((t) => t.name === "cash").rows[0][1] = "800.00";
    value.expected[0].available_cash = "800.00";
    value.expected[0].total_assets = "2300.00";
  } else if (id === "duplicate-position") {
    value.id = id;
    value.name = "客户资产 · 重复持仓";
    const rows = value.tables.find((t) => t.name === "positions").rows;
    rows.push([...rows[0]]);
  } else if (id === "equal-value-positions") {
    value.id = id;
    value.name = "客户资产 · 同额不同持仓";
    const rows = value.tables.find((t) => t.name === "positions").rows;
    rows.push(["POS-DISTINCT", ...rows[0].slice(1)]);
    value.expected[0].holding_market_value = "2500.00";
    value.expected[0].total_assets = "2800.00";
  } else if (id === "cash-only-client") {
    value.id = id;
    value.name = "客户资产 · 仅有现金客户";
    value.tables
      .find((t) => t.name === "accounts")
      .rows.push(["CLIENT-004", value.advisorId]);
    value.tables
      .find((t) => t.name === "cash")
      .rows.push(["CLIENT-004", "100.00", value.businessDate]);
    value.expected.push({
      client_id: "CLIENT-004",
      holding_market_value: "0.00",
      available_cash: "100.00",
      total_assets: "100.00",
      security_count: 0,
    });
  } else if (id !== base.id) return undefined;
  return value;
}
export function publicContext(id) {
  const { expected, ...context } = getContext(id);
  if (isFundContext(id)) return {
    ...context, referenceSql: fundReferenceSql, validationFamily: fundFamily(id), outputContract: fundOutputContract(),
    capabilities: { classicSql: true, agentDevelopment: false, fundPreparation: true, delivery: true, publication: false, dataServices: false, scope: "LOCAL_ONLY" },
  };
  return {
    ...context,
    referenceSql: referenceSqlForContext(id),
    validationFamily: validationFamilyForContext(id),
    ...(context.outputContractId ? {outputContract:outputContractForContext(id),capabilities:{classicSql:true,agentDevelopment:true,delivery:true,publication:true,dataServices:false,scope:"LOCAL_ONLY"}} : {}),
  };
}
export const contextIds = [
  "holdings-t1",
  "cash-change",
  "duplicate-position",
  "equal-value-positions",
  "cash-only-client",
];
export const validationContractId =
  "securities-assets-five-fixtures-2026-09-14";
const stockCashContextIds = Object.keys(stockCashVariants);
export function otherHoldingsScope(id) {
  if (Object.hasOwn(stockCashVariants,id)) return stockCashVariants[id].sourceId;
  return stockCashContextIds.find(candidate=>stockCashVariants[candidate].sourceId===id);
}
export const allContextIds = [...contextIds, ...stockCashContextIds];
export const publicV2Contexts = () => allContextIds.map(publicContext);
function agentContextMetadata(contexts) {
  return contexts.map(({ id, name, definition, businessDate, tables, validationFamily, capabilities, outputContract }) => ({
    id, name, definition, businessDate, validationFamily,
    tables: tables.map(({ name, columns }) => ({ name, columns })),
    ...(capabilities ? { capabilities } : {}),
    ...(outputContract ? { outputContract } : {}),
  }));
}
export function createAgentContextResponse(getContexts) {
  let payload;
  return (req, res) => {
    if (req.url !== "/api/v2/contexts?view=agent") return false;
    if (res.destroyed || res.writableEnded) return true;
    const preference = encodingPreferences(req.headers["accept-encoding"]);
    const gzip = preference.gzip > 0 && (!preference.identityExplicit || preference.gzip >= preference.identity);
    const headers = { "Cache-Control": "no-store", Vary: "Accept-Encoding", "X-Content-Type-Options": "nosniff" };
    if (!gzip && preference.identity === 0) {
      res.writeHead(406, { ...headers, "Content-Length": "0" });
      res.end();
      return true;
    }
    if (!payload) {
      const identity = Buffer.from(JSON.stringify(agentContextMetadata(getContexts())));
      payload = { identity, gzip: gzipSync(identity) };
    }
    const body = gzip ? payload.gzip : payload.identity;
    res.writeHead(200, {
      ...headers, "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(body.length), ...(gzip ? { "Content-Encoding": "gzip" } : {}),
    });
    res.end(body);
    return true;
  };
}
export const servePublicAgentContext = createAgentContextResponse(publicV2Contexts);
export const classicContextIds = [...allContextIds, ...distributionContextIds, ...fundContextIds];
const validationFamilies = [
  {
    id: validationContractId,
    contextIds: [...contextIds],
    name: "客户全品类持仓＋可用现金",
    definitionVersion: 1,
    metricLabels: {
      client_id: "客户编号",
      holding_market_value: "持仓市值",
      available_cash: "可用现金",
      total_assets: "客户总资产（持仓＋可用现金）",
      security_count: "证券数量（按代码去重）",
    },
  },
  {
    id: "securities-stock-cash-five-fixtures-v1",
    contextIds: stockCashContextIds,
    name: "股票持仓＋可用现金（非客户全资产）",
    definitionVersion: 1,
    metricLabels: {
      client_id: "客户编号",
      holding_market_value: "股票持仓市值",
      available_cash: "可用现金",
      total_assets: "股票持仓＋可用现金（非客户全资产）",
      security_count: "股票证券数量（按代码去重）",
    },
  },
];
export function validationFamilyForContext(id) {
  if (isFundContext(id)) return fundFamily(id);
  const family = validationFamilies.find((item) => item.contextIds.includes(id));
  return family ? structuredClone(family) : distributionFamilyForContext(id);
}
export function referenceSqlForContext(id) {
  if (isFundContext(id)) return fundReferenceSql;
  if (contextIds.includes(id)) return referenceSql;
  if (stockCashContextIds.includes(id)) return stockCashReferenceSql;
  return distributionReferenceSql(id);
}
