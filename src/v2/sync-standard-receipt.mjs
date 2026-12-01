import { syncSnapshotDigest } from './sync-run-snapshot.mjs';

export const standardSyncReceiptProtocol = 'shuduo-standard-sync-commit/v1';
export const mysqlMirrorMode = 'INCREMENTAL_MIRROR';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const target = /^[a-z][a-z0-9_]{0,62}$/;
const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const matches = (value, pattern) => typeof value === 'string' && pattern.test(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length &&
  keys.every(key => Object.hasOwn(value, key));
const counts = ['readCount', 'inserted', 'updated', 'unchanged', 'deleted', 'finalCount'];
const bindingFields = ['projectId', 'taskId', 'sourceId', 'sourceRevisionId', 'metadataVersionId', 'configHash', 'sourceHash'];
const invalid = () => Object.assign(Error('原同步落地回执与任务、版本或结果不一致'), {
  status: 409, code: 'SYNC_LANDING_RECEIPT_MISMATCH',
});

export const standardRunRequestHash = run => syncSnapshotDigest({
  key: run.requestKey ?? null, signature: run.requestSignature ?? null,
});

export const standardLandingOutput = receipt => ({
  targetTable: receipt.targetTable, sourceHash: receipt.binding.sourceHash,
  readCount: receipt.readCount, inserted: receipt.inserted, updated: receipt.updated,
  unchanged: receipt.unchanged, deleted: receipt.deleted, finalCount: receipt.finalCount,
  targetHash: receipt.targetHash, snapshotStatus: receipt.snapshotStatus,
  landingSnapshotHash: receipt.landingSnapshotHash, watermark: receipt.watermark,
  ...(receipt.contractCheckId ? { contractCheckId: receipt.contractCheckId } : {}),
});

export const syncLandingBinding = (task, project, sourceHash) => ({
  projectId: project, taskId: task.id, sourceId: task.sourceId, sourceRevisionId: task.sourceRevisionId,
  metadataVersionId: task.metadataVersionId, configHash: task.configHash, sourceHash,
});

export function checkedStandardSyncReceipt(row, projectId) {
  let value;
  try {
    value = JSON.parse(row.payload);
  } catch {
    throw invalid();
  }
  if (!record(value)) throw invalid();
  const binding = value.binding;
  const retained = value.snapshotStatus === 'RETAINED';
  const mirror = value.mode === mysqlMirrorMode;
  const fields = ['protocol', 'runId', 'targetTable', 'binding', 'mode', 'sourceType', 'requestHash', 'landedAt',
    ...counts, 'targetHash', 'snapshotStatus'];
  if (retained) fields.push('landingSnapshotHash');
  if (mirror) fields.push('sourceIdentity');
  if (Object.hasOwn(value, 'watermark')) fields.push('watermark');
  if (Object.hasOwn(value, 'contractCheckId')) fields.push('contractCheckId');
  if (Object.hasOwn(value, 'retainedRowOrigins')) fields.push('retainedRowOrigins');
  if (
    !exact(value, fields) || value.protocol !== standardSyncReceiptProtocol ||
    !matches(value.runId, uuid) || value.runId !== row.run_id ||
    !matches(value.targetTable, target) || value.targetTable !== row.target_table ||
    !exact(binding, bindingFields) || typeof binding.projectId !== 'string' || !binding.projectId ||
    (projectId !== undefined && binding.projectId !== projectId) ||
    !['taskId', 'sourceId', 'sourceRevisionId', 'metadataVersionId'].every(key => matches(binding[key], uuid)) ||
    !['configHash', 'sourceHash'].every(key => matches(binding[key], digest)) ||
    !['FULL', 'INCREMENTAL_UPSERT', mysqlMirrorMode].includes(value.mode) ||
    !['LOCAL_CSV', 'SERVER_MYSQL'].includes(value.sourceType) ||
    (mirror && (value.sourceType !== 'SERVER_MYSQL' || !matches(value.sourceIdentity, digest) ||
      !retained || Object.hasOwn(value, 'watermark'))) ||
    !matches(value.requestHash, digest) || !matches(value.targetHash, digest) ||
    typeof value.landedAt !== 'string' || !Number.isFinite(Date.parse(value.landedAt)) ||
    new Date(value.landedAt).toISOString() !== value.landedAt ||
    !counts.every(key => count(value[key])) ||
    value.readCount !== value.inserted + value.updated + value.unchanged || value.finalCount < value.readCount ||
    (value.mode === 'FULL' ? value.finalCount !== value.inserted :
      mirror ? value.finalCount !== value.readCount : value.deleted !== 0) ||
    (retained ? !matches(value.landingSnapshotHash, digest) : value.snapshotStatus !== 'NOT_RETAINED_LIMIT') ||
    (Object.hasOwn(value, 'watermark') && typeof value.watermark !== 'string') ||
    (Object.hasOwn(value, 'contractCheckId') &&
      (!matches(value.contractCheckId, uuid) || mirror || value.sourceType !== 'SERVER_MYSQL')) ||
    (Object.hasOwn(value, 'retainedRowOrigins') &&
      (value.mode !== 'INCREMENTAL_UPSERT' || value.sourceType !== 'SERVER_MYSQL' || value.targetTable !== 'raw_positions' || !retained ||
        value.finalCount > 500 || !Array.isArray(value.retainedRowOrigins) || value.retainedRowOrigins.length !== value.finalCount - value.readCount ||
        value.retainedRowOrigins.some(row => !exact(row,['rowHash','sourceHash']) ||
          !matches(row.rowHash,digest) || !matches(row.sourceHash,digest) || row.sourceHash === binding.sourceHash) ||
        new Set(value.retainedRowOrigins.map(row => row.rowHash)).size !== value.retainedRowOrigins.length)) ||
    !matches(row.receipt_hash, digest) || syncSnapshotDigest(value) !== row.receipt_hash
  ) throw invalid();
  return { ...value, receiptHash: row.receipt_hash };
}

// A committed receipt remains evidence of the new format when both metadata markers are lost.
export const requiresStandardRunReceipt = (run, landingStore) => Boolean(run && (
  run.standardReceiptVersion !== undefined || run.landingReceiptHash !== undefined ||
  landingStore.hasStandardRunReceipt(run.id)
));

export function verifyStandardRunReceipt({ store, landingStore, project, task, run, expectedRequestHash }) {
  if (!requiresStandardRunReceipt(run, landingStore)) return undefined;
  if (run.standardReceiptVersion !== 1 ||
      (run.landingReceiptHash !== undefined && !matches(run.landingReceiptHash, digest))) throw invalid();
  const proof = landingStore.readStandardRunReceipt(run.id, project);
  if (!proof) {
    if (run.status === 'SUCCEEDED' || run.landingReceiptHash)
      throw Object.assign(new Error('原运行缺少确切落地回执'), {
        status: 409, code: 'SYNC_LANDING_RECEIPT_MISSING',
      });
    return undefined;
  }
  const { sourceHash } = proof.binding;
  if (Boolean(task.contractSelection) !== Boolean(proof.contractCheckId)) throw invalid();
  if (task.contractSelection) {
    const selected = task.contractSelection;
    const check = store.get('data_contract_check', proof.contractCheckId, project);
    if (check?.trigger !== 'SYNC_CONTRACT_GATE' || check.status !== 'PASSED' ||
        check.contractId !== selected.contractId || check.contractVersionId !== selected.versionId ||
        check.syncPolicyHash !== selected.policyHash || check.assetVersionId !== run.id ||
        check.assetId !== 'landing:' + task.targetTable || check.assetEvidenceHash !== proof.targetHash ||
        check.actualRows !== true || check.evaluatedRows !== proof.finalCount ||
        check.rowSloPassed !== true || check.freshnessPassed !== true)
      throw invalid();
  }
  const csvMetadata = task.sourceType === 'LOCAL_CSV'
    ? store.get('source_metadata', task.metadataVersionId, project) : undefined;
  const startedAt = Date.parse(run.startedAt), landedAt = Date.parse(proof.landedAt);
  if (proof.runId !== run.id || proof.targetTable !== task.targetTable ||
      proof.mode !== task.mode || proof.sourceType !== task.sourceType ||
      run.taskId !== task.id || run.sourceType !== task.sourceType || run.configHash !== task.configHash ||
      run.sourceRevisionId !== task.sourceRevisionId || run.metadataVersionId !== task.metadataVersionId ||
      proof.requestHash !== (expectedRequestHash ?? standardRunRequestHash(run)) ||
      syncSnapshotDigest(proof.binding) !== syncSnapshotDigest(syncLandingBinding(task, project, sourceHash)) ||
      !Number.isFinite(startedAt) || landedAt < startedAt ||
      (task.sourceType === 'LOCAL_CSV' && csvMetadata?.contentHash !== sourceHash) ||
      !['RUNNING', 'UNCONFIRMED', 'INTERRUPTED', 'SUCCEEDED'].includes(run.status) ||
      ((run.status === 'SUCCEEDED' || run.landingReceiptHash !== undefined) && run.landingReceiptHash !== proof.receiptHash) ||
      (run.status === 'SUCCEEDED' && (run.finishedAt !== proof.landedAt || run.durationMs !== landedAt - startedAt ||
        Object.entries(standardLandingOutput(proof)).some(([field, value]) => run[field] !== value))))
    throw invalid();
  return proof;
}
