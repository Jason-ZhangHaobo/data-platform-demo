// HTTP/lifecycle regression with synthetic models and a local queue. Explicit
// measurement flags can run local Spark. Neither mode attests cloud execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { backup } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createV2Server, PROJECT } from '../../src/v2/server.mjs';
import { MetadataStore } from '../../src/v2/store.mjs';
import { createCloudV2Application } from '../../src/v2/cloud-server.mjs';
import { MemorySnapshotBackend } from '../../src/v2/metadata-replica.mjs';
import { MemoryDataStateBackend } from '../../src/v2/data-state-replica.mjs';
import { LocalArtifactStore } from '../../src/v2/artifact-store.mjs';
import { BusinessQueryStore, DataServiceManager, serviceHash } from '../../src/v2/data-services.mjs';
import { readPrivateReleaseBatch } from '../../src/v2/private-release-source.mjs';
import { createFcIngress } from '../../src/v2/fc-ingress.mjs';
import { RemoteSparkQueueClient, SPARK_QUEUE_PREFIXES, createQueuedSparkResult, verifyQueuedSparkResult } from '../../src/v2/remote-spark-queue.mjs';
import { createRemoteSparkWorker } from '../../src/v2/remote-spark-worker.mjs';
import { referenceSql, referenceSqlForContext, contextIds, getContext, validationFamilyForContext } from '../../src/v2/context.mjs';
import { V2Client } from '../../src/v2/client.mjs';
import { runV2Cli } from '../../bin/shuduo.mjs';
import { handleV2Mcp } from '../../bin/shuduo-mcp.mjs';
import { runSpark, runtimeConfig } from '../../src/v2/spark.mjs';
import { syntheticSqlRequirement } from './fixtures/sql-requirement.mjs';
import { fundLoopbackReproduction, holdingsLoopbackReproduction } from './fixtures/fund-reproduction.mjs';
import { fundContextIds } from '../../src/v2/fund-contexts.mjs';
import { fundRequirementScope } from '../../src/v2/fund-requirement-contract.mjs';
import { fundExecutionBody } from '../../src/v2/fund-preparation-client.mjs';
import { holdingsSqlGenerationForRevision, sqlRequirementBasis } from '../../src/v2/sql-requirements.mjs';
import { sqlLineageSchemaHash } from '../../src/v2/sql-column-lineage.mjs';
import { compileHoldingsRows, holdingsSqlStagesProtocol } from '../../src/v2/holdings-sql-stages.mjs';
import { fundDeliveryBinding } from '../../src/v2/fund-delivery.mjs';
import { agentReviewEvidencePath, publicationHistoryDownloadPath, publicationHistoryPath, publicationPreflightPath, publicationRequestReceiptPath } from '../../src/v2/publication-request.mjs';
import { readPublicationHistoryAttachment } from '../../src/v2/publication-history-file.mjs';
import { serviceAgentMonth } from '../../src/v2/private-service-agent-policy.mjs';
import { readServiceAgentContext } from '../../src/v2/service-agent-context-client.mjs';
import { checkedPrivateServicePlan } from '../../web/src/private-service-plan.ts';
import { checkedFundPlanConsumption } from '../../src/v2/fund-plan-consumption-contract.mjs';
import { validatePrivateApplicationRequest } from '../../src/v2/private-application.mjs';
import { signSchedulerTick } from '../../src/v2/scheduler-tick.mjs';
import { runConsumerAcceptance } from '../../scripts/verify-service-consumer.mjs';
import { computeManifestDigest, validateDeliveryPackage } from '../../src/v2/delivery.mjs';
import { invitedTaskDeliveryPath, invitedTaskDeliveryRequestId } from '../../src/v2/invited-task-delivery.mjs';
import { readTradingCalendar } from '../../src/v2/trading-calendar.mjs';
import { cloudV3PhaseAttribution } from '../../src/v2/cloud-v3-phase-attribution.mjs';
import { createCloudPublication } from '../../src/v2/cloud-publication.mjs';
import { batchServiceHistoryTarget, opsPublicationTarget, publicationBatchReportHref, publicationMonitorHref, readOpsBatchLineage, readOpsPublication } from '../../web/src/ops-publication.ts';
import { checkedAgentPublication, checkedAgentConsumption, checkedBatchConsumption, checkedExactPublicationReceipt } from '../../web/src/agent-delivery-evidence-read.ts';
import { invitedPaginationStatus } from '../../web/src/invited-consumption-pages.ts';
import { serviceEvidencePath } from '../../web/src/service-source-binding.ts';
import { checkedAgentWorkflow, checkedCloudPublicationPreflight } from '../../web/src/agent-workflow-read.ts';
import { cloudPublicationRequest } from '../../web/src/publication-selection.ts';
import { privateReleasePendingLabel } from '../../src/v2/private-release-stage.mjs';
import { serviceSourceFromLocation } from '../../web/src/service-source-binding.ts';
import { serviceBatchFromLocation } from '../../web/src/service-batch-scope.ts';
import { agentConsumptionLocation, agentConsumptionReceiptSelection, checkedAgentConsumptionReceipt } from '../../web/src/agent-consumption-view.ts';
import { privateBatchCustomerCsv } from '../../src/v2/customer-analysis-csv.mjs';
import { privateBatchCustomerAnalysisPath, privateBatchReportPath, privateBatchCustomerCsvPath } from '../../src/v2/private-batch-report-request.mjs';
import { reportEvidenceDigest } from '../../src/v2/report-provenance-client.mjs';
import { batchArchiveRoute, batchArchiveListPath, batchArchiveRequestPath, prepareBatchArchive, readBatchArchive, submitBatchArchive } from '../../src/v2/private-batch-archive-client.mjs';
import { agentArchiveHref, agentArchivePin, checkedAgentArchive, clearAgentArchivePin } from '../../web/src/agent-archive-location.ts';
import { exportCloudV3SourceReview, prepareCloudV3Start, rebindCloudV3PreparedSource } from '../../scripts/start-cloud-v3-case.mjs';
import { withCloudCheckpoint } from '../../scripts/cloud-v3-checkpoint-lock.mjs';
import { cloudWindowApplicationBinding, firstCloudApplicationBinding, firstCloudWindowReceiptProtocol, nextCloudWindowReceiptProtocol } from '../../scripts/first-cloud-v3-window.mjs';
import { developmentRequestDigest } from '../../src/v2/public-development-access.mjs';
import { agentContextDerivationBody } from '../../src/v2/agent-context-derivation.mjs';
import { sha256 } from '../../src/v2/delivery.mjs';
import { seedContextDerivation } from './fixtures/agent-context-derivation.mjs';
import { currentLiveLifecycleContract, liveCaseCheckpoint, liveLifecyclePlan } from '../../src/v2/live-lifecycle-evaluation.mjs';
import { fixtureFirstCloudIndex, fixtureFirstCloudInspection } from './fixtures/first-cloud-application-inspection.mjs';

test('first-case entry preflight distinguishes exact bytes, stale HTML and a timeout without modifying the checkpoint', async t => {
  const directory=mkdtempSync(join(tmpdir(),'shuduo-entry-preflight-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const checkpoint=join(directory,'checkpoint.json'), applicationPath=join(directory,'application.json');
  const source='a'.repeat(40), reads=[];
  let reply=()=>new Response(fixtureFirstCloudIndex,{headers:{'content-type':'text/html; charset=utf-8'}});
  const client={baseUrl:'https://pilot.example.invalid/api/v2',projectId:PROJECT,
    fetchImpl:async (url,options)=>{
      reads.push(url);
      assert.equal(url,'https://pilot.example.invalid/v2/');
      assert.equal(options.method,'GET');
      assert.equal(options.credentials,'omit');
      assert.equal(options.redirect,'error');
      return reply(options);
    },request:()=>assert.fail('The entry probe must not call authenticated API routes')};
  prepareCloudV3Start(checkpoint,client,source);
  const bytes=readFileSync(checkpoint), state=JSON.parse(bytes);
  const inspection=fixtureFirstCloudInspection(source,'b'.repeat(40));
  const save=value=>writeFileSync(applicationPath,JSON.stringify(value),{mode:0o600});
  const check=async (flags=[],expectedExit=0)=>{
    const output=[];
    const status=await runV2Cli(['agent','v3-entry-preflight','--checkpoint',checkpoint,'--application-file',applicationPath,...flags],
      {},{client,output:line=>output.push(line),error:()=>{}});
    assert.equal(status,expectedExit);
    assert.deepEqual(readFileSync(checkpoint),bytes);
    assert.equal(existsSync(checkpoint+'.lock'),false);
    if(expectedExit)return;
    const result=JSON.parse(output.join(''));
    assert.equal(result.agentSubmissions,0);
    assert.ok(!output[0].includes(state.outcomes[0].actions.agent.key));
    return result;
  };
  save({...inspection,applicationSource:'d'.repeat(40)});
  assert.equal((await check()).reason,'APPLICATION_BINDING_MISMATCH');
  assert.equal(reads.length,0);
  save(inspection);
  await check(['--timeout-ms','99999'],1);
  await check(['--confirm'],1);
  assert.equal(reads.length,0);
  assert.equal((await check()).status,'MATCHED');
  reply=()=>new Response('<html>rollback build</html>',{headers:{'content-type':'text/html'}});
  assert.equal((await check()).reason,'ENTRY_CONTENT_MISMATCH');
  reply=()=>new Response('{}',{headers:{'content-type':'application/json'}});
  assert.equal((await check()).reason,'ENTRY_NOT_HTML');
  reply=()=>new Response(fixtureFirstCloudIndex,{headers:{'content-type':'text/html','content-length':'300001'}});
  assert.equal((await check()).reason,'ENTRY_TOO_LARGE');
  reply=async ({signal})=>{await new Promise(resolve=>setTimeout(resolve,10));throw signal.reason;};
  assert.equal((await check(['--timeout-ms','1'])).reason,'ENTRY_TIMEOUT');
  assert.equal(reads.length,5);
});

test('first-case entry preflight optionally verifies the same-origin script from the exact inspected ZIP', async t => {
  const directory=mkdtempSync(join(tmpdir(),'shuduo-entry-script-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const checkpoint=join(directory,'checkpoint.json'), applicationPath=join(directory,'application.json');
  const path='/v2/assets/index-test.js', script='export const fictional = true;';
  const index=`<html><script type="module" crossorigin src="${path}"></script></html>`;
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const source='a'.repeat(40), reads=[];
  let html=index, scriptResponse=()=>new Response(script,{headers:{'content-type':'text/javascript; charset=utf-8'}});
  const client={baseUrl:'https://pilot.example.invalid/api/v2',projectId:PROJECT,fetchImpl:async (url,options)=>{
    reads.push({url,signal:options.signal});
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.equal(Object.keys(options.headers).some(key=>['authorization','cookie'].includes(key.toLowerCase())),false);
    if (url==='https://pilot.example.invalid/v2/') return new Response(html,{headers:{'content-type':'text/html'}});
    assert.equal(url,'https://pilot.example.invalid'+path);
    return scriptResponse(options);
  },request:()=>assert.fail('Preflight must stay anonymous')};
  prepareCloudV3Start(checkpoint,client,source);
  const original=readFileSync(checkpoint);
  const archive=(name,entry)=>{
    const zip=join(directory,name+'.zip');
    mkdirSync(join(directory,'web-dist/assets'),{recursive:true});
    writeFileSync(join(directory,'web-dist/index.html'),entry);
    writeFileSync(join(directory,'web-dist/assets/index-test.js'),script);
    execFileSync('zip',['-q',zip,'web-dist/index.html','web-dist/assets/index-test.js'],{cwd:directory});
    chmodSync(zip,0o600);
    const bytes=readFileSync(zip);
    return {zip,inspection:{...fixtureFirstCloudInspection(source,'b'.repeat(40)),bytes:bytes.length,sha256:hash(bytes),
      webIndexBytes:Buffer.byteLength(entry),webIndexSha256:hash(entry)}};
  };
  const check=async (archive,flags=[])=>{
    reads.length=0;
    writeFileSync(applicationPath,JSON.stringify(archive.inspection),{mode:0o600});
    const output=[];
    assert.equal(await runV2Cli(['agent','v3-entry-preflight','--checkpoint',checkpoint,'--application-file',applicationPath,
      '--zip-file',archive.zip,...flags],{},{client,output:line=>output.push(line),error:()=>{}}),0);
    const report=JSON.parse(output.join(''));
    assert.equal(report.agentSubmissions,0);
    assert.equal(reads.length,report.entryRequests+report.scriptRequests);
    assert.deepEqual(readFileSync(checkpoint),original);
    assert.equal(existsSync(checkpoint+'.lock'),false);
    return report;
  };
  const candidate=archive('candidate',index);
  const other=archive('external','<html><script type="module" src="//untrusted.invalid/index-test.js"></script></html>');
  assert.equal((await check({...candidate,zip:other.zip})).reason,'APPLICATION_ZIP_MISMATCH');
  assert.equal((await check(other)).reason,'APPLICATION_ENTRY_INVALID');
  chmodSync(candidate.zip,0o644);
  assert.equal((await check(candidate)).reason,'APPLICATION_ZIP_MISMATCH');
  chmodSync(candidate.zip,0o600);
  const success=await check(candidate);
  assert.equal(success.status,'MATCHED');
  assert.equal(success.script.status,'MATCHED');
  assert.equal(reads[0].signal,reads[1].signal);
  html='<html>Wrong version</html>';
  assert.equal((await check(candidate)).reason,'ENTRY_CONTENT_MISMATCH');
  assert.equal(reads.length,1);
  html=index;
  scriptResponse=()=>new Response(script.replace('true','null'),{headers:{'content-type':'application/javascript'}});
  assert.equal((await check(candidate)).reason,'ENTRY_SCRIPT_CONTENT_MISMATCH');
  scriptResponse=()=>new Response('<html>Fallback</html>',{headers:{'content-type':'text/html'}});
  assert.equal((await check(candidate)).reason,'ENTRY_SCRIPT_NOT_JAVASCRIPT');
  scriptResponse=()=>new Response(script,{headers:{'content-type':'text/javascript','content-length':'2097153'}});
  assert.equal((await check(candidate)).reason,'ENTRY_SCRIPT_TOO_LARGE');
  scriptResponse=async ({signal})=>{await new Promise(resolve=>setTimeout(resolve,25));throw signal.reason;};
  assert.equal((await check(candidate,['--timeout-ms','10'])).reason,'ENTRY_SCRIPT_TIMEOUT');
});

async function fixture(t,{eventsEnabled=false,startupPreflight=false,structuredRequirement=false,stableOrigin=false,
  queueTimeoutMs=180000,contextualModel=false,sqlForAttempt,fundProviderFixture=false,fundStagesFixture,holdingsRowsFixture,reproduction,holdModel}={}) {
  const directory = mkdtempSync(join(tmpdir(), 'shuduo-pilot-journey-'));
  let now = Date.now(), app, store, base, cookie, csrf, cloudState, modelCalls = 0, jobCreates = 0, loseSubmission = false, modelFault=false;
  let loseArtifactAcknowledgement=false, loseWakeAcknowledgement=false, loseReleaseAcknowledgement=false,loseConsumptionAfter=undefined, packageWrites=0, warmWorkerReady=true;
  const signedCalls=()=>store.list('service_call',PROJECT).filter(record=>record.invocationEvidence?.channel==='SIGNED_AGENT_CONSUMPTION').length;
  let jobWriteAttempts=0, cancellationWrites=0, resultReads=0;
  const submissionReads=[];
  const objects = new Map();
  const wakes=[];
  const config = { projectId: PROJECT, sharedSecret: 'synthetic-journey-signing-key-only-123456789', jobPrefix: SPARK_QUEUE_PREFIXES.jobs, resultPrefix: SPARK_QUEUE_PREFIXES.results, cancellationPrefix: SPARK_QUEUE_PREFIXES.cancellations, timeoutMs: queueTimeoutMs };
  const queueEvents=[];
  const queueTransport={
    read: async key => {
      if(key.startsWith(config.resultPrefix+'/'))resultReads++;
      if(key.startsWith(config.jobPrefix+'/'))submissionReads.push(key);
      return objects.get(key);
    },
    create: async (key, body) => {
      if(key.startsWith(config.jobPrefix+'/'))jobWriteAttempts++;
      if(key.startsWith(config.cancellationPrefix+'/'))cancellationWrites++;
      if (objects.has(key)) { assert.equal(objects.get(key), body); return { created: false }; }
      objects.set(key, body); if (key.startsWith(config.jobPrefix + '/')) jobCreates++;
      if (eventsEnabled && key.endsWith('.json')) queueEvents.push(resultEvent(key));
      if (loseSubmission) { loseSubmission = false; throw Error('SYNTHETIC_LOST_RESPONSE'); }
      return { created: true };
    },
  };
  const queue = new RemoteSparkQueueClient(config,queueTransport,{ now: () => now });
  const runner = async () => { throw Error('BLOCKING_RUNNER_FORBIDDEN_IN_THIS_TEST'); };
  runner.descriptor = { engine: 'Apache Spark', isolation: 'REMOTE_FUNCTION', transport: 'PRIVATE_OSS_QUEUE', healthVerified: true, publicWriteEnabled: true };
  runner.assertWriteReady=()=>{
    if(!warmWorkerReady)throw Object.assign(Error('Simulated warm Worker readiness expiry'),{status:503,code:'REMOTE_SPARK_NOT_READY'});
  };
  runner.durable = { prepare: (input, id) => queue.prepare(input, id), submit: (q,options) => queue.submitPrepared(q,options),
    confirmSubmission: q => queue.confirmPreparedSubmission(q), read: (q,options) => queue.readPreparedResult(q,options), cancel: q => queue.cancelPrepared(q) };
  const env = { V2_LOCAL_DEVELOPMENT: 'false', V2_HOST: '127.0.0.1', V2_PROVISIONING_ONLY: 'true', V2_PRIVATE_SMOKE_ENABLED: 'true', V2_ALLOW_INSECURE_PUBLIC_COOKIES: 'true', V2_PUBLIC_ORIGIN: 'https://journey.example.invalid', V2_DURABLE_SQL_AGENT_ENABLED: 'true', V2_FC_PUBLIC_WRITE_SCOPE: 'DEVELOPMENT_ONLY', V2_PUBLIC_DEVELOPMENT_STARTS_AT: new Date(now - 1000).toISOString(), V2_PUBLIC_DEVELOPMENT_EXPIRES_AT: new Date(now + 3600000).toISOString(), V2_BOOTSTRAP_ADMIN_EMAIL: 'owner@example.invalid', V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT: '4' };
  if(startupPreflight)Object.assign(env,{DASHSCOPE_API_KEY:'synthetic-no-provider-credential',V2_ACCOUNT_MONTHLY_SPEND_CNY:'20'});
  if(reproduction)Object.assign(env,{V2_MODEL_BASE_URL:reproduction.baseUrl,V2_MODEL:reproduction.model,
    DASHSCOPE_API_KEY:reproduction.apiKey,V2_SQL_MODEL_USE_JSON_SCHEMA:'true',V2_MODEL_OUTPUT_LIMIT:'2400'});
  if(eventsEnabled)Object.assign(env,{V2_AGENT_DRIVER_MODE:'OSS_EVENTS',OSS_BUCKET:'fictional-securities-test',V2_AGENT_EVENT_ACCOUNT_ID:'111122223333',V2_SPARK_EXECUTOR_SECRET:config.sharedSecret,V2_SPARK_EXECUTOR_TRANSPORT:'OSS_QUEUE'});
  const agentWakeTransport={read:async key=>objects.get(key),create:async(key,body)=>{
    if(objects.has(key)){assert.equal(objects.get(key),body);return;}
    objects.set(key,body);wakes.push({events:[{eventName:'ObjectCreated:PutObject',eventSource:'acs:oss',eventVersion:'1.0',eventTime:new Date(now).toISOString(),oss:{bucket:{name:env.OSS_BUCKET,ownerIdentity:env.V2_AGENT_EVENT_ACCOUNT_ID},object:{key}}}]});
    if(loseWakeAcknowledgement){loseWakeAcknowledgement=false;throw Error('SYNTHETIC_WAKE_ACK_LOST');}
  }};
  const resultEvent=key=>({events:[{eventName:'ObjectCreated:PutObject',eventSource:'acs:oss',eventVersion:'1.0',region:'cn-hangzhou',
    eventTime:new Date(now).toISOString(),oss:{bucket:{name:env.OSS_BUCKET,ownerIdentity:env.V2_AGENT_EVENT_ACCOUNT_ID},object:{key}}}]});
  const close = async () => {
    if (!app) return;
    app.server.closeAllConnections(); await new Promise(r => app.server.close(r));
    if (cloudState) {
      await backup(store.db,join(directory,'metadata.sqlite'));
      await cloudState.closeReplicated({closeDataStores:true}); cloudState=undefined;
    }
    else { app.businessStore.close(); store.close(); }
    app=undefined;
  };
  const open = async () => {
    store = new MetadataStore(join(directory, 'metadata.sqlite'));
    store.flush=async()=>{
      if(loseConsumptionAfter!==undefined&&signedCalls()>loseConsumptionAfter){
        loseConsumptionAfter=undefined;throw Error('SYNTHETIC_AGENT_CONSUMPTION_ACK_LOST');
      }
      if(loseReleaseAcknowledgement&&store.list('release_initiation',PROJECT).some(record=>record.trigger==='SIGNED_PUBLICATION_WAKE')){
        loseReleaseAcknowledgement=false;
        throw Error('SYNTHETIC_RELEASE_ACK_LOST');
      }
    };
    const artifactStore=new LocalArtifactStore(join(directory,'artifacts')), put=artifactStore.put.bind(artifactStore);
    artifactStore.put=async(kind,digest,value)=>{
      const result=await put(kind,digest,value);
      if(kind==='delivery-package'){
        packageWrites++;
        if(loseArtifactAcknowledgement){loseArtifactAcknowledgement=false;throw Error('SYNTHETIC_ARTIFACT_ACK_LOST');}
      }
      return result;
    };
    const businessStore=new BusinessQueryStore(join(directory,'business.sqlite'));
    const modelFixture=async input => {
      modelCalls++;
      if(holdModel)await holdModel();
      if(modelFault)throw Error('synthetic model interrupted');
      const fund=fundRequirementScope(input.context.id), basis=fund && sqlRequirementBasis(input.message,input.context);
      if (fund) assert.equal(input.fundBasisDigest,basis.digest);
      const requirement=fund ? {requirementProtocol:basis.protocol,requirement:{kind:'DEVELOPMENT',basisDigest:basis.digest,
        summary:'按原交易日计算组合敞口',grain:basis.grain,metrics:basis.metrics.map(({field,label,sourceFields})=>
          ({field,meaning:label,sourceFields})),constraints:basis.constraints}} : syntheticSqlRequirement(input);
      return { sql: sqlForAttempt?.(modelCalls,input) ?? (contextualModel?referenceSqlForContext(input.context.id):referenceSql), model: structuredRequirement?'qwen3-coder-plus':'synthetic-protocol-fixture',
        explanation: 'Local lifecycle fixture, not a real model', usage: { total_tokens: 12 },
        ...(structuredRequirement ? requirement : {}) };
    };
    const sqlModelFetch=async (url,request)=>{
      assert.ok(url.endsWith('/chat/completions'));
      const body=JSON.parse(request.body), prompt=JSON.parse(body.messages[1].content);
      if(reproduction){
        const expectedContract = reproduction.scope === 'FUND' ? prompt.executionContract.fundStages :
          prompt.executionContract.source === 'authorized_positions' && body.response_format.schema.anyOf[0].properties.positionRowsSql;
        if(url!==reproduction.baseUrl+'/chat/completions'||modelCalls!==0||!expectedContract||
            prompt.context.tables.some(table=>Object.hasOwn(table,'rows')))throw Error('LOCAL_MODEL_REPRODUCTION_REQUEST_MISMATCH');
        modelCalls++;
        return fetch(url,{...request,redirect:'error'});
      }
      const context=getContext(prompt.requirementBasis.contextId);
      const generated=await modelFixture({context,message:prompt.request,fundBasisDigest:prompt.requirementBasis.digest});
      if(holdingsRowsFixture){
        assert.equal(prompt.executionContract.source,'authorized_positions');
        assert.equal(body.response_format.json_schema.strict,true);
        assert.ok(body.response_format.json_schema.schema.anyOf[0].properties.positionRowsSql);
        assert.ok(body.max_completion_tokens>=256);
        assert.equal(body.max_tokens,undefined);
        assert.ok(prompt.context.tables.every(table=>!Object.hasOwn(table,'rows')));
        return Response.json({choices:[{message:{content:JSON.stringify({...generated,sql:undefined,positionRowsSql:holdingsRowsFixture})}}],usage:generated.usage});
      }
      const reply=fundStagesFixture ? {...generated,sql:undefined,fundStages:fundStagesFixture} : generated;
      if (fundStagesFixture) assert.ok(prompt.executionContract.fundStages);
      return Response.json({choices:[{message:{content:JSON.stringify(reply)}}],usage:generated.usage});
    };
    app = createV2Server({ store, businessStore, root: directory, env, runner, agentWakeTransport, now: () => now, artifactStore,
      ingress: createFcIngress({publicHttpEnabled:true,publicReadOnly:env.V2_FC_PUBLIC_READ_ONLY==='true'}),
      ...(fundProviderFixture || holdingsRowsFixture || reproduction ? {sqlModelFetch} : {generator:modelFixture}) });
    app.auth.bootstrapAdmin({ email: env.V2_BOOTSTRAP_ADMIN_EMAIL, password: 'SyntheticJourney!2026', displayName: '虚构开发者' });
    const port=stableOrigin && base ? Number(new URL(base).port) : 0;
    await new Promise(r => app.server.listen(port, '127.0.0.1', r)); base = `http://127.0.0.1:${app.server.address().port}/api/v2`;
  };
  const call = async (path, body, key = 'original-pilot-task', {signal, nativeDownload = false, rawResponse = false, accept} = {}) => {
    const r = await fetch(base + path, { signal, method: body === undefined ? 'GET' : 'POST', headers: {
      ...(nativeDownload ? {} : { 'content-type': 'application/json', 'x-shuduo-client': 'workbench', origin: env.V2_PUBLIC_ORIGIN, 'idempotency-key': key }),
      ...(accept ? {accept} : {}), ...(stableOrigin ? {connection:'close'} : {}), ...(cookie ? {cookie, ...(nativeDownload ? {} : {'x-csrf-token': csrf})} : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (rawResponse) return r;
    return { status: r.status, body: await r.json(), cookies: r.headers.getSetCookie(), headers: r.headers };
  };
  const fixtureSparkResult = payload => ({
      status: 'SUCCEEDED', engine: 'Apache Spark', engineVersion: '3.5.9', mainSqlExecuted: true,
      rows: getContext(payload.context.id).expected, durationMs: 100,
      validation: { passed: true, regressions: contextIds.map(contextId => ({ contextId, passed: true })) },
      ...(payload.testSql ? { testSqlValidation: { passed: true, sqlHash: createHash('sha256').update(payload.testSql).digest('hex') } } : {}),
      log: 'Synthetic queue receipt. No real Spark was run.',
  });
  const complete = (prepared, measuredResult, queueJobDigest=sha256(prepared.serialized)) => {
    const result=measuredResult ?? fixtureSparkResult(JSON.parse(prepared.job.body));
    objects.set(prepared.resultKey, JSON.stringify(createQueuedSparkResult(prepared.job,
      {...result,queueJobDigest},config,now)));
  };
  async function executeQueuedWorker(prepared, useLocalSpark, stage, expectedFundResult) {
    const eventsFor = key => queueEvents.filter(v => v.events[0].oss.object.key === key);
    const [jobEvent] = eventsFor(prepared.jobKey);
    assert.equal(eventsFor(prepared.jobKey).length,1);
    assert.equal(objects.get(prepared.jobKey),prepared.serialized);
    assert.equal(objects.has(prepared.resultKey),false);
    let runs = 0;
    const worker = createRemoteSparkWorker({
      env:{V2_SPARK_WORKER_SECRET:config.sharedSecret,V2_SPARK_QUEUE_CONSUMER_ENABLED:'true'},
      queueConfig:{...config,pollMs:100},queueTransport:{...queueTransport,config:{bucket:env.OSS_BUCKET}}, now:()=>now,
      runner: async input => {
        runs++;
        assert.equal(input.context.id,expectedFundResult?.inputEvidence.contextId??'cash-change');
        assert.ok(input.testSql);
        if(useLocalSpark)return runSpark(input,{...runtimeConfig(reproduction?process.env:{}),artifactRoot:directory,retainArtifacts:false});
        if(expectedFundResult)return expectedFundResult;
        const result=fixtureSparkResult(input);
        if(stage.startsWith('publication-batch-')){
          const sources={client_id:[['accounts','client_id']],holding_market_value:[['positions','market_value']],
            available_cash:[['cash','available_cash']],total_assets:[['cash','available_cash'],['positions','market_value']],
            security_count:[['positions','security_code']]};
          result.columns=Object.keys(sources).map(name=>({name,type:'string'}));
          result.columnLineage={protocol:'shuduo-sql-value-lineage/v1',dialect:'spark',analysis:'STATIC_VALUE_DEPENDENCIES',
            rowSetImpactAnalyzed:false,status:'COMPLETE',parser:'sqlglot',parserVersion:'fixture',
            contextId:input.context.id,sourceSqlHash:sha256(input.sql),schemaHash:sqlLineageSchemaHash(input.context),
            fields:Object.entries(sources).map(([target,fields])=>({target,status:'RESOLVED',expression:target,
              sources:fields.map(([table,column])=>({table,column}))})),workerDebug:'PRIVATE_WORKER_DEBUG'};
        }
        return result;
      },
    });
    await new Promise((ready,reject)=>{worker.server.once('error',reject);worker.server.listen(0,'127.0.0.1',ready);});
    const invoke=async()=>{
      const response=await fetch('http://127.0.0.1:'+worker.server.address().port+'/invoke',{
        method:'POST',headers:{'content-type':'application/octet-stream'},body:JSON.stringify(jobEvent),signal:AbortSignal.timeout(queueTimeoutMs+5000),
      });
      assert.equal(response.status,202);
      const receipt=await response.json();
      assert.equal(receipt.jobId,prepared.job.jobId);
      assert.equal(receipt.status,'SUCCEEDED');
    };
    try {
      await invoke();
      const rawResult=objects.get(prepared.resultKey);
      await invoke();
      assert.equal(runs,1);
      assert.equal(objects.get(prepared.resultKey),rawResult);
      const result=verifyQueuedSparkResult(JSON.parse(rawResult),prepared.job.jobId,config);
      assert.equal(result.queueJobDigest,sha256(objects.get(prepared.jobKey)));
      assert.equal(result.engineVersion,'3.5.9');
      assert.equal(result.mainSqlExecuted,true);
      assert.equal(result.testSqlValidation?.passed,true);
      assert.equal(result.validation?.passed,true);
      assert.equal(result.validation.regressions.length,expectedFundResult?1:5);
      assert.ok(result.validation.regressions.every(row=>row.passed));
      if (expectedFundResult) {
        const ordered=rows=>rows.toSorted((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
        assert.deepEqual(ordered(result.rows),ordered(expectedFundResult.rows));
      } else assert.deepEqual(result.rows.toSorted((a,b)=>a.client_id.localeCompare(b.client_id)),cashChangeConsumerRows);
      assert.equal(eventsFor(prepared.resultKey).length,1);
      t.diagnostic(JSON.stringify({workerStage:stage,worker:'PROJECT_OSS_EVENT_HANDLER',queueTransport:'LOCAL_IN_MEMORY',
        spark:useLocalSpark?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_RUNNER',jobDeliveries:2,executions:runs,resultObjects:1}));
      return {event:eventsFor(prepared.resultKey)[0],workerResultDigest:sha256(JSON.stringify(result)),result,
        restoreResult:()=>objects.set(prepared.resultKey,rawResult)};
    } finally {
      worker.server.closeAllConnections();
      await new Promise(resolve=>worker.server.close(resolve));
    }
  }
  const restartWithExpiredReadiness=async()=>{
    assert.equal(cloudState,undefined);
    const metadata=new MemorySnapshotBackend(), data=new MemoryDataStateBackend();
    const documents=store.db.prepare('SELECT kind,id,project,version,data FROM documents ORDER BY rowid').all();
    const idempotency=store.db.prepare('SELECT key,signature,result_id FROM idempotency ORDER BY key').all();
    await metadata.compareAndSwap(PROJECT,0,{format:'shuduo-metadata-snapshot/v1',projectId:PROJECT,documents,idempotency});
    const port=Number(new URL(base).port);
    await close();
    const readyJob=queue.prepare({sql:'SELECT 1',context:{id:'synthetic-health'},validationContexts:[]},randomUUID());
    const healthQueue=new RemoteSparkQueueClient({...config,readyJobId:readyJob.job.jobId,readyMaxAgeMs:60000}, {
      read:async key=>{
        assert.equal(key,readyJob.resultKey);
        return JSON.stringify(createQueuedSparkResult(readyJob.job,{status:'SUCCEEDED',engine:'Apache Spark',
          engineVersion:'3.5.9',mainSqlExecuted:true,validation:{passed:true}},config,Date.now()-61000));
      },
    });
    const candidate=Object.assign(()=>assert.fail('new Spark execution during recovery'),{
      descriptor:runner.descriptor,
      prepareVerification:()=>healthQueue.prepareHealthCheck(),
      durable:{read:runner.durable.read,prepare:()=>assert.fail('new Spark reservation during recovery'),
        submit:()=>assert.fail('new Spark submission during recovery'),cancel:()=>assert.fail('Spark cancellation during recovery')},
    });
    const boot=await createCloudV2Application({...env,V2_FC_PUBLIC_HTTP_ENABLED:'true'},{root:directory,now:()=>now,createRunner:()=>candidate,
      openMetadataBackend:async()=>metadata,createDataBackend:()=>data,createArtifactStore:()=>new LocalArtifactStore(join(directory,'artifacts'))});
    app=boot.app;store=app.store;cloudState=boot.stateCoordinator;
    await new Promise(resolve=>app.server.listen(port,'127.0.0.1',resolve));
  };
  await open();
  const loginOwner=async()=>{
    const login = await call('/auth/login', { email: env.V2_BOOTSTRAP_ADMIN_EMAIL, password: 'SyntheticJourney!2026' });
    assert.equal(login.status, 200); cookie = login.cookies.map(c => c.split(';')[0]).join('; '); csrf = login.body.csrfToken;
  };
  await loginOwner();
  t.after(async () => { await close(); rmSync(directory, { recursive: true, force: true }); });
  return { call, complete, executeQueuedWorker, removeResult:prepared=>objects.delete(prepared.resultKey), resultEvent, env, wakes, directory, get base(){return base;}, loginOwner, restart: async () => { await close(); await open(); }, restartWithExpiredReadiness, expire: () => { now = Date.parse(env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT); }, expireWarmWorker:()=>{
    warmWorkerReady=false;
    runner.descriptor.healthVerified=false;
    runner.descriptor.publicWriteEnabled=false;
  }, later:ms=>now+=ms,now:()=>now,modelFault:value=>modelFault=value, lose: () => { loseSubmission = true; }, get store() { return store; }, counts: () => ({ modelCalls, jobCreates }),
    get businessStore(){return app.businessStore;}, addAdmin:input=>app.auth.bootstrapAdmin(input),
    loseArtifact:()=>{loseArtifactAcknowledgement=true;}, packageWrites:()=>packageWrites,
    loseWake:()=>{loseWakeAcknowledgement=true;}, loseRelease:()=>{loseReleaseAcknowledgement=true;},
    loseConsumption:()=>{loseConsumptionAfter=signedCalls();}, replaceWake:(event,replace)=>{
      const key=event.events[0].oss.object.key, original=objects.get(key);objects.set(key,replace(original));return ()=>objects.set(key,original);
    },
    queueCounts:()=>({jobWriteAttempts,cancellationWrites,resultReads}),
    submissionReads:()=>[...submissionReads],
    alignWallClock:()=>{now=Date.now();},
    privateCall:async body=>{const r=await fetch(base.replace(/\/api\/v2$/,'')+'/invoke',{method:'POST',headers:{'content-type':'application/octet-stream','x-fc-control-path':'/invoke',...(stableOrigin?{connection:'close'}:{})},body:JSON.stringify(body)});return{status:r.status,body:await r.json()};} };
}
const taskInput = { message: '计算虚构客户总资产，避免现金重复累计。', code: 'SELECT 1', contextId: 'holdings-t1' };

test('FC SQL model waits allow original task progress and settle under the original lease',async t=>{
  for (const outcome of ['success','failure','logout','cancel','lease expiry','disconnect','signed background'])
    await t.test(outcome,{timeout:12000},async t=>{
      const starting=Promise.withResolvers(), provider=Promise.withResolvers();
      const eventsEnabled=outcome==='signed background';
      const f=await fixture(t,{eventsEnabled,holdModel:()=>{starting.resolve();return provider.promise;}});
      const created=await f.call('/agent/tasks',taskInput,randomUUID());
      assert.equal(created.status,202);
      const id=created.body.id, route='/agent/tasks/'+id;
      const connection=new AbortController();
      if(eventsEnabled) assert.equal((await f.call(route+'/background',{expectedVersion:created.body.version,maxEvents:4})).status,202);
      const advance=eventsEnabled ? f.privateCall(f.wakes[0]) :
        f.call(route+'/advance',{expectedVersion:created.body.version},undefined,{signal:connection.signal});
      const settled=advance.then(value=>({value}),error=>({error}));
      try {
        await Promise.race([starting.promise,settled.then(()=>assert.fail('advance ended before starting the held model'))]);
        const read=()=>f.call(route,undefined,undefined,{signal:AbortSignal.timeout(4000)});
        const observation=await read();
        assert.equal(observation.status,200);
        assert.equal(observation.body.id,id);
        assert.equal(observation.body.stage,'MODEL_IN_FLIGHT');
        assert.equal(observation.body.attempts.length,1);
        const reserved=observation.body.usedTokens;
        assert.ok(reserved>0);
        assert.doesNotMatch(JSON.stringify(observation.body),/leaseToken/);
        assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});

        if(outcome==='success'){
          const anonymous=await fetch(f.base+route,{signal:AbortSignal.timeout(4000)});
          assert.equal(anonymous.status,401);
          const stale=await f.call(route+'/advance',{expectedVersion:created.body.version});
          assert.equal(stale.body.code,'STALE_AGENT_VERSION');
          const duplicate=await f.call(route+'/advance',{expectedVersion:observation.body.version});
          assert.equal(duplicate.body.code,'AGENT_STEP_BUSY');
        }
        if(outcome==='failure') f.modelFault(true);
        if(outcome==='logout') assert.equal((await f.call('/auth/logout',{})).status,200);
        if(outcome==='cancel'){
          const cancelled=await f.call(route+'/cancel',{});
          assert.equal(cancelled.body.stage,'CANCELLED');
          assert.equal((await settled).value?.body.stage,'CANCELLED');
        }
        if(outcome==='lease expiry'){
          f.later(90001);
          const expired=await f.call(route+'/advance',{expectedVersion:observation.body.version});
          assert.equal(expired.body.stage,'MODEL_OUTCOME_UNKNOWN');
          assert.equal((await settled).value?.body.stage,'MODEL_OUTCOME_UNKNOWN');
        }
        if(outcome==='disconnect'){
          connection.abort();
          assert.equal((await settled).error?.name,'AbortError');
        }
        provider.resolve();
        const completed=await settled;
        if(outcome==='logout') {
          assert.equal(completed.value?.status,403);
          assert.equal(completed.value?.body.sql,undefined);
        } else if(outcome!=='disconnect') assert.equal(completed.value?.status,200);
        if(outcome==='disconnect'){
          for(let attempt=0;attempt<40 && (await read()).body.stage==='MODEL_IN_FLIGHT';attempt++)
            await new Promise(resolve=>setTimeout(resolve,10));
        }
        const task=f.store.get('agent',id,PROJECT);
        const expected=outcome==='cancel'?'CANCELLED':
          ['failure','lease expiry'].includes(outcome)?'MODEL_OUTCOME_UNKNOWN':'READY_FOR_RUN';
        assert.equal(task.stage,expected);
        assert.equal(task.attempts.length,1);
        assert.equal(task.usedTokens,expected==='READY_FOR_RUN'?12:reserved);
        assert.equal(task.runId,undefined);
        assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
      } finally {
        provider.resolve();
        await settled;
      }
    });
});

async function subprocessCli(t,f,checkpoint,intercept){
  const requests=[];
  const children=new Set();
  const gate=createServer(async (req,res)=>{
    try {
      const path=req.url.slice('/api/v2'.length);
      const request={method:req.method,path,key:req.headers['idempotency-key']};
      requests.push(request);
      if(req.method==='GET'&&path.startsWith('/open/')){
        // Independent consumers share the checkpoint origin and send only
        // their application credential, without the fixture owner's session.
        const headers=req.headers.authorization?{authorization:req.headers.authorization}:{};
        const response=await fetch(f.base+path,{headers,redirect:'error'});
        res.writeHead(response.status,{'content-type':'application/json'}).end(await response.text());
        return;
      }
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const body=chunks.length?JSON.parse(Buffer.concat(chunks)):undefined;
      const result=await f.call(path,body,req.headers['idempotency-key']);
      if(await intercept(request,result)===false)return;
      res.writeHead(result.status,{'content-type':'application/json'}).end(JSON.stringify(result.body));
    }catch{
      res.writeHead(500).end('{}');
    }
  });
  await new Promise((resolve,reject)=>{gate.once('error',reject);gate.listen(0,'127.0.0.1',resolve);});
  t.after(async()=>{
    for(const child of children)child.kill('SIGKILL');
    gate.closeAllConnections();
    await new Promise(resolve=>gate.close(resolve));
  });
  const base='http://127.0.0.1:'+gate.address().port+'/api/v2';
  function run(action,flags=[]){
    const child=spawn(process.execPath,['bin/shuduo.mjs','agent',action,'--base-url',base,'--checkpoint',checkpoint,...flags],
      {env:{PATH:process.env.PATH},stdio:['ignore','pipe','pipe']});
    children.add(child);
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});child.stderr.on('data',chunk=>{stderr+=chunk;});
    const done=new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',(code,signal)=>{children.delete(child);resolve({code,signal,stdout,stderr});});
    });
    return {child,done};
  }
  return {base,run,requests};
}

function writeSubprocessBill(path){
  const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(Date.now());
  writeFileSync(path,JSON.stringify({checkedAt:new Date().toISOString(),unsettledReserveCny:64,maxIncrementCny:2,
    pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:'CNY',PretaxAmount:'20.00'}]}}}]}),{mode:0o600});
}

test('a killed V3 CLI can only recover the accepted original request under the replacement lock', {timeout:15000}, async t=>{
  const f=await fixture(t,{startupPreflight:true});
  const checkpoint=join(f.directory,'interrupted.json'),billPath=join(f.directory,'bill.json');
  const accepted=Promise.withResolvers(),receivingReceipt=Promise.withResolvers(),sendReceipt=Promise.withResolvers();
  t.after(()=>sendReceipt.resolve());
  const gate=await subprocessCli(t,f,checkpoint,async ({method,path},result)=>{
    if(method==='POST'&&path==='/agent/tasks'){
      accepted.resolve(result);
      return false;
    }
    if(path.startsWith('/agent/requests/')){
      receivingReceipt.resolve();
      await sendReceipt.promise;
    }
  });
  const run=flags=>gate.run('v3-start',flags),requests=gate.requests;
  const prepared=await run(['--source-revision','a'.repeat(40)]).done;
  assert.equal(prepared.code,0,prepared.stderr);
  const originalKey=JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.agent.key;
  writeSubprocessBill(billPath);
  const submitting=run(['--bill-file',billPath,'--confirm']);
  const result=await Promise.race([accepted.promise,submitting.done.then(e=>{throw Error('CLI exited before POST was accepted: '+e.stderr);})]);
  assert.equal(result.status,202);
  assert.equal(JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.agent.status,'SUBMITTING');
  assert.equal((await run(['--reconcile']).done).code,1,'a live CLI still holds the lock');
  assert.equal(requests.length,2);
  submitting.child.kill('SIGKILL');
  assert.equal((await submitting.done).signal,'SIGKILL');
  const lockPath=checkpoint+'.lock';
  const [abandonedName]=readdirSync(lockPath);
  const abandoned=JSON.parse(readFileSync(join(lockPath,abandonedName),'utf8'));
  assert.equal(abandoned.pid,submitting.child.pid);
  f.expire();
  const blocked=await run(['--bill-file',billPath,'--confirm']).done;
  assert.equal(blocked.code,1,'only reconciliation can recover the abandoned lock');
  assert.equal(requests.length,2);

  const recoveries=[run(['--reconcile']).done,run(['--reconcile']).done];
  try {
    await Promise.race([receivingReceipt.promise,Promise.all(recoveries).then(all=>{
      throw Error('Neither CLI read the original receipt: '+all.map(e=>e.stderr).join(', '));
    })]);
    assert.equal((await Promise.race(recoveries)).code,1,'only one recovery may enter the locked checkpoint');
  }finally{sendReceipt.resolve();}
  const completed=await Promise.all(recoveries);
  assert.deepEqual(completed.map(e=>e.code).sort(),[0,1]);
  const recovered=completed.find(e=>e.code===0);
  assert.equal(JSON.parse(recovered.stdout).taskId,result.body.id);
  const confirmed=JSON.parse(readFileSync(checkpoint,'utf8'));
  const original=confirmed.outcomes[0].actions.agent;
  assert.equal(original.key,originalKey);
  assert.equal(original.id,result.body.id);
  assert.equal(original.status,'CONFIRMED');
  assert.equal(confirmed.submission.bill.unsettledReserveCny,64);
  assert.equal(existsSync(lockPath),false);
  const legacy=JSON.stringify({pid:abandoned.pid});
  writeFileSync(lockPath,legacy,{mode:0o600});
  assert.equal((await run(['--reconcile']).done).code,1);
  assert.equal(readFileSync(lockPath,'utf8'),legacy,'a legacy lock has no boot identity to verify');
  rmSync(lockPath);
  mkdirSync(lockPath,{mode:0o700});
  const foreign=JSON.stringify({...abandoned,scope:'0'.repeat(64)});
  const foreignPath=join(lockPath,abandonedName);
  writeFileSync(foreignPath,foreign,{mode:0o600});
  assert.equal((await run(['--reconcile']).done).code,1);
  assert.equal(readFileSync(foreignPath,'utf8'),foreign,'a lock from a different boot cannot be recovered automatically');
  rmSync(lockPath,{recursive:true});
  assert.equal(JSON.parse((await run(['--reconcile']).done).stdout).taskId,result.body.id);
  assert.deepEqual(requests.map(({method,path})=>[method,path]),[
    ['GET','/status?include=session'],['POST','/agent/tasks'],['GET','/auth/session'],['GET','/agent/requests/'+originalKey],
  ]);
  assert.equal(requests[1].key,originalKey);
  assert.equal(f.store.list('agent',PROJECT).length,1);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
});

test('a new CLI measurement recovers delayed origins from the same HTTP run without repeating development',async t=>{
  const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,stableOrigin:true});
  const checkpoint=join(f.directory,'origins.json'),billPath=join(f.directory,'bill.json');
  let withholdOrigins=true;
  const {run,requests}=await subprocessCli(t,f,checkpoint,({method,path},response)=>{
    if(withholdOrigins && method==='GET' && path.endsWith('/execution-evidence'))
      delete response.body.developmentDrivers;
  });
  const execute=async(action,flags=[])=>{
    const finished=await run(action,flags).done;
    assert.equal(finished.code,0,finished.stderr);
    return JSON.parse(finished.stdout);
  };
  const state=()=>JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0];
  const prepare=['--source-revision','a'.repeat(40),'--require-development-origins'];
  assert.notEqual((await run('v3-start',[...prepare,'false']).done).code,0);
  assert.equal(existsSync(checkpoint),false);
  await execute('v3-start',prepare);
  assert.equal(state().developmentOriginMode,'REQUIRE_ORIGINAL_DRIVERS_V1');
  assert.deepEqual(requests,[]);

  writeSubprocessBill(billPath);
  const {taskId}=await execute('v3-start',['--bill-file',billPath,'--confirm']);
  const taskPath='/agent/tasks/'+taskId;
  const advance=async task=>(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
  const submitted=await advance(await advance((await f.call(taskPath)).body));
  f.complete(f.store.get('run',submitted.runId,PROJECT).remoteSubmission.prepared);
  const succeeded=await advance(submitted);
  assert.equal(succeeded.status,'SUCCEEDED');

  const before=f.counts(),queue=f.queueCounts(),readStart=requests.length;
  assert.equal((await execute('v3-inspect')).reason,'ORIGINAL_DEVELOPMENT_DRIVERS_PENDING');
  assert.equal(state().code,undefined);
  assert.equal(state().actions.delivery,undefined);
  const awaiting=readFileSync(checkpoint);
  assert.equal((await execute('v3-reconcile')).reason,'ORIGINAL_DEVELOPMENT_DRIVERS_PENDING');
  assert.deepEqual(readFileSync(checkpoint),awaiting);

  withholdOrigins=false;
  assert.equal((await execute('v3-inspect')).status,'DEVELOPMENT_BOUND');
  const resolved=state();
  assert.equal(resolved.code.revisionId,succeeded.revisionId);
  assert.equal(resolved.code.runId,submitted.runId);
  const [attempt]=resolved.developmentDriverEvidence.attempts;
  assert.equal(attempt.modelTrigger,'OWNER_ADVANCE');
  assert.deepEqual(attempt.spark,{runId:submitted.runId,submissionTriggers:['OWNER_ADVANCE']});
  assert.equal(resolved.actions.delivery,undefined);
  assert.ok(requests.slice(readStart).every(r=>r.method==='GET'));
  assert.deepEqual(f.counts(),before);
  assert.deepEqual(f.queueCounts(),queue);
});

test('v3-inspect recovers the same delivery files and rehearsal after CLI termination', {timeout:15000}, async t=>{
  const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,stableOrigin:true});
  const checkpoint=join(f.directory,'delivery-interruption.json'),billPath=join(f.directory,'bill.json');
  const deliveryAccepted=Promise.withResolvers(),rehearsalAccepted=Promise.withResolvers();
  const {run,requests}=await subprocessCli(t,f,checkpoint,({method,path},result)=>{
    if(method!=='POST')return;
    if(path.endsWith('/prepare-delivery'))deliveryAccepted.resolve(result);
    else if(path.startsWith('/agent/deliveries/')&&path.endsWith('/advance'))rehearsalAccepted.resolve(result);
    else return;
    return false;
  });
  async function cli(action,flags=[]){
    const completed=await run(action,flags).done;
    assert.equal(completed.code,0,completed.stderr);
    return JSON.parse(completed.stdout);
  }
  async function stopAfterAcceptance(action,accepted,expectedStatus,phase){
    const submitting=run(action,confirm);
    const response=await Promise.race([accepted.promise,submitting.done.then(e=>{
      throw Error(action+' exited before the application accepted its request: '+e.stderr);
    })]);
    assert.equal(response.status,expectedStatus);
    const before=readFileSync(checkpoint,'utf8');
    assert.equal(JSON.parse(before).outcomes[0].actions[phase].status,'SUBMITTING');
    const beforeInspect=requests.length;
    assert.equal((await run('v3-inspect').done).code,1);
    assert.equal(requests.length,beforeInspect);
    submitting.child.kill('SIGKILL');
    assert.equal((await submitting.done).signal,'SIGKILL');
    assert.equal(readFileSync(checkpoint,'utf8'),before);
    assert.ok(existsSync(checkpoint+'.lock'));
    return response.body;
  }
  writeSubprocessBill(billPath);
  const confirm=['--bill-file',billPath,'--confirm'];
  await cli('v3-start',['--source-revision','a'.repeat(40)]);
  const {taskId}=await cli('v3-start',confirm);
  const taskPath='/agent/tasks/'+taskId;
  const advance=async task=>(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
  let task=(await f.call(taskPath)).body;
  task=await advance(await advance(task));
  f.complete(f.store.get('run',task.runId,PROJECT).remoteSubmission.prepared);
  task=await advance(task);
  assert.equal(task.status,'SUCCEEDED');
  assert.equal((await cli('v3-inspect')).status,'DEVELOPMENT_BOUND');

  const accepted=await stopAfterAcceptance('v3-prepare-delivery',deliveryAccepted,202,'delivery');
  assert.equal(accepted.stage,'PACKAGE_READY');
  const deliveryKey=JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.delivery.key;
  const bundle=f.store.get('delivery_package',accepted.packageId,PROJECT);
  const artifactPath=join(f.directory,'artifacts',bundle.artifact.key);
  const artifact=readFileSync(artifactPath);
  assert.equal(createHash('sha256').update(artifact).digest('hex'),bundle.artifact.contentHash);
  validateDeliveryPackage(JSON.parse(artifact),accepted.packageDigest);
  assert.equal(Object.keys(bundle.files).length,8);
  await f.restart();
  const offset=requests.length;
  const recovered=await cli('v3-inspect');
  assert.equal(recovered.delivery.id,accepted.id);
  assert.equal(recovered.delivery.packageId,accepted.packageId);
  assert.equal(recovered.delivery.packageDigest,accepted.packageDigest);
  assert.deepEqual(requests.slice(offset).map(({method})=>method),['GET','GET','GET']);
  assert.equal(requests.at(-1).path,taskPath+'/delivery-requests/'+deliveryKey);
  assert.equal((await cli('v3-prepare-delivery',confirm)).reason,'INSPECT_ORIGINAL_DELIVERY');
  assert.equal(requests.length,offset+3);

  const started=await stopAfterAcceptance('v3-rehearse',rehearsalAccepted,200,'rehearsal');
  const verification=f.store.get('delivery_verification',started.verificationId,PROJECT);
  assert.equal(verification.status,'RUNNING');
  const queued=f.store.get('agent_delivery_task',accepted.id,PROJECT).remoteSubmission.prepared;
  assert.equal(queued.job.jobId,verification.id);
  await f.restart();
  f.complete(queued);
  const settling=await f.call('/agent/deliveries/'+accepted.id+'/advance',{
    expectedVersion:started.version,rehearsal:{packageId:accepted.packageId,packageDigest:accepted.packageDigest,verificationId:verification.id},
  });
  assert.equal(settling.body.stage,'AWAITING_ENGINEER_REVIEW');
  f.expire();
  const queueBefore=f.queueCounts(), lastOffset=requests.length;
  const final=await cli('v3-inspect');
  assert.equal(final.delivery.packageDigest,accepted.packageDigest);
  assert.equal(final.delivery.rehearsal.id,verification.id);
  assert.equal(final.delivery.rehearsal.status,'SUCCEEDED');
  assert.equal(final.delivery.rehearsal.settlementEvidence.trigger,'OWNER_RECONCILIATION');
  assert.equal(final.delivery.rehearsal.reservedDurationMs,verification.reservedDurationMs);
  assert.deepEqual(requests.slice(lastOffset).map(({method})=>method),['GET','GET','GET']);
  assert.equal(requests.at(-1).path,taskPath+'/delivery-requests/'+deliveryKey);
  assert.equal((await cli('v3-rehearse',confirm)).reason,'INSPECT_ORIGINAL_REHEARSAL');
  assert.equal(requests.length,lastOffset+3);
  const [saved]=JSON.parse(readFileSync(checkpoint,'utf8')).outcomes;
  assert.equal(saved.actions.delivery.key,deliveryKey);
  assert.equal(saved.actions.delivery.bill.unsettledReserveCny,64);
  assert.equal(saved.actions.rehearsal.bill.unsettledReserveCny,64);
  assert.equal(saved.actions.rehearsal.id,verification.id);
  assert.deepEqual(readFileSync(artifactPath),artifact);
  assert.equal(f.packageWrites(),1);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,1);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,1);
  assert.deepEqual(f.queueCounts(),queueBefore);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.deepEqual(requests.filter(r=>r.method==='POST').map(r=>r.path),
    ['/agent/tasks',taskPath+'/prepare-delivery','/agent/deliveries/'+accepted.id+'/advance']);
  assert.equal(existsSync(checkpoint+'.lock'),false);
});

async function measuredSpark(t,f,prepared,label,expectedStatus='SUCCEEDED',runtime=runtimeConfig({})){
  const input=JSON.parse(prepared.job.body);
  const result=await runSpark(input,{...runtime,artifactRoot:f.directory,retainArtifacts:false});
  assert.equal(result.status,expectedStatus);
  assert.equal(result.engineVersion,'3.5.9');
  assert.equal(result.mainSqlExecuted,true);
  if (input.testSql) assert.equal(result.testSqlValidation?.passed,true);
  assert.equal(result.validation?.regressions.length,5);
  assert.equal(result.validation.regressions.every(check=>check.passed===true),expectedStatus==='SUCCEEDED');
  t.diagnostic(`Local Spark ${result.engineVersion}, ${label}, five independent scenarios, ${result.durationMs} ms`);
  return result;
}

async function consumeOriginalBatch(f,cli,{taskId,releaseId,packageDigest,batchId,sequence,origin,expectedRows=baseConsumerRows,
  differentContextRows,agentConsumption=false,withAgentEvidence=false}){
  const [holdingsSpec,cashSpec]=[
    {name:'虚构持仓原批次 '+sequence,slug:'verified-holdings-'+sequence,
      fields:['client_id','holding_market_value','security_count'],timeoutMs:3000,rateLimitPerMinute:12},
    {name:'虚构现金原批次 '+sequence,slug:'verified-cash-'+sequence,
      fields:['client_id','available_cash','total_assets'],timeoutMs:3000,rateLimitPerMinute:12},
  ];
  const xapiSpec={name:'虚构资产组合原批次 '+sequence,slug:'verified-assets-'+sequence,timeoutMs:3000,rateLimitPerMinute:6,
    steps:[{alias:'holdings',dapiSlug:holdingsSpec.slug},{alias:'cash',dapiSlug:cashSpec.slug}]};
  const applicationName='原批次独立验收应用 '+sequence;
  const alignBatchClock=()=>{
    f.alignWallClock();
    if(!withAgentEvidence)return;
    const finishedAt=Date.parse(f.store.get('release_run',batchId,PROJECT).finishedAt);
    if(f.now()<finishedAt)f.later(finishedAt-f.now());
  };
  alignBatchClock();
  Object.assign(f.env,{V2_PRIVATE_DATA_SERVICES_ENABLED:'true',V2_FC_PUBLIC_WRITE_SCOPE:'SERVICE_CONSUMPTION_ONLY',
    V2_PUBLIC_SERVICE_STARTS_AT:new Date(f.now()-1000).toISOString(),V2_PUBLIC_SERVICE_EXPIRES_AT:new Date(f.now()+(withAgentEvidence?180000:60000)).toISOString(),
    V2_PUBLIC_SERVICE_PLAN:JSON.stringify({taskId,packageDigest,sourceReleaseRunId:batchId,dapis:[holdingsSpec,cashSpec],xapi:xapiSpec,applicationName})});
  await f.restart();
  const sourceFile=join(f.directory,'consumer-source-'+sequence+'.json');
  assert.equal((await cli('v3-consumption',['--batch-id',batchId,'--out-file',sourceFile])).status,'CONSUMPTION_SOURCE_READY');
  assert.equal(statSync(sourceFile).mode&0o777,0o600);
  const source=JSON.parse(readFileSync(sourceFile,'utf8'));
  assert.equal(source.releaseId,releaseId);
  assert.equal(source.sourceReleaseRunId,batchId);
  async function createService(type,body){
    const made=await f.call('/data-services/'+type,body,randomUUID());
    assert.equal(made.status,201,JSON.stringify({code:made.body.code,message:made.body.message}));
    const path='/data-services/'+type+'/'+made.body.id;
    assert.equal((await f.call(path+'/test',{})).status,200);
    const published=await f.call(path+'/publish',{configHash:made.body.currentVersion.configHash});
    assert.equal(published.status,200);
    return made.body;
  }
  const holdings=await createService('dapis',{...holdingsSpec,sourceReleaseRunId:batchId});
  const cash=await createService('dapis',{...cashSpec,sourceReleaseRunId:batchId});
  const xapi=await createService('xapis',{...xapiSpec,steps:[{alias:'holdings',dapiId:holdings.id,dapiVersionId:holdings.currentVersion.id},
    {alias:'cash',dapiId:cash.id,dapiVersionId:cash.currentVersion.id}]});
  const issuanceKey=randomUUID();
  const app=await f.call('/data-services/applications',{name:applicationName,serviceIds:[holdings.id,xapi.id]},issuanceKey);
  assert.equal(app.status,201);
  assert.equal(app.body.application.issuanceEvidence,undefined);
  let agentRequestId;
  if(agentConsumption||withAgentEvidence){
    assert.equal((await f.call('/auth/session')).body.consumptionPlan.agentConsumptionAvailable,true);
    alignBatchClock();
    const exactHistory='/data-services/task-evidence?'+new URLSearchParams({agent_task_id:taskId,package_digest:packageDigest,
      release_id:releaseId,release_batch_id:batchId});
    const initialBatch=await f.call(exactHistory);
    assert.equal(initialBatch.status,200,initialBatch.body.message);
    const {id:applicationId,name,createdAt,expiresAt,serviceIds}=app.body.application;
    assert.deepEqual(initialBatch.body.applications,[{applicationId,name,status:'ACTIVE',createdAt,expiresAt,serviceIds}]);
    assert.equal(initialBatch.body.applicationsTruncated,false);
    assert.ok(initialBatch.body.services.every(entry=>entry.call===undefined));
    if (agentConsumption) {
      f.store.update('service_app',applicationId,PROJECT,{serviceIds:[holdings.id]});
      assert.deepEqual((await f.call(exactHistory)).body.applications,[],'changed grant cannot appear as originally issued');
      f.store.update('service_app',applicationId,PROJECT,{serviceIds});
      f.env.V2_FC_PUBLIC_READ_ONLY='true';
      f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='false';
      delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
      await f.restart();
      const beforeAnyCall=await f.call(exactHistory);
      assert.equal(beforeAnyCall.status,200);
      assert.deepEqual(beforeAnyCall.body.applications,initialBatch.body.applications);
      assert.deepEqual(beforeAnyCall.body.agentConsumptionRequests,[]);
      assert.equal((await f.call('/data-services/applications/'+applicationId+'/revoke',{})).status,403);
      f.env.V2_FC_PUBLIC_READ_ONLY='false';
      f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='true';
      f.env.V2_FC_PUBLIC_WRITE_SCOPE='SERVICE_CONSUMPTION_ONLY';
      await f.restart();
    }
    const path='/data-services/agent/consumption-jobs',requestId=randomUUID(),receiptPath=path+'/'+requestId;
    const binding={sourceBinding:{taskId,releaseId,packageDigest,sourceReleaseRunId:batchId},applicationId:app.body.application.id,
      dapiVersionId:holdings.currentVersion.id,xapiVersionId:xapi.currentVersion.id};
    const wakes=f.wakes.length,calls=f.store.list('service_call',PROJECT).length,compute=f.counts();
    f.store.update('service_app',binding.applicationId,PROJECT,{customerAccess:{clientId:'CLIENT-001',maskedFields:[]}});
    assert.equal((await f.call(path,binding,requestId)).body.code,'AGENT_CONSUMPTION_GRANT_INVALID');
    assert.equal(f.wakes.length,wakes);
    assert.equal(f.store.list('service_call',PROJECT).length,calls);
    f.store.update('service_app',binding.applicationId,PROJECT,{customerAccess:undefined});
    assert.equal((await f.call(path,{...binding,dapiVersionId:cash.currentVersion.id},requestId)).status,403);
    assert.equal((await f.call(path,{...binding,sourceBinding:{...binding.sourceBinding,sourceReleaseRunId:randomUUID()}},requestId)).status,403);
    assert.equal((await f.call(path,{...binding,token:app.body.token},requestId)).status,422);
    const delegatedClient=new V2Client({baseUrl:f.base,fetchImpl:async(url,options)=>{
      const response=await f.call(new URL(url).pathname.slice('/api/v2'.length),options.body?JSON.parse(options.body):undefined,options.headers['Idempotency-Key']);
      return new Response(JSON.stringify(response.body),{status:response.status});
    }});
    const requestFile=join(f.directory,'agent-consumption.json');
    writeFileSync(requestFile,JSON.stringify(binding),{mode:0o600});
    let queued;
    f.loseWake();
    assert.equal(await runV2Cli(['agent','consume-services','--file',requestFile,'--request-id',requestId,'--confirm'],{},
      {client:delegatedClient,output:line=>{queued=JSON.parse(line);},error:line=>assert.fail(line)}),0);
    assert.equal(queued.state,'DELIVERY_UNKNOWN');
    assert.deepEqual(queued.calls,[]);
    assert.equal(f.wakes.length,wakes+1);
    assert.equal((await f.call(path,binding,randomUUID())).status,409);
    const wake=f.wakes.at(-1);
    const restore=f.replaceWake(wake,raw=>raw.replace('signature','signatureChanged'));
    assert.equal((await f.privateCall(wake)).status,401);
    restore();
    f.loseConsumption();
    assert.equal((await f.privateCall(wake)).status,500);
    const partial=await f.call(receiptPath);
    assert.equal(partial.body.state,'RESULT_UNCONFIRMED');
    assert.deepEqual(partial.body.calls.map(call=>call.type),['DAPI']);
    assert.equal(partial.body.agentInitiated,false);
    await f.restart();
    f.loseConsumption();
    assert.equal((await f.privateCall(wake)).status,500);
    await f.restart();
    const afterLostCompletion=await f.call(receiptPath);
    assert.equal(afterLostCompletion.status,200);
    assert.equal(afterLostCompletion.body.state,'COMPLETED');
    assert.deepEqual(afterLostCompletion.body.calls.map(call=>call.type),['DAPI','XAPI']);
    assert.equal(afterLostCompletion.body.calls[0].callIdDigest,partial.body.calls[0].callIdDigest);
    assert.equal((await f.privateCall(wake)).body.state,'REPLAYED');
    const completed=await f.call(receiptPath);
    assert.equal(completed.status,200,completed.body.message);
    assert.equal(completed.body.wakeId,queued.wakeId);
    assert.equal(completed.body.agentInitiated,true);
    assert.equal(completed.body.externalSystemVerified,false);
    assert.deepEqual(completed.body.calls.map(call=>[call.type,call.versionId,call.rowCount]),[
      ['DAPI',binding.dapiVersionId,expectedRows.length],['XAPI',binding.xapiVersionId,expectedRows.length]]);
    assert.ok(!JSON.stringify(completed.body).includes(app.body.token));
    assert.equal(f.store.list('service_call',PROJECT).length,calls+2);
    assert.equal(f.store.list('agent_consumption_step',PROJECT).filter(step=>step.wakeId===queued.wakeId).length,2);
    const mcp=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'service_agent_consumption_request',arguments:{requestId}}},{client:delegatedClient}));
    assert.deepEqual(mcp.result.structuredContent,completed.body);
    assert.deepEqual(f.counts(),compute);
    const evidence='/data-services/task-evidence?'+new URLSearchParams({agent_task_id:taskId,package_digest:packageDigest,release_id:releaseId,
      call_id_digest:completed.body.calls[1].callIdDigest});
    const history=(await f.call(evidence)).body.services[0];
    assert.equal(history.status,'VERIFIED',history.code);
    const attribution=history.call.attribution;
    assert.equal(attribution.channel,'SIGNED_AGENT_CONSUMPTION');
    assert.equal(attribution.delegation.requestDigest,sha256(requestId));
    if(withAgentEvidence){
      agentRequestId=requestId;
      // Advance the service's fixture clock past its existing one-minute
      // quota. The independent HTTP checks still use the normal rate limits.
      f.later(61000);
    } else {
      assert.equal((await f.call('/data-services/applications/'+binding.applicationId+'/revoke',{})).status,200);
      assert.equal((await f.privateCall(wake)).status,403);
      f.env.V2_FC_PUBLIC_READ_ONLY='true';
      f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='false';
      delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
      await f.restart();
      assert.equal((await f.call('/auth/session')).body.consumptionPlan?.agentConsumptionAvailable,undefined);
      assert.deepEqual((await f.call(receiptPath)).body,completed.body);
      assert.equal((await fetch(f.base+receiptPath)).status,401);
      const other=f.addAdmin({email:'other-agent-consumption@example.invalid',password:'SyntheticJourney!2026',displayName:'另一位虚构工程师'});
      const alternate=await f.call('/auth/login',{email:other.email,password:'SyntheticJourney!2026'});
      const otherCookie=alternate.cookies.map(cookie=>cookie.split(';',1)[0]).join('; ');
      assert.equal((await fetch(f.base+receiptPath,{headers:{cookie:otherCookie}})).status,404);
      assert.equal((await f.call(path,binding,requestId)).status,403);
      assert.equal(f.store.list('service_call',PROJECT).length,calls+2);
      return;
    }
  }
  // Store creation timestamps use wall time. The fixture's fixed invocation
  // clock must start after the application grant it is testing.
  if(!withAgentEvidence)alignBatchClock();
  const tokenFile=join(f.directory,'consumer-token-'+sequence),planFile=join(f.directory,'consumer-plan-'+sequence+'.json');
  const reportFile=join(f.directory,'consumer-report-'+sequence+'.json');
  writeFileSync(tokenFile,app.body.token,{mode:0o600});
  const describe=service=>({id:service.id,slug:service.slug,versionId:service.currentVersion.id,configHash:service.currentVersion.configHash});
  const plan={protocol:'SERVICE_CONSUMER_V2',authorized:true,testOnly:true,privateFixture:true,origin,approvedOrigin:origin,
    startedAt:new Date((withAgentEvidence?Date.now():f.now())-1000).toISOString(),deadline:new Date(f.now()+50000).toISOString(),timeoutMs:5000,maxRequests:20,
    reportFile,expectedRows,source,dapis:[{...describe(holdings),alias:'holdings',fields:holdingsSpec.fields,granted:true},
      {...describe(cash),alias:'cash',fields:cashSpec.fields,granted:false}],xapi:describe(xapi),
    ungranted:{type:'DAPI',slug:cash.slug},rateLimit:{serviceId:xapi.id,perMinute:6}};
  writeFileSync(planFile,JSON.stringify(plan),{mode:0o600});
  assert.equal((await runConsumerAcceptance({planFile,tokenFile,execute:true})).result,'PASSED');
  assert.equal((await f.call('/data-services/applications/'+app.body.application.id+'/revoke',{})).status,200);
  assert.equal((await runConsumerAcceptance({planFile,tokenFile,execute:true,phase:'revoked'})).result,'PASSED');
  const report=JSON.parse(readFileSync(reportFile,'utf8'));
  assert.equal(report.requestCount,15);
  assert.deepEqual(report.phases,{consume:'PASSED',revoked:'PASSED'});
  const dapiCall=report.requests.find(row=>row.type==='DAPI'&&row.statusCode===200);
  const xapiCall=report.requests.find(row=>row.type==='XAPI'&&row.statusCode===200);
  const flags=['--plan',planFile,'--call-id-digest',xapiCall.callIdDigest,...(agentRequestId?['--agent-request-id',agentRequestId]:[])];
  const storedCalls=f.store.list('service_call',PROJECT).length;
  const bound=await cli('v3-consumption',flags);
  assert.equal(bound.status,'CONSUMPTION_BOUND',bound.reason);
  assert.equal(bound.consumption.status,'MATCHED_ONLY');
  assert.equal(bound.consumption.dapiCallIdDigest,dapiCall.callIdDigest);
  assert.equal(bound.consumption.xapiCallIdDigest,xapiCall.callIdDigest);
  if(agentRequestId){
    assert.equal(bound.consumption.agent.requestId,agentRequestId);
    assert.equal(bound.consumption.agent.applicationId,app.body.application.id);
    assert.equal(bound.consumption.agent.batchId,batchId);
    assert.notEqual(bound.consumption.agent.xapi.callIdDigest,xapiCall.callIdDigest);
  }
  const attribution=bound.consumption.attribution;
  assert.equal(attribution.batchId,batchId);
  for (const [kind,request] of [['dapi',dapiCall],['xapi',xapiCall]]) {
    assert.equal(attribution[kind].callIdDigest,request.callIdDigest);
    assert.equal(attribution[kind].evidence.channel,'BEARER_HTTP');
    assert.equal(attribution[kind].evidence.issuanceMode,'AUTHENTICATED_SESSION');
    assert.equal(attribution[kind].evidence.issuanceRequestDigest,sha256(issuanceKey));
    assert.deepEqual(attribution[kind].evidence.serviceDesign,{kind:'UNRECORDED'});
  }
  assert.equal(bound.agentIndependentE2E,false);
  assert.equal(f.store.list('service_call',PROJECT).length,storedCalls);
  assert.ok(!JSON.stringify(bound).includes(app.body.token));
  assert.ok(!JSON.stringify(bound).includes(issuanceKey));
  const wrongToken={...report,credentialDigest:'b'.repeat(64)};
  writeFileSync(reportFile,JSON.stringify(wrongToken));
  assert.equal((await cli('v3-consumption',flags)).reason,'CALL_ATTRIBUTION_UNCONFIRMED');
  writeFileSync(reportFile,JSON.stringify(report));
  const storedXapi=f.store.list('service_call',PROJECT).find(call=>sha256(call.id)===xapiCall.callIdDigest);
  for (const patch of [{queryDigest:'c'.repeat(64)},{channel:'BEARER_PRIVATE_BRIDGE'}]) {
    f.store.update('service_call',storedXapi.id,PROJECT,{invocationEvidence:{...storedXapi.invocationEvidence,...patch}});
    assert.equal((await cli('v3-consumption',flags)).reason,'CALL_ATTRIBUTION_UNCONFIRMED');
  }
  f.store.update('service_call',storedXapi.id,PROJECT,{invocationEvidence:storedXapi.invocationEvidence});
  const missing=structuredClone(report);
  missing.requests[dapiCall.sequence-1].callIdDigest='a'.repeat(64);
  writeFileSync(reportFile,JSON.stringify(missing));
  const missingProof=await cli('v3-consumption',flags);
  assert.equal(missingProof.status,'CONSUMPTION_UNCONFIRMED');
  assert.equal(missingProof.reason,'DAPI_RECEIPT_INVALID');
  assert.equal(f.store.list('service_call',PROJECT).length,storedCalls);
  writeFileSync(reportFile,JSON.stringify(report));
  const altered=structuredClone(plan);
  if (differentContextRows) altered.expectedRows=differentContextRows;
  else altered.expectedRows[0].total_assets='1.00';
  writeFileSync(planFile,JSON.stringify(altered));
  await cli('v3-consumption',flags,1);
  writeFileSync(planFile,JSON.stringify(plan));
  return {bound,flags};
}

// Reviewed literals from the fictional source inputs, independent of output.
const baseConsumerRows=[
  {client_id:'CLIENT-001',holding_market_value:'1500.00',available_cash:'300.00',total_assets:'1800.00',security_count:2},
  {client_id:'CLIENT-002',holding_market_value:'750.00',available_cash:'200.00',total_assets:'950.00',security_count:1},
];
const cashChangeConsumerRows=[
  {client_id:'CLIENT-001',holding_market_value:'1500.00',available_cash:'800.00',total_assets:'2300.00',security_count:2},
  {client_id:'CLIENT-002',holding_market_value:'750.00',available_cash:'200.00',total_assets:'950.00',security_count:1},
];
const stockConsumerRows=[
  {client_id:'CLIENT-001',holding_market_value:'1000.00',available_cash:'300.00',total_assets:'1300.00',security_count:1},
  {client_id:'CLIENT-002',holding_market_value:'750.00',available_cash:'200.00',total_assets:'950.00',security_count:1},
];

test('owner reads exact cash-change amounts from both saved local Spark checkpoints',async t=>{
  const actual=process.env.SHUDUO_TEST_LOCAL_SPARK_DERIVED_AMOUNTS==='true';
  const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,contextualModel:true,stableOrigin:true});
  const fresh=liveLifecyclePlan(2,{contractId:currentLiveLifecycleContract.id}).selectedCases;
  async function execute(body) {
    const key=randomUUID();
    f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
    await f.restart();
    const created=await f.call('/agent/tasks',body,key);
    assert.equal(created.status,202,created.body.message);
    const path='/agent/tasks/'+created.body.id;
    async function advance(task) {
      const response=await f.call(path+'/advance',{expectedVersion:task.version});
      assert.equal(response.status,200,response.body.message);
      return response.body;
    }
    const waiting=await advance(await advance(created.body));
    assert.equal(waiting.stage,'WAITING_FOR_RUN');
    const prepared=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
    const result=actual?await measuredSpark(t,f,prepared,body.contextId):undefined;
    f.complete(prepared,result);
    const task=await advance(waiting);
    assert.equal(task.status,'SUCCEEDED');
    const {body:run,status}=await f.call('/runs/'+task.runId);
    assert.equal(status,200);
    assert.deepEqual(run.rows,result?.rows??getContext(body.contextId).expected);
    return {task,run};
  }
  const [base,cash]=fresh;
  assert.equal(base.contextId,'holdings-t1');
  assert.equal(cash.contextId,'cash-change');
  const parent=await execute({message:base.request,sql:base.seedSql,contextId:base.contextId});
  const nextWindow=Math.max(Date.now(),Date.parse(parent.task.createdAt)+1);
  f.later(nextWindow-f.now());
  f.env.V2_PUBLIC_DEVELOPMENT_STARTS_AT=new Date(nextWindow).toISOString();
  f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT=new Date(nextWindow+3600000).toISOString();
  const derivation={kind:'REGISTERED_CONTEXT_CHANGE',taskId:parent.task.id,runId:parent.run.id,
    revisionId:parent.run.revisionId,revisionHash:parent.run.revisionHash};
  const child=await execute(agentContextDerivationBody({message:cash.request,sql:parent.task.sql,contextId:cash.contextId,derivation}));
  assert.notEqual(parent.run.id,child.run.id);
  f.expire();
  await f.restart();
  const counts=f.counts();
  const {body:report,status}=await f.call('/agent/tasks/'+child.task.id+'/derivation-comparison');
  assert.equal(status,200);
  assert.equal(report.state,'MATCHED',report.reason);
  for(const [source,execution] of [[report.parent,parent],[report.child,child]]) {
    assert.equal(source.taskId,execution.task.id);
    assert.equal(source.runId,execution.run.id);
    assert.equal(source.revisionId,execution.run.revisionId);
    assert.equal(source.revisionHash,execution.run.revisionHash);
  }
  const metrics=(holding,cash,assets,count)=>({holding_market_value:holding,available_cash:cash,total_assets:assets,security_count:count});
  for(const [i,client] of baseConsumerRows.entries()) {
    const {client_id,...before}=client;
    const {client_id:newClient,...after}=cashChangeConsumerRows[i];
    assert.equal(client_id,newClient);
    assert.deepEqual(report.rows.find(row=>row.clientId===client_id),{clientId:client_id,before,after,
      delta:metrics('0.00',i===0?'500.00':'0.00',i===0?'500.00':'0.00',0)});
  }
  assert.equal(report.rows.length,2);
  assert.deepEqual(report.totals,{before:metrics('2250.00','500.00','2750.00',3),after:metrics('2250.00','1000.00','3250.00',3),
    delta:metrics('0.00','500.00','500.00',0)});
  assert.deepEqual(f.counts(),counts);
  assert.deepEqual(counts,{modelCalls:2,jobCreates:2});
  t.diagnostic(JSON.stringify({spark:actual?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_RUNNER',model:'SYNTHETIC_LOCAL_PROVIDER',httpStatus:status,...report}));
});

function fixtureSourceReview(directory) {
  const cwd=join(directory,'source-review-repo');
  mkdirSync(cwd);
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
  git('init','--quiet','-b','main');
  const save=message=>{
    writeFileSync(join(cwd,'fictional-scope.txt'),message);
    git('add','fictional-scope.txt');
    git('-c','user.name=Fictional Review','-c','user.email=review@example.invalid','-c','commit.gpgsign=false','commit','--quiet','-m',message);
    return git('rev-parse','HEAD');
  };
  const source=save('reviewed fictional source'),tree=git('rev-parse','HEAD^{tree}');
  git('update-ref','refs/remotes/origin/main',source);
  return {cwd,source,tree,unmerged:save('unmerged fictional source')};
}

test('source rebind CLI preserves a PREPARED request and rejects unreviewed, locked and submitted states', async t=>{
  const directory=mkdtempSync(join(tmpdir(),'shuduo-source-review-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const {cwd,source,tree,unmerged}=fixtureSourceReview(directory);
  const checkpoint=join(directory,'first-case.json'),reviewPath=join(directory,'source-review.json');
  prepareCloudV3Start(checkpoint,{baseUrl:'https://fictional.example/api/v2',projectId:'fictional'},'a'.repeat(40));
  const prepared=JSON.parse(readFileSync(checkpoint,'utf8'));
  prepared.historyUsage={unsettledReserveCny:64,recordedModelCalls:2};
  writeFileSync(checkpoint,JSON.stringify(prepared,null,2)+'\n');
  const original=readFileSync(checkpoint,'utf8'),key=JSON.parse(original).outcomes[0].actions.agent.key;
  const cliPath=resolve('bin/shuduo.mjs');
  const cli=(args,expected=0)=>{
    const run=spawnSync(process.execPath,[cliPath,'agent','v3-rebind-source','--checkpoint',checkpoint,...args],{cwd,encoding:'utf8',timeout:10000});
    assert.equal(run.status,expected,run.stderr);
    return expected===0?JSON.parse(run.stdout):undefined;
  };
  cli(['--source-revision',unmerged,'--out-file',reviewPath],1);
  assert.equal(existsSync(reviewPath),false);
  const review=cli(['--source-revision',source,'--out-file',reviewPath]);
  assert.equal(review.status,'SOURCE_REVIEW_EXPORTED');
  assert.equal(review.applicationTree,tree);
  const reviewBytes=readFileSync(reviewPath,'utf8');
  const digest=value=>createHash('sha256').update(value).digest('hex');
  assert.equal(review.reviewDigest,digest(reviewBytes));
  assert.equal(statSync(reviewPath).mode&0o777,0o600);
  assert.ok(!reviewBytes.includes(key));
  assert.equal(readFileSync(checkpoint,'utf8'),original);
  const flags=['--review-file',reviewPath,'--review-digest',review.reviewDigest];
  cli(['--review-file',reviewPath,'--review-digest','0'.repeat(64)],1);
  const alteredTree=JSON.stringify({...JSON.parse(reviewBytes),applicationTree:'f'.repeat(40)});
  writeFileSync(reviewPath,alteredTree);
  cli(['--review-file',reviewPath,'--review-digest',digest(alteredTree)],1);
  writeFileSync(reviewPath,reviewBytes);
  await withCloudCheckpoint(checkpoint,async()=>{
    await assert.rejects(rebindCloudV3PreparedSource(checkpoint,reviewPath,review.reviewDigest,{cwd}),/已有锁/);
  });
  assert.equal(readFileSync(checkpoint,'utf8'),original);
  const unknown=JSON.parse(original);
  unknown.outcomes[0].actions.agent.status='UNKNOWN';
  writeFileSync(checkpoint,JSON.stringify(unknown));
  cli(flags,1);
  assert.deepEqual(JSON.parse(readFileSync(checkpoint,'utf8')),unknown);
  const stale={...JSON.parse(original),historyUsage:{...prepared.historyUsage,unsettledReserveCny:0}};
  writeFileSync(checkpoint,JSON.stringify(stale));
  cli(flags,1);
  assert.deepEqual(JSON.parse(readFileSync(checkpoint,'utf8')),stale);
  writeFileSync(checkpoint,original);
  const applied=cli(flags);
  assert.equal(applied.status,'SOURCE_REBOUND');
  const reboundBytes=readFileSync(checkpoint,'utf8');
  const {reviewedSource,sourceRebinds,...preserved}=JSON.parse(reboundBytes);
  assert.equal(reviewedSource,source);
  const {reviewedSource:ignored,...originalFields}=JSON.parse(original);
  assert.deepEqual(preserved,originalFields);
  assert.equal(sourceRebinds[0].previousCheckpointDigest,digest(original));
  assert.equal(sourceRebinds[0].reviewDigest,review.reviewDigest);
  assert.equal(cli(flags).status,'SOURCE_ALREADY_REBOUND');
  assert.equal(readFileSync(checkpoint,'utf8'),reboundBytes);
  const changedAudit=JSON.parse(reboundBytes);
  changedAudit.sourceRebinds[0].applicationTree='0'.repeat(40);
  const changedBytes=JSON.stringify(changedAudit);
  writeFileSync(checkpoint,changedBytes);
  cli(flags,1);
  assert.equal(readFileSync(checkpoint,'utf8'),changedBytes);
  assert.equal(existsSync(checkpoint+'.lock'),false);
});

test('cloud v3 startup saves the original key before one POST and reconciles a lost receipt by GET',async t=>{
  const f=await fixture(t,{startupPreflight:true});
  const checkpoint=join(f.directory,'first-v3-checkpoint.json'),billPath=join(f.directory,'bill.json'),
    windowPath=join(f.directory,'opened-window.json'),applicationPath=join(f.directory,'inspected-application.json'),
    sessionFile=join(f.directory,'session.json'),reads=[];
  const source='a'.repeat(40), approvalDigest='d'.repeat(64);
  let activeSource=source,activeApprovalDigest=approvalDigest;
  const baseUrl='https://journey.example.invalid/api/v2';
  writeFileSync(sessionFile,JSON.stringify({protocol:'shuduo-invite-session/v1',apiBaseUrl:baseUrl,projectId:PROJECT,
    cookie:'shuduo_session=fictional-session-placeholder',csrfToken:'fictional-csrf-placeholder',
    expiresAt:f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT}),{mode:0o600});
  let originalKey, activeApplication, hideReceipt=false, differentActor=false, missingUsage=false, wrongEntry=false, wrongRuntimeDigest=false;
  const client=new V2Client({baseUrl,sessionFile,fetchImpl:async(url,options)=>{
    const target=new URL(url), path=target.pathname==='/v2/'?'/v2/':target.pathname.slice('/api/v2'.length)+target.search;
    reads.push({path,method:options.method});
    if(path==='/v2/'){
      assert.equal(options.method,'GET');
      assert.equal(options.headers.Cookie,undefined);
      assert.equal(options.headers.Authorization,undefined);
      return new Response(wrongEntry?fixtureFirstCloudIndex.replace('Fictional','Different'):fixtureFirstCloudIndex,
        {headers:{'content-type':'text/html; charset=utf-8'}});
    }
    if(options.method==='POST'){
      const saved=JSON.parse(readFileSync(checkpoint,'utf8'));
      assert.equal(saved.outcomes[0].actions.agent.status,'SUBMITTING');
      assert.equal(saved.outcomes[0].actions.agent.key,originalKey);
      assert.equal(options.headers['Idempotency-Key'],originalKey);
      assert.equal(saved.reviewedSource,activeSource);
      assert.equal(saved.submission.bill.unsettledReserveCny,64);
      assert.equal(saved.submission.usage.modelCalls,0);
      assert.equal(saved.submission.windowApprovalDigest,activeApprovalDigest);
      assert.deepEqual(saved.submission.application,activeApplication);
      const body=JSON.parse(options.body);
      assert.deepEqual(Object.keys(body),['message','sql','contextId']);
      assert.equal((await f.call(path,body,originalKey)).status,202);
      throw Error('SYNTHETIC_CREATE_RESPONSE_LOST');
    }
    assert.equal(options.body,undefined);
    if(hideReceipt&&path.startsWith('/agent/requests/'))return new Response('{}',{status:404});
    const response=await f.call(path);
    if(differentActor&&path==='/auth/session')response.body.user.id=randomUUID();
    if(missingUsage&&path==='/status?include=session')delete response.body.status.budget.model.recordedCalls;
    if(wrongRuntimeDigest&&path==='/status?include=session')response.body.session.developmentRequestDigest='0'.repeat(64);
    return new Response(JSON.stringify(response.body),{status:response.status});
  }});
  const cli=async(flags,expectedExit=0)=>{
    reads.length=0;
    let value;
    assert.equal(await runV2Cli(['agent','v3-start','--checkpoint',checkpoint,...flags],{},
      {client,output:line=>{value=JSON.parse(line);},error:()=>{}}),expectedExit);
    return value;
  };
  const prepared=await cli(['--source-revision',source]);
  assert.equal(prepared.status,'PREPARED');
  assert.equal(prepared.taskUrl,undefined);
  assert.equal(prepared.expectedCaseCount,20);
  assert.deepEqual(reads,[]);
  assert.equal(statSync(checkpoint).mode&0o777,0o600);
  const preparedBytes=readFileSync(checkpoint,'utf8');
  originalKey=JSON.parse(preparedBytes).outcomes[0].actions.agent.key;
  assert.ok(!JSON.stringify(prepared).includes(originalKey));
  const binding=await cli(['--window-binding']);
  const sha=value=>createHash('sha256').update(value).digest('hex');
  assert.deepEqual(reads,[]);
  assert.equal(binding.checkpointDigest,sha(preparedBytes));
  assert.equal(binding.requestKeyHash,sha(originalKey));
  assert.ok(!JSON.stringify(binding).includes(originalKey));
  writeFileSync(checkpoint,JSON.stringify({...JSON.parse(preparedBytes),sourceRebinds:[]}));
  const emptyHistory=await cli(['--window-binding']);
  assert.equal(emptyHistory.applicationTree,undefined);
  assert.equal(emptyHistory.requestKeyHash,binding.requestKeyHash);
  writeFileSync(checkpoint,preparedBytes);
  await cli(['--source-revision',source],1);
  assert.equal(readFileSync(checkpoint,'utf8'),preparedBytes);
  const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(Date.now());
  const writeBill=amount=>writeFileSync(billPath,JSON.stringify({checkedAt:new Date().toISOString(),unsettledReserveCny:64,maxIncrementCny:2,
    pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:'CNY',PretaxAmount:amount}]}}}]}),{mode:0o600});
  const startsAt=f.env.V2_PUBLIC_DEVELOPMENT_STARTS_AT, expiresAt=f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT;
  const writeInspection=(checkpoint,tree)=>{
    const inspection=fixtureFirstCloudInspection(checkpoint.sourceRevision,tree);
    writeFileSync(applicationPath,JSON.stringify(inspection),{mode:0o600});
    return {...firstCloudApplicationBinding(inspection,checkpoint),crc64:'123456789'};
  };
  const window={protocol:firstCloudWindowReceiptProtocol,checkpoint:binding,approvalDigest,startsAt,expiresAt,
    application:writeInspection(binding,'b'.repeat(40)),
    bill:{month,checkedAt:startsAt,spendCny:20,recordCount:1,pagesDigest:'e'.repeat(64),unsettledReserveCny:64,maxIncrementCny:2}};
  const writeWindow=value=>writeFileSync(windowPath,JSON.stringify(value),{mode:0o600});
  const confirmedFlags=['--window-file',windowPath,'--application-file',applicationPath,'--bill-file',billPath,'--confirm'];
  writeWindow(window);
  writeBill('134.00');
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),preparedBytes);
  assert.equal(f.store.list('agent',PROJECT).length,0);
  writeBill('20.00');
  await cli(['--bill-file',billPath,'--confirm'],1);
  assert.deepEqual(reads,[]);
  await cli(['--window-file',windowPath,'--bill-file',billPath,'--confirm'],1);
  assert.deepEqual(reads,[]);
  for(const alter of [
    v=>v.bill.unsettledReserveCny=0,v=>v.checkpoint.requestKeyHash='f'.repeat(64),v=>v.bill.spendCny=134,
    v=>v.protocol='SHUDUO_FIRST_V3_WINDOW_RECEIPT_V1',v=>delete v.application,
    v=>v.application.sha256='f'.repeat(64),v=>v.application.webIndexSha256='f'.repeat(64),v=>v.application.inspectionDigest='f'.repeat(64),
    v=>v.expiresAt=new Date(Date.now()-1).toISOString(),
  ]){
    const changed=structuredClone(window);alter(changed);writeWindow(changed);
    await cli(confirmedFlags,1);
    assert.deepEqual(reads,[]);
  }
  writeWindow({...window,expiresAt:new Date(Date.parse(expiresAt)+1).toISOString()});
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[{path:'/status?include=session',method:'GET'}]);
  writeWindow(window);
  client.projectId='different-project';
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[]);
  client.projectId=PROJECT;
  // A legacy window receipt cannot start a new cloud case on a runtime with no request binding.
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[{path:'/status?include=session',method:'GET'}]);
  assert.equal(f.store.list('agent',PROJECT).length,0);
  const expectedDigest=developmentRequestDigest(binding.requestKeyHash,binding.requestBodyHash);
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=expectedDigest;
  await f.restart();
  const admitted=await f.call('/auth/session');
  assert.equal(admitted.body.developmentRequestDigest,expectedDigest);
  const guest=await (await fetch(f.base+'/auth/session')).json();
  assert.equal(guest.developmentRequestOnly,true);
  assert.equal(Object.hasOwn(guest,'developmentRequestDigest'),false);
  const definition=liveLifecyclePlan(1,{contractId:currentLiveLifecycleContract.id}).selectedCases[0];
  const firstBody={message:definition.request,sql:definition.seedSql,contextId:definition.contextId};
  assert.equal(sha(JSON.stringify(firstBody)),binding.requestBodyHash);
  for (const [body,key] of [[{...firstBody,message:firstBody.message+' 改动'},originalKey],
    [{...firstBody,sql:'SELECT 0'},originalKey],[{...firstBody,contextId:'cash-change'},originalKey],
    [{...firstBody,background:true},originalKey],[firstBody,randomUUID()]]) {
    const denied=await f.call('/agent/tasks',body,key);
    assert.equal(denied.status,403);
    assert.equal(denied.body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
  }
  assert.equal(f.store.list('agent',PROJECT).length,0);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  wrongRuntimeDigest=true;
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[{path:'/status?include=session',method:'GET'}]);
  wrongRuntimeDigest=false;
  missingUsage=true;
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[{path:'/status?include=session',method:'GET'}]);
  assert.equal(readFileSync(checkpoint,'utf8'),preparedBytes);
  missingUsage=false;
  const reviewedSource=fixtureSourceReview(f.directory),reviewFile=join(f.directory,'source-review.json');
  const billBytes=readFileSync(billPath,'utf8');
  const exported=exportCloudV3SourceReview(checkpoint,reviewedSource.source,reviewFile,{cwd:reviewedSource.cwd});
  await rebindCloudV3PreparedSource(checkpoint,reviewFile,exported.reviewDigest,{cwd:reviewedSource.cwd});
  activeSource=reviewedSource.source;
  assert.equal(readFileSync(billPath,'utf8'),billBytes);
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[],'old window receipt cannot authorize the rebound source');
  const reboundBinding=await cli(['--window-binding']);
  assert.equal(reboundBinding.sourceRevision,activeSource);
  assert.equal(reboundBinding.applicationTree,reviewedSource.tree);
  assert.equal(reboundBinding.requestKeyHash,binding.requestKeyHash);
  assert.equal(reboundBinding.requestBodyHash,binding.requestBodyHash);
  assert.equal(reboundBinding.evaluationRunId,binding.evaluationRunId);
  assert.notEqual(reboundBinding.checkpointDigest,binding.checkpointDigest);
  activeApprovalDigest='c'.repeat(64);
  activeApplication=writeInspection(reboundBinding,reviewedSource.tree);
  const newWindow={...window,checkpoint:reboundBinding,approvalDigest:activeApprovalDigest,application:activeApplication};
  writeWindow(newWindow);
  writeFileSync(applicationPath,JSON.stringify(fixtureFirstCloudInspection(activeSource,'0'.repeat(40))));
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[],'a different Git tree cannot authorize this rebound checkpoint');
  writeInspection(reboundBinding,reviewedSource.tree);
  const reboundBytes=readFileSync(checkpoint,'utf8');
  wrongEntry=true;
  await cli(confirmedFlags,1);
  assert.deepEqual(reads,[{path:'/status?include=session',method:'GET'},{path:'/v2/',method:'GET'}]);
  assert.equal(readFileSync(checkpoint,'utf8'),reboundBytes);
  assert.equal(f.store.list('agent',PROJECT).length,0);
  wrongEntry=false;
  const unknown=await cli(confirmedFlags);
  assert.equal(unknown.reason,'RECONCILE_ORIGINAL_CREATION');
  assert.equal(unknown.taskUrl,undefined);
  assert.deepEqual(reads.map(read=>read.method),['GET','GET','POST']);
  assert.equal(f.store.list('agent',PROJECT).length,1);
  const unknownBytes=readFileSync(checkpoint,'utf8');
  assert.equal(JSON.parse(unknownBytes).outcomes[0].actions.agent.status,'UNKNOWN');
  await assert.rejects(rebindCloudV3PreparedSource(checkpoint,reviewFile,exported.reviewDigest,{cwd:reviewedSource.cwd}));
  assert.equal((await cli(confirmedFlags)).reason,'RECONCILE_ORIGINAL_CREATION');
  assert.deepEqual(reads,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),unknownBytes);

  f.expire();
  differentActor=true;
  await cli(['--reconcile'],1);
  assert.deepEqual(reads,[{path:'/auth/session',method:'GET'}]);
  differentActor=false;
  hideReceipt=true;
  assert.equal((await cli(['--reconcile'])).reason,'ORIGINAL_CREATION_UNCONFIRMED');
  const originalReads=[{path:'/auth/session',method:'GET'},{path:'/agent/requests/'+originalKey,method:'GET'}];
  assert.deepEqual(reads,originalReads);
  assert.equal(readFileSync(checkpoint,'utf8'),unknownBytes);
  hideReceipt=false;
  const recovered=await cli(['--reconcile']);
  assert.equal(recovered.status,'CREATION_CONFIRMED');
  assert.deepEqual(reads,originalReads);
  const [task]=f.store.list('agent',PROJECT);
  assert.equal(recovered.taskId,task.id);
  assert.equal(task.requestBound,true);
  assert.equal((await f.call('/agent/tasks/'+task.id)).body.requestBound,true);
  assert.equal(recovered.taskUrl,'https://journey.example.invalid/v2/?module=agent-center&task='+task.id);
  assert.equal((await cli(['--reconcile'])).taskUrl,recovered.taskUrl);
  assert.deepEqual(reads,[]);
  const state=JSON.parse(readFileSync(checkpoint,'utf8'));
  assert.equal(state.outcomes[0].actions.agent.id,task.id);
  assert.equal(state.outcomes[0].actions.agent.key,originalKey);
  assert.equal(state.reviewedSource,activeSource);
  assert.equal(state.submission.bill.unsettledReserveCny,64);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  assert.ok(!JSON.stringify(recovered).includes(originalKey));

  const evidencePath='/agent/requests/'+originalKey+'/execution-evidence';
  const inspect=async()=>{
    reads.length=0;
    let value;
    assert.equal(await runV2Cli(['agent','v3-inspect','--checkpoint',checkpoint],{},
      {client,output:line=>{value=JSON.parse(line);},error:()=>{}}),0);
    assert.deepEqual(reads,[{path:'/auth/session',method:'GET'},{path:evidencePath,method:'GET'}]);
    return value;
  };
  const confirmedBytes=readFileSync(checkpoint,'utf8');
  const queued=await inspect();
  assert.equal(queued.status,'EXECUTION_RECORDED');
  assert.equal(queued.execution.model.state,'READY');
  assert.equal(queued.execution.spark.state,'NOT_LINKED');
  f.store.update('agent',task.id,PROJECT,{status:'RUNNING',stage:'MODEL_OUTCOME_UNKNOWN',usedTokens:180,
    attempts:[{status:'MODEL_OUTCOME_UNKNOWN',model:'unconfirmed',usageEstimated:true,usage:{total_tokens:180}}]});
  const paused=await inspect();
  assert.deepEqual(paused.execution.model,{state:'OUTCOME_UNKNOWN',usage:'PENDING',attempts:1,unconfirmedAttempts:1,
    ledgerTokens:180,reportedTokens:0,reservedTokens:180,unattributedTokens:0});
  const observedBytes=readFileSync(checkpoint,'utf8');
  const observed=JSON.parse(observedBytes);
  assert.deepEqual(observed.outcomes[0].developmentObservation,{stage:'DEVELOPMENT_UNCONFIRMED',provenance:'STORED_METADATA'});
  delete observed.outcomes[0].developmentObservation;
  assert.deepEqual(observed,JSON.parse(confirmedBytes));
  await inspect();
  assert.equal(readFileSync(checkpoint,'utf8'),observedBytes);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
});

async function developWorkbenchInBackground(t,f,taskPath,created,definition,measure,reproduction,{automaticRehearsal=false}={}) {
  const before=f.counts();
  const packageCount=f.store.list('delivery_package',PROJECT).length;
  const packageWrites=f.packageWrites();
  const releaseCount=f.store.list('release',PROJECT).length;
  const originalDeliveries=()=>f.store.list('agent_delivery_task',PROJECT)
    .filter(delivery=>delivery.sourceAgentTaskId===created.id);
  let wakeIndex=f.wakes.length, failedRun, rehearsalEvent;
  assert.equal(originalDeliveries().length,0);
  const delegated=await f.call(taskPath+'/background',{expectedVersion:created.version,prepareFiles:true,maxEvents:12,
    ...(automaticRehearsal?{rehearseFiles:true}:{})});
  assert.equal(delegated.status,202,delegated.body.message);
  assert.equal(delegated.body.status,'ACTIVE');
  assert.equal(delegated.body.prepareFiles,true);
  assert.equal(Boolean(delegated.body.rehearseFiles),automaticRehearsal);
  const initialStore=f.store;
  await f.restart();
  assert.notEqual(f.store,initialStore);
  const attempts=[];
  const takeWake=()=>{
    const event=f.wakes[wakeIndex++];
    assert.ok(event,`Missing signed wake ${wakeIndex}`);
    return event;
  };
  const fire=async event=>{
    const receipt=await f.privateCall(event);
    assert.equal(receipt.status,200,receipt.body.code??receipt.body.message);
    return receipt.body;
  };
  const expectedStatuses=reproduction?['SUCCEEDED']:['VALIDATION_FAILED','SUCCEEDED'];
  const runtime=reproduction?runtimeConfig():undefined;
  for(const [index,resultStatus] of expectedStatuses.entries()){
    const attempt=index+1;
    const modelWake=takeWake();
    await fire(modelWake);
    await fire(modelWake);
    assert.equal(f.counts().modelCalls,before.modelCalls+attempt);
    await fire(takeWake());
    const waiting=f.store.get('agent',created.id,PROJECT);
    assert.equal(waiting.stage,'WAITING_FOR_RUN');
    const prepared=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
    assert.equal(prepared.job.jobId,waiting.runId);
    attempts.push({attempt,modelTrigger:'SIGNED_BACKGROUND_EVENT',spark:{runId:waiting.runId,submissionTriggers:['SIGNED_BACKGROUND_EVENT']}});
    const family=validationFamilyForContext(definition.contextId);
    f.complete(prepared,measure?await measuredSpark(t,f,prepared,`signed development attempt ${attempt}`,resultStatus,runtime):resultStatus==='VALIDATION_FAILED'?{
      status:resultStatus,engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,rows:[{wrong_metric:1}],durationMs:100,
      validation:{passed:false,issues:['虚构持仓字段不符合业务契约'],regressions:family.contextIds.map(contextId=>({contextId,passed:false}))},
    }:undefined);
    await fire(f.resultEvent(prepared.resultKey));
    const finishWake=takeWake();
    if(resultStatus==='VALIDATION_FAILED'){
      await fire(finishWake);
      failedRun=f.store.get('run',waiting.runId,PROJECT);
      assert.equal(failedRun.status,'VALIDATION_FAILED');
      assert.equal(failedRun.validation.passed,false);
      assert.equal(f.store.get('agent',created.id,PROJECT).stage,'READY_FOR_MODEL');
      assert.equal(f.store.list('delivery_package',PROJECT).length,packageCount);
      continue;
    }
    f.loseArtifact();
    assert.equal((await f.privateCall(finishWake)).status,500);
    const [pending]=originalDeliveries();
    assert.ok(pending);
    assert.equal(pending.stage,'PACKAGE_PERSISTING');
    assert.equal(pending.sourceRunId,waiting.runId);
    assert.equal(f.packageWrites(),packageWrites+1);
    const counts=f.counts();
    await f.restart();
    const restored=await fire(finishWake);
    assert.equal(restored.status,'COMPLETED');
    assert.equal(restored.preparedDelivery.deliveryId,pending.id);
    assert.equal(restored.preparedDelivery.packageId,pending.packageId);
    if(automaticRehearsal){
      rehearsalEvent=takeWake();
      const {wakeId,state,deliveryId}=restored.rehearsalDispatch;
      assert.equal(state,'QUEUED');
      assert.equal(deliveryId,pending.id);
      assert.ok(rehearsalEvent.events[0].oss.object.key.endsWith('/'+wakeId+'.json'));
      assert.equal(f.store.list('rehearsal_wake',PROJECT).length,1);
      assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
    }
    assert.equal((await fire(finishWake)).state,'INACTIVE');
    assert.deepEqual(f.counts(),counts);
    if(failedRun)assert.deepEqual(f.store.get('run',failedRun.id,PROJECT),failedRun);
  }
  const current=(await f.call(taskPath)).body, [delivery]=originalDeliveries();
  assert.equal(current.status,'SUCCEEDED');
  assert.deepEqual(current.attempts.map(({status})=>status),expectedStatuses);
  if(failedRun){
    const debug=await f.call(taskPath+'/chat-debug');
    assert.equal(debug.status,200);
    assert.deepEqual(debug.body.attempts.map(row=>[row.state,row.run?.id,row.run?.status]),[
      ['RECORDED',failedRun.id,'VALIDATION_FAILED'],['RECORDED',current.runId,'SUCCEEDED'],
    ]);
    assert.notEqual(debug.body.attempts[0].revision.hash,debug.body.attempts[1].revision.hash);
    const reads=[], readOnlyClient={request:async path=>{
      reads.push(path);
      const response=await f.call(path);assert.equal(response.status,200);return response.body;
    }};
    let cliHistory;
    assert.equal(await runV2Cli(['agent','invited-task-debug','--id',current.id],{},
      {client:readOnlyClient,output:s=>{cliHistory=JSON.parse(s);},error:s=>assert.fail(s)}),0);
    const rpc=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
      params:{name:'agent_invited_task_debug',arguments:{taskId:current.id}}},{client:readOnlyClient}));
    assert.deepEqual(cliHistory,debug.body);
    assert.deepEqual(rpc.result?.structuredContent,debug.body);
    assert.deepEqual(reads,[taskPath+'/chat-debug',taskPath+'/chat-debug']);
  }
  assert.deepEqual(f.counts(),{modelCalls:before.modelCalls+attempts.length,jobCreates:before.jobCreates+attempts.length});
  assert.equal(originalDeliveries().length,1);
  assert.equal(f.store.list('delivery_package',PROJECT).length,packageCount+1);
  assert.equal(f.store.list('release',PROJECT).length,releaseCount);
  assert.equal(delivery.stage,'PACKAGE_READY');
  const deliveryRequestId=delivery.preparationRequestId;
  const preparedFiles=await f.call(taskPath+'/delivery-requests/'+deliveryRequestId);
  assert.equal(preparedFiles.status,200,preparedFiles.body.message);
  assert.equal(preparedFiles.body.preparationEvidence.trigger,'SIGNED_BACKGROUND_EVENT');
  return {current,drivers:attempts,preparedFiles,deliveryRequestId,rehearsalEvent};
}

async function requestBoundPublicationJourney(t,{separateApproval=false,backgroundPublication=false,approveAndDispatch=false,agentConsumption=false,
  withAgentEvidence=false,backgroundDevelopment=false,automaticRehearsal=false,cashChange=false,reproduction}={}) {
  assert.ok(!automaticRehearsal||backgroundDevelopment&&backgroundPublication);
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,contextualModel:true,stableOrigin:true,
    reproduction,
    ...(backgroundDevelopment?{sqlForAttempt:(attempt,input)=>attempt===1?'SELECT 1 AS wrong_metric':referenceSqlForContext(input.context.id)}:{})});
  const measure=Boolean(reproduction)||process.env.SHUDUO_TEST_LOCAL_SPARK_WORKBENCH==='true';
  const caseLimit=cashChange?2:1;
  const plan=liveLifecyclePlan(caseLimit,{contractId:currentLiveLifecycleContract.id});
  const definition=plan.selectedCases.at(-1);
  const body={message:definition.request,sql:definition.seedSql,contextId:definition.contextId};
  const key=randomUUID();
  const checkpoint=join(f.directory,'workbench-case.json'), origin=new URL(f.base).origin, requests=[];
  const evaluationRunId=randomUUID();
  const startedAt=new Date(f.now()-1000).toISOString();
  const {user:{id:actorId}}=(await f.call('/auth/session')).body;
  const month=(await f.call('/status')).body.budget.month;
  let alter;
  const client=new V2Client({baseUrl:f.base,fetchImpl:async(url,options)=>{
    const uri=new URL(url), path=uri.pathname.slice('/api/v2'.length)+uri.search;
    requests.push([options.method,path]);
    const response=await f.call(path,options.body?JSON.parse(options.body):undefined,options.headers['Idempotency-Key']);
    alter?.(path,response.body);
    return new Response(JSON.stringify(response.body),{status:response.status});
  }});
  const cli=async(action,flags=[],expectedCode=0,checkpointFile=checkpoint)=>{
    requests.length=0;
    let value, error;
    const exit=await runV2Cli(['agent',action,'--checkpoint',checkpointFile,...flags],{},
      {client,output:line=>{value=JSON.parse(line);},error:line=>{error=line;}});
    assert.equal(exit,expectedCode,error);
    assert.ok(requests.every(([method])=>method==='GET'));
    return value;
  };
  const saved=()=>JSON.parse(readFileSync(checkpoint,'utf8'));
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
  if(backgroundDevelopment&&!reproduction)f.env.V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT='5';
  if(reproduction)f.env.V2_INVITED_HOLDINGS_SQL_STAGES='true';
  await f.restart();
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  assert.equal(created.body.requestBound,true);
  assert.equal(created.body.derivedFrom,undefined);
  if(reproduction)assert.equal(created.body.holdingsSqlProtocol,holdingsSqlStagesProtocol);
  // A local predecessor reference isolates the second case's signed journey.
  // The actual predecessor receipt handoff is exercised by the first-case tests.
  const previousCase=cashChange?{checkpointDigest:sha256('fixture holdings checkpoint'),
    completionDigest:sha256('fixture holdings completion'),approvalDigest:null,reserveCny:64}:undefined;
  writeFileSync(checkpoint,JSON.stringify({evaluationRunId,contract:plan.contract,startedAt,caseSetDigest:plan.caseSetDigest,
    caseLimit,origin,projectId:PROJECT,reviewedSource:'a'.repeat(40),previousCase,submission:{actorId,
      ...(cashChange?{submittedAt:created.body.createdAt}:{}),
      bill:{month,unsettledReserveCny:64},usage:{modelCalls:0,remoteSparkRuns:0,remoteSparkSeconds:0}},
    outcomes:[{...liveCaseCheckpoint(definition,startedAt,plan.caseSetDigest,{contractId:plan.contract.id,evaluationRunId}),
      status:'PAUSED',phase:'CODE_AND_DEBUG',taskId:created.body.id,
      actions:{agent:{key,status:'CONFIRMED',id:created.body.id,bodyHash:sha256(JSON.stringify(body))}}}]}),{mode:0o600});
  const taskPath='/agent/tasks/'+created.body.id;
  const evidencePath='/agent/requests/'+key+'/execution-evidence';
  assert.equal((await f.call(taskPath+'/advance',{
    expectedVersion:created.body.version,executionTrigger:'SIGNED_BACKGROUND_EVENT',
  })).status,422);
  const advance=async current=>{
    const response=await f.call(taskPath+'/advance',{expectedVersion:current.version});
    assert.equal(response.status,200,response.body.message);
    return response.body;
  };
  const signedDevelopment=backgroundDevelopment
    ?await developWorkbenchInBackground(t,f,taskPath,created.body,definition,measure,reproduction,{automaticRehearsal}):undefined;
  let current, drivers;
  if(signedDevelopment){
    ({current,drivers}=signedDevelopment);
  } else {
    current=await advance(await advance(created.body));
    const developmentJob=f.store.get('run',current.runId,PROJECT).remoteSubmission.prepared;
    f.complete(developmentJob,measure?await measuredSpark(t,f,developmentJob,'workbench development'):undefined);
    current=await advance(current);
    drivers=[{attempt:1,modelTrigger:'OWNER_ADVANCE',spark:{runId:current.runId,submissionTriggers:['OWNER_ADVANCE']}}];
  }
  assert.deepEqual(current.developmentDrivers,drivers);
  assert.deepEqual((await f.call(evidencePath)).body.developmentDrivers,drivers);
  const sourceView=(await f.call(taskPath+'/workflow')).body.preparationSource;
  assert.equal(sourceView.runId,current.runId);
  assert.equal(sourceView.revisionId,current.revisionId);
  const beforeFiles=f.counts();
  assert.equal((await f.call(taskPath+'/prepare-delivery',{},randomUUID())).status,422);
  assert.equal((await f.call(taskPath+'/prepare-delivery',{expectedSource:{...sourceView,revisionHash:'0'.repeat(64)}},randomUUID())).status,409);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,signedDevelopment?1:0);
  assert.deepEqual(f.counts(),beforeFiles);
  const deliveryRequestId=signedDevelopment?.deliveryRequestId??randomUUID();
  const preparedFiles=signedDevelopment?.preparedFiles??await f.call(taskPath+'/prepare-delivery',{expectedSource:sourceView},deliveryRequestId);
  assert.equal(preparedFiles.status,signedDevelopment?200:202,preparedFiles.body.message);
  assert.equal(preparedFiles.body.sourcePinned,true);
  const bundle=f.store.get('delivery_package',preparedFiles.body.packageId,PROJECT);
  assert.equal(bundle.manifest.source.runId,current.runId);
  assert.equal(bundle.manifest.source.revisionId,current.revisionId);
  assert.equal(Object.keys(bundle.files).length,8);
  if(reproduction) {
    const generation=f.store.get('revision',current.revisionId,PROJECT).holdingsSqlGeneration;
    assert.ok(generation);
    assert.deepEqual(bundle.manifest.source.holdingsCompilation,generation);
    assert.equal(bundle.files['main.sql'],compileHoldingsRows(generation.positionRowsSql,{stockOnly:false}));
  }
  assert.deepEqual(f.counts(),beforeFiles);
  assert.equal(preparedFiles.body.preparationRequestId,undefined);
  assert.deepEqual((await f.call(evidencePath)).body.originalDelivery,{id:preparedFiles.body.id,requestId:deliveryRequestId});
  assert.ok(!(await (await fetch(f.base+evidencePath)).text()).includes(deliveryRequestId));
  const unbound=readFileSync(checkpoint,'utf8');
  alter=(path,value)=>{if(path===evidencePath)value.developmentDrivers[0].spark.runId=randomUUID();};
  assert.equal((await cli('v3-inspect')).reason,'ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH');
  assert.equal(readFileSync(checkpoint,'utf8'),unbound);
  alter=undefined;
  const driverEvidence={taskId:current.id,revisionId:current.revisionId,developmentRunId:current.runId,attempts:drivers};
  const initialInspection=await cli('v3-inspect');
  assert.equal(initialInspection.delivery.status,'REQUEST_NOT_SUBMITTED');
  assert.deepEqual(initialInspection.developmentDriverEvidence,driverEvidence);
  const beforeImport=readFileSync(checkpoint,'utf8');
  assert.deepEqual(saved().outcomes[0].developmentDriverEvidence,driverEvidence);
  alter=(path,value)=>{if(path===evidencePath)value.developmentDrivers[0].modelTrigger=signedDevelopment?'OWNER_ADVANCE':'SIGNED_BACKGROUND_EVENT';};
  assert.equal((await cli('v3-inspect')).reason,'ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH');
  assert.equal(readFileSync(checkpoint,'utf8'),beforeImport);
  alter=undefined;
  assert.equal((await cli('v3-inspect',['--workbench','--delivery-request-id',randomUUID()])).reason,'WORKBENCH_DELIVERY_REQUEST_MISMATCH');
  await cli('v3-inspect',['--workbench','--delivery-request-id','../fake'],1);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeImport);
  alter=(path,value)=>{if(path===evidencePath)delete value.originalDelivery;};
  assert.equal((await cli('v3-inspect',['--workbench'])).delivery.reason,'WORKBENCH_DELIVERY_REQUEST_UNCONFIRMED');
  assert.equal((await cli('v3-inspect',['--workbench','--delivery-request-id',randomUUID()])).delivery.status,'PENDING');
  assert.equal(readFileSync(checkpoint,'utf8'),beforeImport);
  assert.equal((await cli('v3-inspect',['--workbench','--delivery-request-id',deliveryRequestId])).delivery.id,preparedFiles.body.id);
  writeFileSync(checkpoint,beforeImport);
  alter=undefined;
  const exactPackage={packageId:bundle.id,packageDigest:bundle.digest};
  const deliveryPath='/agent/deliveries/'+preparedFiles.body.id+'/advance';
  // The queue accepts the original rehearsal while its acknowledgement is lost.
  const developmentWakes=f.wakes.length;
  let rehearsalWakeId;
  if (backgroundPublication) {
    assert.equal((await f.call(taskPath+'/workflow')).body.backgroundRehearsalAvailable,true);
    const wakeCount=f.wakes.length,activity=f.counts();
    let wakeEvent;
    if(automaticRehearsal){
      wakeEvent=signedDevelopment.rehearsalEvent;
      rehearsalWakeId=preparedFiles.body.rehearsalBackground.wakeId;
      assert.equal(preparedFiles.body.rehearsalBackground.state,'QUEUED');
      assert.equal(f.store.get('rehearsal_wake',rehearsalWakeId,PROJECT).binding.backgroundGrantId,deliveryRequestId);
      assert.equal(f.store.list('release_approval',PROJECT).length,0);
    }else{
      const delegation={expectedVersion:preparedFiles.body.version,rehearsal:exactPackage,dispatchInBackground:true};
      assert.equal((await f.call(deliveryPath,{...delegation,rehearsal:{...exactPackage,verificationId:randomUUID()}})).status,422);
      assert.equal((await f.call(deliveryPath,{...delegation,rehearsal:{...exactPackage,packageDigest:'0'.repeat(64)}})).status,403);
      f.loseWake();
      let queued;
      assert.equal(await runV2Cli(['agent','advance-delivery','--id',preparedFiles.body.id,'--version',String(preparedFiles.body.version),
        '--package-id',bundle.id,'--package-digest',bundle.digest,'--confirm','--dispatch-in-background'],{},{client,
        output:line=>{queued=JSON.parse(line);},error:line=>assert.fail(line)}),0);
      rehearsalWakeId=queued.rehearsalBackground.wakeId;
      assert.equal(queued.rehearsalBackground.state,'DELIVERY_UNKNOWN');
      assert.equal((await f.call(deliveryPath,{expectedVersion:preparedFiles.body.version,rehearsal:exactPackage})).status,409);
      wakeEvent=f.wakes.at(-1);
      await f.restart();
      const replayed=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'agent_delivery_advance',
        arguments:{deliveryTaskId:preparedFiles.body.id,...delegation,confirm:true}}},{client}));
      assert.deepEqual(replayed.result.structuredContent.rehearsalBackground,{wakeId:rehearsalWakeId,state:'QUEUED'});
    }
    assert.equal(f.wakes.length,wakeCount+(automaticRehearsal?0:1));
    assert.deepEqual(f.counts(),activity);
    const restore=f.replaceWake(wakeEvent,raw=>raw.replace('signature','signatureChanged'));
    assert.equal((await f.privateCall(wakeEvent)).status,401);
    restore();
    f.lose();
    assert.equal((await f.privateCall(wakeEvent)).status,500);
    const originalBatch=f.store.get('agent_delivery_task',preparedFiles.body.id,PROJECT);
    assert.equal(originalBatch.rehearsalWakeId,rehearsalWakeId);
    const submitted=f.queueCounts();
    await f.restart();
    assert.equal((await f.privateCall(wakeEvent)).body.state,'BATCH_RESERVED');
    assert.equal((await f.privateCall(wakeEvent)).body.state,'REPLAYED');
    assert.equal(f.queueCounts().jobWriteAttempts,submitted.jobWriteAttempts);
    assert.equal(f.store.get('agent_delivery_task',preparedFiles.body.id,PROJECT).verificationId,originalBatch.verificationId);
    assert.equal(f.store.list('delivery_verification',PROJECT).length,1);
  } else {
    f.lose();
    assert.equal((await f.call(deliveryPath,{expectedVersion:preparedFiles.body.version,rehearsal:exactPackage})).status,500);
  }
  const stored=f.store.get('agent_delivery_task',preparedFiles.body.id,PROJECT);
  const {verificationId}=stored;
  assert.equal(stored.stage,'FILE_REHEARSAL_SUBMITTING');
  assert.equal(stored.remoteSubmission.submitted,false);
  assert.equal((await f.call(taskPath+'/workflow')).body.eventDrivenRehearsal,true);
  let event=f.resultEvent(stored.remoteSubmission.prepared.resultKey);
  const controls=f.queueCounts();
  assert.equal((await f.privateCall(f.resultEvent(stored.remoteSubmission.prepared.resultKey.replace(verificationId,randomUUID())))).body.state,'IGNORED_UNREGISTERED');
  assert.deepEqual(f.queueCounts(),controls);
  assert.equal((await f.privateCall(event)).status,503);
  assert.equal(f.store.get('agent_delivery_task',stored.id,PROJECT).version,stored.version);
  let workerReceipt;
  if (cashChange) {
    workerReceipt=await f.executeQueuedWorker(stored.remoteSubmission.prepared,measure || process.env.SHUDUO_TEST_LOCAL_SPARK_WORKER_REHEARSAL==='true','file-rehearsal');
    event=workerReceipt.event;
  } else {
    f.complete(stored.remoteSubmission.prepared,undefined,'0'.repeat(64));
    assert.equal((await f.privateCall(event)).body.code,'SPARK_QUEUE_RESULT_INVALID');
    assert.equal(f.store.get('agent_delivery_task',stored.id,PROJECT).version,stored.version);
    f.complete(stored.remoteSubmission.prepared,measure?await measuredSpark(t,f,stored.remoteSubmission.prepared,'workbench rehearsal'):undefined);
  }
  // The original HTTP client is gone. Reopen the persisted controller with
  // writes closed and settle solely through the original private result event.
  f.expire();
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  const originalStore=f.store;
  await f.restartWithExpiredReadiness();
  assert.notEqual(f.store,originalStore);
  const degraded=(await f.call('/status')).body;
  assert.equal(degraded.spark.healthVerified,false);
  assert.equal(degraded.agentDevelopment.eventBackgroundAvailable,false);
  const owner=f.store.get('auth_user',actorId,PROJECT);
  f.store.update('auth_user',actorId,PROJECT,{status:'DISABLED'});
  const whileDisabled=f.queueCounts();
  assert.equal((await f.privateCall(event)).body.state,'REHEARSAL_OWNER_INACTIVE');
  assert.deepEqual(f.queueCounts(),whileDisabled);
  f.store.update('auth_user',actorId,PROJECT,{status:owner.status});
  const beforeSettlement=f.queueCounts();
  const settled=await f.privateCall(event);
  assert.equal(settled.status,200,settled.body.message);
  assert.equal(settled.body.state,'REHEARSAL_SETTLED');
  const firstSettlement=f.store.get('delivery_verification',verificationId,PROJECT).settlementEvidence;
  if (workerReceipt) {
    assert.equal(firstSettlement.trigger,'SIGNED_RESULT_EVENT');
    assert.equal(firstSettlement.workerResultDigest,workerReceipt.workerResultDigest);
    assert.equal(firstSettlement.verificationId,verificationId);
  }
  const duplicate=await f.privateCall(event);
  assert.equal(duplicate.body.state,'REHEARSAL_ALREADY_SETTLED');
  assert.deepEqual(f.store.get('delivery_verification',verificationId,PROJECT).settlementEvidence,firstSettlement);
  assert.deepEqual(f.queueCounts(),{...beforeSettlement,resultReads:beforeSettlement.resultReads+1});
  assert.equal(f.store.list('delivery_verification',PROJECT).length,1);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.equal(f.wakes.length,developmentWakes+(backgroundPublication&&!automaticRehearsal?1:0));
  const readback=await f.call(taskPath+'/delivery-requests/'+deliveryRequestId);
  assert.equal(readback.body.verificationId,verificationId);
  assert.equal(readback.body.status,'SUCCEEDED');
  assert.equal(readback.body.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(readback.body.packageDigest,bundle.digest);
  assert.equal((await f.call(deliveryPath,{expectedVersion:readback.body.version,rehearsal:{...exactPackage,verificationId}})).status,403);

  delete f.env.V2_FC_PUBLIC_READ_ONLY;
  f.alignWallClock();
  Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
    V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()-1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+(cashChange?10000:600000)).toISOString(),
    V2_PUBLIC_PUBLICATION_TASK_ID:created.body.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:bundle.digest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verificationId,V2_PRIVATE_RELEASE_ENABLED:'true',
    V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-fictional-first',V2_SCHEDULER_TICK_SECRET:'fictional-first-release-authorization-1234567890'});
  await f.restart();
  const selector={sourceKind:'AGENT',sourceRunId:current.runId,packageDigest:bundle.digest,verificationId};
  const preflightPath=publicationPreflightPath(created.body.id,selector);
  const historyPath=publicationHistoryPath(created.body.id,selector);
  const rehearsalResult=f.store.get('delivery_verification',verificationId,PROJECT);
  const rehearsalQueue=f.queueCounts();
  f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:'f'.repeat(64)});
  assert.equal((await f.call(preflightPath)).status,409);
  assert.deepEqual(f.queueCounts(),rehearsalQueue);
  f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:rehearsalResult.workerResultDigest});
  const preflight=await f.call(preflightPath);
  assert.equal(preflight.status,200,preflight.body.message);
  const attestations={code:true,assertions:true,deliveryFiles:true,cloudScope:true};
  const publication=taskPath+'/publication', counts=f.counts();
  assert.equal((await f.call(publication,{...selector,attestations},randomUUID())).status,422);
  assert.equal((await f.call(publication,{...selector,attestations,reviewDigest:'0'.repeat(64)},randomUUID())).status,409);
  assert.equal(f.store.list('release',PROJECT).length,0);
  const request=cloudPublicationRequest(selector,bundle.id,attestations,preflight.body.reviewDigest);
  const reviewFile=join(f.directory,'exact-publication-review.json');
  writeFileSync(reviewFile,JSON.stringify(request.body),{mode:0o600});
  const readPublicationTool=async(name,args)=>{
    const response=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},{client}));
    assert.ok(response.result?.structuredContent,JSON.stringify(response));
    return response.result.structuredContent;
  };
  if(separateApproval&&!approveAndDispatch){
    assert.match(preflight.body.approvalRequestId,/^approval-[a-f0-9]{64}$/);
    assert.equal((await f.call(preflightPath)).body.approvalRequestId,preflight.body.approvalRequestId);
    assert.equal((await f.call(publication,{...request.body,approvalOnly:true},'invalid request')).status,422);
    const saveApproval=await f.call(publication,{...request.body,approvalOnly:true},request.idempotencyKey);
    assert.equal(saveApproval.status,202,saveApproval.body.message);
    const approved=saveApproval.body;
    assert.equal(approved.protocol,'shuduo-cloud-publication-approval/v1');
    assert.equal(approved.status,'APPROVED');
    assert.equal(approved.releaseId,undefined);
    assert.equal(approved.taskId,created.body.id);
    assert.equal(approved.packageDigest,bundle.digest);
    assert.equal(approved.sourceRunId,current.runId);
    const afterReload=await f.call(preflightPath);
    assert.equal(afterReload.status,200);
    assert.equal(afterReload.body.approvalRequestId,request.idempotencyKey);
    assert.equal(afterReload.body.reviewDigest,preflight.body.reviewDigest);
    const approvalLookup=publicationRequestReceiptPath(created.body.id,request.idempotencyKey);
    assert.deepEqual((await f.call(approvalLookup)).body,approved);
    for(const [action,flags] of [['publish',['--file',reviewFile,'--approve-only']],['publication-request',[]]]){
      let received;
      assert.equal(await runV2Cli(['agent',action,'--id',created.body.id,'--request-id',request.idempotencyKey,...flags],{},
        {client,output:line=>{received=JSON.parse(line);},error:line=>assert.fail(line)}),0);
      assert.deepEqual(received,approved);
    }
    assert.deepEqual(await readPublicationTool('agent_publication_request',{taskId:created.body.id,requestId:request.idempotencyKey}),approved);
    assert.deepEqual((await f.call(publication,{...request.body,approvalOnly:true},request.idempotencyKey)).body,approved);
    assert.equal((await f.call(publication,{...request.body,approvalOnly:true},randomUUID())).status,409);
    assert.equal((await f.call(publication,request.body,request.idempotencyKey)).status,409);
    assert.equal((await f.call(publication,{...request.body,approvalId:randomUUID()},request.idempotencyKey)).status,409);
    assert.equal(f.store.list('release_approval',PROJECT).length,1);
    assert.equal(f.store.list('release',PROJECT).length,0);
    assert.equal(f.store.list('release_run',PROJECT).length,0);
    assert.deepEqual(f.counts(),counts);
    const originalExpiry=f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT;
    f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT=new Date(Date.parse(originalExpiry)+1000).toISOString();
    await f.restart();
    const changedWindow=await f.call(preflightPath);
    assert.match(changedWindow.body.approvalRequestId,/^approval-[a-f0-9]{64}$/);
    assert.notEqual(changedWindow.body.approvalRequestId,preflight.body.approvalRequestId);
    assert.notEqual(changedWindow.body.approvalRequestId,request.idempotencyKey);
    assert.equal((await f.call(publication,{...request.body,approvalId:approved.approvalId},request.idempotencyKey)).status,409);
    assert.equal(f.store.list('release',PROJECT).length,0);
    f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT=originalExpiry;
    await f.restart();
    f.later(100);
    request.body={...request.body,approvalId:approved.approvalId};
  }
  assert.equal((await f.call(publication,{...request.body,initiatedBySession:true},request.idempotencyKey)).status,422);
  let accepted,wakeId;
  const originalPublicationPath=publicationRequestReceiptPath(created.body.id,request.idempotencyKey);
  if(backgroundPublication){
    assert.equal(preflight.body.backgroundPublicationSupported,true);
    const approvalDispatchBody={...request.body,approveAndDispatch:true};
    if(approveAndDispatch){
      assert.equal(preflight.body.approvalAndDispatchSupported,true);
      assert.equal((await f.call(publication,{...approvalDispatchBody,approvalOnly:true},request.idempotencyKey)).status,422);
      assert.equal((await f.call(publication,{...approvalDispatchBody,reviewDigest:'0'.repeat(64)},request.idempotencyKey)).status,409);
      assert.equal(f.store.list('release_approval',PROJECT).length,0);
    }
    const delegated={...request.body,dispatchInBackground:true};
    assert.equal((await f.call(publication,{...delegated,approvalId:undefined},request.idempotencyKey)).status,422);
    if(!approveAndDispatch)assert.equal((await f.call(publication,{...delegated,approvalId:randomUUID()},request.idempotencyKey)).status,409);
    const priorWakes=f.wakes.length;
    f.loseWake();
    let queued;
    const delegationFlags=approveAndDispatch?['--approve-and-dispatch']:['--approval-id',request.body.approvalId,'--dispatch-in-background'];
    assert.equal(await runV2Cli(['agent','publish','--id',created.body.id,'--request-id',request.idempotencyKey,'--file',reviewFile,
      ...delegationFlags],{},{client,output:line=>{queued=JSON.parse(line);},error:line=>assert.fail(line)}),0);
    if(approveAndDispatch) {
      request.body={...request.body,approvalId:queued.approvalId};
      f.later(100);
      const {approveAndDispatch:combinedIntent,...reviewed}=approvalDispatchBody;
      assert.equal(combinedIntent,true);
      assert.equal((await f.call(publication,{...reviewed,approvalOnly:true},request.idempotencyKey)).status,409);
      assert.equal(f.store.list('release_approval',PROJECT).length,1);
      assert.equal(f.store.list('release',PROJECT).length,0);
    }
    wakeId=queued.background?.wakeId;
    assert.ok(wakeId);
    assert.equal(queued.background.state,'DELIVERY_UNKNOWN');
    assert.equal(f.wakes.length,priorWakes+1);
    assert.equal(f.store.list('release_run',PROJECT).length,0);
    assert.deepEqual((await f.call(originalPublicationPath)).body,queued);
    assert.equal((await f.call(publication,request.body,request.idempotencyKey)).status,409);
    assert.equal(f.wakes.length,priorWakes+1);
    assert.deepEqual(f.counts(),counts);
    const event=f.wakes.at(-1);
    const restore=f.replaceWake(event,raw=>raw.replace('signature','signatureChanged'));
    assert.equal((await f.privateCall(event)).status,401);
    restore();
    const actor=f.store.get('auth_user',actorId,PROJECT);
    f.store.update('auth_user',actorId,PROJECT,{status:'DISABLED'});
    assert.equal((await f.privateCall(event)).status,403);
    f.store.update('auth_user',actorId,PROJECT,{status:actor.status});
    const originalExpiry=f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT;
    f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT=new Date(Date.parse(originalExpiry)+1000).toISOString();
    await f.restart();
    assert.equal((await f.privateCall(event)).status,403);
    assert.equal(f.store.list('release_run',PROJECT).length,0);
    f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT=originalExpiry;
    await f.restart();
    f.loseRelease();
    assert.equal((await f.privateCall(event)).status,500);
    assert.equal(f.store.list('release',PROJECT).length,1);
    assert.equal(f.store.list('release_run',PROJECT).length,2);
    const storedRelease=f.store.list('release',PROJECT)[0];
    const storedWake=f.store.get('publication_wake',wakeId,PROJECT);
    assert.equal(storedWake.state,'RELEASED');
    assert.equal(storedWake.releaseId,storedRelease.id);
    await f.restart();
    const reopened=await f.call(originalPublicationPath);
    assert.equal(reopened.status,200);
    assert.equal(reopened.body.release.id,storedRelease.id);
    assert.equal(f.store.get('publication_wake',wakeId,PROJECT).state,'RELEASED');
    assert.deepEqual((await f.privateCall(event)).body,{protocol:'shuduo-publication-wake/v1',state:'REPLAYED'});
    assert.deepEqual(f.counts(),counts);
    assert.equal(f.store.list('publication_wake',PROJECT).length,1);
    accepted=await f.call(originalPublicationPath);
    assert.equal(accepted.status,200,accepted.body.message);
    assert.deepEqual(await readPublicationTool('agent_publication_create',{taskId:created.body.id,requestId:request.idempotencyKey,
      ...(approveAndDispatch?approvalDispatchBody:delegated)}),accepted.body);
  }else{
    accepted=await f.call(publication,request.body,request.idempotencyKey);
    assert.equal(accepted.status,202,accepted.body.message);
  }
  assert.equal(accepted.body.release.sourceRunId,current.runId);
  const initialRelease=accepted.body.release;
  const initiation=initialRelease.initiationEvidence;
  assert.deepEqual(initiation,{trigger:backgroundPublication?'SIGNED_PUBLICATION_WAKE':'INVITED_SESSION_CONFIRMATION',
    originalRequestDigest:sha256(request.idempotencyKey),acceptedAt:new Date(f.now()).toISOString(),
    taskId:created.body.id,revisionId:current.revisionId,developmentRunId:current.runId,
    releaseId:initialRelease.id,approvalId:initialRelease.approvalId,packageDigest:bundle.digest,
    reviewDigest:initialRelease.reviewDigest,...(backgroundPublication?{wakeId}:{})});
  assert.ok(!JSON.stringify(initialRelease).includes(request.idempotencyKey));
  if(separateApproval){
    assert.equal(initialRelease.approvalId,request.body.approvalId);
    assert.ok(Date.parse(initiation.acceptedAt)>Date.parse(initialRelease.approvalTiming.approvedAt));
    assert.equal(f.store.get('release_approval',request.body.approvalId,PROJECT).usedByReleaseId,initialRelease.id);
    assert.deepEqual((await f.call(publication,request.body,request.idempotencyKey)).body,accepted.body);
    const replay=await readPublicationTool('agent_publication_create',{taskId:created.body.id,requestId:request.idempotencyKey,...request.body});
    assert.deepEqual(replay,accepted.body);
  }
  assert.deepEqual(accepted.body.runs.map(run=>[run.sequence,run.status,run.schedulerTriggered]),[[1,'SCHEDULED',false],[2,'SCHEDULED',false]]);
  const queueBeforeHistory=f.queueCounts();
  const savedHistory=await f.call(historyPath);
  assert.equal(savedHistory.status,200,savedHistory.body.message);
  assert.equal(savedHistory.body.readMode,'SAVED_HISTORY');
  assert.equal(savedHistory.body.release.id,accepted.body.release.id);
  assert.equal(savedHistory.body.monitoringVerified,false);
  assert.deepEqual(f.queueCounts(),queueBeforeHistory);
  const historyDownloadPath = publicationHistoryDownloadPath(created.body.id, {
    sourceKind:'AGENT', sourceRunId:current.runId, packageDigest:bundle.digest, verificationId, releaseId:initialRelease.id,
  });
  const waitingDownload = await f.call(historyDownloadPath);
  assert.equal(waitingDownload.headers.get('content-disposition'),`attachment; filename="shuduo-publication-${initialRelease.id}.json"`);
  assert.equal(waitingDownload.body.monitoringVerified,false);
  assert.deepEqual(waitingDownload.body.runs.map(run=>[run.id,run.status,run.schedulerTriggered]),
    accepted.body.runs.map(run=>[run.id,'SCHEDULED',false]));
  const deniedDownload = await fetch(f.base+historyDownloadPath);
  assert.ok([401,403].includes(deniedDownload.status));
  assert.equal(deniedDownload.headers.has('content-disposition'),false);
  assert.notEqual((await f.call(historyDownloadPath.replace(current.runId,randomUUID()))).status,200);
  assert.deepEqual(f.queueCounts(),queueBeforeHistory);
  const original=await f.call(publicationRequestReceiptPath(created.body.id,request.idempotencyKey));
  assert.deepEqual(original.body,accepted.body);
  const aliasKey=randomUUID();
  const alias=await f.call(publication,request.body,aliasKey);
  if(separateApproval)assert.equal(alias.status,404);
  else{
    assert.equal(alias.status,202);
    assert.deepEqual(alias.body.release.initiationEvidence,initiation);
  }
  assert.equal(f.store.list('release_initiation',PROJECT).length,1);
  const [storedInitiation]=f.store.list('release_initiation',PROJECT);
  f.store.update('release_initiation',storedInitiation.id,PROJECT,{requestId:aliasKey});
  assert.equal((await f.call(publicationRequestReceiptPath(created.body.id,request.idempotencyKey))).status,409);
  f.store.update('release_initiation',storedInitiation.id,PROJECT,{requestId:storedInitiation.requestId});
  assert.equal(f.store.list('release_approval',PROJECT).length,1);
  assert.deepEqual(f.counts(),counts);

  const queueBeforeImport=f.queueCounts();
  const inspected=await cli('v3-reconcile');
  assert.equal(inspected.step,'DEVELOPMENT_AND_DELIVERY');
  assert.equal(inspected.remoteReadOnly,true);
  assert.equal(inspected.delivery.id,preparedFiles.body.id);
  assert.equal(inspected.delivery.rehearsal.id,verificationId);
  assert.equal(saved().outcomes[0].actions.delivery.key,deliveryRequestId);
  assert.equal((await cli('v3-review')).status,'REVIEW_EVIDENCE_BOUND');
  const beforePublication=readFileSync(checkpoint,'utf8');
  const receiptPath=publicationRequestReceiptPath(created.body.id,request.idempotencyKey);
  alter=(path,value)=>{if(path==='/auth/session')value.user.id=randomUUID();};
  await cli('v3-reconcile',[],1);
  assert.deepEqual(requests,[['GET','/auth/session']]);
  assert.equal(readFileSync(checkpoint,'utf8'),beforePublication);
  alter=(path,value)=>{if(path===receiptPath)value.release.reviewDigest='0'.repeat(64);};
  assert.equal((await cli('v3-publish',['--reconcile','--workbench'])).reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
  assert.equal(readFileSync(checkpoint,'utf8'),beforePublication);
  alter=undefined;
  const adoptedReadback=await cli('v3-reconcile');
  assert.equal(adoptedReadback.step,'PUBLICATION');
  const {step:_step,remoteReadOnly:_readOnly,...adopted}=adoptedReadback;
  const {releaseId,batchIds}=adopted.publication;
  assert.equal(releaseId,accepted.body.release.id);
  assert.deepEqual(batchIds,accepted.body.runs.map(run=>run.id));
  assert.equal(saved().outcomes[0].actions.publication.key,request.idempotencyKey);
  assert.deepEqual(saved().outcomes[0].actions.publication.approvalTiming,accepted.body.release.approvalTiming);
  assert.deepEqual(saved().outcomes[0].actions.publication.initiationEvidence,initiation);
  assert.ok(Date.parse(accepted.body.release.approvalTiming.approvedAt)>=Date.parse(accepted.body.release.approvalTiming.readyAt));
  assert.equal(saved().submission.bill.unsettledReserveCny,64);
  const afterPublication=readFileSync(checkpoint,'utf8');
  assert.deepEqual(await cli('v3-publish',['--reconcile']),adopted);
  assert.equal(readFileSync(checkpoint,'utf8'),afterPublication);
  assert.deepEqual(f.queueCounts(),queueBeforeImport);
  assert.deepEqual(f.counts(),counts);

  function releaseTimer(mark) {
    const triggerName=f.env.V2_PRIVATE_RELEASE_TRIGGER_NAMES,timestamp=String(f.now()),nonce=mark.repeat(24);
    const signed=JSON.stringify({releaseId,triggerName,expiresAt:f.now()+300000});
    return {triggerName,triggerTime:new Date(f.now()).toISOString(),payload:JSON.stringify({
      operation:'PRIVATE_RELEASE_TIMER_V1',timestamp,nonce,body:signed,
      signature:signSchedulerTick({sharedSecret:f.env.V2_SCHEDULER_TICK_SECRET,timestamp,nonce,body:signed}),
    })};
  }
  function closePublicationWindow() {
    for(const field of ['V2_FC_PUBLIC_WRITE_SCOPE','V2_PUBLIC_PUBLICATION_STARTS_AT','V2_PUBLIC_PUBLICATION_EXPIRES_AT',
      'V2_PUBLIC_PUBLICATION_TASK_ID','V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST','V2_PUBLIC_PUBLICATION_VERIFICATION_ID',
      'V2_PRIVATE_RELEASE_ENABLED','V2_PRIVATE_RELEASE_TRIGGER_NAMES','V2_SCHEDULER_TICK_SECRET']) delete f.env[field];
    f.env.V2_FC_PUBLIC_READ_ONLY='true';
  }
  if(cashChange){
    const registered=f.store.get('release',releaseId,PROJECT);
    const previousExpiry=Date.parse(f.env.V2_PUBLIC_PUBLICATION_EXPIRES_AT);
    const oldEvent=releaseTimer('c');
    closePublicationWindow();
    f.later(previousExpiry-f.now()+1);
    await f.restart();
    assert.equal((await f.call('/auth/session')).body.readOnly,true);
    assert.equal((await f.privateCall(oldEvent)).status,401);
    const readback=await cli('v3-publish',['--reconcile']);
    assert.deepEqual(readback.publication.batchIds,batchIds);
    assert.equal(readback.publication.monitoringStatus,'PENDING');
    assert.deepEqual(f.store.get('release',releaseId,PROJECT),registered);
    assert.deepEqual(f.counts(),counts);
    // A separately granted test window uses the same frozen business scope.
    // Nothing from the first window reopens it or issues a second publication.
    Object.assign(f.env,{V2_FC_PUBLIC_READ_ONLY:'false',V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
      V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()).toISOString(),
      V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
      V2_PUBLIC_PUBLICATION_TASK_ID:created.body.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:bundle.digest,
      V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verificationId,V2_PRIVATE_RELEASE_ENABLED:'true',
      V2_PRIVATE_RELEASE_TRIGGER_NAMES:oldEvent.triggerName,V2_SCHEDULER_TICK_SECRET:'fictional-second-release-authorization-1234567890'});
    await f.restart();
    assert.equal((await f.privateCall(oldEvent)).status,401);
    assert.deepEqual(f.counts(),counts);
  }
  const measureReopenedBatches=cashChange&&process.env.SHUDUO_TEST_LOCAL_SPARK_REOPENED_CASH_BATCHES==='true';
  f.later(1000);
  for (const [index,batchId] of batchIds.entries()) {
    if (index) f.later(60001);
    const tick=releaseTimer(index?'b':'a');
    assert.equal((await f.privateCall(tick)).status,200);
    const prepared=f.store.get('release_run',batchId,PROJECT).remoteSubmission.prepared;
    if(cashChange){
      const result=await f.executeQueuedWorker(prepared,measure||measureReopenedBatches,'publication-batch-'+(index+1));
      assert.equal((await f.privateCall(result.event)).body.state,'RELEASE_BATCH_SETTLED');
      assert.equal(f.store.get('release_run',batchId,PROJECT).workerResultDigest,result.workerResultDigest);
      assert.equal((await f.privateCall(result.event)).body.state,'RELEASE_BATCH_ALREADY_SETTLED');
    }else f.complete(prepared,measure?await measuredSpark(t,f,prepared,'workbench publication '+(index+1)):undefined);
    assert.equal((await f.privateCall(tick)).body.replayed,true);
    if(cashChange && index===0){
      const beforeQueue=f.queueCounts();
      const beforeCompute=f.counts();
      const partial=await cli('v3-reconcile');
      assert.deepEqual(partial.publication.batches.map(row=>row.status),['SUCCEEDED','SCHEDULED']);
      assert.equal(partial.publication.monitoringStatus,'PENDING');
      assert.equal(partial.next,undefined);
      assert.deepEqual(saved().outcomes[0].actions.publication.monitoringObservation?.batches,
        [{id:batchIds[0],status:'SUCCEEDED'},{id:batchIds[1],status:'SCHEDULED'}]);
      const partialBytes=readFileSync(checkpoint,'utf8');
      assert.equal((await cli('v3-reconcile')).publication.monitoringStatus,'PENDING');
      alter=(path,value)=>{if(path===receiptPath)value.runs[1].id=randomUUID();};
      assert.equal((await cli('v3-reconcile')).reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
      alter=(path,value)=>{if(path===receiptPath)value.runs[0].status='SCHEDULED';};
      assert.equal((await cli('v3-reconcile')).reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
      alter=undefined;
      assert.equal(readFileSync(checkpoint,'utf8'),partialBytes);
      assert.deepEqual(f.queueCounts(),beforeQueue);
      assert.deepEqual(f.counts(),beforeCompute);
    }
  }
  if(cashChange){
    closePublicationWindow();
    await f.restart();
    assert.equal((await f.call('/auth/session')).body.readOnly,true);
    const completedHistoryQueue=f.queueCounts();
    const completedHistory=await f.call(historyPath);
    const lineageSelection={taskId:created.body.id,scope:'PRIVATE_CLOUD_TEST',releaseId};
    const traced=checkedAgentPublication(completedHistory.body,lineageSelection);
    assert.deepEqual(traced.runs.map(run=>run.fieldLineage?.runId),batchIds);
    assert.deepEqual(traced.runs[0].fieldLineage.fields.find(field=>field.target==='total_assets').sources,
      [{table:'cash',column:'available_cash'},{table:'positions',column:'market_value'}]);
    assert.ok(!JSON.stringify(completedHistory.body).includes('PRIVATE_WORKER_DEBUG'));
    const alteredLineage=structuredClone(completedHistory.body);
    alteredLineage.runs[0].fieldLineage.runId=batchIds[1];
    assert.equal(checkedAgentPublication(alteredLineage,lineageSelection).runs[0].fieldLineage,undefined);
    assert.ok(checkedAgentPublication(alteredLineage,lineageSelection).runs[1].fieldLineage);
    const target={taskId:created.body.id,releaseId,revisionId:traced.release.sourceRevisionId,
      firstBatchId:batchIds[0],secondBatchId:batchIds[1],source:{runId:traced.release.sourceRunId,
        packageDigest:bundle.digest,verificationId,reviewDigest:traced.release.reviewDigest}};
    const paths=[];
    const read=async path=>{paths.push(path);return (await f.call(path)).body;};
    assert.deepEqual(await readOpsBatchLineage(read,target,batchIds[1]),traced.runs[1].fieldLineage);
    assert.deepEqual(paths,[historyPath+'&releaseId='+releaseId]);
    await assert.rejects(readOpsBatchLineage(async()=>completedHistory.body,{...target,firstBatchId:batchIds[1],secondBatchId:batchIds[0]},batchIds[0]),/批次不一致/);
    const genericBatch=await f.call('/release/runs/'+batchIds[1]);
    assert.equal(genericBatch.status,200);
    assert.equal(genericBatch.body.columnLineage,undefined);
    assert.equal(completedHistory.status,200,completedHistory.body.message);
    assert.equal(completedHistory.body.monitoringVerified,true);
    assert.deepEqual(completedHistory.body.runs.map(run=>run.id),batchIds);
    const download = await f.call(historyDownloadPath,undefined,undefined,{nativeDownload:true});
    assert.equal(download.status,200,download.body.message);
    assert.equal(download.headers.get('cache-control'),'no-store');
    const exported = checkedAgentPublication(download.body,{...lineageSelection,requireRelease:true,
      selector:{sourceKind:'AGENT',sourceRunId:current.runId,packageDigest:bundle.digest,verificationId}});
    assert.equal(exported.readMode,'SAVED_HISTORY');
    assert.equal(exported.monitoringVerified,true);
    assert.equal(exported.release.sourceRevisionId,current.revisionId);
    assert.equal(exported.release.reviewDigest,traced.release.reviewDigest);
    assert.deepEqual(exported.runs.map(run=>[run.id,run.status,run.schedulerTriggered,run.testSqlValidation.passed]),
      batchIds.map(id=>[id,'SUCCEEDED',true,true]));
    assert.deepEqual(exported.events.filter(event=>event.type==='BATCH_SUCCEEDED').map(event=>event.releaseRunId).sort(),[...batchIds].sort());
    assert.ok(exported.runs.every(run=>!['rows','log','fieldLineage','remoteSubmission','workerResultDigest'].some(key=>key in run)));
    const savedAttachment=join(f.directory,'publication-history.json');
    const publicationCheckpoint=readFileSync(checkpoint,'utf8');
    const compareAttachment=async(value,expectedCode=0)=>{
      const bytes=JSON.stringify(value);
      writeFileSync(savedAttachment,bytes,{mode:0o600});
      const result=await cli('v3-check-monitoring-file',['--file',savedAttachment],expectedCode);
      assert.deepEqual(requests,[]);
      assert.equal(readFileSync(checkpoint,'utf8'),publicationCheckpoint);
      assert.equal(readFileSync(savedAttachment,'utf8'),bytes);
      return result;
    };
    const {consumption,...monitoringOnly}=exported;
    assert.deepEqual(consumption?.batches,batchIds.map((batchId,index)=>({batchId,sequence:index+1,status:'READ',calls:[]})));
    assert.deepEqual(await compareAttachment(monitoringOnly),{
      scope:'OFFLINE_ATTACHMENT_COMPARISON',attachmentSha256:sha256(JSON.stringify(monitoringOnly)),
      releaseStatus:'COMPLETED_CLOUD_TEST',monitoring:'MATCHED',
      batches:[1,2].map(sequence=>({sequence,status:'SUCCEEDED',schedulerTriggered:true})),
      openAlerts:0,authenticatedReadbackRequired:true,
    });
    assert.equal((await compareAttachment(traced)).monitoring,'MATCHED');
    const olderHistory = {...traced};
    delete olderHistory.monitoringVerified;
    assert.equal((await compareAttachment(olderHistory)).monitoring,'UNCONFIRMED');
    const partialHistory=structuredClone(monitoringOnly);
    partialHistory.monitoringVerified=false;
    partialHistory.release.status='ACTIVE_CLOUD_TEST';
    partialHistory.events=partialHistory.events.filter(event=>event.releaseRunId!==batchIds[1]);
    partialHistory.runs[1]=waitingDownload.body.runs[1];
    const partialComparison=await compareAttachment(partialHistory);
    assert.equal(partialComparison.monitoring,'UNCONFIRMED');
    assert.deepEqual(partialComparison.batches.map(batch=>batch.status),['SUCCEEDED','SCHEDULED']);
    for (const change of [
      receipt=>{receipt.release.sourceCodeHash='0'.repeat(64);},
      receipt=>{receipt.release.reviewDigest='1'.repeat(64);},
      receipt=>{receipt.runs[1].sequence=1;},
      receipt=>{receipt.runs[0].status='SCHEDULED';receipt.runs[0].schedulerTriggered=false;receipt.monitoringVerified=false;},
      receipt=>{receipt.events.find(event=>event.type==='BATCH_SUCCEEDED').observedAt='2000-01-01T00:00:00Z';},
      receipt=>{
        const first=receipt.events.find(event=>event.type==='BATCH_SUCCEEDED'&&event.releaseRunId===batchIds[0]);
        first.observedAt=new Date(Date.parse(receipt.runs[1].triggeredAt)+1).toISOString();
      },
      receipt=>{receipt.events.push(receipt.events.find(event=>event.type==='BATCH_SUCCEEDED'));},
      receipt=>{receipt.alerts.push({id:randomUUID(),status:'OPEN',releaseId});},
    ]) {
      const modified=structuredClone(exported);
      change(modified);
      await compareAttachment(modified,1);
    }
    assert.deepEqual(f.queueCounts(),completedHistoryQueue);
    for(const [kind,id] of [['release_approval',initialRelease.approvalId],['release',releaseId]]){
      assert.deepEqual(f.store.list(kind,PROJECT).map(item=>item.id),[id]);
    }
    assert.deepEqual(f.store.list('release_run',PROJECT).sort((a,b)=>a.sequence-b.sequence).map(row=>row.id),batchIds);
    assert.deepEqual(f.counts(),{modelCalls:counts.modelCalls,jobCreates:counts.jobCreates+2});
    delete f.env.V2_FC_PUBLIC_READ_ONLY; // The consumer below opens its own scoped window.
  }
  const beforeUsage=readFileSync(checkpoint,'utf8'), queueBeforeReadback=f.queueCounts();
  const firstResult=f.store.get('release_run',batchIds[0],PROJECT);
  const secondResult=f.store.get('release_run',batchIds[1],PROJECT);
  assert.notEqual(firstResult.workerResultDigest,secondResult.workerResultDigest);
  f.store.update('release_run',batchIds[0],PROJECT,{workerResultDigest:secondResult.workerResultDigest});
  const inconsistentMonitoring=await cli('v3-reconcile');
  assert.equal(inconsistentMonitoring.step,'PUBLICATION');
  assert.equal(inconsistentMonitoring.publication.monitoringStatus,'UNCONFIRMED');
  assert.equal(inconsistentMonitoring.next,undefined);
  assert.equal((await f.call('/releases/'+releaseId)).body.monitoringEvidence.status,'UNCONFIRMED');
  await cli('v3-consumption',['--batch-id',batchIds[0],'--out-file',join(f.directory,'wrong-worker-source.json')],1);
  assert.equal(existsSync(join(f.directory,'wrong-worker-source.json')),false);
  const pairFile=join(f.directory,'original-batch-pair.json');
  await cli('v3-consumption',['--all-batches','--out-file',pairFile],1);
  assert.equal(existsSync(pairFile),false);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeUsage);
  assert.deepEqual(f.queueCounts(),queueBeforeReadback);
  f.store.update('release_run',batchIds[0],PROJECT,{workerResultDigest:firstResult.workerResultDigest});
  alter=(path,value)=>{
    if(path==='/status'){
      // This mutation exercises the same-month usage floor, including when the
      // simulated publication timers have advanced into a new billing month.
      value.budget.month=month;
      value.budget.remoteSpark.runCount=1;
    }
  };
  assert.equal((await cli('v3-publish',['--reconcile'])).reason,'WORKBENCH_USAGE_UNCONFIRMED');
  assert.equal(readFileSync(checkpoint,'utf8'),beforeUsage);
  alter=undefined;
  const monitored=await cli('v3-reconcile');
  assert.equal(monitored.step,'PUBLICATION');
  assert.equal(monitored.publication.monitoringStatus,'VERIFIED');
  assert.deepEqual(monitored.next,{step:'CONSUMPTION',status:'HANDOFF_REQUIRED',
    reason:'ORIGINAL_CONSUMPTION_EVIDENCE_REQUIRED',pendingBatchIds:batchIds});
  assert.deepEqual(monitored.publication.monitoring.map(row=>row.batchId),batchIds);
  assert.equal(saved().outcomes[0].actions.publication.monitoringObservation,undefined);
  const scheduledBatches=[firstResult,secondResult].map(row=>({
    batchId:row.id,clockMode:'FC_TIMER',scheduledTriggerAt:row.scheduledTriggerAt,
    triggeredAt:row.triggeredAt,finishedAt:row.finishedAt,workerResultDigest:row.workerResultDigest,
  }));
  assert.deepEqual(monitored.publication.scheduledBatches,scheduledBatches);
  assert.deepEqual(saved().outcomes[0].actions.publication.scheduledBatches,scheduledBatches);
  assert.deepEqual(requests,[['GET','/auth/session'],['GET',receiptPath],['GET','/status']]);
  const afterMonitored=readFileSync(checkpoint,'utf8');
  if(cashChange){
    const paired=await cli('v3-consumption',['--all-batches','--out-file',pairFile]);
    assert.equal(paired.status,'CONSUMPTION_SOURCES_READY');
    assert.deepEqual(paired.batchIds,batchIds);
    assert.equal(requests.length,3);
    assert.ok(requests.every(([method])=>method==='GET'));
    const pair=JSON.parse(readFileSync(pairFile,'utf8'));
    assert.equal(pair.protocol,'shuduo-service-consumer-source-pair/v1');
    assert.equal(pair.releaseId,releaseId);
    assert.deepEqual(pair.sources.map(entry=>entry.sourceReleaseRunId),batchIds);
    assert.ok(pair.sources.every(entry=>entry.releaseId===releaseId&&
      entry.revisionId===current.revisionId&&entry.packageDigest===bundle.digest));
    assert.equal(statSync(pairFile).mode&0o777,0o600);
    await cli('v3-consumption',['--all-batches','--out-file',pairFile],1);
    assert.deepEqual(requests,[]);
    await cli('v3-consumption',['--all-batches','--batch-id',batchIds[0],'--out-file',join(f.directory,'ambiguous-batch-pair.json')],1);
    assert.deepEqual(requests,[]);
    assert.equal(readFileSync(checkpoint,'utf8'),afterMonitored);
  }
  const consumptionHandoff=await cli('v3-reconcile');
  assert.equal(consumptionHandoff.step,'CONSUMPTION');
  assert.equal(consumptionHandoff.status,'HANDOFF_REQUIRED');
  assert.deepEqual(consumptionHandoff.pendingBatchIds,batchIds);
  assert.deepEqual(requests,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),afterMonitored);
  alter=(path,value)=>{if(path===receiptPath)value.monitoring.scheduledBatches[0].workerResultDigest='0'.repeat(64);};
  assert.equal((await cli('v3-publish',['--reconcile'])).reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
  assert.equal(readFileSync(checkpoint,'utf8'),afterMonitored);
  alter=undefined;
  const legacyPath=join(f.directory,'legacy-monitoring-summary.json'), legacy=saved();
  delete legacy.outcomes[0].actions.publication.scheduledBatches;
  const legacyBytes=JSON.stringify(legacy);
  writeFileSync(legacyPath,legacyBytes,{mode:0o600});
  const legacyRead=await cli('v3-publish',['--reconcile'],0,legacyPath);
  assert.equal(legacyRead.publication.monitoringStatus,'VERIFIED');
  assert.equal(legacyRead.publication.scheduledBatches,undefined);
  assert.equal(readFileSync(legacyPath,'utf8'),legacyBytes);
  const usage=saved().outcomes[0].workbenchUsage;
  assert.equal(usage.modelCalls,drivers.length);
  assert.equal(usage.remoteSparkRuns,drivers.length+3);
  assert.deepEqual(monitored.workbenchUsage,usage);
  assert.deepEqual(f.queueCounts(),queueBeforeReadback);
  assert.deepEqual(f.counts(),{modelCalls:drivers.length,jobCreates:drivers.length+3});
  if(agentConsumption){
    await consumeOriginalBatch(f,cli,{taskId:created.body.id,releaseId,packageDigest:bundle.digest,batchId:batchIds[0],sequence:1,origin,agentConsumption:true});
    return;
  }
  const consumed=[];
  for (const [index,batchId] of batchIds.entries())
    consumed.push(await consumeOriginalBatch(f,cli,{taskId:created.body.id,releaseId,packageDigest:bundle.digest,
      batchId,sequence:index+1,origin,withAgentEvidence,
      ...(cashChange?{expectedRows:cashChangeConsumerRows,differentContextRows:baseConsumerRows}:{})}));
  const selection=new URLSearchParams({agent_task_id:created.body.id,package_digest:bundle.digest,release_id:releaseId});
  const sourcesPath='/data-services/sources?'+selection;
  const originalSources=await f.call(sourcesPath);
  assert.equal(originalSources.status,200);
  assert.deepEqual(originalSources.body.map(row=>row.id).sort(),[...batchIds].sort());
  const batchEvidence=id=>'/data-services/task-evidence?'+selection+'&release_batch_id='+id;
  let openBatchHistory;
  if (withAgentEvidence) {
    // The second batch window is active. Each original task/batch still returns
    // its own saved first request, including when its application was revoked.
    openBatchHistory=[];
    for (const [index,batchId] of batchIds.entries()) {
      const result=await f.call(batchEvidence(batchId));
      assert.equal(result.status,200,result.body.message);
      const proof=result.body, agent=consumed[index].bound.consumption.agent;
      assert.deepEqual(proof.agentConsumptionRequests,[{requestId:agent.requestId,
        sourceBinding:{taskId:created.body.id,packageDigest:bundle.digest,releaseId,sourceReleaseRunId:batchId},
        applicationId:agent.applicationId,dapiVersionId:agent.dapi.versionId,xapiVersionId:agent.xapi.versionId}]);
      assert.equal(proof.agentConsumptionRequestsTruncated,false);
      assert.equal(proof.applications.length,1);
      assert.equal(proof.applications[0].applicationId,agent.applicationId);
      assert.equal(proof.applications[0].status,'REVOKED');
      assert.ok(Number.isFinite(Date.parse(proof.applications[0].revokedAt)));
      assert.equal(proof.services.length,3);
      for (const v of [agent.dapi.versionId,agent.xapi.versionId]) {
        const service=proof.services.find(entry=>entry.versionId===v);
        assert.equal(service.call.applicationStatus,'REVOKED');
        assert.deepEqual(service.paginationCoverage,{applicationId:agent.applicationId,applicationStatus:'REVOKED',pageSize:1,
          totalPages:2,verifiedPages:[1,2],status:'COMPLETE'});
      }
      openBatchHistory.push(proof);
    }
    // Rechecking a page uses its own stored HTTP receipt under the same grant.
    // Changing the second page's response proof cannot be covered by the
    // signed Agent's complete single-page read or by the second batch.
    const dapi=consumed[0].bound.consumption.agent.dapi;
    const page2=f.store.list('service_call',PROJECT).find(call=>call.serviceVersionId===dapi.versionId &&
      call.invocationEvidence?.channel==='BEARER_HTTP' && call.parameters.page===2);
    f.store.update('service_call',page2.id,PROJECT,{invocationEvidence:{...page2.invocationEvidence,paginationDigest:'0'.repeat(64)}});
    const changed=await f.call(batchEvidence(batchIds[0]));
    assert.equal(changed.status,200);
    assert.deepEqual(changed.body.services.find(entry=>entry.versionId===dapi.versionId).paginationCoverage.verifiedPages,[1]);
    f.store.update('service_call',page2.id,PROJECT,{invocationEvidence:page2.invocationEvidence});
    const alternate=f.addAdmin({email:'other-batch-history@example.invalid',password:'SyntheticJourney!2026',displayName:'另一虚构工程师'});
    const login=await f.call('/auth/login',{email:alternate.email,password:'SyntheticJourney!2026'});
    const cookie=login.cookies.map(value=>value.split(';',1)[0]).join('; ');
    assert.equal((await fetch(f.base+batchEvidence(batchIds[0]),{headers:{cookie}})).status,403);
    assert.equal((await fetch(f.base+sourcesPath,{headers:{cookie}})).status,403);
    assert.equal((await f.call(batchEvidence(randomUUID()))).status,409);
  }
  const savedCalls=f.store.list('service_call',PROJECT), savedApplications=f.store.list('service_app',PROJECT);
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='false';
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  const recoveredSources=await f.call(sourcesPath);
  assert.equal(recoveredSources.status,200,recoveredSources.body.message);
  assert.deepEqual(recoveredSources.body,originalSources.body);
  assert.equal(recoveredSources.headers.get('cache-control'),'no-store');
  assert.equal((await fetch(f.base+sourcesPath)).status,401);
  const other=f.addAdmin({email:'other-closed-consumer@example.invalid',password:'SyntheticJourney!2026',displayName:'另一虚构工程师'});
  const alternate=await f.call('/auth/login',{email:other.email,password:'SyntheticJourney!2026'});
  assert.equal(alternate.status,200);
  const otherCookie=alternate.cookies.map(cookie=>cookie.split(';',1)[0]).join('; ');
  assert.equal((await fetch(f.base+sourcesPath,{headers:{cookie:otherCookie}})).status,403);
  assert.equal((await f.call('/data-services/sources')).status,422);
  assert.equal((await f.call(sourcesPath+'&release_id='+releaseId)).status,422);
  const wrongRelease=new URLSearchParams(selection);
  wrongRelease.set('release_id',randomUUID());
  assert.equal((await f.call('/data-services/sources?'+wrongRelease)).body.code,'CONSUMPTION_PUBLICATION_UNCONFIRMED');
  const recordedEvent=f.store.get('monitor_event',monitored.publication.monitoring[0].eventId,PROJECT);
  f.store.update('monitor_event',recordedEvent.id,PROJECT,{observedAt:'2000-01-01T00:00:00.000Z'});
  assert.equal((await f.call(sourcesPath)).status,409);
  const secondRun=f.store.get('release_run',batchIds[1],PROJECT);
  f.store.update('monitor_event',recordedEvent.id,PROJECT,{observedAt:new Date(Date.parse(secondRun.triggeredAt)+1).toISOString()});
  assert.equal((await f.call(sourcesPath)).status,409);
  assert.equal((await f.call(historyPath)).status,409);
  f.store.update('monitor_event',recordedEvent.id,PROJECT,{observedAt:recordedEvent.observedAt});
  assert.equal((await f.call('/data-services/dapis')).status,503);
  if(cashChange){
    const checkpointBefore=readFileSync(checkpoint,'utf8');
    const counters=f.counts(), queue=f.queueCounts();
    const download=await f.call(historyDownloadPath,undefined,undefined,{nativeDownload:true});
    assert.equal(download.status,200,download.body.message);
    assert.equal(download.headers.get('cache-control'),'no-store');
    assert.match(download.headers.get('content-disposition'),/^attachment;/);
    const observation=download.body.consumption;
    assert.equal(observation.protocol,'shuduo-publication-consumption-observation/v1');
    assert.deepEqual(observation.batches.map(batch=>batch.batchId),batchIds);
    for (const [index,batch] of observation.batches.entries()) {
      assert.equal(batch.status,'READ');
      assert.equal(batch.sequence,index+1);
      assert.deepEqual(batch.calls.map(call=>call.type).sort(),['DAPI','XAPI']);
      assert.ok(batch.calls.every(call=>call.applicationStatus==='REVOKED'&&call.paginationComplete));
      for (const call of batch.calls) {
        const key=call.type.toLowerCase(), proof=consumed[index].bound.consumption;
        assert.equal(call.sourceDigest,proof.sourceDigest);
        assert.equal(call.callIdDigest,proof[key+'CallIdDigest']);
        assert.equal(call.rowsDigest,proof[key+'RowsDigest']);
      }
    }
    const attachment=join(f.directory,'publication-and-consumption.json');
    const check=async(value,exit=0)=>{
      const bytes=JSON.stringify(value);
      writeFileSync(attachment,bytes,{mode:0o600});
      const result=await cli('v3-check-monitoring-file',['--file',attachment],exit);
      assert.deepEqual(requests,[]);
      assert.equal(readFileSync(attachment,'utf8'),bytes);
      assert.equal(readFileSync(checkpoint,'utf8'),checkpointBefore);
      return result;
    };
    const exported=JSON.stringify(download.body);
    assert.doesNotMatch(exported,/"(?:token|tokenHash|parameters|resultRows|rows|credentialProofDigest|client_id|callId)"/);
    assert.equal((await fetch(f.base+historyDownloadPath,{headers:{cookie:otherCookie}})).status,403);
    const comparison=await check(download.body);
    assert.equal(comparison.authenticatedReadbackRequired,true);
    assert.deepEqual(comparison.consumption.batches,[1,2].map(sequence=>({sequence,status:'READ',
      services:['DAPI','XAPI'].map(type=>({type,observedCalls:1,revokedCalls:1,completePaginationCalls:1,savedCall:'MATCHED'}))})));
    const wrongCall=structuredClone(download.body);
    wrongCall.consumption.batches[0].calls[0].rowsDigest='e'.repeat(64);
    const mismatch=await check(wrongCall);
    assert.equal(mismatch.consumption.batches[0].services.find(service=>service.type===wrongCall.consumption.batches[0].calls[0].type).savedCall,'NOT_OBSERVED');
    for (const mutate of [
      value=>value.consumption.batches.reverse(),
      value=>{value.consumption.batches[1].calls[0].callIdDigest=value.consumption.batches[0].calls[0].callIdDigest;},
      value=>{value.consumption.batches[0].calls[0].finishedAt='2000-01-01T00:00:00Z';},
      value=>{value.consumption.batches[0].calls[0].parameters={page:1};},
    ]) {
      const modified=structuredClone(download.body);
      mutate(modified);
      await check(modified,1);
    }
    assert.deepEqual(f.counts(),counters);
    assert.deepEqual(f.queueCounts(),queue);
    assert.deepEqual(f.store.list('service_call',PROJECT),savedCalls);
    assert.deepEqual(f.store.list('service_app',PROJECT),savedApplications);
  }
  if(withAgentEvidence){
    for (const [index,batchId] of batchIds.entries()) {
      const history=await f.call(batchEvidence(batchId));
      assert.equal(history.status,200);
      assert.deepEqual(history.body.services,openBatchHistory[index].services);
      assert.deepEqual(history.body.applications,openBatchHistory[index].applications);
      assert.deepEqual(history.body.agentConsumptionRequests,openBatchHistory[index].agentConsumptionRequests);
      assert.equal((await fetch(f.base+batchEvidence(batchId),{headers:{cookie:otherCookie}})).status,403);
    }
    const receipts=await Promise.all(consumed.map(({bound})=>f.call('/data-services/agent/consumption-jobs/'+bound.consumption.agent.requestId)));
    const links=receipts.map(({status,body},index)=>{
      assert.equal(status,200);
      assert.equal(body.sourceBinding.sourceReleaseRunId,batchIds[index]);
      const {sourceBinding,applicationId,dapiVersionId,xapiVersionId,requestId}=body;
      const href=agentConsumptionLocation(origin+'/v2/?module=services',requestId,
        {sourceBinding,applicationId,dapiVersionId,xapiVersionId}).href;
      const verified=checkedAgentConsumptionReceipt(body,requestId,agentConsumptionReceiptSelection(href));
      assert.equal(verified.state,'COMPLETED');
      assert.equal(verified.calls.length,2);
      return href;
    });
    assert.throws(()=>checkedAgentConsumptionReceipt(receipts[1].body,receipts[1].body.requestId,agentConsumptionReceiptSelection(links[0])),
      {code:'AGENT_CONSUMPTION_SCOPE_MISMATCH'});
  }
  const consumerToken=readFileSync(join(f.directory,'consumer-token-1'),'utf8');
  const closedQuery=await fetch(f.base+'/open/xapis/verified-assets-1',{headers:{authorization:'Bearer '+consumerToken}});
  assert.equal(closedQuery.status,503);
  assert.equal((await f.call('/data-services/applications',{},randomUUID())).status,403);
  assert.equal((await cli('v3-publish',['--reconcile'])).publication.monitoringStatus,'VERIFIED');
  const completionFile=join(f.directory,'workbench-completion.json');
  const completionFlags=['--first-plan',consumed[0].flags[1],'--second-plan',consumed[1].flags[1],'--out-file',completionFile];
  const beforeCompletion=readFileSync(checkpoint,'utf8');
  alter=(path,value)=>{if(path===receiptPath)delete value.release.initiationEvidence;};
  await cli('v3-complete',completionFlags,1);
  assert.equal(existsSync(completionFile),false);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  alter=(path,value)=>{if(path===receiptPath)delete value.monitoring.scheduledBatches;};
  await cli('v3-complete',completionFlags,1);
  assert.equal(existsSync(completionFile),false);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  alter=(path,value)=>{if(path==='/agent/requests/'+key)delete value.developmentDrivers;};
  await cli('v3-complete',completionFlags,1);
  assert.equal(existsSync(completionFile),false);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  alter=undefined;
  if(backgroundPublication){
    for (const key of ['rehearsalInitiationEvidence','rehearsalSettlementEvidence']) {
      alter=(path,value)=>{if(path===taskPath+'/delivery-requests/'+deliveryRequestId)delete value[key];};
      await cli('v3-complete',completionFlags,1);
      assert.equal(existsSync(completionFile),false);
      assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
    }
    alter=undefined;
  }
  if(withAgentEvidence){
    const first=consumed[0].bound.consumption,jobPath='/data-services/agent/consumption-jobs/'+first.agent.requestId;
    for(const change of [job=>{job.calls[1].callIdDigest=first.xapiCallIdDigest;},job=>{job.sourceBinding.sourceReleaseRunId=batchIds[1];}]){
      alter=(path,value)=>{if(path===jobPath)change(value);};
      await cli('v3-complete',completionFlags,1);
      assert.equal(existsSync(completionFile),false);
      assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
    }
    alter=undefined;
  }
  const completionHandoff=await cli('v3-reconcile');
  assert.equal(completionHandoff.step,'COMPLETION');
  assert.equal(completionHandoff.reason,'ORIGINAL_CONSUMPTION_REPORTS_REQUIRED');
  assert.deepEqual(requests,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  if (cashChange) {
    await cli('v3-reconcile',['--out-file',completionFile],1);
    assert.deepEqual(requests,[]);
    const partialPath=join(f.directory,'incomplete-consumption.json');
    const partial=saved();
    partial.outcomes[0].consumption[batchIds[1]]={batchId:batchIds[1]};
    const partialBytes=JSON.stringify(partial);
    writeFileSync(partialPath,partialBytes,{mode:0o600});
    const handoff=await cli('v3-reconcile',[],0,partialPath);
    assert.equal(handoff.step,'CONSUMPTION');
    assert.equal(handoff.reason,'ORIGINAL_CONSUMPTION_EVIDENCE_UNCONFIRMED');
    assert.deepEqual(handoff.unconfirmedBatchIds,[batchIds[1]]);
    assert.deepEqual(handoff.pendingBatchIds,[batchIds[1]]);
    assert.deepEqual(requests,[]);
    await cli('v3-complete',completionFlags,1,partialPath);
    assert.deepEqual(requests,[]);
    const waiting=await cli('v3-reconcile',completionFlags,0,partialPath);
    assert.equal(waiting.reason,'ORIGINAL_CONSUMPTION_EVIDENCE_UNCONFIRMED');
    assert.deepEqual(requests,[]);
    assert.equal(existsSync(completionFile),false);
    assert.equal(readFileSync(partialPath,'utf8'),partialBytes);
    assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  }
  const completion=await cli(cashChange?'v3-reconcile':'v3-complete',completionFlags);
  assert.equal(completion.scope,'LOCAL_MATCHED_ONLY');
  assert.equal(completion.independentlyVerifiedCloudCase,false);
  assert.equal(requests.length,withAgentEvidence?16:10);
  assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).publicationInitiationEvidence,initiation);
  const consumptionAttribution=consumed.map(value=>value.bound.consumption.attribution);
  assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).consumptionAttribution,consumptionAttribution);
  assert.deepEqual(f.store.list('service_call',PROJECT),savedCalls);
  assert.deepEqual(f.store.list('service_app',PROJECT),savedApplications);
  if(cashChange){
    const completionBytes=readFileSync(completionFile,'utf8');
    const receipt=JSON.parse(completionBytes);
    assert.equal(completion.step,'COMPLETION');
    assert.equal(completion.remoteReadOnly,true);
    assert.equal(completion.status,'COMPLETION_RECEIPT_SAVED');
    const recovered=await cli('v3-reconcile',completionFlags);
    assert.equal(recovered.status,'COMPLETION_RECEIPT_REUSED');
    assert.equal(recovered.verificationMode,'STORED_CHECKPOINT_AND_RECEIPT_ONLY');
    assert.equal(recovered.completionDigest,receipt.completionDigest);
    assert.deepEqual(requests,[]);
    assert.equal(readFileSync(completionFile,'utf8'),completionBytes);
    await cli('v3-reconcile',['--first-plan',consumed[1].flags[1],'--second-plan',consumed[0].flags[1],
      '--out-file',completionFile],1);
    assert.deepEqual(requests,[]);
    const {reportFile}=JSON.parse(readFileSync(consumed[0].flags[1],'utf8'));
    const reportBytes=readFileSync(reportFile,'utf8');
    try {
      writeFileSync(reportFile,JSON.stringify({...JSON.parse(reportBytes),finishedAt:'2000-01-01T00:00:00.000Z'}));
      await cli('v3-reconcile',completionFlags,1);
      assert.deepEqual(requests,[]);
    } finally { writeFileSync(reportFile,reportBytes); }
    const changedReceipt=join(f.directory,'unmatched-completion.json');
    const changedBytes=JSON.stringify({...receipt,completionDigest:'0'.repeat(64)});
    writeFileSync(changedReceipt,changedBytes,{mode:0o600});
    await cli('v3-reconcile',[...completionFlags.slice(0,-1),changedReceipt],1);
    assert.deepEqual(requests,[]);
    assert.equal(readFileSync(changedReceipt,'utf8'),changedBytes);
    assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
    const item=saved().outcomes[0];
    const phaseAttribution=cloudV3PhaseAttribution(item,{approvalTimingVerified:true,verifiedCompletionScope:receipt.scope});
    assert.equal(receipt.caseId,'v3-fresh--cash-change');
    assert.equal(item.code.contextId,'cash-change');
    assert.deepEqual(receipt.batchIds,batchIds);
    const proofs=consumed.map(value=>value.bound.consumption.agent);
    assert.deepEqual(receipt.agentConsumption,proofs);
    assert.equal(phaseAttribution.phases.authorizedConsumption,'SIGNED_AGENT_AND_INDEPENDENT_HTTP');
    assert.deepEqual(phaseAttribution.unconfirmedAutonomousStages,[]);
    assert.equal(phaseAttribution.directAutonomousEligible,false);
    assert.ok(savedApplications.every(app=>app.status==='REVOKED'));
    assert.deepEqual(f.queueCounts(),queueBeforeReadback);

    // Test the post-switch state using real version creation, tests and
    // publication in the disposable stores, outside the read-only request.
    const sourceBatch=id=>readPrivateReleaseBatch(f.store,PROJECT,id).batch;
    const manager=new DataServiceManager({store:f.store,businessStore:f.businessStore,project:PROJECT,
      scope:'PRIVATE_CLOUD_TEST',releaseRunFor:sourceBatch,verifySource:run=>sourceBatch(run.id),now:f.now});
    const [original,otherBatch]=proofs;
    const replacementDapi=manager.createDapiVersion(original.dapi.serviceId,{sourceReleaseRunId:batchIds[1]});
    assert.equal((await manager.test(original.dapi.serviceId)).test.status,'PASSED');
    assert.equal(manager.publish(original.dapi.serviceId).version.id,replacementDapi.id);
    const otherChildren=f.store.get('data_service_version',otherBatch.xapi.versionId,PROJECT).steps;
    const replacementXapi=manager.createXapiVersion(original.xapi.serviceId,{steps:otherChildren});
    assert.equal((await manager.test(original.xapi.serviceId)).test.status,'PASSED');
    assert.equal(manager.publish(original.xapi.serviceId).version.id,replacementXapi.id);
    assert.ok([original.dapi.versionId,original.xapi.versionId].every(id=>f.store.get('data_service_version',id,PROJECT).status==='RETIRED'));
    assert.ok([replacementDapi.id,replacementXapi.id].every(id=>f.store.get('data_service_version',id,PROJECT).status==='PUBLISHED'));
    const attached=await f.call(historyDownloadPath,undefined,undefined,{nativeDownload:true});
    assert.equal(attached.status,200,attached.body.message);
    assert.deepEqual(attached.body.consumption.batches.map(batch=>batch.calls.map(call=>call.versionId).sort()),
      proofs.map(proof=>[proof.dapi.versionId,proof.xapi.versionId].sort()));
    assert.ok(attached.body.consumption.batches.every(batch=>batch.calls.every(call=>call.applicationStatus==='REVOKED'&&call.paginationComplete)));
    const historicalAttachment=join(f.directory,'retired-versions-attachment.json'), bytes=JSON.stringify(attached.body);
    writeFileSync(historicalAttachment,bytes,{mode:0o600});
    const offline=await cli('v3-check-monitoring-file',['--file',historicalAttachment]);
    assert.ok(offline.consumption.batches.every(batch=>batch.services.every(service=>service.savedCall==='MATCHED')));
    assert.deepEqual(requests,[]);
    assert.equal(readFileSync(historicalAttachment,'utf8'),bytes);
    // The ordinary operation view still reports only current versions.
    const currentFirst=await f.call(batchEvidence(batchIds[0]));
    assert.equal(currentFirst.status,200);
    assert.ok(currentFirst.body.services.every(service=>![original.dapi.versionId,original.xapi.versionId].includes(service.versionId)));
    const binding={taskId:current.id,revisionId:current.revisionId,runId:current.runId,packageDigest:bundle.digest,releaseId,
      scope:'PRIVATE_CLOUD_TEST',sourceKind:'AGENT'};
    assert.equal(invitedPaginationStatus(checkedBatchConsumption(currentFirst.body,binding,batchIds[0])),'PENDING');
    const originalBatchEvidence=id=>batchEvidence(id)+'&version_history=original';
    for(const [index,batchId] of batchIds.entries()){
      const historical=await f.call(originalBatchEvidence(batchId));
      assert.equal(historical.status,200,historical.body.message);
      const proof=checkedBatchConsumption(historical.body,binding,batchId,false,true);
      assert.equal(invitedPaginationStatus(proof),'COMPLETE');
      assert.ok(proof.services.some(service=>service.versionId===proofs[index].dapi.versionId&&
        service.versionStatus===(index===0?'RETIRED':'PUBLISHED')));
      assert.ok(proof.services.some(service=>service.versionId===proofs[index].xapi.versionId&&
        service.versionStatus===(index===0?'RETIRED':'PUBLISHED')));
    }
    assert.throws(()=>checkedBatchConsumption(currentFirst.body,binding,batchIds[0],false,true),/未确认/);
    assert.equal((await f.call('/data-services/task-evidence?'+selection+'&version_history=original')).status,422);
    assert.equal((await f.call(batchEvidence(batchIds[0])+'&version_history=latest')).status,422);
    assert.equal((await fetch(f.base+originalBatchEvidence(batchIds[0]),{headers:{cookie:otherCookie}})).status,403);
    assert.equal((await fetch(f.base+historyDownloadPath,{headers:{cookie:otherCookie}})).status,403);
    const originalDapi=f.store.get('data_service_version',original.dapi.versionId,PROJECT);
    try {
      f.store.update('data_service_version',originalDapi.id,PROJECT,{timeoutMs:originalDapi.timeoutMs+1});
      const damaged=await f.call(historyDownloadPath,undefined,undefined,{nativeDownload:true});
      assert.equal(damaged.status,200,damaged.body.message);
      assert.deepEqual(damaged.body.consumption.batches[0].calls,[]);
      assert.deepEqual(damaged.body.consumption.batches[1],attached.body.consumption.batches[1]);
      const damagedPair=await f.call(originalBatchEvidence(batchIds[0]));
      assert.notEqual(invitedPaginationStatus(checkedBatchConsumption(damagedPair.body,binding,batchIds[0],false,true)),'COMPLETE');
    } finally { f.store.update('data_service_version',originalDapi.id,PROJECT,originalDapi); }
    assert.deepEqual(f.store.list('service_call',PROJECT),savedCalls);
    assert.deepEqual(f.store.list('service_app',PROJECT),savedApplications);
    assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
    assert.equal(readFileSync(completionFile,'utf8'),completionBytes);
    assert.deepEqual(f.queueCounts(),queueBeforeReadback);
    const acceptance={case:receipt.caseId,scope:receipt.scope,
      modelSource:reproduction?'ACTUAL_LOOPBACK_MODEL':'DETERMINISTIC_TEST_FIXTURE',
      automaticFileRehearsal:automaticRehearsal,
      approvedAndDispatchedOriginalVersion:approveAndDispatch,
      cloudEventTransport:'LOCAL_TEST_FIXTURE',publicationWindow:'CLOSED_AND_REOPENED_WITH_NEW_GRANT',
      completionByReconcile:true,reusedCompletionRemoteCalls:0,retiredVersionsRetainedInAttachment:true,
      publicationBatchSpark:measure||measureReopenedBatches?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_RUNNER',
      developmentSpark:measure?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_RUNNER',
      rehearsalSpark:measure||process.env.SHUDUO_TEST_LOCAL_SPARK_WORKER_REHEARSAL==='true'?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_RUNNER',
      phases:phaseAttribution.phases,verifiedCloudCases:0};
    t.diagnostic(JSON.stringify(acceptance));
    if(reproduction){
      const {outputDir}=reproduction;
      writeFileSync(join(outputDir,'acceptance.json'),JSON.stringify({
        ...acceptance,model:reproduction.model,modelCalls:usage.modelCalls,modelTokens:current.usedTokens,
        sparkRuns:usage.remoteSparkRuns,packageFiles:Object.keys(bundle.files).length,batches:batchIds.length,
        rehearsalWorkerVerified:Boolean(workerReceipt),originalServiceApplicationsRevoked:savedApplications.length,
      },null,2)+'\n',{mode:0o600,flag:'wx'});
      const snapshot=join(outputDir,'readback');
      mkdirSync(snapshot,{mode:0o700});
      await backup(f.store.db,join(snapshot,'metadata.sqlite'));
      await backup(f.businessStore.db,join(snapshot,'business.sqlite'));
      cpSync(join(f.directory,'artifacts'),join(snapshot,'artifacts'),{recursive:true});
      writeFileSync(join(snapshot,'original-publication.json'),bytes,{mode:0o600,flag:'wx'});
      writeFileSync(join(snapshot,'selection.json'),JSON.stringify({taskId:current.id,revisionId:current.revisionId,
        runId:current.runId,packageDigest:bundle.digest,verificationId,releaseId,batchIds,now:f.now()}),{mode:0o600,flag:'wx'});
    }
    return;
  }
  const run=await cli('v3-run',['--completion-file',completionFile]);
  assert.equal(run.verifiedCloudCaseCount,0);
  assert.equal(run.cases[0].status,'LOCAL_MATCHED_ONLY');
  assert.deepEqual(run.cases[0].developmentDriverEvidence,driverEvidence);
  assert.deepEqual(run.cases[0].publicationScheduleEvidence,{releaseId,packageDigest:bundle.digest,batches:scheduledBatches});
  assert.deepEqual(run.cases[0].publicationInitiationEvidence,initiation);
  assert.deepEqual(run.cases[0].consumptionAttribution,consumptionAttribution);
  assert.deepEqual(run.cases[0].phaseAttribution.phases,{
    requirements:'STRUCTURED_MODEL_RESULT',code:signedDevelopment?'SIGNED_BACKGROUND_EVENT':'OWNER_ADVANCE',
    sparkDebugging:signedDevelopment?'SIGNED_BACKGROUND_EVENT':'OWNER_ADVANCE',deliveryFiles:signedDevelopment?'SIGNED_BACKGROUND_EVENT':'ORIGIN_UNCONFIRMED',
    fileRehearsal:backgroundPublication?'SIGNED_BACKGROUND_EVENT':'ORIGIN_UNCONFIRMED',publication:initiation.trigger,schedulingAndMonitoring:'FC_TIMER_AND_SIGNED_WORKER_RESULT',
    authorizedConsumption:withAgentEvidence?'SIGNED_AGENT_AND_INDEPENDENT_HTTP':'AUTHENTICATED_HTTP_CALLER_UNCONFIRMED',
  });
  if(withAgentEvidence){
    const proofs=consumed.map(value=>value.bound.consumption.agent);
    assert.deepEqual(run.cases[0].agentConsumption,proofs);
    assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).agentConsumption,proofs);
    const wrongAgentPath=join(f.directory,'wrong-signed-agent-call.json'),wrongAgent=saved();
    wrongAgent.outcomes[0].consumption[batchIds[1]].agent.dapi.callIdDigest=proofs[0].dapi.callIdDigest;
    writeFileSync(wrongAgentPath,JSON.stringify(wrongAgent),{mode:0o600});
    await cli('v3-run',[],1,wrongAgentPath);
  }
  assert.equal(run.cases[0].phaseAttribution.approval.status,'RECORDED');
  assert.equal(run.cases[0].phaseAttribution.ownerAdvanceRecorded,!signedDevelopment);
  assert.equal(run.cases[0].phaseAttribution.intervention,'NO_RESCUE_RECORDED');
  assert.equal(run.cases[0].phaseAttribution.directAutonomousEligible,false);
  assert.equal(run.score.recordedPhaseAttributionCases,1);
  assert.equal(run.score.ownerAdvanceObserved,signedDevelopment?0:1);
  assert.equal(run.score.engineerRescueObserved,0);
  if(signedDevelopment){
    assert.deepEqual(run.cases[0].deliveryPreparationEvidence,preparedFiles.body.preparationEvidence);
    assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).deliveryPreparationEvidence,preparedFiles.body.preparationEvidence);
    assert.deepEqual(run.cases[0].phaseAttribution.unconfirmedAutonomousStages,[]);
    assert.equal(run.cases[0].phaseAttribution.approval.status,'RECORDED');
    assert.equal(f.store.list('agent',PROJECT).length,1);
    t.diagnostic(JSON.stringify({case:'fictional-holdings-t1',scope:completion.scope,modelSource:'DETERMINISTIC_TEST_FIXTURE',
      cloudEventTransport:'LOCAL_TEST_FIXTURE',spark:measure?'ACTUAL_LOCAL_SPARK':'SYNTHETIC_WORKER_RECEIPTS',
      developmentAttempts:drivers.length,firstAttempt:'VALIDATION_FAILED',approval:'REQUIRED_AND_RECORDED',
      phases:run.cases[0].phaseAttribution.phases,verifiedCloudCases:run.verifiedCloudCaseCount}));
  }
  if (backgroundPublication) {
    const {initiationEvidence:proof,settlementEvidence}=saved().outcomes[0].rehearsal;
    assert.equal(proof.wakeId,rehearsalWakeId);
    assert.equal(proof.verificationId,verificationId);
    assert.equal(proof.workerResultDigest,f.store.get('delivery_verification',verificationId,PROJECT).workerResultDigest);
    assert.deepEqual(run.cases[0].rehearsalInitiationEvidence,proof);
    assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).rehearsalInitiationEvidence,proof);
    assert.equal(settlementEvidence.trigger,'SIGNED_RESULT_EVENT');
    assert.equal(settlementEvidence.workerResultDigest,proof.workerResultDigest);
    assert.deepEqual(run.cases[0].rehearsalSettlementEvidence,settlementEvidence);
    assert.deepEqual(JSON.parse(readFileSync(completionFile,'utf8')).rehearsalSettlementEvidence,settlementEvidence);
  }
  const wrongConsumptionPath=join(f.directory,'wrong-consumption-attribution.json'),wrongConsumption=saved();
  wrongConsumption.outcomes[0].consumption[batchIds[0]].attribution.dapi.callIdDigest='a'.repeat(64);
  writeFileSync(wrongConsumptionPath,JSON.stringify(wrongConsumption),{mode:0o600});
  await cli('v3-run',[],1,wrongConsumptionPath);
  assert.equal(run.score.directAutonomousCompletionRate,null);
  assert.equal(run.score.directAutonomousSuccesses,0);
  assert.equal(run.score.directAutonomousSettledCases,0);
  assert.equal(run.score.directAutonomousTargetStatus,'INCOMPLETE');
  assert.equal(run.score.localOnlySuccesses,1);
  assert.equal(run.score.reviewedCloudCompletionRate,null);
  assert.equal(run.score.reviewedCloudTargetStatus,'INCOMPLETE');
  const nextFile=join(f.directory,'next-workbench-case.json');
  assert.equal((await cli('v3-prepare-next',['--first-checkpoint',checkpoint,'--completion-file',completionFile,
    '--source-revision','a'.repeat(40)],0,nextFile)).status,'PREPARED');
  const next=JSON.parse(readFileSync(nextFile,'utf8'));
  assert.equal(next.previousCase.reserveCny,64);
  assert.deepEqual(next.previousCase.usageFloor,usage);
  const alteredCheckpoint=join(f.directory,'wrong-development-driver.json'), altered=saved();
  altered.outcomes[0].developmentDriverEvidence.taskId=randomUUID();
  writeFileSync(alteredCheckpoint,JSON.stringify(altered),{mode:0o600});
  await cli('v3-run',[],1,alteredCheckpoint);
  const wrongSchedulePath=join(f.directory,'wrong-schedule-order.json'), wrongSchedule=saved();
  wrongSchedule.outcomes[0].actions.publication.scheduledBatches.reverse();
  writeFileSync(wrongSchedulePath,JSON.stringify(wrongSchedule),{mode:0o600});
  await cli('v3-run',[],1,wrongSchedulePath);
  assert.equal((await cli('v3-run',['--completion-file',completionFile,'--next-checkpoint',nextFile])).verifiedCloudCaseCount,0);
  assert.equal(f.store.list('release_approval',PROJECT).length,1);
  assert.equal(f.store.list('release_run',PROJECT).length,2);
  assert.deepEqual(f.queueCounts(),queueBeforeReadback);
}

test('a request-bound base task requires the exact verified version for delivery and publication',requestBoundPublicationJourney);
test('a request-bound exact approval starts no batches until the original approval launches publication',t=>
  requestBoundPublicationJourney(t,{separateApproval:true}));
test('a purpose-signed publication wake resumes the original exact approval after restart without duplicate batches',t=>
  requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true}));
test('a signed Agent delegate consumes the exact DAPI and XAPI once despite a lost result acknowledgement',t=>
  requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true,agentConsumption:true}));
test('v3 keeps separate signed and independent HTTP consumption on both original batches',t=>
  requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true,withAgentEvidence:true}));
test('one signed holdings case repairs its Spark result and reaches both consumers after reviewed publication',t=>
  requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true,approveAndDispatch:true,withAgentEvidence:true,backgroundDevelopment:true}));
test('the signed cash-change case reaches both exact consumers with its own independent cash expectations',t=>
  requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true,approveAndDispatch:true,withAgentEvidence:true,
    backgroundDevelopment:true,automaticRehearsal:true,cashChange:true}));
test('real loopback model and Spark reproduce the signed cash-change lifecycle',async t=>{
  const reproduction=holdingsLoopbackReproduction();
  if(!reproduction){t.skip('Set the protected loopback holdings model configuration to run the real-engine acceptance');return;}
  await requestBoundPublicationJourney(t,{separateApproval:true,backgroundPublication:true,approveAndDispatch:true,withAgentEvidence:true,
    backgroundDevelopment:true,automaticRehearsal:true,cashChange:true,reproduction});
});

test('a killed publication CLI recovers both original batches through signed scheduling and authorized consumption',async t=>{
  // Local HTTP, real local artifact I/O, synthetic provider and Worker receipts.
  let cashChangeAttempts=0;
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,queueTimeoutMs:30000,
    sqlForAttempt:(_attempt,input)=>input.context.id==='cash-change'&&++cashChangeAttempts===1
      ?'SELECT 1 AS wrong_metric':referenceSqlForContext(input.context.id)});
  const checkpoint=join(f.directory,'exact-delivery.json'),billPath=join(f.directory,'current-bill.json'),requests=[];
  const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(Date.now());
  const writeBill=unsettledReserveCny=>writeFileSync(billPath,JSON.stringify({checkedAt:new Date().toISOString(),unsettledReserveCny,maxIncrementCny:2,
    pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:'CNY',PretaxAmount:'20.00'}]}}}]}),{mode:0o600});
  writeBill(64);
  let savedAtDeliveryPost;
  let savedAtRehearsalPost;
  const publicationAccepted=Promise.withResolvers();
  const publicationCli=await subprocessCli(t,f,checkpoint,(request,response)=>{
    if(request.method!=='POST'||!request.path.endsWith('/publication'))return;
    publicationAccepted.resolve({request,response});
    return false;
  });
  let loseNextReceipt=false, acceptedNextTaskId;
  const client=new V2Client({baseUrl:publicationCli.base,fetchImpl:async(url,options)=>{
    const target=new URL(url), path=target.pathname.slice('/api/v2'.length)+target.search;
    if(target.pathname==='/v2/'){
      requests.push({path:'/v2/',method:options.method});
      return new Response(fixtureFirstCloudIndex,{headers:{'content-type':'text/html; charset=utf-8'}});
    }
    const body=options.body?JSON.parse(options.body):undefined, key=options.headers['Idempotency-Key'];
    requests.push({path,method:options.method});
    if(path.endsWith('/prepare-delivery')){
      const [item]=JSON.parse(readFileSync(checkpoint,'utf8')).outcomes;
      savedAtDeliveryPost={...item.actions.delivery, postedKey:key, postedBody:body};
    }
    if(path.startsWith('/agent/deliveries/')&&path.endsWith('/advance')&&body?.rehearsal&&!body.rehearsal.verificationId)
      savedAtRehearsalPost=JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.rehearsal;
    const response=await f.call(path,body,key);
    if(loseNextReceipt&&options.method==='POST'&&path==='/agent/tasks'){
      assert.equal(response.status,202);
      acceptedNextTaskId=response.body.id;
      loseNextReceipt=false;
      throw Error('SYNTHETIC_NEXT_RECEIPT_LOST');
    }
    return new Response(JSON.stringify(response.body),{status:response.status});
  }});
  const cli=async(action,flags=[],exit=0)=>{
    requests.length=0;
    let value;
    assert.equal(await runV2Cli(['agent',action,'--checkpoint',checkpoint,...flags],{},
      {client,output:line=>{value=JSON.parse(line);},error:()=>{}}),exit);
    return value;
  };
  const confirm=['--bill-file',billPath,'--confirm'];
  await cli('v3-start',['--source-revision','a'.repeat(40)]);
  await cli('v3-reconcile',['--confirm'],1);
  assert.deepEqual(requests,[]);
  const notSubmitted=await cli('v3-reconcile');
  assert.equal(notSubmitted.reason,'ORIGINAL_REQUEST_NOT_SUBMITTED');
  assert.deepEqual(requests,[]);
  const created=await cli('v3-start',confirm);
  assert.equal(created.status,'CREATION_CONFIRMED');
  const taskPath='/agent/tasks/'+created.taskId, advance=task=>f.call(taskPath+'/advance',{expectedVersion:task.version});
  let task=(await f.call(taskPath)).body;
  task=(await advance(task)).body;
  task=(await advance(task)).body;
  const prepared=f.store.get('run',task.runId,PROJECT).remoteSubmission.prepared;
  f.complete(prepared);
  task=(await advance(task)).body;
  assert.equal(task.status,'SUCCEEDED');
  const inspected=await cli('v3-inspect');
  assert.equal(inspected.status,'DEVELOPMENT_BOUND');
  const initialBytes=readFileSync(checkpoint,'utf8'), [bound]=JSON.parse(initialBytes).outcomes;
  assert.equal(task.requirements.status,'MODEL_PROPOSED');
  assert.equal(bound.code.requirementBinding.taskId,task.id);
  const source={revisionId:bound.code.revisionId,revisionHash:bound.code.revisionHash,runId:bound.code.runId,
    requirementBinding:bound.code.requirementBinding};
  const preparePath=taskPath+'/prepare-delivery';
  assert.equal((await f.call(preparePath,{expectedSource:{...source,runId:randomUUID()}},randomUUID())).status,409);
  assert.equal((await f.call(preparePath,{expectedSource:{...source,requirementBinding:{protocol:'shuduo-sql-requirements/v1',
    taskId:task.id,basisDigest:'a'.repeat(64),reportDigest:'b'.repeat(64)}}},randomUUID())).status,409);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,0);
  assert.equal(f.packageWrites(),0);
  writeBill(63);
  await cli('v3-prepare-delivery',confirm,1);
  assert.deepEqual(requests,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),initialBytes);
  writeBill(64);
  f.loseArtifact();
  const unknown=await cli('v3-prepare-delivery',confirm);
  assert.equal(unknown.reason,'INSPECT_ORIGINAL_DELIVERY');
  assert.deepEqual(requests,[{path:'/auth/session',method:'GET'},{path:preparePath,method:'POST'}]);
  assert.equal(savedAtDeliveryPost.status,'SUBMITTING');
  assert.equal(savedAtDeliveryPost.key,savedAtDeliveryPost.postedKey);
  assert.deepEqual(savedAtDeliveryPost.postedBody,{expectedSource:source});
  assert.equal(savedAtDeliveryPost.bodyHash,createHash('sha256').update(JSON.stringify(savedAtDeliveryPost.postedBody)).digest('hex'));
  assert.equal(savedAtDeliveryPost.bill.unsettledReserveCny,64);
  assert.equal((await cli('v3-prepare-delivery',confirm)).reason,'INSPECT_ORIGINAL_DELIVERY');
  assert.deepEqual(requests,[]);
  const [pending]=f.store.list('agent_delivery_task',PROJECT);
  assert.equal(pending.stage,'PACKAGE_PERSISTING');
  assert.equal(f.packageWrites(),1);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  await f.restart();
  const recovered=await cli('v3-inspect');
  assert.equal(recovered.delivery.id,pending.id);
  assert.equal(recovered.delivery.packageDigest,pending.packageDigest);
  assert.equal(recovered.delivery.version,pending.version);
  assert.equal(recovered.delivery.storagePending,true);
  assert.ok(requests.every(request=>request.method==='GET'));
  assert.equal(f.packageWrites(),1);
  const finished=(await f.call('/agent/deliveries/'+pending.id+'/advance',{expectedVersion:pending.version})).body;
  assert.equal(finished.stage,'PACKAGE_READY');
  assert.equal(finished.id,pending.id);
  assert.equal(finished.packageId,pending.packageId);
  assert.equal(finished.packageDigest,pending.packageDigest);
  const bundle=f.store.get('delivery_package',finished.packageId,PROJECT);
  assert.equal(Object.keys(bundle.files).length,8);
  assert.equal(bundle.manifest.source.revisionId,source.revisionId);
  assert.equal(bundle.manifest.source.runId,source.runId);
  assert.deepEqual(bundle.manifest.source.requirement,source.requirementBinding);
  const artifact=readFileSync(join(f.directory,'artifacts',bundle.artifact.key),'utf8');
  assert.equal(createHash('sha256').update(artifact).digest('hex'),bundle.artifact.contentHash);
  assert.deepEqual(JSON.parse(artifact).files,bundle.files);
  assert.equal(f.store.list('delivery_package',PROJECT).length,1);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  const rehearsalPath='/agent/deliveries/'+pending.id+'/advance';
  const exact={packageId:pending.packageId,packageDigest:pending.packageDigest};
  assert.equal((await f.call(rehearsalPath,{expectedVersion:finished.version,rehearsal:{...exact,packageDigest:'a'.repeat(64)}})).status,409);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  writeBill(63);
  await cli('v3-rehearse',confirm,1);
  assert.deepEqual(requests,[]);
  writeBill(64);
  f.lose();
  const started=await cli('v3-rehearse',confirm);
  assert.equal(started.reason,'INSPECT_ORIGINAL_REHEARSAL');
  assert.equal(savedAtRehearsalPost.status,'SUBMITTING');
  assert.equal(savedAtRehearsalPost.expectedVersion,finished.version);
  assert.equal(savedAtRehearsalPost.usage.remoteSparkRuns,1);
  assert.equal(savedAtRehearsalPost.bill.unsettledReserveCny,64);
  assert.equal(requests.filter(request=>request.method==='POST').length,1);
  assert.equal((await cli('v3-rehearse',confirm)).reason,'INSPECT_ORIGINAL_REHEARSAL');
  assert.deepEqual(requests,[]);
  const [verification]=f.store.list('delivery_verification',PROJECT);
  const queued=f.store.get('agent_delivery_task',pending.id,PROJECT).remoteSubmission.prepared;
  const budgetBefore=(await f.call('/status')).body.budget.remoteSpark;
  assert.equal(queued.job.jobId,verification.id);
  assert.equal(verification.reservedDurationMs,30000);
  assert.equal(budgetBefore.runCount,2);
  assert.ok(budgetBefore.seconds>=30);
  await f.restart();
  f.later(181000);
  const readsBefore=f.queueCounts();
  const unconfirmed=(await cli('v3-inspect')).delivery.rehearsal;
  assert.equal(unconfirmed.id,verification.id);
  assert.equal(unconfirmed.stage,'FILE_REHEARSAL_SUBMITTING');
  assert.equal(unconfirmed.reservedDurationMs,30000);
  assert.deepEqual(f.queueCounts(),readsBefore);
  const deliveryVersion=f.store.get('agent_delivery_task',pending.id,PROJECT).version;
  assert.equal((await f.call(rehearsalPath,{expectedVersion:deliveryVersion,rehearsal:{...exact,verificationId:randomUUID()}})).status,409);
  assert.deepEqual(f.queueCounts(),readsBefore);
  const absent=(await cli('v3-rehearse',['--settle'])).delivery.rehearsal;
  assert.deepEqual(absent,unconfirmed);
  assert.deepEqual((await f.call('/status')).body.budget.remoteSpark,budgetBefore);
  assert.deepEqual(f.queueCounts(),{...readsBefore,resultReads:readsBefore.resultReads+1});
  const measuredResult=process.env.SHUDUO_TEST_LOCAL_SPARK_REHEARSAL==='true' ? await measuredSpark(t,f,queued,'one rehearsal') : undefined;
  f.complete(queued,measuredResult);
  assert.equal((await f.call('/agent/deliveries/'+pending.id)).body.rehearsal.status,'RUNNING');
  assert.equal((await f.call(taskPath+'/workflow')).body.delivery.status,'RUNNING');
  assert.equal((await cli('v3-review')).reason,'CLOUD_REHEARSAL_PENDING');
  assert.equal(f.queueCounts().resultReads,readsBefore.resultReads+1);
  const verified=await cli('v3-rehearse',['--settle']);
  assert.equal(verified.delivery.rehearsal.id,verification.id);
  assert.equal(verified.delivery.rehearsal.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(verified.delivery.rehearsal.durationMs,measuredResult?.durationMs ?? 100);
  assert.equal(verified.delivery.packageDigest,pending.packageDigest);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,1);
  assert.equal(f.queueCounts().jobWriteAttempts,2);
  assert.equal(f.queueCounts().cancellationWrites,0);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  f.expire();
  assert.equal((await cli('v3-review')).status,'REVIEW_EVIDENCE_BOUND');
  assert.equal((await cli('v3-inspect')).delivery.rehearsal.id,verification.id);
  assert.equal((await cli('v3-inspect')).delivery.storagePending,undefined);
  assert.ok(!JSON.stringify(recovered).includes(savedAtDeliveryPost.key));

  const reviewPath=join(f.directory,'publication-review.json');
  const preflightQueue=f.queueCounts();
  const exported=await cli('v3-publication-review',['--out-file',reviewPath]);
  assert.equal(exported.status,'REVIEW_FILE_READY');
  assert.equal(exported.approvalRecorded,false);
  assert.equal(exported.schedulerAvailable,false);
  assert.ok(requests.every(request=>request.method==='GET'));
  assert.equal(statSync(reviewPath).mode&0o777,0o600);
  const draft=JSON.parse(readFileSync(reviewPath,'utf8'));
  assert.deepEqual(draft.package.files,bundle.files);
  assert.equal(draft.basis.evidence.delivery.verificationId,verification.id);
  assert.ok(Object.values(draft.attestations).every(value=>value===false));
  assert.deepEqual(f.queueCounts(),preflightQueue);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  const selector={sourceKind:'AGENT',sourceRunId:source.runId,packageDigest:pending.packageDigest,verificationId:verification.id};
  const proofPath=publicationPreflightPath(task.id,selector);
  const previewReply=await f.call(proofPath);
  assert.equal(previewReply.status,200);assert.equal(previewReply.body.schedulerAvailable,false);
  const previewWorkflow=await checkedAgentWorkflow((await f.call(taskPath+'/workflow')).body,
    {taskId:task.id,contextId:task.contextId,revisionId:source.revisionId,runId:source.runId,manual:false});
  const preview=await checkedCloudPublicationPreflight(previewReply.body,previewWorkflow,'preview');
  assert.equal(preview.reviewDigest,draft.reviewDigest);assert.equal(preview.plannedBatchCount,2);
  assert.equal(Object.hasOwn(preview,'approvalRequestId'),false);
  await assert.rejects(checkedCloudPublicationPreflight(previewReply.body,previewWorkflow));
  for(const field of ['packageDigest','verificationId']){
    const changed=structuredClone(previewReply.body);
    changed.basis.evidence.delivery[field]=field==='packageDigest'?'9'.repeat(64):randomUUID();
    changed.reviewDigest=sha256(JSON.stringify(changed.basis));
    await assert.rejects(checkedCloudPublicationPreflight(changed,previewWorkflow,'preview'));
  }
  assert.deepEqual(f.queueCounts(),preflightQueue);assert.equal(f.store.list('release_approval',PROJECT).length,0);
  const privateProof={operation:'PRIVATE_APPLICATION_HTTP_V1',method:'GET',path:'/api/v2'+proofPath};
  const readsBeforeMcp=requests.length;
  const mcpPreview=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'agent_publication_preflight',arguments:{taskId:task.id,sourceRunId:source.runId,packageDigest:pending.packageDigest,verificationId:verification.id}
  }},{client})).result.structuredContent;
  assert.deepEqual(requests.slice(readsBeforeMcp),[{method:'GET',path:proofPath}]);
  assert.equal(mcpPreview.reviewDigest,draft.reviewDigest);
  assert.deepEqual(mcpPreview.package.files,draft.package.files);
  assert.equal(mcpPreview.approvalRequestId,undefined);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.equal(validatePrivateApplicationRequest(privateProof,{allowDurableAgentRead:true}).path,privateProof.path);
  assert.throws(()=>validatePrivateApplicationRequest({...privateProof,method:'POST',body:{}},{allowDurableAgent:true}));
  assert.equal((await f.call(proofPath+'&sourceRunId='+source.runId)).status,422);
  const publishFlags=['--review-file',reviewPath,...confirm];
  await cli('v3-publish',publishFlags,1);
  assert.deepEqual(requests,[]);
  const reviewed={...draft,attestations:{code:true,assertions:true,deliveryFiles:true,cloudScope:true}};
  const publicationBody={...selector,reviewDigest:reviewed.reviewDigest,attestations:reviewed.attestations};
  assert.equal((await f.call(taskPath+'/publication',publicationBody,randomUUID())).status,403);
  // The separate publication window uses the wall-clock bill read by the
  // subprocess. The simulated development expiry can fall in the next month.
  f.alignWallClock();
  Object.assign(f.env,{
    V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
    V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(Date.now()-1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
    V2_PUBLIC_PUBLICATION_TASK_ID:task.id,
    V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:pending.packageDigest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verification.id,
    V2_PRIVATE_RELEASE_ENABLED:'true',
    V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-synthetic-review',
    V2_SCHEDULER_TICK_SECRET:'synthetic-release-authorization-1234567890',
  });
  await f.restart();
  assert.equal((await f.call(taskPath+'/publication',{...publicationBody,reviewDigest:'f'.repeat(64)},randomUUID())).status,409);
  const tampered=structuredClone(reviewed);
  tampered.package.files['main.sql']+='\n-- modified after review';
  writeFileSync(reviewPath,JSON.stringify(tampered));
  await cli('v3-publish',publishFlags,1);
  assert.ok(requests.every(request=>request.method==='GET'));
  assert.equal(f.store.list('release',PROJECT).length,0);
  writeFileSync(reviewPath,JSON.stringify(reviewed));
  const publishing=publicationCli.run('v3-publish',publishFlags);
  const {request,response}=await Promise.race([publicationAccepted.promise,publishing.done.then(e=>{
    throw Error('CLI exited before the application accepted the publication: '+e.stderr);
  })]);
  assert.equal(response.status,202);
  assert.equal(request.path,taskPath+'/publication');
  const acceptedRelease=response.body, submittedBytes=readFileSync(checkpoint,'utf8');
  const savedAtPublicationPost=JSON.parse(submittedBytes).outcomes[0].actions.publication;
  assert.equal(savedAtPublicationPost.status,'SUBMITTING');
  assert.equal(savedAtPublicationPost.key,request.key);
  assert.equal(savedAtPublicationPost.reviewDigest,reviewed.reviewDigest);
  assert.equal(savedAtPublicationPost.bill.unsettledReserveCny,64);
  assert.equal(acceptedRelease.release.status,'WAITING_SCHEDULER');
  assert.equal(acceptedRelease.runs.length,2);
  assert.ok(acceptedRelease.runs.every(run=>run.status==='SCHEDULED'&&!run.schedulerTriggered));
  const publishOffset=publicationCli.requests.length;
  assert.equal((await publicationCli.run('v3-publish',['--reconcile']).done).code,1);
  assert.equal(publicationCli.requests.length,publishOffset);
  publishing.child.kill('SIGKILL');
  assert.equal((await publishing.done).signal,'SIGKILL');
  assert.equal(readFileSync(checkpoint,'utf8'),submittedBytes);
  assert.ok(existsSync(checkpoint+'.lock'));
  assert.equal((await publicationCli.run('v3-publish',publishFlags).done).code,1);
  assert.equal(publicationCli.requests.length,publishOffset);
  await f.restart();
  assert.deepEqual(f.queueCounts(),preflightQueue);
  const reconciled=await publicationCli.run('v3-publish',['--reconcile']).done;
  assert.equal(reconciled.code,0,reconciled.stderr);
  const found=JSON.parse(reconciled.stdout);
  const receiptPath=publicationRequestReceiptPath(task.id,savedAtPublicationPost.key);
  assert.equal(found.status,'PUBLICATION_RECORDED');
  assert.equal(found.publication.releaseId,acceptedRelease.release.id);
  assert.deepEqual(found.publication.batchIds,acceptedRelease.runs.map(run=>run.id));
  assert.deepEqual(publicationCli.requests.slice(publishOffset).map(({method,path})=>[method,path]),
    [['GET','/auth/session'],['GET',receiptPath]]);
  assert.equal(existsSync(checkpoint+'.lock'),false);
  assert.equal((await cli('v3-publish',publishFlags)).reason,'INSPECT_ORIGINAL_PUBLICATION');
  assert.deepEqual(requests,[]);
  assert.equal((await f.call(publicationRequestReceiptPath(task.id,randomUUID()))).status,404);
  assert.equal((await f.call(receiptPath+'?releaseId='+acceptedRelease.release.id)).status,422);
  const savedReader = createCloudPublication({ store: f.store, project: PROJECT, now: f.now });
  const originalReceipt = await f.call(receiptPath);
  assert.deepEqual(savedReader.savedRequestReceipt(task.id, savedAtPublicationPost.key,
    f.store.get('agent', task.id, PROJECT).submittedBy), originalReceipt.body);
  const privateReceipt={operation:'PRIVATE_APPLICATION_HTTP_V1',method:'GET',path:'/api/v2'+receiptPath};
  assert.equal(validatePrivateApplicationRequest(privateReceipt,{allowDurableAgentRead:true}).path,privateReceipt.path);
  assert.equal(f.store.list('delivery_review',PROJECT).length,1);
  assert.equal(f.store.list('release_approval',PROJECT).length,1);
  assert.equal(f.store.list('release',PROJECT).length,1);
  assert.equal(f.store.list('release_run',PROJECT).length,2);
  assert.deepEqual(f.queueCounts(),preflightQueue);

  const releaseId=found.publication.releaseId,[firstId,secondId]=found.publication.batchIds;
  const releaseRun=id=>f.store.get('release_run',id,PROJECT);
  const monitorHref='/v2/?'+new URLSearchParams({module:'ops',taskId:task.id,releaseId,revisionId:source.revisionId,
    firstBatchId:firstId,secondBatchId:secondId})+'#ops-exact-publication';
  const monitorTarget=opsPublicationTarget(new URL(monitorHref,f.base).href);
  const monitorReads=[];
  const monitorReader=async path=>{
    monitorReads.push(path);
    const result=await f.call(path);
    assert.equal(result.status,200);
    return result.body;
  };
  const exactSelection={...selector,releaseId}, publicationRead=taskPath+'/publication?'+new URLSearchParams(exactSelection);
  const publicationOptions={taskId:task.id,scope:'PRIVATE_CLOUD_TEST',selector,releaseId};
  const pendingLabels=async()=>{
    const receipt=await monitorReader(publicationRead);
    const workbench=checkedAgentPublication(receipt,publicationOptions);
    const ops=await readOpsPublication(monitorReader,monitorTarget);
    assert.deepEqual(ops.batches.map(batch=>batch.id),[firstId,secondId]);
    assert.deepEqual(ops.batches.map(batch=>batch.pendingLabel),workbench.runs.map(privateReleasePendingLabel));
    assert.ok(ops.batches.every(batch=>batch.serviceHref===undefined&&batch.reportSource===undefined));
    return receipt;
  };
  const timer=(mark,forged=false)=>{
    const triggerName=f.env.V2_PRIVATE_RELEASE_TRIGGER_NAMES,timestamp=String(f.now()),nonce=mark.repeat(24);
    const body=JSON.stringify({releaseId,triggerName,expiresAt:f.now()+300000});
    return {triggerName,triggerTime:new Date(f.now()).toISOString(),payload:JSON.stringify({
      operation:'PRIVATE_RELEASE_TIMER_V1',timestamp,nonce,body,
      signature:forged?'bad':signSchedulerTick({sharedSecret:f.env.V2_SCHEDULER_TICK_SECRET,timestamp,nonce,body}),
    })};
  };
  assert.equal((await f.privateCall(timer('x',true))).status,401);
  const releaseRecord=f.store.get('release',releaseId,PROJECT);
  f.store.update('release',releaseId,PROJECT,{sourceCodeHash:'0'.repeat(64)});
  assert.equal((await f.privateCall(timer('y'))).status,409);
  f.store.update('release',releaseId,PROJECT,{sourceCodeHash:releaseRecord.sourceCodeHash});
  assert.equal(releaseRun(firstId).status,'SCHEDULED');
  assert.deepEqual(f.queueCounts(),preflightQueue);
  const firstTimer=timer('a');
  f.lose();
  assert.equal((await f.privateCall(firstTimer)).status,500);
  const first=releaseRun(firstId).remoteSubmission.prepared;
  assert.equal(first.job.jobId,firstId);
  const firstResultEvent=f.resultEvent(first.resultKey);
  const reserved=(await f.call('/status')).body.budget.remoteSpark;
  assert.equal(reserved.runCount,3);
  assert.equal(releaseRun(firstId).reservedDurationMs,30000);
  await f.restart();
  f.later(29999);
  const beforeSubmissionCheck=f.queueCounts();
  const originalReads=f.submissionReads().length;
  const waiting=(await cli('v3-publish',['--reconcile'])).publication;
  assert.equal(waiting.monitoringStatus,'PENDING');
  assert.deepEqual(waiting.batches,[{id:firstId,status:'RUNNING',stage:'SUBMITTING',reservedDurationMs:30000},{id:secondId,status:'SCHEDULED'}]);
  const submissionPending=await pendingLabels();
  assert.equal(submissionPending.release.status,'RUNNING_CLOUD_TEST');
  assert.equal(privateReleasePendingLabel(submissionPending.runs[0]),'提交待确认');
  assert.equal(privateReleasePendingLabel({...submissionPending.runs[0],stage:'unknown'}),'运行阶段待确认');
  assert.equal(privateReleasePendingLabel({...submissionPending.runs[0],schedulerTriggered:false}),'运行阶段待确认');
  assert.throws(()=>checkedAgentPublication({...submissionPending,runs:[{...submissionPending.runs[0],reviewDigest:'f'.repeat(64)},submissionPending.runs[1]]},publicationOptions));
  assert.deepEqual(f.queueCounts(),beforeSubmissionCheck);
  assert.equal(f.submissionReads().length,originalReads);
  const storedClaim=releaseRun(firstId);
  assert.equal((await f.privateCall(firstTimer)).status,200);
  const originalClaim=releaseRun(firstId);
  assert.equal(originalClaim.stage,'WAITING_FOR_WORKER_RESULT');
  assert.equal(originalClaim.remoteSubmission.submitted,true);
  assert.deepEqual(originalClaim.remoteSubmission.prepared,storedClaim.remoteSubmission.prepared);
  assert.equal(originalClaim.reservedDurationMs,storedClaim.reservedDurationMs);
  assert.equal(releaseRun(secondId).status,'SCHEDULED');
  assert.deepEqual(f.submissionReads().slice(originalReads),[first.jobKey]);
  assert.deepEqual(f.queueCounts(),{...beforeSubmissionCheck,resultReads:beforeSubmissionCheck.resultReads+1});
  const lostQueue=f.queueCounts();
  const recoveredReadCount=f.submissionReads().length;
  f.later(1);
  const expiredSubmission=await pendingLabels();
  assert.equal(privateReleasePendingLabel(expiredSubmission.runs[0]),'结果待核对');
  assert.equal(expiredSubmission.runs[0].status,'RUNNING');
  assert.equal(expiredSubmission.runs[0].reservedDurationMs,30000);
  assert.equal(expiredSubmission.runs[0].remoteSubmission,undefined);
  const expiredCli=(await cli('v3-publish',['--reconcile'])).publication;
  assert.equal(expiredCli.monitoringStatus,'PENDING');
  assert.deepEqual(expiredCli.batches[0],{id:firstId,status:'RUNNING',stage:'WORKER_RESULT_UNCONFIRMED',reservedDurationMs:30000});
  assert.deepEqual(releaseRun(firstId),originalClaim);
  assert.deepEqual(f.queueCounts(),lostQueue);
  f.later(30000);
  assert.equal((await f.privateCall(timer('b'))).status,200);
  assert.equal((await f.privateCall(timer('a'))).status,409,'changing the signed time with the original nonce is rejected');
  assert.deepEqual((await f.call('/status')).body.budget.remoteSpark,reserved);
  assert.equal(releaseRun(secondId).status,'SCHEDULED');
  assert.equal(f.queueCounts().jobWriteAttempts,lostQueue.jobWriteAttempts);
  assert.equal(f.queueCounts().cancellationWrites,0);

  const earlyReplay=await f.privateCall(firstTimer);
  assert.equal(earlyReplay.status,200);
  assert.equal(earlyReplay.body.succeeded,0);
  assert.equal(earlyReplay.body.pending,2);
  assert.equal(releaseRun(firstId).status,'RUNNING');
  assert.equal(releaseRun(secondId).status,'SCHEDULED');
  assert.equal(f.queueCounts().jobWriteAttempts,lostQueue.jobWriteAttempts);
  assert.equal(f.queueCounts().cancellationWrites,0);
  assert.equal(f.submissionReads().length,recoveredReadCount);

  const beforeEvent=f.queueCounts();
  assert.equal((await f.privateCall(f.resultEvent(first.resultKey.replace(firstId,secondId)))).body.code,'PUBLIC_PUBLICATION_SCOPE_DENIED');
  assert.deepEqual(f.queueCounts(),beforeEvent);
  assert.equal((await f.privateCall(firstResultEvent)).status,503);
  assert.deepEqual(releaseRun(firstId),originalClaim);
  const beforeFakeIngress=f.queueCounts();
  const fakeIngress=await fetch(f.base.replace(/\/api\/v2$/,'')+'/invoke',{
    method:'POST',headers:{'content-type':'application/json','x-fc-control-path':'/http-invoke'},body:JSON.stringify(firstResultEvent),
  });
  assert.equal(fakeIngress.status,404);
  assert.deepEqual(f.queueCounts(),beforeFakeIngress);
  const useRealSpark=process.env.SHUDUO_TEST_LOCAL_SPARK_RELEASE==='true';
  f.complete(first,undefined,'0'.repeat(64));
  assert.equal((await f.privateCall(firstResultEvent)).body.code,'SPARK_QUEUE_RESULT_INVALID');
  assert.deepEqual(releaseRun(firstId),originalClaim);
  f.complete(first,useRealSpark?await measuredSpark(t,f,first,'release batch 1'):undefined);
  const publicationTaskId=f.env.V2_PUBLIC_PUBLICATION_TASK_ID;
  f.env.V2_PUBLIC_PUBLICATION_TASK_ID=randomUUID();
  await f.restart();
  const beforeWrongWindow=f.queueCounts();
  assert.equal((await f.privateCall(firstResultEvent)).body.code,'PUBLIC_PUBLICATION_TARGET_MISMATCH');
  assert.deepEqual(f.queueCounts(),beforeWrongWindow);
  f.env.V2_PUBLIC_PUBLICATION_TASK_ID=publicationTaskId;
  f.later(180001);
  await f.restart();
  assert.equal((await f.privateCall(firstTimer)).body.code,'PRIVATE_RELEASE_TIMER_INVALID');
  assert.equal((await f.privateCall(firstResultEvent)).body.state,'RELEASE_BATCH_SETTLED');
  const afterFirstEvent=f.queueCounts();
  assert.equal((await f.privateCall(firstResultEvent)).body.state,'RELEASE_BATCH_ALREADY_SETTLED');
  assert.deepEqual(f.queueCounts(),afterFirstEvent);
  assert.equal(releaseRun(firstId).status,'SUCCEEDED');
  assert.equal(releaseRun(secondId).status,'SCHEDULED');
  assert.equal(f.store.list('monitor_event',PROJECT).length,1);
  assert.equal(afterFirstEvent.jobWriteAttempts,lostQueue.jobWriteAttempts);
  const firstTick=f.store.list('cloud_release_tick',PROJECT).find(record=>record.batchId===firstId);
  assert.equal(firstTick.summary.succeeded,1);
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restart();
  assert.equal((await f.privateCall(timer('q'))).body.code,'PUBLIC_PUBLICATION_CLOSED');
  assert.equal(releaseRun(secondId).status,'SCHEDULED');
  assert.deepEqual(f.queueCounts(),afterFirstEvent);
  delete f.env.V2_FC_PUBLIC_READ_ONLY;
  await f.restart();
  const competing=await Promise.all([f.privateCall(timer('c')),f.privateCall(timer('e'))]);
  assert.ok(competing.every(response=>response.status===200));
  const second=releaseRun(secondId).remoteSubmission.prepared;
  assert.equal(second.job.jobId,secondId);
  const beforeAcknowledgedRead=f.queueCounts();
  const acknowledged=await pendingLabels();
  assert.equal(privateReleasePendingLabel(acknowledged.runs[0]),undefined);
  assert.equal(privateReleasePendingLabel(acknowledged.runs[1]),'等待 Worker 结果');
  assert.equal((await cli('v3-publish',['--reconcile'])).publication.batches[1].stage,'WAITING_FOR_WORKER_RESULT');
  const originalAcknowledged=releaseRun(secondId);
  f.later(30000);
  const expiredAcknowledgement=await pendingLabels();
  assert.equal(privateReleasePendingLabel(expiredAcknowledgement.runs[1]),'结果待核对');
  assert.equal(expiredAcknowledgement.runs[1].status,'RUNNING');
  assert.deepEqual(releaseRun(secondId),originalAcknowledged);
  const mcpRead=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:10,method:'tools/call',
    params:{name:'agent_publication_detail',arguments:{taskId:task.id,...exactSelection}}},
    {client:{request:monitorReader}}));
  assert.ok(mcpRead.result,mcpRead.error?.message);
  assert.deepEqual(JSON.parse(mcpRead.result.content[0].text).runs.map(run=>run.stage),['COMPLETED','WORKER_RESULT_UNCONFIRMED']);
  assert.deepEqual(f.queueCounts(),beforeAcknowledgedRead);
  f.complete(second,useRealSpark?await measuredSpark(t,f,second,'release batch 2'):undefined);
  const beforeOldReplay=f.queueCounts();
  assert.equal((await f.privateCall(firstResultEvent)).body.state,'RELEASE_BATCH_ALREADY_SETTLED');
  assert.equal(releaseRun(secondId).status,'RUNNING','replaying result one must not settle batch two');
  assert.deepEqual(f.queueCounts(),beforeOldReplay);
  f.later(600001);
  const priorOwner=f.store.list('auth_user',PROJECT).length;
  await f.restartWithExpiredReadiness();
  const degraded=(await f.call('/status')).body;
  assert.equal(degraded.spark.healthVerified,false);
  assert.equal(degraded.agentDevelopment.publishAvailable,false);
  assert.equal(degraded.agentDevelopment.eventBackgroundAvailable,false);
  assert.equal((await f.call('/auth/session')).body.readOnly,true);
  assert.equal((await f.call('/agent/tasks',taskInput,randomUUID())).status,403);
  assert.equal((await f.privateCall(timer('d'))).status,401);
  assert.equal(f.store.list('auth_user',PROJECT).length,priorOwner);
  assert.deepEqual(f.queueCounts(),beforeOldReplay);
  const secondResultEvent=f.resultEvent(second.resultKey);
  assert.equal((await f.privateCall(secondResultEvent)).body.state,'RELEASE_BATCH_SETTLED');
  const afterSecondEvent=f.queueCounts();
  assert.equal((await f.privateCall(secondResultEvent)).body.state,'RELEASE_BATCH_ALREADY_SETTLED');
  assert.deepEqual(afterSecondEvent,{...beforeOldReplay,resultReads:beforeOldReplay.resultReads+1});
  assert.deepEqual(f.queueCounts(),afterSecondEvent);
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  delete f.env.V2_PRIVATE_RELEASE_ENABLED;
  await f.restart();
  const monitorOffset=publicationCli.requests.length, queuesBeforeMonitoring=f.queueCounts();
  const monitoring=await publicationCli.run('v3-publish',['--reconcile']).done;
  assert.equal(monitoring.code,0,monitoring.stderr);
  const {publication:complete}=JSON.parse(monitoring.stdout);
  assert.deepEqual(publicationCli.requests.slice(monitorOffset).map(({method,path})=>[method,path]),
    [['GET','/auth/session'],['GET',receiptPath]]);
  assert.equal(publicationCli.requests.filter(r=>r.method==='POST').length,1);
  assert.deepEqual(f.queueCounts(),queuesBeforeMonitoring);
  assert.equal(complete.status,'COMPLETED_CLOUD_TEST');
  assert.equal(complete.monitoringStatus,'VERIFIED');
  assert.deepEqual(complete.monitoring.map(entry=>entry.batchId),[firstId,secondId]);
  assert.equal(f.queueCounts().jobWriteAttempts,preflightQueue.jobWriteAttempts+2);
  assert.equal(f.queueCounts().cancellationWrites,0);
  assert.equal(f.store.list('release_run',PROJECT).length,2);
  assert.equal(f.store.list('monitor_event',PROJECT).length,2);
  assert.equal(f.store.list('monitor_alert',PROJECT).length,0);
  assert.equal(opsPublicationTarget(new URL(monitorHref.replace('#','&releaseId='+releaseId+'#'),f.base).href),null);
  monitorReads.length=0;
  const monitoringBefore=f.queueCounts();
  const opsEvidence=await readOpsPublication(monitorReader,monitorTarget);
  assert.deepEqual(monitorReads,['/releases/'+releaseId,'/release/runs/'+firstId,'/release/runs/'+secondId]);
  const {batches:monitorBatches,status:monitorStatus,health:monitorHealth,monitoringVerified}=opsEvidence;
  assert.deepEqual({monitorStatus,monitorHealth,monitoringVerified},{monitorStatus:'COMPLETED_CLOUD_TEST',monitorHealth:'HEALTHY',monitoringVerified:true});
  assert.deepEqual(monitorBatches.map(({serviceHref,reportSource,...batch})=>batch),[
    {id:firstId,sequence:1,status:'SUCCEEDED',schedulerTriggered:true},
    {id:secondId,sequence:2,status:'SUCCEEDED',schedulerTriggered:true},
  ]);
  for (const batch of monitorBatches) {
    assert.ok(batch.serviceHref);
    const href=new URL(batch.serviceHref,f.base).href;
    const parsed=serviceSourceFromLocation(href);
    assert.equal(parsed.status,'VALID');
    assert.equal(parsed.binding.releaseId,releaseId);
    assert.equal(parsed.binding.revisionId,source.revisionId);
    assert.equal(serviceBatchFromLocation(href,parsed.binding),batch.id);
    const reportLocation=new URL(monitorHref,f.base);
    reportLocation.searchParams.set('reportBatchId',batch.id);
    assert.equal(opsPublicationTarget(reportLocation.href).reportBatchId,batch.id);
    reportLocation.searchParams.append('reportBatchId',batch.id);
    assert.equal(opsPublicationTarget(reportLocation.href),null);
  }
  const onePending=await readOpsPublication(async path=>{
    const record=await monitorReader(path);
    return path.endsWith(secondId)?{...record,status:'RUNNING'}:record;
  },monitorTarget);
  assert.ok(onePending.batches.every(batch=>batch.serviceHref===undefined&&batch.reportSource===undefined));
  for (const releaseState of [{status:'RUNNING'}, {health:'DEGRADED'}]) {
    const ineligible=await readOpsPublication(async path=>{
      const record=await monitorReader(path);
      return path.endsWith(releaseId)?{...record,...releaseState}:record;
    },monitorTarget);
    assert.ok(ineligible.batches.every(batch=>batch.serviceHref===undefined&&batch.reportSource===undefined));
  }
  await assert.rejects(readOpsPublication(monitorReader,{...monitorTarget,firstBatchId:secondId,secondBatchId:firstId}),/来源不一致/);
  await assert.rejects(readOpsPublication(monitorReader,{...monitorTarget,revisionId:randomUUID()}),/来源不一致/);
  assert.deepEqual(f.queueCounts(),monitoringBefore);
  for(const path of monitorReads.slice(0,3)){
    const guest=await fetch(f.base+path);
    assert.ok([401,403].includes(guest.status));
    assert.ok(!(await guest.text()).includes(releaseId));
  }
  const queuesBeforeConsumption=f.queueCounts();
  const origin=new URL(publicationCli.base).origin;
  const firstConsumption=await consumeOriginalBatch(f,cli,{taskId:task.id,releaseId,packageDigest:pending.packageDigest,batchId:firstId,sequence:1,origin});
  const completionFile=join(f.directory,'case-completion.json');
  const completionFlags=['--first-plan',firstConsumption.flags[1],'--second-plan',join(f.directory,'consumer-plan-2.json'),'--out-file',completionFile];
  await cli('v3-complete',completionFlags,1);
  assert.equal(existsSync(completionFile),false);
  const missingReport=await f.call(privateBatchReportPath(monitorBatches[1].reportSource));
  assert.equal(missingReport.status,404);
  assert.equal(missingReport.body.code,'PRIVATE_BATCH_REPORT_SNAPSHOT_MISSING');
  const secondConsumption=await consumeOriginalBatch(f,cli,{taskId:task.id,releaseId,packageDigest:pending.packageDigest,batchId:secondId,sequence:2,origin});
  assert.equal(firstConsumption.bound.consumption.batchId,firstId);
  assert.equal(secondConsumption.bound.consumption.batchId,secondId);
  assert.deepEqual(f.queueCounts(),queuesBeforeConsumption);

  // Verify the exact snapshots over authenticated HTTP after closing writes.
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restart();
  const beforeCompletion=readFileSync(checkpoint,'utf8');
  const incorrectOrder=['--first-plan',secondConsumption.flags[1],'--second-plan',firstConsumption.flags[1],'--out-file',completionFile];
  await cli('v3-complete',incorrectOrder,1);
  assert.deepEqual(requests,[]);
  assert.equal(existsSync(completionFile),false);
  const completion=await cli('v3-complete',completionFlags);
  assert.equal(completion.status,'COMPLETION_RECEIPT_SAVED');
  assert.equal(completion.scope,'LOCAL_MATCHED_ONLY');
  assert.equal(completion.independentlyVerifiedCloudCase,false);
  assert.equal(requests.length,10);
  assert.ok(requests.every(request=>request.method==='GET'));
  assert.equal(statSync(completionFile).mode&0o777,0o600);
  const run=await cli('v3-run',['--completion-file',completionFile]);
  assert.deepEqual(requests,[]);
  assert.equal(run.cases.length,20);
  assert.equal(run.verifiedCloudCaseCount,0);
  assert.equal(run.cases[0].status,'LOCAL_MATCHED_ONLY');
  assert.equal(run.cases.filter(item=>item.status==='WAITING_FOR_SOURCE').length,9);
  assert.equal(run.cases.find(item=>item.sourceCaseId===run.cases[0].caseId).status,'LOCAL_SOURCE_MATCHED');
  const changedCompletion=join(f.directory,'changed-completion.json');
  const receipt=JSON.parse(readFileSync(completionFile,'utf8'));
  writeFileSync(changedCompletion,JSON.stringify({...receipt,revisionId:randomUUID()}),{mode:0o600});
  await cli('v3-run',['--completion-file',changedCompletion],1);
  assert.deepEqual(requests,[]);
  assert.equal(readFileSync(checkpoint,'utf8'),beforeCompletion);
  assert.deepEqual(f.queueCounts(),queuesBeforeConsumption);

  const other={email:'other-report-owner@example.invalid',password:'SyntheticJourney!2026',displayName:'其他虚构管理员'};
  f.addAdmin(other);
  const otherLogin=await f.call('/auth/login',{email:other.email,password:other.password});
  assert.equal(otherLogin.status,200);
  const otherCookie=otherLogin.cookies.map(value=>value.split(';')[0]).join('; ');
  const beforeReportReads=f.store.db.prepare('SELECT count(*) AS n FROM documents').get().n;
  const beforeReportExecution=f.counts();
  const [firstReport,secondReport]=await Promise.all(monitorBatches.map(batch=>f.call(privateBatchReportPath(batch.reportSource))));
  for (const [index, response] of [firstReport,secondReport].entries()) {
    assert.equal(response.status,200,JSON.stringify({code:response.body.code,message:response.body.message}));
    const {digest,...summary}=response.body, binding=monitorBatches[index].reportSource;
    assert.deepEqual(summary.source,binding);
    assert.equal(summary.provenance.snapshotId,'release-run:'+binding.batchId);
    assert.equal(summary.provenance.publicationReviewDigest,releaseRecord.reviewDigest);
    assert.equal(summary.provenance.businessDate,getContext('holdings-t1').businessDate);
    assert.equal(summary.provenance.rowCount,2);
    assert.deepEqual(summary.metrics.map(metric=>metric.value),['2750.00','2250.00','500.00']);
    assert.equal(summary.reportReview,'NOT_INCLUDED');
    assert.equal(await reportEvidenceDigest(summary),digest);
    assert.ok(!JSON.stringify(summary).includes('CLIENT-001'));
    const exportPath=privateBatchReportPath(binding,digest), downloaded=await f.call(exportPath);
    assert.equal(downloaded.headers.get('cache-control'),'no-store');
    assert.equal(downloaded.headers.get('content-disposition'),`attachment; filename="shuduo-batch-report-${binding.batchId.slice(0,8)}.json"`);
    assert.deepEqual(downloaded.body,response.body);
    assert.equal((await f.call(privateBatchReportPath(binding,'a'.repeat(64)))).status,409);
    const denied=await fetch(f.base+exportPath,{headers:{cookie:otherCookie}});
    assert.equal(denied.status,404);
    assert.ok(!(await denied.text()).includes(summary.provenance.snapshotDigest));
  }
  assert.notEqual(firstReport.body.digest,secondReport.body.digest);
  for(const [index,batch] of monitorBatches.entries()){
    const analysisPath=privateBatchCustomerAnalysisPath(batch.reportSource);
    const analysis=await f.call(analysisPath);
    assert.equal(analysis.status,200,analysis.body.code);
    assert.equal(analysis.headers.get('cache-control'),'no-store');
    assert.equal(analysis.body.summaryDigest,[firstReport,secondReport][index].body.digest);
    assert.equal(analysis.body.source.batchId,batch.id);
    const {customers,digest,...rest}=analysis.body;
    assert.equal(await reportEvidenceDigest({...rest,customers}),digest);
    assert.deepEqual(customers.map(c=>[c.totalAssets,c.holdingMarketValue,c.availableCash,c.securityCount]),
      [['1800.00','1500.00','300.00',2],['950.00','750.00','200.00',1]]);
    assert.deepEqual(customers[0].assetClasses.map(c=>[c.label,c.ratio]),[['股票','0.666667'],['债券','0.333333']]);
    assert.deepEqual(customers[0].industries.map(c=>[c.label,c.ratio]),[['金融','0.666667'],['公共事业','0.333333']]);
    assert.ok(!JSON.stringify(analysis.body).includes('CLIENT-'));
    assert.equal((await fetch(f.base+analysisPath,{headers:{cookie:otherCookie}})).status,404);
    assert.equal((await fetch(f.base+analysisPath)).status,401);
    assert.equal((await f.call(analysisPath+'&download_digest='+digest)).status,422);
    const selected = customers[index];
    const selectedPath = privateBatchCustomerCsvPath(batch.reportSource,selected.customerKey,digest);
    const expectedFile = privateBatchCustomerCsv(analysis.body,selected.customerKey,digest);
    const csv = await f.call(selectedPath,undefined,undefined,{nativeDownload:true, rawResponse:true});
    assert.equal(csv.status,200);
    assert.equal(csv.headers.get('content-type'),'text/csv; charset=utf-8');
    assert.equal(csv.headers.get('cache-control'),'no-store');
    assert.equal(csv.headers.get('x-content-type-options'),'nosniff');
    assert.equal(csv.headers.get('vary'),'Accept');
    assert.equal(csv.headers.get('content-disposition'),`attachment; filename="${expectedFile.name}"`);
    const csvText = await csv.text();
    assert.equal(csvText,expectedFile.content);
    assert.ok(csvText.includes(selected.clientLabel));
    assert.ok(!csvText.includes(customers[1-index].clientLabel));
    const envelope = await f.call(selectedPath,undefined,undefined,{accept:'application/json'});
    assert.deepEqual(envelope.body,expectedFile);
    assert.equal(envelope.headers.get('cache-control'),'no-store');
    assert.equal(envelope.headers.get('vary'),'Accept');
    assert.equal(envelope.headers.get('content-disposition'),null);
    const stale = privateBatchCustomerCsvPath(batch.reportSource,selected.customerKey,'f'.repeat(64));
    const absent = privateBatchCustomerCsvPath(batch.reportSource,'0'.repeat(64),digest);
    const noKey = new URL(f.base+selectedPath); noKey.searchParams.delete('customer_key');
    const invalid = new URL(f.base+selectedPath); invalid.searchParams.set('analysis_digest','invalid');
    for (const [target,status] of [[stale,409],[absent,404],[selectedPath+'&customer_key='+selected.customerKey,422],
      [selectedPath+'&analysis_digest='+digest,422],[selectedPath+'&download_digest='+digest,422],
      [noKey.pathname.slice('/api/v2'.length)+noKey.search,422],[invalid.pathname.slice('/api/v2'.length)+invalid.search,422]]) {
      const rejected = await f.call(target,undefined,undefined,{rawResponse:true});
      assert.equal(rejected.status,status);
      assert.equal(rejected.headers.get('content-disposition'),null);
      assert.ok(!(await rejected.text()).includes(selected.clientLabel));
    }
    assert.equal((await fetch(f.base+selectedPath)).status,401);
    assert.equal((await fetch(f.base+selectedPath,{headers:{cookie:otherCookie}})).status,404);

  }
  {
    const firstBatch=f.store.get('release_run',monitorBatches[0].id,PROJECT);
    const prepared=structuredClone(firstBatch.remoteSubmission.prepared);
    const execution=JSON.parse(prepared.job.body);
    execution.context.advisorId='another-fictional-advisor';
    prepared.job.body=JSON.stringify(execution);
    prepared.serialized=JSON.stringify(prepared.job);
    f.store.update('release_run',firstBatch.id,PROJECT,{remoteSubmission:{...firstBatch.remoteSubmission,prepared}});
    const changed=await f.call(privateBatchCustomerAnalysisPath(monitorBatches[0].reportSource));
    assert.equal(changed.status,409);
    assert.equal(changed.body.customers,undefined);
    f.store.update('release_run',firstBatch.id,PROJECT,{remoteSubmission:firstBatch.remoteSubmission});
  }
  const boundReport=monitorBatches[0].reportSource, boundPath=privateBatchReportPath(boundReport);
  const clientForReport={request:async path=>{
    const response=await f.call(path,undefined,undefined,{accept:'application/json'});
    assert.equal(response.status,200);
    return response.body;
  }};
  const mcp=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'report_batch_summary',arguments:{source:boundReport}}},{client:clientForReport}));
  assert.ok(mcp.result,mcp.error?.message);
  assert.deepEqual(JSON.parse(mcp.result.content[0].text),firstReport.body);
  const sourceFile=join(f.directory,'batch-report-source.json'), reportFile=join(f.directory,'batch-report.json');
  writeFileSync(sourceFile,JSON.stringify(boundReport),{mode:0o600});
  const analysisFromApi=await f.call(privateBatchCustomerAnalysisPath(boundReport));
  assert.equal(analysisFromApi.status,200);
  let cliAnalysis;
  assert.equal(await runV2Cli(['reports','batch-customer-analysis','--source-file',sourceFile],{},
    {client:clientForReport,output:value=>{cliAnalysis=JSON.parse(value);},error:()=>{}}),0);
  const analysisFromMcp=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'report_batch_customer_analysis',arguments:{source:boundReport}}},{client:clientForReport}));
  assert.deepEqual(cliAnalysis,analysisFromApi.body);
  assert.deepEqual(analysisFromMcp.result.structuredContent,analysisFromApi.body);
  const selectedFile = join(f.directory,'selected-customer.csv');
  const customerKey = cliAnalysis.customers[1].customerKey;
  const csvArgs = ['reports','batch-customer-csv','--source-file',sourceFile,'--customer-key',customerKey,
    '--analysis-digest',cliAnalysis.digest,'--out-file',selectedFile];
  let exportReceipt;
  assert.equal(await runV2Cli(csvArgs,{},{client:clientForReport,output:s=>{exportReceipt=JSON.parse(s);},error:()=>{}}),0);
  assert.equal(statSync(selectedFile).mode & 0o777,0o600);
  const csvTool = JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'report_batch_customer_csv',arguments:{source:boundReport,customerKey,analysisDigest:cliAnalysis.digest}}},
    {client:clientForReport})).result.structuredContent;
  assert.equal(csvTool.name,exportReceipt.name);
  assert.equal(readFileSync(selectedFile,'utf8'),csvTool.content);
  assert.ok(csvTool.content.includes(cliAnalysis.customers[1].clientLabel));
  assert.ok(!csvTool.content.includes(cliAnalysis.customers[0].clientLabel));
  assert.equal(await runV2Cli(csvArgs,{},{client:clientForReport,output:()=>{},error:()=>{}}),1);
  assert.equal(readFileSync(selectedFile,'utf8'),csvTool.content);
  const downloadArgs=['reports','batch-summary','--source-file',sourceFile,'--download-digest',firstReport.body.digest,'--out-file',reportFile];
  assert.equal(await runV2Cli(downloadArgs,{},{client:clientForReport,output:()=>{},error:value=>{throw Error(value);}}),0);
  assert.equal(statSync(reportFile).mode&0o777,0o600);
  assert.deepEqual(JSON.parse(readFileSync(reportFile,'utf8')),firstReport.body);
  const offline={request:()=>{throw Error('Offline verification must not use HTTP');}};
  const verifyArgs=['reports','verify-batch-summary','--file',reportFile];
  assert.equal(await runV2Cli(verifyArgs,{},{client:offline,output:value=>{
    const result=JSON.parse(value);
    assert.equal(result.digest,firstReport.body.digest);
    assert.equal(result.onlineAuthorityVerified,false);
  },error:value=>{throw Error(value);}}),0);
  assert.equal(await runV2Cli(downloadArgs,{},{client:clientForReport,output:()=>{},error:()=>{}}),1);
  assert.deepEqual(JSON.parse(readFileSync(reportFile,'utf8')),firstReport.body);
  const tamperedReport=structuredClone(firstReport.body);
  tamperedReport.metrics[0].value='1.00';
  writeFileSync(reportFile,JSON.stringify(tamperedReport),{mode:0o600});
  assert.equal(await runV2Cli(verifyArgs,{},{client:offline,output:()=>{},error:()=>{}}),1);
  assert.equal((await fetch(f.base+boundPath)).status,401);
  assert.equal((await fetch(f.base+boundPath,{headers:{cookie:otherCookie,'x-project-id':'other-project'}})).status,403);
  assert.equal((await f.call(privateBatchReportPath({...boundReport,batchId:randomUUID()}))).status,404);
  assert.equal((await f.call(privateBatchReportPath({...boundReport,revisionId:randomUUID()}))).status,409);
  assert.equal((await f.call(boundPath+'&batchId='+boundReport.batchId)).status,422);
  assert.equal((await f.call(boundPath,{})).status,403);
  const db=f.businessStore.db, snapshotId=firstReport.body.provenance.snapshotId;
  db.prepare('UPDATE service_snapshots SET content_hash=? WHERE id=?').run('b'.repeat(64),snapshotId);
  assert.equal((await f.call(boundPath)).status,409);
  db.prepare('UPDATE service_snapshots SET content_hash=? WHERE id=?').run(firstReport.body.provenance.snapshotDigest,snapshotId);
  assert.equal((await f.call(boundPath)).body.digest,firstReport.body.digest);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM documents').get().n,beforeReportReads);
  assert.deepEqual(f.counts(),beforeReportExecution);
  assert.deepEqual(f.queueCounts(),queuesBeforeConsumption);

  const archiveDraft={source:boundReport,summaryDigest:firstReport.body.digest,title:'虚构财富顾问资产分析',
    requirement:'核对原批次客户资产、持仓和现金汇总，并保留审阅依据。'};
  const reviewedArchive=await prepareBatchArchive(archiveDraft), archiveRequestId=randomUUID();
  assert.equal((await f.call(batchArchiveListPath(boundReport))).body.canArchive,false);
  assert.equal((await f.call(batchArchiveRoute,reviewedArchive,archiveRequestId)).status,403);
  delete f.env.V2_FC_PUBLIC_READ_ONLY;
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  assert.equal((await f.call(batchArchiveRoute,reviewedArchive,archiveRequestId)).status,403);
  f.env.V2_PRIVATE_BATCH_REPORT_ARCHIVE_ENABLED='true';
  await f.restart();
  assert.equal((await f.call(batchArchiveListPath(boundReport))).body.canArchive,true);
  assert.equal((await f.call(batchArchiveRoute,{...reviewedArchive,draft:{...archiveDraft,title:'被替换的归档'}},archiveRequestId)).status,409);
  const stale=await prepareBatchArchive({...archiveDraft,summaryDigest:secondReport.body.digest});
  assert.equal((await f.call(batchArchiveRoute,stale,archiveRequestId)).status,409);
  const otherWrite=await fetch(f.base+batchArchiveRoute,{method:'POST',headers:{cookie:otherCookie,
    'x-shuduo-client':'workbench','x-csrf-token':otherLogin.body.csrfToken,'content-type':'application/json',
    'idempotency-key':archiveRequestId},body:JSON.stringify(reviewedArchive)});
  assert.equal(otherWrite.status,404);
  assert.equal(f.store.list('private_batch_report_archive',PROJECT).length,0);

  const archiveClient={request:async (path,options)=>{
    const response=await f.call(path,options?.body,options?.idempotencyKey);
    assert.ok(response.status===200||response.status===201);
    return response.body;
  }};
  let submittedArchive;
  await assert.rejects(submitBatchArchive({request:async (path,options)=>{
    submittedArchive=await archiveClient.request(path,options);
    throw Error('simulated connection loss after archive commit');
  }},{...reviewedArchive,requestId:archiveRequestId}),/connection loss/);
  await f.restart();
  const recoveredArchive=await readBatchArchive(archiveClient,{requestId:archiveRequestId,source:boundReport,reviewedDigest:reviewedArchive.reviewedDigest});
  assert.deepEqual(recoveredArchive,submittedArchive);
  assert.equal(recoveredArchive.reportVersion,1);
  assert.equal(recoveredArchive.review.draft.requirement,archiveDraft.requirement);
  assert.deepEqual(recoveredArchive.summary,firstReport.body);
  assert.deepEqual(await submitBatchArchive(archiveClient,{...reviewedArchive,requestId:archiveRequestId}),recoveredArchive);
  const secondReview=await prepareBatchArchive({...archiveDraft,title:'虚构财富顾问资产分析复核版'});
  assert.equal((await f.call(batchArchiveRoute,secondReview,archiveRequestId)).status,409);
  const secondArchive=await submitBatchArchive(archiveClient,{...secondReview,requestId:randomUUID()});
  assert.equal(secondArchive.reportVersion,2);
  assert.equal(f.store.list('private_batch_report_archive',PROJECT).length,2);
  assert.ok(!(await f.call('/reports/overview')).body.reports.some(report=>report.name===archiveDraft.title));
  assert.deepEqual((await f.call(batchArchiveListPath(boundReport))).body.entries.map(entry=>entry.reportVersion),[2,1]);
  assert.deepEqual((await f.call(batchArchiveListPath(monitorBatches[1].reportSource))).body.entries,[]);
  assert.equal((await fetch(f.base+batchArchiveRequestPath(archiveRequestId),{headers:{cookie:otherCookie}})).status,404);
  assert.equal((await fetch(f.base+batchArchiveRequestPath(archiveRequestId))).status,401);
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restart();
  assert.equal((await f.call(batchArchiveRoute,reviewedArchive,archiveRequestId)).status,403);
  const archivedFile=await f.call(batchArchiveRequestPath(archiveRequestId)+'?download_digest='+recoveredArchive.digest);
  assert.equal(archivedFile.status,200);
  assert.equal(archivedFile.headers.get('cache-control'),'no-store');
  assert.match(archivedFile.headers.get('content-disposition'),/^attachment; filename="shuduo-batch-archive-/);
  assert.deepEqual(archivedFile.body,recoveredArchive);
  const archivedAgentHref='https://journey.example.invalid/v2/?module=agent-center&task='+task.id;
  const archivePin={requestId:archiveRequestId,batchId:firstId,digest:recoveredArchive.digest};
  const bookmark=new URL(agentArchiveHref(archivedAgentHref,task.id,archivePin),archivedAgentHref);
  assert.equal(bookmark.hash,'#agent-report-archives');
  assert.deepEqual(agentArchivePin(bookmark.href,task.id),archivePin);
  assert.equal(agentArchivePin(bookmark.href,randomUUID()),null);
  const duplicate=new URL(bookmark);
  duplicate.searchParams.append('archiveBatch',secondId);
  assert.equal(agentArchivePin(duplicate.href,task.id),null);
  const incomplete=new URL(bookmark);
  incomplete.searchParams.delete('archiveDigest');
  assert.equal(agentArchivePin(incomplete.href,task.id),null);
  const removed=clearAgentArchivePin(new URL(bookmark));
  assert.equal(removed.searchParams.get('task'),task.id);
  assert.equal(agentArchivePin(removed.href,task.id),undefined);
  const reopened=await readBatchArchive(archiveClient,{requestId:agentArchivePin(bookmark.href,task.id).requestId});
  assert.deepEqual(checkedAgentArchive(reopened,task.id,archivePin),recoveredArchive);
  assert.throws(()=>checkedAgentArchive(reopened,task.id,{...archivePin,batchId:secondId}),/不一致/);
  assert.throws(()=>checkedAgentArchive(reopened,task.id,{...archivePin,digest:secondArchive.digest}),/不一致/);
  assert.throws(()=>checkedAgentArchive(secondArchive,task.id,archivePin),/不一致/);
  assert.equal((await f.call(batchArchiveRequestPath(archiveRequestId)+'?download_digest='+'0'.repeat(64))).status,409);
  const archiveFile=join(f.directory,'batch-archive.json');
  writeFileSync(archiveFile,JSON.stringify(archivedFile.body),{mode:0o600});
  const verifyArchive=['reports','verify-batch-archive','--file',archiveFile];
  assert.equal(await runV2Cli(verifyArchive,{},{client:offline,output:()=>{},error:value=>{throw Error(value);}}),0);
  const changedArchive=structuredClone(archivedFile.body);
  changedArchive.review.draft.requirement='不符合原审阅的修改';
  writeFileSync(archiveFile,JSON.stringify(changedArchive),{mode:0o600});
  assert.equal(await runV2Cli(verifyArchive,{},{client:offline,output:()=>{},error:()=>{}}),1);
  const archiveMcp=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:2,method:'tools/call',
    params:{name:'report_batch_archive',arguments:{requestId:archiveRequestId}}},{client:archiveClient}));
  assert.deepEqual(archiveMcp.result.structuredContent,recoveredArchive);
  const storedArchive=f.store.list('private_batch_report_archive',PROJECT).find(record=>record.receipt.review.requestId===archiveRequestId);
  const {digest:originalDigest,...rehashed}=structuredClone(storedArchive.receipt);
  rehashed.review.draft.title='写入后改过的名称';
  rehashed.review.reviewedDigest=await reportEvidenceDigest(rehashed.review.draft);
  f.store.update('private_batch_report_archive',storedArchive.id,PROJECT,{receipt:{...rehashed,digest:await reportEvidenceDigest(rehashed)}});
  assert.equal((await f.call(batchArchiveRequestPath(archiveRequestId))).body.code,'BATCH_REPORT_ARCHIVE_CHANGED');
  f.store.update('private_batch_report_archive',storedArchive.id,PROJECT,{receipt:storedArchive.receipt});
  assert.equal((await f.call(batchArchiveRequestPath(archiveRequestId))).body.digest,originalDigest);
  assert.deepEqual(f.counts(),beforeReportExecution);
  assert.deepEqual(f.queueCounts(),queuesBeforeConsumption);

  const sources=new URLSearchParams({agent_task_id:task.id,package_digest:pending.packageDigest,release_id:releaseId});
  f.store.update('release',releaseId,PROJECT,{reviewDigest:undefined});
  assert.deepEqual((await f.call('/data-services/sources?'+sources)).body,[]);
  f.store.update('release',releaseId,PROJECT,{reviewDigest:releaseRecord.reviewDigest});
  const event=complete.monitoring[0];
  f.store.update('monitor_event',event.eventId,PROJECT,{observedAt:'2000-01-01T00:00:00.000Z'});
  const checkpointBytes=readFileSync(checkpoint,'utf8');
  assert.equal((await f.call(receiptPath)).body.monitoring.status,'UNCONFIRMED');
  assert.deepEqual(await readBatchArchive(archiveClient,{requestId:archiveRequestId,source:boundReport}),recoveredArchive);
  assert.deepEqual((await f.call('/data-services/sources?'+sources)).body,[]);
  assert.equal((await cli('v3-publish',['--reconcile'])).reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
  await cli('v3-consumption',secondConsumption.flags,1);
  assert.equal(readFileSync(checkpoint,'utf8'),checkpointBytes);

  {
    const nextPath=join(f.directory,'next-case.json'), inspectionPath=join(f.directory,'next-inspection.json'),
      windowPath=join(f.directory,'next-window.json');
    const firstCompletionBytes=readFileSync(completionFile);
    const nextCli=async(action,flags=[],exit=0,path=nextPath)=>{
      requests.length=0;
      let value,message;
      const code=await runV2Cli(['agent',action,'--checkpoint',path,...flags],{},
        {client,output:line=>{value=JSON.parse(line);},error:line=>{message=line;}});
      assert.equal(code,exit,message);
      return value;
    };
    const nextSource='a'.repeat(40);
    const preparation=['--first-checkpoint',checkpoint,'--completion-file',completionFile,'--source-revision',nextSource];
    const prepared=await nextCli('v3-prepare-next',preparation);
    assert.equal(prepared.caseId,'v3-fresh--cash-change');
    assert.equal(prepared.evaluationRunId,run.evaluationRunId);
    const otherPath=join(f.directory,'same-next-case.json');
    await nextCli('v3-prepare-next',preparation,0,otherPath);
    const binding=await nextCli('v3-start',['--window-binding']);
    assert.equal(binding.requestKeyHash,(await nextCli('v3-start',['--window-binding'],0,otherPath)).requestKeyHash);
    assert.equal(binding.previousCase.reserveCny,64);
    assert.equal(binding.previousCase.completionDigest,completion.completionDigest);
    const inspection=fixtureFirstCloudInspection(nextSource,'b'.repeat(40));
    writeFileSync(inspectionPath,JSON.stringify(inspection),{mode:0o600});
    const runtimeDigest=developmentRequestDigest(binding.requestKeyHash,binding.requestBodyHash);
    f.alignWallClock();
    const startsAt=new Date(f.now()).toISOString(), expiresAt=new Date(f.now()+60000).toISOString();
    Object.assign(f.env,{V2_FC_PUBLIC_READ_ONLY:'false',V2_FC_PUBLIC_WRITE_SCOPE:'DEVELOPMENT_ONLY',
      V2_PUBLIC_DEVELOPMENT_STARTS_AT:startsAt,V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:expiresAt,
      V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST:runtimeDigest});
    await f.restart();
    const validWindow={protocol:nextCloudWindowReceiptProtocol,checkpoint:binding,approvalDigest:'d'.repeat(64),startsAt,expiresAt,
      application:{...cloudWindowApplicationBinding(inspection,binding),crc64:'123456789'},
      bill:{month,checkedAt:startsAt,spendCny:20,recordCount:1,pagesDigest:'e'.repeat(64),unsettledReserveCny:64,maxIncrementCny:2}};
    const approve=['--window-file',windowPath,'--application-file',inspectionPath,'--bill-file',billPath,'--confirm'];
    writeBill(64);
    const nextPreparedBytes=readFileSync(nextPath,'utf8');
    await nextCli('v3-start',confirm,1);
    assert.deepEqual(requests,[]);
    writeFileSync(windowPath,JSON.stringify({...validWindow,protocol:firstCloudWindowReceiptProtocol}),{mode:0o600});
    await nextCli('v3-start',approve,1);
    assert.deepEqual(requests,[]);
    writeFileSync(windowPath,JSON.stringify(validWindow));
    assert.equal((await f.call('/agent/tasks',{...taskInput,contextId:'cash-change'},randomUUID())).body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
    const preparedState=JSON.parse(nextPreparedBytes);
    const requestKey=preparedState.outcomes[0].actions.agent.key;
    assert.equal((await f.call('/agent/tasks',{...taskInput,contextId:'cash-change'},requestKey)).body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
    assert.equal(readFileSync(nextPath,'utf8'),nextPreparedBytes);
    const beforeNext=f.counts(), beforeNextQueues=f.queueCounts();
    await nextCli('v3-start',approve,1);
    assert.deepEqual(requests,[{path:'/status?include=session',method:'GET'}]);
    assert.equal(readFileSync(nextPath,'utf8'),nextPreparedBytes);
    // The first fixture used its four-run cap. Reopen the fixture with a
    // separately provisioned allowance while keeping all recorded usage.
    f.env.V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT='8';
    await f.restart();
    loseNextReceipt=true;
    assert.equal((await nextCli('v3-start',approve)).reason,'RECONCILE_ORIGINAL_CREATION');
    assert.deepEqual(requests,[{path:'/status?include=session',method:'GET'},{path:'/v2/',method:'GET'},{path:'/agent/tasks',method:'POST'}]);
    assert.equal((await nextCli('v3-start',approve)).reason,'RECONCILE_ORIGINAL_CREATION');
    assert.deepEqual(requests,[]);
    const uncertainPath=join(f.directory,'next-case-uncertain-creation.json');
    writeFileSync(uncertainPath,readFileSync(nextPath),{mode:0o600});
    await f.restart();
    const recovered=await nextCli('v3-start',['--reconcile']);
    assert.equal(recovered.status,'CREATION_CONFIRMED');
    assert.equal(recovered.taskId,acceptedNextTaskId);
    assert.deepEqual(requests,[{path:'/auth/session',method:'GET'},{path:'/agent/requests/'+requestKey,method:'GET'}]);
    assert.equal(f.store.list('agent',PROJECT).filter(item=>item.contextId==='cash-change').length,1);
    assert.deepEqual(f.counts(),beforeNext);

    const nextTaskPath='/agent/tasks/'+recovered.taskId;
    const original=(await f.call(nextTaskPath)).body;
    assert.equal(original.id,recovered.taskId);
    assert.equal(original.contextId,'cash-change');
    const nextDefinition=liveLifecyclePlan(2,{contractId:currentLiveLifecycleContract.id}).selectedCases[1];
    const measure=process.env.SHUDUO_TEST_LOCAL_SPARK_WORKBENCH==='true';
    const signed=await developWorkbenchInBackground(t,f,nextTaskPath,original,nextDefinition,measure);
    const nextRun=f.store.get('run',signed.current.runId,PROJECT);
    const nextPackage=f.store.get('delivery_package',signed.preparedFiles.body.packageId,PROJECT);
    assert.deepEqual(nextRun.rows,cashChangeConsumerRows);
    assert.equal(nextPackage.manifest.source.runId,nextRun.id);
    assert.equal(nextPackage.manifest.source.revisionId,signed.current.revisionId);
    assert.equal(Object.keys(nextPackage.files).length,8);
    assert.equal((await f.call(nextTaskPath+'/publication',{})).body.code,'PUBLIC_DEVELOPMENT_SCOPE_DENIED');

    f.env.V2_FC_PUBLIC_READ_ONLY='true';
    delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
    delete f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST;
    await f.restart();
    assert.equal((await f.call(nextTaskPath+'/advance',{expectedVersion:signed.current.version})).status,403);
    const recoveredReadOnly=await nextCli('v3-start',['--reconcile'],0,uncertainPath);
    assert.equal(recoveredReadOnly.status,'CREATION_CONFIRMED');
    assert.equal(recoveredReadOnly.taskId,recovered.taskId);
    assert.deepEqual(requests,[{path:'/auth/session',method:'GET'},{path:'/agent/requests/'+requestKey,method:'GET'}]);
    const delivery=await nextCli('v3-inspect',['--workbench','--delivery-request-id',signed.deliveryRequestId]);
    assert.equal(delivery.delivery.id,signed.preparedFiles.body.id);
    assert.equal(delivery.delivery.packageDigest,nextPackage.digest);
    assert.ok(requests.every(request=>request.method==='GET'));
    assert.equal(f.store.list('agent',PROJECT).filter(item=>item.contextId==='cash-change').length,1);
    assert.deepEqual(f.counts(),{modelCalls:beforeNext.modelCalls+2,jobCreates:beforeNext.jobCreates+2});
    assert.equal(f.queueCounts().jobWriteAttempts,beforeNextQueues.jobWriteAttempts+2);
    assert.equal(f.queueCounts().cancellationWrites,beforeNextQueues.cancellationWrites);
    const joined=await cli('v3-run',['--completion-file',completionFile,'--next-checkpoint',nextPath]);
    assert.equal(joined.cases[1].creationStatus,'CONFIRMED');
    assert.equal(joined.cases[1].developmentDriverEvidence.developmentRunId,nextRun.id);
    assert.deepEqual(joined.cases[1].developmentDriverEvidence.attempts,signed.drivers);
    assert.equal(joined.cases[1].deliveryPreparationEvidence.trigger,'SIGNED_BACKGROUND_EVENT');
    assert.equal(joined.verifiedCloudCaseCount,0);
    assert.equal(JSON.parse(readFileSync(nextPath,'utf8')).startedAt,preparedState.startedAt);
    assert.equal(readFileSync(checkpoint,'utf8'),checkpointBytes);
    assert.deepEqual(readFileSync(completionFile),firstCompletionBytes);
  }
});

test('one invited development consent prepares and rehearses the original package in the background',async t=>{
  const reproduction=holdingsLoopbackReproduction();
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,contextualModel:true,reproduction});
  const definition=liveLifecyclePlan(reproduction?2:1,{contractId:currentLiveLifecycleContract.id}).selectedCases.at(-1);
  const key=randomUUID(),native={message:definition.request,sql:definition.seedSql,contextId:definition.contextId};
  const body=reproduction?native:{...native,sql:'SELECT 1 AS pending',background:true,rehearseFiles:true};
  if(reproduction){
    f.env.V2_INVITED_HOLDINGS_SQL_STAGES='true';
    f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(native)));
    await f.restart();
  }else assert.equal((await f.call('/agent/tasks',{...body,background:false},key)).status,422);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  const taskId=created.body.id,route='/agent/tasks/'+taskId;
  let grant=created.body.background;
  if(reproduction){
    assert.equal(created.body.holdingsSqlProtocol,holdingsSqlStagesProtocol);
    assert.equal(await runV2Cli(['agent','enable-background','--id',taskId,'--version',String(created.body.version),
      '--confirm','--prepare-files','--rehearse-files'],{},{client:{request:async(path,options)=>{
        const response=await f.call(path,options.body);
        assert.equal(response.status,202,response.body.message);
        return response.body;
      }},output:line=>{grant=JSON.parse(line);},error:line=>assert.fail(line)}),0);
  } else {
    assert.equal(created.body.rehearsalRequested,true);
    const {rehearseFiles,...changed}=body;
    assert.equal((await f.call('/agent/tasks',changed,key)).status,409);
  }
  assert.equal(grant.prepareFiles,true);
  assert.equal(grant.rehearseFiles,true);
  assert.equal(f.wakes.length,1);
  assert.equal((await f.privateCall(f.wakes[0])).status,200);
  assert.equal((await f.privateCall(f.wakes[1])).status,200);
  const running=f.store.get('agent',taskId,PROJECT);
  const development=f.store.get('run',running.runId,PROJECT).remoteSubmission.prepared;
  const measure=Boolean(reproduction)||process.env.SHUDUO_TEST_LOCAL_SPARK_BACKGROUND_REHEARSAL==='true';
  const runtime=reproduction?runtimeConfig():undefined;
  f.complete(development,measure?await measuredSpark(t,f,development,'background development','SUCCEEDED',runtime):undefined);
  assert.equal((await f.privateCall(f.resultEvent(development.resultKey))).status,200);
  f.loseWake();
  const finish=f.wakes[2],unconfirmed=await f.privateCall(finish);
  assert.equal(unconfirmed.status,503,unconfirmed.body.message);
  const afterLost=(await f.call(route+'/background')).body;
  assert.equal(afterLost.rehearsalDispatch.state,'DELIVERY_UNKNOWN');
  assert.equal(afterLost.consumedEvents,3);
  const [original]=f.store.list('agent_delivery_task',PROJECT);
  assert.equal(original.packageDigest,afterLost.preparedDelivery.packageDigest);
  assert.equal(original.sourceRunId,running.runId);
  assert.equal(original.stage,'PACKAGE_READY');
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  const thawBefore=f.wakes.length,rehearsalEvent=f.wakes.at(-1);
  await f.restart();
  const recovered=await f.privateCall(finish);
  assert.equal(recovered.status,200,recovered.body.message);
  assert.equal(recovered.body.status,'COMPLETED');
  assert.deepEqual(recovered.body.rehearsalDispatch,{deliveryId:original.id,wakeId:afterLost.rehearsalDispatch.wakeId,state:'QUEUED'});
  assert.equal(recovered.body.consumedEvents,3);
  assert.equal(f.wakes.length,thawBefore);
  assert.equal(f.packageWrites(),1);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});

  const windowEnd=f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT;
  f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT=new Date(f.now()+120000).toISOString();
  await f.restart();
  assert.equal((await f.privateCall(rehearsalEvent)).status,403);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT=windowEnd;
  await f.restart();
  assert.equal((await f.privateCall(rehearsalEvent)).body.state,'BATCH_RESERVED');
  const reserved=f.store.get('agent_delivery_task',original.id,PROJECT);
  const work=reserved.remoteSubmission.prepared;
  assert.equal(reserved.rehearsalWakeId,afterLost.rehearsalDispatch.wakeId);
  assert.equal(reserved.packageId,original.packageId);
  assert.equal(reserved.packageDigest,original.packageDigest);
  assert.equal(work.job.jobId,reserved.verificationId);
  assert.equal((await f.privateCall(rehearsalEvent)).body.state,'REPLAYED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  f.complete(work,measure?await measuredSpark(t,f,work,'background file rehearsal','SUCCEEDED',runtime):undefined);
  assert.equal((await f.privateCall(f.resultEvent(work.resultKey))).body.state,'REHEARSAL_SETTLED');
  await f.restart();
  const saved=(await f.call('/agent/deliveries/'+original.id)).body;
  assert.equal(saved.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(saved.rehearsal.id,reserved.verificationId);
  assert.equal(saved.rehearsalInitiationEvidence.trigger,'SIGNED_BACKGROUND_EVENT');
  assert.equal(saved.rehearsalSettlementEvidence.trigger,'SIGNED_RESULT_EVENT');
  assert.equal((await f.privateCall(f.resultEvent(work.resultKey))).body.state,'REHEARSAL_ALREADY_SETTLED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.equal(f.store.list('delivery_verification',PROJECT).length,1);
  assert.equal(f.store.list('release',PROJECT).length,0);
  if(reproduction){
    const task=f.store.get('agent',taskId,PROJECT),bundle=f.store.get('delivery_package',original.packageId,PROJECT);
    writeFileSync(join(reproduction.outputDir,'acceptance.json'),JSON.stringify({
      scope:'LOCAL_MODEL_SPARK_WITH_SIGNED_EVENT_FIXTURE',model:task.attempts[0].model,modelCalls:f.counts().modelCalls,
      tokens:task.attempts[0].usage.total_tokens,sparkRuns:f.counts().jobCreates,packageFiles:Object.keys(bundle.files).length,
      developmentRunReused:bundle.manifest.source.runId===task.runId,originalRehearsalRetained:true,publicationCreated:false,
    })+'\n',{mode:0o600,flag:'wx'});
  }
});

test('signed background opt-in prepares one original package and recovers a lost artifact acknowledgement',async t=>{
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,contextualModel:true});
  const plan=liveLifecyclePlan(1,{contractId:currentLiveLifecycleContract.id}), [definition]=plan.selectedCases;
  const key=randomUUID(),body={message:definition.request,sql:definition.seedSql,contextId:definition.contextId};
  const bodyHash=sha256(JSON.stringify(body));
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),bodyHash);
  await f.restart();
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  const checkpoint=join(f.directory,'background-package-case.json'), evaluationRunId=randomUUID();
  const startedAt=new Date(f.now()-1000).toISOString(), actor=(await f.call('/auth/session')).body.user;
  writeFileSync(checkpoint,JSON.stringify({evaluationRunId,contract:plan.contract,startedAt,caseSetDigest:plan.caseSetDigest,
    caseLimit:1,origin:new URL(f.base).origin,projectId:PROJECT,reviewedSource:'a'.repeat(40),submission:{actorId:actor.id},
    outcomes:[{...liveCaseCheckpoint(definition,startedAt,plan.caseSetDigest,{contractId:plan.contract.id,evaluationRunId}),
      phase:'CODE_AND_DEBUG',status:'PAUSED',taskId:created.body.id,
      actions:{agent:{key,bodyHash,id:created.body.id,status:'CONFIRMED'}}}]}),{mode:0o600});
  const readOnlyClient={baseUrl:f.base,projectId:PROJECT,request:async(path,options)=>{
    assert.equal(options?.method??'GET','GET');
    const response=await f.call(path);
    assert.ok(response.status<300,response.body.message);
    return response.body;
  }};
  const cli=async(action,flags=[],expectedExit=0,path=checkpoint)=>{
    let output,error;
    assert.equal(await runV2Cli(['agent',action,'--checkpoint',path,...flags],{},{
      client:readOnlyClient,output:line=>{output=JSON.parse(line);},error:line=>{error=line;},
    }),expectedExit,error);
    return output;
  };
  const route='/agent/tasks/'+created.body.id, background=route+'/background';
  assert.equal((await f.call(background,{expectedVersion:created.body.version,prepareFiles:'true'})).status,422);
  assert.equal(f.wakes.length,0);
  let approval;
  const client={request:async(path,options)=>{
    const response=await f.call(path,options?.body);
    assert.ok(response.status<300,response.body.message);
    return response.body;
  }};
  assert.equal(await runV2Cli(['agent','enable-background','--id',created.body.id,'--version',String(created.body.version),
    '--confirm','--prepare-files'],{},{client,output:line=>{approval=JSON.parse(line);},error:line=>assert.fail(line)}),0);
  assert.equal(approval.prepareFiles,true);
  assert.equal(approval.preparedDelivery,undefined);
  const replayedOptIn=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:'agent_background_enable',arguments:{taskId:created.body.id,expectedVersion:created.body.version,confirm:true,prepareFiles:true},
  }},{client}));
  assert.equal(replayedOptIn.result.structuredContent.prepareFiles,true);
  assert.equal(f.wakes.length,1);
  const fire=event=>f.privateCall(event);
  assert.equal((await fire(f.wakes[0])).status,200);
  assert.equal((await fire(f.wakes[1])).status,200);
  const waiting=f.store.get('agent',created.body.id,PROJECT);
  const originalRun=f.store.get('run',waiting.runId,PROJECT);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,0);
  f.complete(originalRun.remoteSubmission.prepared);
  assert.equal((await fire(f.resultEvent(originalRun.remoteSubmission.prepared.resultKey))).status,200);
  const finishWake=f.wakes[2];
  f.loseArtifact();
  assert.equal((await fire(finishWake)).status,500);
  const [pending]=f.store.list('agent_delivery_task',PROJECT);
  assert.equal(pending.stage,'PACKAGE_PERSISTING');
  assert.equal(pending.sourceRunId,originalRun.id);
  assert.equal(pending.preparationTrigger,'SIGNED_BACKGROUND_EVENT');
  const unconfirmed=await cli('v3-inspect',['--workbench']);
  assert.equal(unconfirmed.delivery.storagePending,true);
  assert.equal(unconfirmed.delivery.preparationEvidence,undefined);
  assert.equal(f.packageWrites(),1);
  const counts=f.counts();
  assert.deepEqual(counts,{modelCalls:1,jobCreates:1});

  f.later(15*60000+1);
  await f.restart();
  assert.equal((await fire(finishWake)).body.status,'EXPIRED');
  assert.equal(f.packageWrites(),1);
  const version=f.store.get('agent',created.body.id,PROJECT).version;
  assert.equal((await f.call(background+'/resume',{expectedVersion:version})).status,403);
  // Only a separately scoped continuation window may resume a past grant.
  delete f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST;
  f.env.V2_PUBLIC_DEVELOPMENT_TASK_ID=created.body.id;
  await f.restart();
  assert.equal((await f.call(background+'/resume',{expectedVersion:version,confirmModelRetry:true})).status,422);
  const resumed=await f.call(background+'/resume',{expectedVersion:version});
  assert.equal(resumed.status,202,resumed.body.message);
  assert.equal(resumed.body.prepareFiles,true);
  assert.equal(resumed.body.consumedEvents,3);
  const retryWake=f.wakes[3];
  assert.notDeepEqual(retryWake,finishWake);
  assert.equal((await fire(finishWake)).body.state,'IGNORED_SUPERSEDED');
  const restored=await fire(retryWake);
  assert.equal(restored.status,200,restored.body.message);
  assert.equal(restored.body.status,'COMPLETED');
  const packageReceipt={deliveryId:pending.id,packageId:pending.packageId,packageDigest:pending.packageDigest,
    preparationTrigger:'SIGNED_BACKGROUND_EVENT'};
  assert.deepEqual(restored.body.preparedDelivery,packageReceipt);
  const status=(await f.call(background)).body;
  assert.deepEqual(status.preparedDelivery,packageReceipt);
  const task=(await f.call(route)).body;
  assert.deepEqual(task.background.preparedDelivery,packageReceipt);
  const evidence=(await f.call('/agent/requests/'+key+'/execution-evidence')).body;
  assert.deepEqual(evidence.originalDelivery,{id:pending.id,requestId:pending.preparationRequestId});
  assert.equal((await f.call('/agent/deliveries/'+pending.id)).body.preparationTrigger,'SIGNED_BACKGROUND_EVENT');
  const expectedPreparation={trigger:'SIGNED_BACKGROUND_EVENT',taskId:created.body.id,
    revisionId:pending.sourceRevisionId,revisionHash:pending.sourceSqlHash,
    developmentRunId:originalRun.id,deliveryId:pending.id,packageId:pending.packageId,packageDigest:pending.packageDigest};
  assert.deepEqual((await cli('v3-inspect')).delivery.preparationEvidence,expectedPreparation);
  const confirmedBytes=readFileSync(checkpoint,'utf8');
  assert.deepEqual(JSON.parse(confirmedBytes).outcomes[0].actions.delivery.preparationEvidence,expectedPreparation);
  const report=await cli('v3-run');
  assert.deepEqual(report.cases[0].deliveryPreparationEvidence,expectedPreparation);
  assert.equal(report.verifiedCloudCaseCount,0);
  assert.equal((await cli('v3-review')).reason,'CLOUD_REHEARSAL_PENDING');
  const grant=f.store.get('agent_background',pending.preparationRequestId,PROJECT);
  f.store.update('agent_background',grant.id,PROJECT,{preparedDelivery:{...grant.preparedDelivery,packageDigest:'0'.repeat(64)}});
  assert.equal((await cli('v3-inspect')).delivery.status,'UNCONFIRMED');
  assert.equal((await cli('v3-review')).reason,'ORIGINAL_DELIVERY_PREPARATION_MISMATCH');
  assert.equal(readFileSync(checkpoint,'utf8'),confirmedBytes);
  f.store.update('agent_background',grant.id,PROJECT,{preparedDelivery:grant.preparedDelivery});
  const invalid=JSON.parse(confirmedBytes), invalidPath=join(f.directory,'wrong-background-source.json');
  invalid.outcomes[0].actions.delivery.preparationEvidence.revisionId=randomUUID();
  writeFileSync(invalidPath,JSON.stringify(invalid),{mode:0o600});
  await cli('v3-run',[],1,invalidPath);
  assert.equal(f.store.get('agent_delivery_task',pending.id,PROJECT).stage,'PACKAGE_READY');
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,1);
  const [artifact]=f.store.list('delivery_package',PROJECT);
  assert.equal(artifact.id,pending.packageId);
  assert.equal(Object.keys(artifact.files).length,8);
  assert.equal((await fire(retryWake)).body.state,'INACTIVE');
  assert.deepEqual(f.counts(),counts);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  assert.equal(f.store.list('release',PROJECT).length,0);
});

test('an invited derived task progresses on original events after client disconnect and controller reopen',async t=>{
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,contextualModel:true});
  const definition=liveLifecyclePlan(11,{contractId:currentLiveLifecycleContract.id}).selectedCases.at(-1);
  const owner=(await f.call('/auth/session')).body.user.id;
  const source=seedContextDerivation(f.store,PROJECT,{actorId:owner});
  const originalParent=f.store.get('agent',source.task.id,PROJECT);
  const key=randomUUID(), contextId=definition.contextId;
  const body=agentContextDerivationBody({message:definition.request,sql:source.sql,contextId,derivation:source.derivation});
  const start=Math.max(f.now(),Date.parse(source.task.createdAt)+1);
  f.later(start-f.now());
  Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(start).toISOString(),
    V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(start+3600000).toISOString(),
    V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST:developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)))});
  await f.restart();
  assert.equal((await f.call('/agent/tasks',{...body,background:true},key)).body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202);
  const {id,version,derivedFrom}=created.body;
  const route=`/agent/tasks/${id}`;
  assert.equal(derivedFrom.revisionId,source.revision.id);
  assert.equal((await f.call(`/agent/tasks/${source.task.id}/background`,{expectedVersion:originalParent.version})).status,403);
  const delegated=await f.call(route+'/background',{expectedVersion:version,maxEvents:3});
  assert.equal(delegated.status,202);
  assert.equal(delegated.body.status,'ACTIVE');
  assert.equal(f.wakes.length,1);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});

  // The public client's connection is closed. Only private object events drive execution.
  const initialStore=f.store;
  await f.restart();
  assert.notEqual(f.store,initialStore);
  assert.equal((await f.privateCall(f.wakes[0])).status,200);
  assert.equal((await f.privateCall(f.wakes[0])).status,200);
  assert.equal(f.wakes.length,2);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
  assert.equal((await f.privateCall(f.wakes[1])).status,200);
  const waiting=f.store.get('agent',id,PROJECT);
  assert.equal(waiting.stage,'WAITING_FOR_RUN');
  assert.notEqual(waiting.runId,source.run.id);
  const prepared=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
  const family=validationFamilyForContext(contextId);
  const measured=process.env.SHUDUO_TEST_LOCAL_SPARK_DERIVATION_RECOVERY==='true';
  f.complete(prepared,measured?await measuredSpark(t,f,prepared,'derived event recovery'):{
    status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
    rows:getContext(contextId).expected,validation:{passed:true,contractId:family.id,
      regressions:family.contextIds.map(value=>({contextId:value,passed:true}))},
  });
  const callback=structuredClone(f.wakes[1]);
  callback.events[0].oss.object.key=prepared.resultKey;
  await f.restart();
  assert.equal((await f.privateCall(callback)).status,200);
  assert.equal((await f.privateCall(callback)).status,200);
  assert.equal(f.wakes.length,3);
  assert.equal((await f.privateCall(f.wakes[2])).status,200);
  assert.equal((await f.privateCall(f.wakes[2])).status,200);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  const settled=f.store.get('agent',id,PROJECT), savedRun=f.store.get('run',waiting.runId,PROJECT);
  assert.equal(settled.status,'SUCCEEDED');
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,0);
  assert.equal(settled.revisionId,waiting.revisionId);
  assert.deepEqual(settled.derivedFrom,derivedFrom);
  assert.equal(savedRun.validation.passed,true);
  assert.equal(savedRun.validation.contractId,family.id);

  f.expire();
  await f.restart();
  const recovered=await f.call('/agent/requests/'+key), evidence=await f.call('/agent/requests/'+key+'/execution-evidence');
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.id,id);
  assert.equal(recovered.body.runId,waiting.runId);
  assert.equal(recovered.body.background.status,'COMPLETED');
  assert.equal(recovered.body.background.consumedEvents,3);
  assert.equal(evidence.body.status,'EXECUTION_RECORDED');
  assert.deepEqual(evidence.body.derivedFrom,derivedFrom);
  assert.equal(evidence.body.development.runId,waiting.runId);
  assert.equal(evidence.body.development.revisionId,waiting.revisionId);
  assert.equal(evidence.body.fullLifecycleE2E,false);
  assert.deepEqual(f.store.get('run',waiting.runId,PROJECT),savedRun);
  assert.deepEqual(f.store.get('agent',source.task.id,PROJECT),originalParent);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  assert.equal(f.queueCounts().jobWriteAttempts,1);
});

test('invited registered holdings keep their compiled SQL protocol after controller restart', async t => {
  const projection='SELECT position_id, client_id, security_code, market_value FROM authorized_positions';
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,
    stableOrigin:true,holdingsRowsFixture:projection});
  const contextId='stock-cash-cash-change';
  const body={message:'核对虚构股票持仓与现金，不计入其他品类',sql:'SELECT 1',contextId};
  f.env.V2_INVITED_HOLDINGS_SQL_STAGES='true';
  await f.restart();
  const unbound=await f.call('/agent/tasks',body,randomUUID());
  assert.equal(unbound.status,202);
  assert.equal(unbound.body.holdingsSqlProtocol,undefined);

  const key=randomUUID();
  const starts=Math.max(f.now(),Date.parse(unbound.body.createdAt)+1);
  f.later(starts-f.now());
  f.env.V2_PUBLIC_DEVELOPMENT_STARTS_AT=new Date(starts).toISOString();
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
  await f.restart();
  assert.equal((await f.call('/agent/tasks',{...body,message:'改用其他范围'},key)).status,403);
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  assert.equal(created.body.holdingsSqlProtocol,holdingsSqlStagesProtocol);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  delete f.env.V2_INVITED_HOLDINGS_SQL_STAGES;
  await f.restart();
  assert.equal((await f.call('/agent/tasks',body,key)).body.id,created.body.id);
  const path='/agent/tasks/'+created.body.id;
  const advance=task=>f.call(path+'/advance',{expectedVersion:task.version});
  const generated=await advance(created.body);
  assert.equal(generated.body.stage,'READY_FOR_RUN',generated.body.error);
  const revision=f.store.get('revision',generated.body.revisionId,PROJECT);
  const expectedSql=compileHoldingsRows(projection,{stockOnly:true});
  assert.equal(revision.sql,expectedSql);
  assert.deepEqual(revision.holdingsSqlGeneration,{protocol:holdingsSqlStagesProtocol,
    basisDigest:generated.body.requirements.basis.digest,positionRowsSql:projection,sqlHash:sha256(expectedSql)});
  await f.restart();
  const incorrect={...revision.holdingsSqlGeneration,basisDigest:'f'.repeat(64)};
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:incorrect});
  assert.equal((await advance(generated.body)).body.code,'HOLDINGS_SQL_GENERATION_CHANGED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:revision.holdingsSqlGeneration});
  const waiting=await advance(generated.body);
  assert.equal(waiting.body.stage,'WAITING_FOR_RUN');
  const run=f.store.get('run',waiting.body.runId,PROJECT);
  const prepared=run.remoteSubmission.prepared;
  assert.equal(JSON.parse(prepared.job.body).sql,expectedSql);
  const family=validationFamilyForContext(contextId);
  f.complete(prepared,process.env.SHUDUO_TEST_LOCAL_SPARK_INVITED_HOLDINGS==='true'
    ? await measuredSpark(t,f,prepared,'invited holdings protocol recovery')
    : {status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
      rows:getContext(contextId).expected,validation:{passed:true,contractId:family.id,
        regressions:family.contextIds.map(value=>({contextId:value,passed:true}))}});
  await f.restart();
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:incorrect});
  assert.equal((await advance(waiting.body)).body.code,'HOLDINGS_SQL_GENERATION_CHANGED');
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:revision.holdingsSqlGeneration});
  const completed=await advance(waiting.body);
  assert.equal(completed.body.status,'SUCCEEDED',completed.body.error);
  assert.equal(completed.body.runId,run.id);
  assert.equal(completed.body.revisionId,revision.id);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
});

test('invited structured holdings derivation reaches the original batch through signed events after client disconnect', async t => {
  const reproduction=holdingsLoopbackReproduction();
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,reproduction,
    holdingsRowsFixture:'SELECT p.position_id, p.client_id, p.security_code, p.market_value FROM authorized_positions p'});
  const contextId='stock-cash-equal-value-positions', context=getContext(contextId);
  const owner=(await f.call('/auth/session')).body.user.id;
  const parent=seedContextDerivation(f.store,PROJECT,{actorId:owner,contextId:'equal-value-positions'});
  const originalParent=f.store.get('agent',parent.task.id,PROJECT);
  const definition=liveLifecyclePlan(20,{contractId:currentLiveLifecycleContract.id}).selectedCases
    .find(item=>item.id==='v3-change--equal-value-positions--stock-cash-equal-value-positions');
  assert.ok(definition);
  const key=randomUUID();
  const body=agentContextDerivationBody({message:definition.request,sql:parent.sql,contextId,derivation:parent.derivation});
  const starts=Math.max(f.now(),Date.parse(originalParent.createdAt)+1);
  f.later(starts-f.now());
  Object.assign(f.env,{
    V2_INVITED_HOLDINGS_SQL_STAGES:'true',
    V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(starts).toISOString(),
    V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST:developmentRequestDigest(sha256(key),sha256(JSON.stringify(body))),
  });
  await f.restart();
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  assert.equal(created.body.holdingsSqlProtocol,holdingsSqlStagesProtocol);
  const id=created.body.id;
  const delegated=await f.call('/agent/tasks/'+id+'/background',{expectedVersion:created.body.version,maxEvents:3});
  assert.equal(delegated.status,202);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});

  // Closing the last HTTP connection leaves only the saved grant and object events.
  delete f.env.V2_INVITED_HOLDINGS_SQL_STAGES;
  await f.restart();
  const firstWake=f.wakes[0];
  assert.equal((await f.privateCall(firstWake)).status,200);
  assert.equal(f.store.get('agent',id,PROJECT).stage,'READY_FOR_RUN');
  assert.equal((await f.privateCall(firstWake)).status,200);
  const secondWake=f.wakes[1];
  await f.restart();
  assert.equal((await f.privateCall(secondWake)).status,200);
  const waiting=f.store.get('agent',id,PROJECT);
  assert.equal(waiting.stage,'WAITING_FOR_RUN');
  const revision=f.store.get('revision',waiting.revisionId,PROJECT), generation=revision.holdingsSqlGeneration;
  const prepared=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
  assert.equal(revision.sql,compileHoldingsRows(generation.positionRowsSql,{stockOnly:true}));
  assert.equal(generation.basisDigest,waiting.requirements.basis.digest);
  assert.equal(generation.sqlHash,sha256(revision.sql));
  assert.equal(JSON.parse(prepared.job.body).sql,revision.sql);
  const family=validationFamilyForContext(contextId);
  const result=reproduction ? await measuredSpark(t,f,prepared,'invited holdings derivation') : {
    status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
    rows:context.expected,validation:{passed:true,contractId:family.id,
      regressions:family.contextIds.map(value=>({contextId:value,passed:true}))},
  };
  const values=rows=>rows.toSorted((a,b)=>a.client_id.localeCompare(b.client_id))
    .map(row=>[row.client_id,Number(row.holding_market_value),Number(row.available_cash),Number(row.total_assets),Number(row.security_count)]);
  assert.deepEqual(values(result.rows),values(context.expected));
  f.complete(prepared,result);
  const callback=f.resultEvent(prepared.resultKey);
  await f.restart();
  assert.equal((await f.privateCall(callback)).status,200);
  assert.equal((await f.privateCall(callback)).status,200);
  assert.equal(f.wakes.length,3);
  assert.equal((await f.privateCall(f.wakes[2])).status,200);
  assert.equal((await f.privateCall(f.wakes[2])).status,200);

  const agentPath='/agent/tasks/'+id;
  const completedBackground=(await f.call(agentPath+'/background')).body;
  assert.equal(completedBackground.status,'COMPLETED');
  assert.equal(completedBackground.consumedEvents,3);
  const preparation=(await f.call(agentPath+'/workflow')).body.preparationSource;
  assert.equal(preparation?.revisionId,revision.id);
  const deliveryKey=randomUUID(), invalid={...generation,positionRowsSql:'SELECT 1 FROM authorized_positions'};
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:invalid});
  const rejected=await f.call(agentPath+'/prepare-delivery',{expectedSource:preparation},deliveryKey);
  assert.equal(rejected.body.code,'HOLDINGS_SQL_GENERATION_CHANGED');
  assert.equal(f.store.list('delivery_package',PROJECT).length,0);
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:generation});
  const delivery=await f.call(agentPath+'/prepare-delivery',{expectedSource:preparation},deliveryKey);
  assert.equal(delivery.status,202,delivery.body.message);
  const bundle=f.store.get('delivery_package',delivery.body.packageId,PROJECT);
  assert.equal(Object.keys(bundle.files).length,8);
  assert.deepEqual(bundle.manifest.source.holdingsCompilation,generation);
  assert.deepEqual(validateDeliveryPackage(bundle,bundle.digest).source.holdingsCompilation,generation);
  const changed=structuredClone(bundle);
  changed.manifest.source.holdingsCompilation=invalid;
  changed.digest=computeManifestDigest(changed.manifest);
  assert.throws(()=>validateDeliveryPackage(changed,changed.digest),/持仓明细无法还原/);

  const advancePath='/agent/deliveries/'+delivery.body.id+'/advance';
  const queued=await f.call(advancePath,{expectedVersion:delivery.body.version,
    rehearsal:{packageId:bundle.id,packageDigest:bundle.digest},dispatchInBackground:true});
  assert.equal(queued.status,202,queued.body.message);
  assert.equal(queued.body.rehearsalBackground.state,'QUEUED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  const rehearsalWake=f.wakes.at(-1);
  await f.restart();
  assert.equal((await f.privateCall(rehearsalWake)).body.state,'BATCH_RESERVED');
  assert.equal((await f.privateCall(rehearsalWake)).body.state,'REPLAYED');
  const reserved=f.store.get('agent_delivery_task',delivery.body.id,PROJECT);
  const rehearsalJob=reserved.remoteSubmission.prepared, rehearsalInput=JSON.parse(rehearsalJob.job.body);
  assert.equal(rehearsalJob.job.jobId,reserved.verificationId);
  assert.equal(rehearsalInput.sql,bundle.files['main.sql']);
  assert.equal(rehearsalInput.testSql,bundle.files['tests.sql']);
  f.complete(rehearsalJob,{...result,testSqlValidation:{passed:true,sqlHash:sha256(rehearsalInput.testSql)}});
  const rehearsalEvent=f.resultEvent(rehearsalJob.resultKey);
  f.expire();
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restartWithExpiredReadiness();
  assert.equal((await f.privateCall(rehearsalEvent)).body.state,'REHEARSAL_SETTLED');
  assert.equal((await f.privateCall(rehearsalEvent)).body.state,'REHEARSAL_ALREADY_SETTLED');
  const verification=f.store.get('delivery_verification',reserved.verificationId,PROJECT);
  assert.equal(verification.settlementEvidence.trigger,'SIGNED_RESULT_EVENT');
  assert.equal(verification.packageDigest,bundle.digest);
  const reviewPath=agentReviewEvidencePath({taskId:id,deliveryId:delivery.body.id,requestSha256:sha256(body.message)});
  const approvalBasis=(await f.call(reviewPath)).body;
  assert.equal(approvalBasis.status,'REVIEW_EVIDENCE_READY',approvalBasis.reason);
  assert.equal(approvalBasis.delivery.verificationId,reserved.verificationId);
  assert.equal(approvalBasis.delivery.packageDigest,bundle.digest);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  f.store.update('delivery_verification',verification.id,PROJECT,{mode:'LOCAL_REPLAY_OF_REMOTE_PLAN'});
  assert.equal((await f.call(reviewPath)).body.status,'UNCONFIRMED');
  f.store.update('delivery_verification',verification.id,PROJECT,{mode:verification.mode});
  const saved=(await f.call('/agent/requests/'+key)).body;
  const evidence=(await f.call('/agent/requests/'+key+'/execution-evidence')).body;
  assert.equal(saved.status,'SUCCEEDED');
  assert.equal(saved.id,id);
  assert.equal(saved.revisionId,revision.id);
  assert.equal(saved.runId,waiting.runId);
  assert.deepEqual(saved.derivedFrom,waiting.derivedFrom);
  assert.deepEqual(f.store.get('agent',parent.task.id,PROJECT),originalParent);
  assert.equal(evidence.status,'EXECUTION_RECORDED');
  assert.equal(evidence.development.runId,waiting.runId);
  assert.deepEqual(evidence.developmentDrivers,[{attempt:1,modelTrigger:'SIGNED_BACKGROUND_EVENT',
    spark:{runId:waiting.runId,submissionTriggers:['SIGNED_BACKGROUND_EVENT']}}]);
  const workflow=await f.call(agentPath+'/workflow');
  assert.equal(workflow.status,200);
  const selection={taskId:id,contextId,revisionId:revision.id,runId:waiting.runId,manual:false};
  const review=(await checkedAgentWorkflow(workflow.body,selection)).holdingsSqlReview;
  assert.deepEqual(review,{revisionId:revision.id,positionRowsSql:generation.positionRowsSql});
  const tamperedWorkflow=structuredClone(workflow.body);
  tamperedWorkflow.package.manifest.source.holdingsCompilation=invalid;
  tamperedWorkflow.package.digest=computeManifestDigest(tamperedWorkflow.package.manifest);
  tamperedWorkflow.delivery.packageDigest=tamperedWorkflow.package.digest;
  await assert.rejects(()=>checkedAgentWorkflow(tamperedWorkflow,selection));
  f.store.update('delivery_package',bundle.id,PROJECT,{files:{...bundle.files,'main.sql':'SELECT 1'}});
  assert.equal((await f.call(agentPath+'/workflow')).status,422);
  f.store.update('delivery_package',bundle.id,PROJECT,{files:bundle.files});
  f.store.update('revision',revision.id,PROJECT,{holdingsSqlGeneration:invalid});
  assert.equal((await f.call(agentPath+'/workflow')).body.code,'HOLDINGS_SQL_GENERATION_CHANGED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.equal(f.queueCounts().jobWriteAttempts,2);
  if(reproduction)writeFileSync(join(reproduction.outputDir,'acceptance.json'),JSON.stringify({
    scope:'LOCAL_MODEL_SPARK_SIGNED_EVENT_REPRODUCTION', parent:'SYNTHETIC_SAVED_SOURCE',
    contextId, model:reproduction.model, modelCalls:1, tokens:saved.usedTokens, sparkRuns:1,
    sparkEngineVersion:result.engineVersion, sparkDurationMs:result.durationMs, assertions:result.validation.regressions.length,
    simulatedFileRehearsal:true, backgroundEvents:completedBackground.consumedEvents,
    sqlHash:generation.sqlHash, sameTaskVersionAndBatch:true, duplicateQueueSubmissions:0,
    formalCasesAdded:0,
  },null,2)+'\n',{mode:0o600,flag:'wx'});
});

async function prepareInvitedFundTask(t,{publication=false,staged=false,reproduction}={}) {
  const modelMode=publication||staged?'LIVE_MODEL':'SYNTHETIC_MODEL';
  const fundStagesFixture=staged?{
    positionRows:"SELECT p.position_id, p.portfolio_id, p.fund_code, p.market_value FROM fund_positions p JOIN authorized_portfolios a ON p.portfolio_id=a.portfolio_id WHERE p.trade_date='{{trade_date}}' AND p.currency='CNY'",
    allocationRows:"SELECT fund_code, underlying_id, asset_class, allocation_weight FROM fund_allocations WHERE trade_date='{{trade_date}}'",
    coveredAmounts:"SELECT f.portfolio_id, w.asset_class, f.fund_value * w.weight AS amount FROM fund_values f JOIN category_weights w ON f.fund_code=w.fund_code",
  }:undefined;
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,contextualModel:true,
    fundProviderFixture:publication||staged,fundStagesFixture,reproduction});
  const [otherId,contextId]=fundContextIds, context=getContext(contextId), other=getContext(otherId);
  const message='核对已登记交易日的组合敞口并保留未穿透余额', key=randomUUID();
  const basis=sqlRequirementBasis(message,context), binding=fundDeliveryBinding(contextId);
  const input={message,contextId,businessDate:context.businessDate,metrics:basis.metrics.map(metric=>metric.field)};
  const request=fundExecutionBody({input,requestId:key,basis});
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(request)));
  if(staged)f.env.V2_INVITED_FUND_SQL_STAGES='true';
  await f.restart();
  assert.equal((await f.call('/agent/fund-preparations',input,key)).status,403);
  f.env.V2_INVITED_FUND_DEVELOPMENT='true';
  await f.restart();
  assert.equal((await f.call('/status')).body.agentDevelopment.fundPilotAvailable,true);
  const guest=await (await fetch(f.base+'/status')).json();
  assert.equal(guest.agentDevelopment.fundPilotAvailable,undefined);
  assert.equal(guest.agentDevelopment.fundContexts,undefined);
  assert.equal((await f.call('/agent/fund-preparations',{...input,businessDate:other.businessDate},key)).body.code,'FUND_PREPARATION_DATE_MISMATCH');
  assert.equal((await f.call('/agent/fund-preparations',{...input,contextId:otherId,businessDate:other.businessDate},key)).status,403);
  assert.equal((await f.call('/agent/fund-preparations',input,randomUUID())).status,403);
  assert.equal(f.store.list('agent_fund_preparation',PROJECT).length,0);
  assert.equal((await f.call('/agent/tasks',request,key)).status,404);
  const prepared=await f.call('/agent/fund-preparations',input,key);
  assert.equal(prepared.status,201,prepared.body.message);
  assert.equal(prepared.body.scope,'PRIVATE_CLOUD_TEST');
  assert.equal(prepared.body.execution.inputDigest,binding.inputHash);
  assert.deepEqual(await f.call('/agent/fund-preparations',input,key).then(value=>value.body),prepared.body);
  assert.equal((await f.call('/agent/tasks',{...request,contextId:otherId},key)).status,403);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  const created=await f.call('/agent/tasks',request,key);
  assert.equal(created.status,202,created.body.message);
  assert.equal(created.body.mode,modelMode);
  assert.equal(created.body.fundPreparation.basisDigest,basis.digest);
  assert.equal((await f.call('/agent/tasks',request,key)).body.id,created.body.id);
  return {f,created,context,contextId,otherId,basis,binding,modelMode,request,key};
}

async function fundPilotJourney(t,{publication=false,staged=false,reproduction}={}) {
  const {f,created,context,contextId,otherId,basis,binding,modelMode,request,key}=await prepareInvitedFundTask(t,{publication,staged,reproduction});
  const path='/agent/tasks/'+created.body.id;
  const advance=task=>f.call(path+'/advance',{expectedVersion:task.version});
  if(staged){
    assert.equal(created.body.fundSqlProtocol,'shuduo-fund-sql-stages/v1');
    f.env.V2_INVITED_FUND_SQL_STAGES='false';
    await f.restart();
    assert.equal((await f.call('/agent/tasks',request,key)).body.id,created.body.id);
  }
  const generated=await advance(created.body);
  assert.equal(generated.body.stage,'READY_FOR_RUN');
  const revision=f.store.get('revision',generated.body.revisionId,PROJECT);
  if(staged){
    assert.equal(revision.fundSqlGeneration.basisDigest,basis.digest);
    assert.equal(revision.fundSqlGeneration.sqlHash,revision.hash);
    assert.equal(revision.hash,sha256(revision.sql));
    f.store.update('revision',revision.id,PROJECT,{fundSqlGeneration:{...revision.fundSqlGeneration,stageDigest:'0'.repeat(64)}});
    assert.equal((await advance(generated.body)).body.code,'FUND_SQL_GENERATION_CHANGED');
    assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
    f.store.update('revision',revision.id,PROJECT,{fundSqlGeneration:revision.fundSqlGeneration});
  }
  const waiting=await advance(generated.body);
  assert.equal(waiting.body.stage,'WAITING_FOR_RUN');
  const run=f.store.get('run',waiting.body.runId,PROJECT), queued=run.remoteSubmission.prepared;
  const packet=JSON.parse(queued.job.body);
  assert.equal(packet.context.businessDate,context.businessDate);
  assert.equal(packet.validationContexts[0].id,contextId);
  assert.match(packet.testSql,/Independent fund look-through assertions/);
  assert.equal(packet.sql,revision.sql);
  const fixtureResult={status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,
    inputEvidence:{protocol:'shuduo-spark-execution-input/v1',scope:'MANAGER_SCOPED_REGISTERED_TABLES',
      contextId,inputHash:binding.inputHash,schemaHash:binding.schemaHash,tableCount:3},
    rows:context.expected,testSqlValidation:{passed:true,sqlHash:sha256(packet.testSql)},durationMs:100};
  const assertionEvidence={protocol:'shuduo-securities-assertion-evidence/v1',verifierRevision:'fund-lookthrough-v1',contentHash:binding.assertionHash};
  fixtureResult.validation={passed:true,selectedPassed:true,assertionEvidence,
    regressions:[{contextId,passed:true,assertionEvidence,inputEvidence:fixtureResult.inputEvidence}]};
  const realSpark=Boolean(reproduction)||process.env.SHUDUO_TEST_LOCAL_SPARK_INVITED_FUND==='true';
  const legacyResult=!staged&&realSpark
    ? await runSpark(packet,{...runtimeConfig({}),artifactRoot:f.directory,retainArtifacts:false}) : fixtureResult;
  f.complete(queued,{...legacyResult,inputEvidence:{...legacyResult.inputEvidence,contextId:otherId}});
  assert.equal((await advance(waiting.body)).body.code,'REMOTE_SPARK_INVALID_RESULT');
  assert.equal(f.store.get('run',run.id,PROJECT).version,run.version);
  f.removeResult(queued);
  const worker=staged ? await f.executeQueuedWorker(queued,realSpark,'fund-development',fixtureResult) : undefined;
  const result=worker?.result??legacyResult;
  assert.equal(result.status,'SUCCEEDED');
  t.diagnostic(`Spark ${result.engineVersion}, registered fund assertions, ${result.rows.length} rows, ${result.durationMs} ms`);
  if(!worker)f.complete(queued,result);
  await f.restart();
  const done=await advance(waiting.body);
  assert.equal(done.body.status,'SUCCEEDED',done.body.message);
  assert.equal(done.body.runId,run.id);
  assert.equal((await f.call(path+'/workflow')).body.report.status,'PASSED');
  assert.equal((await f.call('/runs/'+run.id)).body.validation.assertionEvidence.contentHash,binding.assertionHash);
  const firstWorkflow=await f.call(path+'/workflow');
  const expectedSource=firstWorkflow.body.preparationSource;
  assert.equal(expectedSource.runId,run.id);
  assert.equal(expectedSource.revisionId,done.body.revisionId);
  assert.equal((await f.call(path+'/prepare-delivery',{},randomUUID())).status,422);
  assert.equal((await f.call(path+'/prepare-delivery',{expectedSource:{...expectedSource,runId:randomUUID()}},randomUUID())).status,409);
  const deliveryKey=randomUUID(), prepare=()=>f.call(path+'/prepare-delivery',{expectedSource},deliveryKey);
  f.removeResult(queued);
  assert.ok((await prepare()).status>=400);
  assert.equal(f.store.list('delivery_package',PROJECT).length,0);
  if(worker)worker.restoreResult();else f.complete(queued,result);
  const adapter={request:async (route,options={})=>{
    const response=await f.call(route,options.body,options.idempotencyKey);
    if(response.status>=400)throw Object.assign(Error(response.body.message),{status:response.status});
    return response.body;
  }};
  const sourceFile=join(f.directory,'exact-fund-source.json');
  writeFileSync(sourceFile,JSON.stringify(expectedSource),{mode:0o600});
  const cli=async (args,expectedCode=0)=>{
    let output;
    assert.equal(await runV2Cli(['agent',...args],{},{client:adapter,output:value=>{output=value;},error:()=>{}}),expectedCode);
    return output&&JSON.parse(output);
  };
  const mcp=async(name,args,expectError=false)=>{
    const response=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}},{client:adapter}));
    assert.equal(Boolean(response.error),expectError,response.error?.message);
    return response.result?.structuredContent;
  };
  const prepareArgs=['prepare-delivery','--id',created.body.id,'--source-file',sourceFile,'--request-id',deliveryKey];
  await cli(prepareArgs,1);
  const delivered=await cli([...prepareArgs,'--confirm']);
  assert.equal((await mcp('agent_delivery_prepare',{taskId:created.body.id,expectedSource,requestId:deliveryKey,confirm:true})).id,delivered.id);
  const delivery=await prepare();
  assert.equal(delivery.status,202,delivery.body.message);
  assert.equal(delivery.body.id,delivered.id);
  const workflowBefore=await f.call(path+'/workflow');
  const {package:pack}=await checkedAgentWorkflow(workflowBefore.body,{taskId:created.body.id,contextId,revisionId:done.body.revisionId,
    runId:run.id,fundPreparation:done.body.fundPreparation,manual:false});
  assert.equal(Object.keys(pack.files).length,8);
  assert.equal(pack.manifest.source.runId,run.id);
  assert.equal(pack.manifest.source.attribution.modelMode,modelMode);
  if(staged){
    assert.equal(pack.manifest.source.attribution.compilation.sqlHash,revision.hash);
    assert.equal(pack.manifest.source.attribution.compilation.stageDigest,revision.fundSqlGeneration.stageDigest);
    const review=workflowBefore.body.fundSqlReview;
    assert.deepEqual(review,{revisionId:revision.id,stages:revision.fundSqlGeneration.stages});
    const selection={taskId:created.body.id,contextId,revisionId:done.body.revisionId,
      runId:run.id,fundPreparation:done.body.fundPreparation,manual:false};
    const substituted=structuredClone(workflowBefore.body);
    substituted.fundSqlReview.stages.positionRows='SELECT * FROM different_positions';
    await assert.rejects(()=>checkedAgentWorkflow(substituted,selection));
    substituted.fundSqlReview={...review,revisionId:randomUUID()};
    await assert.rejects(()=>checkedAgentWorkflow(substituted,selection));
  }
  assert.equal(pack.manifest.source.fundDevelopment.testSqlDigest,sha256(pack.files['tests.sql']));
  assert.equal(pack.manifest.source.fundDevelopment.jobDigest,sha256(queued.serialized));
  assert.equal(pack.manifest.source.fundDevelopment.resultDigest,f.store.get('run',run.id,PROJECT).workerResultDigest);
  const advancePath='/agent/deliveries/'+delivery.body.id+'/advance';
  const exactPackage={packageId:pack.id,packageDigest:pack.digest};
  assert.equal((await f.call(advancePath,{expectedVersion:delivery.body.version})).status,422);
  assert.equal((await f.call(advancePath,{expectedVersion:delivery.body.version,rehearsal:{...exactPackage,packageDigest:'0'.repeat(64)}})).status,409);
  assert.equal(f.store.list('delivery_verification',PROJECT).length,0);
  await mcp('agent_delivery_advance',{deliveryTaskId:delivery.body.id,expectedVersion:delivery.body.version,rehearsal:exactPackage},true);
  f.lose();
  await cli(['advance-delivery','--id',delivery.body.id,'--version',String(delivery.body.version),'--package-id',pack.id,'--package-digest',pack.digest,'--confirm'],1);
  const pending=f.store.get('agent_delivery_task',delivery.body.id,PROJECT), rehearsal=pending.remoteSubmission.prepared;
  assert.notEqual(pending.verificationId,run.id);
  assert.equal(pending.stage,'FILE_REHEARSAL_SUBMITTING');
  const rehearsalPayload=JSON.parse(rehearsal.job.body);
  assert.equal(rehearsalPayload.context.businessDate,context.businessDate);
  assert.equal(rehearsalPayload.sql,pack.files['main.sql']);
  assert.equal(rehearsalPayload.testSql,pack.files['tests.sql']);
  const event=f.resultEvent(rehearsal.resultKey);
  const fileWorker=staged ? await f.executeQueuedWorker(rehearsal,realSpark,'fund-file-rehearsal',fixtureResult) : undefined;
  if(fileWorker)f.removeResult(rehearsal);
  f.expire();
  await f.restartWithExpiredReadiness();
  const resultBefore=f.queueCounts();
  assert.equal((await f.privateCall(event)).status,503);
  f.complete(rehearsal,{...result,inputEvidence:{...result.inputEvidence,contextId:otherId}});
  assert.equal((await f.privateCall(event)).status,409);
  assert.equal(f.store.get('agent_delivery_task',pending.id,PROJECT).stage,'FILE_REHEARSAL_SUBMITTING');
  const rehearsalResult=fileWorker?.result??(realSpark
    ? await runSpark(rehearsalPayload,{...runtimeConfig({}),artifactRoot:f.directory,retainArtifacts:false}) : fixtureResult);
  if(fileWorker)fileWorker.restoreResult();else f.complete(rehearsal,rehearsalResult);
  assert.equal((await f.privateCall(event)).body.state,'REHEARSAL_SETTLED');
  assert.equal((await f.privateCall(event)).body.state,'REHEARSAL_ALREADY_SETTLED');
  assert.equal(f.queueCounts().jobWriteAttempts,resultBefore.jobWriteAttempts);
  assert.equal(f.queueCounts().cancellationWrites,resultBefore.cancellationWrites);
  const finalWorkflow=await checkedAgentWorkflow((await f.call(path+'/workflow')).body,{taskId:created.body.id,contextId,
    revisionId:done.body.revisionId,runId:run.id,fundPreparation:done.body.fundPreparation,manual:false});
  assert.equal(finalWorkflow.delivery.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(finalWorkflow.verification.id,pending.verificationId);
  assert.equal(finalWorkflow.verification.testSqlValidation.passed,true);
  assert.equal(finalWorkflow.publication.available,false);
  const cliWorkflow=await cli(['workflow','--id',created.body.id]);
  const mcpWorkflow=await mcp('agent_development_workflow',{taskId:created.body.id});
  assert.equal(cliWorkflow.verification.id,pending.verificationId);
  assert.equal(mcpWorkflow.package.digest,pack.digest);
  if(staged){
    assert.deepEqual(cliWorkflow.fundSqlReview,finalWorkflow.fundSqlReview);
    assert.deepEqual(mcpWorkflow.fundSqlReview,finalWorkflow.fundSqlReview);
  }
  assert.equal((await f.call(publicationPreflightPath(created.body.id,{
    sourceKind:'AGENT',sourceRunId:run.id,packageDigest:pack.digest,verificationId:pending.verificationId}))).status,403);
  assert.equal((await f.call('/delivery/packages/'+pack.id)).status,200);
  t.diagnostic(`Same-date file rehearsal, ${rehearsalResult.rows.length} rows, ${rehearsalResult.durationMs} ms`);

  const otherAdmin={email:'other-fund-owner@example.invalid',password:'SyntheticJourney!2026',displayName:'其他虚构管理员'};
  f.addAdmin(otherAdmin);
  const otherLogin=await f.call('/auth/login',{email:otherAdmin.email,password:otherAdmin.password});
  assert.equal(otherLogin.status,200);
  const headers={cookie:otherLogin.cookies.map(value=>value.split(';')[0]).join('; ')};
  for(const protectedPath of [path, path+'/workflow', '/runs/'+run.id, '/revisions/'+done.body.revisionId,'/delivery/packages/'+pack.id,'/delivery/verifications/'+pending.verificationId]){
    assert.equal((await fetch(f.base+protectedPath,{headers})).status,403,protectedPath);
  }
  assert.equal((await (await fetch(f.base+'/status',{headers})).json()).agentDevelopment.fundContexts,undefined);
  f.expire();
  await f.restart();
  const expired=await f.call('/status');
  assert.equal(expired.body.agentDevelopment.fundPilotAvailable,undefined);
  assert.ok(expired.body.agentDevelopment.fundContexts.some(item=>item.id===contextId));
  assert.equal((await f.call(path+'/workflow')).body.report.status,'PASSED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.equal(f.store.list('release',PROJECT).length,0);

  return {f,context,contextId,otherId,path,created:done.body,pack,run,verificationId:pending.verificationId,
    fixtureResult,ownerViewHeaders:headers,workflowSelection:{taskId:done.body.id,contextId,
      revisionId:done.body.revisionId,runId:run.id,fundPreparation:done.body.fundPreparation,manual:false}};
}
test('an original invited fund request delegates signed development and one file rehearsal without changing its authorization',async t=>{
  const {f,created,context,contextId,binding,request,key}=await prepareInvitedFundTask(t,{staged:true});
  const {id,version}=created.body, path='/agent/tasks/'+id;
  assert.equal((await f.call('/agent/tasks',{...request,background:true,rehearseFiles:true},key)).status,403);
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
  const accepted=await f.call(path+'/background',{expectedVersion:version,prepareFiles:true,rehearseFiles:true});
  assert.equal(accepted.status,202,accepted.body.code);
  assert.equal(accepted.body.rehearseFiles,true);
  const fire=async event=>{
    const result=await f.privateCall(event);
    assert.equal(result.status,200,result.body.code??result.body.message);
    return result.body;
  };
  await f.restart();
  await fire(f.wakes[0]);
  await fire(f.wakes[1]);
  const waiting=f.store.get('agent',id,PROJECT);
  assert.equal(waiting.stage,'WAITING_FOR_RUN');
  const development=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
  const inputEvidence={protocol:'shuduo-spark-execution-input/v1',scope:'MANAGER_SCOPED_REGISTERED_TABLES',
    contextId,inputHash:binding.inputHash,schemaHash:binding.schemaHash,tableCount:3};
  const assertionEvidence={protocol:'shuduo-securities-assertion-evidence/v1',verifierRevision:'fund-lookthrough-v1',contentHash:binding.assertionHash};
  const signedResult=job=>({status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
    inputEvidence,rows:context.expected,testSqlValidation:{passed:true,sqlHash:sha256(JSON.parse(job.job.body).testSql)},
    validation:{passed:true,selectedPassed:true,assertionEvidence,regressions:[{contextId,passed:true,assertionEvidence,inputEvidence}]}});
  f.complete(development,signedResult(development));
  await f.restart();
  await fire(f.resultEvent(development.resultKey));
  assert.equal((await fire(f.wakes[2])).rehearsalDispatch.state,'QUEUED');
  assert.equal((await fire(f.wakes[3])).state,'BATCH_RESERVED');
  const [delivery]=f.store.list('agent_delivery_task',PROJECT),[bundle]=f.store.list('delivery_package',PROJECT);
  assert.equal(bundle.manifest.source.fundDevelopment.jobDigest,sha256(development.serialized));
  assert.equal(bundle.manifest.source.revisionId,waiting.revisionId);
  const rehearsal=delivery.remoteSubmission.prepared;
  assert.notEqual(rehearsal.job.jobId,development.job.jobId);
  f.complete(rehearsal,signedResult(rehearsal));
  await f.restart();
  const event=f.resultEvent(rehearsal.resultKey);
  assert.equal((await fire(event)).state,'REHEARSAL_SETTLED');
  assert.equal((await fire(event)).state,'REHEARSAL_ALREADY_SETTLED');
  const result=await f.call(path+'/workflow');
  assert.equal(result.body.delivery.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(result.body.verification.id,rehearsal.job.jobId);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.equal(f.store.list('release',PROJECT).length,0);
});
test('invited fund pilot binds one original request, approved trade date and signed Spark output',t=>fundPilotJourney(t));
test('invited staged fund preserves authored stages through signed Spark and cold delivery recovery',async t=>{
  const {f,path,created,pack,run,context,verificationId,workflowSelection}=await fundPilotJourney(t,{staged:true});
  const selector={sourceKind:'AGENT',sourceRunId:run.id,packageDigest:pack.digest,verificationId};
  f.later(1000);
  Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',V2_INVITED_FUND_PUBLICATION:'true',
    V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()-1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
    V2_PUBLIC_PUBLICATION_TASK_ID:created.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:pack.digest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verificationId,V2_PRIVATE_RELEASE_ENABLED:'true',
    V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-fictional-fund',V2_SCHEDULER_TICK_SECRET:'fictional-fund-authorization-1234567890'});
  await f.restart();
  const workflow=await checkedAgentWorkflow((await f.call(path+'/workflow')).body,workflowSelection);
  const response=await f.call(publicationPreflightPath(created.id,selector));
  assert.equal(response.status,200,response.body.message);
  const review=await checkedCloudPublicationPreflight(response.body,workflow);
  assert.equal(review.businessDate,context.businessDate);
  assert.equal(review.plannedBatchCount,2);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.equal(f.store.list('release',PROJECT).length,0);
});

async function fundReleaseJourney(t,{staged=false,reproduction}={}){
  const {f,context,otherId,path,created,pack,run,verificationId,fixtureResult,ownerViewHeaders,workflowSelection}
    =await fundPilotJourney(t,{publication:true,staged,reproduction});
  const measure=Boolean(reproduction)||process.env.SHUDUO_TEST_LOCAL_SPARK_INVITED_FUND==='true';
  const selector={sourceKind:'AGENT',sourceRunId:run.id,packageDigest:pack.digest,verificationId};
  const preflightPath=publicationPreflightPath(created.id,selector), publication=path+'/publication';
  const attestations={code:true,assertions:true,deliveryFiles:true,cloudScope:true}, key=randomUUID();
  f.later(1000);
  Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
    V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()-1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
    V2_PUBLIC_PUBLICATION_TASK_ID:created.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:pack.digest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verificationId,V2_PRIVATE_RELEASE_ENABLED:'true',
    V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-fictional-fund',V2_SCHEDULER_TICK_SECRET:'fictional-fund-authorization-1234567890'});
  await f.restart();
  assert.equal((await f.call(preflightPath)).status,403);
  f.env.V2_INVITED_FUND_PUBLICATION='true';
  await f.restart();
  const workflow=await checkedAgentWorkflow((await f.call(path+'/workflow')).body,workflowSelection);
  assert.equal(workflow.publication.available,true);
  assert.equal((await f.call('/auth/session')).body.publicationSource.status,'RESOLVED');
  assert.equal((await fetch(f.base+preflightPath,{headers:ownerViewHeaders})).status,403);
  assert.equal((await f.call(publicationPreflightPath(created.id,{...selector,packageDigest:'e'.repeat(64)}))).status,403);
  const saved=f.store.get('delivery_verification',verificationId,PROJECT);
  f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:'e'.repeat(64)});
  assert.equal((await f.call(preflightPath)).status,409);
  f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:saved.workerResultDigest});
  const preflight=await f.call(preflightPath);
  assert.equal(preflight.status,200,preflight.body.message);
  const checked=await checkedCloudPublicationPreflight(preflight.body,workflow);
  assert.equal(checked.businessDate,context.businessDate);
  assert.equal(preflight.body.basis.evidence.fund.rehearsal.resultDigest,saved.workerResultDigest);
  const counts=f.counts(), queue=f.queueCounts();
  assert.equal((await f.call(publication,{...selector,attestations},key)).status,422);
  assert.equal((await f.call(publication,{...selector,attestations,reviewDigest:'0'.repeat(64)},key)).status,409);
  assert.equal((await f.call(publication,{...selector,attestations:{...attestations,code:false},reviewDigest:checked.reviewDigest},key)).status,422);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  const body={...selector,attestations,reviewDigest:checked.reviewDigest};
  const accepted=await f.call(publication,body,key);
  assert.equal(accepted.status,202,accepted.body.message);
  assert.deepEqual((await f.call(publication,body,key)).body,accepted.body);
  assert.deepEqual((await f.call(publicationRequestReceiptPath(created.id,key))).body,accepted.body);
  assert.deepEqual(f.counts(),counts);
  assert.deepEqual(f.queueCounts(),queue);
  assert.equal(f.store.list('release_approval',PROJECT).length,1);
  const releaseId=accepted.body.release.id, ids=accepted.body.runs.map(x=>x.id);
  assert.deepEqual(accepted.body.runs.map(x=>x.status),['SCHEDULED','SCHEDULED']);
  const timer=(index,forged=false)=>{
    const triggerName=f.env.V2_PRIVATE_RELEASE_TRIGGER_NAMES,timestamp=String(f.now()),nonce=(index?'d':'c').repeat(24);
    const signed=JSON.stringify({releaseId,triggerName,expiresAt:f.now()+300000});
    return {triggerName,triggerTime:new Date(f.now()).toISOString(),payload:JSON.stringify({
      operation:'PRIVATE_RELEASE_TIMER_V1',timestamp,nonce,body:signed,
      signature:forged?'bad':signSchedulerTick({sharedSecret:f.env.V2_SCHEDULER_TICK_SECRET,timestamp,nonce,body:signed}),
    })};
  };
  assert.ok((await f.privateCall(timer(0,true))).status>=400);
  assert.deepEqual(f.counts(),counts);
  for (const [index,id] of ids.entries()) {
    f.later(index ? 61000 : 1000);
    const tick=timer(index);
    if(index===0)f.lose();
    const claimed=await f.privateCall(tick);
    assert.equal(claimed.status,index===0?500:200,claimed.body.message);
    const batch=f.store.get('release_run',id,PROJECT), prepared=batch.remoteSubmission.prepared, input=JSON.parse(prepared.job.body);
    assert.equal(input.context.businessDate,context.businessDate);
    assert.equal(input.sql,pack.files['main.sql']);
    assert.equal(input.testSql,pack.files['tests.sql']);
    assert.equal(batch.businessScheduledFor,checked.businessScheduledFor);
    const event=f.resultEvent(prepared.resultKey);
    if (index===0) {
      f.complete(prepared,{...fixtureResult,inputEvidence:{...fixtureResult.inputEvidence,contextId:otherId}});
      assert.equal((await f.privateCall(event)).status,409);
      assert.equal(f.store.get('release_run',id,PROJECT).status,'RUNNING');
      assert.equal(f.store.get('release_run',ids[1],PROJECT).status,'SCHEDULED');
    }
    if(staged)f.removeResult(prepared);
    const worker=staged ? await f.executeQueuedWorker(prepared,measure,'fund-release-'+(index+1),fixtureResult) : undefined;
    const result=worker?.result??(measure ? await runSpark(input,{...runtimeConfig({}),artifactRoot:f.directory,retainArtifacts:false}) : fixtureResult);
    assert.equal(result.status,'SUCCEEDED');
    t.diagnostic(`Fund signed release batch ${index+1}, Spark ${result.engineVersion}, ${result.rows.length} rows, ${result.durationMs} ms`);
    if (index===1) {
      f.env.V2_FC_PUBLIC_READ_ONLY='true';
      f.later(600001);
      await f.restartWithExpiredReadiness();
    }
    if(!worker)f.complete(prepared,result);
    assert.equal((await f.privateCall(event)).body.state,'RELEASE_BATCH_SETTLED');
    assert.equal((await f.privateCall(event)).body.state,'RELEASE_BATCH_ALREADY_SETTLED');
  }
  const receipt=await f.call(publicationRequestReceiptPath(created.id,key));
  assert.equal(receipt.body.monitoring.status,'VERIFIED',receipt.body.message);
  assert.deepEqual(receipt.body.monitoring.batches.map(b=>b.batchId),ids);
  assert.equal(receipt.body.release.scope,'PRIVATE_CLOUD_TEST');
  assert.equal((await f.call('/releases/'+releaseId)).body.monitoringEvidence.status,'VERIFIED');
  const view=await f.call(publication+'?'+new URLSearchParams({...selector,releaseId}));
  assert.equal(view.status,200,view.body.message);
  assert.equal(view.body.readMode,'SAVED_HISTORY');
  assert.ok(view.body.runs.every(record=>record.rows===undefined&&record.status==='SUCCEEDED'));
  assert.equal((await fetch(f.base+'/releases/'+releaseId,{headers:ownerViewHeaders})).status,403);
  assert.equal((await fetch(f.base+'/release/runs/'+ids[0],{headers:ownerViewHeaders})).status,403);
  const opsTarget={taskId:created.id,releaseId,revisionId:created.revisionId,firstBatchId:ids[0],secondBatchId:ids[1],
    source:{runId:run.id,packageDigest:pack.digest,verificationId,reviewDigest:checked.reviewDigest}};
  const ops=await readOpsPublication(async route=>(await f.call(route)).body,opsTarget);
  assert.equal(ops.monitoringVerified,true);
  assert.ok(ops.batches.every(batch=>batch.serviceHref&&batch.reportSource===undefined));
  const first=f.store.get('release_run',ids[0],PROJECT), second=f.store.get('release_run',ids[1],PROJECT);
  f.store.update('release_run',ids[0],PROJECT,{workerResultDigest:second.workerResultDigest});
  assert.equal((await f.call('/releases/'+releaseId)).body.monitoringEvidence.status,'UNCONFIRMED');
  assert.equal((await f.call(publication+'?'+new URLSearchParams({...selector,releaseId}))).status,409);
  f.store.update('release_run',ids[0],PROJECT,{workerResultDigest:first.workerResultDigest});
  assert.equal((await f.call(path+'/workflow')).body.publication.available,false);
  assert.equal((await f.call(publication,body,key)).status,403);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:4});
  assert.equal(f.queueCounts().jobWriteAttempts,4);
  assert.equal(f.store.list('monitor_event',PROJECT).filter(e=>e.releaseId===releaseId&&e.type==='BATCH_SUCCEEDED').length,2);
  return {f,context,created,pack,releaseId,ids,ownerViewHeaders,verificationId,monitoring:receipt.body.monitoring};
}
test('invited fund release binds one review to two signed batches and original monitoring',t=>fundReleaseJourney(t));

async function assertReviewedFundServiceDraft(f,{created,pack,releaseId,ids,contractId}){
  const task=f.store.get('agent',created.id,PROJECT),now=f.now(),sourceBinding={
    taskId:created.id,packageDigest:pack.digest,releaseId,sourceReleaseRunId:ids[0],
  };
  const profile={id:randomUUID(),actorId:task.submittedBy,sourceBinding,startsAt:new Date(now-1000).toISOString(),
    expiresAt:new Date(now+60000).toISOString(),maxPlans:1,maxModelCalls:1,requestTokenLimit:8000,tokenBudget:8000,maxModelCostCny:2,
    bill:{month:serviceAgentMonth(now),observedAt:new Date(now).toISOString(),spendCny:12,unsettledReserveCny:10}};
  const env={V2_LOCAL_DEVELOPMENT:'false',V2_PROVISIONING_ONLY:'true',V2_FC_PUBLIC_READ_ONLY:'true',V2_PRIVATE_SMOKE_ENABLED:'true',
    V2_PRIVATE_DATA_SERVICES_ENABLED:'true',V2_ALLOW_INSECURE_PUBLIC_COOKIES:'true',V2_ACCOUNT_MONTHLY_SPEND_CNY:'12',
    V2_MODEL:'fictional-fund-service-planner',V2_PRIVATE_SERVICE_AGENT_PROFILE:JSON.stringify(profile)};
  const ingress=createFcIngress({publicHttpEnabled:true,publicReadOnly:true});
  let modelCalls=0;
  const app=createV2Server({root:f.directory,store:f.store,businessStore:f.businessStore,env,ingress,now:()=>now,
    runner:()=>assert.fail('service planning must not run Spark'),servicePlanner:async({sourceContext,releaseRuns,services})=>{
      modelCalls++;
      assert.equal(sourceContext.validationContractId,contractId);
      assert.deepEqual(releaseRuns.map(run=>run.id),[ids[0]]);
      const byMetric=field=>services.find(item=>item.publishedVersion.fields.includes(field));
      const steps=['exposure_amount','exposure_ratio'].map((field,index)=>{
        const selected=byMetric(field);
        return {alias:index===0?'amount':'ratio',dapiId:selected.id,dapiVersionId:selected.publishedVersion.id};
      });
      return {plan:{serviceType:'XAPI',name:'本批基金敞口接口',slug:'reviewed-fund-composition',steps,timeoutMs:1500,rateLimitPerMinute:20},
        explanation:'按组合和交易日分组，保留金额与占比版本。',model:env.V2_MODEL,usage:{total_tokens:1000}};
    }});
  await new Promise((ok,fail)=>app.server.once('error',fail).listen(0,'127.0.0.1',ok));
  const base='http://127.0.0.1:'+app.server.address().port;
  env.V2_PUBLIC_ORIGIN=base;
  let headers={};
  async function call(path,body,status=200,key=randomUUID(),publicEntry=false){
    const response=await fetch(base+'/api/v2'+path,{method:body?'POST':'GET',headers:{Origin:base,'Content-Type':'application/json',
      'X-Shuduo-Client':'cli','Idempotency-Key':key,...headers,...(publicEntry?{}:ingress.internalHeaders)},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(6000)});
    const value=await response.json();
    assert.equal(response.status,status,value.code??value.message);
    return {value,cookies:response.headers.getSetCookie()};
  }
  try{
    const login=await call('/auth/login',{email:'owner@example.invalid',password:'SyntheticJourney!2026'});
    headers={Cookie:login.cookies.map(value=>value.split(';')[0]).join('; '),'X-CSRF-Token':login.value.csrfToken};
    const metadata=await readServiceAgentContext({request:async path=>(await call(path)).value},{sourceBinding});
    assert.equal(metadata.services.length,2);
    assert.ok(!JSON.stringify(metadata).includes('portfolioGroups'));
    const requestId=randomUUID(),route='/data-services/agent/plans',message='组合本批的基金金额和占比，按组合日期分组。';
    await call(route,{message,sourceBinding},403,requestId,true);
    await call(route,{message,sourceBinding:{...sourceBinding,sourceReleaseRunId:ids[1]}},403,requestId);
    const saved=(await call(route,{message,sourceBinding},202,requestId)).value;
    assert.equal(modelCalls,0);
    const proposal=(await call(route+'/'+saved.id+'/advance',{expectedVersion:saved.version})).value;
    assert.equal(proposal.status,'SUCCEEDED',proposal.errorCode);
    assert.equal(modelCalls,1);
    await call(route+'/'+saved.id+'/apply',{proposalHash:'0'.repeat(64)},409);
    const {value:draft}=await call(route+'/'+saved.id+'/apply',{proposalHash:proposal.proposalHash});
    assert.equal(draft.status,'DRAFT');
    assert.equal(draft.currentVersion.outputContractId,contractId);
    assert.equal(draft.currentVersion.joinKey,'portfolio_id');
    assert.deepEqual(draft.currentVersion.steps,proposal.proposal.steps);
    assert.equal((await call(route+'/'+saved.id+'/apply',{proposalHash:proposal.proposalHash})).value.id,draft.id);
    const applied=(await call(route+'/'+saved.id)).value;
    assert.deepEqual(applied.delivery,{serviceId:draft.id,versionId:draft.currentVersion.id,configHash:draft.currentVersion.configHash,status:'DRAFT'});
    await call('/data-services/xapis/'+draft.id+'/publish',{configHash:draft.currentVersion.configHash},403);
    assert.equal(modelCalls,1);
    return {planId:saved.id,proposalHash:proposal.proposalHash,serviceId:draft.id,versionId:draft.currentVersion.id,configHash:draft.currentVersion.configHash};
  }finally{app.server.closeAllConnections();await new Promise(ok=>app.server.close(ok));app.dispose();}
}

async function assertReviewedFundDraftConsumption(f,{reviewed,created,pack,releaseId,batchId,context,ownerViewHeaders}){
  delete f.env.V2_FC_PUBLIC_READ_ONLY;
  f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='true';
  await f.restart();
  await f.loginOwner();
  const path='/data-services/xapis/'+reviewed.serviceId,planPath='/data-services/agent/plans/'+reviewed.planId,contractId=context.outputContractId;
  assert.equal((await f.call(path+'/test',{})).status,403);
  const draft=f.store.get('data_service',reviewed.serviceId,PROJECT),version=f.store.get('data_service_version',reviewed.versionId,PROJECT);
  const children=version.steps.map(step=>f.store.get('data_service_version',step.dapiVersionId,PROJECT));
  const specs=children.map(child=>{
    const item=f.store.get('data_service',child.serviceId,PROJECT);
    return {name:item.name,slug:item.slug,fields:child.fields,timeoutMs:child.timeoutMs,rateLimitPerMinute:child.rateLimitPerMinute};
  });
  const plan={taskId:created.id,packageDigest:pack.digest,sourceReleaseRunId:batchId,outputContractId:contractId,
    reviewedFundDraft:reviewed,dapis:specs,xapi:{name:draft.name,slug:draft.slug,timeoutMs:version.timeoutMs,rateLimitPerMinute:version.rateLimitPerMinute,
      steps:version.steps.map((step,index)=>({alias:step.alias,dapiSlug:specs[index].slug}))},applicationName:'复用基金草稿验收'};
  const versions=f.store.list('data_service_version',PROJECT).length,services=f.store.list('data_service',PROJECT).length;
  Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'SERVICE_CONSUMPTION_ONLY',
    V2_PUBLIC_SERVICE_STARTS_AT:new Date(f.now()-1000).toISOString(),V2_PUBLIC_SERVICE_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
    V2_PUBLIC_SERVICE_PLAN:JSON.stringify({...plan,reviewedFundDraft:{...reviewed,proposalHash:'0'.repeat(64)}})});
  await f.restart();
  assert.equal((await f.call(path+'/test',{})).status,403);
  f.env.V2_PUBLIC_SERVICE_PLAN=JSON.stringify(plan);
  await f.restart();
  const session=(await f.call('/auth/session')).body,ready=(await f.call(path)).body;
  assert.equal(ready.authorizedPilotId,session.consumptionPilotId);
  assert.equal(ready.currentVersion.id,reviewed.versionId);
  assert.equal((await f.call('/data-services/dapis/'+children[0].serviceId+'/test',{})).status,403);
  assert.equal((await f.call('/data-services/xapis',{...plan.xapi,steps:version.steps},randomUUID())).status,403);
  assert.equal((await f.call(path+'/publish',{configHash:reviewed.configHash})).body.code,'SERVICE_TEST_REQUIRED');
  const tested=await f.call(path+'/test',{trade_date:context.businessDate});
  assert.equal(tested.status,200,tested.body.message);
  assert.equal(tested.body.test.versionId,reviewed.versionId);
  assert.equal(tested.body.response.pagination.total,2);
  const testView=(await f.call(planPath)).body.delivery;
  assert.equal(testView.status,'TESTED');
  assert.deepEqual(testView.test,{id:tested.body.test.id,groupCount:2,resultHash:tested.body.test.resultHash,testedAt:tested.body.test.createdAt});
  const published=await f.call(path+'/publish',{configHash:reviewed.configHash});
  assert.equal(published.status,200,published.body.message);
  assert.equal(published.body.service.id,reviewed.serviceId);
  assert.equal(published.body.version.id,reviewed.versionId);
  assert.equal(f.store.list('data_service',PROJECT).length,services);
  assert.equal(f.store.list('data_service_version',PROJECT).length,versions);
  const consumptionPath=planPath+'/consumption';
  assert.equal((await f.call(consumptionPath)).body.status,'NO_APPLICATION');
  const amount=children.find(child=>child.fields.includes('exposure_amount'));
  const issued=(await f.call('/data-services/applications',{name:plan.applicationName,serviceIds:[amount.serviceId,draft.id]},randomUUID())).body;
  const applicationId=issued.application.id;
  assert.deepEqual(issued.application.versionGrants,{[amount.serviceId]:amount.id,[draft.id]:reviewed.versionId});
  const route='/data-services/agent/consumption-jobs',requestId=randomUUID();
  const queued=await f.call(route,{sourceBinding:{taskId:created.id,releaseId,packageDigest:pack.digest,sourceReleaseRunId:batchId},
    applicationId,dapiVersionId:amount.id,xapiVersionId:reviewed.versionId},requestId);
  assert.equal(queued.status,202,queued.body.message);
  assert.equal((await f.privateCall(f.wakes.at(-1))).body.state,'COMPLETED');
  const signedOnly=await f.call(consumptionPath);
  assert.equal(signedOnly.status,200,signedOnly.body.message);
  assert.equal(signedOnly.body.applications[0].signed.length,2);
  assert.ok(signedOnly.body.applications[0].external.every(row=>row.verifiedCallCount===0&&!row.paginationComplete));
  const offered=await fetch(f.base+'/open/xapis/'+draft.slug+'?trade_date='+context.businessDate,{headers:{authorization:'Bearer '+issued.token}});
  assert.equal(offered.status,200);
  const data=await offered.json();
  assert.equal(data.service.versionId,reviewed.versionId);
  assert.equal(data.pagination.total,2);
  for(const [type,slug,pageSize,total] of [['dapis',specs[children.indexOf(amount)].slug,4,7],['xapis',draft.slug,1,2]]){
    for(const page of [1,2]){
      const observed=await fetch(f.base+'/open/'+type+'/'+slug+'?'+new URLSearchParams({trade_date:context.businessDate,page,page_size:pageSize}),
        {headers:{authorization:'Bearer '+issued.token}});
      assert.equal(observed.status,200);
      assert.equal((await observed.json()).pagination.total,total);
    }
  }
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  const closed=await fetch(f.base+'/open/xapis/'+draft.slug,{headers:{authorization:'Bearer '+issued.token}});
  assert.equal(closed.status,403);
  assert.equal((await closed.json()).code,'PUBLIC_SERVICE_CLOSED');
  f.env.V2_FC_PUBLIC_WRITE_SCOPE='SERVICE_CONSUMPTION_ONLY';
  await f.restart();
  assert.equal((await f.call('/data-services/applications/'+applicationId+'/revoke',{})).body.status,'REVOKED');
  const denied=await fetch(f.base+'/open/xapis/'+draft.slug,{headers:{authorization:'Bearer '+issued.token}});
  assert.equal(denied.status,401);
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='false';
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  const evidence=await f.call('/data-services/task-evidence?'+new URLSearchParams({agent_task_id:created.id,package_digest:pack.digest,
    release_id:releaseId,release_batch_id:batchId}));
  assert.equal(evidence.status,200,evidence.body.message);
  assert.equal(evidence.body.applications.find(app=>app.applicationId===applicationId)?.status,'REVOKED');
  assert.equal((await f.call(route+'/'+requestId)).body.state,'COMPLETED');
  const reopened=await f.call(planPath);
  assert.equal(reopened.status,200,reopened.body.message);
  assert.equal((await f.call('/status')).body.dataServices.durableServiceAgentReadEnabled,true);
  assert.equal((await f.call('/status')).body.dataServices.privateEnabled,false);
  assert.equal((await f.call(planPath+'/apply',{proposalHash:reviewed.proposalHash})).status,403);
  const planBinding={sourceKind:'AGENT'};
  assert.deepEqual(checkedPrivateServicePlan(reopened.body,reopened.body.sourceBinding,planBinding).delivery,
    {...testView,status:'PUBLISHED',publishedAt:published.body.version.publishedAt});
  const shifted={...reopened.body,delivery:{...reopened.body.delivery,versionId:randomUUID()}};
  assert.throws(()=>checkedPrivateServicePlan(shifted,reopened.body.sourceBinding,planBinding),/回执不完整/);
  const legacy={...reopened.body};
  delete legacy.delivery;
  assert.equal(checkedPrivateServicePlan(legacy,reopened.body.sourceBinding,planBinding).status,'APPLIED');
  assert.equal((await fetch(f.base+planPath)).status,401);
  assert.equal((await fetch(f.base+planPath,{headers:ownerViewHeaders})).status,403);
  assert.equal((await fetch(f.base+consumptionPath)).status,401);
  assert.equal((await fetch(f.base+consumptionPath,{headers:ownerViewHeaders})).status,403);
  const consumed=await f.call(consumptionPath);
  assert.equal(consumed.status,200,consumed.body.message);
  const summary=checkedFundPlanConsumption(consumed.body,reopened.body);
  assert.equal(summary.status,'READ');
  assert.equal(summary.applications.length,1);
  const [originalApplication]=summary.applications;
  assert.equal(originalApplication.applicationId,applicationId);
  assert.equal(originalApplication.status,'REVOKED');
  assert.deepEqual(originalApplication.signed.map(({type,versionId,rowCount})=>({type,versionId,rowCount})),
    [{type:'DAPI',versionId:amount.id,rowCount:7},{type:'XAPI',versionId:version.id,rowCount:2}]);
  assert.deepEqual(originalApplication.external.map(({type,verifiedCallCount,paginationComplete})=>({type,verifiedCallCount,paginationComplete})),
    [{type:'DAPI',verifiedCallCount:2,paginationComplete:true},{type:'XAPI',verifiedCallCount:3,paginationComplete:true}]);
  assert.throws(()=>checkedFundPlanConsumption({...summary,xapiVersionId:randomUUID()},reopened.body),/不一致/);
  const savedApp=f.store.get('service_app',applicationId,PROJECT);
  f.store.update('service_app',applicationId,PROJECT,{versionGrants:{...savedApp.versionGrants,[draft.id]:randomUUID()}});
  assert.deepEqual((await f.call(consumptionPath)).body,{...summary,status:'UNVERIFIED',applications:[]});
  f.store.update('service_app',applicationId,PROJECT,{versionGrants:savedApp.versionGrants});
  f.store.update('data_service_test',tested.body.test.id,PROJECT,{configHash:'0'.repeat(64)});
  assert.deepEqual((await f.call(planPath)).body.delivery,{serviceId:draft.id,versionId:version.id,configHash:version.configHash,status:'UNVERIFIED'});
  assert.equal((await f.call(consumptionPath)).status,409);
  f.store.update('data_service_test',tested.body.test.id,PROJECT,{configHash:version.configHash});
  f.store.update('data_service',draft.id,PROJECT,{publishedVersionId:null});
  f.store.update('data_service_version',version.id,PROJECT,{status:'RETIRED'});
  assert.deepEqual((await f.call(planPath)).body.delivery,{...reopened.body.delivery,status:'RETIRED'});
  assert.deepEqual((await f.call(consumptionPath)).body,summary);
  f.store.update('data_service_version',version.id,PROJECT,{status:'PUBLISHED'});
  f.store.update('data_service',draft.id,PROJECT,{publishedVersionId:version.id});
}

test('invited fund consumption serves both original batches with pinned and revoked grants',async t=>{
  const reproduction=fundLoopbackReproduction();
  const {f,context,created,pack,releaseId,ids,ownerViewHeaders,verificationId,monitoring}
    =await fundReleaseJourney(t,{staged:true,reproduction});
  const contractId=context.outputContractId, keys=['portfolio_id','trade_date','asset_class'];
  const releaseQuery=new URLSearchParams({agent_task_id:created.id,package_digest:pack.digest,release_id:releaseId});
  const evidencePath='/data-services/task-evidence?'+releaseQuery;
  const downloadSelector={sourceKind:'AGENT',releaseId,packageDigest:pack.digest,sourceRunId:created.runId,verificationId};
  const downloadPath=publicationHistoryDownloadPath(created.id,downloadSelector);
  const beforeConsumption=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
  assert.equal(beforeConsumption.status,200,beforeConsumption.body.message);
  assert.deepEqual(beforeConsumption.body.consumption.batches,ids.map((batchId,index)=>({batchId,sequence:index+1,status:'READ',calls:[]})));
  delete f.env.V2_FC_PUBLIC_READ_ONLY;
  const alignConsumptionClock=()=>{
    const previous=f.now();
    f.alignWallClock();
    const latest=Math.max(previous,Date.parse(f.store.get('release_run',ids[1],PROJECT).finishedAt));
    if(f.now()<latest)f.later(latest-f.now());
  };
  alignConsumptionClock();
  const reports=[];
  for (const [index,batchId] of ids.entries()) {
    const suffix=index+1, limits={timeoutMs:1500,rateLimitPerMinute:5};
    const amount={name:'组合敞口金额 '+suffix,slug:'fund-amount-'+suffix,fields:[...keys,'exposure_amount'],...limits};
    const ratio={name:'组合敞口占比 '+suffix,slug:'fund-ratio-'+suffix,fields:[...keys,'exposure_ratio'],...limits};
    const xapiSpec={name:'组合敞口查询 '+suffix,slug:'fund-composition-'+suffix,...limits};
    const applicationName='虚构基金外部验收 '+suffix;
    Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'SERVICE_CONSUMPTION_ONLY',V2_PRIVATE_DATA_SERVICES_ENABLED:'true',
      V2_PUBLIC_SERVICE_STARTS_AT:new Date(f.now()-1000).toISOString(),V2_PUBLIC_SERVICE_EXPIRES_AT:new Date(f.now()+900000).toISOString(),
      V2_PUBLIC_SERVICE_PLAN:JSON.stringify({taskId:created.id,packageDigest:pack.digest,sourceReleaseRunId:batchId,outputContractId:contractId,
        dapis:[amount,ratio],xapi:{...xapiSpec,steps:[{alias:'amount',dapiSlug:amount.slug},{alias:'ratio',dapiSlug:ratio.slug}]},applicationName})});
    await f.restart();
    const sources=await f.call('/data-services/sources?'+releaseQuery);
    assert.equal(sources.status,200,sources.body.message);
    assert.deepEqual(sources.body.map(x=>x.id).sort(),[...ids].sort());
    assert.ok(sources.body.every(x=>x.outputContractId===contractId&&x.businessDate===context.businessDate));
    const otherSources=await fetch(f.base+'/data-services/sources?'+releaseQuery,{headers:ownerViewHeaders});
    if(otherSources.ok)assert.deepEqual(await otherSources.json(),[]);
    else assert.equal(otherSources.status,403);
    assert.equal((await fetch(f.base+evidencePath,{headers:ownerViewHeaders})).status,403);
    assert.equal((await fetch(f.base+downloadPath,{headers:ownerViewHeaders})).status,403);
    assert.equal((await f.call('/data-services/dapis',{...amount,sourceReleaseRunId:ids[1-index]},randomUUID())).status,403);
    const make=async(type,body)=>{
      const made=await f.call('/data-services/'+type,body,randomUUID());
      assert.equal(made.status,201,made.body.message);
      const path='/data-services/'+type+'/'+made.body.id;
      const tested=await f.call(path+'/test',{trade_date:context.businessDate,pageSize:2});
      assert.equal(tested.status,200,tested.body.message);
      const published=await f.call(path+'/publish',{configHash:made.body.currentVersion.configHash});
      assert.equal(published.status,200,published.body.message);
      return published.body.service;
    };
    const a=await make('dapis',{...amount,sourceReleaseRunId:batchId});
    const b=await make('dapis',{...ratio,sourceReleaseRunId:batchId});
    const x=await make('xapis',{...xapiSpec,steps:[{alias:'amount',dapiId:a.id,dapiVersionId:a.publishedVersionId},
      {alias:'ratio',dapiId:b.id,dapiVersionId:b.publishedVersionId}]});
    assert.equal((await f.call('/data-services/applications',{name:applicationName,serviceIds:[a.id,b.id,x.id]},randomUUID())).status,403);
    const grant=await f.call('/data-services/applications',{name:applicationName,serviceIds:[a.id,x.id]},randomUUID());
    assert.equal(grant.status,201,grant.body.message);
    const app=grant.body.application, token=grant.body.token;
    alignConsumptionClock();
    const invoke=async(type,slug,query,status,tokenValue=token)=>{
      const response=await fetch(f.base+'/open/'+type+'/'+slug+'?'+new URLSearchParams(query),
        {headers:tokenValue?{authorization:'Bearer '+tokenValue}:{}});
      const body=await response.json();
      assert.equal(response.status,status,body.message);
      return body;
    };
    const rows=[...context.expected].sort((a,b)=>a.portfolio_id.localeCompare(b.portfolio_id)||
      (a.asset_class<b.asset_class?-1:a.asset_class>b.asset_class?1:0));
    const byPortfolio=new Map();
    for(const row of rows){
      if(!byPortfolio.has(row.portfolio_id))byPortfolio.set(row.portfolio_id,{portfolio_id:row.portfolio_id,trade_date:row.trade_date,exposures:[]});
      byPortfolio.get(row.portfolio_id).exposures.push({asset_class:row.asset_class,amount:{exposure_amount:row.exposure_amount},ratio:{exposure_ratio:row.exposure_ratio}});
    }
    assert.equal((await f.call('/auth/session')).body.consumptionPlan.agentConsumptionAvailable,true);
    const signedPath='/data-services/agent/consumption-jobs',requestId=randomUUID();
    const signedInput={sourceBinding:{taskId:created.id,releaseId,packageDigest:pack.digest,sourceReleaseRunId:batchId},
      applicationId:app.id,dapiVersionId:a.publishedVersionId,xapiVersionId:x.publishedVersionId};
    assert.equal((await f.call(signedPath,{...signedInput,dapiVersionId:b.publishedVersionId},requestId)).status,403);
    assert.equal((await f.call(signedPath,{...signedInput,sourceBinding:{...signedInput.sourceBinding,sourceReleaseRunId:ids[1-index]}},requestId)).status,403);
    const signed=await f.call(signedPath,signedInput,requestId);
    assert.equal(signed.status,202,signed.body.message);
    assert.equal(signed.body.state,'QUEUED');
    const wake=f.wakes.at(-1),consumeEvent=await f.privateCall(wake);
    assert.equal(consumeEvent.status,200,consumeEvent.body.message);
    assert.equal(consumeEvent.body.state,'COMPLETED');
    assert.equal((await f.privateCall(wake)).body.state,'REPLAYED');
    const signedReceipt=(await f.call(signedPath+'/'+requestId)).body;
    assert.equal(signedReceipt.agentInitiated,true);
    assert.equal(signedReceipt.externalSystemVerified,false);
    assert.deepEqual(signedReceipt.calls.map(call=>call.paginationUnit),['FUND_EXPOSURE_ROWS','PORTFOLIO_DATE_GROUPS']);
    assert.deepEqual(signedReceipt.calls.map(({type,versionId,rowCount,rowsDigest})=>({type,versionId,rowCount,rowsDigest})),[
      {type:'DAPI',versionId:a.publishedVersionId,rowCount:rows.length,rowsDigest:serviceHash(rows.map(({exposure_ratio,...record})=>record))},
      {type:'XAPI',versionId:x.publishedVersionId,rowCount:byPortfolio.size,rowsDigest:serviceHash([...byPortfolio.values()])},
    ]);
    assert.deepEqual((await f.call(evidencePath+'&release_batch_id='+batchId)).body.agentConsumptionRequests,[{requestId,...signedInput}]);
    if(index===0){
      f.env.V2_FC_PUBLIC_READ_ONLY='true';
      await f.restart();
      const signedOnly=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
      assert.equal(signedOnly.status,200,signedOnly.body.message);
      assert.deepEqual(signedOnly.body.consumption.batches[0].calls,[]);
      assert.equal(signedOnly.body.agentConsumption.batches[0].delegations.length,1);
      assert.deepEqual(signedOnly.body.agentConsumption.batches[1].delegations,[]);
      delete f.env.V2_FC_PUBLIC_READ_ONLY;
      await f.restart();
    }
    f.later(60_001);
    const queries={trade_date:context.businessDate,pageSize:2};
    const calls=[];
    const exposures=[];
    const portfolios=[];
    for(const page of [1,2,3,4]){
      const actual=await invoke('dapis',a.slug,{...queries,page},200);
      assert.deepEqual(actual.data,rows.slice((page-1)*2,page*2).map(({exposure_ratio,...record})=>record));
      assert.deepEqual(actual.pagination,{page,pageSize:2,total:7,totalPages:4});
      assert.equal(actual.resultContract.paginationUnit,'FUND_EXPOSURE_ROWS');
      assert.equal(actual.sourceEvidence.batchId,batchId);
      calls.push(actual.callId);
      exposures.push(...actual.data);
    }
    for(const page of [1,2]){
      const actual=await invoke('xapis',x.slug,{...queries,pageSize:1,page},200);
      assert.deepEqual(actual.data,[...byPortfolio.values()].slice(page-1,page));
      assert.equal(actual.resultContract.paginationUnit,'PORTFOLIO_DATE_GROUPS');
      assert.deepEqual(actual.pagination,{page,pageSize:1,total:2,totalPages:2});
      assert.equal(actual.sourceEvidence.children[0].batchId,batchId);
      calls.push(actual.callId);
      portfolios.push(...actual.data);
    }
    await invoke('dapis',b.slug,queries,403);
    await invoke('xapis',x.slug,{trade_date:'2026-02-30'},400);
    const empty=await invoke('xapis',x.slug,{trade_date:'2026-09-10'},200);
    assert.deepEqual(empty.data,[]);
    await invoke('xapis',x.slug,queries,401,'');
    await invoke('dapis',a.slug,{...queries,page:2,portfolio_id:rows[0].portfolio_id},200);
    await invoke('dapis',a.slug,queries,429);
    const revoked=await f.call('/data-services/applications/'+app.id+'/revoke',{});
    assert.equal(revoked.status,200,revoked.body.message);
    await invoke('xapis',x.slug,queries,401);
    const logsBefore=f.store.list('service_call',PROJECT).length;
    const result=await f.call(evidencePath+'&release_batch_id='+batchId);
    assert.equal(result.status,200,result.body.message);
    assert.equal(result.body.status,'VERIFIED',JSON.stringify(result.body.services.map(x=>[x.serviceType,x.status,x.notice])));
    const binding={taskId:created.id,releaseId,packageDigest:pack.digest,sourceKind:'AGENT',scope:'PRIVATE_CLOUD_TEST',
      revisionId:created.revisionId,runId:created.runId};
    assert.equal(checkedBatchConsumption(result.body,binding,batchId,true).status,'VERIFIED');
    assert.equal(checkedAgentConsumption(result.body,binding,[{id:batchId,status:'SUCCEEDED',schedulerTriggered:true}],undefined,{id:contractId,modelMode:'LIVE_MODEL'}).status,'VERIFIED');
    assert.ok(result.body.services.filter(entry=>entry.status==='VERIFIED').every(entry=>
      entry.call.applicationStatus==='REVOKED'&&entry.call.independentResultVerified&&entry.sourceRunIds[0]===batchId));
    assert.equal(f.store.list('service_call',PROJECT).length,logsBefore);
    assert.ok(!JSON.stringify(result.body).includes(token));
    assert.deepEqual(result.body.agentConsumptionRequests,[{requestId,...signedInput}]);
    assert.equal((await f.call(evidencePath)).body.status,index===0?'PENDING':'VERIFIED');
    const activeAttachment=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
    assert.equal(activeAttachment.status,200,activeAttachment.body.message);
    const activeEvidence=await readPublicationHistoryAttachment({request:async()=>Buffer.from(JSON.stringify(activeAttachment.body))},created.id,downloadSelector);
    assert.deepEqual(activeEvidence.agentConsumption.batches.map(batch=>batch.sameApplicationAndVersionsWithCompleteExternalPagination),index===0?[1,0]:[1,1]);
    assert.equal(f.store.list('service_call',PROJECT).length,logsBefore);
    reports.push({batch:batchId,versions:{amount:a.publishedVersionId,ratio:b.publishedVersionId,composition:x.publishedVersionId},
      successfulCallIds:calls,verifiedCalls:calls.length,revoked:true,exposures,portfolios,signedRequestId:requestId,signedReceipt});
  }
  const otherBatchPlan=JSON.parse(f.env.V2_PUBLIC_SERVICE_PLAN);
  f.env.V2_PUBLIC_SERVICE_PLAN=JSON.stringify({...otherBatchPlan,sourceReleaseRunId:randomUUID()});
  await f.restart();
  const outsideWindow=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
  assert.equal(outsideWindow.status,200);
  assert.equal(outsideWindow.body.monitoringVerified,true);
  assert.equal(outsideWindow.body.consumption,undefined);
  assert.equal(outsideWindow.body.agentConsumption,undefined);
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  f.env.V2_PRIVATE_DATA_SERVICES_ENABLED='false';
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  const history=await f.call(evidencePath);
  assert.equal(history.status,200,history.body.message);
  assert.equal(history.body.status,'VERIFIED');
  assert.deepEqual([...new Set(history.body.services.filter(x=>x.status==='VERIFIED').flatMap(x=>x.sourceRunIds))].sort(),[...ids].sort());
  for(const entry of reports)
    assert.deepEqual((await f.call('/data-services/agent/consumption-jobs/'+entry.signedRequestId)).body,entry.signedReceipt);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:4});
  const callsBefore=f.store.list('service_call',PROJECT), appsBefore=f.store.list('service_app',PROJECT), queueBefore=f.queueCounts();
  const saved=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
  assert.equal(saved.status,200,saved.body.message);
  assert.match(saved.headers.get('content-disposition'),/^attachment;/);
  assert.equal(saved.headers.get('cache-control'),'no-store');
  assert.equal(saved.body.release.fundBusinessDate,context.businessDate);
  assert.equal(saved.body.monitoringVerified,true);
  assert.deepEqual(saved.body.consumption.batches.map(batch=>batch.batchId),ids);
  assert.deepEqual(saved.body.agentConsumption.batches.map(batch=>batch.batchId),ids);
  for (const [index,batch] of saved.body.consumption.batches.entries()) {
    const original=reports[index];
    assert.equal(batch.status,'READ');
    assert.equal(batch.sequence,index+1);
    const byType=type=>batch.calls.find(call=>call.type===type);
    assert.equal(batch.calls.length,2);
    assert.ok(batch.calls.every(call=>call.applicationStatus==='REVOKED'&&call.paginationComplete));
    for (const [type,id,firstPage] of [['DAPI',original.versions.amount,original.successfulCallIds[0]],
                                      ['XAPI',original.versions.composition,original.successfulCallIds[4]]]) {
      const observed=byType(type), ledger=f.store.get('service_call',firstPage,PROJECT);
      assert.equal(observed.versionId,id);
      assert.equal(observed.callIdDigest,sha256(firstPage));
      assert.equal(observed.rowsDigest,ledger.resultHash);
      assert.equal(observed.rowCount,type==='DAPI'?2:1);
    }
    assert.equal(byType('DAPI').sourceDigest,byType('XAPI').sourceDigest);
    const [delegation]=saved.body.agentConsumption.batches[index].delegations;
    assert.equal(saved.body.agentConsumption.batches[index].delegations.length,1);
    assert.equal(delegation.requestDigest,sha256(original.signedRequestId));
    assert.equal(delegation.applicationId,original.signedReceipt.applicationId);
    for (const [i,call] of delegation.calls.entries()) {
      assert.equal(call.callIdDigest,original.signedReceipt.calls[i].callIdDigest);
      assert.notEqual(call.callIdDigest,byType(call.type).callIdDigest);
      assert.equal(call.versionId,byType(call.type).versionId);
      assert.equal(call.sourceDigest,byType(call.type).sourceDigest);
      assert.equal(call.applicationStatus,'REVOKED');
      assert.equal(call.paginationUnit,i===0?'FUND_EXPOSURE_ROWS':'PORTFOLIO_DATE_GROUPS');
    }
  }
  assert.notEqual(saved.body.consumption.batches[0].calls[0].sourceDigest,saved.body.consumption.batches[1].calls[0].sourceDigest);
  assert.doesNotMatch(JSON.stringify(saved.body),/"(?:token|query|portfolio_id|asset_class|rows|parameters|callId|requestId|invocationEvidence)"/);
  const tampered=structuredClone(saved.body);
  tampered.agentConsumption.batches[0].delegations[0].calls[0].callIdDigest=tampered.consumption.batches[0].calls[0].callIdDigest;
  await assert.rejects(readPublicationHistoryAttachment({request:async()=>Buffer.from(JSON.stringify(tampered))},created.id,
    {sourceKind:'AGENT',releaseId,packageDigest:pack.digest,sourceRunId:created.runId,verificationId}),/附件与所选发布、批次或导出格式不一致/);
  assert.equal((await fetch(f.base+downloadPath,{headers:ownerViewHeaders})).status,403);
  const requested=[];
  const downloadClient=new V2Client({baseUrl:f.base,fetchImpl:async(url,request)=>{
    assert.equal(url,f.base+downloadPath);
    requested.push(request.method);
    assert.equal(request.body,undefined);
    return f.call(downloadPath,undefined,undefined,{nativeDownload:true,rawResponse:true,signal:request.signal});
  }});
  const attachmentFile=join(f.directory,'fund-native-attachment.json'),exported={};
  assert.equal(await runV2Cli(['agent','publication-history','--id',created.id,'--source-kind','AGENT',
    '--source-run-id',created.runId,'--package-digest',pack.digest,'--verification-id',verificationId,
    '--release-id',releaseId,'--out-file',attachmentFile],{},
    {client:downloadClient,output:line=>Object.assign(exported,JSON.parse(line)),error:line=>assert.fail(line)}),0);
  assert.equal(readFileSync(attachmentFile,'utf8'),JSON.stringify(saved.body));
  assert.equal(exported.sha256,sha256(readFileSync(attachmentFile)));
  assert.deepEqual(exported.agentConsumption.batches.map(batch=>[batch.completedDelegations,batch.sameApplicationAndVersionsWithCompleteExternalPagination]),[[1,1],[1,1]]);
  assert.equal(statSync(attachmentFile).mode&0o777,0o600);
  const toolReply=JSON.parse(await handleV2Mcp({jsonrpc:'2.0',id:38,method:'tools/call',params:{
    name:'agent_publication_history',arguments:{taskId:created.id,sourceKind:'AGENT',releaseId,sourceRunId:created.runId,
      packageDigest:pack.digest,verificationId,attachment:true},
  }},{client:downloadClient}));
  assert.deepEqual(toolReply.result.structuredContent,saved.body);
  assert.deepEqual(requested,['GET','GET']);
  assert.deepEqual(f.store.list('service_call',PROJECT),callsBefore);
  const secondDapiPage=f.store.get('service_call',reports[0].successfulCallIds[1],PROJECT);
  try {
    f.store.update('service_call',secondDapiPage.id,PROJECT,{invocationEvidence:{...secondDapiPage.invocationEvidence,paginationDigest:'0'.repeat(64)}});
    const callsWithChangedPage=f.store.list('service_call',PROJECT);
    const partial=await f.call(downloadPath,undefined,undefined,{nativeDownload:true});
    assert.equal(partial.status,200,partial.body.message);
    const [first,second]=partial.body.consumption.batches;
    assert.equal(first.calls.find(call=>call.type==='DAPI').paginationComplete,false);
    assert.equal(first.calls.find(call=>call.type==='XAPI').paginationComplete,true);
    assert.deepEqual(second,saved.body.consumption.batches[1]);
    assert.deepEqual(f.store.list('service_call',PROJECT),callsWithChangedPage);
  } finally { f.store.update('service_call',secondDapiPage.id,PROJECT,secondDapiPage); }
  assert.deepEqual(f.store.list('service_app',PROJECT),appsBefore);
  assert.deepEqual(f.queueCounts(),queueBefore);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:4});
  const reviewed=await assertReviewedFundServiceDraft(f,{created,pack,releaseId,ids,contractId});
  await assertReviewedFundDraftConsumption(f,{reviewed,created,pack,releaseId,batchId:ids[0],context,ownerViewHeaders});
  if(reproduction){
    validateDeliveryPackage(pack,pack.digest);
    const save=(name,value)=>writeFileSync(join(reproduction.outputDir,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
    save('delivery-package.json',{digest:pack.digest,manifest:pack.manifest,files:pack.files});
    save('fund-exposures.json',{businessDate:context.businessDate,packageDigest:pack.digest,releaseId,batches:reports});
    save('acceptance.json',{scope:'LOOPBACK_INVITED_FUND_REPRODUCTION',source:'FICTIONAL_REGISTERED_FUND',
      model:reproduction.model,modelCalls:f.counts().modelCalls,modelTokens:created.usedTokens,
      syntheticReview:true,scheduler:'LOCAL_SIGNED_TIMER_FIXTURE',spark:'3.5.9',sparkExecutions:f.counts().jobCreates,
      taskId:created.id,revisionId:created.revisionId,developmentRunId:created.runId,verificationId,
      packageDigest:pack.digest,packageFiles:Object.keys(pack.files).length,releaseId,
      monitoring:monitoring.status,consumption:history.body.status,afterCloseReadback:true,
      batches:reports.map(({batch,versions,verifiedCalls,revoked,exposures,portfolios})=>({batch,versions,verifiedCalls,revoked,
        exposureRows:exposures.length,portfolioGroups:portfolios.length})),
      formalCasesAdded:0});
  }
  t.diagnostic(JSON.stringify({batches:reports.length,pagedSuccessfulCalls:reports.reduce((n,b)=>n+b.verifiedCalls,0),allRevoked:true,afterCloseReadback:true,
    publicationAttachments:true,attachmentVerifiedPaginations:4,filteredReplacementRejected:true}));
});

test('fund reproduction accepts only a private loopback model configuration',t=>{
  const directory=mkdtempSync(join(tmpdir(),'shuduo-fund-local-settings-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const config=join(directory,'model.json'), output=join(directory,'evidence');
  const env={SHUDUO_TEST_FUND_MODEL_CONFIG:config,SHUDUO_TEST_FUND_OUTPUT_DIR:output};
  assert.equal(fundLoopbackReproduction({}),undefined);
  assert.throws(()=>fundLoopbackReproduction({SHUDUO_TEST_FUND_MODEL_CONFIG:config}),/LOCAL_FUND_REPRODUCTION_CONFIG_INVALID/);
  const value={model:'fictional',baseUrl:'https://example.invalid/v1',apiKey:'fictional-test-key'};
  writeFileSync(config,JSON.stringify(value),{mode:0o600});
  assert.throws(()=>fundLoopbackReproduction(env),/LOCAL_FUND_REPRODUCTION_CONFIG_INVALID/);
  for(const baseUrl of ['http://127.0.0.1:9040/v1','https://127.0.0.1:9040/v1?redirect=true','https://user:fake@127.0.0.1:9040/v1']){
    writeFileSync(config,JSON.stringify({...value,baseUrl}));
    assert.throws(()=>fundLoopbackReproduction(env),/LOCAL_FUND_REPRODUCTION_CONFIG_INVALID/);
  }
  writeFileSync(config,JSON.stringify({...value,baseUrl:'https://127.0.0.1:9040/v1'}));
  chmodSync(config,0o644);
  assert.throws(()=>fundLoopbackReproduction(env),/LOCAL_FUND_REPRODUCTION_CONFIG_INVALID/);
  assert.equal(existsSync(output),false);
});

test('warm Worker expiry denies new work and settles the already submitted request-bound batch in the same control process',async t=>{
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,contextualModel:true});
  const definition=liveLifecyclePlan(1,{contractId:currentLiveLifecycleContract.id}).selectedCases[0];
  const key=randomUUID(), body={message:definition.request,sql:definition.seedSql,contextId:definition.contextId};
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
  await f.restart();
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.message);
  const path='/agent/tasks/'+created.body.id;
  const advance=async task=>{
    const response=await f.call(path+'/advance',{expectedVersion:task.version});
    assert.equal(response.status,200,response.body.message);
    return response.body;
  };
  const waiting=await advance(await advance(created.body));
  assert.equal(waiting.stage,'WAITING_FOR_RUN');
  const background=await f.call(path+'/background',{expectedVersion:waiting.version});
  assert.equal(background.status,202,background.body.message);
  const {prepared}=f.store.get('run',waiting.runId,PROJECT).remoteSubmission;
  const originalStore=f.store, usage=f.queueCounts(), wakes=f.wakes.length;
  f.complete(prepared);
  f.expireWarmWorker();
  const status=(await f.call('/status')).body;
  assert.equal(status.spark.healthVerified,false);
  assert.equal(status.spark.publicWriteEnabled,false);
  assert.equal(status.agentDevelopment.eventBackgroundAvailable,false);
  assert.equal((await f.call('/auth/session')).body.readOnly,true);
  const denied=await f.call(path+'/advance',{expectedVersion:waiting.version});
  assert.equal(denied.status,503);
  assert.equal(denied.body.code,'REMOTE_SPARK_NOT_READY');
  assert.deepEqual(f.queueCounts(),usage);
  const event=f.resultEvent(prepared.resultKey);
  assert.equal((await f.privateCall(event)).body.state,'DEVELOPMENT_BATCH_SETTLED');
  assert.equal((await f.privateCall(event)).body.state,'DEVELOPMENT_BATCH_ALREADY_SETTLED');
  assert.equal(f.store,originalStore);
  const recovered=(await f.call('/agent/requests/'+key)).body;
  assert.equal(recovered.id,created.body.id);
  assert.equal(recovered.runId,waiting.runId);
  assert.equal(recovered.revisionId,waiting.revisionId);
  assert.equal(recovered.stage,'SUCCEEDED');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
  assert.deepEqual(f.queueCounts(),{...usage,resultReads:usage.resultReads+1});
  assert.equal(f.wakes.length,wakes);
});

test('expired Worker readiness settles original Agent development, then resumes repair under the original request',async t=>{
  const measure=process.env.SHUDUO_TEST_LOCAL_SPARK_DEVELOPMENT_RECOVERY==='true';
  for (const initiallyInvalid of [false,true]) await t.test(initiallyInvalid?'validation failure and repair':'successful receipt',async t=>{
    const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,
      sqlForAttempt:(attempt,input)=>initiallyInvalid&&attempt===1 ? 'SELECT 1 AS wrong_metric' : referenceSqlForContext(input.context.id)});
    const definition=liveLifecyclePlan(1,{contractId:currentLiveLifecycleContract.id}).selectedCases[0];
    const body={message:definition.request,sql:definition.seedSql,contextId:definition.contextId}, key=randomUUID();
    f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
    await f.restart();
    const created=await f.call('/agent/tasks',body,key);
    assert.equal(created.status,202);
    const path='/agent/tasks/'+created.body.id;
    const advance=async task=>{
      const response=await f.call(path+'/advance',{expectedVersion:task.version});
      assert.equal(response.status,200,response.body.message);
      return response.body;
    };
    const waiting=await advance(await advance(created.body));
    assert.equal(waiting.stage,'WAITING_FOR_RUN');
    let original=f.store.get('run',waiting.runId,PROJECT);
    const prepared=original.remoteSubmission.prepared;
    const event=f.resultEvent(prepared.resultKey);
    const resultStatus=initiallyInvalid?'VALIDATION_FAILED':'SUCCEEDED';
    const family=validationFamilyForContext(definition.contextId);
    const result=measure ? await measuredSpark(t,f,prepared,'development '+resultStatus,resultStatus) :
      initiallyInvalid ? {status:resultStatus,engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,
        validation:{passed:false,issues:['虚构独立断言未通过'],
          regressions:family.contextIds.map(contextId=>({contextId,passed:false,issues:['虚构独立断言未通过']}))},
        rows:[{wrong_metric:1}],durationMs:100} : undefined;
    if (!initiallyInvalid) {
      // An older controller could commit the run and stop before updating the Agent.
      f.complete(prepared,result);
      assert.equal((await f.call('/runs/'+original.id)).body.status,'SUCCEEDED');
      assert.equal(f.store.get('agent',waiting.id,PROJECT).stage,'WAITING_FOR_RUN');
      original=f.store.get('run',original.id,PROJECT);
      f.removeResult(prepared);
    }
    f.expire();
    await f.restartWithExpiredReadiness();
    assert.equal((await f.call('/status')).body.spark.healthVerified,false);
    assert.equal((await f.call(path+'/advance',{expectedVersion:waiting.version})).status,403);
    assert.equal((await f.privateCall(event)).status,503);
    assert.deepEqual(f.store.get('run',original.id,PROJECT),original);
    f.complete(prepared,result,'0'.repeat(64));
    assert.equal((await f.privateCall(event)).body.code,'SPARK_QUEUE_RESULT_INVALID');
    assert.deepEqual(f.store.get('run',original.id,PROJECT),original);
    f.complete(prepared,result);
    const before=f.queueCounts();
    assert.equal((await f.privateCall(event)).body.state,'DEVELOPMENT_BATCH_SETTLED');
    const saved=f.store.get('run',original.id,PROJECT);
    assert.equal(saved.status,resultStatus);
    assert.equal(saved.revisionId,waiting.revisionId);
    if (!initiallyInvalid) assert.equal(saved.finishedAt,original.finishedAt);
    const recovered=(await f.call('/agent/requests/'+key)).body;
    assert.equal(recovered.id,created.body.id);
    assert.equal(recovered.runId,waiting.runId);
    assert.equal(recovered.revisionId,waiting.revisionId);
    assert.equal(recovered.stage,initiallyInvalid?'READY_FOR_MODEL':'SUCCEEDED');
    assert.equal(recovered.usedTokens,12);
    assert.equal(recovered.attempts.length,1);
    assert.equal(recovered.attempts[0].status,resultStatus);
    assert.equal((await f.privateCall(event)).body.state,'DEVELOPMENT_BATCH_ALREADY_SETTLED');
    assert.deepEqual(f.queueCounts(),{...before,resultReads:before.resultReads+1});
    assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:1});
    assert.equal(f.wakes.length,0);
    assert.equal(f.store.list('delivery_package',PROJECT).length,0);
    assert.equal(f.store.list('release_approval',PROJECT).length,0);
    const evidence=(await f.call('/agent/requests/'+key+'/execution-evidence')).body;
    assert.equal(evidence.execution.spark.runId,waiting.runId);
    assert.equal(evidence.execution.spark.resultStatus,resultStatus);
    if (!initiallyInvalid) {
      assert.equal(evidence.development.runId,waiting.runId);
      return;
    }
    assert.equal(evidence.development,undefined);
    assert.equal(saved.validation.passed,false);
    const beforeDeniedRepair=f.queueCounts();
    assert.equal((await f.call(path+'/advance',{expectedVersion:recovered.version})).status,403);
    assert.deepEqual(f.queueCounts(),beforeDeniedRepair);
    assert.equal(f.counts().modelCalls,1);
    // Reopen a new, explicit continuation window for the same task.
    f.alignWallClock();
    delete f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST;
    Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_TASK_ID:recovered.id,
      V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()-1000).toISOString(),
      V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+600000).toISOString()});
    await f.restart();
    const generated=await advance(recovered);
    assert.equal(generated.stage,'READY_FOR_RUN');
    assert.equal(generated.id,recovered.id);
    assert.notEqual(generated.revisionId,recovered.revisionId);
    const repairing=await advance(generated);
    const repairedJob=f.store.get('run',repairing.runId,PROJECT).remoteSubmission.prepared;
    f.complete(repairedJob,measure?await measuredSpark(t,f,repairedJob,'development repair'):undefined);
    const finished=await advance(repairing);
    assert.equal(finished.status,'SUCCEEDED');
    assert.equal(finished.attempts[0].runId,waiting.runId);
    assert.equal(finished.attempts[0].status,'VALIDATION_FAILED');
    assert.equal(finished.usedTokens,24);
    assert.deepEqual(f.store.get('run',waiting.runId,PROJECT),saved);
    assert.deepEqual(f.counts(),{modelCalls:2,jobCreates:2});
  });
});

test('a derived scope rehearses only its new package under explicit background consent',async t=>{
  for(const exactWindow of [false,true]) await t.test(exactWindow?'saved task in exact window':'ordinary creation',async t=>{
    const projection='SELECT position_id, client_id, security_code, market_value FROM authorized_positions';
    const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true,
      holdingsRowsFixture:projection});
    const owner=(await f.call('/auth/session')).body.user.id,source=seedContextDerivation(f.store,PROJECT,{actorId:owner});
    const [parent,revision,run]=[source.task,source.revision,source.run].map((item,i)=>f.store.get(['agent','revision','run'][i],item.id,PROJECT));
    const definition=liveLifecyclePlan(11,{contractId:currentLiveLifecycleContract.id}).selectedCases.at(-1),key=randomUUID();
    const body=agentContextDerivationBody({message:definition.request,sql:source.sql,contextId:definition.contextId,derivation:source.derivation});
    const start=Math.max(f.now(),Date.parse(parent.createdAt)+1);
    f.later(start-f.now());
    f.env.V2_PUBLIC_DEVELOPMENT_STARTS_AT=new Date(start).toISOString();
    f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT=new Date(start+3600000).toISOString();
    f.env.V2_INVITED_HOLDINGS_SQL_STAGES='true';
    if(exactWindow)f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
    await f.restart();
    const delegated={...body,background:true,rehearseFiles:true};
    if(exactWindow)assert.equal((await f.call('/agent/tasks',delegated,key)).body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
    else {
      assert.equal((await f.call('/agent/tasks',{...delegated,background:false},key)).status,422);
      assert.equal((await f.call('/agent/tasks',{...delegated,sql:'SELECT 0'},key)).body.code,'AGENT_CONTEXT_SOURCE_INVALID');
      assert.equal((await f.call('/agent/tasks',{...delegated,holdingsSqlScope:'INVITED_DERIVATION'},key)).status,422);
    }
    assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0});
    const created=await f.call('/agent/tasks',exactWindow?body:delegated,key);
    assert.equal(created.status,202,created.body.message);
    assert.equal(created.body.requestBound,exactWindow||undefined);
    assert.equal(created.body.holdingsSqlProtocol,holdingsSqlStagesProtocol);
    assert.equal(created.body.holdingsSqlScope,exactWindow?undefined:'INVITED_DERIVATION');
    const taskPath='/agent/tasks/'+created.body.id;
    if(exactWindow){
      const grant=await f.call(taskPath+'/background',{expectedVersion:created.body.version,prepareFiles:true,rehearseFiles:true});
      assert.equal(grant.status,202,grant.body.message);
      assert.equal(grant.body.rehearseFiles,true);
    }else{
      assert.equal(created.body.rehearsalRequested,true);
      assert.equal(created.body.background.rehearseFiles,true);
      assert.equal((await f.call('/agent/tasks',{...body,background:true},key)).status,409);
    }
    assert.equal(f.wakes.length,1);
    delete f.env.V2_INVITED_HOLDINGS_SQL_STAGES;
    await f.restart();
    const fire=async event=>{
      const response=await f.privateCall(event);
      assert.equal(response.status,200,response.body.code??response.body.message);
      return response.body;
    };
    await fire(f.wakes[0]);await fire(f.wakes[1]);
    const waiting=f.store.get('agent',created.body.id,PROJECT);
    assert.notEqual(waiting.runId,run.id);
    if(!exactWindow){
      const childRevision=f.store.get('revision',waiting.revisionId,PROJECT);
      assert.throws(()=>holdingsSqlGenerationForRevision({...waiting,holdingsSqlScope:undefined},childRevision),
        {code:'HOLDINGS_SQL_GENERATION_CHANGED'});
      assert.throws(()=>holdingsSqlGenerationForRevision({...waiting,derivedFrom:{...waiting.derivedFrom,revisionHash:'0'.repeat(64)}},childRevision),
        {code:'HOLDINGS_SQL_GENERATION_CHANGED'});
    }
    const job=f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared;
    assert.equal(JSON.parse(job.job.body).sql,compileHoldingsRows(projection,{stockOnly:true}));
    const family=validationFamilyForContext(definition.contextId);
    const result={status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
      rows:getContext(definition.contextId).expected,validation:{passed:true,contractId:family.id,
        regressions:family.contextIds.map(contextId=>({contextId,passed:true}))}};
    f.complete(job,result);
    await f.restart();
    assert.deepEqual(f.store.get('agent',created.body.id,PROJECT),waiting);
    const developmentResult=f.resultEvent(job.resultKey);
    await fire(developmentResult);
    await fire(developmentResult);
    assert.equal(f.wakes.length,3);
    const delegatedRehearsal=await fire(f.wakes[2]);
    assert.equal(delegatedRehearsal.rehearsalDispatch?.state,'QUEUED',JSON.stringify(delegatedRehearsal));
    assert.equal((await fire(f.wakes[3])).state,'BATCH_RESERVED');
    const [delivery]=f.store.list('agent_delivery_task',PROJECT);
    const bundle=f.store.get('delivery_package',delivery.packageId,PROJECT),rehearsal=delivery.remoteSubmission.prepared;
    assert.deepEqual(bundle.manifest.source.derivation,waiting.derivedFrom);
    assert.equal(bundle.manifest.source.runId,waiting.runId);
    assert.equal(bundle.manifest.source.revisionId,waiting.revisionId);
    assert.equal(bundle.manifest.source.holdingsCompilation.positionRowsSql,projection);
    assert.equal(bundle.files['main.sql'],compileHoldingsRows(projection,{stockOnly:true}));
    assert.equal(Object.keys(bundle.files).length,8);
    f.complete(rehearsal,{...result,testSqlValidation:{passed:true,sqlHash:sha256(bundle.files['tests.sql'])}});
    await f.restart();
    assert.deepEqual(f.store.get('agent_delivery_task',delivery.id,PROJECT),delivery);
    const rehearsalResult=f.resultEvent(rehearsal.resultKey);
    assert.equal((await fire(rehearsalResult)).state,'REHEARSAL_SETTLED');
    const reviewed=f.store.get('agent_delivery_task',delivery.id,PROJECT);
    await f.restart();
    await fire(rehearsalResult);
    assert.deepEqual(f.store.get('agent_delivery_task',delivery.id,PROJECT),reviewed);
    assert.equal((await fire(f.wakes[3])).state,'REPLAYED');
    const verified=await f.call('/agent/deliveries/'+delivery.id);
    assert.equal(verified.body.stage,'AWAITING_ENGINEER_REVIEW');
    assert.equal(verified.body.verificationId,rehearsal.job.jobId);
    assert.equal(verified.body.rehearsalInitiationEvidence.trigger,'SIGNED_BACKGROUND_EVENT');
    assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
    assert.deepEqual([f.store.get('agent',parent.id,PROJECT),f.store.get('revision',revision.id,PROJECT),f.store.get('run',run.id,PROJECT)],
      [parent,revision,run]);
    assert.equal(f.store.list('release',PROJECT).length,0);
    assert.equal(f.store.list('release_approval',PROJECT).length,0);
  });
});

test('an invited exact window binds derivation from the parent through signed release and both consumer batches',async t=>{
  const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,stableOrigin:true,contextualModel:true});
  const measure=process.env.SHUDUO_TEST_LOCAL_SPARK_DERIVATION==='true';
  const measureRelease=process.env.SHUDUO_TEST_LOCAL_SPARK_DERIVATION_RELEASE==='true';
  const plan=liveLifecyclePlan(11,{contractId:currentLiveLifecycleContract.id}), definition=plan.selectedCases.at(-1);
  const owner=(await f.call('/auth/session')).body.user.id;
  const source=seedContextDerivation(f.store,PROJECT,{actorId:owner});
  const initialParent=f.store.get('agent',source.task.id,PROJECT);
  const key=randomUUID(), target=definition.contextId, family=validationFamilyForContext(target);
  const body=agentContextDerivationBody({message:definition.request,sql:source.sql,
    contextId:target,derivation:source.derivation});
  const starts=Math.max(Date.now(),Date.parse(source.task.createdAt)+1);
  f.later(starts-f.now());
  f.env.V2_PUBLIC_DEVELOPMENT_STARTS_AT=new Date(starts).toISOString();
  f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT=new Date(starts+3600000).toISOString();
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(key),sha256(JSON.stringify(body)));
  await f.restart();
  assert.equal((await f.call('/status')).body.agentDevelopment.derivationBindingSupported,true);
  const parentRevision=await f.call('/revisions/'+source.revision.id);
  assert.equal(parentRevision.status,200);
  assert.equal(parentRevision.body.sql,source.sql);
  for (const wrong of [{...body,sql:'SELECT 0'},{...body,derivation:{...body.derivation,runId:randomUUID()}}]) {
    const denied=await f.call('/agent/tasks',wrong,key);
    assert.equal(denied.body.code,'PUBLIC_DEVELOPMENT_REQUEST_ONLY');
  }
  const created=await f.call('/agent/tasks',body,key);
  assert.equal(created.status,202,created.body.code??created.body.message);
  const original=await f.call('/agent/requests/'+key);
  assert.equal(original.body.id,created.body.id);
  assert.equal(original.body.requestBound,true);
  assert.deepEqual(original.body.derivedFrom,{...source.derivation,contextId:source.task.contextId,
    validationContractId:source.family.id});
  assert.equal(original.body.runId,undefined);
  const taskPath='/agent/tasks/'+created.body.id;
  let task=(await f.call(taskPath+'/advance',{expectedVersion:created.body.version})).body;
  task=(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
  assert.equal(task.stage,'WAITING_FOR_RUN');
  const runId=task.runId;
  assert.notEqual(runId,source.run.id);
  const developmentJob=f.store.get('run',runId,PROJECT).remoteSubmission.prepared;
  f.complete(developmentJob,measure?await measuredSpark(t,f,developmentJob,'derived development'):{
    status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
    rows:getContext(target).expected,validation:{passed:true,contractId:family.id,
      regressions:family.contextIds.map(contextId=>({contextId,passed:true}))},
  });
  task=(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
  assert.equal(task.status,'SUCCEEDED');
  const before=f.counts(), evidencePath='/agent/requests/'+key+'/execution-evidence';
  const evidence=await f.call(evidencePath);
  assert.equal(evidence.body.status,'EXECUTION_RECORDED');
  assert.equal(evidence.body.seedSqlSha256,source.revision.hash);
  assert.deepEqual(evidence.body.derivedFrom,original.body.derivedFrom);
  assert.equal(evidence.body.development.runId,runId);
  assert.equal(evidence.body.development.validationContractId,family.id);
  const preparation=(await f.call(taskPath+'/workflow')).body.preparationSource;
  assert.deepEqual(preparation,{revisionId:task.revisionId,revisionHash:evidence.body.development.revisionHash,runId,
    requirementBinding:evidence.body.development.requirementBinding});
  assert.equal((await f.call(taskPath+'/prepare-delivery',{expectedSource:{...preparation,runId:randomUUID()}},randomUUID())).status,409);
  assert.equal((await f.call(taskPath+'/prepare-delivery',{},randomUUID())).status,422);
  assert.equal(f.store.list('agent_delivery_task',PROJECT).length,0);
  assert.deepEqual(f.store.get('agent',source.task.id,PROJECT),initialParent);
  assert.deepEqual(f.counts(),before);
  const checkpoint=join(f.directory,'derived-case.json'), bill=join(f.directory,'derived-bill.json');
  const evaluationRunId=randomUUID(), startedAt=new Date(starts).toISOString();
  const approvals=Array.from({length:10},(_,index)=>sha256('derived fixture approval '+index));
  const submittedAt=created.body.createdAt;
  const item={...liveCaseCheckpoint(definition,startedAt,plan.caseSetDigest,{contractId:plan.contract.id,evaluationRunId}),
    status:'PAUSED',phase:'CODE_AND_DEBUG',taskId:task.id,actions:{agent:{key,status:'CONFIRMED',id:task.id,bodyHash:sha256(JSON.stringify(body))}},
    derivationSource:{protocol:'shuduo-cloud-v3-derivation-source/v1',sourceCaseId:definition.sourceCaseId,contextId:source.task.contextId,
      validationContractId:source.family.id,taskId:source.task.id,revisionId:source.revision.id,runId:source.run.id,
      revisionHash:source.revision.hash,completionDigest:sha256('fixture parent completion')}};
  const origin=new URL(f.base).origin;
  writeFileSync(checkpoint,JSON.stringify({evaluationRunId,contract:plan.contract,startedAt,caseSetDigest:plan.caseSetDigest,
    caseLimit:11,origin,projectId:PROJECT,reviewedSource:'a'.repeat(40),
    previousCase:{checkpointDigest:sha256('fixture prior checkpoint'),completionDigest:sha256('fixture prior completion'),
      approvalDigest:approvals.at(-1),approvalDigests:approvals,reserveCny:64},
    submission:{actorId:owner,submittedAt,bill:{unsettledReserveCny:64}},outcomes:[item]}),{mode:0o600});
  writeSubprocessBill(bill);
  const requests=[];
  let losePublication=false;
  const client=new V2Client({baseUrl:f.base,fetchImpl:async(url,options)=>{
    const uri=new URL(url), path=uri.pathname.slice('/api/v2'.length)+uri.search;
    requests.push({method:options.method,path});
    const result=await f.call(path,options.body?JSON.parse(options.body):undefined,options.headers['Idempotency-Key']);
    if (losePublication && options.method==='POST' && path===taskPath+'/publication') {
      assert.equal(result.status,202);
      losePublication=false;
      throw Error('synthetic derivative publication response lost');
    }
    return new Response(JSON.stringify(result.body),{status:result.status});
  }});
  const cli=async(action,flags=[],exit=0)=>{
    requests.length=0;
    let result,message;
    const code=await runV2Cli(['agent',action,'--checkpoint',checkpoint,...flags],{},
      {client,output:line=>{result=JSON.parse(line);},error:line=>{message=line;}});
    assert.equal(code,exit,message);
    return result;
  };
  const confirm=['--bill-file',bill,'--confirm'];
  assert.equal((await cli('v3-inspect')).status,'DEVELOPMENT_BOUND');
  const {delivery}=await cli('v3-prepare-delivery',confirm);
  const bundle=f.store.get('delivery_package',delivery.packageId,PROJECT);
  assert.deepEqual(bundle.manifest.source.derivation,original.body.derivedFrom);
  const started=await cli('v3-rehearse',confirm);
  const queued=f.store.get('agent_delivery_task',delivery.id,PROJECT).remoteSubmission.prepared;
  f.complete(queued,measure?await measuredSpark(t,f,queued,'derived file rehearsal'):{
    status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
    rows:getContext(target).expected,validation:{passed:true,contractId:family.id,
      regressions:family.contextIds.map(contextId=>({contextId,passed:true}))},
    testSqlValidation:{passed:true,sqlHash:sha256(JSON.parse(queued.job.body).testSql)},
  });
  const settled=await cli('v3-rehearse',['--settle']);
  assert.equal(settled.delivery.rehearsal.id,started.delivery.rehearsal.id);
  assert.equal(settled.delivery.rehearsal.status,'SUCCEEDED');
  const evidenceReviewPath=agentReviewEvidencePath({taskId:task.id,deliveryId:delivery.id,requestSha256:sha256(body.message)});
  const review=(await f.call(evidenceReviewPath)).body;
  assert.equal(review.status,'REVIEW_EVIDENCE_READY',review.reason);
  assert.deepEqual(review.derivedFrom,original.body.derivedFrom);
  assert.equal(Object.keys(review.delivery.fileHashes).length,8);
  const after=f.counts();
  f.store.update('revision',source.revision.id,PROJECT,{hash:'f'.repeat(64)});
  assert.equal((await f.call(evidencePath)).body.status,'UNCONFIRMED');
  assert.equal((await f.call(evidenceReviewPath)).body.status,'UNCONFIRMED');
  assert.deepEqual(f.counts(),after);
  f.store.update('revision',source.revision.id,PROJECT,{hash:source.revision.hash});

  const reviewFile=join(f.directory,'derivative-publication-review.json');
  assert.equal((await cli('v3-publication-review',['--out-file',reviewFile])).status,'REVIEW_FILE_READY');
  const draft=JSON.parse(readFileSync(reviewFile,'utf8'));
  assert.deepEqual(draft.package.manifest.source.derivation,original.body.derivedFrom);
  assert.equal(draft.basis.evidence.delivery.packageDigest,delivery.packageDigest);
  const reviewed={...draft,attestations:Object.fromEntries(Object.keys(draft.attestations).map(key=>[key,true]))};
  writeFileSync(reviewFile,JSON.stringify(reviewed));
  f.alignWallClock();
  Object.assign(f.env,{
    V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
    V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()-1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
    V2_PUBLIC_PUBLICATION_TASK_ID:task.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:delivery.packageDigest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID:settled.delivery.rehearsal.id,
    V2_PRIVATE_RELEASE_ENABLED:'true',V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-synthetic-derived',
    V2_SCHEDULER_TICK_SECRET:'synthetic-derived-release-authorization-1234567890',
  });
  await f.restart();
  const selector={sourceKind:'AGENT',sourceRunId:task.runId,packageDigest:delivery.packageDigest,verificationId:settled.delivery.rehearsal.id};
  const workflow=await checkedAgentWorkflow((await f.call(taskPath+'/workflow')).body,
    {taskId:task.id,contextId:target,revisionId:task.revisionId,runId:task.runId,manual:false});
  const preflightPath=publicationPreflightPath(task.id,selector), preflight=(await f.call(preflightPath)).body;
  const checked=await checkedCloudPublicationPreflight(preflight,workflow);
  assert.equal(checked.reviewDigest,draft.reviewDigest);
  for (const key of ['packageDigest','verificationId']) {
    const changed=structuredClone(preflight);
    changed.basis.evidence.delivery[key]=key==='packageDigest'?'a'.repeat(64):randomUUID();
    changed.reviewDigest=sha256(JSON.stringify(changed.basis));
    await assert.rejects(checkedCloudPublicationPreflight(changed,workflow),/未确认/);
  }
  const originalPublish=cloudPublicationRequest(selector,delivery.packageId,reviewed.attestations,checked.reviewDigest);
  const {reviewDigest,...withoutDigest}=originalPublish.body;
  assert.equal((await f.call(taskPath+'/publication',withoutDigest,randomUUID())).status,422);
  assert.equal((await f.call(taskPath+'/publication',{...originalPublish.body,reviewDigest:'f'.repeat(64)},randomUUID())).status,409);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  losePublication=true;
  assert.equal((await cli('v3-publish',['--review-file',reviewFile,...confirm])).reason,'INSPECT_ORIGINAL_PUBLICATION');
  assert.equal(requests.filter(entry=>entry.method==='POST').length,1);
  const {publication}=await cli('v3-publish',['--reconcile']);
  assert.equal(publication.status,'WAITING_SCHEDULER');
  assert.equal(requests.filter(entry=>entry.method==='POST').length,0);
  assert.equal(f.store.list('release_approval',PROJECT).length,1);
  const {releaseId,batchIds}=publication;
  const observed=await f.call(publicationRequestReceiptPath(task.id,JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.publication.key));
  assert.equal(checkedExactPublicationReceipt(observed.body,{taskId:task.id,revisionId:task.revisionId,
    revisionHash:evidence.body.development.revisionHash,runId:task.runId,packageId:delivery.packageId,
    packageDigest:selector.packageDigest,verificationId:selector.verificationId,reviewDigest}),releaseId);
  const timer=(mark,forged=false)=>{
    const triggerName=f.env.V2_PRIVATE_RELEASE_TRIGGER_NAMES,timestamp=String(f.now()),nonce=mark.repeat(24);
    const signed=JSON.stringify({releaseId,triggerName,expiresAt:f.now()+300000});
    return {triggerName,triggerTime:new Date(f.now()).toISOString(),payload:JSON.stringify({
      operation:'PRIVATE_RELEASE_TIMER_V1',timestamp,nonce,body:signed,
      signature:forged?'bad':signSchedulerTick({sharedSecret:f.env.V2_SCHEDULER_TICK_SECRET,timestamp,nonce,body:signed}),
    })};
  };
  assert.equal((await f.privateCall(timer('x',true))).status,401);
  const alternative=seedContextDerivation(f.store,PROJECT,{actorId:owner});
  assert.equal(alternative.sql,source.sql);
  f.store.update('agent',task.id,PROJECT,{derivedFrom:{...alternative.derivation,contextId:source.task.contextId,
    validationContractId:source.family.id}});
  // This alternative is a valid same-SQL parent, but not the reviewed one.
  assert.equal((await f.call(evidencePath)).body.status,'EXECUTION_RECORDED');
  assert.equal((await f.privateCall(timer('y'))).status,409);
  assert.deepEqual(f.counts(),after);
  f.store.update('agent',task.id,PROJECT,{derivedFrom:original.body.derivedFrom});

  f.later(1000);
  for (const [index,id] of batchIds.entries()) {
    if (index) f.later(60001);
    const tick=timer(index?'b':'a');
    assert.equal((await f.privateCall(tick)).status,200);
    const run=f.store.get('release_run',id,PROJECT), prepared=run.remoteSubmission.prepared;
    assert.equal(prepared.job.jobId,id);
    assert.equal(JSON.parse(prepared.job.body).context.id,target);
    assert.equal(f.counts().jobCreates,after.jobCreates+index+1);
    f.complete(prepared,measureRelease?await measuredSpark(t,f,prepared,'derived release batch '+(index+1)):{
      status:'SUCCEEDED',engine:'Apache Spark',engineVersion:'3.5.9',mainSqlExecuted:true,durationMs:100,
      rows:stockConsumerRows,validation:{passed:true,contractId:family.id,
        regressions:family.contextIds.map(contextId=>({contextId,passed:true}))},
      testSqlValidation:{passed:true,sqlHash:sha256(JSON.parse(prepared.job.body).testSql)},
    });
    assert.equal((await f.privateCall(tick)).body.replayed,true);
    assert.equal(f.store.get('release_run',id,PROJECT).status,'SUCCEEDED');
    assert.equal(f.counts().jobCreates,after.jobCreates+index+1);
  }
  const finished=(await cli('v3-publish',['--reconcile'])).publication;
  assert.equal(finished.monitoringStatus,'VERIFIED');
  assert.deepEqual(finished.monitoring.map(row=>row.batchId),batchIds);
  const monitorHref='/v2/?'+new URLSearchParams({module:'ops',taskId:task.id,releaseId,revisionId:evidence.body.development.revisionId,
    firstBatchId:batchIds[0],secondBatchId:batchIds[1]})+'#ops-exact-publication';
  const monitor=await readOpsPublication(async path=>(await f.call(path)).body,opsPublicationTarget(new URL(monitorHref,f.base).href));
  assert.equal(monitor.health,'HEALTHY');
  assert.equal(monitor.monitoringVerified,true);
  const reader=async path=>(await f.call(path)).body;
  const originalTarget={...opsPublicationTarget(new URL(monitorHref,f.base).href),source:monitor.source};
  const returnHref=publicationMonitorHref(originalTarget,true);
  const returnTarget=opsPublicationTarget(new URL(returnHref,f.base).href,true);
  assert.deepEqual(returnTarget,originalTarget);
  assert.equal(opsPublicationTarget(new URL(returnHref.replace('&reviewDigest=','&otherDigest='),f.base).href,true),null);
  await assert.rejects(readOpsPublication(reader,{...returnTarget,source:{...returnTarget.source,packageDigest:'f'.repeat(64)}}),/来源不一致/);
  await assert.rejects(readOpsPublication(reader,{...returnTarget,source:{...returnTarget.source,verificationId:randomUUID()}}),/来源不一致/);
  await assert.rejects(readOpsPublication(reader,{...returnTarget,source:{...returnTarget.source,reviewDigest:'f'.repeat(64)}}),/来源不一致/);
  const originalEvent=f.store.list('monitor_event',PROJECT).find(event=>event.releaseId===releaseId);
  const readOnlyCounts=f.queueCounts();
  f.store.update('monitor_event',originalEvent.id,PROJECT,{packageDigest:'0'.repeat(64)});
  const unconfirmed=await readOpsPublication(reader,returnTarget);
  assert.equal(unconfirmed.monitoringVerified,false);
  assert.ok(unconfirmed.batches.every(batch=>!batch.serviceHref&&!batch.reportSource));
  f.store.update('monitor_event',originalEvent.id,PROJECT,{packageDigest:originalEvent.packageDigest});
  assert.deepEqual(f.queueCounts(),readOnlyCounts);
  for (const [index,batch] of monitor.batches.entries()) {
    const serviceUrl=new URL(batch.serviceHref,f.base).href, parsed=serviceSourceFromLocation(serviceUrl);
    assert.equal(parsed.binding.releaseId,releaseId);
    assert.equal(serviceBatchFromLocation(serviceUrl,parsed.binding),batchIds[index]);
  }
  const consumed=[];
  for (const [index,batchId] of batchIds.entries()) {
    consumed.push(await consumeOriginalBatch(f,cli,{taskId:task.id,releaseId,packageDigest:delivery.packageDigest,batchId,
      sequence:index+1,origin,expectedRows:stockConsumerRows,differentContextRows:baseConsumerRows}));
  }
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restart();
  const proofPath=join(f.directory,'derived-completion.json'), beforeProof=readFileSync(checkpoint);
  const proof=await cli('v3-complete',['--first-plan',consumed[0].flags[1],'--second-plan',consumed[1].flags[1],'--out-file',proofPath]);
  assert.equal(proof.scope,'LOCAL_MATCHED_ONLY');
  assert.equal(requests.length,10);
  assert.ok(requests.every(entry=>entry.method==='GET'));
  delete f.env.V2_PRIVATE_DATA_SERVICES_ENABLED;
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  delete f.env.V2_PUBLIC_SERVICE_PLAN;
  await f.restart();
  const callCount=f.store.list('service_call',PROJECT).length;
  const historyTargets=monitor.batches.map(batch=>batchServiceHistoryTarget(new URL(batch.serviceHref,origin).href));
  for (const [index,history] of historyTargets.entries()) {
    const path=serviceEvidencePath(history.binding)+'&release_batch_id='+history.batchId;
    const saved=await f.call(path);
    assert.equal(saved.status,200,saved.body.message);
    const result=checkedBatchConsumption(saved.body,history.binding,batchIds[index]);
    assert.equal(result.truncated,false);
    assert.deepEqual(result.services.filter(s=>s.status==='VERIFIED').map(s=>s.serviceType).sort(),['DAPI','XAPI']);
    assert.ok(result.services.filter(s=>s.call).every(s=>s.call.applicationStatus==='REVOKED'&&s.sourceRunIds[0]===batchIds[index]));
    assert.throws(()=>checkedBatchConsumption(saved.body,history.binding,batchIds[1-index]),/未确认/);
    assert.equal((await f.call(path+'&release_batch_id='+batchIds[1-index])).status,422);
    const reportTarget=opsPublicationTarget(new URL(publicationBatchReportHref(history.publication,history.batchId),origin).href);
    assert.deepEqual(reportTarget,{...history.publication,reportBatchId:batchIds[index]});
    const reportSource=monitor.batches[index].reportSource;
    const report=await f.call(privateBatchReportPath(reportSource));
    assert.equal(report.status,200,report.body.message);
    assert.deepEqual(report.body.metrics.map(metric=>metric.value),['2250.00','1750.00','500.00']);
    assert.equal(report.body.source.batchId,history.batchId);
    const attachment=await f.call(privateBatchReportPath(reportSource,report.body.digest));
    assert.equal(attachment.status,200);
    assert.match(attachment.headers.get('content-disposition'),/^attachment;/);
    assert.deepEqual(attachment.body,report.body);
    assert.equal((await f.call(privateBatchReportPath(reportSource,'f'.repeat(64)))).status,409);
  }
  const sourcePath=serviceEvidencePath(historyTargets[0].binding);
  assert.equal((await f.call(sourcePath+'&release_batch_id='+task.runId)).status,409);
  assert.ok([401,403].includes((await fetch(f.base+sourcePath+'&release_batch_id='+batchIds[0])).status));
  assert.equal(f.store.list('service_call',PROJECT).length,callCount);
  assert.deepEqual(readFileSync(checkpoint),beforeProof);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:4});
  assert.deepEqual(f.store.get('agent',source.task.id,PROJECT),initialParent);
});

test('a settled original development failure allows the next case while pending usage and Spark stay unresolved',async t=>{
  const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,stableOrigin:true});
  const checkpoint=join(f.directory,'failed-case.json'), bill=join(f.directory,'bill.json'),
    outFile=join(f.directory,'failure.json'), nextPath=join(f.directory,'next.json');
  const month=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(Date.now());
  writeFileSync(bill,JSON.stringify({checkedAt:new Date().toISOString(),unsettledReserveCny:64,maxIncrementCny:2,
    pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:'CNY',PretaxAmount:'20.00'}]}}}]}),{mode:0o600});
  const calls=[],client=new V2Client({baseUrl:f.base,fetchImpl:async(url,options)=>{
    const uri=new URL(url), path=uri.pathname.slice('/api/v2'.length)+uri.search;
    calls.push({method:options.method,path});
    const reply=await f.call(path,options.body?JSON.parse(options.body):undefined,options.headers['Idempotency-Key']);
    return new Response(JSON.stringify(reply.body),{status:reply.status});
  }});
  const cli=async(action,flags,exit=0,path=checkpoint)=>{
    calls.length=0;
    let value,message;
    assert.equal(await runV2Cli(['agent',action,'--checkpoint',path,...flags],{},
      {client,output:line=>{value=JSON.parse(line);},error:line=>{message=line;}}),exit,message);
    return value;
  };
  const source='a'.repeat(40);
  await cli('v3-start',['--source-revision',source]);
  const created=await cli('v3-start',['--bill-file',bill,'--confirm']);
  const taskPath='/agent/tasks/'+created.taskId;
  const advance=async version=>{
    f.alignWallClock();
    const response=await f.call(taskPath+'/advance',{expectedVersion:version});
    assert.equal(response.status,200);
    return response.body;
  };
  const evidencePath='/agent/requests/'+JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0].actions.agent.key+'/execution-evidence';
  const inspectReads=[{method:'GET',path:'/auth/session'},{method:'GET',path:evidencePath}];
  const pending=async()=>{
    const snapshot=readFileSync(checkpoint);
    const proof=await cli('v3-settle-failure',['--out-file',outFile]);
    assert.equal(proof.reason,'DEVELOPMENT_FAILURE_NOT_SETTLED');
    assert.deepEqual(calls,inspectReads);
    assert.equal(existsSync(outFile),false);
    assert.deepEqual(readFileSync(checkpoint),snapshot);
  };
  let task=await advance((await f.call(taskPath)).body.version);
  task=await advance(task.version);
  assert.equal(task.stage,'WAITING_FOR_RUN');
  const runId=task.runId, prepared=f.store.get('run',runId,PROJECT).remoteSubmission.prepared;
  await pending();
  f.complete(prepared,{status:'FAILED',engine:'Apache Spark',engineVersion:'3.5.9',durationMs:100,error:'fixture SQL error'});
  task=await advance(task.version);
  assert.equal(task.stage,'READY_FOR_MODEL');
  task=await advance(task.version);
  assert.equal(task.status,'FAILED');
  assert.equal(task.code,'AGENT_SQL_UNCHANGED_AFTER_FAILURE');
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
  await f.restart();
  const rawTask=f.store.get('agent',task.id,PROJECT);
  f.store.update('agent',task.id,PROJECT,{attempts:rawTask.attempts.map((attempt,index)=>index===0?{...attempt,usageEstimated:true}:attempt)});
  await pending();
  f.store.update('agent',task.id,PROJECT,{attempts:rawTask.attempts});
  const run=f.store.get('run',runId,PROJECT);
  f.store.update('run',runId,PROJECT,{code:'REMOTE_SPARK_TIMEOUT'});
  await pending();
  f.store.update('run',runId,PROJECT,{code:run.code});
  const beforeSettlement=readFileSync(checkpoint), beforeCounts=f.counts();
  const failure=await cli('v3-settle-failure',['--out-file',outFile]);
  assert.equal(failure.status,'FAILURE_RECEIPT_SAVED');
  assert.equal(failure.scope,'LOCAL_SETTLED_FAILURE_ONLY');
  assert.equal(statSync(outFile).mode&0o777,0o600);
  assert.deepEqual(calls,inspectReads);
  const receipt=JSON.parse(readFileSync(outFile,'utf8'));
  assert.deepEqual(receipt.failure.sparkRunIds,[runId]);
  assert.equal(receipt.failure.modelAttempts,2);
  assert.equal(receipt.failure.ledgerTokens,24);
  assert.equal(receipt.failure.sparkDurationMs,100);
  assert.deepEqual(readFileSync(checkpoint),beforeSettlement);
  assert.deepEqual(f.counts(),beforeCounts);
  const next=await cli('v3-prepare-next',['--first-checkpoint',checkpoint,'--completion-file',outFile,'--source-revision',source],0,nextPath);
  assert.equal(next.caseId,'v3-fresh--cash-change');
  const binding=await cli('v3-start',['--window-binding'],0,nextPath);
  assert.equal(binding.previousCase.reserveCny,64);
  assert.deepEqual(binding.previousCase.usageFloor,{month,modelCalls:2,remoteSparkRuns:1,remoteSparkSeconds:0.1});
  const report=await cli('v3-run',['--completion-file',outFile,'--next-checkpoint',nextPath]);
  assert.equal(report.expectedCaseCount,20);
  assert.equal(report.verifiedCloudCaseCount,0);
  assert.equal(report.cases[0].status,'LOCAL_FAILURE_SETTLED_ONLY');
  assert.equal(report.cases[1].creationStatus,'PREPARED');
  assert.equal(report.score.localOnlyFailures,1);
  assert.equal(report.score.settledCloudFailures,0);
  assert.equal(report.cases.find(row=>row.sourceCaseId===report.cases[0].caseId).status,'LOCAL_SOURCE_FAILED');
  assert.deepEqual(calls,[]);
  const tampered=join(f.directory,'tampered-failure.json');
  writeFileSync(tampered,JSON.stringify({...receipt,taskId:randomUUID()}),{mode:0o600});
  await cli('v3-run',['--completion-file',tampered],1);
});

test('original file and publication Worker failures settle read-only while unfinished work retains reservations',async t=>{
  for (const stage of ['FILE_REHEARSAL','PUBLICATION']) await t.test(stage,async t=>{
    const f=await fixture(t,{startupPreflight:true,structuredRequirement:true,stableOrigin:true,queueTimeoutMs:30000});
    const checkpoint=join(f.directory,'original.json'), bill=join(f.directory,'bill.json'),
      failureFile=join(f.directory,'failure.json'), nextPath=join(f.directory,'next.json');
    writeSubprocessBill(bill);
    const calls=[], client=new V2Client({baseUrl:f.base,fetchImpl:async(url,options)=>{
      const uri=new URL(url), path=uri.pathname.slice('/api/v2'.length)+uri.search;
      calls.push({method:options.method,path});
      const response=await f.call(path,options.body?JSON.parse(options.body):undefined,options.headers['Idempotency-Key']);
      return new Response(JSON.stringify(response.body),{status:response.status});
    }});
    const cli=async(action,flags=[],path=checkpoint)=>{
      calls.length=0;
      let result,message;
      const code=await runV2Cli(['agent',action,'--checkpoint',path,...flags],{},
        {client,output:line=>{result=JSON.parse(line);},error:line=>{message=line;}});
      assert.equal(code,0,message);
      return result;
    };
    const confirm=['--bill-file',bill,'--confirm'];
    await cli('v3-start',['--source-revision','a'.repeat(40)]);
    const created=await cli('v3-start',confirm);
    const taskPath='/agent/tasks/'+created.taskId;
    let task=(await f.call(taskPath)).body;
    task=(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
    task=(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
    f.complete(f.store.get('run',task.runId,PROJECT).remoteSubmission.prepared);
    task=(await f.call(taskPath+'/advance',{expectedVersion:task.version})).body;
    assert.equal(task.status,'SUCCEEDED');
    assert.equal((await cli('v3-inspect')).status,'DEVELOPMENT_BOUND');
    const {delivery}=await cli('v3-prepare-delivery',confirm);
    const opened=await cli('v3-rehearse',confirm), verificationId=opened.delivery.rehearsal.id;
    const rehearsalJob=f.store.get('agent_delivery_task',delivery.id,PROJECT).remoteSubmission.prepared;
    const pending=async(reason,requestPath)=>{
      const snapshot=readFileSync(checkpoint), queues=f.queueCounts();
      assert.equal((await cli('v3-settle-failure',['--out-file',failureFile])).reason,reason);
      assert.deepEqual(calls,[{method:'GET',path:'/auth/session'},{method:'GET',path:requestPath}]);
      assert.equal(existsSync(failureFile),false);
      assert.deepEqual(f.queueCounts(),queues);
      assert.deepEqual(readFileSync(checkpoint),snapshot);
    };
    const read=()=>JSON.parse(readFileSync(checkpoint,'utf8')).outcomes[0];
    const deliveryReceiptPath=taskPath+'/delivery-requests/'+read().actions.delivery.key;
    const readRehearsal=async()=>checkedAgentWorkflow((await f.call(taskPath+'/workflow')).body,{
      taskId:task.id,contextId:task.contextId,runId:task.runId,revisionId:task.revisionId,manual:false,
    });
    const originalFailure={status:'FAILED',engine:'Apache Spark',engineVersion:'3.5.9'};
    let settledIds, settledPath, seconds;
    if (stage==='FILE_REHEARSAL') {
      await pending('FILE_REHEARSAL_FAILURE_NOT_SETTLED',deliveryReceiptPath);
      assert.equal((await readRehearsal()).verification.workerResult,undefined);
      f.later(30001);
      await pending('FILE_REHEARSAL_FAILURE_NOT_SETTLED',deliveryReceiptPath);
      assert.equal((await readRehearsal()).verification.workerResult,'PENDING');
      f.complete(rehearsalJob,{...originalFailure,durationMs:0});
      assert.equal((await cli('v3-rehearse',['--settle'])).delivery.rehearsal.status,'FAILED');
      const verified=f.store.get('delivery_verification',verificationId,PROJECT);
      assert.equal(verified.durationMs,undefined);
      f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:'f'.repeat(64)});
      await pending('FILE_REHEARSAL_FAILURE_NOT_SETTLED',deliveryReceiptPath);
      assert.equal((await readRehearsal()).verification.workerResult,'PENDING');
      f.store.update('delivery_verification',verificationId,PROJECT,{workerResultDigest:verified.workerResultDigest});
      assert.equal((await readRehearsal()).verification.workerResult,'CONFIRMED');
      settledIds=[verificationId];settledPath=deliveryReceiptPath;seconds=30100;
    } else {
      f.complete(rehearsalJob);
      assert.equal((await cli('v3-rehearse',['--settle'])).delivery.rehearsal.status,'SUCCEEDED');
      const file=join(f.directory,'review.json');
      await cli('v3-publication-review',['--out-file',file]);
      const review=JSON.parse(readFileSync(file,'utf8'));
      writeFileSync(file,JSON.stringify({...review,attestations:Object.fromEntries(Object.keys(review.attestations).map(key=>[key,true]))}));
      f.alignWallClock();
      Object.assign(f.env,{V2_FC_PUBLIC_WRITE_SCOPE:'PUBLICATION_ONLY',
        V2_PUBLIC_PUBLICATION_STARTS_AT:new Date(f.now()-1000).toISOString(),
        V2_PUBLIC_PUBLICATION_EXPIRES_AT:new Date(f.now()+600000).toISOString(),
        V2_PUBLIC_PUBLICATION_TASK_ID:task.id,V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST:delivery.packageDigest,
        V2_PUBLIC_PUBLICATION_VERIFICATION_ID:verificationId,V2_PRIVATE_RELEASE_ENABLED:'true',
        V2_PRIVATE_RELEASE_TRIGGER_NAMES:'shuduo-release-synthetic-failure',V2_SCHEDULER_TICK_SECRET:'synthetic-failure-release-authorization-1234'});
      await f.restart();
      const {publication}=await cli('v3-publish',['--review-file',file,...confirm]);
      const {releaseId,batchIds}=publication;
      settledPath=publicationRequestReceiptPath(task.id,read().actions.publication.key);
      const monitorTarget=opsPublicationTarget(new URL('/v2/?'+new URLSearchParams({
        module:'ops',taskId:task.id,releaseId,revisionId:task.revisionId,firstBatchId:batchIds[0],secondBatchId:batchIds[1],
      }),f.base).href);
      const readMonitor=()=>readOpsPublication(async path=>(await f.call(path)).body,monitorTarget);
      const tick=letter=>{
        const triggerName=f.env.V2_PRIVATE_RELEASE_TRIGGER_NAMES,timestamp=String(f.now()),nonce=letter.repeat(24);
        const body=JSON.stringify({releaseId,triggerName,expiresAt:f.now()+300000});
        return {triggerName,triggerTime:new Date(f.now()).toISOString(),payload:JSON.stringify({
          operation:'PRIVATE_RELEASE_TIMER_V1',timestamp,nonce,body,
          signature:signSchedulerTick({sharedSecret:f.env.V2_SCHEDULER_TICK_SECRET,timestamp,nonce,body}),
        })};
      };
      f.later(1000);
      const first=tick('a');
      assert.equal((await f.privateCall(first)).status,200);
      f.complete(f.store.get('release_run',batchIds[0],PROJECT).remoteSubmission.prepared,{...originalFailure,durationMs:123});
      assert.equal((await f.privateCall(first)).body.replayed,true);
      await pending('PUBLICATION_FAILURE_NOT_SETTLED',settledPath);
      const partial=await readMonitor();
      assert.equal(partial.failureSettlement,'PENDING');
      assert.deepEqual(partial.batches.map(batch=>batch.workerResult),['CONFIRMED',undefined]);
      const partialContinuation=await cli('v3-reconcile');
      assert.equal(partialContinuation.publication.monitoringStatus,'NEEDS_ATTENTION');
      assert.equal(partialContinuation.next,undefined);
      assert.deepEqual(calls,[{method:'GET',path:'/auth/session'},{method:'GET',path:settledPath}]);
      assert.equal(read().actions.publication.monitoringObservation.failureConfirmed,false);
      assert.equal((await cli('v3-run')).cases[0].checkpointStage,'MONITORING_UNCONFIRMED');
      f.later(60001);
      const second=tick('b');
      assert.equal((await f.privateCall(second)).status,200);
      f.later(30001);
      await pending('PUBLICATION_FAILURE_NOT_SETTLED',settledPath);
      assert.deepEqual((await readMonitor()).batches.map(batch=>batch.workerResult),['CONFIRMED','PENDING']);
      f.complete(f.store.get('release_run',batchIds[1],PROJECT).remoteSubmission.prepared);
      assert.equal((await f.privateCall(second)).body.replayed,true);
      const secondRun=f.store.get('release_run',batchIds[1],PROJECT);
      f.store.update('release_run',secondRun.id,PROJECT,{workerResultDigest:'e'.repeat(64)});
      await pending('PUBLICATION_FAILURE_NOT_SETTLED',settledPath);
      assert.equal((await readMonitor()).failureSettlement,'PENDING');
      assert.equal((await cli('v3-reconcile')).next,undefined);
      assert.equal(read().actions.publication.monitoringObservation.failureConfirmed,false);
      f.store.update('release_run',secondRun.id,PROJECT,{workerResultDigest:secondRun.workerResultDigest});
      const failedEvent=f.store.list('monitor_event',PROJECT).find(event=>event.releaseRunId===batchIds[0]&&event.type==='BATCH_FAILED');
      f.store.update('monitor_event',failedEvent.id,PROJECT,{observedAt:new Date(Date.parse(secondRun.triggeredAt)+1).toISOString()});
      await pending('PUBLICATION_FAILURE_NOT_SETTLED',settledPath);
      assert.equal((await readMonitor()).failureSettlement,'PENDING');
      f.store.update('monitor_event',failedEvent.id,PROJECT,{observedAt:failedEvent.observedAt});
      const monitored=await readMonitor();
      assert.equal(monitored.failureSettlement,'CONFIRMED');
      assert.ok(monitored.batches.every(batch=>batch.workerResult==='CONFIRMED'&&!batch.serviceHref&&!batch.reportSource));
      assert.equal((await f.call('/release/runs/'+batchIds[0])).body.workerResultDigest,undefined);
      settledIds=batchIds;seconds=423;
    }
    f.env.V2_FC_PUBLIC_READ_ONLY='true';
    delete f.env.V2_FC_PUBLIC_WRITE_SCOPE;
    await f.restart();
    const queues=f.queueCounts(), counts=f.counts();
    if (stage==='PUBLICATION') {
      const continuation=await cli('v3-reconcile');
      assert.deepEqual(continuation.next,{step:'FAILURE_SETTLEMENT',status:'HANDOFF_REQUIRED',
        reason:'ORIGINAL_PUBLICATION_FAILURE_RECEIPT_REQUIRED'});
      assert.deepEqual(calls,[{method:'GET',path:'/auth/session'},{method:'GET',path:settledPath}]);
      assert.equal((await cli('v3-run')).cases[0].checkpointStage,'PUBLICATION_FAILURE_UNSETTLED');
      assert.deepEqual(read().actions.publication.monitoringObservation.batches.map(batch=>batch.status),['FAILED','SUCCEEDED']);
      const originalObservation=readFileSync(checkpoint);
      assert.deepEqual((await cli('v3-reconcile')).next,continuation.next);
      assert.deepEqual(readFileSync(checkpoint),originalObservation);
      const source=f.store.get('release_run',settledIds[1],PROJECT);
      f.store.update('release_run',source.id,PROJECT,{workerResultDigest:'e'.repeat(64)});
      const contradictory=await cli('v3-reconcile');
      assert.equal(contradictory.reason,'ORIGINAL_PUBLICATION_UNCONFIRMED');
      assert.equal(contradictory.next,undefined);
      assert.deepEqual(readFileSync(checkpoint),originalObservation);
      f.store.update('release_run',source.id,PROJECT,{workerResultDigest:source.workerResultDigest});
      assert.equal(existsSync(failureFile),false);
    }
    const checkpointBytes=readFileSync(checkpoint);
    if (stage==='PUBLICATION') t.mock.method(Date,'now',()=>f.now());
    const settled=await cli('v3-settle-failure',['--out-file',failureFile]);
    assert.equal(settled.status,'FAILURE_RECEIPT_SAVED');
    assert.equal(settled.scope,'LOCAL_SETTLED_FAILURE_ONLY');
    assert.deepEqual(calls,[{method:'GET',path:'/auth/session'},{method:'GET',path:settledPath}]);
    assert.deepEqual(f.counts(),counts);
    assert.deepEqual(f.queueCounts(),queues);
    assert.deepEqual(readFileSync(checkpoint),checkpointBytes);
    const receipt=JSON.parse(readFileSync(failureFile,'utf8'));
    assert.equal(receipt.failure.kind,stage);
    assert.deepEqual(receipt.failure.batches.map(batch=>batch.id),settledIds);
    const next=await cli('v3-prepare-next',['--first-checkpoint',checkpoint,'--completion-file',failureFile,'--source-revision','a'.repeat(40)],nextPath);
    assert.equal(next.status,'PREPARED');
    const {previousCase}=await cli('v3-start',['--window-binding'],nextPath);
    assert.equal(previousCase.reserveCny,64);
    assert.equal(previousCase.usageFloor.modelCalls,1);
    assert.equal(previousCase.usageFloor.remoteSparkRuns,stage==='FILE_REHEARSAL'?2:4);
    assert.equal(Math.round(previousCase.usageFloor.remoteSparkSeconds*1000),seconds);
    const report=await cli('v3-run',['--completion-file',failureFile,'--next-checkpoint',nextPath]);
    assert.equal(report.cases[0].status,'LOCAL_FAILURE_SETTLED_ONLY');
    assert.equal(report.verifiedCloudCaseCount,0);
    assert.equal(report.expectedCaseCount,20);
    assert.deepEqual(calls,[]);
  });
});

test('invited development reaches versioned files across restart without another task or submission', async t => {
  const f = await fixture(t);
  let task = (await f.call('/agent/tasks', taskInput)).body;
  task = (await f.call(`/agent/tasks/${task.id}/advance`, { expectedVersion: task.version })).body;
  assert.equal(task.stage, 'READY_FOR_RUN'); assert.equal(f.counts().modelCalls, 1);
  task = (await f.call(`/agent/tasks/${task.id}/advance`, { expectedVersion: task.version })).body;
  assert.equal(task.stage, 'WAITING_FOR_RUN'); assert.equal(f.counts().jobCreates, 1);
  const prepared = f.store.get('run', task.runId, PROJECT).remoteSubmission.prepared;
  await f.restart(); f.complete(prepared);
  task = (await f.call(`/agent/tasks/${task.id}`)).body;
  task = (await f.call(`/agent/tasks/${task.id}/advance`, { expectedVersion: task.version })).body;
  assert.equal(task.status, 'SUCCEEDED'); assert.deepEqual(f.counts(), { modelCalls: 1, jobCreates: 1 });
  const workflow = await f.call(`/agent/tasks/${task.id}/workflow`);
  assert.equal(workflow.body.report.status, 'PASSED');
  let delivery = (await f.call(`/agent/tasks/${task.id}/prepare-delivery`, {}, 'delivery-once')).body;
  assert.equal(delivery.stage, 'PACKAGE_READY');
  const bundle = f.store.get('delivery_package', delivery.packageId, PROJECT);
  for (const name of ['main.sql', 'tests.sql', 'schedule.json', 'deployment.json']) assert.equal(typeof bundle.files[name], 'string');
  delivery = (await f.call(`/agent/deliveries/${delivery.id}/advance`, { expectedVersion: delivery.version })).body;
  assert.equal(delivery.stage, 'FILE_REHEARSAL_RUNNING'); assert.equal(f.counts().jobCreates, 2);
  const rehearsal = f.store.get('agent_delivery_task', delivery.id, PROJECT).remoteSubmission.prepared;
  await f.restart(); f.complete(rehearsal);
  const completed = await f.call(`/agent/deliveries/${delivery.id}`);
  assert.equal(completed.body.stage, 'AWAITING_ENGINEER_REVIEW');
  assert.equal(completed.body.packageDigest, bundle.digest);
  assert.deepEqual(f.counts(), { modelCalls: 1, jobCreates: 2 });
  assert.equal((await f.call('/agent/tasks', taskInput, 'second-task')).body.code, 'PUBLIC_DEVELOPMENT_TASK_LIMIT');
  assert.equal((await f.call(`/agent/tasks/${task.id}/publication`, {})).body.code, 'PUBLIC_DEVELOPMENT_SCOPE_DENIED');
  assert.equal(f.store.list('release', PROJECT).length, 0);
});

test('unknown submission is not replayed by restart or expiry; an existing late result remains readable', async t => {
  const f = await fixture(t);
  const revision = (await f.call('/revisions', { sql: referenceSql, contextId: 'holdings-t1' }, 'manual-save')).body;
  f.lose(); const submitted = await f.call('/runs', { revisionId: revision.id }, 'manual-once');
  assert.equal(submitted.status, 500); assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 1 });
  const saved = f.store.list('run', PROJECT)[0], prepared = saved.remoteSubmission.prepared;
  await f.restart();
  assert.equal((await f.call(`/runs/${saved.id}`)).body.status, 'QUEUED');
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 1 });
  f.complete(prepared); f.expire();
  const late = await f.call(`/runs/${saved.id}`);
  assert.equal(late.body.status, 'SUCCEEDED'); assert.equal(late.body.id, saved.id);
  assert.equal((await f.call('/auth/session')).body.readOnly, true);
  assert.equal((await f.call('/runs', { revisionId: revision.id }, 'manual-once')).body.code, 'PUBLIC_DEVELOPMENT_CLOSED');
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 1 });
});

test('new targeted window resumes the original task and files, but no new task, foreign revision or private bypass',async t=>{
  const f=await fixture(t);
  const unrelated=(await f.call('/revisions',{sql:'SELECT 1',contextId:'holdings-t1'},'unrelated')).body;
  let task=(await f.call('/agent/tasks',taskInput)).body;
  f.modelFault(true);task=(await f.call(`/agent/tasks/${task.id}/advance`,{expectedVersion:task.version})).body;
  const original=structuredClone(task);assert.equal(task.stage,'MODEL_OUTCOME_UNKNOWN');assert.equal(task.usedTokens,12000);
  f.expire();f.later(60000);
  Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_TASK_ID:task.id,V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+3600000).toISOString()});
  await f.restart();
  const session=(await f.call('/auth/session')).body;assert.equal(session.developmentTaskId,task.id);assert.equal(session.readOnly,false);
  assert.equal((await f.call(`/agent/tasks/${task.id}`)).body.createdAt,original.createdAt);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
  assert.equal((await f.call('/agent/tasks',taskInput,'another-task')).body.code,'PUBLIC_DEVELOPMENT_TARGET_ONLY');
  assert.equal((await f.call('/runs',{revisionId:unrelated.id},'foreign-run')).body.code,'PUBLIC_DEVELOPMENT_TARGET_ONLY');
  for(const origin of [undefined,unrelated.id])assert.equal((await f.call('/revisions',{sql:'SELECT 2',contextId:'holdings-t1',...(origin?{originAgentTaskId:origin}:{})},'wrong-origin')).body.code,'PUBLIC_DEVELOPMENT_TARGET_ONLY');
  for(const operation of ['PRIVATE_AGENT_RECOVERY_V1','PRIVATE_AGENT_TICK_V1','PRIVATE_APPLICATION_HTTP_V1','PRIVATE_APPLICATION_TASK_V1'])assert.equal((await f.privateCall({operation})).body.code,'PUBLIC_DEVELOPMENT_TARGET_ONLY');
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:0});
  f.modelFault(false);
  task=(await f.call(`/agent/tasks/${task.id}/advance`,{expectedVersion:task.version,confirmModelRetry:true})).body;
  assert.equal(task.stage,'READY_FOR_RUN');assert.equal(task.createdAt,original.createdAt);assert.equal(task.attempts.length,2);assert.equal(task.usedTokens,12012);
  task=(await f.call(`/agent/tasks/${task.id}/advance`,{expectedVersion:task.version})).body;
  assert.equal(task.stage,'WAITING_FOR_RUN');f.complete(f.store.get('run',task.runId,PROJECT).remoteSubmission.prepared);
  task=(await f.call(`/agent/tasks/${task.id}/advance`,{expectedVersion:task.version})).body;
  assert.equal(task.status,'SUCCEEDED');
  let delivery=(await f.call(`/agent/tasks/${task.id}/prepare-delivery`,{},'original-files')).body;
  assert.equal(delivery.stage,'PACKAGE_READY');
  delivery=(await f.call(`/agent/deliveries/${delivery.id}/advance`,{expectedVersion:delivery.version})).body;
  assert.equal(delivery.stage,'FILE_REHEARSAL_RUNNING');
  f.complete(f.store.get('agent_delivery_task',delivery.id,PROJECT).remoteSubmission.prepared);
  assert.equal((await f.call(`/agent/deliveries/${delivery.id}`)).body.stage,'AWAITING_ENGINEER_REVIEW');
  assert.equal(f.store.list('agent',PROJECT).length,1);assert.deepEqual(f.counts(),{modelCalls:2,jobCreates:2});
  assert.equal((await f.call(`/agent/tasks/${task.id}/publication`,{})).body.code,'PUBLIC_DEVELOPMENT_SCOPE_DENIED');
});

test('an invited task uses one selected trading calendar through signed rehearsal and read-only recovery',async t=>{
  const f=await fixture(t,{eventsEnabled:true,startupPreflight:true,structuredRequirement:true,stableOrigin:true});
  const request={message:taskInput.message,sql:taskInput.code,contextId:taskInput.contextId};
  const requestId=randomUUID();
  f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST=developmentRequestDigest(sha256(requestId),sha256(JSON.stringify(request)));
  await f.restart();
  const start=await f.call('/agent/tasks',request,requestId);
  assert.equal(start.status,202,start.body.code??start.body.message);
  const taskId=start.body.id;
  const path='/agent/tasks/'+taskId;
  const advance=async()=>f.call(path+'/advance',{expectedVersion:f.store.get('agent',taskId,PROJECT).version});
  await advance();
  const waiting=(await advance()).body;
  assert.equal(waiting.stage,'WAITING_FOR_RUN');
  f.complete(f.store.get('run',waiting.runId,PROJECT).remoteSubmission.prepared);
  const task=(await advance()).body;
  assert.equal(task.status,'SUCCEEDED');
  const expectedSource=(await f.call(path+'/workflow')).body.preparationSource ?? {
    revisionId:task.revisionId, revisionHash:f.store.get('revision',task.revisionId,PROJECT).hash,runId:task.runId,
  };
  const {revisionId,revisionHash,runId}=expectedSource;
  const selection={taskId,revisionId,revisionHash,runId};
  const get=deliveryId=>f.call(invitedTaskDeliveryPath({...selection,...(deliveryId?{deliveryId}:{})}));
  const calendar=readTradingCalendar('sse-equities-2025-2026-v1');
  const calendarSelection={calendarId:calendar.id,calendarDigest:calendar.digest};
  const body={expectedSource,calendarSelection},preparePath=path+'/prepare-delivery';
  const key=await invitedTaskDeliveryRequestId(selection,calendarSelection);
  assert.notEqual(key,await invitedTaskDeliveryRequestId(selection));
  assert.equal((await f.call(preparePath,body,key)).status,403);
  f.env.V2_INVITED_DELIVERY_CALENDAR='true';
  await f.restart();
  assert.equal((await f.call(preparePath,body,key)).status,403,'enabled feature still needs an exact task window');
  delete f.env.V2_PUBLIC_DEVELOPMENT_REQUEST_DIGEST;
  Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_TASK_ID:taskId});
  await f.restart();
  const preview=await get();
  assert.equal(preview.status,200,preview.body.message);
  assert.deepEqual(preview.body.preparationSource,expectedSource);
  assert.equal(preview.body.invitedCalendars.find(item=>item.calendarId===calendar.id).scheduledFor,'2026-09-11T09:00:00+08:00');
  assert.equal((await f.call(preparePath,{...body,calendarSelection:{...calendarSelection,calendarDigest:'0'.repeat(64)}},key)).status,409);
  assert.equal(f.store.list('delivery_package',PROJECT).length,0);
  const prepared=await f.call(preparePath,body,key);
  assert.equal(prepared.status,202,prepared.body.message);
  const deliveryId=prepared.body.id;
  assert.deepEqual(prepared.body.calendarSelection,calendarSelection);
  const saved=await get(deliveryId), bundle=saved.body.package;
  const plan=validateDeliveryPackage(bundle,bundle.digest);
  assert.equal(plan.calendar.reference.digest,calendar.digest);
  assert.equal(Object.keys(bundle.files).length,8);
  f.store.update('agent_delivery_task',deliveryId,PROJECT,{calendarSelection:undefined});
  assert.equal((await get(deliveryId)).status,409);
  f.store.update('agent_delivery_task',deliveryId,PROJECT,{calendarSelection});
  const other=readTradingCalendar('szse-equities-2025-2026-v1');
  assert.equal((await f.call(preparePath,{...body,calendarSelection:{calendarId:other.id,calendarDigest:other.digest}},randomUUID())).status,409);
  assert.equal((await f.call(preparePath,{expectedSource},key)).status,409);
  assert.equal((await f.call(preparePath,body,key)).body.id,deliveryId);
  const rehearse=await f.call('/agent/deliveries/'+deliveryId+'/advance',{expectedVersion:(await get(deliveryId)).body.delivery.version,
    rehearsal:{packageId:bundle.id,packageDigest:bundle.digest},dispatchInBackground:true});
  assert.equal(rehearse.status,202,rehearse.body.message);
  const wake=f.wakes.at(-1);
  await f.restart();
  assert.equal((await f.privateCall(wake)).body.state,'BATCH_RESERVED');
  const delivery=f.store.get('agent_delivery_task',deliveryId,PROJECT);
  assert.equal((await f.privateCall(wake)).body.state,'REPLAYED');
  const job=delivery.remoteSubmission.prepared;
  const measured=process.env.SHUDUO_TEST_LOCAL_SPARK_INVITED_CALENDAR==='true';
  f.complete(job,measured?await measuredSpark(t,f,job,'invited registered calendar rehearsal'):undefined);
  const done=f.resultEvent(job.resultKey);
  f.expire();
  f.env.V2_FC_PUBLIC_READ_ONLY='true';
  await f.restartWithExpiredReadiness();
  assert.equal((await f.privateCall(done)).body.state,'REHEARSAL_SETTLED');
  assert.equal((await f.privateCall(done)).body.state,'REHEARSAL_ALREADY_SETTLED');
  const receipt=await get(deliveryId);
  assert.equal(receipt.status,200,receipt.body.message);
  assert.equal(receipt.body.package.digest,bundle.digest);
  assert.equal(receipt.body.invitedRehearsalEvidence,'VERIFIED');
  assert.equal(receipt.body.verification.id,delivery.verificationId);
  const verification=f.store.get('delivery_verification',delivery.verificationId,PROJECT);
  assert.equal(verification.scheduledFor,'2026-09-11T09:00:00+08:00');
  assert.equal(verification.occurrence.businessDate,plan.fixtures.context.businessDate);
  assert.equal((await f.call(path+'/delivery-requests/'+key)).body.id,deliveryId);
  assert.equal(f.store.list('delivery_package',PROJECT).length,1);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.deepEqual(f.counts(),{modelCalls:1,jobCreates:2});
});

test('target-linked manual SQL stays human-assisted and its signed late result is read without resubmitting',async t=>{
  const f=await fixture(t),task=(await f.call('/agent/tasks',taskInput)).body;
  f.expire();f.later(60000);
  Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_TASK_ID:task.id,V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+3600000).toISOString()});
  await f.restart();
  const wrong=await f.call('/revisions',{sql:referenceSql,contextId:'cash-change',originAgentTaskId:task.id},'wrong-context');assert.equal(wrong.status,409);
  const saved=(await f.call('/revisions',{sql:referenceSql,contextId:task.contextId,originAgentTaskId:task.id},'manual-target')).body;
  assert.equal(saved.manualProvenance.agentIndependentE2E,false);assert.equal(saved.manualProvenance.originAgentTaskId,task.id);
  const run=(await f.call('/runs',{revisionId:saved.id},'manual-once')).body;assert.equal(run.revisionHash,saved.hash);
  const queued=f.store.get('run',run.id,PROJECT).remoteSubmission.prepared;
  f.expire();await f.restart();f.complete(queued);
  const late=(await f.call(`/runs/${run.id}`)).body;assert.equal(late.status,'SUCCEEDED');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:1});
  assert.equal((await f.call('/runs',{revisionId:saved.id},'manual-once')).body.code,'PUBLIC_DEVELOPMENT_CLOSED');
  assert.equal(f.store.get('agent',task.id,PROJECT).attempts.length,0);
});

test('HTTP review renews a window-bound background grant on the old task, not a caller-supplied scope',async t=>{
  const f=await fixture(t,{eventsEnabled:true});
  f.modelFault(true);
  let task=(await f.call('/agent/tasks',{...taskInput,background:true})).body;
  assert.equal(task.background.status,'ACTIVE');
  const original=f.store.get('agent',task.id,PROJECT);
  assert.equal((await f.privateCall(f.wakes[0])).status,200);
  task=(await f.call(`/agent/tasks/${task.id}`)).body;assert.equal(task.background.status,'NEEDS_CONFIRMATION');
  const before=f.store.list('agent_background',PROJECT)[0];assert.equal(before.consumedEvents,1);assert.ok(before.developmentBoundary);
  f.expire();f.later(60000);
  Object.assign(f.env,{V2_PUBLIC_DEVELOPMENT_TASK_ID:task.id,V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(f.now()).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(f.now()+5*60000).toISOString()});
  await f.restart();
  const route=`/agent/tasks/${task.id}/background/resume`,review={expectedVersion:task.version,confirmModelRetry:true};
  assert.equal((await f.call(route,{...review,developmentBoundary:{taskId:'foreign'}})).status,422);
  assert.equal((await f.call(route,{...review,durationMs:3600000})).status,422);
  assert.equal((await f.call(route,{...review,confirmModelRetry:false})).body.code,'AGENT_RETRY_CONFIRMATION_REQUIRED');
  const resumed=await f.call(route,review);assert.equal(resumed.status,202);assert.equal(resumed.body.consumedEvents,1);assert.equal(resumed.body.maxEvents,before.maxEvents);
  assert.equal(resumed.body.expiresAt,Date.parse(f.env.V2_PUBLIC_DEVELOPMENT_EXPIRES_AT));
  f.modelFault(false);await f.privateCall(f.wakes.at(-1));
  const after=(await f.call(`/agent/tasks/${task.id}`)).body;
  assert.equal(after.stage,'READY_FOR_RUN');assert.equal(after.createdAt,original.createdAt);assert.equal(after.attempts.length,2);assert.equal(after.usedTokens,12012);
  assert.deepEqual(f.counts(),{modelCalls:2,jobCreates:0});
  f.expire();const snapshot=structuredClone(f.store.get('agent',task.id,PROJECT));
  assert.equal((await f.privateCall(f.wakes.at(-1))).body.state,'SCOPE_DENIED');
  assert.deepEqual(f.store.get('agent',task.id,PROJECT),snapshot);assert.deepEqual(f.counts(),{modelCalls:2,jobCreates:0});
});
