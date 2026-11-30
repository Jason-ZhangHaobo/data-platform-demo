import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { runV2Cli } from '../../bin/shuduo.mjs';
import { parseCsv } from '../../src/v2/ingestion.mjs';
import { prepareMysqlCdcCsv } from '../../src/v2/mysql-cdc-journal.mjs';
import { createV2Server } from '../../src/v2/server.mjs';
import { V2Client } from '../../src/v2/client.mjs';

const config={epochId:'44444444-4444-4444-8444-444444444444',connectorName:'shuduo_cdc',database:'fixture_db',
  table:'positions',logPrefix:'mysql-bin'};
const holdings=position_id=>({position_id,client_id:'CLIENT-002',security_code:'SEC-DEMO-1',asset_class:'股票',
  industry:'金融',market_value:'1100.25',trade_date:20706});
const source=(pos,snapshot='false',row=0)=>({connector:'mysql',name:config.connectorName,db:config.database,
  table:config.table,file:'mysql-bin.000014',pos,row,snapshot});
const jsonl=records=>records.map(value=>JSON.stringify(value)).join('\n')+'\n';
const s1={op:'r',before:null,after:holdings('POS-1'),source:source(100,'first')};
const s2={...s1,after:holdings('POS-2'),source:source(100,'last',1)};
const tx=id=>({status:'BEGIN',id});
const end=(id,event_count)=>({status:'END',id,event_count});
const change=(id,order,op,before,after,pos)=>({op,before,after,source:source(pos),transaction:{id,total_order:order}});
const edit=change('tx-1',1,'u',holdings('POS-1'),{...holdings('POS-1'),market_value:'2000.05'},130);
const deletion=change('tx-1',2,'d',holdings('POS-2'),null,140);
const archive=[tx('tx-1'),edit,deletion,end('tx-1',2)];

test('snapshot and committed transactions preserve source precision on the existing CSV changelog',()=>{
  const seed=prepareMysqlCdcCsv(jsonl([s1,s2]),config,'SNAPSHOT');
  assert.deepEqual(parseCsv(seed.csv).rows.map(row=>[row.position_id,row.seq]),[['POS-1','0'],['POS-2','0']]);
  const input=jsonl(archive), delta=prepareMysqlCdcCsv(input,config,'CHANGES');
  const rows=parseCsv(delta.csv).rows;
  assert.deepEqual(rows.map(row=>[row.position_id,row.market_value,row.op]),
    [['POS-1','2000.05','UPSERT'],['POS-2','1100.25','DELETE']]);
  assert.equal(rows[0].trade_date,new Date(20706*86400000).toISOString().slice(0,10));
  assert(BigInt(rows[0].seq)>BigInt(Number.MAX_SAFE_INTEGER));
  assert(BigInt(rows[1].seq)>BigInt(rows[0].seq));
  assert.deepEqual([delta.receipt.transactions,delta.receipt.rowEvents,delta.receipt.deleteEvents],[1,2,1]);
  assert.equal(delta.receipt.archiveSha256,createHash('sha256').update(input).digest('hex'));
  assert.equal(delta.receipt.csvSha256,createHash('sha256').update(delta.csv).digest('hex'));
});

test('missing commits, partial rows, out-of-scope sources and reordered positions never produce a batch',()=>{
  for(const [records,code] of [
    [archive.slice(0,-1),'MYSQL_CDC_JOURNAL_INCOMPLETE'],
    [[...archive.slice(0,-1),end('tx-1',3)],'MYSQL_CDC_TRANSACTION_INVALID'],
    [[tx('tx-1'),{...edit,after:{position_id:'POS-1'}},end('tx-1',1)],'MYSQL_CDC_ROW_INVALID'],
    [[tx('tx-1'),{...edit,source:{...edit.source,table:'another_table'}},end('tx-1',1)],'MYSQL_CDC_SOURCE_MISMATCH'],
    [[tx('tx-1'),edit,{...deletion,source:source(125)},end('tx-1',2)],'MYSQL_CDC_POSITION_INVALID'],
  ])assert.throws(()=>prepareMysqlCdcCsv(jsonl(records),config,'CHANGES'),{code});
  assert.throws(()=>prepareMysqlCdcCsv(jsonl([s1]),config,'SNAPSHOT'),{code:'MYSQL_CDC_JOURNAL_INCOMPLETE'});
  assert.throws(()=>prepareMysqlCdcCsv(jsonl([{...s1,source:source(100,'true')},s2]),config,'SNAPSHOT'),
    {code:'MYSQL_CDC_JOURNAL_INCOMPLETE'});
  assert.throws(()=>prepareMysqlCdcCsv(jsonl([s1,{...s2,source:source(210,'last')}]),config,'SNAPSHOT'),{code:'MYSQL_CDC_SNAPSHOT_INVALID'});
});

test('complete empty transaction envelopes are recorded separately and never land rows',()=>{
  const empty=[tx('empty'),end('empty',0)];
  const restored=prepareMysqlCdcCsv(jsonl([...empty,...archive]),config,'CHANGES');
  assert.equal(restored.receipt.emptyTransactions,1);
  assert.equal(restored.receipt.transactions,1);
  assert.equal(restored.csv,prepareMysqlCdcCsv(jsonl(archive),config,'CHANGES').csv);
  assert.throws(()=>prepareMysqlCdcCsv(jsonl(empty),config,'CHANGES'),{code:'MYSQL_CDC_JOURNAL_INCOMPLETE'});
  assert.throws(()=>prepareMysqlCdcCsv(jsonl([end('orphan',0),...archive]),config,'CHANGES'),
    {code:'MYSQL_CDC_TRANSACTION_INVALID'});
});

