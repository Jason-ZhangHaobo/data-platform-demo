import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readInvitedPagesGrant} from '../../src/v2/invited-pages-grant-client.mjs';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';

function example() {
  const requestId='invited-pages-'+randomUUID();
  const expected={requestId,pilotId:'a'.repeat(64),startsAt:'2026-01-02T03:00:00.000Z',expiresAt:'2026-01-02T04:00:00.000Z',
    sourceBinding:{taskId:randomUUID(),releaseId:randomUUID(),packageDigest:'b'.repeat(64),sourceReleaseRunId:randomUUID()},
    dapiServiceId:randomUUID(),dapiVersionId:randomUUID(),xapiServiceId:randomUUID(),xapiVersionId:randomUUID()};
  return {expected,receipt:{...expected,protocol:'shuduo-invited-pages-grant/v1',applicationId:randomUUID(),status:'ACTIVE'}};
}

test('inspection uses only the original invited issuance GET across the GUI, CLI and MCP',async()=>{
  const {expected,receipt}=example(),calls=[];
  const client={request:(path,options)=>{calls.push(path);assert.equal(options,undefined);return receipt;}};
  assert.deepEqual(await readInvitedPagesGrant(client,expected),receipt);
  let cli;
  assert.equal(await runV2Cli(['apps','pages-grant','--request-id',expected.requestId],{},
    {client,output:s=>{cli=JSON.parse(s);},error:s=>assert.fail(s)}),0);
  const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'service_invited_pages_grant',arguments:{requestId:expected.requestId}}},{client}));
  assert.deepEqual(cli,receipt);
  assert.deepEqual(rpc.result?.structuredContent,receipt);
  assert.deepEqual(calls,Array(3).fill('/data-services/applications/requests/'+expected.requestId));
});

test('wrong batch, window, grant, version or unexpected response data cannot confirm a receipt',async()=>{
  const {expected,receipt}=example();
  for(const change of [
    r=>{r.requestId='invited-pages-'+randomUUID();},r=>{r.sourceBinding.sourceReleaseRunId=randomUUID();},
    r=>{r.sourceBinding.taskId=randomUUID();},r=>{r.sourceBinding.packageDigest='c'.repeat(64);},
    r=>{r.pilotId='d'.repeat(64);},r=>{r.startsAt='2026-01-02T03:00:01.000Z';},
    r=>{r.expiresAt=r.startsAt;},r=>{r.startsAt='2026-01-02';},r=>{r.xapiVersionId=randomUUID();},r=>{r.dapiServiceId=randomUUID();},
    r=>{r.applicationId='';},r=>{r.status='UNCONFIRMED';},r=>{r.token='fixture-only';},
    r=>{r.sourceBinding.actor='fixture-only';},r=>{r.xapiServiceId=r.dapiServiceId;},
  ]){
    const altered=structuredClone(receipt);change(altered);
    await assert.rejects(readInvitedPagesGrant({request:()=>altered},expected));
  }
  let reads=0;
  await assert.rejects(readInvitedPagesGrant({request:()=>{reads++;return receipt;}},{requestId:randomUUID()}));
  assert.equal(reads,0);
});
