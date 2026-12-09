import {holdingsContextIds,holdingsValidationContractId,stockCashContextIds,stockCashValidationContractId} from './holdings-validation-catalog.mjs';
import {distributionMetadataForContext} from './output-contract-metadata.mjs';
import {fundRequirementScope} from './fund-requirement-contract.mjs';

const holdingsFields=Object.freeze(['client_id','holding_market_value','available_cash','total_assets','security_count']);
const issueKinds=Object.freeze(['VALUE_MISMATCH','INVALID_NUMBER','CLIENT_COUNT','DUPLICATE_CLIENT','CLIENT_SCOPE','OUTPUT_FIELDS']);
const distributionKinds=Object.freeze([...issueKinds,'ROW_COUNT','DUPLICATE_KEY','GROUP_SCOPE','DECIMAL_RANGE']);

export function sqlRepairContract(contextId) {
  if(holdingsContextIds.includes(contextId))return {id:holdingsValidationContractId,contextIds:holdingsContextIds,fields:holdingsFields,issueKinds};
  if(stockCashContextIds.includes(contextId))return {id:stockCashValidationContractId,contextIds:stockCashContextIds,fields:holdingsFields,issueKinds};
  const distribution=distributionMetadataForContext(contextId);
  if(distribution)return {id:distribution.id,contextIds:distribution.contextIds,fields:distribution.fields.map(f=>f.name),issueKinds:distributionKinds};
  const fund=fundRequirementScope(contextId);
  if(fund)return {id:fund.id,contextIds:[contextId],fields:fund.metrics.map(m=>m.field),issueKinds};
}
