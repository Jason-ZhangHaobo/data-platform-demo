import {parseSyncSqlSelection} from './sync-sql-selection.mjs';
export const inputEvidenceProtocol='shuduo-sync-input-evidence/v1';
export const mysqlInputEvidenceProtocol='shuduo-mysql-sync-input-evidence/v1';
export const inputEvidenceMaxBytes=3*1024*1024;
export const mysqlInputEvidenceMaxRuns=101;
export const inputEvidenceFields=Object.freeze({
 offline_sync_run:['id','projectId','taskId','status','actualExecution','sourceRevisionId','metadataVersionId','sourceHash','targetTable','configHash','finalCount','targetHash','snapshotStatus','landingSnapshotHash','finishedAt','readCount','inserted','updated','unchanged','deleted','changeState'],
 offline_sync_task:['id','projectId','sourceId','sourceRevisionId','sourceType','metadataVersionId','targetTable','mode','mapping','keyFields','watermarkField','changeConfig','changeSpecHash','configHash'],
 source_metadata:['id','projectId','sourceId','revisionId','contentHash','bytes','rowCount','columns','schemaHash'],
 source_revision:['id','projectId','sourceId','sourceType'],
 sync_sql_input:['id','projectId','payload','contentHash'],
});
const pick=(value,keys)=>Object.fromEntries(keys.filter(key=>Object.hasOwn(value??{},key)&&value[key]!==undefined).map(key=>[key,value[key]]));
export const inputEvidenceCanonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
export function projectInputEvidenceRecord(kind,value){
 const record=pick(value,inputEvidenceFields[kind]??[]);
 if(Array.isArray(record.columns))record.columns=record.columns.map(column=>pick(column,['name','ordinal','type','nullable','distinctCount']));
 if(record.changeState)record.changeState=pick(record.changeState,['epochId','specHash','changeStateHash','appliedEvents','deleteEvents','duplicateEvents','staleEvents']);
 if(record.changeConfig)record.changeConfig=pick(record.changeConfig,['epochId','operationField','sequenceField']);
 return structuredClone(record);
}
export const mysqlEvidenceFields=Object.freeze({
 offline_sync_run:[...inputEvidenceFields.offline_sync_run,'sourceType','sourceStrategy','standardReceiptVersion','landingReceiptHash','startedAt','durationMs','watermark','contractCheckId','requestHash'],
 offline_sync_task:[...inputEvidenceFields.offline_sync_task,'contractSelection'],
 source_metadata:[...inputEvidenceFields.source_metadata,'classification','status','objectName'],
 source_revision:[...inputEvidenceFields.source_revision,'connectionProfile','tableName','sourceConfigHash'],
 ingestion_source:['id','projectId','sourceType','classification'],
 data_contract_check:['id','projectId','trigger','status','contractId','contractVersionId','syncPolicyHash','assetVersionId','assetId','assetEvidenceHash','actualRows','evaluatedRows','rowSloPassed','freshnessPassed'],
 sync_sql_input:inputEvidenceFields.sync_sql_input,
});
export function projectMysqlInputEvidenceRecord(kind,value){
 const result=pick(value,mysqlEvidenceFields[kind]??[]);
 if(Array.isArray(result.columns))result.columns=result.columns.map(column=>pick(column,['name','ordinal','type','nullable']));
 if(result.contractSelection)result.contractSelection=pick(result.contractSelection,['contractId','versionId','policyHash']);
 return structuredClone(result);
}
const record=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,keys)=>record(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const scalar=value=>value===null||['string','number','boolean'].includes(typeof value);
const text=value=>typeof value==='string'&&value.length<=4096;
function validFrozenInput(frozen,actorId){
 if(!exact(frozen,['actorId','selection','source','context'])||frozen.actorId!==actorId||!record(frozen.selection)||!record(frozen.source)||!record(frozen.context)||
  !exact(frozen.source,['taskId','sourceRevisionId','metadataVersionId','rowCount'])||!['taskId','sourceRevisionId','metadataVersionId'].every(k=>uuid(frozen.source[k]))||!Number.isSafeInteger(frozen.source.rowCount)||frozen.source.rowCount<0||frozen.source.rowCount>500||
  !exact(frozen.context,['id','name','businessDate','advisorId','classification','definition','tables','expected'])||!['id','name','businessDate','advisorId','classification','definition'].every(k=>text(frozen.context[k]))||
  !Array.isArray(frozen.context.expected)||frozen.context.expected.length>500||frozen.context.expected.some(row=>!exact(row,['client_id','holding_market_value','available_cash','total_assets','security_count'])||!Object.values(row).every(scalar))||
  !Array.isArray(frozen.context.tables)||frozen.context.tables.length!==3||frozen.context.tables.some(t=>!exact(t,['name','label','columns','rows'])||!text(t.name)||!text(t.label)||!Array.isArray(t.columns)||t.columns.length>32||t.columns.some(c=>!Array.isArray(c)||c.length!==2||!c.every(text))||!Array.isArray(t.rows)||t.rows.length>500||t.rows.some(r=>!Array.isArray(r)||r.length!==t.columns.length||!r.every(scalar))))return false;
 try{parseSyncSqlSelection(frozen.selection);return true;}catch{return false;}
}

const snapshotKeys=['run_id','target_table','payload','snapshot_hash','byte_count'];
const landingBinding=['configHash','metadataVersionId','projectId','sourceHash','sourceId','sourceRevisionId','taskId'];
function validMysqlLanding(value){
 const {records,snapshots,receipts}=value;
 const byRun=new Map(records.offline_sync_run.map(item=>[item.id,item]));
 const byTask=new Map(records.offline_sync_task.map(item=>[item.id,item]));
 if(!byRun.size||[snapshots,receipts].some(rows=>!Array.isArray(rows)||rows.length!==byRun.size||
     new Set(rows.map(row=>row?.run_id)).size!==rows.length||!rows.every(row=>byRun.has(row?.run_id))))return false;
 try{
  for(const row of snapshots){
   const run=byRun.get(row.run_id),task=byTask.get(run.taskId);
   if(!task||!exact(row,snapshotKeys)||!sha(row.snapshot_hash)||row.target_table!==task.targetTable||typeof row.payload!=='string'||
     !Number.isSafeInteger(row.byte_count)||row.byte_count<1||row.byte_count>1024*1024)return false;
   const payload=JSON.parse(row.payload);
   if(!exact(payload,['binding','createdAt','format','rows','runId','targetHash','targetTable'])||
     payload.runId!==run.id||payload.targetTable!==row.target_table||payload.format!=='shuduo-sync-run/v1'||
     !exact(payload.binding,landingBinding)||!Object.values(payload.binding).every(text)||
     !text(payload.createdAt)||!sha(payload.targetHash)||!Array.isArray(payload.rows)||payload.rows.length!==run.finalCount||payload.rows.length>500)return false;
   const fields=['rowKey',...Object.values(task.mapping)];
   if(!payload.rows.every(item=>exact(item,fields)&&Object.values(item).every(scalar)))return false;
  }
  for(const row of receipts){
   const run=byRun.get(row.run_id),task=byTask.get(run.taskId);
   if(!task||!exact(row,['run_id','target_table','payload','receipt_hash'])||!sha(row.receipt_hash)||row.target_table!==task.targetTable||typeof row.payload!=='string')return false;
   const data=JSON.parse(row.payload);
   const keys=['protocol','runId','targetTable','binding','mode','sourceType','requestHash','landedAt','readCount','inserted','updated','unchanged','deleted','finalCount','targetHash','snapshotStatus','landingSnapshotHash'];
   if(task.mode==='INCREMENTAL_MIRROR'){
    if(!sha(data.sourceIdentity))return false;
    keys.push('sourceIdentity');
   }
   if(Object.hasOwn(data,'watermark'))keys.push('watermark');
   if(Object.hasOwn(data,'contractCheckId'))keys.push('contractCheckId');
   if(Object.hasOwn(data,'retainedRowOrigins'))keys.push('retainedRowOrigins');
   if(!exact(data,keys)||data.sourceType!=='SERVER_MYSQL'||data.mode!==task.mode||data.targetTable!==row.target_table||data.runId!==row.run_id||
     !exact(data.binding,landingBinding)||!Object.values(data.binding).every(text)||
     !Object.entries(data).every(([key,item])=>key==='binding'||key==='retainedRowOrigins'||scalar(item))||
     ('retainedRowOrigins' in data&&(!Array.isArray(data.retainedRowOrigins)||data.retainedRowOrigins.length>500||
     data.retainedRowOrigins.some(origin=>!exact(origin,['rowHash','sourceHash'])||!sha(origin.rowHash)||!sha(origin.sourceHash)))))return false;
  }
 }catch{return false;}
 return true;
}

export function checkInputEvidenceShape(value,expected={}){
 const invalid=()=>Error('输入证明的范围、原包绑定或记录结构未确认，请重读同一版本');
 const mysql=value?.protocol===mysqlInputEvidenceProtocol;
 const keys=['protocol','scope','readOnly','binding','projectId','actorId','records',...(mysql?['sourceType','snapshots','receipts']:['snapshot']),'sourceCsvIncluded','immutableAuditVerified','fullLifecycleE2E','evidenceHash'];
 if(!exact(value,keys)||(!mysql&&value.protocol!==inputEvidenceProtocol)||value.scope!=='LOCAL_SAVED_INPUT_EVIDENCE'||value.readOnly!==true||
  value.sourceCsvIncluded!==false||value.immutableAuditVerified!==false||value.fullLifecycleE2E!==false||!sha(value.evidenceHash)||
  !exact(value.binding,['packageId','packageDigest','sourceInputHash'])||!uuid(value.binding.packageId)||!sha(value.binding.packageDigest)||!sha(value.binding.sourceInputHash)||
  ['packageId','packageDigest'].some(k=>expected[k]!==undefined&&expected[k]!==value.binding[k])||
  typeof value.projectId!=='string'||!value.projectId||value.projectId.length>100||!(value.actorId==='local-engineer'||uuid(value.actorId))||
  !exact(value.records,Object.keys(mysql?mysqlEvidenceFields:inputEvidenceFields)))throw invalid();
 if(new TextEncoder().encode(JSON.stringify(value)).length>inputEvidenceMaxBytes)throw invalid();
 if(mysql){
  if(value.sourceType!=='SERVER_MYSQL')throw invalid();
  for(const [kind,items] of Object.entries(value.records)){
   if(!Array.isArray(items)||items.length>mysqlInputEvidenceMaxRuns||new Set(items.map(item=>item?.id)).size!==items.length)throw invalid();
   for(const item of items){
    if(!record(item)||!uuid(item.id)||item.projectId!==value.projectId||
      inputEvidenceCanonical(item)!==inputEvidenceCanonical(projectMysqlInputEvidenceRecord(kind,item)))throw invalid();
    if(kind==='offline_sync_run'&&(!sha(item.requestHash)||item.sourceType!=='SERVER_MYSQL'))throw invalid();
    if(kind==='offline_sync_task'&&(!record(item.mapping)||!Object.values(item.mapping).every(text)||
      !Array.isArray(item.keyFields)||!item.keyFields.every(text)||item.sourceType!=='SERVER_MYSQL'))throw invalid();
    if(item.contractSelection!==undefined&&(!exact(item.contractSelection,['contractId','versionId','policyHash'])||
      !uuid(item.contractSelection.contractId)||!uuid(item.contractSelection.versionId)||!sha(item.contractSelection.policyHash)))throw invalid();
    if(kind==='source_metadata'&&(!Array.isArray(item.columns)||item.columns.length>512||item.columns.some(c=>
      !exact(c,['name','ordinal','type','nullable'])||!text(c.name)||!text(c.type)||typeof c.nullable!=='boolean'||!Number.isSafeInteger(c.ordinal))))throw invalid();
    if(!Object.entries(item).every(([key,entry])=>['mapping','keyFields','columns','payload','contractSelection'].includes(key)||scalar(entry)))throw invalid();
   }
  }
  if(value.records.sync_sql_input.length!==1||!validFrozenInput(value.records.sync_sql_input[0].payload,value.actorId)||!validMysqlLanding(value))throw invalid();
  return value;
 }
 for(const [kind,item] of Object.entries(value.records)){
  if(!record(item)||!uuid(item.id)||item.projectId!==value.projectId||inputEvidenceCanonical(item)!==inputEvidenceCanonical(projectInputEvidenceRecord(kind,item)))throw invalid();
 }
 const columns=value.records.source_metadata?.columns,task=value.records.offline_sync_task;
 if(!validFrozenInput(value.records.sync_sql_input?.payload,value.actorId)||
  !Array.isArray(columns)||columns.length>512||columns.some(c=>!exact(c,['name','ordinal','type','nullable','distinctCount'])||!text(c.name)||!text(c.type)||typeof c.nullable!=='boolean'||!Number.isSafeInteger(c.ordinal)||c.ordinal<0||!Number.isSafeInteger(c.distinctCount)||c.distinctCount<0)||
  !record(task.mapping)||Object.values(task.mapping).some(v=>typeof v!=='string')||!Array.isArray(task.keyFields)||!task.keyFields.every(text))throw invalid();
 if(value.snapshot!==null&&(!exact(value.snapshot,['run_id','target_table','payload','snapshot_hash','byte_count'])||!uuid(value.snapshot.run_id)||!sha(value.snapshot.snapshot_hash)||
  typeof value.snapshot.payload!=='string'||!Number.isSafeInteger(value.snapshot.byte_count)||value.snapshot.byte_count<1||value.snapshot.byte_count>1024*1024))throw invalid();
 return value;
}
