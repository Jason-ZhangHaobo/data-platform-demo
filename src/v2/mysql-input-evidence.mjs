import { isDeepStrictEqual as same } from 'node:util';
import { readRetainedRunSnapshot } from './ingestion.mjs';
import { checkedSyncSnapshot } from './sync-run-snapshot.mjs';
import { checkedStandardSyncReceipt, standardRunRequestHash } from './sync-standard-receipt.mjs';
import { verifySavedSyncSqlPackageInput } from './sync-sql-saved-lifecycle.mjs';
import { inputEvidenceCanonical, mysqlEvidenceFields, mysqlInputEvidenceMaxRuns, projectMysqlInputEvidenceRecord } from './input-evidence-contract.mjs';

const requireEvidence = condition => {
  if (!condition) throw Object.assign(Error('MySQL 原批次的便携证明缺失或来源不一致'), {
    status:409, code:'MYSQL_INPUT_EVIDENCE_UNAVAILABLE',
  });
};
const snapshotKeys=['run_id','target_table','payload','snapshot_hash','byte_count'];
const receiptKeys=['run_id','target_table','payload','receipt_hash'];
const projectRow=(value,keys)=>Object.fromEntries(keys.map(key=>[key,value[key]]));

function checkedArchive({store,project,actor,bundle,ingestion,input}) {
  const visited=new Set();
  const tracked={retainedRunSnapshot(taskId,runId,options){
    const result=ingestion.retainedRunSnapshot(taskId,runId,options);
    if(result?.status==='VERIFIED')visited.add(runId);
    return result;
  }};
  verifySavedSyncSqlPackageInput({store,project,actor,originalPackage:bundle,packageDigest:bundle.digest,ingestion:tracked});
  requireEvidence(visited.has(input.runId)&&visited.size<=mysqlInputEvidenceMaxRuns);
  return [...visited];
}

function relatedRecords(store,project,input,runIds,requestHashFor) {
  const groups=Object.fromEntries(Object.keys(mysqlEvidenceFields).map(kind=>[kind,new Map()]));
  function add(kind,id) {
    const row=store.get(kind,id,project);
    requireEvidence(row?.id===id&&row.projectId===project);
    const record=projectMysqlInputEvidenceRecord(kind,row);
    if(kind==='offline_sync_run')record.requestHash=requestHashFor(row);
    groups[kind].set(id,record);
    return row;
  }
  add('sync_sql_input',input.snapshotId);
  for(const id of runIds){
    const run=add('offline_sync_run',id);
    const task=add('offline_sync_task',run.taskId);
    add('source_metadata',task.metadataVersionId);
    add('source_revision',task.sourceRevisionId);
    add('ingestion_source',task.sourceId);
    if(run.contractCheckId)add('data_contract_check',run.contractCheckId);
  }
  return Object.fromEntries(Object.entries(groups).map(([kind,group])=>[kind,[...group.values()]]));
}

export function buildMysqlArchiveEvidence({store,project,bundle,input,ingestion,readSnapshot,readReceipt}) {
  requireEvidence(typeof readSnapshot==='function'&&typeof readReceipt==='function'&&typeof ingestion?.retainedRunSnapshot==='function');
  const ids=checkedArchive({store,project,actor:input.actorId,bundle,ingestion,input});
  const readRows=(reader,keys)=>ids.map(id=>{
    const value=reader(id);
    requireEvidence(value?.run_id===id);
    return projectRow(value,keys);
  });
  return {sourceType:'SERVER_MYSQL',records:relatedRecords(store,project,input,ids,standardRunRequestHash),
    snapshots:readRows(readSnapshot,snapshotKeys),receipts:readRows(readReceipt,receiptKeys)};
}

export function mysqlInputEvidenceReaders(value,{bundle,project,actor,input,referenceStore}) {
  const entries=Object.fromEntries(Object.entries(value.records).map(([kind,items])=>[kind,new Map(items.map(item=>[item.id,item]))]));
  const store={
    get:(kind,id,selected)=>selected===project?entries[kind]?.get(id):undefined,
    list:(kind,selected)=>selected===project?[...(entries[kind]?.values()??[])]:[],
  };
  const snapshots=new Map(value.snapshots.map(row=>[row.run_id,row]));
  const receipts=new Map(value.receipts.map(row=>[row.run_id,row]));
  const landingStore={
    readRunSnapshot(expected){
      const row=snapshots.get(expected.runId);
      requireEvidence(row);
      return checkedSyncSnapshot(row,expected);
    },
    readStandardRunReceipt(runId,selected){
      const row=receipts.get(runId);
      return row&&checkedStandardSyncReceipt(row,selected);
    },
    hasStandardRunReceipt:runId=>receipts.has(runId),
  };
  const ingestion={retainedRunSnapshot:(taskId,runId,options)=>readRetainedRunSnapshot({store,landingStore,project},
    taskId,runId,{...options,expectedRequestHash:entries.offline_sync_run.get(runId)?.requestHash})};
  const used=checkedArchive({store,project,actor,bundle,ingestion,input});
  const selected=relatedRecords(referenceStore??store,project,input,used,
    referenceStore?standardRunRequestHash:row=>row.requestHash);
  for(const [kind,items] of Object.entries(selected)){
    requireEvidence(items.length===value.records[kind].length&&items.every(item=>
      inputEvidenceCanonical(item)===inputEvidenceCanonical(entries[kind].get(item.id))));
  }
  requireEvidence(same(new Set(used),new Set(snapshots.keys()))&&same(new Set(used),new Set(receipts.keys())));
  return {store,ingestion};
}
