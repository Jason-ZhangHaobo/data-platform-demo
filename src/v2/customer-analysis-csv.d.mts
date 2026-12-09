import type {CustomerAssetAnalysis} from './customer-asset-analysis-client.mjs';
import type {PrivateBatchCustomerAnalysis} from './private-batch-customer-analysis-client.mjs';

type CsvFile = {name:string;content:string};
export function displayHoldingRatio(ratio:string):string;
export function customerAnalysisSourceLabel(source:CustomerAssetAnalysis['source']):string;
export function customerAnalysisLabels(customers:CustomerAssetAnalysis['customers']):Map<string,string>;
export function customerAnalysisCsv(verified:CustomerAssetAnalysis, customerKey:string, displayedDigest:string):CsvFile;
export function privateBatchCustomerCsv(verified:PrivateBatchCustomerAnalysis, customerKey:string, displayedDigest:string):CsvFile;
