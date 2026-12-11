import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalArtifactStore } from "../src/v2/artifact-store.mjs";
import { AGENT_WAKE_PREFIX } from "../src/v2/agent-event-driver.mjs";
import { AuthManager } from "../src/v2/auth.mjs";
import { startCloudV2Listener } from "../src/v2/cloud-server.mjs";
import { contextIds, getContext, referenceSql, validationContractId } from "../src/v2/context.mjs";
import { createDeliveryPackage, sha256 } from "../src/v2/delivery.mjs";
import { ReplicatedMetadataStore } from "../src/v2/metadata-replica.mjs";
import { MySqlMetadataBackend } from "../src/v2/mysql-metadata-backend.mjs";
import { publicationHistoryPath, publicationPreflightPath, publicationRequestReceiptPath } from "../src/v2/publication-request.mjs";
import { privateBatchCustomerAnalysisPath } from "../src/v2/private-batch-report-request.mjs";
import { RemoteSparkQueueClient, SPARK_QUEUE_PREFIXES, createQueuedSparkResult, verifyQueuedSparkResult } from "../src/v2/remote-spark-queue.mjs";
import { createRemoteSparkWorker } from "../src/v2/remote-spark-worker.mjs";
import { signSchedulerTick } from "../src/v2/scheduler-tick.mjs";
import { runSpark, runtimeConfig } from "../src/v2/spark.mjs";
import { PROJECT } from "../src/v2/request-scope.mjs";
import { runV2Cli } from "../bin/shuduo.mjs";
import { handleV2Mcp } from "../bin/shuduo-mcp.mjs";
import { fileObjects, postWithLostResponse, startFixture } from "./accept-mysql-metadata-recovery.mjs";
import { runConsumerAcceptance } from "./verify-service-consumer.mjs";

const entryPoint = fileURLToPath(import.meta.url);
const ownerEmail = "publication-recovery@example.invalid", otherEmail = "publication-other@example.invalid";
const fixturePassword = "FictionalPublicationRecovery!2026";
const origin = "https://publication-recovery.example.invalid";
const timerSecret = "local-agent-publication-recovery-timer-key";
const triggerName = "shuduo-release-agent-publication-fixture";
const eventBucket = "publication-recovery-fixture", eventAccount = "111122223333";
const readinessJobId = "6675900a-30cf-402a-b9ad-dc4ab8b7b634";
const queueConfig = {
  projectId: PROJECT, sharedSecret: "local-agent-publication-recovery-queue-key",
  jobPrefix: SPARK_QUEUE_PREFIXES.jobs, resultPrefix: SPARK_QUEUE_PREFIXES.results,
  cancellationPrefix: SPARK_QUEUE_PREFIXES.cancellations, timeoutMs: 180000, pollMs: 1000,
};
const context = getContext("cash-change"), validationContexts = contextIds.map(id => getContext(id));
// Expected cash is independently frozen for this case. Holdings stay unchanged.
const expectedCashChangeRows = [
  {client_id:"CLIENT-001",holding_market_value:"1500.00",available_cash:"800.00",total_assets:"2300.00",security_count:2},
  {client_id:"CLIENT-002",holding_market_value:"750.00",available_cash:"200.00",total_assets:"950.00",security_count:1},
];
const validation = { passed: true, contractId: validationContractId,
  regressions: contextIds.map(contextId => ({ contextId, passed: true })) };

function queueFile(directory, key) {
  const prefix=Object.values(SPARK_QUEUE_PREFIXES).find(item=>key.startsWith(item+"/"));
  assert.ok(prefix);
  const file=key.slice(prefix.length+1);
  assert.match(file,/^[a-f0-9-]{36}(?:(?:\.cancel)?\.json|\.claim)$/);
  return join(directory,prefix.replaceAll("/","-")+"-"+file);
}

function wakeFile(directory,key) {
  assert.ok(key.startsWith(AGENT_WAKE_PREFIX+"/"));
  const file=key.slice(AGENT_WAKE_PREFIX.length+1);
  assert.match(file,/^[a-f0-9-]{36}\.json$/);
  return join(directory,file);
}

function fixtureQueueTransport(directory, fileForKey=queueFile) {
  return {
    config:{bucket:eventBucket},
    read:async key=>{
      try{return await readFile(fileForKey(directory,key),"utf8");}
      catch(error){if(error.code==="ENOENT")return;throw error;}
    },
    create:async(key,contents)=>{
      const file=fileForKey(directory,key);
      try{await writeFile(file,contents,{flag:"wx",mode:0o600});return {created:true};}
      catch(error){
        if(error.code!=="EEXIST")throw error;
        assert.equal(await readFile(file,"utf8"),contents);
        return {created:false};
      }
    },
  };
}

function fixtureQueue(directory, now) {
  return new RemoteSparkQueueClient(queueConfig,fixtureQueueTransport(directory),{now});
}

