import type {CustomerAssetAnalysis} from './customer-asset-analysis-client.mjs';
import type {PrivateBatchSummary} from './private-batch-report-client.mjs';

export type PrivateBatchCustomerAnalysis = {
  protocol:'shuduo-private-batch-customer-analysis/v1';
  scope:'PRIVATE_CLOUD_TEST';
  source:PrivateBatchSummary['source'];
  context:PrivateBatchSummary['context'];
  provenance:PrivateBatchSummary['provenance'] & {fixturesSha256:string};
  summaryDigest:string;
  customers:CustomerAssetAnalysis['customers'];
  digest:string;
};

export function checkedPrivateBatchCustomerAnalysis(value:unknown, summary:PrivateBatchSummary):Promise<PrivateBatchCustomerAnalysis>;
export function readPrivateBatchCustomerAnalysis(client:{request(path:string):Promise<unknown>}, summary:PrivateBatchSummary):Promise<PrivateBatchCustomerAnalysis>;

export function readPrivateBatchCustomerCsv(client:{request(path:string):Promise<unknown>}, selection:{
  source:PrivateBatchSummary['source']; customerKey:string; analysisDigest:string;
}):Promise<{name:string;content:string}>;
