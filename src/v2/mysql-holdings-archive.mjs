import {ingestionSchemaHash, ingestionTaskConfigHash} from './ingestion.mjs';
import {syncSnapshotDigest} from './sync-run-snapshot.mjs';
import {mysqlMirrorMode} from './sync-standard-receipt.mjs';

const textTypes = new Set(['CHAR', 'VARCHAR', 'TINYTEXT', 'TEXT', 'MEDIUMTEXT', 'LONGTEXT']);
const digest = /^[a-f0-9]{64}$/;
export const mysqlArchiveStrategies = Object.freeze({
  FULL: 'BOUNDED_FULL_SNAPSHOT',
  INCREMENTAL_UPSERT: 'BOUNDED_SNAPSHOT_DIFF_UPSERT',
  [mysqlMirrorMode]: 'BOUNDED_SNAPSHOT_DIFF_MIRROR',
});

export function mysqlArchiveMetadataMatches({store, project}, task, revisionId, metadata) {
  const source = store.get('ingestion_source', task.sourceId, project);
  const revision = store.get('source_revision', revisionId, project);
  return source?.sourceType === 'SERVER_MYSQL' && source.classification === 'SERVER_CONFIGURED_SYNTHETIC_ONLY' &&
    revision?.sourceType === source.sourceType && revision.sourceId === source.id &&
    revision.connectionProfile === 'server-mysql-synthetic' && typeof revision.tableName === 'string' &&
    revision.sourceConfigHash === syncSnapshotDigest({profile:revision.connectionProfile, tableName:revision.tableName}) &&
    metadata?.classification === 'SERVER_MYSQL_SCHEMA_SCAN' && metadata.status === 'COLLECTED' &&
    metadata.sourceId === source.id && metadata.revisionId === revision.id && metadata.objectName === revision.tableName &&
    Array.isArray(metadata.columns) && metadata.columns.every((c,i) => c && typeof c.name === 'string' &&
      typeof c.type === 'string' && typeof c.nullable === 'boolean' && c.ordinal === i+1) &&
    new Set(metadata.columns.map(c => c.name)).size === metadata.columns.length &&
    metadata.schemaHash === ingestionSchemaHash(metadata.columns);
}

export function mysqlArchiveRunMatches(resources, task, run, metadata) {
  if (task.sourceType !== 'SERVER_MYSQL' || !Object.hasOwn(mysqlArchiveStrategies,task.mode) ||
      (task.mode===mysqlMirrorMode ? run.readCount!==run.finalCount : task.targetTable!=='raw_positions') ||
      run.sourceType !== task.sourceType || run.sourceStrategy !== mysqlArchiveStrategies[task.mode] ||
      run.standardReceiptVersion !== 1 || !digest.test(run.landingReceiptHash ?? '') ||
      task.configHash !== ingestionTaskConfigHash(task) ||
      !mysqlArchiveMetadataMatches(resources, task, task.sourceRevisionId, metadata)) return false;
  const byName = new Map(metadata.columns.map(c => [c.name, c.type]));
  return Object.entries(task.mapping).every(([from,to]) => {
    const type = byName.get(from);
    if (to === 'trade_date') return type === 'DATE';
    if (to === 'market_value') {
      const decimal = /^DECIMAL\(([1-9]\d?),([012])\)(?: UNSIGNED(?: ZEROFILL)?)?$/.exec(type ?? '');
      return decimal !== null && Number(decimal[1]) <= 65 && Number(decimal[2]) <= Number(decimal[1]);
    }
    return textTypes.has(type);
  });
}

export function mysqlRetainedRowsVerified({store, project, ingestion}, task, run, archive) {
  if (task.mode === 'FULL') return true;
  if (!Array.isArray(archive.retainedRowOrigins)) return false;
  if (!archive.retainedRowOrigins.length) return true;
  const archivedRows = new Set(archive.rows.map(syncSnapshotDigest));
  if (archive.retainedRowOrigins.some(row => !archivedRows.has(row.rowHash))) return false;
  const unverified = new Set(archive.retainedRowOrigins.map(row => row.sourceHash + row.rowHash));
  const origins = new Set(archive.retainedRowOrigins.map(row => row.sourceHash));
  const mappingHash = syncSnapshotDigest(task.mapping), keysHash = syncSnapshotDigest(task.keyFields);
  const started = Date.parse(run.startedAt);
  if (!Number.isFinite(started) || [...origins].some(hash => !digest.test(hash ?? ''))) return false;
  const tasks = new Map(store.list('offline_sync_task', project).filter(item =>
    item.sourceId === task.sourceId && item.sourceRevisionId === task.sourceRevisionId &&
    item.targetTable === task.targetTable && syncSnapshotDigest(item.mapping) === mappingHash &&
    syncSnapshotDigest(item.keyFields) === keysHash).map(item => [item.id, item]));
  const commits = store.list('offline_sync_run', project).filter(item => item.id !== run.id &&
    item.status === 'SUCCEEDED' && item.actualExecution === true && item.snapshotStatus === 'RETAINED' &&
    item.finalCount > 0 && item.finalCount <= 500 && origins.has(item.sourceHash) &&
    Date.parse(item.finishedAt) <= started && tasks.has(item.taskId)).slice(0,100);
  for (const previous of commits) {
    const origin = tasks.get(previous.taskId);
    const metadata = store.get('source_metadata', origin.metadataVersionId, project);
    if (!mysqlArchiveRunMatches({store,project}, origin, previous, metadata)) continue;
    try {
      const prior = ingestion.retainedRunSnapshot(origin.id, previous.id, {includeMysqlOrigins:true});
      if (prior.status !== 'VERIFIED' || origin.mode !== 'FULL' && !prior.retainedRowOrigins) continue;
      const carried = new Set((prior.retainedRowOrigins ?? []).map(row => row.rowHash));
      const previousRows = new Set(prior.rows.map(syncSnapshotDigest));
      if ([...carried].some(hash => !previousRows.has(hash))) continue;
      for (const rowHash of previousRows) {
        if (!carried.has(rowHash)) unverified.delete(previous.sourceHash + rowHash);
      }
      if (!unverified.size) return true;
    } catch { /* Another retained receipt for the same read may be intact. */ }
  }
  return false;
}