// Review gates are exercised with deliberately fictional saved development
// and rehearsal records. This does not invoke a provider or a Spark executor.
async function seedReviewSource(env, artifacts, queueDirectory, now) {
  const store=await ReplicatedMetadataStore.open({backend:await MySqlMetadataBackend.open(env),project:PROJECT,autoFlush:false});
  try{
    assert.equal(store.remoteVersion,0,"Agent publication recovery requires a fresh CI schema");
    const auth=new AuthManager({store,project:PROJECT,env:{}});
    const owner=auth.bootstrapAdmin({email:ownerEmail,password:fixturePassword,displayName:"虚构发布审核人"});
    auth.bootstrapAdmin({email:otherEmail,password:fixturePassword,displayName:"虚构其他审核人"});
    const agent=store.create("agent",PROJECT,{submittedBy:owner.id,status:"SUCCEEDED",executionMode:"DURABLE_SQL_AGENT_V1",
      language:"SPARK_SQL",mode:"LIVE_MODEL",contextId:context.id,usedTokens:100,
      sql:referenceSql,message:"核对现金变更后两个虚构客户的持仓、可用现金和总资产。"});
    const revision=store.create("revision",PROJECT,{contextId:context.id,author:owner.id,source:"LIVE_MODEL",
      sql:referenceSql,hash:sha256(referenceSql)});
    const run=store.create("run",PROJECT,{agentTaskId:agent.id,revisionId:revision.id,revisionHash:revision.hash,contextId:context.id,
      status:"SUCCEEDED",mode:"DURABLE_REMOTE_SUBMISSION",isolation:"FUNCTION_PROCESS",engine:"Apache Spark",
      engineVersion:"3.5.9",mainSqlExecuted:true,rows:context.expected,validation});
    const queue=fixtureQueue(queueDirectory,()=>now);
    const developmentJob=queue.prepare({sql:revision.sql,context,validationContexts},run.id);
    const savedRun=store.update("run",run.id,PROJECT,{remoteSubmission:{prepared:developmentJob,submitted:true}});
    store.update("agent",agent.id,PROJECT,{attempts:[{status:"SUCCEEDED",model:"acceptance-coder",
      revisionId:revision.id,runId:run.id}]});
    const delivery=store.create("agent_delivery_task",PROJECT,{mode:"DURABLE_AGENT_DELIVERY_V1",submittedBy:owner.id,
      sourceAgentTaskId:agent.id,sourceRevisionId:revision.id,sourceRunId:run.id,sourceSqlHash:revision.hash,
      status:"SUCCEEDED",stage:"AWAITING_ENGINEER_REVIEW",actualExecution:true});
    const bundle=createDeliveryPackage({run:savedRun,revision});
    const artifact=await artifacts.put("delivery-package",bundle.digest,bundle);
    const item=store.create("delivery_package",PROJECT,{...bundle,artifact,agentDeliveryTaskId:delivery.id,sourceRunId:run.id});
    const verification=store.create("delivery_verification",PROJECT,{packageId:item.id,packageDigest:item.digest,
      agentDeliveryTaskId:delivery.id,mode:"CLOUD_ISOLATED_FILE_REHEARSAL",isolation:"FUNCTION_PROCESS",actualExecution:true,
      status:"SUCCEEDED",engine:"Apache Spark",engineVersion:"3.5.9",mainSqlExecuted:true,
      testSqlValidation:{passed:true,sqlHash:sha256(bundle.files["tests.sql"])},validation,finishedAt:new Date(now-1000).toISOString()});
    const rehearsalJob=queue.prepare({sql:revision.sql,testSql:bundle.files["tests.sql"],context,validationContexts},verification.id);
    store.update("agent_delivery_task",delivery.id,PROJECT,{packageId:item.id,packageDigest:item.digest,verificationId:verification.id,
      remoteSubmission:{prepared:rehearsalJob,submitted:true}});
    return {taskId:agent.id,sourceRunId:run.id,packageDigest:item.digest,verificationId:verification.id};
  }finally{await store.closeReplicated();}
}

function timerEvent(releaseId, when, sequence) {
  const timestamp=String(when),nonce="fixture-publication-timer-"+sequence;
  const body=JSON.stringify({releaseId,triggerName,expiresAt:when+120000});
  const payload=JSON.stringify({operation:"PRIVATE_RELEASE_TIMER_V1",timestamp,nonce,body,
    signature:signSchedulerTick({sharedSecret:timerSecret,timestamp,nonce,body})});
  return {triggerName,triggerTime:new Date(when).toISOString(),payload};
}

function queueEvent(key, when) {
  return {events:[{
    eventName:"ObjectCreated:PutObject",eventSource:"acs:oss",eventVersion:"1.0",region:"cn-hangzhou",eventTime:new Date(when).toISOString(),
    oss:{bucket:{name:eventBucket,ownerIdentity:eventAccount},object:{key}},
  }]};
}

async function executeQueuedBatch(directory, artifactRoot, prepared, {development=false}={}) {
  const transport=fixtureQueueTransport(directory);
  assert.equal(await transport.read(prepared.jobKey),prepared.serialized);
  const runtime=runtimeConfig({...process.env,V2_ARTIFACT_ROOT:artifactRoot,V2_RETAIN_SPARK_ARTIFACTS:"false"});
  assert.ok(runtime.available,"Install the pinned Spark runtime before running this CI fixture");
  const payload=JSON.parse(prepared.job.body);
  // The Worker uses the batch's execution timeline while the restarted
  // controller observes the later delivery of the signed result object.
  const started=Date.now(), submittedAt=Date.parse(payload.submittedAt);
  const now=()=>submittedAt+Date.now()-started;
  let executions=0;
  const worker=createRemoteSparkWorker({
    env:{V2_SPARK_WORKER_SECRET:queueConfig.sharedSecret,V2_SPARK_QUEUE_CONSUMER_ENABLED:"true"},
    queueConfig,queueTransport:transport,now,
    runner:async input=>{
      executions++;
      assert.equal(input.context.id,development?"holdings-t1":context.id);
      if (!development) assert.ok(input.testSql);
      return runSpark(input,runtime);
    },
  });
  await new Promise((resolve,reject)=>{
    worker.server.once("error",reject);
    worker.server.listen(0,"127.0.0.1",resolve);
  });
  try{
    const body=JSON.stringify(queueEvent(prepared.jobKey,submittedAt));
    const invoke=async()=>{
      const response=await fetch("http://127.0.0.1:"+worker.server.address().port+"/invoke",{
        method:"POST",headers:{"Content-Type":"application/octet-stream"},body,
        signal:AbortSignal.timeout(queueConfig.timeoutMs+5000),
      });
      const value=await response.json();
      assert.equal(response.status,202,value.code??value.message);
      assert.equal(value.jobId,prepared.job.jobId);
      assert.equal(value.status,"SUCCEEDED");
    };
    await invoke();
    const signed=await transport.read(prepared.resultKey);
    const envelope=JSON.parse(signed);
    const result=verifyQueuedSparkResult(envelope,prepared.job.jobId,queueConfig);
    assert.ok(Date.parse(envelope.completedAt)<Date.parse(prepared.job.expiresAt));
    assert.equal(result.queueJobDigest,sha256(prepared.serialized));
    assert.equal(result.engineVersion,"3.5.9");
    assert.equal(result.mainSqlExecuted,true);
    if (!development) {
      assert.equal(result.testSqlValidation?.passed,true);
      assert.equal(result.testSqlValidation.sqlHash,sha256(payload.testSql));
    }
    assert.equal(result.validation?.passed,true);
    // Spark checks the selected scenario first. Compare the entire registered
    // family by identity, including its cardinality and each pass flag.
    const byContext=(a,b)=>a.contextId.localeCompare(b.contextId);
    assert.deepEqual(result.validation.regressions.map(({contextId,passed})=>({contextId,passed})).sort(byContext),
      validation.regressions.toSorted(byContext));
    assert.deepEqual(result.rows,development?getContext("holdings-t1").expected:expectedCashChangeRows);
    const totalCents=result.rows.reduce((sum,row)=>sum+BigInt(row.total_assets.replace(".","")),0n);
    assert.equal(totalCents,development?275000n:325000n);
    await invoke();
    assert.equal(executions,1);
    assert.equal(await transport.read(prepared.resultKey),signed);
    return {result,executions,completedAt:Date.parse(envelope.completedAt)};
  }finally{
    worker.server.closeAllConnections();
    await new Promise(resolve=>worker.server.close(resolve));
  }
}

