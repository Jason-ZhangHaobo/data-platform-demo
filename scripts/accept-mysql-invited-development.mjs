import assert from "node:assert/strict";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runV2Cli } from "../bin/shuduo.mjs";
import { AGENT_WAKE_PREFIX } from "../src/v2/agent-event-driver.mjs";
import { LocalArtifactStore } from "../src/v2/artifact-store.mjs";
import { AuthManager } from "../src/v2/auth.mjs";
import { V2Client } from "../src/v2/client.mjs";
import { startCloudV2Listener } from "../src/v2/cloud-server.mjs";
import { getContext } from "../src/v2/context.mjs";
import { sha256 } from "../src/v2/delivery.mjs";
import { amountInCents, formatCents } from "../src/v2/derived-amounts.mjs";
import { developmentRequestDigest } from "../src/v2/public-development-access.mjs";
import { MySqlMetadataBackend } from "../src/v2/mysql-metadata-backend.mjs";
import { ReplicatedMetadataStore } from "../src/v2/metadata-replica.mjs";
import { PROJECT } from "../src/v2/request-scope.mjs";
import { holdingsLoopbackReproduction } from "../test/v2/fixtures/fund-reproduction.mjs";
import { syntheticSqlRequirement } from "../test/v2/fixtures/sql-requirement.mjs";
import { disposableSignedSpark as fixture } from "./accept-mysql-agent-publication.mjs";
import { fileObjects, startFixture } from "./accept-mysql-metadata-recovery.mjs";

const file=fileURLToPath(import.meta.url);
const email="invited-recovery@example.invalid", password="DisposableRecovery!2026";
const readJson=async path=>JSON.parse(await readFile(path,"utf8"));
const save=(path,value)=>writeFile(path,JSON.stringify(value)+"\n",{flag:"wx",mode:0o600});

async function child(directory,objects,{artifacts,queueDirectory,wakes,modelLog,port}) {
  const queue=fixture.queue(queueDirectory,Date.now);
  const runner=async()=>assert.fail("Development must use the signed remote queue");
  runner.verify=async()=>{};
  runner.descriptor={engine:"Apache Spark",isolation:"REMOTE_FUNCTION",transport:"PRIVATE_OSS_QUEUE",healthVerified:true,publicWriteEnabled:true};
  runner.durable={prepare:(input,id)=>queue.prepare(input,id),submit:(q,o)=>queue.submitPrepared(q,o),
    confirmSubmission:q=>queue.confirmPreparedSubmission(q),read:(q,o)=>queue.readPreparedResult(q,o),cancel:q=>queue.cancelPrepared(q)};
  const originalFetch=globalThis.fetch;
  const expected=process.env.V2_MODEL_BASE_URL+"/chat/completions";
  globalThis.fetch=async (url,options)=>{
    assert.equal(url,expected,"Only the selected loopback model may be requested");
    const request=JSON.parse(options.body), prompt=JSON.parse(request.messages[1].content);
    assert.equal(prompt.requirementBasis.contextId,"holdings-t1");
    assert.ok(prompt.context.tables.every(table=>!Object.hasOwn(table,"rows")));
    await appendFile(modelLog,"MODEL_REQUEST\n",{mode:0o600});
    if(process.env.SHUDUO_FIXTURE_MODEL==="LOOPBACK") {
      assert.equal(new URL(url).protocol,"https:");
      assert.ok(["127.0.0.1","[::1]"].includes(new URL(url).hostname));
      return originalFetch(url,{...options,redirect:"error"});
    }
    const projection="SELECT p.position_id,p.client_id,p.security_code,p.market_value FROM authorized_positions p";
    return Response.json({choices:[{message:{content:JSON.stringify({
      ...syntheticSqlRequirement({message:prompt.request,context:getContext("holdings-t1")}),
      positionRowsSql:projection,explanation:"合成提供方返回登记持仓投影",
    })}}],usage:{total_tokens:120}});
  };
  const wakeObjects=fixture.transport(wakes,fixture.wakeFile), queueObjects=fixture.transport(queueDirectory);
  const listener=startCloudV2Listener(process.env,{host:"127.0.0.1",port,root:directory,createRunner:()=>runner,
    createDataBackend:()=>fileObjects(objects),createArtifactStore:()=>new LocalArtifactStore(artifacts),
    agentWakeTransport:{...wakeObjects,read:key=>key.startsWith(fixture.config.resultPrefix+"/") ?
      queueObjects.read(key) : wakeObjects.read(key)}});
  const stop=()=>void listener.close().then(()=>process.exit(0),()=>process.exit(1));
  process.once("SIGTERM",stop);process.once("disconnect",stop);
  await listener.ready;
  process.send({port:listener.server.address().port,pid:process.pid});
}

