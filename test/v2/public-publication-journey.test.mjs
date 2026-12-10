// Real loopback HTTP, FC ingress and persisted SQLite contract regression.
// The stored model/Spark receipts and queue are synthetic fixtures; this is NOT
// evidence of a real model, Spark execution, cloud recovery or public E2E.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createV2Server, PROJECT } from '../../src/v2/server.mjs';
import { MetadataStore } from '../../src/v2/store.mjs';
import { AuthManager } from '../../src/v2/auth.mjs';
import { LocalArtifactStore } from '../../src/v2/artifact-store.mjs';
import { createFcIngress } from '../../src/v2/fc-ingress.mjs';
import { createDeliveryPackage, sha256 } from '../../src/v2/delivery.mjs';
import { contextIds, getContext, referenceSql, referenceSqlForContext, validationContractId, validationFamilyForContext } from '../../src/v2/context.mjs';
import { RemoteSparkQueueClient, SPARK_QUEUE_PREFIXES, createQueuedSparkResult } from '../../src/v2/remote-spark-queue.mjs';
import { signSchedulerTick } from '../../src/v2/scheduler-tick.mjs';
import { publicationHistoryPath } from '../../src/v2/publication-request.mjs';
import { invitedTaskDeliveryPath } from '../../src/v2/invited-task-delivery.mjs';
import { BusinessQueryStore } from '../../src/v2/data-services.mjs';
import { consumerDigest } from '../../src/v2/consumer-source.mjs';
import { agentCallHistoryHref, agentCallHistoryTarget, readAgentCallHistory } from '../../web/src/agent-call-history.ts';