export const disposableSignedSpark={
  config:queueConfig,bucket:eventBucket,accountId:eventAccount,queue:fixtureQueue,transport:fixtureQueueTransport,
  wakeFile,event:queueEvent,execute:executeQueuedBatch,
};

async function consumeRecoveredBatch({root,boot,call,owner,other,release,sourceReleaseRunId,otherBatchId,sequence,after}) {
  const holdingsSpec={name:`虚构恢复持仓第${sequence}批`,slug:`recovered-holdings-${sequence}`,fields:["client_id","holding_market_value","security_count"],
    timeoutMs:3000,rateLimitPerMinute:12};
  const cashSpec={name:`虚构恢复现金第${sequence}批`,slug:`recovered-cash-${sequence}`,fields:["client_id","available_cash","total_assets"],
    timeoutMs:3000,rateLimitPerMinute:12};
  const xapiSpec={name:`虚构恢复客户资产第${sequence}批`,slug:`recovered-combined-${sequence}`,timeoutMs:3000,rateLimitPerMinute:6,
    steps:[{alias:"holdings",dapiSlug:holdingsSpec.slug},{alias:"cash",dapiSlug:cashSpec.slug}]};
  const servicePlan={taskId:release.sourceAgentTaskId,packageDigest:release.packageDigest,sourceReleaseRunId,
    dapis:[holdingsSpec,cashSpec],xapi:xapiSpec,applicationName:`虚构恢复第${sequence}批验收应用`};
  const wallAt=Date.now(), at=Math.max(wallAt,after), base=await boot(at,{servicePlan});
  const write=async(path,body,status=200,headers=owner)=>
    (await call(path,status,{headers,body,key:randomUUID()})).value;
  const session=(await call("/auth/session",200,{headers:owner})).value;
  assert.equal(session.consumptionOnly,true);
  assert.equal(session.readOnly,false);
  const development=(await call("/status",200,{headers:owner})).value;
  assert.equal(development.spark.healthVerified,false);
  assert.equal(development.agentDevelopment.publishAvailable,false);
  const dapiRoute="/data-services/dapis",dapiBody={...holdingsSpec,sourceReleaseRunId};
  assert.equal((await write(dapiRoute,dapiBody,403,other)).code,"PUBLIC_SERVICE_CLOSED");
  assert.equal((await write(dapiRoute,{...dapiBody,sourceReleaseRunId:otherBatchId},403)).code,"PUBLIC_SERVICE_TARGET_MISMATCH");
  const publish=async(route,body)=>{
    const draft=await write(route,body,201);
    const path=route+"/"+draft.id;
    assert.equal((await write(path+"/test",{})).test.status,"PASSED");
    const {version}=await write(path+"/publish",{configHash:draft.currentVersion.configHash});
    assert.equal(version.id,draft.currentVersion.id);
    return {id:draft.id,slug:draft.slug,versionId:version.id,configHash:version.configHash};
  };
  const holdings=await publish(dapiRoute,dapiBody);
  const cash=await publish(dapiRoute,{...cashSpec,sourceReleaseRunId});
  const xapi=await publish("/data-services/xapis",{...xapiSpec,steps:[
    {alias:"holdings",dapiId:holdings.id,dapiVersionId:holdings.versionId},
    {alias:"cash",dapiId:cash.id,dapiVersionId:cash.versionId},
  ]});
  const issued=await write("/data-services/applications",{name:servicePlan.applicationName,serviceIds:[holdings.id,xapi.id]},201);
  const {application,token}=issued;
  assert.deepEqual(application.serviceIds,[holdings.id,xapi.id]);
  const source={schema:"shuduo-service-consumer-source/v1",scope:"PRIVATE_CLOUD_TEST",sourceKind:"AGENT",
    taskId:servicePlan.taskId,revisionId:release.sourceRevisionId,revisionHash:release.sourceCodeHash,
    developmentRunId:release.sourceRunId,contextId:context.id,validationContractId,packageDigest:servicePlan.packageDigest,
    releaseId:release.id,sourceReleaseRunId};
  const planFile=join(root,"consumer-plan.json"),tokenFile=join(root,"consumer-token"),reportFile=join(root,"consumer-report.json");
  const plan={protocol:"SERVICE_CONSUMER_V2",authorized:true,testOnly:true,privateFixture:true,origin:base,approvedOrigin:base,
    startedAt:new Date(wallAt-1000).toISOString(),deadline:new Date(wallAt+60000).toISOString(),timeoutMs:5000,maxRequests:15,reportFile,
    expectedRows:expectedCashChangeRows,source,
    dapis:[{...holdings,alias:"holdings",fields:holdingsSpec.fields,granted:true},{...cash,alias:"cash",fields:cashSpec.fields,granted:false}],
    xapi,ungranted:{type:"DAPI",slug:cash.slug},rateLimit:{serviceId:xapi.id,perMinute:6}};
  const revokePath="/data-services/applications/"+application.id+"/revoke";
  try{
    await writeFile(planFile,JSON.stringify(plan),{flag:"wx",mode:0o600});
    await writeFile(tokenFile,token,{flag:"wx",mode:0o600});
    await runConsumerAcceptance({planFile,tokenFile,execute:true});
  }finally{
    await write(revokePath,{});
  }
  await runConsumerAcceptance({planFile,tokenFile,execute:true,phase:"revoked"});
  await unlink(tokenFile);
  const report=JSON.parse(await readFile(reportFile,"utf8"));
  assert.deepEqual(report.phases,{consume:"PASSED",revoked:"PASSED"});
  assert.equal(report.requestCount,15);
  assert.deepEqual(report.source,source);
  const calls=["DAPI","XAPI"].map(type=>{
    const receipt=report.requests.find(item=>item.type===type&&item.statusCode===200);
    assert.ok(receipt);
    const params=new URLSearchParams({agent_task_id:source.taskId,package_digest:source.packageDigest,
      release_id:source.releaseId,release_batch_id:sourceReleaseRunId,call_id_digest:receipt.callIdDigest});
    return {path:"/data-services/task-evidence?"+params,type,versionId:receipt.versionId,digest:receipt.callIdDigest};
  });
  return {applicationId:application.id,source,calls,versionIds:[holdings.versionId,cash.versionId,xapi.versionId],
    requestCount:report.requestCount,resumeAt:at+Date.now()-wallAt+1000};
}

