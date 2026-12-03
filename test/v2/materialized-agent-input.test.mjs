import {customerAnalysisPlanCapability} from '../../src/v2/customer-asset-analysis.mjs';
import {referenceSql} from '../../src/v2/context.mjs';
import {readSqlClarification,createSqlClarification,sqlClarificationBody,verifiedClarificationReceipt} from '../../src/v2/sql-clarification-client.mjs';
import {syntheticSqlRequirement} from './fixtures/sql-requirement.mjs';
import {syncSqlOutputColumns} from '../../src/v2/sync-sql-input.mjs';
import {runSpark,runtimeConfig} from '../../src/v2/spark.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,mkdirSync,writeFileSync,cpSync,rmSync,readFileSync,symlinkSync} from 'node:fs';import {join,resolve} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID} from 'node:crypto';
import {createV2Server,PROJECT} from '../../src/v2/server.mjs';import {identityPositionMapping} from '../../src/v2/ingestion.mjs';import {materializedSyncSqlCandidates,materializedSyncSqlInput,archivedSyncSqlInput} from '../../src/v2/sync-sql-archive.mjs';import {parseSyncSqlSelection,syncSqlSelectionFromBinding} from '../../src/v2/sync-sql-selection.mjs';import {freezeSyncSqlInput,readSyncSqlInput,validateSyncSqlDeliveryContext} from '../../src/v2/sync-sql-input.mjs';import {readMaterializedSyncSqlArchives,readMaterializedSyncedPositions} from '../../src/v2/sync-sql-output-schema-client.mjs';import {V2Client} from '../../src/v2/client.mjs';import {runV2Cli} from '../../bin/shuduo.mjs';import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';import {frozenDeliveryMode} from '../../web/src/frozen-delivery-mode.ts';
function setup(t,overrides={}){const root=mkdtempSync(join(tmpdir(),'shuduo-materialized-')),sources=join(root,'sources');mkdirSync(sources);cpSync(resolve('fixtures/sources/positions_change_seed.csv'),join(sources,'seed.csv'));cpSync(resolve('fixtures/sources/positions_change_close.csv'),join(sources,'close.csv'));writeFileSync(join(sources,'empty.csv'),'position_id,client_id,security_code,asset_class,industry,market_value,trade_date,op,seq\nPOS-001,,,,,,,DELETE,9007199254740994\n');let compute=0;const no=()=>{compute++;throw Error('NO_MODEL_OR_SPARK_IN_INPUT_VALIDATION');};const app=createV2Server({root,fixtureRoot:sources,env:{V2_LOCAL_DEVELOPMENT:'true',V2_RELEASE_SCHEDULER_MODE:'DISABLED',...overrides.env},generator:overrides.generator??no,runner:overrides.runner??no}),resources={store:app.store,project:PROJECT,ingestion:app.ingestion,landingStore:app.landingStore,assets:app.assets},epochId=randomUUID();
 const sync=(file,{mode='INCREMENTAL_CHANGELOG',table='positions_changes',mapping=identityPositionMapping}={})=>{const s=app.ingestion.createSource({name:'虚构完整快照'+file,sourceType:'LOCAL_CSV',fileName:file});app.ingestion.testConnection(s.id);app.ingestion.collectMetadata(s.id);const task=app.ingestion.createTask({name:'虚构物化任务'+file,sourceId:s.id,targetTable:table,mode,mapping,keyFields:['position_id'],...(mode==='INCREMENTAL_CHANGELOG'?{changeConfig:{epochId,operationField:'op',sequenceField:'seq'}}:{})});return {task,run:app.ingestion.runTask(task.id)};};
 t.after(async()=>{if(app.server.listening){app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));}app.dispose();app.store.close();rmSync(root,{recursive:true,force:true});});const input=item=>materializedSyncSqlInput(resources,item.task.id,item.run.id);return {app,resources,root,sources,sync,input,compute:()=>compute};}
