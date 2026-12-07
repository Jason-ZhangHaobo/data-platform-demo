import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import {V2Client} from '../../src/v2/client.mjs';
import {publicationSelectorInput,publicationReadPath,publicationHistoryPath,publicationHistoryDownloadPath,publicationSelectorFromUrl,privatePublicationReadRoute} from '../../src/v2/publication-request.mjs';
import {publicationHistoryExport,publicationConsumptionProtocol} from '../../src/v2/publication-history-export.mjs';
import {readPublicationHistoryAttachment} from '../../src/v2/publication-history-file.mjs';
import {fundPublicationPairStatus,publicationAgentConsumptionProtocol} from '../../src/v2/publication-consumption-check.mjs';
import {readFundPublicationPagination} from '../../web/src/fund-publication-pagination.ts';
import {readPublicationReceipt} from '../../web/src/publication-receipt-review.ts';

const taskId='00000000-0000-4000-8000-000000000001',runId='00000000-0000-4000-8000-000000000002',verificationId='00000000-0000-4000-8000-000000000003',releaseId='00000000-0000-4000-8000-000000000004';
const manual={sourceKind:'MANUAL',sourceRunId:runId,packageDigest:'a'.repeat(64),verificationId};

test('CLI and MCP use the creator’s stored package history without any publication write or Worker reconciliation',async()=>{
  const selection={...manual,sourceKind:'AGENT',releaseId},requests=[];
  const receipt={readMode:'SAVED_HISTORY',release:{id:releaseId},runs:[],alerts:[],events:[]};
  const client={request:async(path,options)=>{requests.push(path);assert.equal(options,undefined);return receipt;}};
  let cli;
  assert.equal(await runV2Cli(['agent','publication-history','--id',taskId,'--source-kind','AGENT',
    '--source-run-id',runId,'--package-digest',selection.packageDigest,'--verification-id',verificationId,'--release-id',releaseId],
    {},{client,output:s=>{cli=JSON.parse(s);},error:()=>{}}),0);
  const call=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:2,method:'tools/call',
    params:{name:'agent_publication_history',arguments:{taskId,...selection}}},{client}));
  assert.deepEqual(call.result.structuredContent,cli);assert.deepEqual(cli,receipt);
  assert.deepEqual(requests,Array(2).fill(publicationHistoryPath(taskId,selection)));
});

const selection={...manual,sourceKind:'AGENT',releaseId};
const fixtureId=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const cliAttachment=['agent','publication-history','--id',taskId,'--source-kind','AGENT','--source-run-id',runId,
  '--package-digest',selection.packageDigest,'--verification-id',verificationId,'--release-id',releaseId];
function attachmentFixture({fund = false, waiting = false} = {}) {
  const binding={packageId:fixtureId(5),packageDigest:selection.packageDigest,reviewDigest:'b'.repeat(64),sourceKind:'AGENT',
    sourceAgentTaskId:taskId,sourceRunId:runId};
  const release={...binding,id:releaseId,scope:'PRIVATE_CLOUD_TEST',sourceRevisionId:fixtureId(6),sourceCodeHash:'c'.repeat(64),
    verificationId,runCount:2,status:waiting?'WAITING_SCHEDULER':'COMPLETED_CLOUD_TEST',health:waiting?'PENDING':'HEALTHY',
    ...(fund?{fundBusinessDate:'2026-09-10'}:{})};
  const at=second=>new Date(Date.UTC(2026,8,11,1,0,second)).toISOString();
  const runs=[1,2].map(sequence=>({...binding,id:fixtureId(6+sequence),releaseId,sequence,status:waiting?'SCHEDULED':'SUCCEEDED',
    schedulerTriggered:!waiting,...(waiting?{}:{triggeredAt:at((sequence-1)*3),finishedAt:at(sequence*3),
      engine:'Apache Spark',mainSqlExecuted:true,testSqlValidation:{passed:true},validation:{passed:true}})}));
  const events=waiting?[]:runs.map((run,i)=>({id:fixtureId(9+i),type:'BATCH_SUCCEEDED',status:'SUCCEEDED',observedAt:run.finishedAt,
    releaseId,releaseRunId:run.id,packageDigest:release.packageDigest}));
  const consumption=waiting?undefined:{protocol:publicationConsumptionProtocol,batches:runs.map((run,i)=>({batchId:run.id,
    sequence:run.sequence,status:'READ',calls:[{type:'DAPI',versionId:fixtureId(11+i),applicationId:fixtureId(13+i),
      applicationStatus:'REVOKED',callIdDigest:String(i+1).repeat(64),sourceDigest:'d'.repeat(64),rowsDigest:'e'.repeat(64),
      rowCount:2,finishedAt:run.finishedAt,paginationComplete:true}]}))};
  return JSON.parse(JSON.stringify(publicationHistoryExport({release,runs,events,alerts:[],monitoringVerified:!waiting},consumption)));
}

