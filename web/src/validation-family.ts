// Display-side known contracts. Server-side family and artifact checks remain authoritative.
import {syncSqlContextId,syncSqlContractId} from '../../src/v2/sync-sql-contract.mjs';
export type ValidationFamily = {id:string;contextIds:string[];name?:string;definitionVersion?:number;metricLabels?:Record<string,string>};
const legacyIds=["holdings-t1","cash-change","duplicate-position","equal-value-positions","cash-only-client"];
const stockIds=["stock-cash-t1","stock-cash-cash-change","stock-cash-duplicate-position","stock-cash-equal-value-positions","stock-cash-cash-only-client"];
export function validationFamilyForContextId(contextId?:string,contractId?:string):ValidationFamily|undefined{
  if(contextId===syncSqlContextId&&contractId===syncSqlContractId)return{id:syncSqlContractId,contextIds:[...legacyIds],name:'冻结同步持仓'};
  if(contextId===undefined||legacyIds.includes(contextId))return{id:"securities-assets-five-fixtures-2026-09-14",contextIds:[...legacyIds]};
  if(stockIds.includes(contextId))return{id:"securities-stock-cash-five-fixtures-v1",contextIds:[...stockIds]};
  for(const [dimension,label] of [["asset-class","资产类别"],["industry","行业标签"]]){
    const ids=["t1","duplicate","equal","cash-only","unclassified-zero"].map(s=>`holdings-${dimension}-${s}`);
    if(ids.includes(contextId))return{id:`securities-holdings-${dimension}-distribution-v1`,contextIds:ids,name:`持仓${label}分布（不含现金）`};
  }
  return undefined;
}
export function regressionsMatchFamily(validation:{passed?:boolean;contractId?:string;regressions?:{contextId:string;passed:boolean}[]}|undefined,family:ValidationFamily|undefined):boolean{
  const cases=validation?.regressions;
  return Boolean(family&&validation?.passed===true&&(validation.contractId===undefined||validation.contractId===family.id)&&
    Array.isArray(cases)&&cases.length===family.contextIds.length&&cases.every(c=>c&&typeof c.contextId==="string")&&new Set(cases.map(c=>c.contextId)).size===family.contextIds.length&&
    family.contextIds.every(id=>cases.some(c=>c.contextId===id&&c.passed===true)));
}
export function supportsBatchCustomerAnalysis(contextId:string){
  return legacyIds.includes(contextId)||stockIds.includes(contextId);
}
