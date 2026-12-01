import { distributionMetadataById } from './output-contract-metadata.mjs';
import { publishedReportSource, reportRequestId } from './published-report-request.mjs';
import { reportEvidenceDigest } from './report-provenance-client.mjs';

const invalid = () => { throw Error('分布报表、原批次或溯源摘要未能对应'); };
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const keys = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
 fields.length === Object.keys(value).length && fields.every(field => Object.hasOwn(value, field));

export async function checkedDistributionReportLineage(value, expected = {}) {
 if (!keys(value, ['protocol','scope','requestId','source','report','snapshot','release','batch','publicDeployed',
     'agentIndependentE2E','integrity','digest']) || value.protocol !== 'shuduo-distribution-report-lineage/v1' ||
     value.scope !== 'LOCAL_TEST_ONLY' || value.publicDeployed !== false || value.agentIndependentE2E !== false ||
     value.integrity !== 'SHA256_LOCAL_RECORD_NOT_THIRD_PARTY_SIGNATURE') invalid();
 const {requestId, source, report, snapshot, release, batch, digest, ...rest} = value;
 const normalized = publishedReportSource(source);
 if (normalized.kind !== 'AGENT' ||
     !keys(report, ['id','versionId','runId','resultHash','configHash']) ||
     !keys(snapshot, ['id','datasetId','assetId','contractId','rowCount','contentHash','fields']) ||
     !keys(release, ['id','packageDigest','businessDate','metadataHash','modelClassification','engineClassification']) ||
     !keys(batch, ['id','sequence','status','engineVersion','scheduledAt','triggeredAt','startedAt','finishedAt','monitorEvent']) ||
     !keys(batch.monitorEvent, ['id','observedAt','type'])) invalid();
 const ids = [requestId, report.id, report.versionId, report.runId, snapshot.id, snapshot.datasetId, batch.monitorEvent.id];
 ids.forEach(reportRequestId);
 const contract = distributionMetadataById(snapshot.contractId);
 const times = [batch.scheduledAt,batch.triggeredAt,batch.startedAt,batch.finishedAt,batch.monitorEvent.observedAt].map(Date.parse);
 if (!contract || snapshot.assetId !== 'dataset:' + contract.id ||
     JSON.stringify(snapshot.fields) !== JSON.stringify(contract.fields.map(field => field.name)) ||
     !Number.isSafeInteger(snapshot.rowCount) || snapshot.rowCount < 1 ||
     ![report.resultHash, report.configHash, snapshot.contentHash, release.metadataHash, digest].every(hash) ||
     release.id !== source.releaseId || release.packageDigest !== source.packageDigest || batch.id !== source.batchId ||
     !/^\d{4}-\d{2}-\d{2}$/.test(release.businessDate) || !Number.isFinite(Date.parse(release.businessDate)) ||
     !['MODEL_NAME_RECORDED','SYNTHETIC_UPSTREAM','NOT_USED'].includes(release.modelClassification) ||
     !['LOCAL_SPARK_RECEIPTS','TEST_HARNESS'].includes(release.engineClassification) ||
     ![1,2].includes(batch.sequence) || batch.status !== 'SUCCEEDED' || batch.monitorEvent.type !== 'BATCH_SUCCEEDED' ||
     !/^\d+\.\d+\.\d+$/.test(batch.engineVersion) ||
     times.some((time, index) => !Number.isFinite(time) || index > 0 && time < times[index - 1])) invalid();
 if ((expected.requestId && expected.requestId !== requestId) ||
     (expected.source && JSON.stringify(publishedReportSource(expected.source)) !== JSON.stringify(normalized)) ||
     (expected.digest !== undefined && expected.digest !== digest)) invalid();
 const receipt = expected.receipt;
 if (receipt && (receipt.status !== 'SUCCEEDED' || receipt.requestId !== requestId ||
     JSON.stringify(publishedReportSource(receipt.source)) !== JSON.stringify(normalized) ||
     receipt.reportId !== report.id || receipt.reportVersionId !== report.versionId || receipt.reportRunId !== report.runId ||
     receipt.resultHash !== report.resultHash || receipt.snapshotId !== snapshot.id || receipt.datasetId !== snapshot.datasetId ||
     receipt.outputContractId !== snapshot.contractId || receipt.rowCount !== snapshot.rowCount ||
     receipt.sourceEvidenceHash !== snapshot.contentHash)) invalid();
 if (await reportEvidenceDigest(contract) !== release.metadataHash ||
     await reportEvidenceDigest({requestId, source, report, snapshot, release, batch, ...rest}) !== digest) invalid();
 return value;
}

export async function downloadDistributionReportLineage(client, {requestId, downloadDigest, source}) {
 reportRequestId(requestId);
 if (!hash(downloadDigest)) invalid();
 const path = '/reports/published/requests/' + requestId + '/lineage?download_digest=' + downloadDigest;
 const bytes = await client.request(path, {attachmentFilename:'shuduo-distribution-report-' + requestId.slice(0,8) + '.json'});
 let value;
 try {
  value = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes));
 } catch {
  invalid();
 }
 const lineage = await checkedDistributionReportLineage(value, {requestId, source, digest:downloadDigest});
 return {bytes, lineage};
}