test('a confirmed full target after DELETE preserves registered cash-only clients and can freeze an empty holding set',t=>{
 const f=setup(t),seed=f.sync('seed.csv'),before=f.input(seed);assert.equal(before.source.rowCount,2);assert.equal(before.selection.kind,'SYNC_MATERIALIZED_HOLDINGS_V1');assert.equal(before.selection.mode,'INCREMENTAL_CHANGELOG');const close=f.sync('close.csv'),closed=f.input(close);assert.equal(closed.context.tables.find(t=>t.name==='positions').rows.length,1);assert.equal(closed.context.expected.find(r=>r.client_id==='CLIENT-001').total_assets,'1300.00');assert.equal(closed.context.expected.find(r=>r.client_id==='CLIENT-002').holding_market_value,'0.00');assert.equal(closed.context.expected.find(r=>r.client_id==='CLIENT-002').available_cash,'200.00');
 const empty=f.sync('empty.csv'),zero=f.input(empty);assert.equal(zero.source.rowCount,0);assert.equal(zero.context.tables.find(t=>t.name==='positions').rows.length,0);assert.deepEqual(zero.context.expected.map(r=>[r.client_id,r.holding_market_value,r.available_cash,r.total_assets,r.security_count]),[['CLIENT-001','0.00','300.00','300.00',0],['CLIENT-002','0.00','200.00','200.00',0]]);
 const binding=freezeSyncSqlInput({...f.resources,actorId:'local-engineer',selection:zero.selection,current:zero}),delivery={...binding,actorId:'local-engineer',agentTaskId:randomUUID(),developmentMode:'SYNTHETIC_MODEL'};assert.equal(Object.keys(delivery).length,17);validateSyncSqlDeliveryContext(delivery,zero.context);assert.deepEqual(readSyncSqlInput({...f.resources,actorId:'local-engineer',binding}),zero.context);assert.deepEqual(syncSqlSelectionFromBinding(delivery),zero.selection);
 for(const field of ['mode','targetTable','changeEpochId','changeStateHash','rowCount'])assert.throws(()=>validateSyncSqlDeliveryContext({...delivery,[field]:field==='rowCount'?1:field==='changeEpochId'?randomUUID():field==='mode'?'FULL':field==='targetTable'?'other_positions':'0'.repeat(64)},zero.context));assert.equal(f.compute(),0);
});
test('new target FULL and UPSERT use retained materialized rows, while legacy raw_positions/v1 stays strict',t=>{
 const f=setup(t),full=f.sync('seed.csv',{mode:'FULL',table:'full_positions'});writeFileSync(join(f.sources,'delta.csv'),'position_id,client_id,security_code,asset_class,industry,market_value,trade_date\nPOS-002,CLIENT-002,SEC-DEMO-002,股票,信息技术,2500.00,2026-09-10\n');const merged=f.sync('delta.csv',{mode:'INCREMENTAL_UPSERT',table:'full_positions'}),input=f.input(merged);assert.equal(input.source.rowCount,2);assert.equal(input.context.expected.find(r=>r.client_id==='CLIENT-002').total_assets,'2700.00');assert.throws(()=>archivedSyncSqlInput(f.resources,merged.task.id,merged.run.id),{code:'SYNC_SQL_ARCHIVE_UNAVAILABLE'});
 const binding=freezeSyncSqlInput({...f.resources,actorId:'local-engineer',selection:input.selection,current:input});assert.equal(Object.keys({...binding,actorId:'local-engineer',agentTaskId:randomUUID(),developmentMode:'MANUAL'}).length,15);assert.equal(f.input(full).context.expected.find(r=>r.client_id==='CLIENT-002').total_assets,'2200.00');assert.equal(materializedSyncSqlCandidates(f.resources).length,2);assert.equal(f.compute(),0);
});
test('metadata, source shape, currency, selected mode/control and corrupt bytes fail without replacing the selected source',t=>{
 const f=setup(t),seed=f.sync('seed.csv'),current=f.input(seed);for(const edit of [{mode:'FULL'},{targetTable:'other_positions'},{changeEpochId:randomUUID()},{changeStateHash:'0'.repeat(64)}]){const changed={...current.selection,...edit};assert.throws(()=>freezeSyncSqlInput({...f.resources,actorId:'local-engineer',selection:changed,current}));}
 assert.throws(()=>parseSyncSqlSelection({...current.selection,extra:true}));assert.throws(()=>parseSyncSqlSelection({...current.selection,kind:'SYNC_RUN_ARCHIVE_V1'}));
 const run=f.app.store.get('offline_sync_run',seed.run.id,PROJECT);f.app.store.update('offline_sync_run',run.id,PROJECT,{changeState:{...run.changeState,epochId:randomUUID()}});assert.throws(()=>f.input(seed));f.app.store.update('offline_sync_run',run.id,PROJECT,{changeState:run.changeState});
 const payload=f.app.landingStore.db.prepare('SELECT payload FROM landing_run_snapshots WHERE run_id=?').get(seed.run.id).payload;f.app.landingStore.db.prepare('UPDATE landing_run_snapshots SET payload=? WHERE run_id=?').run(payload.replace('1000.00','9999.00'),seed.run.id);assert.throws(()=>f.input(seed),{code:'SYNC_SNAPSHOT_MISMATCH'});assert.equal(f.compute(),0);
});
test('frozen input survives newer producer batches and restart-style store reads, while foreign actors are rejected',t=>{
 const f=setup(t),seed=f.sync('seed.csv'),selected=f.input(seed),binding=freezeSyncSqlInput({...f.resources,actorId:'local-engineer',selection:selected.selection,current:selected});f.sync('close.csv');assert.deepEqual(readSyncSqlInput({...f.resources,actorId:'local-engineer',binding}),selected.context);assert.throws(()=>readSyncSqlInput({...f.resources,actorId:'other-engineer',binding}),{code:'SYNC_SQL_INPUT_CHANGED'});assert.equal(f.input(seed).source.rowCount,2);const id=randomUUID(),revisionId=randomUUID(),runId=randomUUID(),task={id,status:'SUCCEEDED',mode:'SYNTHETIC_MODEL',contextId:'holdings-t1',runId,revisionId,syncInput:binding},run={id:runId,status:'SUCCEEDED',contextId:'holdings-t1',agentTaskId:id,revisionId,syncInput:binding};assert.equal(frozenDeliveryMode({task,run,revisionId}),'AGENT');assert.equal(frozenDeliveryMode({task,run:{...run,syncInput:{...binding,changeEpochId:randomUUID()}},revisionId}),'UNCONFIRMED');assert.equal(f.compute(),0);
});
test('API CLI and MCP expose the same explicit materialized selection, including zero rows, without model or compute',async t=>{
 const f=setup(t);f.sync('seed.csv');f.sync('close.csv');const empty=f.sync('empty.csv');await new Promise(resolve=>f.app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+f.app.server.address().port+'/api/v2',client=new V2Client({baseUrl:base}),candidates=await readMaterializedSyncSqlArchives(client),candidate=candidates.find(c=>c.runId===empty.run.id);assert(candidate);const offer=await readMaterializedSyncedPositions(client,candidate);assert.equal(offer.rowCount,0);let cli;assert.equal(await runV2Cli(['sql','materialized-positions','--task-id',empty.task.id,'--run-id',empty.run.id],{},{client,output:s=>cli=JSON.parse(s),error:()=>{}}),0);assert.deepEqual(cli,offer);const m=JSON.parse(await handleV2Mcp({id:1,method:'tools/call',params:{name:'sql_materialized_positions',arguments:Object.fromEntries(Object.entries(candidate).filter(([k])=>['taskId','runId','targetTable','mode','targetHash','landingSnapshotHash','changeEpochId','changeStateHash','rowCount'].includes(k)))}},{client}));assert.deepEqual(m.result.structuredContent,offer);await assert.rejects(()=>readMaterializedSyncedPositions(client,{...candidate,rowCount:1}));const bad=await fetch(base+'/development/synced-positions/materialized/'+empty.task.id+'/'+empty.run.id+'?latest=true');assert.equal(bad.status,422);assert.equal(f.app.store.list('agent',PROJECT).length,0);assert.equal(f.compute(),0);
});

test('materialized readers reject wrong currency, unknown clients, business date, precision and metadata evidence',t=>{
 const f=setup(t),base='position_id,client_id,security_code,asset_class,industry,market_value,trade_date',row='POS-001,CLIENT-001,SEC-DEMO-001,股票,金融,1000.00,2026-09-10';
 const cases=[['currency',base+',currency',row+',USD',{...identityPositionMapping,currency:'currency'}],['client',base,row.replace('CLIENT-001','CLIENT-UNKNOWN'),identityPositionMapping],['date',base,row.replace('2026-09-10','2026-09-11'),identityPositionMapping],['precision',base,row.replace('1000.00','0.001'),identityPositionMapping]];
 for(const [id,header,value,mapping] of cases){writeFileSync(join(f.sources,id+'.csv'),header+'\n'+value+'\n');const item=f.sync(id+'.csv',{mode:'FULL',table:'bad_'+id,mapping});assert.throws(()=>f.input(item),{code:'SYNC_SQL_INPUT_INVALID'});}
 const good=f.sync('seed.csv'),metadata=f.app.store.get('source_metadata',good.task.metadataVersionId,PROJECT);f.app.store.update('source_metadata',metadata.id,PROJECT,{schemaHash:'0'.repeat(64)});assert.throws(()=>f.input(good),{code:'SYNC_SQL_MATERIALIZED_UNAVAILABLE'});assert.equal(f.compute(),0);
});
test('native Agent freezes zero positions before a new producer batch, preserves cash and cannot claim synthetic delivery',async t=>{
 let modelCalls=0,runs=0,release;const gate=new Promise(resolve=>release=resolve),columns=[{name:'client_id',type:'string'},{name:'holding_market_value',type:'decimal(18,2)'},{name:'available_cash',type:'decimal(18,2)'},{name:'total_assets',type:'decimal(18,2)'},{name:'security_count',type:'bigint'}];
 const f=setup(t,{generator:async({context})=>{modelCalls++;assert.equal(context.expected,undefined);assert(context.tables.every(x=>x.rows===undefined));await gate;return {sql:(await import('../../src/v2/context.mjs')).referenceSql,explanation:'合成模型仅用于冻结输入回归',usage:{total_tokens:1}};},runner:async({context})=>{runs++;assert.equal(context.tables.find(x=>x.name==='positions').rows.length,0);assert.deepEqual(context.expected.map(x=>x.total_assets),['300.00','200.00']);return {status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,testDouble:true,rows:context.expected,columns,validation:{passed:true}};}});
 f.sync('seed.csv');f.sync('close.csv');const empty=f.sync('empty.csv'),selected=f.input(empty);await new Promise(resolve=>f.app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+f.app.server.address().port+'/api/v2',client=new V2Client({baseUrl:base}),requestId=randomUUID(),body={contextId:'holdings-t1',message:'按完整空持仓快照计算客户资产，保留仅有现金客户',sql:'SELECT 1',syncInput:selected.selection};
 const task=await client.request('/agent/tasks',{method:'POST',body,idempotencyKey:requestId});assert.equal(task.syncInput.rowCount,0);writeFileSync(join(f.sources,'new.csv'),'position_id,client_id,security_code,asset_class,industry,market_value,trade_date,op,seq\nPOS-001,CLIENT-001,SEC-DEMO-001,股票,金融,5000.00,2026-09-10,UPSERT,9007199254740995\n');const later=f.sync('new.csv');assert.equal(f.input(later).source.rowCount,1);release();
 let completed;for(let n=0;n<100;n++){completed=await client.request('/agent/tasks/'+task.id);if(['SUCCEEDED','FAILED','VALIDATION_FAILED'].includes(completed.status))break;await new Promise(resolve=>setTimeout(resolve,10));}assert.equal(completed.status,'SUCCEEDED');assert.equal(completed.fullLifecycleE2E,false);const run=await client.request('/runs/'+completed.runId);assert.equal(run.syncInput.rowCount,0);assert.deepEqual(run.syncInput,completed.syncInput);assert.deepEqual(run.rows.map(x=>x.total_assets),['300.00','200.00']);assert.equal((await client.request('/agent/requests/'+requestId)).id,task.id);await assert.rejects(()=>client.request('/agent/tasks/'+task.id+'/prepare-delivery',{method:'POST',body:{}}));assert.equal(modelCalls,1);assert.equal(runs,1);
});

test('clarification reuses the originally frozen synchronized batch after holdings return',async t=>{
  const actualSpark=process.env.SHUDUO_TEST_SYNC_CLARIFICATION_SPARK==='true';
  const runtime=actualSpark?runtimeConfig():undefined;
  if(runtime)assert.ok(runtime.available,'Local Spark runtime is required for measurement');
  let modelCalls=0, sparkRuns=0;
  const f=setup(t,{
    ...(runtime?{env:{JAVA_HOME:runtime.javaHome,V2_PYTHON:runtime.python,V2_RETAIN_SPARK_ARTIFACTS:'false'}}:{}),
    generator:async input=>{
      modelCalls++;
      assert.equal(input.context.expected,undefined);
      assert.ok(input.context.tables.every(table=>table.rows===undefined));
      const needsClarification=input.clarification===undefined;
      return {sql:needsClarification?undefined:referenceSql,usage:{total_tokens:12},
        ...syntheticSqlRequirement(input,{clarification:needsClarification})};
    },
    runner:async input=>{
      sparkRuns++;
      assert.equal(input.context.tables.find(table=>table.name==='positions').rows.length,0);
      assert.deepEqual(input.context.expected.map(row=>row.total_assets),['300.00','200.00']);
      if(runtime)return runSpark(input,{...runtime,artifactRoot:f.root,retainArtifacts:false});
      return {status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,testDouble:true,
        rows:input.context.expected,columns:syncSqlOutputColumns,validation:{passed:true}};
    },
  });
  f.sync('seed.csv');
  f.sync('close.csv');
  const empty=f.sync('empty.csv'), original=f.input(empty);
  await new Promise(resolve=>f.app.server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+f.app.server.address().port+'/api/v2', client=new V2Client({baseUrl:base});
  const wait=async(path,status)=>{
    const deadline=Date.now()+60_000;
    while(Date.now()<deadline){
      const value=await client.request(path);
      if(!['QUEUED','RUNNING'].includes(value.status)){
        assert.equal(value.status,status,value.error);
        return value;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.fail('Original request did not settle');
  };
  const started=await client.request('/agent/tasks',{method:'POST',idempotencyKey:randomUUID(),
    body:{contextId:'holdings-t1',message:'按冻结持仓计算，先澄清现金是否保留',sql:'SELECT 1',syncInput:original.selection}});
  const parent=await wait('/agent/tasks/'+started.id,'FAILED');
  assert.equal(parent.stage,'REQUIREMENT_CLARIFICATION_REQUIRED');
  const source=await readSqlClarification(client,{taskId:parent.id,syncSnapshotHash:parent.syncInput.snapshotHash});
  assert.equal(source.syncSnapshotHash,parent.syncInput.snapshotHash);
  assert.equal(sparkRuns,0);
  assert.equal(modelCalls,1);

  writeFileSync(join(f.sources,'later.csv'),'position_id,client_id,security_code,asset_class,industry,market_value,trade_date,op,seq\nPOS-001,CLIENT-001,SEC-DEMO-001,股票,金融,5000.00,2026-09-10,UPSERT,9007199254740995\n');
  const later=f.input(f.sync('later.csv'));
  assert.equal(later.source.rowCount,1);
  const requestId=randomUUID(),answer='保留登记账户现金，仅按原批次计算持仓。';
  const argumentsForReply={taskId:parent.id,evidenceDigest:source.binding.evidenceDigest,answer,requestId,confirm:true};
  await assert.rejects(()=>client.request('/agent/tasks',{method:'POST',idempotencyKey:randomUUID(),
    body:{...sqlClarificationBody(source,answer),syncInput:later.selection}}),{status:422});
  const losesReply={request:async(path,options)=>{
    const value=await client.request(path,options);
    if(options?.method==='POST')throw Error('SYNTHETIC_CLARIFICATION_ACK_LOST');
    return value;
  }};
  await assert.rejects(createSqlClarification(losesReply,argumentsForReply),/SYNTHETIC_CLARIFICATION_ACK_LOST/);
  const recovered=await client.request('/agent/requests/'+requestId);
  const child=await wait('/agent/tasks/'+recovered.id,'SUCCEEDED');
  assert.equal(await verifiedClarificationReceipt(child,sqlClarificationBody(source,answer)),true);
  assert.equal(child.clarification.syncSnapshotHash,parent.syncInput.snapshotHash);
  assert.equal(child.humanClarified,true);
  assert.equal(child.directAutonomousEligible,false);
  assert.deepEqual(child.syncInput,parent.syncInput);
  assert.equal((await createSqlClarification(client,argumentsForReply)).id,child.id);
  const run=await client.request('/runs/'+child.runId);
  assert.deepEqual(run.syncInput,parent.syncInput);
  assert.deepEqual(run.rows.map(row=>row.total_assets),['300.00','200.00']);
  if(actualSpark)assert.equal(run.validation.regressions.filter(row=>row.passed).length,5);
  assert.equal(f.app.store.list('sync_sql_input',PROJECT).length,1);
  assert.deepEqual(f.app.store.get('agent',parent.id,PROJECT).attempts,parent.attempts);
  assert.equal(f.app.store.list('release_approval',PROJECT).length,0);

  const frozen=f.app.store.get('sync_sql_input',parent.syncInput.snapshotId,PROJECT);
  try {
    f.app.store.update('sync_sql_input',frozen.id,PROJECT,{contentHash:'0'.repeat(64)});
    await assert.rejects(createSqlClarification(client,{...argumentsForReply,requestId:randomUUID()}),{code:'SYNC_SQL_INPUT_CHANGED'});
  } finally { f.app.store.update('sync_sql_input',frozen.id,PROJECT,{contentHash:frozen.contentHash}); }
  assert.equal(f.app.store.list('agent',PROJECT).length,2);
  assert.equal(modelCalls,2);
  assert.equal(sparkRuns,1);
  let deliveryVerified=false;
  if(runtime){
    symlinkSync(resolve('src'),join(f.root,'src'));
    const delivery=await client.request('/agent/tasks/'+child.id+'/prepare-delivery',
      {method:'POST',idempotencyKey:randomUUID(),body:{}});
    const finished=await wait('/agent/deliveries/'+delivery.id,'SUCCEEDED');
    const workflow=await client.request('/agent/tasks/'+child.id+'/workflow');
    assert.equal(workflow.package.digest,finished.packageDigest);
    assert.equal(Object.keys(workflow.package.files).length,8);
    assert.equal(workflow.package.manifest.source.syncInput.snapshotHash,parent.syncInput.snapshotHash);
    assert.equal(workflow.verification.testSqlValidation.passed,true);
    const manifest=workflow.package.manifest;
    assert.equal(manifest.source.requirement.taskId,child.id);
    assert.equal(JSON.parse(workflow.package.files['validation.json']).requirements.clarification.syncSnapshotHash,parent.syncInput.snapshotHash);
    assert.equal(f.app.store.list('release_approval',PROJECT).length,0);
    assert.equal(modelCalls,2);
    deliveryVerified=true;
  }
  t.diagnostic(JSON.stringify({retainedHoldings:0,totalAssets:run.rows.map(row=>row.total_assets),spark:actualSpark?'ACTUAL_LOCAL_SPARK':'TEST_DOUBLE',
    inheritedSnapshot:true,recoveredWithoutReplay:true,frozenInputDriftRejected:true,deliveryVerified}));
});

test('empty currency-bearing snapshots retain registered cash without claiming observed CNY values',t=>{
 const f=setup(t);for(const name of ['seed','close','empty']){const source=readFileSync(join(f.sources,name+'.csv'),'utf8').trim().split('\n'),lines=source.map((line,i)=>line+(i===0?',currency':name==='seed'?',CNY':','));writeFileSync(join(f.sources,name+'-cny.csv'),lines.join('\n')+'\n');}
 const mapping={...identityPositionMapping,currency:'currency'};f.sync('seed-cny.csv',{mapping});f.sync('close-cny.csv',{mapping});const item=f.sync('empty-cny.csv',{mapping}),input=f.input(item);assert.equal(input.source.rowCount,0);assert.equal(input.verifiedCurrency,undefined);assert.deepEqual(input.context.expected.map(r=>r.total_assets),['300.00','200.00']);
});

test('wealth report planning reopens the original materialized snapshot and rejects changed control evidence',t=>{
 const f=setup(t),actorId='local-engineer';
 f.sync('seed.csv');f.sync('close.csv');
 const empty=f.sync('empty.csv'),selected=f.input(empty);
 const binding=freezeSyncSqlInput({...f.resources,actorId,selection:selected.selection,current:selected});
 const revision=f.app.store.create('revision',PROJECT,{author:actorId,syncInput:binding});
 const source={kind:'AGENT',taskId:randomUUID(),runId:randomUUID(),revisionId:revision.id,
   packageDigest:'a'.repeat(64),releaseId:randomUUID(),batchId:randomUUID()};
 const sourceEvidence={protocol:'shuduo-sync-sql-consumption-source/v1',sourceTaskId:source.taskId,sourceRunId:source.runId,
   sourceRevisionId:source.revisionId,packageDigest:source.packageDigest,releaseId:source.releaseId,sourceReleaseRunId:source.batchId,
   snapshotHash:binding.snapshotHash,syncRunId:binding.runId,metadataVersionId:binding.metadataVersionId,businessDate:selected.context.businessDate};
 const resolved={source,sourceEvidence,rows:selected.context.expected};
 writeFileSync(join(f.sources,'later.csv'),'position_id,client_id,security_code,asset_class,industry,market_value,trade_date,op,seq\nPOS-001,CLIENT-001,SEC-DEMO-001,股票,金融,5000.00,2026-09-10,UPSERT,9007199254740995\n');
 assert.equal(f.input(f.sync('later.csv')).source.rowCount,1);
 const inputs={...f.resources,resolved,actorId},proof=customerAnalysisPlanCapability(inputs);
 assert.equal(proof.kind,'MATERIALIZED_HOLDINGS_CUSTOMER_ANALYSIS');
 assert.equal(proof.targetRows,0);
 assert.equal(proof.syncRunId,empty.run.id);
 assert.equal(proof.changeStateHash,binding.changeStateHash);
 assert.doesNotMatch(JSON.stringify(proof),/CLIENT-001|5000\.00|300\.00/);
 assert.equal(customerAnalysisPlanCapability({...inputs,actorId:'other-engineer'}),undefined);
 const run=f.app.store.get('offline_sync_run',empty.run.id,PROJECT);
 f.app.store.update('offline_sync_run',run.id,PROJECT,{changeState:{...run.changeState,changeStateHash:'0'.repeat(64)}});
 assert.equal(customerAnalysisPlanCapability(inputs),undefined);
});