async function fixture(t,{exactReview=false,contextId="holdings-t1"}={}) {
  const directory = mkdtempSync(join(tmpdir(), 'shuduo-publication-journey-'));
  const artifactStore = new LocalArtifactStore(join(directory, 'artifacts'));
  const objects = new Map(), identities = {};
  let now = Date.now(), app, store = new MetadataStore(join(directory, 'metadata.sqlite')), base;
  let modelCalls = 0, jobCreates = 0, submitCalls = 0;
  const queueConfig = { projectId: PROJECT, sharedSecret: 'synthetic-publication-queue-key-only-123456789',
    jobPrefix: SPARK_QUEUE_PREFIXES.jobs, resultPrefix: SPARK_QUEUE_PREFIXES.results,
    cancellationPrefix: SPARK_QUEUE_PREFIXES.cancellations, timeoutMs: 180000 };
  const queue = new RemoteSparkQueueClient(queueConfig, {
    read: async key => objects.get(key),
    create: async (key, body) => {
      if (objects.has(key)) { assert.equal(objects.get(key), body); return { created: false }; }
      objects.set(key, body); if (key.startsWith(queueConfig.jobPrefix + '/')) jobCreates++;
      return { created: true };
    },
  }, { now: () => now });
  const runner = async () => { throw Error('BLOCKING_RUNNER_FORBIDDEN_IN_PUBLICATION_FIXTURE'); };
  runner.descriptor = { engine: 'Apache Spark', isolation: 'REMOTE_FUNCTION', transport: 'PRIVATE_OSS_QUEUE', healthVerified: true, publicWriteEnabled: true };
  runner.durable = { prepare: (input, id) => queue.prepare(input, id),
    submit: prepared => { submitCalls++; return queue.submitPrepared(prepared); },
    read: prepared => queue.readPreparedResult(prepared), cancel: prepared => queue.cancelPrepared(prepared) };
  const family=validationFamilyForContext(contextId), sql=referenceSqlForContext(contextId);
  const validation = { passed: true, contractId: family.id,
    regressions: family.contextIds.map(contextId => ({ contextId, passed: true })) };
  const owner=exactReview&&new AuthManager({store,project:PROJECT,env:{}}).bootstrapAdmin({
    email:'owner@example.invalid',password:'SyntheticPublication!2026',displayName:'虚构审阅工程师',
  });
  let agent = store.create('agent',PROJECT,{status:'SUCCEEDED',mode:'LIVE_MODEL',executionMode:'DURABLE_SQL_AGENT_V1',
    ...(exactReview&&{submittedBy:owner.id,language:'SPARK_SQL',contextId,usedTokens:100,
      sql,message:'使用虚构证券数据核对客户持仓与现金'}),
  });
  const revision = store.create('revision', PROJECT, { sql, hash: sha256(sql), contextId,
    ...(exactReview&&{source:'LIVE_MODEL',author:owner.id}) });
  let sourceRun = store.create('run', PROJECT, { revisionId: revision.id, revisionHash: revision.hash,
    status: 'SUCCEEDED', engine: 'Apache Spark', engineVersion: '3.5.9', mainSqlExecuted: true,
    isolation: 'FUNCTION_PROCESS', validation, rows: getContext(contextId).expected,
    log:'Synthetic saved execution fixture; no real Spark was run.',
    ...(exactReview&&{agentTaskId:agent.id,contextId,mode:'DURABLE_REMOTE_SUBMISSION',validationContractId:family.id,
      stage:'COMPLETED',finishedAt:new Date(now-2000).toISOString()}) });
  const prepare=(id,testSql)=>queue.prepare({sql,testSql,context:getContext(contextId),
    validationContexts:family.contextIds.map(id=>getContext(id))},id);
  if(exactReview)sourceRun=store.update('run',sourceRun.id,PROJECT,{remoteSubmission:{prepared:prepare(sourceRun.id),submitted:true}});
  agent = store.update('agent', agent.id, PROJECT, { createdAt: new Date(now - 86400000).toISOString(),
    ...(exactReview&&{revisionId:revision.id,runId:sourceRun.id,stage:'SUCCEEDED'}),
    attempts:[{status:'SUCCEEDED',model:exactReview?'acceptance-coder':'synthetic-publication-contract-fixture',
      revisionId:revision.id,runId:sourceRun.id}] });
  const delivery=store.create('agent_delivery_task',PROJECT,{sourceAgentTaskId:agent.id,sourceRevisionId:revision.id,
    sourceRunId:sourceRun.id,status:'SUCCEEDED',actualExecution:true,
    ...(exactReview&&{mode:'DURABLE_AGENT_DELIVERY_V1',submittedBy:owner.id,sourceSqlHash:revision.hash,stage:'AWAITING_ENGINEER_REVIEW'})});
  const bundle = createDeliveryPackage({ run: sourceRun, revision });
  const artifact = await artifactStore.put('delivery-package', bundle.digest, bundle);
  const item = store.create('delivery_package', PROJECT, { ...bundle, artifact, sourceRunId: sourceRun.id,
    ...(exactReview&&{agentDeliveryTaskId:delivery.id}) });
  const verification = store.create('delivery_verification', PROJECT, { packageId: item.id, packageDigest: item.digest,
    status: 'SUCCEEDED', engine: 'Apache Spark', engineVersion: '3.5.9', mainSqlExecuted: true,
    testSqlValidation: { passed: true, sqlHash: sha256(item.files['tests.sql']) }, validation,
    ...(exactReview&&{agentDeliveryTaskId:delivery.id,mode:'CLOUD_ISOLATED_FILE_REHEARSAL',isolation:'FUNCTION_PROCESS',
      actualExecution:true,finishedAt:new Date(now-1000).toISOString()}) });
  store.update('agent_delivery_task',delivery.id,PROJECT,{packageId:item.id,packageDigest:item.digest,verificationId:verification.id,
    ...(exactReview&&{remoteSubmission:{prepared:prepare(verification.id,item.files['tests.sql']),submitted:true}})});
  const otherAgent = store.create('agent', PROJECT, { ...agent, createdAt: undefined });
  const secret = 'synthetic-publication-timer-key-only-123456789', triggerName = 'shuduo-release-local-contract';
  const env = { V2_LOCAL_DEVELOPMENT: 'false', V2_HOST: '127.0.0.1', V2_PROVISIONING_ONLY: 'true',
    V2_PRIVATE_SMOKE_ENABLED: 'true', V2_ALLOW_INSECURE_PUBLIC_COOKIES: 'true',
    V2_PUBLIC_ORIGIN: 'https://publication.example.invalid', V2_DURABLE_SQL_AGENT_ENABLED: 'true',
    V2_FC_PUBLIC_WRITE_SCOPE: 'PUBLICATION_ONLY', V2_BOOTSTRAP_ADMIN_EMAIL: 'owner@example.invalid',
    V2_PUBLIC_PUBLICATION_TASK_ID: agent.id, V2_PUBLIC_PUBLICATION_PACKAGE_DIGEST: item.digest,
    V2_PUBLIC_PUBLICATION_VERIFICATION_ID: verification.id,
    V2_PUBLIC_PUBLICATION_STARTS_AT: new Date(now - 1000).toISOString(),
    V2_PUBLIC_PUBLICATION_EXPIRES_AT: new Date(now + 3600000).toISOString(),
    V2_PRIVATE_RELEASE_ENABLED: 'true', V2_SCHEDULER_TICK_SECRET: secret,
    // The exact fixture also registers a remote rehearsal in its budget.
    V2_PRIVATE_RELEASE_TRIGGER_NAMES: triggerName, V2_MONTHLY_REMOTE_SPARK_RUN_LIMIT: exactReview?'4':'3' };
  const close = async () => {
    if (app) { app.server.closeAllConnections(); await new Promise(resolve => app.server.close(resolve)); app.businessStore.close(); app = undefined; }
    if (store) { store.close(); store = undefined; }
  };
  t.after(async () => { await close(); rmSync(directory, { recursive: true, force: true }); });
  const open = async ({ readOnly = false, services = false, servicePlan } = {}) => {
    store ??= new MetadataStore(join(directory, 'metadata.sqlite'));
    const savedEnv = { V2_LOCAL_DEVELOPMENT: 'false', V2_PROVISIONING_ONLY: 'true',
      V2_PRIVATE_SMOKE_ENABLED: 'true', V2_ALLOW_INSECURE_PUBLIC_COOKIES: 'true', V2_PUBLIC_ORIGIN: env.V2_PUBLIC_ORIGIN };
    const applicationEnv = servicePlan ? { ...savedEnv, V2_PRIVATE_DATA_SERVICES_ENABLED: 'true',
      V2_FC_PUBLIC_WRITE_SCOPE: 'SERVICE_CONSUMPTION_ONLY', V2_PUBLIC_SERVICE_PLAN: JSON.stringify(servicePlan),
      V2_BOOTSTRAP_ADMIN_EMAIL: env.V2_BOOTSTRAP_ADMIN_EMAIL,
      V2_PUBLIC_SERVICE_STARTS_AT: new Date(now - 1000).toISOString(),
      V2_PUBLIC_SERVICE_EXPIRES_AT: new Date(now + 3600000).toISOString() }
      : services ? { ...savedEnv, V2_PRIVATE_DATA_SERVICES_ENABLED: 'true' } : readOnly ? savedEnv : env;
    app = createV2Server({ root: directory, store, artifactStore, businessStore: new BusinessQueryStore(join(directory, 'business.sqlite')),
      ...(readOnly || services || servicePlan ? {} : { runner }), env: applicationEnv, now: () => now,
      ingress: createFcIngress({ publicHttpEnabled: true, publicReadOnly: readOnly }),
      generator: async () => { modelCalls++; throw Error('MODEL_CALL_FORBIDDEN_IN_PUBLICATION_FIXTURE'); } });
    const owner = app.auth.bootstrapAdmin({ email: env.V2_BOOTSTRAP_ADMIN_EMAIL, password: 'SyntheticPublication!2026', displayName: '虚构审阅工程师' });
    app.auth.bootstrapAdmin({ email: 'other@example.invalid', password: 'SyntheticPublication!2026', displayName: '虚构其他管理员' });
    for (const id of [agent.id, otherAgent.id]) {
      const current = store.get('agent', id, PROJECT);
      if (!current.submittedBy) store.update('agent', id, PROJECT, { submittedBy: owner.id });
    }
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${app.server.address().port}`;
  };
  const call = async (path, body, { identity = 'owner', key = 'original-package-publication', headers = {} } = {}) => {
    const response = await fetch(base + '/api/v2' + path, {
      method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-shuduo-client': 'workbench', origin: env.V2_PUBLIC_ORIGIN,
        'idempotency-key': key, ...(identity ? identities[identity] : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json(), cookies: response.headers.getSetCookie(),
      cacheControl: response.headers.get('cache-control') };
  };
  const timerEvent = (releaseId, sequence, lifetimeMs = 120000) => {
    const timestamp = String(now), nonce = `synthetic-publication-event-${sequence}`;
    const body = JSON.stringify({ releaseId, triggerName, expiresAt: now + lifetimeMs });
    const payload = JSON.stringify({ operation: 'PRIVATE_RELEASE_TIMER_V1', timestamp, nonce, body,
      signature: signSchedulerTick({ sharedSecret: secret, timestamp, nonce, body }) });
    return {triggerName,triggerTime:new Date(now).toISOString(),payload};
  };
  const deliverTimer = async event => {
    const response = await fetch(base + '/invoke', { method: 'POST', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/octet-stream', 'x-fc-control-path': '/invoke' },
      body: JSON.stringify(event) });
    return { status: response.status, body: await response.json() };
  };
  const tick = (releaseId,sequence,extra={})=>deliverTimer({...timerEvent(releaseId,sequence),...extra});
  const complete = prepared => {
    const input = JSON.parse(prepared.job.body);
    objects.set(prepared.resultKey, JSON.stringify(createQueuedSparkResult(prepared.job, {
      status: 'SUCCEEDED', engine: 'Apache Spark', engineVersion: '3.5.9', mainSqlExecuted: true,
      rows: getContext(input.context.id).expected, validation, durationMs: 20,
      testSqlValidation: { passed: true, sqlHash: sha256(input.testSql) },
      log: 'Synthetic signed queue receipt; no real Spark was run.',
    }, queueConfig, now)));
  };
  await open();
  for (const [identity, email] of [['owner', env.V2_BOOTSTRAP_ADMIN_EMAIL], ['other', 'other@example.invalid']]) {
    const logged = await call('/auth/login', { email, password: 'SyntheticPublication!2026' }, { identity: null });
    assert.equal(logged.status, 200);
    identities[identity] = { cookie: logged.cookies.map(cookie => cookie.split(';')[0]).join('; '), 'x-csrf-token': logged.body.csrfToken };
  }
  return { call, tick, timerEvent, deliverTimer, complete, env, agent, item, verification, otherAgent, artifactStore,
    path: `/agent/tasks/${agent.id}/publication`,
    body: { packageDigest: item.digest, verificationId: verification.id,
      attestations: { code: true, assertions: true, deliveryFiles: true, cloudScope: true } },
    restart: async () => { await close(); await open(); }, advance: () => { now += 60000; },
    restartReadOnly: async () => { await close(); await open({ readOnly: true }); },
    restartConsumption: async servicePlan => { await close(); await open({ servicePlan }); },
    restartServices: async () => { await close(); await open({ services: true }); },
    expire: () => { now = Date.parse(env.V2_PUBLIC_PUBLICATION_EXPIRES_AT); },
    get store() { return store; }, counts: () => ({ modelCalls, jobCreates, submitCalls }) };
}

test('read-only ingress returns saved release history without an executor, and separates missing and inconsistent evidence', async t => {
  const f = await fixture(t);
  const selector = new URLSearchParams({ sourceKind: 'AGENT', sourceRunId: f.item.sourceRunId,
    packageDigest: f.item.digest, verificationId: f.verification.id });
  const path = f.path + '?' + selector;
  const historyPath=publicationHistoryPath(f.agent.id,Object.fromEntries(selector));
  assert.deepEqual((await f.call(historyPath)).body,{runs:[],alerts:[],events:[],readMode:'SAVED_HISTORY'});
  assert.equal((await f.call(historyPath,undefined,{identity:null})).status,401);
  assert.equal((await f.call(historyPath,undefined,{identity:'other'})).status,403);
  assert.equal((await f.call(f.path+'/history?packageDigest='+f.item.digest)).status,422);
  assert.equal((await f.call(historyPath+'&verificationId='+f.verification.id)).status,422);
  assert.equal((await f.call(historyPath.replace(f.item.digest,'0'.repeat(64)))).status,409);
  const accepted = await f.call(f.path, f.body);
  assert.equal(accepted.status, 202);
  const releaseId = accepted.body.release.id;
  assert.equal((await f.tick(releaseId, 1)).status, 200);
  const first = f.store.list('release_run', PROJECT).find(run => run.status === 'RUNNING');
  f.complete(first.remoteSubmission.prepared);
  const saved = f.path + '/history?' + new URLSearchParams({releaseId, packageDigest: f.item.digest});
  const pendingHistory = await f.call(saved);
  assert.equal(pendingHistory.status, 200);
  assert.equal(pendingHistory.body.readMode, 'SAVED_HISTORY');
  const discovered=await f.call(historyPath);
  assert.equal(discovered.status,200);
  assert.deepEqual(discovered.body,pendingHistory.body);
  assert.equal(pendingHistory.body.runs[0].status, 'RUNNING', 'explicit history does not reconcile a waiting receipt');
  assert.equal(f.store.get('release_run', first.id, PROJECT).version, first.version);
  await f.restartReadOnly();
  const parked = await f.call(path);
  assert.equal(parked.status, 200);
  assert.equal(parked.body.readMode, 'SAVED_HISTORY');
  assert.equal(parked.body.release.id, releaseId);
  assert.equal(parked.body.runs[0].status, 'RUNNING');
  assert.equal(parked.body.runs[0].remoteSubmission, undefined);
  assert.equal(f.store.get('release_run', first.id, PROJECT).version, first.version);
  assert.equal((await f.call(path, undefined, { identity: null })).status, 401);
  const other = f.store.list('auth_user', PROJECT).find(user => user.email === 'other@example.invalid');
  f.store.update('auth_user', other.id, PROJECT, { memberships: [{ projectId: PROJECT, role: 'ENGINEER' }] });
  assert.equal((await f.call(path, undefined, { identity: 'other' })).status, 403);
  assert.equal((await f.call(saved, undefined, { identity: 'other' })).status, 403);
  assert.equal((await f.call(f.path, f.body)).body.code, 'PUBLIC_READ_ONLY');
  assert.equal((await f.call(f.path + '/preflight?' + selector)).status, 503);
  const empty = await f.call(`/agent/tasks/${f.otherAgent.id}/publication`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { runs: [], alerts: [], events: [], readMode: 'SAVED_HISTORY' });
  const wrong = await f.call(f.path + '?' + new URLSearchParams({ ...Object.fromEntries(selector), packageDigest: '0'.repeat(64) }));
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.code, 'PUBLICATION_HISTORY_UNCONFIRMED');
  f.store.update('release', releaseId, PROJECT, { packageDigest: 'f'.repeat(64) });
  const damaged = await f.call(path);
  assert.equal(damaged.status, 409);
  assert.equal(damaged.body.code, 'PUBLICATION_HISTORY_UNCONFIRMED');
  f.store.update('release', releaseId, PROJECT, { packageDigest: f.item.digest });

  await f.restart();
  assert.equal((await f.call(path)).body.runs[0].status, 'SUCCEEDED');
  f.advance();
  assert.equal((await f.tick(releaseId, 2)).status, 200);
  const second = f.store.list('release_run', PROJECT).find(run => run.status === 'RUNNING');
  f.complete(second.remoteSubmission.prepared);
  const finished = await f.call(path);
  assert.equal(finished.body.release.health, 'HEALTHY');
  await f.restartReadOnly();
  const counts = f.counts();
  const originalRuns = f.store.list('release_run', PROJECT);
  const history = await f.call(path);
  assert.deepEqual(history.body, { ...finished.body, readMode: 'SAVED_HISTORY' });
  assert.deepEqual(f.store.list('release_run', PROJECT), originalRuns);
  assert.deepEqual(f.counts(), counts);
  const event = f.store.list('monitor_event', PROJECT)[0];
  f.store.update('monitor_event', event.id, PROJECT, { packageDigest: 'f'.repeat(64) });
  const unconfirmed = await f.call(path);
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.body.code, 'PUBLICATION_HISTORY_UNCONFIRMED');
  assert.deepEqual(f.counts(), counts);
});

test('a confirmed source-pinned package cannot use the legacy publication submission without a review digest',async t=>{
  const f=await fixture(t);
  const deliver=f.store.list('agent_delivery_task',PROJECT)[0];
  f.store.update('agent_delivery_task',deliver.id,PROJECT,{sourcePinned:true});
  assert.equal((await f.call(f.path,f.body)).status,422);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.equal(f.store.list('release',PROJECT).length,0);
  assert.equal(f.store.list('release_run',PROJECT).length,0);
});

test('the owner can recheck DAPI and XAPI receipts for the same saved publication with both drivers off', async t => {
  const f = await fixture(t);
  const published = await f.call(f.path, f.body);
  assert.equal(published.status, 202);
  const releaseId = published.body.release.id;
  const publicationPath = f.path + '?' + new URLSearchParams({
    releaseId, sourceRunId: f.item.sourceRunId, packageDigest: f.item.digest, verificationId: f.verification.id,
  });
  for (const sequence of [1, 2]) {
    assert.equal((await f.tick(releaseId, sequence)).status, 200);
    const pending = f.store.list('release_run', PROJECT).find(run => run.sequence === sequence);
    f.complete(pending.remoteSubmission.prepared);
    assert.equal((await f.call(publicationPath)).body.runs[sequence - 1].status, 'SUCCEEDED');
    f.advance();
  }
  const originalPublication = (await f.call(publicationPath)).body;
  const batchId = originalPublication.runs[0].id;
  const plan = { taskId: f.agent.id, packageDigest: f.item.digest, sourceReleaseRunId: batchId,
    dapis: [
      { name: '虚构客户持仓', slug: 'saved-holdings', fields: ['client_id','holding_market_value','security_count'], timeoutMs: 1000, rateLimitPerMinute: 30 },
      { name: '虚构客户现金', slug: 'saved-cash', fields: ['client_id','available_cash','total_assets'], timeoutMs: 1000, rateLimitPerMinute: 30 },
    ],
    xapi: { name: '虚构客户资产', slug: 'saved-assets', timeoutMs: 2000, rateLimitPerMinute: 30,
      steps: [{ alias: 'holdings', dapiSlug: 'saved-holdings' }, { alias: 'cash', dapiSlug: 'saved-cash' }] },
    applicationName: '虚构历史消费验收',
  };
  await f.restartConsumption(plan);
  const dapiRequestId=randomUUID(), xapiRequestId=randomUUID();
  const create = async (kind, input, key=input.slug) => {
    const draft = await f.call('/data-services/' + kind, input, { key });
    assert.equal(draft.status, 201);
    const path = '/data-services/' + kind + '/' + draft.body.id;
    assert.equal((await f.call(path + '/test', {})).status, 200);
    const result = await f.call(path + '/publish', { configHash: draft.body.currentVersion.configHash });
    assert.equal(result.status, 200);
    return result.body.service;
  };
  const holdings = await create('dapis', { ...plan.dapis[0], sourceReleaseRunId: batchId }, dapiRequestId);
  const cash = await create('dapis', { ...plan.dapis[1], sourceReleaseRunId: batchId });
  const { steps, ...xapi } = plan.xapi;
  const assets = await create('xapis', { ...xapi, steps: steps.map(({ alias }, index) => {
    const dapi = [holdings, cash][index];
    return { alias, dapiId: dapi.id, dapiVersionId: dapi.publishedVersionId };
  }) }, xapiRequestId);
  const proofPath = '/data-services/task-evidence?' + new URLSearchParams({
    agent_task_id: f.agent.id, package_digest: f.item.digest, release_id: releaseId,
  });
  await f.restartServices();
  const limitedApp=await f.call('/data-services/applications',{name:'虚构单客户受限应用',serviceIds:[holdings.id,assets.id],
    customerAccess:{clientId:'CLIENT-001',maskedFields:['client_id','available_cash']}},{key:'single-customer-application'});
  assert.equal(limitedApp.status,201);
  const limitedCaller={identity:null,headers:{authorization:'Bearer '+limitedApp.body.token}};
  const limited=await f.call('/open/xapis/saved-assets',undefined,limitedCaller);
  assert.equal(limited.status,200);
  assert.equal(limited.body.data[0].client_id,'******');
  assert.equal(limited.body.pagination.total,1);
  const limitedOnly=await f.call(proofPath);
  assert.equal(limitedOnly.body.status,'PENDING');
  assert.equal(limitedOnly.body.services.find(s=>s.serviceId===assets.id).call.coverage,'SINGLE_CUSTOMER');
  await f.restartConsumption(plan);
  const issued = await f.call('/data-services/applications', { name: plan.applicationName, serviceIds: [holdings.id, assets.id] });
  assert.equal(issued.status, 201);
  const consumer = { identity: null, headers: { authorization: 'Bearer ' + issued.body.token } };
  const direct = await f.call('/open/dapis/saved-holdings?page=1&page_size=1', undefined, consumer);
  const combined = await f.call('/open/xapis/saved-assets?page=1&page_size=1', undefined, consumer);
  assert.equal(direct.status, 200);
  assert.equal(combined.status, 200);
  const first = getContext('holdings-t1').expected[0];
  assert.deepEqual(direct.body.data, [{ client_id: first.client_id, holding_market_value: first.holding_market_value, security_count: first.security_count }]);
  assert.deepEqual(combined.body.data, [{ client_id: first.client_id,
    holdings: { holding_market_value: first.holding_market_value, security_count: first.security_count },
    cash: { available_cash: first.available_cash, total_assets: first.total_assets } }]);
  assert.equal((await f.call('/data-services/applications/' + issued.body.application.id + '/revoke', {})).status, 200);
  await f.restartServices();
  f.advance();
  const newerLimited=await f.call('/open/xapis/saved-assets',undefined,limitedCaller);
  assert.equal(newerLimited.status,200);
  assert.equal((await f.call('/data-services/applications/'+limitedApp.body.application.id+'/revoke',{})).status,200);
  const original = await f.call(proofPath);
  assert.equal(original.status, 200);
  assert.equal(original.body.status, 'VERIFIED');
  await f.restartReadOnly();
  const savedRecords = () => Object.fromEntries(['release', 'release_run', 'monitor_event', 'monitor_alert',
    'data_service', 'data_service_version', 'service_call', 'service_app'].map(kind => [kind, f.store.list(kind, PROJECT)]));
  const before = savedRecords(), counts = f.counts();
  for(const [type,id,item] of [["dapi",dapiRequestId,holdings],["xapi",xapiRequestId,assets]]) {
    const path="/data-services/"+type+"s/requests/"+id;
    const draft=await f.call(path);
    assert.equal(draft.status,200);
    assert.equal(draft.cacheControl,"no-store");
    assert.equal(draft.body.state,"SAVED");
    assert.equal(draft.body.draft.serviceId,item.id);
    assert.equal(draft.body.draft.versionId,item.publishedVersionId);
    assert.equal((await f.call(path,undefined,{identity:"other"})).body.state,"NOT_FOUND");
    assert.equal((await f.call(path,undefined,{identity:null})).status,401);
  }
  const history = await f.call(publicationPath);
  assert.deepEqual(history.body, { ...originalPublication, readMode: 'SAVED_HISTORY' });
  const proof = await f.call(proofPath);
  assert.equal(proof.status, 200);
  assert.equal(proof.cacheControl, 'no-store');
  assert.deepEqual({ ...proof.body, checkedAt: original.body.checkedAt }, original.body);
  for (const [service, result] of [[holdings, direct], [assets, combined]]) {
    const entry = proof.body.services.find(item => item.serviceId === service.id);
    assert.equal(entry.status, 'VERIFIED');
    assert.equal(entry.call.callId, result.body.callId);
    assert.equal(entry.call.applicationStatus, 'REVOKED');
    assert.equal(entry.versionId, service.publishedVersionId);
    assert.equal(entry.source.revisionId, history.body.release.sourceRevisionId);
    assert.equal(entry.source.developmentRunId, history.body.release.sourceRunId);
    assert.equal(entry.source.releaseId, history.body.release.id);
    assert.deepEqual(entry.sourceRunIds, [history.body.runs[0].id]);
    assert.ok(history.body.events.some(event => event.releaseRunId === entry.sourceRunIds[0] && event.type === 'BATCH_SUCCEEDED'));
  }
  const pinned = await f.call(proofPath + '&call_id_digest=' + consumerDigest(combined.body.callId));
  assert.deepEqual(pinned.body.services.map(item => item.call.callId), [combined.body.callId]);
  const scoped=await f.call(proofPath+'&call_id_digest='+consumerDigest(newerLimited.body.callId));
  assert.equal(scoped.body.status,'PENDING');
  assert.deepEqual(scoped.body.services.map(s=>[s.status,s.call?.coverage,s.call?.applicationStatus]),[['VERIFIED','SINGLE_CUSTOMER','REVOKED']]);
  assert.ok(!JSON.stringify(scoped.body).includes('CLIENT-001'));
  assert.ok(!JSON.stringify(proof.body).includes(issued.body.token));
  assert.ok(proof.body.services.every(item => !item.call || !('parameters' in item.call) && !('data' in item.call)));
  assert.equal((await f.call(proofPath, undefined, { identity: null })).status, 401);
  assert.equal((await f.call(proofPath, undefined, { identity: 'other' })).status, 403);
  assert.equal((await f.call(proofPath.replace(releaseId, history.body.runs[1].id))).status, 409);
  assert.equal((await f.call(proofPath.split('&release_id=')[0])).status, 422);
  assert.equal((await f.call('/open/xapis/saved-assets', undefined, consumer)).status, 503);
  assert.equal((await f.call('/data-services/applications', {})).body.code, 'PUBLIC_READ_ONLY');
  assert.deepEqual(savedRecords(), before);
  const combinedCall = f.store.get('service_call', combined.body.callId, PROJECT);
  f.store.update('service_call', combinedCall.id, PROJECT, { resultHash: 'f'.repeat(64) });
  const tampered = await f.call(proofPath);
  assert.equal(tampered.body.status, 'PENDING');
  assert.equal(tampered.body.services.find(item => item.serviceId === assets.id).status, 'NEEDS_ATTENTION');
  f.store.update('service_call', combinedCall.id, PROJECT, { resultHash: combinedCall.resultHash });

  // Both services really test and publish new versions. The historical XAPI
  // must continue to pin the original children even after both DAPIs retire.
  await f.restartServices();
  const switchVersion = async (kind, service, input) => {
    const path = '/data-services/' + kind + '/' + service.id;
    const draft = await f.call(path + '/versions', input);
    assert.equal(draft.status, 201);
    assert.equal((await f.call(path + '/test', {})).status, 200);
    assert.equal((await f.call(path + '/publish', { configHash: draft.body.configHash })).status, 200);
    assert.equal(f.store.get('data_service_version', service.publishedVersionId, PROJECT).status, 'RETIRED');
    return draft.body.id;
  };
  const newBatchId = history.body.runs[1].id;
  const newHoldings = await switchVersion('dapis', holdings, { sourceReleaseRunId: newBatchId, fields: plan.dapis[0].fields });
  const newCash = await switchVersion('dapis', cash, { sourceReleaseRunId: newBatchId, fields: plan.dapis[1].fields });
  const newAssets = await switchVersion('xapis', assets, { steps: [
    { alias: 'holdings', dapiId: holdings.id, dapiVersionId: newHoldings },
    { alias: 'cash', dapiId: cash.id, dapiVersionId: newCash },
  ] });
  await f.restartReadOnly();
  const afterSwitch = savedRecords();
  const current = await f.call(proofPath);
  assert.equal(current.body.status, 'PENDING');
  assert.equal(current.body.services.find(item => item.serviceId === assets.id).versionId, newAssets);
  assert.ok(current.body.services.every(item => !item.call && item.sourceRunIds[0] === newBatchId));
  const exactEntries=new Map();
  for (const result of [direct, combined]) {
    const exact = proofPath + '&call_id_digest=' + consumerDigest(result.body.callId);
    const originalEntry = proof.body.services.find(item => item.call?.callId === result.body.callId);
    const found = await f.call(exact);
    assert.equal(found.status, 200);
    assert.equal(found.body.services.length,1);
    const {call:{attribution,...originalCall},...entry}=found.body.services[0];
    assert.deepEqual({...entry,call:originalCall},originalEntry);
    assert.equal(attribution.issuanceMode,'AUTHENTICATED_SESSION');
    assert.equal(attribution.channel,'BEARER_HTTP');
    exactEntries.set(result.body.callId,found.body.services[0]);
    assert.equal((await f.call(exact, undefined, { identity: 'other' })).status, 403);
  }
  const link = await agentCallHistoryHref('https://publication.example.invalid/v2/?source_old=ignore', {
    taskId: f.agent.id, release: releaseId, package: f.item.digest, batch: batchId,
  }, combined.body.callId);
  const target = agentCallHistoryTarget(link, f.agent.id);
  assert.equal(target.call, consumerDigest(combined.body.callId));
  assert.equal(link.includes(combined.body.callId), false);
  assert.equal(agentCallHistoryTarget(link + '&call=' + target.call, f.agent.id), null);
  assert.equal(agentCallHistoryTarget(link, f.otherAgent.id), null);
  const reads = [];
  const api = async (path, identity = 'owner') => {
    reads.push(path);
    const result = await f.call(path, undefined, {identity});
    assert.equal(result.status, 200);
    assert.equal(result.cacheControl, 'no-store');
    return result.body;
  };
  assert.deepEqual(await readAgentCallHistory(api, target),exactEntries.get(combined.body.callId));
  assert.equal(reads.length, 2);
  await assert.rejects(readAgentCallHistory(api, {...target, batch: newBatchId}), /消费回执/);
  await assert.rejects(readAgentCallHistory(path => api(path, 'other'), target), /403/);
  assert.deepEqual(savedRecords(), afterSwitch);
  const originalApplication = f.store.get('service_app', issued.body.application.id, PROJECT);
  f.store.update('service_app', originalApplication.id, PROJECT, { revokedAt: '2000-01-01T00:00:00.000Z' });
  const historical = await f.call(proofPath + '&call_id_digest=' + consumerDigest(combined.body.callId));
  assert.equal(historical.body.services[0].code, 'HISTORICAL_CONSUMPTION_UNCONFIRMED');
  assert.equal(historical.body.services[0].call, undefined);
  f.store.update('service_app', originalApplication.id, PROJECT, { revokedAt: originalApplication.revokedAt });

  const event = history.body.events[0];
  f.store.update('monitor_event', event.id, PROJECT, { packageDigest: 'f'.repeat(64) });
  const invalidSource = await f.call(proofPath);
  assert.equal(invalidSource.status, 409);
  assert.equal(invalidSource.body.code, 'PUBLICATION_HISTORY_UNCONFIRMED');
  assert.equal(invalidSource.body.services, undefined);
  assert.deepEqual(f.counts(), counts);
});

test('formal ingress keeps publication scoped to the existing administrator, task and reviewed package', async t => {
  const f = await fixture(t);
  assert.ok(Date.parse(f.agent.createdAt) < Date.parse(f.env.V2_PUBLIC_PUBLICATION_STARTS_AT));
  const owner = (await f.call('/auth/session')).body;
  assert.equal(owner.authenticated, true); assert.equal(owner.readOnly, false);
  assert.equal(owner.publicationOnly, true); assert.deepEqual(owner.permissions, ['SESSION', 'DELIVERY']);
  assert.equal(owner.publicationTaskId, f.agent.id); assert.equal(owner.publicationPackageDigest, f.item.digest);
  assert.deepEqual(owner.publicationSource, {status: 'RESOLVED', sourceKind: 'AGENT', taskId: f.agent.id,
    packageDigest: f.item.digest, verificationId: f.verification.id, revisionId: f.item.manifest.source.revisionId, runId: f.item.sourceRunId});
  const other = (await f.call('/auth/session', undefined, { identity: 'other' })).body;
  assert.equal(other.readOnly, true); assert.deepEqual(other.permissions, ['SESSION']);
  const anonymous = (await f.call('/auth/session', undefined, { identity: null })).body;
  for (const result of [other, anonymous])
    for (const field of ['publicationTaskId', 'publicationPackageDigest', 'publicationVerificationId'])
      assert.equal(Object.hasOwn(result, field), false);
  for (const identity of [null, 'other']) {
    const denied = await f.call(f.path, f.body, { identity });
    assert.equal(denied.status, 403); assert.equal(denied.body.code, 'PUBLIC_PUBLICATION_CLOSED');
  }
  assert.equal((await f.call(f.path, f.body, { headers: { 'x-project-id': 'another-synthetic-project' } })).status, 403);
  const csrf = await f.call(f.path, f.body, { headers: { 'x-csrf-token': 'wrong-token' } });
  assert.equal(csrf.status, 403); assert.equal(csrf.body.code, 'CSRF_REQUIRED');
  for (const body of [{ ...f.body, packageDigest: 'b'.repeat(64) }, { ...f.body, verificationId: f.otherAgent.id }]) {
    const denied = await f.call(f.path, body);
    assert.equal(denied.status, 403); assert.equal(denied.body.code, 'PUBLIC_PUBLICATION_TARGET_MISMATCH');
  }
  for (const path of ['/agent/tasks', '/revisions', '/runs', '/python/runs', '/releases', '/agent/intents',
    `/agent/tasks/${f.agent.id}/advance`, `/agent/tasks/${f.agent.id}/prepare-delivery`,
    `/agent/tasks/${f.otherAgent.id}/publication`, `/delivery/packages/${f.item.id}/approve`,
    '/auth/invitations', '/auth/password/', '/auth/redeem', '/data-services/applications']) {
    const denied = await f.call(path, {});
    assert.equal(denied.status, 403, path); assert.equal(denied.body.code, 'PUBLIC_PUBLICATION_SCOPE_DENIED', path);
  }
  assert.equal((await f.call('/auth/password', {})).body.code, 'PASSWORD_CHANGE_INPUT_INVALID');
  for (const kind of ['delivery_review', 'release_approval', 'release', 'release_run']) assert.equal(f.store.list(kind, PROJECT).length, 0);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 0, submitCalls: 0 });
});

test('one reviewed publication survives controller restart with two stable externally triggered jobs', async t => {
  const f = await fixture(t), published = await f.call(f.path, f.body);
  assert.equal(published.status, 202); assert.equal(published.body.release.status, 'WAITING_SCHEDULER');
  const releaseId = published.body.release.id, jobIds = published.body.runs.map(run => run.id);
  assert.equal(jobIds.length, 2); assert.equal(new Set(jobIds).size, 2);
  assert.equal(published.body.release.packageDigest, f.item.digest);
  assert.equal(published.body.release.verificationId, f.verification.id);
  for (const key of ['original-package-publication', 'different-client-retry'])
    assert.equal((await f.call(f.path, f.body, { key })).body.release.id, releaseId);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 0, submitCalls: 0 });
  assert.equal((await f.tick(releaseId, 1)).status, 200);
  const first = f.store.list('release_run', PROJECT).find(run => run.status === 'RUNNING');
  assert.equal(first.id, jobIds[0]); const firstPrepared = first.remoteSubmission.prepared;
  await f.restart();
  assert.equal((await f.call(f.path)).body.release.id, releaseId);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 1, submitCalls: 1 });
  assert.equal((await f.call(f.path, f.body)).body.release.id, releaseId);
  f.complete(firstPrepared);
  assert.equal((await f.call(f.path)).body.runs.find(run => run.id === first.id).status, 'SUCCEEDED');
  f.advance(); assert.equal((await f.tick(releaseId, 2)).status, 200);
  const second = f.store.list('release_run', PROJECT).find(run => run.status === 'RUNNING');
  assert.equal(second.id, jobIds[1]); const secondPrepared = second.remoteSubmission.prepared;
  await f.restart(); f.complete(secondPrepared); f.advance();
  assert.equal((await f.tick(releaseId, 3)).status, 200);
  const finished = (await f.call(f.path)).body;
  assert.equal(finished.release.health, 'HEALTHY'); assert.equal(finished.release.status, 'COMPLETED_CLOUD_TEST');
  assert.deepEqual(finished.runs.map(run => run.id), jobIds);
  assert.ok(finished.runs.every(run => run.status === 'SUCCEEDED' && run.schedulerTriggered && run.packageDigest === f.item.digest));
  assert.equal(finished.events.length, 2); assert.equal(finished.alerts.length, 0);
  assert.equal((await f.tick(releaseId, 3)).status, 200);
  assert.equal((await f.call(f.path, f.body)).body.release.id, releaseId);
  for (const kind of ['release', 'release_approval', 'delivery_review']) assert.equal(f.store.list(kind, PROJECT).length, 1);
  assert.equal(f.store.list('release_run', PROJECT).length, 2);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 2, submitCalls: 2 });
});

const previewSelection=f=>({sourceKind:'AGENT',sourceRunId:f.item.sourceRunId,packageDigest:f.item.digest,verificationId:f.verification.id});
const previewPath=(f,selector=previewSelection(f))=>f.path+'/preflight?'+new URLSearchParams(selector);
function previewLedger(f) {
  const docs=f.store.db.prepare('SELECT kind,id,project,version,data FROM documents ORDER BY id').all();
  const requests=f.store.db.prepare('SELECT key,signature,result_id FROM idempotency ORDER BY key').all();
  return {metadata:sha256(JSON.stringify([docs,requests])),work:f.counts()};
}

for (const contextId of ['holdings-t1','stock-cash-t1']) {
  test('the original '+contextId+' review stays readable without an executor and makes no ledger writes',async t=>{
    const f=await fixture(t,{exactReview:true,contextId}), selector=previewSelection(f);
    const initial=await f.call(previewPath(f));
    assert.equal(initial.status,200,initial.body.message);
    assert.ok(initial.body.approvalRequestId);
    f.expire();
    const expiredBefore=previewLedger(f), expired=await f.call(previewPath(f));
    assert.equal(expired.status,200,expired.body.message);
    assert.equal(expired.body.reviewDigest,initial.body.reviewDigest);
    assert.equal(expired.body.approvalRequestId,undefined);
    assert.equal((await f.call(f.path,{...f.body,...selector,reviewDigest:initial.body.reviewDigest,approvalOnly:true},
      {key:initial.body.approvalRequestId})).status,403);
    assert.deepEqual(previewLedger(f),expiredBefore);
    await f.restartReadOnly();
    const before=previewLedger(f), r=await f.call(previewPath(f));
    assert.equal(r.status,200,r.body.message);
    assert.deepEqual(r.body.basis,initial.body.basis);
    assert.equal(r.body.reviewDigest,initial.body.reviewDigest);
    assert.equal(r.body.schedulerAvailable,false);
    assert.equal(r.body.approvalRequestId,undefined);
    assert.equal(r.body.approvalAndDispatchSupported,undefined);
    const raw=await f.call(invitedTaskDeliveryPath({taskId:f.agent.id,revisionId:f.agent.revisionId,
      revisionHash:f.item.manifest.source.sqlHash,runId:f.item.sourceRunId,deliveryId:f.item.agentDeliveryTaskId}));
    assert.equal(raw.status,200,raw.body.message);
    assert.equal(raw.body.publication.previewAvailable,true);
    assert.equal(raw.body.publication.available,false);
    assert.equal((await f.call(previewPath(f),undefined,{identity:null})).status,401);
    assert.equal((await f.call(previewPath(f),undefined,{identity:'other'})).status,403);
    for (const change of [{sourceRunId:randomUUID()},{verificationId:randomUUID()},{packageDigest:'f'.repeat(64)}]) {
      assert.notEqual((await f.call(previewPath(f,{...selector,...change}))).status,200);
    }
    assert.deepEqual(previewLedger(f),before);
    f.store.update('agent',f.agent.id,PROJECT,{fundPreparation:{synthetic:true}});
    const fundBefore=previewLedger(f);
    assert.equal((await f.call(previewPath(f))).status,403);
    assert.deepEqual(previewLedger(f),fundBefore);
  });
}

test('a passive preview does not expose an already published package as a new pending review',async t=>{
  const f=await fixture(t,{exactReview:true}), selector=previewSelection(f);
  const initial=await f.call(previewPath(f));
  assert.equal((await f.call(f.path,{...f.body,...selector,reviewDigest:initial.body.reviewDigest})).status,202);
  await f.restartReadOnly();
  const before=previewLedger(f), saved=await f.call(previewPath(f));
  assert.equal(saved.status,503);
  const history=await f.call(f.path+'?'+new URLSearchParams(selector));
  assert.equal(history.status,200);
  assert.equal(history.body.readMode,'SAVED_HISTORY');
  const detail=await f.call(invitedTaskDeliveryPath({taskId:f.agent.id,revisionId:f.agent.revisionId,
    revisionHash:f.item.manifest.source.sqlHash,runId:f.item.sourceRunId,deliveryId:f.item.agentDeliveryTaskId}));
  assert.equal(detail.status,200,detail.body.message);
  assert.equal(detail.body.publication.previewAvailable,undefined);
  assert.deepEqual(previewLedger(f),before);
});

test('a change to the original SQL during artifact verification prevents a stale preflight',async t=>{
  const f=await fixture(t,{exactReview:true});
  const verify=f.artifactStore.verify.bind(f.artifactStore);
  f.artifactStore.verify=async(...args)=>{
    const result=await verify(...args);
    f.store.update('revision',f.item.manifest.source.revisionId,PROJECT,{sql:'SELECT 999'});
    return result;
  };
  const changed=await f.call(previewPath(f));
  assert.equal(changed.status,409);
  assert.equal(changed.body.approvalRequestId,undefined);
  assert.equal(f.store.list('release_approval',PROJECT).length,0);
  assert.equal(f.store.list('release',PROJECT).length,0);
});

test('a passive preview cannot use cached package text when the original artifact read is denied',async t=>{
  const f=await fixture(t,{exactReview:true});
  await f.restartReadOnly();
  const before=previewLedger(f);
  f.artifactStore.verify=async()=>{throw Object.assign(Error('original artifact read denied'),{status:403});};
  const denied=await f.call(previewPath(f));
  assert.equal(denied.status,403);
  assert.equal(denied.body.approvalRequestId,undefined);
  assert.equal(denied.body.package,undefined);
  assert.deepEqual(previewLedger(f),before);
});

test('an unused preflight approval key cannot cross to a later window for the same package',async t=>{
  const f=await fixture(t,{exactReview:true}), selector=previewSelection(f);
  const old=await f.call(previewPath(f));
  assert.equal(old.status,200);
  f.env.V2_PUBLIC_PUBLICATION_STARTS_AT=new Date(Date.parse(f.env.V2_PUBLIC_PUBLICATION_STARTS_AT)+1).toISOString();
  await f.restart();
  const current=await f.call(previewPath(f)), before=previewLedger(f);
  assert.equal(current.status,200,current.body.message);
  assert.notEqual(current.body.approvalRequestId,old.body.approvalRequestId);
  assert.equal(current.body.reviewDigest,old.body.reviewDigest);
  const approval=await f.call(f.path,{...f.body,...selector,reviewDigest:old.body.reviewDigest,approvalOnly:true},
    {key:old.body.approvalRequestId});
  assert.equal(approval.status,409);
  assert.deepEqual(previewLedger(f),before);
});

async function interruptScheduledClaim(t) {
  const f=await fixture(t,{exactReview:true});
  const selection={sourceKind:'AGENT',sourceRunId:f.item.sourceRunId,packageDigest:f.item.digest,verificationId:f.verification.id};
  const preflight=await f.call(f.path+'/preflight?'+new URLSearchParams(selection));
  assert.equal(preflight.status,200,preflight.body.message);
  const published=await f.call(f.path,{...f.body,...selection,reviewDigest:preflight.body.reviewDigest});
  assert.equal(published.status,202);
  const releaseId=published.body.release.id, batchIds=published.body.runs.map(run=>run.id);
  const event=f.timerEvent(releaseId,1);
  const verify=f.artifactStore.verify;
  f.artifactStore.verify=async()=>{throw Error('Synthetic restart before signed batch claim');};
  try { assert.equal((await f.deliverTimer(event)).status,500); }
  finally { f.artifactStore.verify=verify; }
  assert.ok(f.store.list('release_run',PROJECT).every(run=>run.status==='SCHEDULED'));
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:0,submitCalls:0});
  const [stored]=f.store.list('cloud_release_tick',PROJECT);
  assert.equal(stored.status,'RUNNING');
  assert.equal(stored.plannedBatchId,batchIds[0]);
  assert.equal(stored.batchId,undefined);
  await f.restart();
  return {f,releaseId,batchIds,event,stored};
}

test('an unfinished original signed timer resumes its planned batch after reopening the controller', async t=>{
  const {f,releaseId,batchIds,event,stored}=await interruptScheduledClaim(t);
  const renewed=f.timerEvent(releaseId,1,150000);
  assert.equal((await f.deliverTimer(renewed)).status,409);
  assert.deepEqual(f.store.get('cloud_release_tick',stored.id,PROJECT),stored);
  f.advance();
  const resumed=await f.deliverTimer(event);
  assert.equal(resumed.status,200);
  assert.equal(resumed.body.replayed,true);
  const first=f.store.get('release_run',batchIds[0],PROJECT);
  assert.equal(first.status,'RUNNING');
  assert.equal(f.store.get('cloud_release_tick',stored.id,PROJECT).batchId,first.id);
  assert.equal(f.store.get('release_run',batchIds[1],PROJECT).status,'SCHEDULED');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:1,submitCalls:1});

  f.complete(first.remoteSubmission.prepared);
  const replay=await f.deliverTimer(event);
  assert.equal(replay.status,200);
  assert.equal(replay.body.succeeded,1);
  assert.equal(f.store.get('release_run',batchIds[1],PROJECT).status,'SCHEDULED');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:1,submitCalls:1});
  assert.equal((await f.tick(releaseId,2)).status,200);
  assert.equal(f.store.get('release_run',batchIds[1],PROJECT).status,'RUNNING');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:2,submitCalls:2});
});

test('an unclaimed signed timer cannot move to another batch or survive signature expiry', async t=>{
  const {f,releaseId,batchIds,event,stored}=await interruptScheduledClaim(t);
  assert.equal((await f.tick(releaseId,2)).status,200);
  const first=f.store.get('release_run',batchIds[0],PROJECT);
  f.complete(first.remoteSubmission.prepared);
  f.advance();
  assert.equal((await f.deliverTimer(event)).status,200);
  assert.equal(f.store.get('cloud_release_tick',stored.id,PROJECT).batchId,undefined);
  assert.equal(f.store.get('release_run',batchIds[1],PROJECT).status,'SCHEDULED');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:1,submitCalls:1});

  const next=f.timerEvent(releaseId,3,30000), verify=f.artifactStore.verify;
  f.artifactStore.verify=async function(...args){
    const result=await verify.apply(this,args);
    f.advance();
    return result;
  };
  let expired;
  try { expired=await f.deliverTimer(next); }
  finally { f.artifactStore.verify=verify; }
  assert.equal(expired.status,401);
  assert.equal(expired.body.code,'PRIVATE_RELEASE_TIMER_INVALID');
  assert.equal((await f.deliverTimer(next)).status,401);
  assert.equal(f.store.get('release_run',batchIds[1],PROJECT).status,'SCHEDULED');
  assert.deepEqual(f.counts(),{modelCalls:0,jobCreates:1,submitCalls:1});
});

test('expired publication window rejects new publication and new Spark while late original evidence remains readable', async t => {
  const f = await fixture(t), created = await f.call(f.path, f.body), releaseId = created.body.release.id;
  assert.equal(created.status, 202); assert.equal((await f.tick(releaseId, 1)).status, 200);
  const first = f.store.list('release_run', PROJECT).find(run => run.status === 'RUNNING');
  const prepared = first.remoteSubmission.prepared;
  await f.restart(); f.expire(); f.complete(prepared);
  const session = (await f.call('/auth/session')).body;
  assert.equal(session.readOnly, true); assert.deepEqual(session.permissions, ['SESSION']);
  const denied = await f.call(f.path, f.body);
  assert.equal(denied.status, 403); assert.equal(denied.body.code, 'PUBLIC_PUBLICATION_CLOSED');
  const detail = (await f.call(f.path)).body;
  assert.equal(detail.release.id, releaseId);
  assert.equal(detail.runs.find(run => run.id === first.id).status, 'SUCCEEDED');
  assert.equal(detail.runs.filter(run => run.status === 'SCHEDULED').length, 1);
  const tick = await f.tick(releaseId, 2);
  assert.equal(tick.status, 403); assert.equal(tick.body.code, 'PUBLIC_PUBLICATION_CLOSED');
  assert.equal((await f.call(f.path)).body.release.id, releaseId);
  assert.equal(f.store.list('release_run', PROJECT).length, 2);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 1, submitCalls: 1 });
});

test('cancelling a selected publication prevents new-key requests from creating another two-batch allowance', async t => {
  const f = await fixture(t), created = await f.call(f.path, f.body), releaseId = created.body.release.id;
  assert.equal(created.status, 202);
  const originalIds = created.body.runs.map(run => run.id);
  assert.equal((await f.call(f.path + '/cancel', {}, { identity: 'other' })).status, 403);
  const cancelled = await f.call(f.path + '/cancel', {});
  assert.equal(cancelled.status, 200); assert.equal(cancelled.body.release.status, 'CANCELLED');
  await f.restart();
  const retried = await f.call(f.path, f.body, { key: 'new-key-after-cancellation' });
  assert.equal(retried.status, 202); assert.equal(retried.body.release.id, releaseId);
  assert.equal(retried.body.release.status, 'CANCELLED');
  assert.deepEqual(retried.body.runs.map(run => run.id), originalIds);
  assert.ok(retried.body.runs.every(run => run.status === 'CANCELLED'));
  assert.equal((await f.tick(releaseId, 1)).status, 409);
  assert.equal(f.store.list('release', PROJECT).length, 1);
  assert.equal(f.store.list('release_run', PROJECT).length, 2);
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 0, submitCalls: 0 });
});

test('a signed private timer cannot submit if the approved release source has changed or lost its rehearsal binding', async t => {
  const f = await fixture(t), created = await f.call(f.path, f.body), releaseId = created.body.release.id;
  assert.equal(created.status, 202);
  const invalidSignature = await f.tick(releaseId, 1, { payload: JSON.stringify({ signature: 'invalid' }) });
  assert.equal(invalidSignature.status, 401); assert.equal(invalidSignature.body.code, 'PRIVATE_RELEASE_TIMER_INVALID');
  const original = f.store.get('release', releaseId, PROJECT);
  const variants = [{ verificationId: undefined }, { verificationId: f.otherAgent.id },
    { packageDigest: 'c'.repeat(64) }, { sourceAgentTaskId: f.otherAgent.id }];
  for (const [index, patch] of variants.entries()) {
    f.store.update('release', releaseId, PROJECT, { sourceAgentTaskId: original.sourceAgentTaskId,
      packageDigest: original.packageDigest, verificationId: original.verificationId, ...patch });
    const denied = await f.tick(releaseId, index + 2);
    assert.equal(denied.status, 403); assert.equal(denied.body.code, 'PUBLIC_PUBLICATION_TARGET_MISMATCH');
    assert.ok(f.store.list('release_run', PROJECT).every(run => run.status === 'SCHEDULED' && !run.remoteSubmission));
  }
  assert.deepEqual(f.counts(), { modelCalls: 0, jobCreates: 0, submitCalls: 0 });
});