test('the local archive command never writes incomplete results or replaces a prior file',async t=>{
  const root=mkdtempSync(join(tmpdir(),'shuduo-cdc-'));
  t.after(()=>rmSync(root,{force:true,recursive:true}));
  const input=join(root,'journal.jsonl'), binding=join(root,'source.json'), output=join(root,'ready.csv');
  writeFileSync(binding,JSON.stringify(config));
  const out=[],errors=[];
  const run=()=>runV2Cli(['sync','prepare-cdc','--source-config',binding,'--archive',input,'--kind','CHANGES','--out-file',output],
    {},{output:line=>out.push(line),error:line=>errors.push(line)});
  writeFileSync(input,jsonl(archive.slice(0,-1)));
  assert.equal(await run(),1);
  assert(!existsSync(output));
  writeFileSync(input,jsonl(archive));
  assert.equal(await run(),0,errors.join(' '));
  const bytes=readFileSync(output,'utf8');
  assert.equal(statSync(output).mode&0o777,0o600);
  assert(!Object.hasOwn(JSON.parse(out[0]),'csv'));
  assert.equal(await run(),1);
  assert.equal(readFileSync(output,'utf8'),bytes);
});

test('apply-cdc durably recovers a lost write receipt and refuses to overtake a pending or completed batch',async t=>{
  const root=mkdtempSync(join(tmpdir(),'shuduo-apply-cdc-')), fixtureDir=join(root,'sources');
  mkdirSync(fixtureDir,{mode:0o700});
  const app=createV2Server({root,fixtureRoot:fixtureDir,env:{V2_LOCAL_DEVELOPMENT:'true',V2_RELEASE_SCHEDULER_MODE:'DISABLED'}});
  t.after(async()=>{app.server.closeAllConnections();await new Promise(done=>app.server.close(done));
    app.dispose();app.store.close();rmSync(root,{force:true,recursive:true});});
  await new Promise(done=>app.server.listen(0,'127.0.0.1',done));
  const client=new V2Client({baseUrl:'http://127.0.0.1:'+app.server.address().port+'/api/v2',client:'cli'});
  const seed=join(root,'seed.jsonl'), delta=join(root,'delta.jsonl'), next=join(root,'next.jsonl'),
    checkpoint=join(root,'checkpoint.json'),binding=join(root,'binding.json');
  writeFileSync(seed,jsonl([s1,s2])); writeFileSync(delta,jsonl(archive)); writeFileSync(binding,JSON.stringify(config));
  writeFileSync(next,jsonl([tx('tx-2'),
    change('tx-2',1,'u',holdings('POS-1'),{...holdings('POS-1'),market_value:'3000.15'},155),
    end('tx-2',1)]));
  const apply=async(kind,input,{connector=client,status=0}={})=>{
    const out=[],errors=[];
    assert.equal(await runV2Cli(['sync','apply-cdc','--source-config',binding,'--archive',input,'--kind',kind,
      '--fixture-dir',fixtureDir,'--target-table','journal_positions','--checkpoint',checkpoint],
    {},{client:connector,output:line=>out.push(line),error:line=>errors.push(line)}),status,errors.join(' '));
    return status===0?JSON.parse(out[0]):errors.join(' ');
  };
  const initial=await apply('SNAPSHOT',seed);
  assert.equal(initial.finalRows,2);
  assert.equal(statSync(checkpoint).mode&0o777,0o600);
  let lost;
  assert.match(await apply('CHANGES',delta,{status:1,connector:{baseUrl:client.baseUrl,projectId:client.projectId,
    async request(path,options){
      const result=await client.request(path,options);
      if(options?.method==='POST'&&path.endsWith('/run')){lost=result;throw Error('fixture response lost after commit');}
      return result;
    },
  }}),/fixture response lost/);
  assert.match(await apply('CHANGES',next,{status:1}),/相同的归档/);
  const recovered=await apply('CHANGES',delta);
  assert.equal(recovered.runId,lost.id);
  assert.equal(recovered.recoveredOriginal,true);
  assert.equal(recovered.deleted,1);
  const last=await apply('CHANGES',next);
  assert.equal(last.finalRows,1);
  assert.equal((await apply('CHANGES',delta)).runId,lost.id);
  const rows=await client.request('/sync/targets/journal_positions/rows');
  assert.deepEqual(rows.map(row=>[row.position_id,row.market_value]),[['POS-1','3000.15']]);
  const rejectedTask='/sync/tasks/'+recovered.taskId+'/run';
  await assert.rejects(client.request(rejectedTask,{method:'POST',body:{expectedPreviousRunId:initial.runId}}),
    {status:409,code:'CHANGE_PREVIOUS_RUN_CHANGED'});
  const tasks=(await client.request('/sync/tasks')).filter(task=>task.targetTable==='journal_positions');
  assert.equal(tasks.length,3);
  assert(tasks.every(task=>task.runs.length===1));
  const original=await client.request('/sync/tasks/'+initial.taskId+'/runs/'+initial.runId+'/snapshot');
  assert.equal(original.rows.length,2);
});
