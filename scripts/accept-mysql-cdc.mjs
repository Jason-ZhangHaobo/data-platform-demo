import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { runV2Cli } from '../bin/shuduo.mjs';
import { V2Client } from '../src/v2/client.mjs';
import { identityPositionMapping } from '../src/v2/ingestion.mjs';
import { createV2Server } from '../src/v2/server.mjs';

test('real Debezium transactions apply to a recoverable holdings target with original snapshots', async t=>{
  const writerPassword=process.env.SHUDUO_CDC_WRITER_PASSWORD;
  const capturePassword=process.env.SHUDUO_CDC_CAPTURE_PASSWORD;
  const classpath=process.env.SHUDUO_CDC_CLASSPATH;
  assert(writerPassword&&capturePassword&&classpath&&writerPassword!==capturePassword);
  const root=mkdtempSync(join(tmpdir(),'shuduo-real-mysql-cdc-'));
  const fixtureRoot=join(root,'sources');
  mkdirSync(fixtureRoot,{mode:0o700});
  const writer=await mysql.createConnection({host:'127.0.0.1',port:3306,database:'shuduo_cdc_test',
    user:'shuduo_cdc_writer',password:writerPassword,connectTimeout:5000});
  let capture, current;
  const closeCurrent=async()=>{
    if(!current)return;
    current.server.closeAllConnections();
    await new Promise(done=>current.server.close(done));
    current.dispose();
    current.store.close();
    current=undefined;
  };
  t.after(async()=>{
    if(capture&&capture.exitCode===null)capture.kill('SIGTERM');
    await closeCurrent();
    await writer.end();
    rmSync(root,{force:true,recursive:true});
  });
  const [[settings]]=await writer.query("SELECT @@log_bin AS enabled, @@binlog_format AS format, @@binlog_row_image AS row_image, VERSION() AS version");
  assert.equal(Number(settings.enabled),1);
  assert.equal(settings.format,'ROW');
  assert.equal(settings.row_image,'FULL');
  const [[empty]]=await writer.query("SELECT COUNT(*) AS rows_before FROM fixture_positions");
  assert.equal(Number(empty.rows_before),0);
  const insert="INSERT INTO fixture_positions VALUES (?,?,?,?,?,?,?)";
  await writer.execute(insert,['POS-CDC-1','CLIENT-001','SEC-DEMO-1','股票','金融','1000.00','2026-09-10']);
  await writer.execute(insert,['POS-CDC-2','CLIENT-002','SEC-DEMO-2','债券','公用事业','500.00','2026-09-10']);
  const engineLog=join(root,'capture.log');
  const fd=openSync(engineLog,'wx',0o600);
  const engine=join(process.env.JAVA_HOME,'bin','java');
  capture=spawn(engine,['-cp',classpath,'cn.shuduo.lab.CaptureMysqlCdc',root],{
    env:{PATH:process.env.PATH,SHUDUO_CDC_CAPTURE_PASSWORD:capturePassword},stdio:['ignore',fd,fd],
  });
  closeSync(fd);
  const exited=new Promise(resolve=>capture.once('exit',resolve));
  // The fixture log may contain only disposable data. Redact both fixture passwords anyway.
  const captureTail=()=>readFileSync(engineLog,'utf8').slice(-2600).replaceAll(capturePassword,'[redacted]').replaceAll(writerPassword,'[redacted]');
  const awaitMarker=async(marker)=>{
    for(let i=0;i<160;i++){
      if(existsSync(join(root,marker)))return;
      if(capture.exitCode!==null)break;
      await delay(400);
    }
    assert.fail('Debezium marker missing '+marker+'\n'+captureTail());
  };
  await awaitMarker('seed-ready');
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['9999.99','POS-CDC-1']);
  await writer.rollback();
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['1100.25','POS-CDC-1']);
  await writer.execute("DELETE FROM fixture_positions WHERE position_id=?",['POS-CDC-2']);
  await writer.execute(insert,['POS-CDC-3','CLIENT-002','SEC-DEMO-3','基金','制造业','275.50','2026-09-10']);
  await writer.commit();
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['1200.25','POS-CDC-1']);
  await writer.commit();
  await awaitMarker('changes-ready');
  writeFileSync(join(root,'stop'),'stop');
  const captureExit=await exited;
  assert.equal(captureExit,0,captureExit===0?undefined:captureTail());

  const seedText=readFileSync(join(root,'seed.jsonl'),'utf8');
  const source=JSON.parse(seedText.split('\n')[0]).source;
  const epochId=randomUUID(), binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({epochId,connectorName:'shuduo_cdc',database:'shuduo_cdc_test',
    table:'fixture_positions',logPrefix:source.file.split('.')[0]}),{mode:0o600});
  const prepare=async (kind,input,output)=>{
    const messages=[],errors=[];
    const code=await runV2Cli(['sync','prepare-cdc','--source-config',binding,'--archive',join(root,input),
      '--kind',kind,'--out-file',join(fixtureRoot,output)],{},{
      output:text=>messages.push(text),error:text=>errors.push(text),
    });
    if(code!==0){
      const layout=readFileSync(join(root,input),'utf8').trimEnd().split('\n').map(line=>{
        const value=JSON.parse(line);
        return {op:value.op,boundary:value.status,snapshot:value.source?.snapshot,keys:Object.keys(value.after??value.before??{}),
          position:value.source?.pos, row:value.source?.row,
          dateType:typeof (value.after??value.before)?.trade_date,order:value.transaction?.total_order,events:value.event_count};
      });
      assert.fail(errors.join(' ')+' '+JSON.stringify(layout));
    }
    return JSON.parse(messages[0]);
  };
  const prepared=await Promise.allSettled([
    prepare('SNAPSHOT','seed.jsonl','cdc_seed.csv'),
    prepare('CHANGES','changes.jsonl','cdc_delta.csv'),
  ]);
  const errors=prepared.filter(result=>result.status==='rejected').map(result=>result.reason.message);
  assert.equal(errors.length,0,errors.join('\n'));
  const [seed,changes]=prepared.map(result=>result.value);
  assert.equal(seed.rowEvents,2);
  assert.deepEqual([changes.transactions,changes.rowEvents,changes.deleteEvents],[2,4,1]);

  async function open(){
    current=createV2Server({root,fixtureRoot,env:{V2_LOCAL_DEVELOPMENT:'true',V2_RELEASE_SCHEDULER_MODE:'DISABLED'}});
    await new Promise(done=>current.server.listen(0,'127.0.0.1',done));
    return new V2Client({baseUrl:'http://127.0.0.1:'+current.server.address().port+'/api/v2',client:'cli'});
  }
  let client=await open();
  const post=(path,body)=>client.request(path,{method:'POST',body,idempotencyKey:randomUUID()});
  const target='journal_positions';
  const batch=async(name,fileName)=>{
    const registered=await post('/sources',{name,sourceType:'LOCAL_CSV',fileName});
    await post('/sources/'+registered.id+'/test',{});
    await post('/sources/'+registered.id+'/metadata',{});
    const task=await post('/sync/tasks',{name,sourceId:registered.id,mode:'INCREMENTAL_CHANGELOG',targetTable:target,
      mapping:identityPositionMapping,keyFields:['position_id'],changeConfig:{epochId,operationField:'op',sequenceField:'seq'}});
    const run=await post('/sync/tasks/'+task.id+'/run',{});
    return {task,run};
  };
  const baseline=await batch('虚构持仓初始快照','cdc_seed.csv');
  const delta=await batch('虚构持仓两笔日志事务','cdc_delta.csv');
  assert.equal(baseline.run.finalCount,2);
  assert.deepEqual([delta.run.readCount,delta.run.inserted,delta.run.updated,delta.run.deleted,delta.run.finalCount],[4,1,2,1,2]);
  const currentKeys=async()=> (await client.request('/sync/targets/'+target+'/rows'))
    .map(row=>[row.position_id,row.market_value]);
  const [currentSource]=await writer.query("SELECT position_id, market_value FROM fixture_positions ORDER BY position_id");
  const expected=[['POS-CDC-1','1200.25'],['POS-CDC-3','275.50']];
  assert.deepEqual(currentSource.map(row=>[row.position_id,row.market_value]),expected);
  assert.deepEqual(await currentKeys(),expected);
  await closeCurrent();
  client=await open();
  const replay=await batch('虚构持仓日志原样重放','cdc_delta.csv');
  assert.deepEqual([replay.run.changeState.duplicateEvents,replay.run.changeState.staleEvents,replay.run.deleted],[3,1,0]);
  assert.deepEqual(await currentKeys(),[['POS-CDC-1','1200.25'],['POS-CDC-3','275.50']]);
  const prior=await client.request('/sync/tasks/'+baseline.task.id+'/runs/'+baseline.run.id+'/snapshot');
  assert.deepEqual(prior.rows.map(row=>row.position_id),['POS-CDC-1','POS-CDC-2']);
  const proof={mysqlCdcVersion:settings.version,connector:'Debezium 3.4.3.Final',seedRows:seed.rowEvents,
    committedTransactions:changes.transactions,rowEvents:changes.rowEvents,deleteEvents:delta.run.deleted,
    finalRows:delta.run.finalCount,duplicateAfterReopen:replay.run.changeState.duplicateEvents,
    staleAfterReopen:replay.run.changeState.staleEvents,historicalRows:prior.rows.length,rollbackExcluded:true,
    binlogArchivedBytes:readFileSync(join(root,'changes.jsonl')).length};
  t.diagnostic(JSON.stringify(proof));
});
