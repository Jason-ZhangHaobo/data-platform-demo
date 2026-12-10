import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {runV2Cli} from '../../bin/shuduo.mjs';
import {handleV2Mcp} from '../../bin/shuduo-mcp.mjs';
import {checkedServicePreparation,checkedPreparedServiceTest,checkedPreparedServicePublication,submitPreparedServiceAction} from '../../src/v2/service-preparation-request.mjs';

function fixture(type='dapi'){
  const preparation={pilotId:'a'.repeat(64),startsAt:'2026-03-05T05:00:00.000Z',expiresAt:'2026-03-05T06:00:00.000Z',
    sourceReleaseRunId:randomUUID(),versionId:randomUUID(),configHash:'b'.repeat(64)};
  const serviceId=randomUUID(),testId=randomUUID(),{versionId,configHash}=preparation;
  const input={type,serviceId,testId,configHash,preparation},serviceType=type.toUpperCase();
  const test={id:testId,serviceId,versionId,configHash,status:'PASSED',rowCount:2,
    resultHash:'c'.repeat(64),parameters:{page:1,pageSize:20},durationMs:0};
  const service={id:serviceId,serviceType,currentVersionId:versionId,publishedVersionId:versionId,status:'PUBLISHED',
    slug:'demo-service',endpoint:'/api/v2/open/'+type+'s/demo-service',authorizedPilotId:preparation.pilotId};
  const version={serviceId,serviceType,id:versionId,testId,configHash,status:'PUBLISHED',publishedAt:'2026-03-05T05:01:00.000Z',
    ...(type==='dapi'?{sourceReleaseRunId:preparation.sourceReleaseRunId}:{})};
  return {input,test,service,version};
}

test('preparation pins a complete UTC window, batch, version and configuration before making a request',async()=>{
  const {input}=fixture(),p=input.preparation;
  assert.deepEqual(checkedServicePreparation(p),p);
  for(const key of Object.keys(p)){
    const changed={...p};delete changed[key];assert.throws(()=>checkedServicePreparation(changed));
  }
  for(const changed of [{...p,startsAt:'2026-03-05'},{...p,expiresAt:p.startsAt},{...p,extra:true},
    {...p,versionId:'v1'},{...p,sourceReleaseRunId:''},{...p,pilotId:'xx'},{...p,configHash:'bad'}]){
    assert.throws(()=>checkedServicePreparation(changed));
  }
  const testInput={type:input.type,serviceId:input.serviceId,preparation:p};
  let calls=0;
  for(const [action,args] of [['test',{...testInput,clientId:'FICTITIOUS'}],['test',input],['test',{...testInput,type:'unknown'}],
    ['publish',{...input,configHash:'d'.repeat(64)}],['publish',{...input,testId:''}],['publish',{...input,serviceId:''}]]){
    await assert.rejects(submitPreparedServiceAction({request:()=>{calls++;}},action,args));
  }
  assert.equal(calls,0);
});

test('a prepared test returns only a successful default-query receipt for its own service and frozen version',()=>{
  const {input,test}=fixture();
  const read=(test,replayed=true)=>checkedPreparedServiceTest({test,replayed,response:{data:['unrelated']}},input);
  assert.deepEqual(read({...test,unused:'extra'}),{test,replayed:true});
  for(const changes of [{id:''},{serviceId:randomUUID()},{versionId:randomUUID()},{configHash:'e'.repeat(64)},
    {status:'RUNNING'},{rowCount:-1},{rowCount:21},{durationMs:-1},{resultHash:''},
    {parameters:{page:2,pageSize:20}},{parameters:{page:1,pageSize:20,clientId:'FICTITIOUS'}}]){
    assert.throws(()=>read({...test,...changes}));
  }
  assert.throws(()=>read(test,'yes'));
});

for(const type of ['dapi','xapi'])test(type+' publish binds its service, published version, endpoint and successful original test',()=>{
  const {input,test,service,version}=fixture(type);
  const read=delta=>checkedPreparedServicePublication({service,version,test,...delta},input);
  const saved=read({response:{data:['unrelated']},service:{...service,internal:'unused'},test:{...test,internal:'unused'}});
  assert.deepEqual(saved.test,test);assert.equal(saved.version.testId,test.id);assert.equal(saved.replayed,false);
  assert.equal(saved.service.endpoint,service.endpoint);assert.doesNotMatch(JSON.stringify(saved),/unused|unrelated/);
  assert.deepEqual(read({replayed:true}),{...saved,replayed:true});
  for(const changes of [{service:{...service,publishedVersionId:randomUUID()}},{service:{...service,currentVersionId:randomUUID()}},
    {service:{...service,status:'DRAFT'}},{service:{...service,authorizedPilotId:'f'.repeat(64)}},
    {service:{...service,endpoint:'/different'}},{service:{...service,serviceType:'other'}},
    {version:{...version,testId:randomUUID()}},{version:{...version,id:randomUUID()}},{version:{...version,serviceId:randomUUID()}},
    {version:{...version,configHash:'f'.repeat(64)}},{version:{...version,status:'DRAFT'}},
    {test:{...test,status:'FAILED'}},{test:{...test,id:randomUUID()}},{test:{...test,serviceId:randomUUID()}},{replayed:'true'}]){
    assert.throws(()=>read(changes));
  }
  if(type==='dapi')assert.throws(()=>read({version:{...version,sourceReleaseRunId:randomUUID()}}));
});

test('malformed frozen CLI or MCP inputs never fall back to an ordinary query or publication',async()=>{
  const {input}=fixture();let calls=0;
  const client={request:()=>{calls++;}};
  const cli=flags=>runV2Cli(['services',...flags],{},{client,output:()=>{},error:()=>{}});
  const flags=['--type','dapi','--id',input.serviceId];
  for(const args of [['test',...flags,'--preparation-file=missing.json'],['test',...flags,'--preparation-file','a','--client-id','client'],
    ['test',...flags,'--preparation-file','a','--preparation-file','b'],['publish',...flags,'--test-id',input.testId],
    ['create-xapi','--preparation-file','a'],['test',...flags,'--test-id',input.testId]])assert.equal(await cli(args),1);
  for(const [action,args] of [['test',input],['publish',{...input,preparation:undefined}],['test',{type:'dapi',serviceId:input.serviceId,
    preparation:input.preparation,clientId:'FICTITIOUS'}]]){
    const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'data_service_'+action,arguments:args}},{client}));
    assert.ok(rpc.error);assert.equal(rpc.result,undefined);
  }
  assert.equal(calls,0);
});
