import { isAbsolute } from "node:path";
import { readCheckpoint } from "./live-lifecycle-checkpoint.mjs";

const manifestPaths = ["checkpoint", "completionPath", "nextPath", "nextCompletionPath", "recordsPath"];
const casesStatuses = new Set([
  "CLOUD_CHAIN_VERIFIED", "CLOUD_FAILURE_SETTLED", "HUMAN_ASSISTED_OR_NON_NATIVE", "PROVENANCE_UNCONFIRMED",
  "TEST_HARNESS", "ORIGINAL_CHECKPOINT", "SOURCE_VERIFIED", "SOURCE_FAILED", "WAITING_FOR_SOURCE", "NOT_STARTED",
]);
const stages = new Set([
  "PREPARED", "CREATION_UNCONFIRMED", "DEVELOPMENT_PENDING", "DELIVERY_PENDING", "DELIVERY_UNCONFIRMED",
  "REHEARSAL_PENDING", "REHEARSAL_UNCONFIRMED", "REHEARSAL_FAILURE_UNSETTLED", "REVIEW_PENDING", "CANCELLED",
  "PUBLICATION_UNCONFIRMED", "PUBLICATION_FAILURE_UNSETTLED", "MONITORING_PENDING", "MONITORING_UNCONFIRMED", "CONSUMPTION_PENDING",
  "CONSUMPTION_UNCONFIRMED", "COMPLETION_RECEIPT_PENDING",
]);

export async function invitedCloudEvaluationOverview(manifestPath) {
  if (manifestPath === undefined) return;
  try {
    const {state:manifest} = readCheckpoint(manifestPath,{privateFile:true});
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest) ||
        !Object.hasOwn(manifest,"checkpoint") || Object.entries(manifest).some(([key,value]) =>
          !manifestPaths.includes(key) || typeof value !== "string" || !isAbsolute(value)))
      return {status:"UNCONFIRMED"};
    const {checkpoint,...paths}=manifest;
    const {readCloudV3Run}=await import("./cloud-v3-run.mjs");
    const run=readCloudV3Run(checkpoint,{...paths,requireHttps:true});
    return {
      status:"VERIFIED", evidenceScope:"OFFLINE_INVITED_CLOUD_RECEIPTS",
      caseCount:run.expectedCaseCount, verifiedCaseCount:run.verifiedCloudCaseCount,
      directAutonomousSuccesses:run.score.directAutonomousSuccesses,
      directAutonomousCompletionRate:run.score.directAutonomousCompletionRate,
      targetRequired:run.score.requiredSuccesses, targetRate:run.score.targetRate, nextCaseId:run.nextCaseId,
      cases:run.cases.map(({caseId,status,checkpointStage,monitoringObservation})=>({caseId,
        status:casesStatuses.has(status)?status:"UNCONFIRMED",
        ...(checkpointStage!==undefined && {stage:stages.has(checkpointStage)?checkpointStage:"UNCONFIRMED"}),
        ...(monitoringObservation && {monitoringObservation:{
          observedAt:monitoringObservation.observedAt,
          batches:monitoringObservation.batches.map(({status,stage})=>({status,...(stage ? {stage} : {})})),
        }}),
      })),
    };
  } catch {
    // Paths and verifier diagnostics can contain private operator input.
    return {status:"UNCONFIRMED"};
  }
}