test('fund batch pagination requires the original application, both versions, full independent pages and revocation',()=>{
  const {runs,consumption}=attachmentFixture({fund:true});
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const agent={protocol:publicationAgentConsumptionProtocol,batches:consumption.batches.map((batch,index)=>{
    const [dapi]=batch.calls;
    const xapi={...dapi,type:'XAPI',versionId:fixtureId(23+index),callIdDigest:hash('bearer-xapi-'+index)};
    batch.calls.push(xapi);
    const calls=batch.calls.map(({applicationId,paginationComplete,...call})=>({...call,
      callIdDigest:hash('agent-'+call.type+index),paginationDigest:hash('pages-'+call.type+index),
      paginationUnit:call.type==='DAPI'?'FUND_EXPOSURE_ROWS':'PORTFOLIO_DATE_GROUPS'}));
    return {batchId:batch.batchId,sequence:batch.sequence,status:'READ',delegations:[{
      requestDigest:hash('request-'+index),applicationId:dapi.applicationId,calls,
    }]};
  })};
  const compare=(external=consumption,delegated=agent)=>fundPublicationPairStatus(external,delegated,runs);
  assert.deepEqual(compare(),['COMPLETE','COMPLETE']);
  const firstChanged=patch=>{
    const changed=structuredClone(consumption);
    Object.assign(changed.batches[0].calls[0],patch);
    return changed;
  };
  for(const patch of [{paginationComplete:false},{applicationStatus:'ACTIVE'},{versionId:fixtureId(45)},{applicationId:fixtureId(46)},
    {sourceDigest:hash('different source')}])assert.deepEqual(compare(firstChanged(patch)),['PENDING','COMPLETE']);
  const truncated=structuredClone(agent);
  truncated.batches[1].status='TRUNCATED';
  assert.deepEqual(compare(consumption,truncated),['COMPLETE','UNCONFIRMED']);
  assert.deepEqual(fundPublicationPairStatus(consumption,undefined,runs),['PENDING','PENDING']);
  assert.throws(()=>compare(firstChanged({callIdDigest:agent.batches[0].delegations[0].calls[0].callIdDigest})),/未确认/);
  assert.throws(()=>compare({...consumption,batches:consumption.batches.toReversed()}),/未确认/);
});

test('the fund workbench reads the original attachment once and rejects unconfirmed or differently reviewed releases',async()=>{
  const attachment=attachmentFixture({fund:true}),release=attachment.release;
  const target={taskId,releaseId,revisionId:release.sourceRevisionId,revisionHash:release.sourceCodeHash,sourceRunId:runId,
    packageId:release.packageId,packageDigest:release.packageDigest,verificationId,reviewDigest:release.reviewDigest,
    businessDate:release.fundBusinessDate,batchIds:attachment.runs.map(run=>run.id)};
  const requests=[];
  const read=(value,selected=target)=>readFundPublicationPagination(async(path,body)=>{
    assert.equal(body,undefined);
    requests.push(path);
    return value;
  },selected);
  assert.deepEqual(await read(attachment),['PENDING','PENDING']);
  assert.deepEqual(requests,[publicationHistoryDownloadPath(taskId,selection)]);
  for(const changed of [{reviewDigest:'f'.repeat(64)},{batchIds:target.batchIds.toReversed()},{businessDate:'2026-09-11'}])
    await assert.rejects(read(attachment,{...target,...changed}),/未能对应/);
  await assert.rejects(read({...attachment,monitoringVerified:false}),/未能对应/);
});

function attachmentClient(body, requests, override={}) {
  return new V2Client({fetchImpl:async(url,options)=>{
    requests.push({url,method:options.method,body:options.body});
    return new Response(body,{status:200,headers:{'content-type':'application/json','cache-control':'no-store',
      'content-disposition':`attachment; filename="shuduo-publication-${releaseId}.json"`,...override}});
  }});
}

