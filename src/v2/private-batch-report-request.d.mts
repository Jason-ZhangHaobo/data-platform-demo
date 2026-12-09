import type { PublishedReportBinding } from "./published-report-request.mjs";
export const privateBatchReportRoute: string;
export const privateBatchCustomerAnalysisRoute: string;
export function privateBatchCustomerAnalysisPath(source: PublishedReportBinding): string;
export function privateBatchReportPath(source: PublishedReportBinding, downloadDigest?: string): string;
export function privateBatchReportQuery(params: URLSearchParams): {source: PublishedReportBinding; downloadDigest: string | null};
export const privateBatchCustomerCsvRoute: string;
export function privateBatchCustomerCsvQuery(params: URLSearchParams): {source: PublishedReportBinding; customerKey: string; analysisDigest: string};
export function privateBatchCustomerCsvPath(source: PublishedReportBinding, customerKey: string, analysisDigest: string): string;