export async function verifyMysqlInvitedDevelopment() {
  const reproduction=holdingsLoopbackReproduction(), dbPassword=process.env.SHUDUO_TEST_METADATA_PASSWORD;
  assert.ok(dbPassword,"Missing disposable MySQL test credential");
  const database=process.env.SHUDUO_TEST_DEVELOPMENT_DATABASE??"shuduo_agent_development_test";
  assert.ok(["shuduo_agent_development_test","shuduo_agent_development_fixture_test"].includes(database),
    "Only the isolated development fixture schemas may be used");
  const db={V2_MYSQL_HOST:"127.0.0.1",V2_MYSQL_PORT:process.env.SHUDUO_TEST_MYSQL_PORT??"3306",
    V2_MYSQL_DATABASE:database,V2_MYSQL_USER:"shuduo_fixture_metadata",V2_MYSQL_PASSWORD:dbPassword,V2_MYSQL_CONNECT_ATTEMPTS:"1"};
  const root=await mkdtemp(join(tmpdir(),"shuduo-mysql-agent-development-"));
  const objects=join(root,"objects"), artifacts=join(root,"artifacts"), wakes=join(root,"wakes"),
    queueDirectory=join(root,"queue"), modelLog=join(root,"model-calls.log"), checkpoint=join(root,"checkpoint.json"), bill=join(root,"bill.json");
  let instance, inspector;
  try {
    await Promise.all([objects,artifacts,wakes,queueDirectory].map(path=>mkdir(path)));
    const seed=await ReplicatedMetadataStore.open({backend:await MySqlMetadataBackend.open(db),project:PROJECT,autoFlush:false});
    try {
      assert.equal(seed.remoteVersion,0,"The disposable development database must be fresh");
      new AuthManager({store:seed,project:PROJECT,env:{}}).bootstrapAdmin({email,password,displayName:"虚构开发账户"});
      await seed.flush();
    } finally { await seed.closeReplicated(); }
    inspector=await MySqlMetadataBackend.open(db);
    const [[{version}]]=await inspector.pool.query("SELECT VERSION() AS version");assert.match(version,/^8\./);
    const records=async kind=>(await inspector.load(PROJECT)).payload.documents.filter(d=>d.kind===kind).map(d=>JSON.parse(d.data));
    const reserve=createServer();reserve.listen(0,"127.0.0.1");await once(reserve,"listening");
    const port=reserve.address().port;await new Promise(r=>reserve.close(r));
    const origin="http://127.0.0.1:"+port, fixedOrigin="https://mysql-development.example.invalid";
    let cookie,csrf;
    const client=new V2Client({baseUrl:origin+"/api/v2",projectId:PROJECT,timeoutMs:90000,
      fetchImpl:(url,opts)=>fetch(url,{...opts,headers:{...opts.headers,origin:fixedOrigin,...(cookie&&{cookie,"x-csrf-token":csrf})}})});
    const cli=async (action,flags=[],expect=0)=>{
      let output,problem;
      const code=await runV2Cli(["agent",action,"--checkpoint",checkpoint,...flags],{},
        {client,output:s=>{output=JSON.parse(s);},error:s=>{problem=s;}});
      assert.equal(code,expect,problem);return output;
    };
    await cli("v3-start",["--source-revision","b".repeat(40),"--require-development-origins"]);
    const original=(await readJson(checkpoint)).outcomes[0], action=original.actions.agent;
    const now=Date.now(), month=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit"}).format(now);
    await save(bill,{checkedAt:new Date(now).toISOString(),unsettledReserveCny:0,maxIncrementCny:1,
      pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:"CNY",PretaxAmount:"20.00"}]}}}]});
    const env={...db,V2_LOCAL_DEVELOPMENT:"false",V2_FC_PUBLIC_HTTP_ENABLED:"true",V2_FC_PUBLIC_READ_ONLY:"false",V2_HOST:"127.0.0.1",
      V2_PROVISIONING_ONLY:"true",V2_PRIVATE_SMOKE_ENABLED:"true",V2_ALLOW_INSECURE_PUBLIC_COOKIES:"true",V2_PUBLIC_ORIGIN:fixedOrigin,
      V2_BOOTSTRAP_ADMIN_EMAIL:email,V2_DURABLE_SQL_AGENT_ENABLED:"true",V2_FC_PUBLIC_WRITE_SCOPE:"DEVELOPMENT_ONLY",
      V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(now-1000).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(now+7200000-2000).toISOString(),
      V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST:developmentRequestDigest(sha256(action.key),action.bodyHash),
      V2_ACCOUNT_MONTHLY_SPEND_CNY:"20",V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT:"3",
      V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:fixture.bucket,V2_AGENT_EVENT_ACCOUNT_ID:fixture.accountId,
      V2_SPARK_EXECUTOR_SECRET:fixture.config.sharedSecret,V2_SPARK_EXECUTOR_TRANSPORT:"OSS_QUEUE",V2_INVITED_HOLDINGS_SQL_STAGES:"true",
      V2_MODEL_BASE_URL:reproduction?.baseUrl??"https://127.0.0.1/v1",V2_MODEL:reproduction?.model??"synthetic-invited-provider",
      DASHSCOPE_API_KEY:reproduction?.apiKey??"synthetic-local-only",V2_SQL_MODEL_USE_JSON_SCHEMA:"true",V2_MODEL_OUTPUT_LIMIT:"2400",
      SHUDUO_FIXTURE_MODEL:reproduction?"LOOPBACK":"SYNTHETIC",
      ...(reproduction && process.env.NODE_EXTRA_CA_CERTS?{NODE_EXTRA_CA_CERTS:process.env.NODE_EXTRA_CA_CERTS}:{})};
    const pids=[];
    async function boot() {
      if(instance){await instance.stop(true);instance=undefined;}
      instance=await startFixture(join(root,"instance-"+(pids.length+1)),objects,env,{artifacts,queueDirectory,wakes,modelLog,port},file);
      assert.ok(!pids.includes(instance.pid));pids.push(instance.pid);
    }
    const dispatch=async key=>{
      const r=await fetch(origin+"/invoke",{method:"POST",headers:{"content-type":"application/octet-stream","x-fc-control-path":"/invoke"},
        body:JSON.stringify(fixture.event(key,Date.now())),signal:AbortSignal.timeout(90000)});
      const result=await r.json();assert.equal(r.status,200,result.code??result.message);return result;
    };
    const nextWake=async()=>{
      const matches=(await records("agent_wake")).filter(w=>w.status==="SENT");
      assert.equal(matches.length,1,"Expected one outstanding event for this task");
      return AGENT_WAKE_PREFIX+"/"+matches[0].id+".json";
    };
    await boot();
    const login=await fetch(client.baseUrl+"/auth/login",{method:"POST",headers:{origin:fixedOrigin,"Content-Type":"application/json","x-shuduo-client":"cli"},
      body:JSON.stringify({email,password})});
    assert.equal(login.status,200);csrf=(await login.json()).csrfToken;cookie=login.headers.getSetCookie().map(s=>s.split(";")[0]).join("; ");
    const created=await cli("v3-start",["--confirm","--bill-file",bill]);
    assert.equal(created.status,"CREATION_CONFIRMED");
    const taskPath="/agent/tasks/"+created.taskId, task=await client.request(taskPath);
    await client.request(taskPath+"/background",{method:"POST",body:{expectedVersion:task.version,maxEvents:8}});
    const modelWake=await nextWake();
    await dispatch(modelWake);
    const [postModel]=await records("agent");
    assert.equal(postModel.id,created.taskId);
    assert.equal(postModel.attempts.length,1);
    assert.equal(postModel.attempts[0].modelTrigger,"SIGNED_BACKGROUND_EVENT");
    assert.ok(postModel.revisionId,"The first process must commit the model revision before being killed");
    const modelRevision=await records("revision");
    assert.equal(modelRevision.length,1);
    assert.equal(modelRevision[0].hash,sha256(modelRevision[0].sql));
    await boot();
    await dispatch(modelWake);
    const submitWake=await nextWake();await dispatch(submitWake);
    const [run]=await records("run"), prepared=run.remoteSubmission.prepared;
    assert.equal(run.revisionId,postModel.revisionId);assert.equal(run.revisionHash,modelRevision[0].hash);
    assert.equal(prepared.job.jobId,run.id);
    assert.deepEqual(run.remoteSubmission.agentSubmissionTriggers,["SIGNED_BACKGROUND_EVENT"]);
    await boot();await dispatch(submitWake);
    const executed=await fixture.execute(queueDirectory,root,prepared,{development:true});
    await dispatch(prepared.resultKey);const finishWake=await nextWake();await dispatch(finishWake);
    const result=await client.request(taskPath);
    assert.equal(result.status,"SUCCEEDED");assert.equal(result.revisionId,postModel.revisionId);assert.equal(result.runId,run.id);
    const evidence=await client.request("/agent/requests/"+action.key+"/execution-evidence");
    const drivers=[{attempt:1,modelTrigger:"SIGNED_BACKGROUND_EVENT",spark:{runId:run.id,submissionTriggers:["SIGNED_BACKGROUND_EVENT"]}}];
    assert.deepEqual(evidence.developmentDrivers,drivers);assert.deepEqual(evidence.developmentAttemptRunIds,[run.id]);
    const before=(await inspector.load(PROJECT)).revision;
    const freeze=await cli("v3-inspect"), frozen=(await readJson(checkpoint)).outcomes[0];
    if(reproduction) {
      assert.equal(freeze.status,"DEVELOPMENT_BOUND");assert.deepEqual(frozen.developmentDriverEvidence.attempts,drivers);
      assert.equal(frozen.code.revisionHash,modelRevision[0].hash);
      assert.equal(frozen.code.runId,run.id);
    } else {
      assert.equal(freeze.status,"UNCONFIRMED");assert.equal(frozen.code,undefined);
    }
    const frozenBytes=await readFile(checkpoint);
    await cli("v3-reconcile");
    assert.deepEqual(await readFile(checkpoint),frozenBytes);
    assert.equal((await inspector.load(PROJECT)).revision,before);
    assert.equal((await readFile(modelLog,"utf8")).trim(),"MODEL_REQUEST");
    assert.equal((await records("run")).length,1);assert.equal((await records("revision")).length,1);
    const [persisted]=await records("run");
    assert.equal(persisted.id,run.id);
    assert.deepEqual(persisted.rows,getContext("holdings-t1").expected);
    const total=persisted.rows.reduce((sum,row)=>sum+amountInCents(row.total_assets),0n);
    assert.equal(total,275000n);
    assert.equal((await records("release")).length,0);assert.equal((await records("delivery_package")).length,0);
    assert.equal((await readdir(queueDirectory)).filter(n=>n.includes("-jobs-")&&n.endsWith(".json")).length,1);
    const receipt={scope:"DISPOSABLE_LOOPBACK_MYSQL",contextId:"holdings-t1",mysqlVersion:version,
      controlProcesses:pids.length,abruptRestarts:pids.length-1,modelSource:env.SHUDUO_FIXTURE_MODEL,modelRequests:1,
      sparkExecutions:executed.executions,sparkVersion:executed.result.engineVersion,assertionCases:executed.result.validation.regressions.length,
      modelRevisionSurvived:true,signedSubmissionSurvived:true,originalAttemptSourcesVerified:true,
      strictOriginsFrozen:Boolean(frozen.developmentDriverEvidence),strictReadbackAddedNoWrites:true,
      customerCount:persisted.rows.length,scopedAssetTotal:formatCents(total),cloudOperations:0,businessReleases:0};
    if(reproduction)await save(join(reproduction.outputDir,"acceptance.json"),receipt);
    return receipt;
  }finally{
    try{await instance?.stop();}finally{await inspector?.close();await rm(root,{recursive:true,force:true});}
  }
}

if(process.argv[1]===file){
  if(process.send) {const [directory,objects,args]=process.argv.slice(2);await child(directory,objects,JSON.parse(args));}
  else console.log(JSON.stringify(await verifyMysqlInvitedDevelopment()));
}
