import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { runV2Cli } from '../../bin/shuduo.mjs';
import { parseCsv } from '../../src/v2/ingestion.mjs';
import { prepareMysqlCdcCsv } from '../../src/v2/mysql-cdc-journal.mjs';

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