export async function verifyMysqlAgentPublication() {
  const password=process.env.SHUDUO_TEST_METADATA_PASSWORD;
  assert.ok(password,"Missing disposable CI MySQL metadata credential");
  const database={V2_MYSQL_HOST:"127.0.0.1",V2_MYSQL_PORT:process.env.SHUDUO_TEST_MYSQL_PORT,
    V2_MYSQL_DATABASE:"shuduo_agent_publication_test",V2_MYSQL_USER:"shuduo_fixture_metadata",
    V2_MYSQL_PASSWORD:password,V2_MYSQL_CONNECT_ATTEMPTS:"1"};
  const root=await mkdtemp(join(tmpdir(),"shuduo-mysql-agent-publication-"));
  const objects=join(root,"objects"),queueDirectory=join(root,"queue"),artifacts=join(root,"artifacts");
  const initial=Date.now();
  let instance,inspector,abruptRestarts=0;
  const pids=new Set();
  try{
    await Promise.all([mkdir(join(objects,"publication-wakes"),{recursive:true}),mkdir(queueDirectory)]);
    const target=await seedReviewSource(database,new LocalArtifactStore(artifacts),queueDirectory,initial);
    inspector=await MySqlMetadataBackend.open(database);
    const [[{version}]]=await inspector.pool.query("SELECT VERSION() AS version");
    assert.match(version,/^8\./);
    const env={...database,V2_LOCAL_DEVELOPMENT:"false",V2_FC_PUBLIC_HTTP_ENABLED:"true",
      V2_PROVISIONING_ONLY:"true",V2_PRIVATE_SMOKE_ENABLED:"true",V2_ALLOW_INSECURE_PUBLIC_COOKIES:"true",V2_PUBLIC_ORIGIN:origin,
      V2_BOOTSTRAP_ADMIN_EMAIL:ownerEmail,
      V2_PUBLIC_PUBLICATION_TASK_ID:target.taskId,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:target.packageDigest,
      V2_PUBLIC_PUBLICATION_VERIFICATION_ID:target.verificationId,V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(initial-1000).toISOString(),
      V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(initial+3600000).toISOString(),V2_PRIVATE_RELEASE_TRIGGER_NAMES:triggerName,
      // Only this disposable fixture: one saved development run, one saved rehearsal and two queued batches.
      V2_SCHEDULER_TICK_SECRET:timerSecret,V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT:"4"};
    const boot=async (at,{readOnly=false,expiredWorker=false,servicePlan,interruptBeforeBatchClaim=false}={})=>{
      if(instance){
        const abrupt=!readOnly||expiredWorker;
        await instance.stop(abrupt);
        instance=undefined;
        if(abrupt)abruptRestarts++;
      }
      instance=await startFixture(join(root,"agent-"+(pids.size+1)),objects,env,
        {at,readOnly,expiredWorker,servicePlan,artifacts,queueDirectory,interruptBeforeBatchClaim},entryPoint);
      assert.ok(!pids.has(instance.pid));pids.add(instance.pid);
      return "http://127.0.0.1:"+instance.port;
    };
    await boot(initial);
    const call=async(path,status,{body,headers,key}={})=>{
      const response=await fetch("http://127.0.0.1:"+instance.port+(path==="/invoke"?path:"/api/v2"+path),{
        method:body===undefined?"GET":"POST",signal:AbortSignal.timeout(8000),
        headers:{Accept:"application/json","Content-Type":"application/json","X-Shuduo-Client":"cli",Connection:"close",Origin:origin,
          ...(key&&{"Idempotency-Key":key}),...headers},
        ...(body!==undefined&&{body:JSON.stringify(body)}),
      });
      const value=await response.json();
      assert.equal(response.status,status,String(value.code??value.message??path));
      return {value,cookies:response.headers.getSetCookie()};
    };
    const login=async email=>{
      const {value,cookies}=await call("/auth/login",200,{body:{email,password:fixturePassword}});
      return {Cookie:cookies.map(cookie=>cookie.split(";")[0]).join("; "),"X-CSRF-Token":value.csrfToken,Origin:origin};
    };
    const owner=await login(ownerEmail),other=await login(otherEmail);
    const read=async(path,status=200,headers=owner)=>(await call(path,status,{headers})).value;
    const {taskId,...selection}=target,selector={sourceKind:"AGENT",...selection};
    const path="/agent/tasks/"+taskId+"/publication";
    const preflight=await read(publicationPreflightPath(taskId,selector));
    assert.equal(preflight.schedulerAvailable,true);
    assert.equal(preflight.backgroundPublicationSupported,true);
    assert.equal(preflight.basis.plannedBatchCount,2);
    const requestId=preflight.approvalRequestId;
    assert.match(requestId,/^approval-[a-f0-9]{64}$/);
    const original=publicationRequestReceiptPath(taskId,requestId);
    const body={...selector,reviewDigest:preflight.reviewDigest,
      attestations:{code:true,assertions:true,deliveryFiles:true,cloudScope:true}};
    await postWithLostResponse(instance.port,path,owner,{...body,approvalOnly:true},requestId,202);
    const records=async (...kinds)=>{
      const {payload}=await inspector.load(PROJECT);
      return Object.fromEntries(kinds.map(kind=>[kind,payload.documents.filter(item=>item.kind===kind).map(item=>JSON.parse(item.data))]));
    };
    const approvedState=await records("delivery_review","release_approval","release");
    assert.equal(approvedState.delivery_review.length,1);
    assert.equal(approvedState.release_approval.length,1);
    assert.equal(approvedState.release.length,0);
    await boot(initial+1000);
    const approved=await read(original);
    assert.equal(approved.status,"APPROVED");
    assert.equal(approved.approvalId,approvedState.release_approval[0].id);
    assert.equal(approved.reviewDigest,preflight.reviewDigest);
    await postWithLostResponse(instance.port,path,owner,{...body,approvalId:approved.approvalId,dispatchInBackground:true},requestId,202);
    const queued=await read(original);
    assert.equal(queued.approvalId,approved.approvalId);
    assert.equal(queued.background.state,"QUEUED");
    assert.equal((await records("release")).release.length,0);
    const wakeEvent=queueEvent(AGENT_WAKE_PREFIX+"/"+queued.background.wakeId+".json",initial+1000);
    const internalHeaders={"Content-Type":"application/octet-stream","X-Fc-Control-Path":"/invoke"};
    await postWithLostResponse(instance.port,"/invoke",internalHeaders,wakeEvent,undefined,200);
    const accepted=await records("release","release_run","publication_wake");
    assert.equal(accepted.release.length,1);
    const release=accepted.release[0], batchIds=accepted.release_run.sort((a,b)=>a.sequence-b.sequence).map(item=>item.id);
    assert.equal(release.approvalId,approved.approvalId);
    assert.equal(release.reviewDigest,preflight.reviewDigest);
    assert.equal(batchIds.length,2);assert.equal(new Set(batchIds).size,2);
    assert.equal(accepted.publication_wake.length,1);
    assert.equal(accepted.publication_wake[0].id,queued.background.wakeId);
    assert.equal(accepted.publication_wake[0].state,"RELEASED");
    assert.equal(accepted.publication_wake[0].releaseId,release.id);
    await boot(initial+2000,{interruptBeforeBatchClaim:true});
    const released=await read(original);
    assert.equal(released.release.id,release.id);
    assert.deepEqual(released.runs.map(item=>item.id),batchIds);
    assert.equal(released.release.initiationEvidence?.trigger,"SIGNED_PUBLICATION_WAKE");
    const revisionBeforeWakeReplay=(await inspector.load(PROJECT)).revision;
    assert.equal((await call("/invoke",200,{body:wakeEvent,headers:internalHeaders})).value.state,"REPLAYED");
    assert.equal((await inspector.load(PROJECT)).revision,revisionBeforeWakeReplay);
    await read(original,403,other);
    await read(original,401,{});
    const invoke=(event,status=200,controlPath="/invoke")=>call("/invoke",status,
      {body:event,headers:{"Content-Type":"application/octet-stream","X-Fc-Control-Path":controlPath}});
    const firstEvent=timerEvent(release.id,initial+2000,1);
    const createdJobs=async()=> (await readdir(queueDirectory)).filter(name=>name.startsWith(queueConfig.jobPrefix.replaceAll("/","-")+"-"));
    await assert.rejects(invoke(firstEvent),{name:"TypeError"});
    const beforeClaim=await records("cloud_release_tick","release_run");
    assert.equal(beforeClaim.cloud_release_tick.length,1);
    const [savedTimer]=beforeClaim.cloud_release_tick;
    assert.equal(savedTimer.status,"RUNNING");
    assert.equal(savedTimer.plannedBatchId,batchIds[0]);
    assert.equal(savedTimer.batchId,undefined);
    assert.ok(beforeClaim.release_run.every(item=>item.status==="SCHEDULED"));
    assert.equal((await createdJobs()).length,0);
    await boot(initial+2000);
    assert.equal((await invoke(firstEvent)).value.replayed,true);
    assert.equal((await records("cloud_release_tick")).cloud_release_tick[0].batchId,batchIds[0]);
    const claimed=await records("release_run");
    const first=claimed.release_run.find(item=>item.id===batchIds[0]);
    assert.equal(first.status,"RUNNING");
    assert.equal((await createdJobs()).length,1);
    const firstPrepared=first.remoteSubmission.prepared;
    const firstWorker=await executeQueuedBatch(queueDirectory,root,firstPrepared);
    const secondAt=Math.max(initial+62000,firstWorker.completedAt);
    await boot(secondAt);
    assert.equal((await read(original)).runs[0].status,"RUNNING","Read-only receipt must not settle a Worker result");
    await invoke(firstEvent);
    assert.equal((await createdJobs()).length,1);
    assert.equal((await read(original)).runs[0].status,"SUCCEEDED");
    const secondEvent=timerEvent(release.id,secondAt,2);
    await invoke(secondEvent);
    const second=(await records("release_run")).release_run.find(item=>item.id===batchIds[1]);
    assert.equal(second.status,"RUNNING");
    const secondPrepared=second.remoteSubmission.prepared;
    const lateAt=Date.parse(secondPrepared.job.expiresAt)+1;
    await boot(lateAt,{readOnly:true,expiredWorker:true});
    const degraded=await read("/status");
    assert.equal(degraded.spark.healthVerified,false);
    assert.equal(degraded.spark.errorCode,"REMOTE_SPARK_NOT_READY");
    assert.equal(degraded.agentDevelopment.publishAvailable,false);
    assert.equal((await read("/auth/session")).readOnly,true);
    assert.equal((await read(original)).runs[1].stage,"WORKER_RESULT_UNCONFIRMED");
    const revisionBeforeResult=(await inspector.load(PROJECT)).revision;
    assert.equal((await call(path,403,{body:{...body,approvalId:approved.approvalId},headers:owner,key:requestId})).value.code,"PUBLIC_READ_ONLY");
    assert.equal((await invoke(timerEvent(release.id,lateAt,3),401)).value.code,"PRIVATE_RELEASE_TIMER_INVALID");
    const originalResultEvent=queueEvent(secondPrepared.resultKey,lateAt);
    assert.equal((await invoke(originalResultEvent,404,"/http-invoke")).value.code,"INGRESS_DENIED");
    assert.equal((await invoke(queueEvent(first.remoteSubmission.prepared.resultKey,lateAt))).value.state,"RELEASE_BATCH_ALREADY_SETTLED");
    const firstResult=await readFile(queueFile(queueDirectory,first.remoteSubmission.prepared.resultKey));
    const secondResultFile=queueFile(queueDirectory,secondPrepared.resultKey);
    await writeFile(secondResultFile,firstResult,{flag:"wx",mode:0o600});
    assert.equal((await invoke(originalResultEvent,502)).value.code,"SPARK_QUEUE_RESULT_INVALID");
    await unlink(secondResultFile);
    assert.equal((await inspector.load(PROJECT)).revision,revisionBeforeResult);
    assert.equal((await read(original)).runs[1].status,"RUNNING");
    const secondWorker=await executeQueuedBatch(queueDirectory,root,secondPrepared);
    assert.equal((await inspector.load(PROJECT)).revision,revisionBeforeResult,"Worker output alone must not submit another batch");
    assert.equal((await invoke(originalResultEvent)).value.state,"RELEASE_BATCH_SETTLED");
    const settledRevision=(await inspector.load(PROJECT)).revision;
    assert.ok(settledRevision>revisionBeforeResult);
    assert.equal((await invoke(originalResultEvent)).value.state,"RELEASE_BATCH_ALREADY_SETTLED");
    assert.equal((await inspector.load(PROJECT)).revision,settledRevision);
    const final=await read(original);
    assert.equal(final.monitoring.health,"HEALTHY");
    assert.equal(final.monitoring.status,"VERIFIED");
    assert.equal(final.release.packageDigest,target.packageDigest);
    assert.deepEqual(final.runs.map(item=>item.id),batchIds);
    assert.ok(final.runs.every(item=>item.status==="SUCCEEDED"&&item.schedulerTriggered));
    assert.deepEqual(final.monitoring.scheduledBatches.map(item=>item.batchId),batchIds);
    const historyPath=publicationHistoryPath(taskId,{...selector,releaseId:release.id});
    const savedHistory=await read(historyPath);
    assert.deepEqual(savedHistory.events.map(item=>item.releaseRunId).sort(),[...batchIds].sort());
    assert.equal(savedHistory.alerts.length,0);
    const kinds=["agent","run","delivery_verification","delivery_review","release_approval","release","release_run","publication_wake","monitor_event"];
    const committed=await records(...kinds);
    assert.equal(committed.agent.length,1);assert.equal(committed.run.length,1);assert.equal(committed.delivery_verification.length,1);
    assert.equal(committed.release.length,1);assert.equal(committed.delivery_review.length,1);
    assert.equal(committed.release_approval.length,1);assert.equal(committed.monitor_event.length,2);
    assert.deepEqual(committed.release_run.map(item=>item.rows),[expectedCashChangeRows,expectedCashChangeRows]);
    const workers=[firstWorker,secondWorker];
    for (const [index,worker] of workers.entries()) {
      const recovered=committed.release_run.find(item=>item.id===batchIds[index]);
      assert.equal(recovered.engineVersion,worker.result.engineVersion);
      assert.equal(recovered.durationMs,worker.result.durationMs);
      assert.deepEqual(recovered.validation,worker.result.validation);
      assert.deepEqual(recovered.testSqlValidation,worker.result.testSqlValidation);
    }
    assert.equal((await createdJobs()).length,2);
    const objectKeys=[firstPrepared,secondPrepared].flatMap(item=>[item.jobKey,item.resultKey,item.resultKey.replace(/\.json$/,".claim")]);
    assert.deepEqual((await readdir(queueDirectory)).sort(),objectKeys.map(key=>queueFile("",key)).sort(),
      "Expected two original jobs, two signed results and two actual Worker claims");
    const consumptions=[];
    let after=lateAt+1000;
    for(const [index,batchId] of batchIds.entries()){
      const sequence=index+1, consumerRoot=join(root,`consumer-batch-${sequence}`);
      await mkdir(consumerRoot,{mode:0o700});
      const observed=await consumeRecoveredBatch({root:consumerRoot,boot,call,owner,other,release,
        sourceReleaseRunId:batchId,otherBatchId:batchIds[1-index],sequence,after});
      await boot(observed.resumeAt,{readOnly:true});
      assert.equal((await read("/auth/session")).readOnly,true);
      const closed=await records("service_app");
      assert.equal(closed.service_app.find(app=>app.id===observed.applicationId)?.status,"REVOKED");
      consumptions.push(observed);
      after=observed.resumeAt+1;
    }
    const revisionBeforeReadOnly=(await inspector.load(PROJECT)).revision;
    assert.deepEqual(await read(original),final);
    assert.deepEqual(await read(historyPath),savedHistory);
    await read(original,403,other);
    await read(original,401,{});
    assert.equal((await call(path,403,{body:{...body,approvalId:approved.approvalId},headers:owner,key:requestId})).value.code,"PUBLIC_READ_ONLY");
    for(const [index,consumption] of consumptions.entries()){
      for(const record of consumption.calls){
        const receipt=await read(record.path);
        assert.equal(receipt.sourceReleaseRunId,batchIds[index]);
        assert.equal(receipt.services.length,1);
        const entry=receipt.services[0],savedCall=entry.call;
        assert.equal(entry.status,"VERIFIED",entry.code);
        assert.equal(entry.serviceType,record.type);
        assert.equal(entry.versionId,record.versionId);
        assert.deepEqual(entry.source,consumption.source);
        assert.equal(sha256(savedCall.callId),record.digest);
        assert.equal(savedCall.applicationId,consumption.applicationId);
        assert.equal(savedCall.applicationStatus,"REVOKED");
        assert.equal(savedCall.attribution.channel,"BEARER_HTTP");
        await read(record.path,403,other);
        await read(record.path,401,{});
      }
    }
    const reportDigests=new Set();
    const client={request:path=>read(path)};
    for (const batchId of batchIds) {
      const source={kind:"AGENT",taskId,releaseId:release.id,revisionId:release.sourceRevisionId,
        runId:release.sourceRunId,packageDigest:release.packageDigest,batchId};
      const reportPath=privateBatchCustomerAnalysisPath(source);
      const report=await read(reportPath);
      assert.deepEqual(report.source,source);
      assert.equal(report.provenance.snapshotId,"release-run:"+batchId);
      assert.equal(report.provenance.monitorEventId,committed.monitor_event.find(event=>event.releaseRunId===batchId).id);
      assert.equal(report.context.id,"cash-change");
      assert.equal(report.customers.length,2);
      const expectedGroups=[
        [["股票","金融","1000.00","0.666667"],["债券","公共事业","500.00","0.333333"]],
        [["股票","金融","750.00","1.000000"]],
      ];
      for (const [index,customer] of report.customers.entries()) {
        const row=expectedCashChangeRows[index];
        assert.equal(customer.clientLabel,row.client_id.slice(0,3)+"***"+row.client_id.slice(-3));
        assert.equal(customer.totalAssets,row.total_assets);
        assert.equal(customer.holdingMarketValue,row.holding_market_value);
        assert.equal(customer.availableCash,row.available_cash);
        assert.equal(customer.securityCount,row.security_count);
        for(const [field,labelIndex] of [["assetClasses",0],["industries",1]]){
          const expected=expectedGroups[index].map(group=>({label:group[labelIndex],marketValue:group[2],ratio:group[3]}));
          assert.deepEqual(customer[field],expected);
        }
      }
      assert.ok(!JSON.stringify(report).includes("CLIENT-"));
      await read(reportPath,404,other);
      await read(reportPath,401,{});
      const sourceFile=join(root,"report-"+batchId+".json");
      await writeFile(sourceFile,JSON.stringify(source),{flag:"wx",mode:0o600});
      let cliReport;
      assert.equal(await runV2Cli(["reports","batch-customer-analysis","--source-file",sourceFile],
        {},{client,output:line=>{cliReport=JSON.parse(line);},error:()=>{}}),0);
      const mcpReport=JSON.parse(await handleV2Mcp({jsonrpc:"2.0",id:1,method:"tools/call",
        params:{name:"report_batch_customer_analysis",arguments:{source}}},{client}));
      assert.deepEqual(cliReport,report);
      assert.deepEqual(mcpReport.result.structuredContent,report);
      const customer = report.customers[batchIds.indexOf(batchId)];
      const exportFile = join(root,"customer-"+batchId+".csv");
      assert.equal(await runV2Cli(["reports","batch-customer-csv","--source-file",sourceFile,
        "--customer-key",customer.customerKey,"--analysis-digest",report.digest,"--out-file",exportFile],
        {},{client,output:()=>{},error:()=>{}}),0);
      const csv = await readFile(exportFile,"utf8");
      const mcpExport = JSON.parse(await handleV2Mcp({jsonrpc:"2.0",id:2,method:"tools/call",
        params:{name:"report_batch_customer_csv",arguments:{source,customerKey:customer.customerKey,analysisDigest:report.digest}}},{client}));
      assert.equal(mcpExport.result.structuredContent.content,csv);
      assert.ok(csv.includes(customer.clientLabel) && csv.includes(customer.totalAssets) && csv.includes(batchId));
      assert.ok(!csv.includes(report.customers.find(other=>other.customerKey!==customer.customerKey).clientLabel));
      reportDigests.add(report.digest);
    }
    assert.equal(reportDigests.size,2);
    const applicationRecords=await records("service_app","data_service_version");
    assert.equal(new Set(consumptions.map(item=>item.applicationId)).size,2);
    assert.deepEqual(applicationRecords.service_app.map(app=>app.id).sort(),consumptions.map(item=>item.applicationId).sort());
    assert.ok(applicationRecords.service_app.every(app=>app.status==="REVOKED"));
    const versions=consumptions.flatMap(item=>item.versionIds);
    assert.equal(new Set(versions).size,6);
    assert.deepEqual(applicationRecords.data_service_version.map(item=>item.id).sort(),versions.sort());
    assert.equal((await inspector.load(PROJECT)).revision,revisionBeforeReadOnly);
    assert.equal((await createdJobs()).length,2);
    let cli;
    assert.equal(await runV2Cli(["agent","publication-request","--id",taskId,"--request-id",requestId],{},
      {client,output:line=>{cli=JSON.parse(line);},error:()=>{}}),0);
    const mcp=JSON.parse(await handleV2Mcp({jsonrpc:"2.0",id:1,method:"tools/call",params:{
      name:"agent_publication_request",arguments:{taskId,requestId}}},{client}));
    assert.deepEqual(cli,final);
    assert.deepEqual(mcp.result.structuredContent,final);
    assert.deepEqual(await records(...kinds),committed);
    return {mysqlAgentPublicationRecovery:true,mysqlVersion:version,cloudRuntimeProcesses:pids.size,abruptRestarts,
      lostApprovalResponseRecovered:true,lostReleaseResponseRecovered:true,wakeCommittedWithRelease:true,wakeReplayDidNotWrite:true,readyBatches:batchIds.length,
      originalUnclaimedTimerRecovered:true,
      originalReviewCount:1,originalReleaseCount:1,monitorEvents:2,queueJobs:2,readOnlyOwnerReceipt:true,
      cliMcpReceiptMatch:true,lateWorkerResultSettled:true,expiredWorkerReadinessVerified:true,
      wrongBatchResultRejected:true,duplicateResultNoWrite:true,schedulingClosedDuringSettlement:true,
      modelProvider:"NOT_INVOKED",workerExecution:"TWO_ACTUAL_SPARK_BATCHES",
      sparkVersion:firstWorker.result.engineVersion,sparkExecutions:workers.reduce((sum,worker)=>sum+worker.executions,0),
      sparkResultScenarios:firstWorker.result.validation.regressions.length,
      deliveryTestSqlExecuted:workers.every(worker=>worker.result.testSqlValidation.passed),
      authorizedConsumerRequests:consumptions.reduce((sum,item)=>sum+item.requestCount,0),
      consumedBatches:consumptions.length,revokedApplications:applicationRecords.service_app.length,
      verifiedCustomerReports:reportDigests.size,customerReportCliMcpMatch:true,selectedCustomerCsvCliMcpMatch:true,
      contextId:context.id,verifiedTotalAssetsPerBatch:"3250.00",
      recoveredBatchDapiXapi:true,revocationAndReadOnlyReceiptsRecovered:true};
  }finally{
    try{await instance?.stop();}
    finally{await inspector?.close();await rm(root,{force:true,recursive:true});}
  }
}

