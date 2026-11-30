import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { identityPositionMapping } from '../src/v2/ingestion.mjs';
import { loopbackOrigin, readCheckpoint, uuid } from '../src/v2/live-lifecycle-checkpoint.mjs';
import { readSyncRunRequest } from '../src/v2/sync-run-request.mjs';
import { withCloudCheckpoint } from './cloud-v3-checkpoint-lock.mjs';

const protocol='shuduo-mysql-cdc-checkpoint/v1';
const digest=text=>createHash('sha256').update(text).digest('hex');
const sha=/^[a-f0-9]{64}$/;
const offset=/^[1-9][0-9]{0,39}$/;
const target=/^[a-z][a-z0-9_]{0,62}$/;
const fail=(code,message)=>Object.assign(Error(message),{code});
const pendingMismatch=()=>fail('MYSQL_CDC_RESUME_MISMATCH','待确认 CDC 批次须使用相同的归档和定位摘要');
const invalid=()=>fail('MYSQL_CDC_CHECKPOINT_INVALID','CDC 检查点或原批次记录无法核对');

function persist(path,state){
  const staging=mkdtempSync(join(dirname(path),'.shuduo-cdc-'));
  try{
    const file=join(staging,'checkpoint.json');
    writeFileSync(file,JSON.stringify(state,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
    renameSync(file,path);
    const fd=openSync(dirname(path),'r');
    try{fsyncSync(fd);}finally{closeSync(fd);}
  }finally{rmSync(staging,{recursive:true,force:true});}
}

function stateAt(path,profile){
  if(!lstatSync(path,{throwIfNoEntry:false})) return {protocol,profile,batches:[]};
  const {state}=readCheckpoint(path,{privateFile:true});
  if (state?.protocol!==protocol || state.profile!==profile || !Array.isArray(state.batches) ||
      state.batches.length>200 || state.batches.some(batch=>!sha.test(batch?.archiveSha256) ||
        !offset.test(batch.lastPosition) || !uuid.test(batch.runId) || !uuid.test(batch.taskId)))
    throw invalid();
  return state;
}

async function startedSource(client,pending,name,save){
  if(!pending.sourceId){
    const registered=await client.request('/sources',{method:'POST',idempotencyKey:pending.sourceRequest,
      body:{name,sourceType:'LOCAL_CSV',fileName:pending.fileName}});
    if(!uuid.test(registered?.id))throw invalid();
    pending.sourceId=registered.id;save();
  }
  const sourcePath='/sources/'+pending.sourceId;
  const source=await client.request(sourcePath);
  const revision=source.currentRevision;
  if(source.sourceType!=='LOCAL_CSV' || revision?.fileName!==pending.fileName || !uuid.test(revision.id))
    throw pendingMismatch();
  const observed=source.tests?.find(test=>test.id===source.lastTestId);
  if(observed?.status==='CONNECTED' && (observed.revisionId!==revision.id || observed.fileHash!==pending.csvSha256))
    throw pendingMismatch();
  if(observed?.status!=='CONNECTED'){
    const tested=await client.request(sourcePath+'/test',{method:'POST',body:{}});
    if(tested?.revisionId!==revision.id || tested.fileHash!==pending.csvSha256)throw pendingMismatch();
  }
  const metadata=source.currentMetadataId ? source.metadataVersions?.find(item=>item.id===source.currentMetadataId)
    : await client.request(sourcePath+'/metadata',{method:'POST',body:{}});
  if(!uuid.test(metadata?.id) || metadata.revisionId!==revision.id || metadata.contentHash!==pending.csvSha256 ||
      (pending.metadataId&&pending.metadataId!==metadata.id))throw pendingMismatch();
  pending.metadataId=metadata.id;
  save();
  return revision.id;
}

export async function applyMysqlCdcBatch({client,prepared,sourceConfig,targetTable,fixtureDir,checkpoint,saveAttachment}){
  const base=new URL(client.baseUrl);
  if(base.pathname!=='/api/v2'||base.search||base.hash||base.username||base.password)throw invalid();
  const origin=loopbackOrigin(base.origin);
  if(!target.test(targetTable)||!isAbsolute(fixtureDir)||!lstatSync(fixtureDir).isDirectory()||!isAbsolute(checkpoint))
    throw fail('MYSQL_CDC_LOCAL_SCOPE_REQUIRED','CDC 应用须指定本机源目录、目标表和绝对检查点');
  const profile=digest(JSON.stringify([origin,client.projectId,resolve(fixtureDir),targetTable,
    ...['epochId','connectorName','database','table','logPrefix'].map(key=>sourceConfig[key])]));
  const {receipt,csv}=prepared;
  return withCloudCheckpoint(checkpoint,async()=>{
    const state=stateAt(checkpoint,profile);
    const save=()=>persist(checkpoint,state);
    const accepted=state.batches.find(batch=>batch.archiveSha256===receipt.archiveSha256);
    if(accepted)return {...accepted,replayed:true};
    const previous=state.batches.at(-1);
    if((previous&&receipt.kind!=='CHANGES')||(!previous&&receipt.kind!=='SNAPSHOT')||
        (previous && BigInt(receipt.firstPosition)<=BigInt(previous.lastPosition)))
      throw fail('MYSQL_CDC_CURSOR_MISMATCH','归档位置越过或重叠已确认批次，请核对同一源的原序号');
    if(!state.pending){
      if(state.batches.length>=200)throw fail('MYSQL_CDC_HISTORY_LIMIT','检查点已达留存上限，不能自动清除原记录');
      if(!previous && (await client.request('/sync/tasks')).some(task=>task.targetTable===targetTable))
        throw fail('MYSQL_CDC_TARGET_NOT_EMPTY','首批必须使用没有既有同步任务的新目标');
      state.pending={archiveSha256:receipt.archiveSha256,csvSha256:receipt.csvSha256,
        previousRunId:previous?.runId??null,fileName:'cdc-'+profile.slice(0,12)+'-'+receipt.archiveSha256.slice(0,18)+'.csv',
        sourceRequest:randomUUID(),taskRequest:randomUUID(),runRequest:randomUUID()};
      save();
    }
    const pending=state.pending;
    if(pending.archiveSha256!==receipt.archiveSha256||pending.csvSha256!==receipt.csvSha256||
        pending.previousRunId!==(previous?.runId??null)||!/^cdc-[a-f0-9]{12}-[a-f0-9]{18}\.csv$/.test(pending.fileName)||
        ![pending.sourceRequest,pending.taskRequest,pending.runRequest].every(key=>uuid.test(key))||
        [pending.sourceId,pending.taskId,pending.metadataId].some(key=>key!==undefined&&!uuid.test(key)))throw pendingMismatch();
    const file=join(fixtureDir,pending.fileName);
    const stat=lstatSync(file,{throwIfNoEntry:false});
    if(!stat) saveAttachment(file,csv);
    else if(!stat.isFile()||stat.size>2*1024*1024||digest(readFileSync(file))!==receipt.csvSha256)throw pendingMismatch();
    const name='CDC '+targetTable.slice(0,20)+' '+receipt.archiveSha256.slice(0,16);
    if(!pending.taskId){
      const revisionId=await startedSource(client,pending,name,save);
      const task=await client.request('/sync/tasks',{method:'POST',idempotencyKey:pending.taskRequest,body:{
        name,sourceId:pending.sourceId,sourceRevisionId:revisionId,metadataVersionId:pending.metadataId,
        mode:'INCREMENTAL_CHANGELOG',targetTable,mapping:identityPositionMapping,keyFields:['position_id'],
        changeConfig:{epochId:receipt.epochId,operationField:'op',sequenceField:'seq'},
      }});
      if(!uuid.test(task?.id)||!sha.test(task.configHash))throw invalid();
      pending.taskId=task.id;pending.configHash=task.configHash;save();
    }
    if(!sha.test(pending.configHash))throw invalid();
    const selection={taskId:pending.taskId,requestKey:pending.runRequest};
    let observed;
    try{observed=await readSyncRunRequest(client,selection);}
    catch(error){if(error.status!==404||error.code!=='SYNC_RUN_REQUEST_NOT_FOUND')throw error;}
    if(observed&&observed.run.configHash!==pending.configHash)throw pendingMismatch();
    if(observed?.state==='FAILED')
      throw fail('MYSQL_CDC_ORIGINAL_RUN_FAILED','原同步请求已失败，保留检查点以便核对');
    const run=observed?.state==='SUCCEEDED'?observed.run:await client.request('/sync/tasks/'+pending.taskId+'/run',{
      method:'POST',idempotencyKey:pending.runRequest,body:{expectedPreviousRunId:pending.previousRunId},
    });
    if(run.status!=='SUCCEEDED'||run.taskId!==pending.taskId||run.configHash!==pending.configHash||!uuid.test(run.id))
      throw pendingMismatch();
    const complete={archiveSha256:receipt.archiveSha256,csvSha256:receipt.csvSha256,taskId:pending.taskId,runId:run.id,
      requestKey:pending.runRequest,lastPosition:receipt.lastPosition,finalRows:run.finalCount,deleted:run.deleted,
      recoveredOriginal:observed!==undefined};
    state.batches.push(complete);delete state.pending;save();
    return complete;
  },{reconcile:true});
}
