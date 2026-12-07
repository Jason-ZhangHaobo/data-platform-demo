import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeliveryPackage, validateDeliveryPackage, deliveryFiles, sha256, computeManifestDigest, unpackDeliveryPackage, resolveDeliverySchedule } from '../../src/v2/delivery.mjs';
import { verifyDeliveryDirectory } from '../../src/v2/delivery-runner.mjs';
import { fundContext, fundReferenceSql } from '../../src/v2/fund-lookthrough.mjs';
import { fundContextIds, fundRehearsalAt } from "../../src/v2/fund-contexts.mjs";
import { fundDeliveryBinding, fundSqlReviewForPackage } from '../../src/v2/fund-delivery.mjs';
import { compileFundSqlStages } from '../../src/v2/fund-sql-stages.mjs';
import { createFundPreparations } from '../../src/v2/fund-preparation.mjs';
import { fundRequirementScope } from '../../src/v2/fund-requirement-contract.mjs';
import { deliverySourceSelection } from '../../web/src/delivery-source.ts';
import { createV2Server, PROJECT } from '../../src/v2/server.mjs';
import { MetadataStore } from '../../src/v2/store.mjs';
import { BusinessQueryStore } from '../../src/v2/data-services.mjs';
import { runtimeConfig } from '../../src/v2/spark.mjs';
import { LocalArtifactStore } from '../../src/v2/artifact-store.mjs';
import { loadDeliveryDirectory } from '../../src/v2/delivery.mjs';
import { resolvePublishedReportSource } from '../../src/v2/published-report-source.mjs';
import { resolveFundConsumptionSource, resolveFundReportPublication } from '../../src/v2/fund-consumption-source.mjs';
import { assertFundConsent, fundAgentPublicationPreflight } from '../../src/v2/fund-publication.mjs';
import { sameLocalPublicationLane } from '../../src/v2/distribution-publication.mjs';
import { bindSqlRequirementRevision, sqlRequirementBasis, sqlRequirementBinding, sqlRequirementReport } from '../../src/v2/sql-requirements.mjs';

function fixture(context = fundContext()) {
  const binding = fundDeliveryBinding(context.id);
  const revision = { id: 'fund-revision', projectId: 'demo', contextId: context.id, sql: fundReferenceSql,
    hash: sha256(fundReferenceSql), source: 'MANUAL', author: 'engineer',
    manualProvenance: { kind: 'ENGINEER_EDIT', actorId: 'engineer', agentIndependentE2E: false } };
  const inputEvidence = { protocol: 'shuduo-spark-execution-input/v1', scope: 'MANAGER_SCOPED_REGISTERED_TABLES',
    contextId: context.id, inputHash: binding.inputHash, schemaHash: binding.schemaHash, tableCount: 3 };
  const assertionEvidence = { protocol: 'shuduo-securities-assertion-evidence/v1', verifierRevision: 'fund-lookthrough-v1',
    contentHash: binding.assertionHash };
  const run = { id: 'fund-run', revisionId: revision.id, revisionHash: revision.hash, projectId: revision.projectId,
    contextId: context.id, validationContractId: binding.contractId, status: 'SUCCEEDED', finishedAt: '2026-09-11T01:00:00.000Z',
    engine: 'Apache Spark', engineVersion: '3.5.9', mainSqlExecuted: true, rows: context.expected, inputEvidence,
    validation: { passed: true, selectedPassed: true, contractId: binding.contractId, assertionEvidence,
      regressions: [{ contextId: context.id, passed: true, inputEvidence, assertionEvidence }] } };
  return { run, revision, binding };
}

test('fund files pin the original local run, scoped input and independent result', () => {
  const { run, revision, binding } = fixture();
  const bundle = createDeliveryPackage({ run, revision });
  const plan = validateDeliveryPackage(bundle, bundle.digest);
  assert.deepEqual(Object.keys(bundle.files).sort(), [...deliveryFiles].sort());
  assert.deepEqual(plan.source.fundLookthrough, binding);
  assert.equal(plan.source.attribution.kind, 'ENGINEER_AUTHORED');
  assert.match(bundle.files['tests.sql'], /未穿透.*450\.00/);
  assert.equal(plan.deployment.adapter, 'local-spark-v1');
  assert.equal(createDeliveryPackage({ run, revision }).digest, bundle.digest);
  assert.equal(deliverySourceSelection([run]).source, run.id);
  for (const bad of [{ ...run, isolation: 'FUNCTION_PROCESS' }, { ...run, rows: run.rows.slice(1) },
    { ...run, inputEvidence: { ...run.inputEvidence, inputHash: 'a'.repeat(64) } }]) {
    assert.throws(() => createDeliveryPackage({ run: bad, revision }), /本机真实 Spark/);
  }
});

test('fund file validation rejects a rehashed wrong date or weakened assertion', () => {
  const original = createDeliveryPackage(fixture());
  for (const mutate of [
    bundle => { bundle.manifest.source.fundLookthrough.businessDate = '2026-09-09'; },
    bundle => {
      bundle.files['tests.sql'] = 'SELECT true AS passed';
      bundle.manifest.files['tests.sql'] = { sha256: sha256(bundle.files['tests.sql']), bytes: Buffer.byteLength(bundle.files['tests.sql']) };
    },
  ]) {
    const bundle = structuredClone(original);
    mutate(bundle);
    bundle.digest = computeManifestDigest(bundle.manifest);
    assert.throws(() => validateDeliveryPackage(bundle, bundle.digest), { code: 'FUND_DELIVERY_CONTRACT_MISMATCH' });
  }
});

