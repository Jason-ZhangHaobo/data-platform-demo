import {checkedCustomerMetrics} from './customer-asset-analysis-client.mjs';
import {privateBatchCustomerAnalysisPath} from './private-batch-report-request.mjs';
import {reportEvidenceDigest} from './report-provenance-client.mjs';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => record(value) && Object.keys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field));
const matchesFields = (value, expected) => exact(value,Object.keys(expected)) &&
  Object.entries(expected).every(([key,original])=>value[key]===original);
const invalid = () => Error('客户分析与原批次、快照或汇总金额未能对应。');
const cents = value => BigInt(value.replace('.',''));

// The caller obtains the independently checked original summary from the summary reader.
export async function checkedPrivateBatchCustomerAnalysis(value, summary) {
  if (!exact(value,['protocol','scope','source','context','summaryDigest','provenance','customers','digest']) ||
      value.protocol!=='shuduo-private-batch-customer-analysis/v1' || value.scope!=='PRIVATE_CLOUD_TEST' ||
      !hash(value.digest) || !hash(value.provenance?.fixturesSha256) || value.summaryDigest!==summary.digest ||
      !matchesFields(value.source,summary.source) || !matchesFields(value.context,summary.context)) throw invalid();

  const {fixturesSha256,...provenance}=value.provenance;
  if (!matchesFields(provenance,summary.provenance) || !Array.isArray(value.customers) ||
      value.customers.length!==summary.provenance.rowCount) throw invalid();
  const customers=checkedCustomerMetrics(value.customers);
  const totals=[['total_assets','totalAssets'],['holding_market_value','holdingMarketValue'],['available_cash','availableCash']];
  for (const [field,customerField] of totals) {
    const metric=summary.metrics.find(item=>item.field===field);
    if (!metric || cents(metric.value)!==customers.reduce((sum,customer)=>sum+cents(customer[customerField]),0n)) throw invalid();
  }
  const {digest,...body}=value;
  if (await reportEvidenceDigest(body)!==digest) throw invalid();
  return value;
}

export async function readPrivateBatchCustomerAnalysis(client, summary) {
  const path=privateBatchCustomerAnalysisPath(summary.source);
  return checkedPrivateBatchCustomerAnalysis(await client.request(path),summary);
}
