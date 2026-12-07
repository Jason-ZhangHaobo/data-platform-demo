import { comparePublicationHistoryEvidence } from "../../src/v2/publication-history-evidence.mjs";
import { publicationHistoryDownloadPath } from "../../src/v2/publication-request.mjs";

export type ReceiptTarget = {
  taskId: string;
  releaseId: string;
  revisionId: string;
  firstBatchId: string;
  secondBatchId: string;
  source: {runId: string; packageDigest: string; verificationId: string; reviewDigest: string};
  attachmentIdentity: {packageId: string; revisionHash: string};
};

export async function readPublicationReceipt(api: <T>(path: string) => Promise<T>, target: ReceiptTarget) {
  const { taskId, releaseId, revisionId, firstBatchId, secondBatchId, source, attachmentIdentity } = target;
  const selector = {sourceKind:"AGENT" as const, releaseId, sourceRunId:source.runId,
    packageDigest:source.packageDigest, verificationId:source.verificationId};
  const raw = await api<unknown>(publicationHistoryDownloadPath(taskId, selector));
  return comparePublicationHistoryEvidence(raw, {
    id:releaseId, sourceAgentTaskId:taskId, sourceRevisionId:revisionId, sourceCodeHash:attachmentIdentity.revisionHash,
    packageId:attachmentIdentity.packageId, reviewDigest:source.reviewDigest, scope:"PRIVATE_CLOUD_TEST", runCount:2,
    sourceKind:selector.sourceKind, sourceRunId:selector.sourceRunId, packageDigest:selector.packageDigest,
    verificationId:selector.verificationId,
  }, {batchIds:[firstBatchId,secondBatchId]}, undefined, () => {
    throw new Error("回执与原发布版本、批次或监控记录未能对应。");
  });
}
