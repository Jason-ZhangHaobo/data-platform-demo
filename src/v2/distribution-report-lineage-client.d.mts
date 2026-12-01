import type { PublishedReportBinding } from './published-report-request.mjs';
import type { PublishedReportReceipt } from './published-report-client.mjs';

export type DistributionReportLineage = {
 protocol:'shuduo-distribution-report-lineage/v1'; scope:'LOCAL_TEST_ONLY'; requestId:string;
 source:PublishedReportBinding;
 report:{id:string; versionId:string; runId:string; resultHash:string; configHash:string};
 snapshot:{id:string; datasetId:string; assetId:string; contractId:string; rowCount:number; contentHash:string; fields:string[]};
 release:{id:string; packageDigest:string; businessDate:string; metadataHash:string; modelClassification:string; engineClassification:string};
 batch:{id:string; sequence:1|2; status:'SUCCEEDED'; engineVersion:string; scheduledAt:string; triggeredAt:string;
   startedAt:string; finishedAt:string; monitorEvent:{id:string; observedAt:string; type:'BATCH_SUCCEEDED'}};
 publicDeployed:false; agentIndependentE2E:false; integrity:'SHA256_LOCAL_RECORD_NOT_THIRD_PARTY_SIGNATURE'; digest:string;
};
export function checkedDistributionReportLineage(value:unknown, expected?:{
 requestId?:string; source?:PublishedReportBinding; receipt?:PublishedReportReceipt; digest?:string;
}):Promise<DistributionReportLineage>;