test('the workbench reads the same original attachment as the CLI and preserves the exact batch outcome',async()=>{
  const completed=attachmentFixture(), waiting=attachmentFixture({waiting:true});
  const target={taskId,releaseId,revisionId:completed.release.sourceRevisionId,
    firstBatchId:completed.runs[0].id,secondBatchId:completed.runs[1].id,
    source:{runId,verificationId,packageDigest:selection.packageDigest,reviewDigest:completed.release.reviewDigest},
    attachmentIdentity:{packageId:completed.release.packageId,revisionHash:completed.release.sourceCodeHash}};
  const expectedPath=publicationHistoryDownloadPath(taskId,selection);
  const read=value=>readPublicationReceipt(async(path,...rest)=>{
    assert.equal(path,expectedPath);
    assert.deepEqual(rest,[]);
    return value;
  },target);
  const ready=await read(completed);
  assert.equal(ready.monitoring,'MATCHED');
  assert.deepEqual(ready.batches.map(batch=>batch.sequence),[1,2]);
  assert.deepEqual(ready.consumption.batches.map(batch=>batch.services.map(service=>service.observedCalls)),[[1,0],[1,0]]);
  const pending=await read(waiting);
  assert.equal(pending.monitoring,'UNCONFIRMED');
  assert.deepEqual(pending.batches.map(batch=>batch.schedulerTriggered),[false,false]);
  assert.equal(pending.consumption,undefined);

  for(const change of [
    value=>{value.release.sourceCodeHash='9'.repeat(64);},
    value=>{value.release.reviewDigest='9'.repeat(64);},
    value=>{value.runs[0].id=fixtureId(40);},
    value=>{value.runs[1].triggeredAt=value.runs[0].triggeredAt;},
    value=>{value.consumption.batches[0].batchId=value.runs[1].id;},
  ]){
    const changed=structuredClone(completed);
    change(changed);
    await assert.rejects(read(changed),/未能对应/);
  }
});

test('CLI saves exact attachment bytes and MCP reads the same verified attachment without writes',async t=>{
  const root=mkdtempSync(join(tmpdir(),'shuduo-publication-attachment-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const attachment=attachmentFixture({fund:true}), bytes=Buffer.from(JSON.stringify(attachment,null,2)+'\n');
  const requests=[], client=attachmentClient(bytes,requests), file=join(root,'new-attachment.json');
  let summary;
  assert.equal(await runV2Cli([...cliAttachment,'--out-file',file],{},
    {client,output:line=>{summary=JSON.parse(line);},error:line=>assert.fail(line)}),0);
  assert.deepEqual(readFileSync(file),bytes);
  assert.equal(lstatSync(file).mode&0o777,0o600);
  assert.deepEqual(summary,{saved:true,releaseId,batches:2,monitoringVerified:true,sha256:createHash('sha256').update(bytes).digest('hex')});
  const reply=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:3,method:'tools/call',
    params:{name:'agent_publication_history',arguments:{taskId,...selection,attachment:true}}},{client}));
  assert.deepEqual(reply.result.structuredContent,attachment);
  assert.deepEqual(requests,Array(2).fill({url:client.baseUrl+publicationHistoryDownloadPath(taskId,selection),method:'GET',body:undefined}));
  assert.equal(await runV2Cli([...cliAttachment,'--out-file',file],{},{client,output:()=>{},error:()=>{}}),1);
  assert.equal(requests.length,2);
  assert.deepEqual(readFileSync(file),bytes);
});