test('fund Agent files freeze the exact successful proposal and preparation for both provider and test modes', () => {
  for (const mode of ['LIVE_MODEL', 'SYNTHETIC_MODEL']) {
    const context = fundContext(fundContextIds[1]), { run, revision, binding } = fixture(context);
    const taskId = randomUUID(), model = mode === 'LIVE_MODEL' ? 'qwen-demo' : 'TEST_DOUBLE';
    const message = '按登记基金交易日核对组合敞口';
    const basis = sqlRequirementBasis(message, context);
    const fundPreparation = { requestId: randomUUID(), basisDigest: basis.digest,
      inputDigest: binding.inputHash, schemaDigest: binding.schemaHash, assertionDigest: binding.assertionHash };
    delete revision.manualProvenance;
    Object.assign(revision, { source: mode, fundPreparation });
    Object.assign(run, { agentTaskId: taskId, fundPreparation });
    const attempt = { attempt: 1, status: 'SUCCEEDED', runId: run.id, revisionId: revision.id, model };
    const agent = { id: taskId, projectId: run.projectId, mode, language: 'SPARK_SQL', message, contextId: context.id,
      status: 'SUCCEEDED', attempts: [attempt], submittedBy: revision.author, runId: run.id, revisionId: revision.id,
      sql: revision.sql, fundPreparation };
    const requirement = { kind: 'DEVELOPMENT', basisDigest: basis.digest, summary: message, grain: basis.grain,
      metrics: basis.metrics.map(({ field, label, sourceFields }) => ({ field, meaning: label, sourceFields })), constraints: basis.constraints };
    agent.requirements = bindSqlRequirementRevision(sqlRequirementReport({ task: agent, message, context, attempt: 1,
      generated: { model, requirement, requirementProtocol: basis.protocol } }), revision);
    revision.requirementBinding = sqlRequirementBinding(agent.requirements);
    const bundle = { id: randomUUID(), ...createDeliveryPackage({ agent, run, revision }) };
    const plan = validateDeliveryPackage(bundle, bundle.digest);
    assert.deepEqual(plan.source.attribution, { kind: 'FUND_AGENT_GENERATED', actorId: revision.author,
      originAgentTaskId: taskId, modelMode: mode, preparation: fundPreparation, agentIndependentE2E: false });
    assert.equal(plan.requirements.basis.digest, basis.digest);
    assert.equal(plan.schedule.businessDate.rule, 'previous_trading_day');
    const verification = { ...run, id: randomUUID(), packageId: bundle.id, packageDigest: bundle.digest,
      mode: 'LOCAL_FILE_REHEARSAL', published: false, schedulerTriggered: false, source: plan.source,
      testSqlValidation: { passed: true, sqlHash: sha256(bundle.files['tests.sql']) },
      occurrence: resolveDeliverySchedule(plan, fundRehearsalAt(context.id)) };
    const review = { id: randomUUID(), packageId: bundle.id, packageDigest: bundle.digest, verificationId: verification.id,
      reviewer: { id: agent.submittedBy }, status: 'REVIEWED', scope: 'LOCAL_FILE_REVIEW', publicDeploymentApproved: false,
      attestations: { code: true, assertions: true, deliveryFiles: true, localScope: true } };
    const input = { bundle, verification, review, localClassicSpark: true, schedulerMode: 'LOCAL_TIMER' };
    assert.equal(fundAgentPublicationPreflight({ ...input, review: undefined }).ready, false);
    const preflight = fundAgentPublicationPreflight(input);
    assert.equal(preflight.ready, true);
    assert.equal(preflight.modelMode, mode);
    const consent = { scope: 'LOCAL_TEST_RELEASE', packageDigest: bundle.digest, verificationId: verification.id,
      businessDate: context.businessDate, scheduleSpec: preflight.scheduleSpec, preflightDigest: preflight.digest,
      confirmFrozenFictionalData: true };
    assert.deepEqual(assertFundConsent({ ...input, consent }), consent);
    assert.throws(() => assertFundConsent({ ...input, consent: { ...consent, preflightDigest: '0'.repeat(64) } }),
      { code: 'FUND_PUBLICATION_SOURCE_CHANGED' });
    assert.throws(() => assertFundConsent({ ...input, consent, review: { ...review, reviewer: { id: 'other' } } }),
      { code: 'FUND_PUBLICATION_SOURCE_CHANGED' });
    assert.equal(sameLocalPublicationLane(createDeliveryPackage(fixture(context)), bundle), false);
    assert.throws(() => createDeliveryPackage({ agent, run: { ...run, agentTaskId: randomUUID() }, revision }),
      { code: 'FUND_DELIVERY_CONTRACT_MISMATCH' });
    const altered = structuredClone(bundle);
    altered.manifest.source.attribution.preparation.assertionDigest = 'a'.repeat(64);
    altered.digest = computeManifestDigest(altered.manifest);
    assert.throws(() => validateDeliveryPackage(altered, altered.digest), { code: 'FUND_DELIVERY_CONTRACT_MISMATCH' });
    if (mode === 'LIVE_MODEL') {
      const compiled = compileFundSqlStages({
        positionRows: "SELECT p.position_id, p.portfolio_id, p.fund_code, p.market_value FROM fund_positions p JOIN authorized_portfolios a ON a.portfolio_id = p.portfolio_id WHERE p.trade_date = '{{trade_date}}' AND p.currency = 'CNY'",
        allocationRows: "SELECT fund_code, underlying_id, asset_class, allocation_weight FROM fund_allocations WHERE trade_date = '{{trade_date}}'",
        coveredAmounts: "SELECT f.portfolio_id, w.asset_class, f.fund_value * w.weight AS amount FROM fund_values f JOIN category_weights w ON f.fund_code = w.fund_code",
      }, basis.digest);
      revision.sql = agent.sql = compiled.sql;
      revision.hash = run.revisionHash = compiled.source.sqlHash;
      agent.requirements = bindSqlRequirementRevision(agent.requirements, revision);
      revision.requirementBinding = sqlRequirementBinding(agent.requirements);
      revision.fundSqlGeneration = { ...compiled.source, stages: compiled.modelStages };
      const staged = createDeliveryPackage({ agent, run, revision });
      assert.deepEqual(validateDeliveryPackage(staged, staged.digest).source.attribution.compilation, compiled.source);
      assert.deepEqual(fundSqlReviewForPackage(staged,revision),{revisionId:revision.id,stages:compiled.modelStages});
      assert.equal(fundSqlReviewForPackage(bundle,revision),undefined);
      const tampered = { ...revision, fundSqlGeneration: { ...revision.fundSqlGeneration, stages: {
        ...compiled.modelStages, allocationRows: compiled.modelStages.allocationRows.replace('SELECT ', 'SELECT DISTINCT '),
      } } };
      assert.throws(() => createDeliveryPackage({ agent, run, revision: tampered }), { code: 'FUND_DELIVERY_CONTRACT_MISMATCH' });
      assert.throws(()=>fundSqlReviewForPackage(staged,tampered),{code:'FUND_DELIVERY_CONTRACT_MISMATCH'});
      assert.throws(()=>fundSqlReviewForPackage(staged,{...revision,id:'other-revision'}),{code:'FUND_DELIVERY_CONTRACT_MISMATCH'});
      staged.manifest.source.attribution.compilation.sqlHash = '0'.repeat(64);
      staged.digest = computeManifestDigest(staged.manifest);
      assert.throws(() => validateDeliveryPackage(staged, staged.digest), { code: 'FUND_DELIVERY_CONTRACT_MISMATCH' });
    }
  }
});

