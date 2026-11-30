import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { runV2Cli } from '../bin/shuduo.mjs';
import { V2Client } from '../src/v2/client.mjs';
import { createV2Server } from '../src/v2/server.mjs';
import { prepareMysqlCdcCsv } from '../src/v2/mysql-cdc-journal.mjs';

test('real Debezium restarts at its saved offset and a lost target receipt recovers the original run', async t=>{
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
  const engine=join(process.env.JAVA_HOME,'bin','java');
  const startCapture=phase=>{
    const journal=join(root,phase);
    mkdirSync(journal,{mode:0o700});
    const engineLog=join(journal,'capture.log');
    const fd=openSync(engineLog,'wx',0o600);
    capture=spawn(engine,['-cp',classpath,'cn.shuduo.lab.CaptureMysqlCdc',root,journal,phase],{
      env:{PATH:process.env.PATH,SHUDUO_CDC_CAPTURE_PASSWORD:capturePassword},stdio:['ignore',fd,fd],
    });
    closeSync(fd);
    const child=capture;
    const exited=new Promise(resolve=>child.once('exit',resolve));
    const tail=()=>readFileSync(engineLog,'utf8').slice(-2600).replaceAll(capturePassword,'[redacted]').replaceAll(writerPassword,'[redacted]');
    const capturedShape=()=>{
      const archived=join(journal,'changes.jsonl');
      return !existsSync(archived)?[]:readFileSync(archived,'utf8').trimEnd().split('\n').map(line=>{
        const item=JSON.parse(line);
        return {op:item.op,status:item.status,eventCount:item.event_count,position:item.source?.pos,ordinal:item.transaction?.total_order};
      });
    };
    return {journal,
      async awaitMarker(marker){
        for(let i=0;i<150;i++){
          if(existsSync(join(journal,marker)))return;
          if(child.exitCode!==null)break;
          await delay(400);
        }
        assert.fail('Debezium marker missing '+phase+'/'+marker+'\n'+tail());
      },
      async stop(){
        writeFileSync(join(journal,'stop'),'stop');
        const code=await exited;
        assert.equal(code,0,code===0?undefined:JSON.stringify(capturedShape())+'\n'+tail());
      },
    };
  };
  const initial=startCapture('initial');
  await initial.awaitMarker('seed-ready');
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['9999.99','POS-CDC-1']);
  await writer.rollback();
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['1100.25','POS-CDC-1']);
  await writer.execute("DELETE FROM fixture_positions WHERE position_id=?",['POS-CDC-2']);
  await writer.execute(insert,['POS-CDC-3','CLIENT-002','SEC-DEMO-3','基金','制造业','275.50','2026-09-10']);
  await writer.commit();
  await initial.awaitMarker('changes-ready');
  await initial.stop();
  const offsets=join(root,'offsets');
  const previousOffsetHash=createHash('sha256').update(readFileSync(offsets)).digest('hex');
  assert(readFileSync(join(root,'schema-history')).length>0);
  // The connector process is stopped while this transaction commits.
  await writer.beginTransaction();
  await writer.execute("UPDATE fixture_positions SET market_value=? WHERE position_id=?",['1200.25','POS-CDC-1']);
  await writer.commit();
  const resumed=startCapture('resume');
  await resumed.awaitMarker('changes-ready');
  await resumed.stop();
  assert(!existsSync(join(resumed.journal,'seed.jsonl')));
  assert.notEqual(createHash('sha256').update(readFileSync(offsets)).digest('hex'),previousOffsetHash);

  const seedArchive=join(initial.journal,'seed.jsonl'), firstArchive=join(initial.journal,'changes.jsonl'),
    secondArchive=join(resumed.journal,'changes.jsonl');
  const seedText=readFileSync(seedArchive,'utf8');
  const source=JSON.parse(seedText.split('\n')[0]).source;
  const epochId=randomUUID(), binding=join(root,'binding.json');
  const sourceConfig={epochId,connectorName:'shuduo_cdc',database:'shuduo_cdc_test',
    table:'fixture_positions',logPrefix:source.file.split('.')[0]};
  writeFileSync(binding,JSON.stringify(sourceConfig),{mode:0o600});
  const seed=prepareMysqlCdcCsv(seedText,sourceConfig,'SNAPSHOT').receipt;
  const first=prepareMysqlCdcCsv(readFileSync(firstArchive,'utf8'),sourceConfig,'CHANGES').receipt;
  const second=prepareMysqlCdcCsv(readFileSync(secondArchive,'utf8'),sourceConfig,'CHANGES').receipt;
  assert.equal(seed.rowEvents,2);
  assert.deepEqual([first.transactions,first.rowEvents,first.deleteEvents],[1,3,1]);
  assert.deepEqual([second.transactions,second.rowEvents,second.deleteEvents],[1,1,0]);
  assert(BigInt(second.firstPosition)>BigInt(first.lastPosition));

  let port=0;
  async function open(){
    current=createV2Server({root,fixtureRoot,env:{V2_LOCAL_DEVELOPMENT:'true',V2_RELEASE_SCHEDULER_MODE:'DISABLED'}});
    await new Promise((done,fail)=>current.server.once('error',fail).listen(port,'127.0.0.1',done));
    port=current.server.address().port;
    return new V2Client({baseUrl:'http://127.0.0.1:'+port+'/api/v2',client:'cli',
      fetchImpl(url,options){
        // Match separate CLI processes across the fixture's same-port restart.
        // No request is retried by the test transport.
        const headers=new Headers(options.headers);
        headers.set('Connection','close');
        return fetch(url,{...options,headers});
      },
    });
  }
  let client=await open();
  const target='journal_positions', checkpoint=join(root,'apply-checkpoint.json');
  const apply=async(kind,archive,{connector=client,expectedExit=0}={})=>{
    const messages=[],errors=[];
    const status=await runV2Cli(['sync','apply-cdc','--source-config',binding,'--archive',archive,'--kind',kind,
      '--fixture-dir',fixtureRoot,'--target-table',target,'--checkpoint',checkpoint],{},
    {client:connector,output:x=>messages.push(x),error:x=>errors.push(x)});
    assert.equal(status,expectedExit,errors.join('\n'));
    if(status===0)return JSON.parse(messages[0]);
  };
  const baseline=await apply('SNAPSHOT',seedArchive);
  assert.equal(baseline.finalRows,2);
  let lostRun;
  await apply('CHANGES',firstArchive,{expectedExit:1,connector:{baseUrl:client.baseUrl,projectId:client.projectId,
    async request(path,options){
      const result=await client.request(path,options);
      if(options?.method==='POST'&&path.endsWith('/run')){
        lostRun=result;
        throw Error('fixture: committed response disconnected');
      }
      return result;
    },
  }});
  assert(lostRun?.id);
  await closeCurrent();
  client=await open();
  const recovered=await apply('CHANGES',firstArchive);
  assert.equal(recovered.runId,lostRun.id);
  assert.equal(recovered.recoveredOriginal,true);
  assert.equal(recovered.deleted,1);
  const delta=await apply('CHANGES',secondArchive);
  assert.equal(delta.finalRows,2);
  const currentKeys=async()=> (await client.request('/sync/targets/'+target+'/rows'))
    .map(row=>[row.position_id,row.market_value]);
  const [currentSource]=await writer.query("SELECT position_id, market_value FROM fixture_positions ORDER BY position_id");
  const expected=[['POS-CDC-1','1200.25'],['POS-CDC-3','275.50']];
  assert.deepEqual(currentSource.map(row=>[row.position_id,row.market_value]),expected);
  assert.deepEqual(await currentKeys(),expected);
  const replay=await apply('CHANGES',firstArchive);
  assert.equal(replay.replayed,true);
  assert.equal(replay.runId,lostRun.id);
  const tasks=(await client.request('/sync/tasks')).filter(task=>task.targetTable===target);
  assert.equal(tasks.length,3);
  assert(tasks.every(task=>task.runs.length===1));
  const prior=await client.request('/sync/tasks/'+baseline.taskId+'/runs/'+baseline.runId+'/snapshot');
  assert.deepEqual(prior.rows.map(row=>row.position_id),['POS-CDC-1','POS-CDC-2']);
  const proof={mysqlCdcVersion:settings.version,connector:'Debezium 3.4.3.Final',seedRows:seed.rowEvents,
    committedTransactions:first.transactions+second.transactions,rowEvents:first.rowEvents+second.rowEvents,
    deleteEvents:recovered.deleted,finalRows:delta.finalRows,noNewSnapshotOnResume:true,
    committedWhileConnectorDown:second.rowEvents,recoveredOriginal:recovered.recoveredOriginal,
    emptyTransactionsOnResume:second.emptyTransactions,
    sameRunAfterResponseLoss:recovered.runId===lostRun.id,sourceRestarts:1,applicationRestarts:1,
    finishedBatches:tasks.length,historicalRows:prior.rows.length,rollbackExcluded:true};
  t.diagnostic(JSON.stringify(proof));
});