if(process.argv[1]===entryPoint){
  const [instanceRoot,objects,raw]=process.argv.slice(2);
  const {at,readOnly,expiredWorker,servicePlan,artifacts,queueDirectory,interruptBeforeBatchClaim}=JSON.parse(raw);
  const started=Date.now();
  const now=servicePlan?()=>at+Date.now()-started:()=>at,queue=fixtureQueue(queueDirectory,now);
  const runner=async()=>{throw Error("Fixture must not execute Spark");};
  runner.verify=async()=>{};
  runner.descriptor={engine:"Apache Spark",isolation:"REMOTE_FUNCTION",transport:"PRIVATE_OSS_QUEUE",
    healthVerified:true,publicWriteEnabled:true};
  runner.durable={prepare:(input,id)=>queue.prepare(input,id),submit:(job,opts)=>queue.submitPrepared(job,opts),
    read:(job,opts)=>queue.readPreparedResult(job,opts),cancel:job=>queue.cancelPrepared(job)};
  if(expiredWorker){
    const readyJob=queue.prepare({sql:"SELECT 1",context,validationContexts:[]},readinessJobId);
    const healthQueue=new RemoteSparkQueueClient({...queueConfig,readyJobId:readinessJobId,readyMaxAgeMs:60000},{
      read:async key=>{
        assert.equal(key,readyJob.resultKey);
        return JSON.stringify(createQueuedSparkResult(readyJob.job,
          {status:"SUCCEEDED",engine:"Apache Spark",engineVersion:"3.5.9",mainSqlExecuted:true,validation:{passed:true}},
          queueConfig,at-60001));
      },
    },{now});
    runner.prepareVerification=()=>healthQueue.prepareHealthCheck();
    const rejectMutation=()=>assert.fail("Degraded Worker must only read an existing result");
    runner.durable={prepare:rejectMutation,submit:rejectMutation,cancel:rejectMutation,read:(job,opts)=>{
      assert.equal(opts?.cancelOnTimeout,false);
      return queue.readPreparedResult(job,opts);
    }};
  }
  const checkPublicationCommit=async env=>{
    const backend=await MySqlMetadataBackend.open(env),compareAndSwap=backend.compareAndSwap.bind(backend);
    backend.compareAndSwap=async (project,revision,payload)=>{
      const readKind=kind=>payload.documents.filter(item=>item.kind===kind).map(item=>JSON.parse(item.data));
      for(const initiation of readKind("release_initiation").filter(item=>item.trigger==="SIGNED_PUBLICATION_WAKE")){
        const release=readKind("release").find(item=>item.initiationId===initiation.id);
        const wake=readKind("publication_wake").find(item=>item.id===initiation.wakeId);
        assert.ok(release && wake);
        assert.equal(wake.state,"RELEASED","The first snapshot containing the release must settle its original wake");
        assert.equal(wake.releaseId,release.id);
        assert.equal(readKind("release_run").filter(item=>item.releaseId===release.id).length,2);
      }
      const saved=await compareAndSwap(project,revision,payload);
      if(interruptBeforeBatchClaim && readKind("cloud_release_tick").some(tick=>
        tick.status==="RUNNING" && tick.plannedBatchId && !tick.batchId)) process.kill(process.pid,"SIGKILL");
      return saved;
    };
    return backend;
  };
  const listener=startCloudV2Listener({...process.env,V2_FC_PUBLIC_READ_ONLY:String(readOnly),
    V2_DURABLE_SQL_AGENT_ENABLED:String(!readOnly&&!servicePlan),V2_PRIVATE_RELEASE_ENABLED:String(!readOnly&&!servicePlan),
    ...(servicePlan?{V2_FC_PUBLIC_WRITE_SCOPE:"SERVICE_CONSUMPTION_ONLY",V2_PRIVATE_DATA_SERVICES_ENABLED:"true",
      V2_PUBLIC_SERVICE_PLAN:JSON.stringify(servicePlan),V2_PUBLIC_SERVICE_STARTS_AT:new Date(at-1000).toISOString(),
      V2_PUBLIC_SERVICE_EXPIRES_AT:new Date(at+65000).toISOString()}:
      !readOnly||expiredWorker?{V2_FC_PUBLIC_WRITE_SCOPE:"PUBLICATION_ONLY"}:{}),
    ...((!readOnly&&!servicePlan)||expiredWorker?{V2_AGENT_DRIVER_MODE:"OSS_EVENTS",OSS_BUCKET:eventBucket,V2_AGENT_EVENT_ACCOUNT_ID:eventAccount,
      V2_SPARK_EXECUTOR_SECRET:queueConfig.sharedSecret,V2_SPARK_EXECUTOR_TRANSPORT:"OSS_QUEUE"}:{})},{
    host:"127.0.0.1",port:0,root:instanceRoot,now,createRunner:()=>!readOnly&&!servicePlan||expiredWorker?runner:undefined,
    createArtifactStore:()=>new LocalArtifactStore(artifacts),createDataBackend:()=>fileObjects(objects),
    agentWakeTransport:fixtureQueueTransport(join(objects,"publication-wakes"),wakeFile),
    openMetadataBackend:checkPublicationCommit,
  });
  const stop=()=>void listener.close().then(()=>process.exit(0),()=>process.exit(1));
  process.once("SIGTERM",stop);process.once("disconnect",stop);
  await listener.ready;
  process.send({port:listener.server.address().port,pid:process.pid});
}