test('a passing fund test SQL cannot override a mismatched file-run input', async t => {
  const input = fixture(), bundle = createDeliveryPackage(input);
  const root = mkdtempSync(join(tmpdir(), 'fund-delivery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = unpackDeliveryPackage(bundle, join(root, 'files'), bundle.digest);
  const receipt = await verifyDeliveryDirectory({ directory, expectedDigest: bundle.digest, scheduledFor: '2026-09-11T09:00:00+08:00' }, {
    runner: async () => ({ ...input.run, inputEvidence: { ...input.run.inputEvidence, inputHash: 'b'.repeat(64) },
      testSqlValidation: { passed: true, sqlHash: sha256(bundle.files['tests.sql']) } }),
  });
  assert.equal(receipt.status, 'FAILED');
  assert.equal(receipt.published, false);
});

test('a saved local fund package can resume once before any file runner began', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fund-resume-package-'));
  const store = new MetadataStore(':memory:');
  const context = fundContext(), message = '按登记交易日验收合成基金组合';
  const { run, revision } = fixture(context);
  const actor = 'local-engineer', requestId = randomUUID(), model = 'TEST_DOUBLE';
  const preparations = createFundPreparations({ store, project: PROJECT });
  const { receipt } = preparations.submit({ contextId: context.id, message, businessDate: context.businessDate,
    metrics: fundRequirementScope(context.id).metrics.map(metric => metric.field) }, actor, requestId);
  const basis = receipt.basis;
  const fundPreparation = preparations.bindExecution({requestId, basisDigest: basis.digest, confirm: true}, actor,
    { contextId: context.id, message, requestKey: requestId });
  const mode = 'SYNTHETIC_MODEL';
  delete revision.manualProvenance;
  const saved = store.create('revision', PROJECT, { ...revision, author: actor, source: mode, fundPreparation });
  const agent = store.create('agent', PROJECT, { language: 'SPARK_SQL', contextId: context.id, message, submittedBy: actor,
    sql: saved.sql, status: 'SUCCEEDED', mode, fundPreparation });
  const verified = store.create('run', PROJECT, { ...run, revisionId: saved.id, agentTaskId: agent.id, fundPreparation });
  const requirement = { kind: 'DEVELOPMENT', basisDigest: basis.digest, summary: message, grain: basis.grain,
    metrics: basis.metrics.map(({field,label,sourceFields}) => ({field,meaning:label,sourceFields})), constraints: basis.constraints };
  const report = bindSqlRequirementRevision(sqlRequirementReport({ task: agent, message, context, attempt: 1,
    generated: { model, requirement, requirementProtocol: basis.protocol } }), saved);
  const sourceRequirementBinding = sqlRequirementBinding(report);
  const linked = store.update('revision', saved.id, PROJECT, { requirementBinding: sourceRequirementBinding });
  const developed = store.update('agent', agent.id, PROJECT, { requirements: report, runId: verified.id, revisionId: saved.id,
    attempts: [{ attempt: 1, status: 'SUCCEEDED', model, runId: verified.id, revisionId: saved.id }] });
  const bundle = createDeliveryPackage({agent: developed, run: verified, revision: linked, name: '客户资产 T+1 · Agent交付准备'});
  let task = store.create('agent_delivery_task', PROJECT, { mode: 'VERIFIED_ARTIFACT_ORCHESTRATION',
    sourceAgentTaskId: agent.id, sourceRevisionId: saved.id, sourceRunId: verified.id, sourceSqlHash: saved.hash,
    sourceRequirementBinding, submittedBy: actor, status: 'FAILED', stage: 'PACKAGE_READY', error: 'Fictional early failure',
  });
  const artifacts = new LocalArtifactStore(join(root, 'objects'));
  const artifact = await artifacts.put('delivery-package', bundle.digest, bundle);
  const prepared = store.create('delivery_package', PROJECT, { ...bundle, artifact, sourceRunId: verified.id,
    agentDeliveryTaskId: task.id, published: false });
  task = store.update('agent_delivery_task', task.id, PROJECT, { packageId: prepared.id, packageDigest: bundle.digest });
  let calls = 0;
  const app = createV2Server({ root, store, artifactStore: artifacts, env: { V2_LOCAL_DEVELOPMENT: 'true' },
    deliveryRunner: async () => { calls++; throw Error('Fictional worker failure after submission'); } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${app.server.address().port}/api/v2/agent/tasks/${agent.id}/prepare-delivery`;
  const workflow = async () => (await fetch(url.replace(/prepare-delivery$/, 'workflow'))).json();
  assert.equal((await workflow()).localFundRehearsalResume,true);
  const trigger = key => fetch(url, { method:'POST', body:'{}', headers:{'content-type':'application/json',
    'x-shuduo-client':'workbench','idempotency-key':key} });
  const opened = await trigger('recover-fund-files');
  assert.equal(opened.status,202);
  const resumed = await opened.json();
  assert.equal(resumed.id,task.id);
  assert.equal(resumed.status,'QUEUED');
  assert.equal(resumed.packageId,prepared.id);
  for (let i = 0; i < 100 && store.get('agent_delivery_task',task.id,PROJECT).status !== 'FAILED'; i++)
    await new Promise(resolve => setTimeout(resolve,10));
  const failed = store.get('agent_delivery_task',task.id,PROJECT);
  assert.equal(failed.preRehearsalRecovery.previousVersion,task.version);
  assert.equal(failed.status,'FAILED');
  assert.equal(store.get('delivery_verification',failed.verificationId,PROJECT).status,'FAILED');
  const again = await trigger('recover-fund-files-again');
  assert.equal(again.status,200);
  assert.equal((await again.json()).verificationId,failed.verificationId);
  assert.equal((await workflow()).localFundRehearsalResume,undefined);
  assert.equal(calls,1);
  assert.equal(store.list('delivery_package',PROJECT).length,1);
  assert.equal(store.list('agent_delivery_task',PROJECT).length,1);
});

async function publicationFixture(t, {actualSpark = false, durable = false, nativeSpark = false} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fund-publication-'));
  const nativeRuntime = nativeSpark ? runtimeConfig() : undefined;
  const sparkRoot = join(root, 'spark'), sparkArtifacts = join(sparkRoot, '.v2-artifacts');
  if (nativeRuntime) {
    assert.ok(nativeRuntime.available,'The actual fund acceptance requires a local Spark runtime.');
    symlinkSync(join(nativeRuntime.root,'src'),join(root,'src'));
  }
  const database = durable ? join(root,'metadata.sqlite') : ':memory:';
  let clock = Date.parse('2026-09-11T01:00:00Z'), releaseCalls = 0, businessStore;
  const openStore = () => new MetadataStore(database,{now:()=>clock});
  let store = openStore();
  const input = fixture();
  const env = { V2_LOCAL_DEVELOPMENT:'true', V2_RELEASE_SCHEDULER_MODE:'LOCAL_TIMER',
    ...(nativeRuntime&&{JAVA_HOME:nativeRuntime.javaHome,V2_PYTHON:nativeRuntime.python,
      PYTHONPATH:nativeRuntime.pythonPath,V2_ARTIFACT_ROOT:sparkRoot,V2_RETAIN_SPARK_ARTIFACTS:'true'}) };
  const replayFiles = args => {
    const { bundle } = loadDeliveryDirectory(args.directory, args.expectedDigest);
    return verifyDeliveryDirectory(args, { runner: async () => ({ ...input.run, executionEvidenceMode: 'LOCAL_SPARK_PROCESS',
      testSqlValidation: { passed: true, sqlHash: sha256(bundle.files['tests.sql']) } }) });
  };
  const buildApp = () => {
    if(nativeRuntime)businessStore=new BusinessQueryStore(join(root,'business.sqlite'));
    return createV2Server({ root, store, businessStore, artifactStore:new LocalArtifactStore(join(root,'objects')), env,
      now:()=>clock, setTimer:()=>({unref(){}}), clearTimer:()=>{},
      ...(!nativeRuntime&&{deliveryRunner:replayFiles,releaseRunner:args=>{
        releaseCalls++;
        return actualSpark ? verifyDeliveryDirectory(args) : replayFiles(args);
      }}),
    });
  };
  let app = buildApp();
  const listen = () => new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const closeServer = async () => {
    app.releaseScheduler.shutdown();
    app.server.closeAllConnections();
    await new Promise(resolve => app.server.close(resolve));
    businessStore?.close();
    store.close();
  };
  await listen();
  t.after(async () => {
    await closeServer();
    rmSync(root, { recursive: true, force: true });
  });
  let request = 0;
  const call = async (path, body, {key, headers} = {}) => {
    const base = `http://127.0.0.1:${app.server.address().port}/api/v2`;
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET',
      headers: { 'content-type':'application/json', 'x-shuduo-client':'workbench',
        'idempotency-key':key??`fund-test-${++request}`, ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: await r.json(), cacheControl: r.headers.get('cache-control') };
  };
  const waitSucceeded = async path => {
    const deadline=Date.now()+(nativeRuntime?90_000:3_000);
    let result;
    do {
      result=(await call(path)).body;
      if(!['QUEUED','RUNNING'].includes(result.status))break;
      await new Promise(resolve=>setTimeout(resolve,nativeRuntime?150:10));
    } while(Date.now()<deadline);
    assert.equal(result.status,'SUCCEEDED',result.error);
    return result;
  };
  let source;
  if(nativeRuntime){
    const {status,body:revision}=await call('/revisions',{contextId:fundContext().id,sql:fundReferenceSql});
    assert.equal(status,201,revision.message);
    const started=await call('/runs',{revisionId:revision.id});
    assert.equal(started.status,202,started.body.message);
    source=await waitSucceeded('/runs/'+started.body.id);
    assert.equal(source.engine,'Apache Spark');
    assert.equal(source.mainSqlExecuted,true);
    assert.equal(source.validation.passed,true);
  }else{
    const revision=store.create('revision',PROJECT,input.revision);
    source=store.create('run',PROJECT,{...input.run,revisionId:revision.id});
  }
  const created = await call('/delivery/packages', { sourceRunId: source.id, name: '合成基金发布测试夹具' });
  assert.equal(created.status, 201);
  const bundle = created.body, path = `/delivery/packages/${bundle.id}`;
  const accepted = await call(path + '/verify', { scheduledFor: '2026-09-11T09:00:00+08:00' });
  assert.equal(accepted.status, 202);
  const verification=await waitSucceeded('/delivery/verifications/'+accepted.body.id);
  const countSpark=()=>existsSync(sparkArtifacts)?readdirSync(sparkArtifacts,{withFileTypes:true})
    .filter(entry=>entry.isDirectory()&&existsSync(join(sparkArtifacts,entry.name,'output.json'))).length:0;
  const preparedSparkRuns=nativeRuntime?countSpark():0;
  if(nativeRuntime)assert.equal(preparedSparkRuns,2);
  const reviewInput = { packageDigest: bundle.digest, verificationId: verification.id, reviewNote: '仅用于合成测试夹具',
    attestations: { code: true, assertions: true, deliveryFiles: true, localScope: true } };
  const approve = (reviewId, fundConsent) => call(path + '/approve', { packageDigest: bundle.digest, reviewId, fundConsent });
  const consent = { scope: 'LOCAL_TEST_RELEASE', packageDigest: bundle.digest, verificationId: verification.id,
    businessDate: '2026-09-10', scheduleSpec: { triggerAfterSeconds: 1, intervalSeconds: 1, runCount: 2 }, confirmFrozenFictionalData: true };
  const reopen = async () => {
    assert.ok(durable);
    await closeServer();
    store = openStore();
    app = buildApp();
    await listen();
  };
  return { get app(){return app;}, get store(){return store;}, bundle, path, verification, reviewInput, approve, consent, call, root, reopen,
    calls:()=>nativeRuntime?countSpark()-preparedSparkRuns:releaseCalls, at:time=>{clock=Date.parse(time);} };
}

test('fixture fund publication requires exact evidence and one explicit two-batch approval', async t => {
  const f = await publicationFixture(t);
  const wrong = f.store.create('delivery_verification', PROJECT, { ...f.verification,
    occurrence: { ...f.verification.occurrence, businessDate: '2026-09-09' } });
  assert.equal((await f.call(f.path + '/review', { ...f.reviewInput, verificationId: wrong.id })).status, 409);
  const review = await f.call(f.path + '/review', f.reviewInput);
  assert.equal(review.status, 201);
  for (const consent of [undefined, { ...f.consent, businessDate: '2026-09-09' },
    { ...f.consent, scheduleSpec: { ...f.consent.scheduleSpec, runCount: 3 } }])
    assert.equal((await f.approve(review.body.id, consent)).status, 409);
  const approved = await f.approve(review.body.id, f.consent);
  assert.equal(approved.status, 201);
  assert.equal(f.store.list('release', PROJECT).length, 0);
  assert.equal((await f.call('/releases', { approvalId: approved.body.id, ...f.consent.scheduleSpec, intervalSeconds: 2 })).status, 409);
  const legacyPackage = f.store.create('delivery_package', PROJECT, { manifest: { source: {} } });
  const legacy = f.store.create('release', PROJECT, { status: 'ACTIVE_LOCAL', packageId: legacyPackage.id });
  const request = { approvalId: approved.body.id, ...f.consent.scheduleSpec };
  const releases = await Promise.all([f.call('/releases', request), f.call('/releases', request)]);
  assert.deepEqual(releases.map(r => r.status).sort(), [200, 201]);
  const id = releases[0].body.id;
  assert.equal(releases[1].body.id, id);
  assert.equal(f.store.get('release', legacy.id, PROJECT).status, 'ACTIVE_LOCAL');
  const runs = f.store.list('release_run', PROJECT).sort((a, b) => a.sequence - b.sequence);
  assert.deepEqual(runs.map(r => r.sequence), [1, 2]);
  await f.app.releaseScheduler.executeRun(runs[0].id);
  assert.equal(f.calls(), 0);
  for (const run of runs) {
    f.at(run.scheduledTriggerAt);
    assert.equal((await f.app.releaseScheduler.executeRun(run.id)).status, 'SUCCEEDED');
  }
  assert.equal(f.calls(), 2);
  assert.equal(f.store.get('release', id, PROJECT).health, 'HEALTHY');
  const dapi = await f.call('/data-services/dapis', { name: '基金批次不能作为客户来源', slug: 'fund-legacy-source', sourceReleaseRunId: runs[0].id });
  assert.equal(dapi.status, 422);
  assert.match(dapi.body.message, /基金组合穿透/);
  const { revisionId, runId } = f.bundle.manifest.source;
  const reportSource = { kind: 'MANUAL', releaseId: id, revisionId, runId, packageDigest: f.bundle.digest, batchId: runs[0].id };
  assert.throws(() => resolvePublishedReportSource({ store: f.store, project: PROJECT, actorId: 'local-engineer',
    source: reportSource }), { code: 'REPORT_SOURCE_OWNER' });
  assert.throws(() => resolvePublishedReportSource({ store: f.store, project: PROJECT, actorId: 'engineer',
    source: reportSource }), { code: 'FUND_REPORT_SOURCE_UNPROVEN' });
});

test('a fund approval and both batches commit together and replay resumes the same pair after timer failure', async t => {
  const f = await publicationFixture(t, {durable:true,actualSpark:process.env.SHUDUO_TEST_LOCAL_FUND_ATOMIC_SPARK==='true'});
  const review = await f.call(f.path + '/review', f.reviewInput);
  const {body:approval} = await f.approve(review.body.id, f.consent);
  const prior = f.store.create('release', PROJECT, {status:'ACTIVE_LOCAL', packageId:f.bundle.id});
  const request = {approvalId:approval.id, ...f.consent.scheduleSpec};
  const originalCreate = f.store.create;
  let newRuns = 0;
  f.store.create = function(kind,...args) {
    if(kind==='release_run'&&++newRuns===2)throw Error('Fictional second batch commit failure');
    return originalCreate.call(this,kind,...args);
  };
  try { assert.equal((await f.call('/releases',request)).status,500); }
  finally { f.store.create=originalCreate; }
  assert.equal(newRuns,2);
  assert.deepEqual(f.store.list('release',PROJECT),[prior]);
  assert.equal(f.store.list('release_run',PROJECT).length,0);
  assert.equal(f.store.get('release_approval',approval.id,PROJECT).consumedByReleaseId,undefined);
  assert.deepEqual(readdirSync(join(f.root,'.v2-artifacts','releases')),[]);
  assert.equal(f.calls(),0);

  const scheduler = f.app.releaseScheduler, originalSchedule = scheduler.schedule;
  scheduler.schedule = () => { throw Error('Fictional interruption after commit'); };
  try { assert.equal((await f.call('/releases',request)).status,500); }
  finally { scheduler.schedule=originalSchedule; }
  const releaseId=f.store.get('release_approval',approval.id,PROJECT).consumedByReleaseId;
  const priorAfter=f.store.get('release',prior.id,PROJECT);
  assert.equal(priorAfter.status,'SUPERSEDED_LOCAL');
  assert.equal(priorAfter.supersededByReleaseId,releaseId);
  const runs=()=>f.store.list('release_run',PROJECT).filter(run=>run.releaseId===releaseId).sort((a,b)=>a.sequence-b.sequence);
  const originalRuns=runs();
  assert.deepEqual(originalRuns.map(run=>[run.sequence,run.status]),[[1,'SCHEDULED'],[2,'SCHEDULED']]);
  assert.equal(f.calls(),0);
  assert.equal(scheduler.timers.size,0);
  const rearmed=[];
  scheduler.schedule = run => {
    rearmed.push(run.sequence);
    originalSchedule.call(scheduler,run);
  };
  try { assert.equal((await f.call('/releases',request)).status,200); }
  finally { scheduler.schedule=originalSchedule; }
  assert.deepEqual(rearmed,[1,2]);
  assert.deepEqual(runs(),originalRuns);
  await f.reopen();
  const restartedScheduler=f.app.releaseScheduler;
  assert.equal(restartedScheduler.timers.size,2);
  const replay=await f.call('/releases',request);
  assert.equal(replay.status,200);
  assert.equal(replay.body.id,releaseId);
  assert.deepEqual(runs(),originalRuns);
  assert.equal(restartedScheduler.timers.size,2);
  for(const run of originalRuns){
    f.at(run.scheduledTriggerAt);
    const finished=await restartedScheduler.executeRun(run.id);
    assert.equal(finished.status,'SUCCEEDED');
    assert.equal(finished.validation.passed,true);
    assert.equal(finished.testSqlValidation.passed,true);
    assert.equal(finished.rows.length,7);
  }
  assert.equal(f.calls(),2);
  assert.equal(f.store.get('release',releaseId,PROJECT).health,'HEALTHY');
  assert.equal(f.store.list('monitor_event',PROJECT).filter(event=>event.releaseId===releaseId&&event.type==='BATCH_SUCCEEDED').length,2);
});

test('a historically incomplete fund publication is reported without replacing its approval or scheduling a batch', async t => {
  const f = await publicationFixture(t);
  const review = await f.call(f.path + '/review', f.reviewInput);
  const {body:approval} = await f.approve(review.body.id, f.consent);
  const release = f.store.create('release', PROJECT, {status:'ACTIVE_LOCAL', approvalId:approval.id,
    packageId:f.bundle.id, packageDigest:f.bundle.digest, scheduleSpec:f.consent.scheduleSpec});
  f.store.update('release_approval',approval.id,PROJECT,{consumedByReleaseId:release.id});
  const response=await f.call('/releases',{approvalId:approval.id,...f.consent.scheduleSpec});
  assert.equal(response.status,409);
  assert.equal(response.body.code,'FUND_PUBLICATION_COMMIT_INCOMPLETE');
  assert.deepEqual(f.store.list('release',PROJECT),[release]);
  assert.equal(f.store.list('release_run',PROJECT).length,0);
  assert.equal(f.store.get('release_approval',approval.id,PROJECT).consumedByReleaseId,release.id);
  assert.equal(f.calls(),0);
});

async function interruptFundMonitoring(t, options) {
  const f = await publicationFixture(t,{...options,durable:true});
  const review = await f.call(f.path + '/review',f.reviewInput);
  const {body:approval} = await f.approve(review.body.id,f.consent);
  const publication = await f.call('/releases',{approvalId:approval.id,...f.consent.scheduleSpec});
  assert.equal(publication.status,201);
  const release = publication.body;
  const [first,second] = f.store.list('release_run',PROJECT).filter(row=>row.releaseId===release.id)
    .sort((a,b)=>a.sequence-b.sequence);
  const create = f.store.create;
  let fault = false;
  f.store.create = function(kind,project,value) {
    if(kind==='monitor_event'&&value.releaseRunId===first.id&&!fault){
      fault=true;
      throw new Error('Fictional monitoring write failure after Spark');
    }
    return create.call(this,kind,project,value);
  };
  f.at(first.scheduledTriggerAt);
  try { await assert.rejects(f.app.releaseScheduler.executeRun(first.id),/monitoring write failure/); }
  finally { f.store.create=create; }
  assert.equal(fault,true);
  assert.equal(f.calls(),1);
  assert.equal(f.store.get('release_run',first.id,PROJECT).status,'RUNNING');
  assert.equal(f.store.list('monitor_event',PROJECT).length,0);
  assert.equal(f.store.list('monitor_alert',PROJECT).length,0);
  const [receipt]=f.store.list('local_fund_batch_result',PROJECT);
  assert.equal(receipt.status,'READY');
  assert.equal(receipt.claim.batchId,first.id);
  assert.equal(receipt.outcome.status,'SUCCEEDED');
  return {f,release,first,second,receipt};
}

test('a saved fund result rebuilds monitoring after restart without rerunning its original Spark batch', async t => {
  const {f,release,first,second,receipt} = await interruptFundMonitoring(t,{
    actualSpark:process.env.SHUDUO_TEST_LOCAL_FUND_SETTLEMENT_SPARK==='true',
  });
  await f.reopen();
  const settled=await f.call('/release/runs/'+first.id);
  assert.equal(settled.status,200);
  assert.equal(settled.body.status,'SUCCEEDED');
  assert.equal(settled.body.resultUnknown,undefined);
  assert.equal(settled.body.startedAt,receipt.outcome.startedAt);
  assert.equal(settled.body.finishedAt,receipt.outcome.finishedAt);
  assert.deepEqual(settled.body.rows,receipt.outcome.rows);
  assert.equal(settled.body.rows.length,7);
  assert.equal(settled.body.testSqlValidation.passed,true);
  assert.equal(f.calls(),1);
  assert.equal(f.app.releaseScheduler.timers.has(first.id),false);
  assert.equal(f.app.releaseScheduler.timers.has(second.id),true);
  assert.equal(f.store.list('monitor_alert',PROJECT).length,0);
  assert.equal(f.store.get('local_fund_batch_result',receipt.id,PROJECT).outcome,undefined);

  f.at(second.scheduledTriggerAt);
  const finished=await f.app.releaseScheduler.executeRun(second.id);
  assert.equal(finished.status,'SUCCEEDED');
  assert.equal(finished.testSqlValidation.passed,true);
  assert.equal(f.calls(),2);
  assert.equal(f.store.get('release',release.id,PROJECT).health,'HEALTHY');
  await f.reopen();
  const events=f.store.list('monitor_event',PROJECT).filter(event=>event.releaseId===release.id);
  assert.deepEqual(events.map(event=>event.releaseRunId).sort(),[first.id,second.id].sort());
  assert.ok(events.every(event=>event.type==='BATCH_SUCCEEDED'));
  assert.equal(f.store.list('monitor_alert',PROJECT).length,0);
  assert.equal(f.app.releaseScheduler.timers.size,0);
  assert.equal(f.calls(),2);
});

test('a changed fund settlement cannot complete the original batch on restart', async t => {
  const {f,release,first,receipt} = await interruptFundMonitoring(t);
  f.store.update('local_fund_batch_result',receipt.id,PROJECT,{
    outcome:{...receipt.outcome,rows:receipt.outcome.rows.slice(1)},
  });
  await f.reopen();
  const run=f.store.get('release_run',first.id,PROJECT);
  assert.equal(run.status,'INTERRUPTED');
  assert.equal(run.resultUnknown,true);
  assert.equal(f.app.releaseScheduler.timers.has(first.id),false);
  const [event]=f.store.list('monitor_event',PROJECT);
  assert.equal(event.type,'BATCH_RESULT_UNKNOWN');
  assert.equal(event.releaseRunId,first.id);
  assert.equal(f.store.get('release',release.id,PROJECT).health,'CRITICAL');
  assert.equal(f.calls(),1);
});

test('recovered native Spark fund batches support pinned DAPI and XAPI after restart', {
  skip:process.env.SHUDUO_TEST_RECOVERED_FUND_CONSUMPTION!=='true',
}, async t => {
  const {f,release,first,second,receipt}=await interruptFundMonitoring(t,{nativeSpark:true});
  const query=new URLSearchParams({release_id:release.id,package_digest:f.bundle.digest});
  const source=batchId=>f.call('/data-services/fund-sources/'+batchId+'?'+query);
  assert.equal((await source(first.id)).status,409);
  await f.reopen();
  assert.equal(f.calls(),1);
  assert.deepEqual((await f.call('/data-services/fund-sources')).body,[]);
  assert.equal((await source(first.id)).status,409);
  assert.equal((await f.call('/data-services/dapis',{
    name:'核对尚未齐备的基金批次',slug:'recovered-fund-pending',sourceReleaseRunId:first.id,
  })).status,409);

  f.at(second.scheduledTriggerAt);
  assert.equal((await f.app.releaseScheduler.executeRun(second.id)).status,'SUCCEEDED');
  await f.reopen();
  assert.equal(f.calls(),2);
  const expected=fundContext().expected;
  const keys=['portfolio_id','trade_date','asset_class'];
  const project=(row,fields)=>Object.fromEntries(fields.map(field=>[field,row[field]]));
  const order=rows=>[...rows].sort((a,b)=>JSON.stringify(keys.map(key=>a[key])).localeCompare(JSON.stringify(keys.map(key=>b[key]))));
  const checkedBatchIds=[first.id,second.id];
  const catalog=await f.call('/data-services/fund-sources');
  assert.equal(catalog.status,200);
  assert.deepEqual(catalog.body.map(item=>item.id).sort(),[...checkedBatchIds].sort());
  const publish=async (type,input)=>{
    const path='/data-services/'+type;
    const draft=await f.call(path,input);
    assert.equal(draft.status,201,draft.body.message);
    const servicePath=path+'/'+draft.body.id;
    assert.equal((await f.call(servicePath+'/test',{})).status,200);
    const result=await f.call(servicePath+'/publish',{configHash:draft.body.currentVersion.configHash});
    assert.equal(result.status,200,result.body.message);
    return {...result.body,slug:input.slug};
  };
  const versions=[];
  for(const [index,batchId] of checkedBatchIds.entries()){
    const saved=await source(batchId);
    assert.equal(saved.status,200,saved.body.message);
    assert.equal(saved.body.engineClassification,'LOCAL_SPARK_PROCESS');
    assert.equal(saved.body.eligibleForService,true);
    assert.deepEqual(saved.body.batches.map(batch=>batch.id),checkedBatchIds);
    assert.equal(saved.body.batches[0].finishedAt,receipt.outcome.finishedAt);
    const createDapi=(kind,field)=>publish('dapis',{name:'基金恢复批次 '+kind,
      slug:`recovered-fund-${kind}-${index+1}`,sourceReleaseRunId:batchId,fields:[field]});
    versions.push({amount:await createDapi('amount','exposure_amount'),ratio:await createDapi('ratio','exposure_ratio')});
  }
  const step=(alias,{service,version})=>({alias,dapiId:service.id,dapiVersionId:version.id});
  const crossed=await f.call('/data-services/xapis',{name:'不同批次的基金组合',slug:'recovered-fund-crossed',
    steps:[step('amount',versions[0].amount),step('ratio',versions[1].ratio)]});
  assert.equal(crossed.status,422);
  for(const [index,services] of versions.entries()){
    services.composition=await publish('xapis',{name:'基金恢复批次组合',slug:`recovered-fund-composition-${index+1}`,
      steps:[step('amount',services.amount),step('ratio',services.ratio)]});
  }

  const observed=[];
  for(const [index,{amount,ratio,composition}] of versions.entries()){
    const granted=[amount,composition];
    const issued=await f.call('/data-services/applications',{name:`本机基金恢复核验 ${index+1}`,ttlSeconds:60,
      serviceIds:granted.map(({service})=>service.id),
      expectedVersionGrants:Object.fromEntries(granted.map(({service,version})=>[service.id,version.id])),
    },{key:randomUUID()});
    assert.equal(issued.status,201,issued.body.message);
    const {application,token}=issued.body;
    assert.ok(typeof token==='string' && token.length>0);
    const invoke=(type,{slug},page,pageSize)=>f.call(`/open/${type}/${slug}?page=${page}&page_size=${pageSize}`,
      undefined,{headers:{authorization:'Bearer '+token}});
    try {
      assert.equal((await invoke('dapis',ratio,1,4)).status,403);
      assert.equal((await invoke('xapis',versions[1-index].composition,1,1)).status,403);
      const amounts=[],exposures=[],callIds=[];
      for(const page of [1,2]){
        const dapi=await invoke('dapis',amount,page,4);
        assert.equal(dapi.status,200,dapi.body.message);
        assert.equal(dapi.body.service.versionId,amount.version.id);
        assert.equal(dapi.body.resultContract.paginationUnit,'FUND_EXPOSURE_ROWS');
        assert.equal(dapi.body.pagination.total,7);
        amounts.push(...dapi.body.data);

        const xapi=await invoke('xapis',composition,page,1);
        assert.equal(xapi.status,200,xapi.body.message);
        assert.equal(xapi.body.service.versionId,composition.version.id);
        assert.deepEqual(xapi.body.service.steps.map(value=>value.dapiVersionId),[amount.version.id,ratio.version.id]);
        assert.equal(xapi.body.resultContract.paginationUnit,'PORTFOLIO_DATE_GROUPS');
        assert.equal(xapi.body.pagination.total,2);
        assert.equal(xapi.body.data.length,1);
        const [group]=xapi.body.data;
        exposures.push(...group.exposures.map(row=>({portfolio_id:group.portfolio_id,trade_date:group.trade_date,
          asset_class:row.asset_class,...row.amount,...row.ratio})));
        callIds.push({id:dapi.body.callId,serviceId:amount.service.id,versionId:amount.version.id},
          {id:xapi.body.callId,serviceId:composition.service.id,versionId:composition.version.id});
      }
      assert.deepEqual(order(amounts),order(expected.map(row=>project(row,[...keys,'exposure_amount']))));
      assert.deepEqual(order(exposures),order(expected.map(row=>project(row,[...keys,'exposure_amount','exposure_ratio']))));
      observed.push({applicationId:application.id,callIds});
    } finally {
      assert.equal((await f.call('/data-services/applications/'+application.id+'/revoke',{})).status,200);
    }
    assert.equal((await invoke('dapis',amount,1,4)).status,401);
    assert.equal((await invoke('xapis',composition,1,1)).status,401);
  }
  await f.reopen();
  assert.equal(f.calls(),2);
  const applications=(await f.call('/data-services/applications')).body;
  const calls=(await f.call('/data-services/calls')).body;
  for(const {applicationId,callIds} of observed){
    assert.equal(applications.find(item=>item.id===applicationId)?.status,'REVOKED');
    for(const entry of callIds){
      const original=calls.find(item=>item.id===entry.id);
      assert.equal(original?.applicationId,applicationId);
      assert.equal(original.serviceId,entry.serviceId);
      assert.equal(original.serviceVersionId,entry.versionId);
      const historical=await f.app.dataServices.recheckFundCall(entry.serviceId,entry.id);
      assert.equal(historical.verified,true);
      assert.equal(historical.independentResultVerified,true);
      assert.equal(historical.versionId,entry.versionId);
    }
  }
  assert.equal((await f.call('/data-services/calls')).body.length,calls.length);
  assert.equal(f.store.list('service_app',PROJECT).length,2);
  assert.equal(f.store.list('monitor_event',PROJECT).filter(event=>event.releaseId===release.id).length,2);
  t.diagnostic(JSON.stringify({scope:'LOCAL_NATIVE_FUND_RECOVERY',preparationSparkRuns:2,scheduledSparkRuns:f.calls(),
    originalBatches:checkedBatchIds.length,recoveredFirstBatch:true,releasedExposureRowsPerBatch:7,
    checkedConsumerPages:observed.flatMap(item=>item.callIds).length,revokedApplications:observed.length}));
});

test('a fund fixture with a changed batch date never calls the runner', async t => {
  const f = await publicationFixture(t);
  const review = await f.call(f.path + '/review', f.reviewInput);
  const approval = await f.approve(review.body.id, f.consent);
  const release = await f.call('/releases', { approvalId: approval.body.id, ...f.consent.scheduleSpec });
  assert.equal(release.status, 201);
  const first = f.store.list('release_run', PROJECT).find(run => run.sequence === 1);
  f.store.update('release_run', first.id, PROJECT, { businessScheduledFor: '2026-09-14T09:00:00+08:00' });
  f.at(first.scheduledTriggerAt);
  assert.equal((await f.app.releaseScheduler.executeRun(first.id)).status, 'FAILED');
  assert.equal(f.calls(), 0);
  assert.equal(f.store.get('release', release.body.id, PROJECT).health, 'CRITICAL');
  f.store.update('release_run', first.id, PROJECT, { businessScheduledFor: first.businessScheduledFor });
  const second = f.store.list('release_run', PROJECT).find(run => run.sequence === 2);
  f.at(second.scheduledTriggerAt);
  assert.equal((await f.app.releaseScheduler.executeRun(second.id)).status, 'SUCCEEDED');
  assert.equal(f.calls(), 1);
  assert.equal(f.store.get('release', release.body.id, PROJECT).health, 'CRITICAL');
  assert.deepEqual(f.store.list('monitor_alert', PROJECT).map(alert => [alert.releaseRunId, alert.status]), [[first.id, 'OPEN']]);
});

test('advancing a fund batch clock cannot override the approved schedule', async t => {
  const f = await publicationFixture(t);
  const review = await f.call(f.path + '/review', f.reviewInput);
  const approval = await f.approve(review.body.id, f.consent);
  const release = await f.call('/releases', { approvalId: approval.body.id, ...f.consent.scheduleSpec });
  const first = f.store.list('release_run', PROJECT).find(run => run.sequence === 1);
  f.store.update('release_run', first.id, PROJECT, { scheduledTriggerAt: release.body.activatedAt });
  assert.equal((await f.app.releaseScheduler.executeRun(first.id)).status, 'FAILED');
  assert.equal(f.calls(), 0);
});

test('stopping a fund fixture prevents both original batches from running', async t => {
  const f = await publicationFixture(t);
  const review = await f.call(f.path + '/review', f.reviewInput);
  const approval = await f.approve(review.body.id, f.consent);
  const release = await f.call('/releases', { approvalId: approval.body.id, ...f.consent.scheduleSpec });
  assert.equal(release.status, 201);
  const path = `/releases/${release.body.id}/cancel`;
  assert.equal((await f.call(path, { packageDigest: 'a'.repeat(64) })).status, 409);
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal((await f.call(path, { packageDigest: f.bundle.digest })).body.status, 'CANCELLED');
  const runs = f.store.list('release_run', PROJECT);
  assert.equal(runs.length, 2);
  for (const run of runs) {
    f.at(run.scheduledTriggerAt);
    await f.app.releaseScheduler.executeRun(run.id);
    assert.equal(f.store.get('release_run', run.id, PROJECT).status, 'CANCELLED');
  }
  assert.equal(f.calls(), 0);
  assert.equal(f.store.list('monitor_alert', PROJECT).length, 0);
  assert.equal(f.store.list('monitor_event', PROJECT).filter(event => event.type === 'RELEASE_CANCELLED').length, 1);
});

test('fund service source reads one exact batch only after verifying both and labels synthetic execution', async t => {
  const f = await publicationFixture(t);
  const review = await f.call(f.path + '/review', f.reviewInput);
  const approval = await f.approve(review.body.id, f.consent);
  const release = await f.call('/releases', { approvalId: approval.body.id, ...f.consent.scheduleSpec });
  assert.equal(release.status, 201);
  const releaseId = release.body.id, packageDigest = f.bundle.digest;
  const [first, second] = f.store.list('release_run', PROJECT).sort((a, b) => a.sequence - b.sequence);
  const query = new URLSearchParams({ release_id: releaseId, package_digest: packageDigest });
  const path = (batchId = first.id, params = query) => `/data-services/fund-sources/${batchId}?${params}`;
  f.at(first.scheduledTriggerAt);
  await f.app.releaseScheduler.executeRun(first.id);
  assert.equal((await f.call(path())).status, 409);
  f.at(second.scheduledTriggerAt);
  await f.app.releaseScheduler.executeRun(second.id);
  const { status, body, cacheControl } = await f.call(path());
  assert.equal(status, 200, body.message);
  assert.equal(cacheControl, 'no-store');
  assert.deepEqual(body.keyFields, ['portfolio_id', 'trade_date', 'asset_class']);
  assert.equal(body.businessDate, '2026-09-10');
  assert.equal(body.batchId, first.id);
  assert.equal(body.rowCount, 7);
  assert.deepEqual(body.batches.map(batch => batch.id), [first.id, second.id]);
  assert.deepEqual((await f.call('/data-services/fund-sources')).body, []);
  assert.throws(() => resolveFundReportPublication({store:f.store,project:PROJECT,
    selection:{batchId:first.id,releaseId,packageDigest}}),{code:'FUND_CONSUMPTION_SOURCE_UNPROVEN'});
  assert.equal(body.engineClassification, 'TEST_HARNESS');
  assert.equal(body.eligibleForService, false);
  assert.equal(body.agentIndependentE2E, false);
  assert.equal(body.publicDeployed, false);
  for (const value of ['rows', 'exposure_amount', 'main.sql', 'approvalId']) assert.equal(JSON.stringify(body).includes(value), false);
  assert.equal(resolveFundConsumptionSource({ store: f.store, project: PROJECT,
    selection: { releaseId, packageDigest, batchId: first.id } }).rows, undefined);
  const other = await f.call(path(second.id));
  assert.equal(other.body.batchId, second.id);
  assert.equal(other.body.resultDigest, body.resultDigest);
  assert.equal((await f.call(path(first.id, query + '&release_id=' + releaseId))).status, 422);
  assert.equal((await f.call(path(first.id, new URLSearchParams({ release_id: releaseId, package_digest: '0'.repeat(64) })))).status, 409);
  assert.equal((await f.call(path('00000000-0000-0000-0000-000000000000'))).status, 409);

  const run = f.store.get('release_run', second.id, PROJECT);
  const event = f.store.list('monitor_event', PROJECT).find(item => item.releaseRunId === second.id);
  for (const [kind, record, field, value] of [
    ['release_run', run, 'rows', run.rows.map((row, index) => index === 0 ? { ...row, exposure_amount: '0.00' } : row)],
    ['release_run', run, 'fileHashes', { ...run.fileHashes, 'tests.sql': 'a'.repeat(64) }],
    ['release_run', run, 'executionEvidenceMode', 'LOCAL_SPARK_PROCESS'],
    ['monitor_event', event, 'status', 'FAILED'],
  ]) {
    f.store.update(kind, record.id, PROJECT, { [field]: value });
    assert.equal((await f.call(path())).status, 409);
    f.store.update(kind, record.id, PROJECT, { [field]: record[field] });
  }
  const before = f.store.get('release_run', first.id, PROJECT).version;
  assert.deepEqual((await f.call(path())).body, body);
  assert.equal(f.store.get('release_run', first.id, PROJECT).version, before);
  f.store.create('monitor_alert', PROJECT, { releaseId, releaseRunId: first.id, status: 'OPEN' });
  assert.equal((await f.call(path())).status, 409);
  assert.equal(f.calls(), 2);
  assert.equal(f.store.list('data_service', PROJECT).length, 0);
  assert.equal(f.store.list('service_call', PROJECT).length, 0);
});


test("fund delivery binds each trading date to its own inputs, assertions and rehearsal", async t => {
  const [originalId, nextId] = fundContextIds;
  const original = fixture(fundContext(originalId)), next = fixture(fundContext(nextId));
  assert.equal(original.revision.sql, next.revision.sql);
  const originalPackage = createDeliveryPackage(original), nextPackage = createDeliveryPackage(next);
  assert.notEqual(originalPackage.digest, nextPackage.digest);
  assert.notEqual(originalPackage.manifest.source.fundLookthrough.inputHash, nextPackage.manifest.source.fundLookthrough.inputHash);
  assert.notEqual(originalPackage.manifest.source.fundLookthrough.assertionHash, nextPackage.manifest.source.fundLookthrough.assertionHash);
  assert.ok(nextPackage.files["tests.sql"].includes("'2026-09-11'"));
  assert.ok(nextPackage.files["README.md"].includes("2026-09-14T09:00:00+08:00"));
  assert.throws(()=>createDeliveryPackage({...next,run:{...next.run,rows:original.run.rows}}),{status:422});
  const directory = mkdtempSync(join(tmpdir(), "fund-date-package-"));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const target=unpackDeliveryPackage(nextPackage,join(directory,"next"),nextPackage.digest);
  await assert.rejects(verifyDeliveryDirectory({directory:target,expectedDigest:nextPackage.digest,scheduledFor:fundRehearsalAt(originalId)},
    {runner:async()=>{throw Error("WRONG_DAY_MUST_NOT_START_SPARK");}}),{status:422});
  assert.equal(deliverySourceSelection([next.run]).source,next.run.id);
});