test('attachment reader preserves waiting monitoring and rejects mismatch, unexpected details and malformed headers',async t=>{
  const root=mkdtempSync(join(tmpdir(),'shuduo-publication-attachment-invalid-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const waiting=attachmentFixture({waiting:true});
  assert.deepEqual((await readPublicationHistoryAttachment(attachmentClient(JSON.stringify(waiting),[]),taskId,selection)).attachment,waiting);
  for (const change of [
    value=>{value.release.id=fixtureId(99);},
    value=>value.runs.reverse(),
    value=>{value.runs[0].rows=[{secret:'synthetic business row'}];},
    value=>{value.events[0].observedAt='BAD_TIMESTAMP';},
    value=>{value.runs[1].triggeredAt=value.runs[0].triggeredAt;},
    value=>{value.consumption.batches[0].calls[0].role='synthetic invalid field';},
    value=>{value.consumption.batches[1].calls[0].callIdDigest=value.consumption.batches[0].calls[0].callIdDigest;},
  ]) {
    const value=attachmentFixture();
    change(value);
    const requests=[], client=attachmentClient(JSON.stringify(value),requests), file=join(root,'reject.json');
    let error;
    assert.equal(await runV2Cli([...cliAttachment,'--out-file',file],{},{client,output:()=>{},error:line=>{error=line;}}),1);
    assert.equal(existsSync(file),false);
    assert.equal(requests.length,1);
    assert.doesNotMatch(error,/synthetic business row|BAD_TIMESTAMP|synthetic invalid field/);
  }
  const absent=[], client=attachmentClient(JSON.stringify(waiting),absent);
  await assert.rejects(readPublicationHistoryAttachment(client,taskId,{...selection,releaseId:undefined}));
  assert.equal(absent.length,0);
  await assert.rejects(readPublicationHistoryAttachment(attachmentClient(JSON.stringify(waiting),[],
    {'content-disposition':'inline'}),taskId,selection),{code:'JSON_ATTACHMENT_REJECTED'});
});

test('a conversation can read an exact saved package before learning its release ID',()=>{
  const version={...manual,sourceKind:'AGENT'};
  for(const input of [version,{...version,releaseId}]){
    const path=publicationHistoryPath(taskId,input);
    assert.equal(path.split('?')[0],`/agent/tasks/${taskId}/publication/history`);
    assert.deepEqual(publicationSelectorFromUrl(path),input);
  }
  for(const selector of [manual,{}, {...version,verificationId:undefined},{packageDigest:version.packageDigest,releaseId}]){
    assert.throws(()=>publicationHistoryPath(taskId,selector),{code:'PUBLICATION_SELECTOR_INVALID'});
  }
});

test('pure selector syntax preserves legacy omission and round-trips precise manual/agent query keys',()=>{
  assert.deepEqual(publicationSelectorInput(),{});assert.equal(publicationReadPath(taskId),`/agent/tasks/${taskId}/publication`);
  for(const selector of [manual,{...manual,releaseId},{packageDigest:'a'.repeat(64),verificationId},{sourceKind:'AGENT'},{}]){
    const input=structuredClone(selector),path=publicationReadPath(taskId,input);
    assert.deepEqual(publicationSelectorFromUrl(path),selector);assert.deepEqual(input,selector);
    assert.deepEqual(publicationSelectorFromUrl(new URL(path,'https://example.invalid')),selector);
  }
});

test('selector validation rejects missing manual binding, unknown keys, actor override and unsafe values',()=>{
  for(const input of [null,[],true,{actorId:'any'},{...manual,submittedBy:'other'},{source_kind:'MANUAL'},
    {...manual,sourceKind:'manual'}, {...manual,sourceRunId:'../run'}, {...manual,sourceRunId:''},
    {...manual,sourceRunId:'a'.repeat(101)},{...manual,verificationId:undefined},{...manual,packageDigest:'A'.repeat(64)},
    {sourceKind:'MANUAL',sourceRunId:runId},{sourceKind:'MANUAL',packageDigest:'a'.repeat(64),verificationId},
    {releaseId:'id\u0000'},{sourceKind:'AGENT',surprise:'ignored?'}]){
    assert.throws(()=>publicationSelectorInput(input),{code:'PUBLICATION_SELECTOR_INVALID'});
  }
  for(const id of [undefined,'../x','id?actor=other','a'.repeat(101)])assert.throws(()=>publicationReadPath(id,{}));
});

test('URL parser rejects duplicate/unknown keys instead of allowing URLSearchParams last-value override',()=>{
  const path=publicationReadPath(taskId,manual);
  for(const value of [path+'&sourceKind=MANUAL',path+'&source%4bind=MANUAL',path+'&actorId=other',path+'&unknown=1',path+'#ignored',path+'&releaseId=one&releaseId=two',path+'&releaseId=%2F..',undefined,42,{},path+'\\']){
    assert.throws(()=>publicationSelectorFromUrl(value),{code:'PUBLICATION_SELECTOR_INVALID'});
  }
});

test('private read route is exact GET-only UUID syntax bounded to 700 characters and valid selector',()=>{
  const route='/api/v2'+publicationReadPath(taskId,manual);
  assert.equal(privatePublicationReadRoute('GET',route),true);
  assert.equal(privatePublicationReadRoute('GET',`/api/v2/agent/tasks/${taskId}/publication`),true);
  for(const [method,path] of [['POST',route],['get',route],['GET',route+'/cancel'],['GET',route+'#fragment'],['GET',route+'&actorId=other'],
    ['GET',route+'&sourceKind=MANUAL'],['GET',route.replace(taskId,'not-a-uuid')],['GET','https://example.invalid'+route],
    ['GET',route.replace('/agent/','/agent/../agent/')],['GET',route.replace('/agent/','/agent\\')],['GET',route+' '],
    ['GET',route+'&releaseId='+('a'.repeat(701))],['GET',undefined]])assert.equal(privatePublicationReadRoute(method,path),false);
});
