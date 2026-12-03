import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MetadataStore } from "../../src/v2/store.mjs";
import {
  BusinessQueryStore,
  DataServiceManager,
  serviceHash,
} from "../../src/v2/data-services.mjs";
import { getContext } from "../../src/v2/context.mjs";
import { PROJECT } from "../../src/v2/server.mjs";
import { generateDataServicePlan } from "../../src/v2/model.mjs";

test('read-only archived customer-asset snapshots work before the distribution schema existed', t => {
  const dir = mkdtempSync(join(tmpdir(), 'shuduo-archived-asset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'business.sqlite'), rows = getContext('holdings-t1').expected;
  const writer = new BusinessQueryStore(path);
  const original = writer.materialize('archived-assets', rows);
  writer.db.prepare('INSERT INTO service_snapshots VALUES(?,?,?,?)').run('missing-rows', 'a'.repeat(64), 2, new Date().toISOString());
  writer.db.exec('DROP TABLE service_distribution_snapshots');
  writer.close();
  const before = readFileSync(path), reader = new BusinessQueryStore(path, { readOnly: true });
  try {
    const evidence = reader.snapshotEvidence(original.id);
    assert.equal(evidence.integrityVerified, true);
    assert.equal(evidence.contentHash, original.contentHash);
    assert.deepEqual(reader.queryAssets(original.id, { pageSize: 1, page: 2 }).rows, rows.slice(1));
    assert.equal(reader.snapshotEvidence('missing-rows').integrityVerified, false);
    assert.equal(reader.db.prepare("SELECT name FROM sqlite_master WHERE name='service_distribution_snapshots'").get(), undefined);
  } finally { reader.close(); }
  assert.deepEqual(readFileSync(path), before);
});

function setup(options = {}) {
  const root = mkdtempSync(join(tmpdir(), "shuduo-data-services-")),
    store = new MetadataStore(join(root, "platform.sqlite")),
    businessStore = new BusinessQueryStore(join(root, "business.sqlite")),
    releaseRun = store.create("release_run", PROJECT, {
      releaseId: "release-real-local",
      status: "SUCCEEDED",
      published: true,
      publicDeployed: false,
      schedulerTriggered: true,
      engine: "Apache Spark",
      engineVersion: "3.5.7",
      mainSqlExecuted: true,
      testSqlValidation: { passed: true },
      rows: getContext("holdings-t1").expected,
      validation: { passed: true },
    }),
    manager = new DataServiceManager({
      store,
      businessStore,
      project: PROJECT,
      releaseRunFor: (id) => store.get("release_run", id, PROJECT),
      ...options,
    });
  return {
    root,
    store,
    businessStore,
    releaseRun,
    manager,
    close() {
      businessStore.close();
      store.close();
    },
  };
}

async function publishedDapi(manager, releaseRun, input) {
  const created = manager.createDapi({
    sourceReleaseRunId: releaseRun.id,
    timeoutMs: 500,
    rateLimitPerMinute: 60,
    ...input,
  });
  const detail = manager.detail(created.id);
  const tested = await manager.test(created.id, { clientId: "CLIENT-001" });
  assert.equal(tested.test.status, "PASSED");
  return manager.publish(created.id).service;
}

test("business snapshots are immutable and queried with exact decimal strings", () => {
  const app = setup();
  try {
    const rows = getContext("holdings-t1").expected,
      first = app.businessStore.materialize("snapshot-demo", rows),
      replay = app.businessStore.materialize("snapshot-demo", rows),
      result = app.businessStore.queryAssets(
        "snapshot-demo",
        { clientId: "CLIENT-001", page: 1, pageSize: 10 },
        ["client_id", "total_assets"],
      );
    assert.equal(first.replayed, false);
    assert.equal(replay.replayed, true);
    assert.deepEqual(result.rows, [
      { client_id: "CLIENT-001", total_assets: "1800.00" },
    ]);
    assert.equal(result.pagination.total, 1);
    assert.throws(
      () =>
        app.businessStore.materialize("snapshot-demo", [
          { ...rows[0], total_assets: "999.00" },
        ]),
      { status: 409, code: "SNAPSHOT_CONFLICT" },
    );
  } finally {
    app.close();
  }
});

test("DAPI uses a real scheduled release result, versioned tests and OpenAPI", async () => {
  const app = setup();
  try {
    const service = await publishedDapi(app.manager, app.releaseRun, {
      name: "客户总资产查询",
      slug: "customer-assets",
      fields: ["client_id", "total_assets"],
    });
    const detail = app.manager.detail(service.id),
      spec = app.manager.openApi(service.id);
    assert.equal(detail.status, "PUBLISHED");
    assert.equal(detail.publishedVersion.status, "PUBLISHED");
    assert.equal(detail.publishedVersion.sourceReleaseRunId, app.releaseRun.id);
    assert.equal(detail.publishedVersion.snapshotHash.length, 64);
    assert.equal(
      spec.paths["/api/v2/open/dapis/customer-assets"].get.responses[429]
        .description,
      "超过版本限流",
    );
    assert.equal(spec["x-shuduo-scope"], "LOCAL_TEST_ONLY");
    const operation=spec.paths["/api/v2/open/dapis/customer-assets"].get;
    const envelope=operation.responses[200].content['application/json'].schema;
    assert.deepEqual(envelope.properties.data.items.required,['client_id','total_assets']);
    const money=envelope.properties.data.items.properties.total_assets.oneOf;
    assert.equal(new RegExp(money[0].pattern).test('1800.00'),true);
    assert.equal(money[1].const,'******');
    assert.equal(envelope.properties.service.properties.versionId.const,detail.publishedVersion.id);
    assert.deepEqual(envelope.properties.pagination.required,['page','pageSize','total','totalPages']);
    assert.equal(operation.parameters.find(p=>p.name==='page_size').schema.maximum,100);
    const version2 = app.manager.createDapiVersion(service.id, {
      sourceReleaseRunId: app.releaseRun.id,
      fields: ["client_id", "holding_market_value"],
    });
    await app.manager.test(service.id, { clientId: "CLIENT-001" });
    app.manager.publish(service.id);
    let switched = app.manager.detail(service.id);
    assert.equal(switched.publishedVersion.id, version2.id);
    assert.equal(switched.versions.find((item) => item.versionNumber === 1).status, "RETIRED");
    const version1 = switched.versions.find((item) => item.versionNumber === 1);
    app.manager.activate(service.id, version1.id);
    switched = app.manager.detail(service.id);
    assert.equal(switched.publishedVersion.id, version1.id);
    assert.equal(switched.currentVersionId, version1.id);
  } finally {
    app.close();
  }
});

test("DAPI can snapshot a governed scheduled CPython release result", async () => {
  const app = setup();
  try {
    const pythonRun = app.store.create("release_run", PROJECT, {
        releaseId: "release-python-local",
        status: "SUCCEEDED",
        published: true,
        publicDeployed: false,
        schedulerTriggered: true,
        engine: "CPython",
        engineVersion: "3.12.14",
        codeExecuted: true,
        rows: getContext("holdings-t1").expected,
        validation: { passed: true },
      }),
      service = await publishedDapi(app.manager, pythonRun, {
        name: "Python客户资产查询",
        slug: "python-customer-assets",
        fields: ["client_id", "total_assets", "security_count"],
      }),
      detail = app.manager.detail(service.id),
      application = app.manager.createApplication({
        name: "Python结果验收应用",
        serviceIds: [service.id],
      }),
      response = await app.manager.invoke(
        "DAPI",
        "python-customer-assets",
        `Bearer ${application.token}`,
        { client_id: "CLIENT-001", page: 1, page_size: 10 },
      );
    assert.equal(detail.publishedVersion.sourceEngine, "CPython");
    assert.equal(detail.publishedVersion.sourceEngineVersion, "3.12.14");
    assert.equal(response.data.length, 1);
    assert.equal(response.data[0].total_assets, "1800.00");
    assert.equal(response.localTestOnly, true);
  } finally {
    app.close();
  }
});

test("application authorization never stores the raw token and DAPI logs real calls", async () => {
  let observeCall = false, admittedId;
  const app = setup({ executeDapi: (version, query) => {
    if (observeCall) {
      const pending = app.manager.listCalls(version.serviceId).find(call => call.outcome === "PENDING");
      assert.ok(pending);
      assert.equal(pending.finishedAt, undefined);
      assert.deepEqual(pending.parameters, {});
      admittedId = pending.id;
    }
    return app.businessStore.queryAssets(version.snapshotId, query, version.fields);
  } });
  try {
    const service = await publishedDapi(app.manager, app.releaseRun, {
        name: "客户持仓市值",
        slug: "holding-market-value",
        fields: ["client_id", "holding_market_value", "security_count"],
        rateLimitPerMinute: 2,
      }),
      issued = app.manager.createApplication({
        name: "财富顾问演示系统",
        serviceIds: [service.id],
      });
    assert.match(issued.token, /^sz_local_[A-Za-z0-9_-]{32}$/);
    assert.ok(
      !JSON.stringify(app.store.list("service_app", PROJECT)).includes(
        issued.token,
      ),
    );
    assert.equal(
      JSON.stringify(app.manager.listApplications()).includes("tokenHash"),
      false,
    );
    await assert.rejects(
      app.manager.invoke("DAPI", service.slug, "", {}),
      { status: 401 },
    );
    observeCall = true;
    const first = await app.manager.invoke(
      "DAPI",
      service.slug,
      `Bearer ${issued.token}`,
      { clientId: "CLIENT-001" },
    );
    assert.equal(first.callId, admittedId);
    assert.equal(app.store.get("service_call", admittedId, PROJECT).outcome, "SUCCEEDED");
    observeCall = false;
    assert.deepEqual(first.data, [
      {
        client_id: "CLIENT-001",
        holding_market_value: "1500.00",
        security_count: 2,
      },
    ]);
    assert.equal(first.service.version, 1);
    assert.equal(first.localTestOnly, true);
    await app.manager.invoke("DAPI", service.slug, `Bearer ${issued.token}`, {
      clientId: "CLIENT-002",
    });
    await assert.rejects(
      app.manager.invoke("DAPI", service.slug, `Bearer ${issued.token}`, {}),
      { status: 429, code: "RATE_LIMITED" },
    );
    const calls = app.manager.listCalls(service.id);
    assert.equal(calls.filter((item) => item.outcome === "SUCCEEDED").length, 2);
    assert.equal(calls.filter((item) => item.outcome === "RATE_LIMITED").length, 1);
    assert.ok(calls.every((item) => !JSON.stringify(item).includes(issued.token)));
    const revoked = app.manager.revokeApplication(issued.application.id);
    assert.equal(revoked.status, "REVOKED");
    await assert.rejects(
      app.manager.invoke("DAPI", service.slug, `Bearer ${issued.token}`, {}),
      { status: 401 },
    );
  } finally {
    app.close();
  }
});

test("unconfirmed application admission survives reopening and expires from the rate window", async t => {
  let now = Date.parse("2026-09-14T00:00:00Z"), actualQueries = 0;
  const fixture = setup({ now: () => now, persistAdmission: async () => { throw Error("synthetic state acknowledgement lost"); },
    executeDapi: (version, query) => {
      actualQueries++;
      return fixture.businessStore.queryAssets(version.snapshotId, query, version.fields);
    },
  });
  let originalOpen = true;
  t.after(() => {
    if (originalOpen) fixture.close();
    rmSync(fixture.root, { recursive: true, force: true });
  });
  const service = await publishedDapi(fixture.manager, fixture.releaseRun, {
    name: "虚构持仓确认", slug: "holding-admission", fields: ["client_id", "holding_market_value"], rateLimitPerMinute: 1,
  });
  const { token } = fixture.manager.createApplication({ name: "虚构调用端", serviceIds: [service.id] });
  const bearer = "Bearer " + token;
  const before = actualQueries;
  await assert.rejects(fixture.manager.invoke("DAPI", service.slug, bearer, {}),
    { status: 503, code: "SERVICE_CALL_ADMISSION_UNCONFIRMED" });
  assert.equal(actualQueries, before);
  const [unknown] = fixture.manager.listCalls(service.id);
  assert.equal(unknown.outcome, "PENDING");
  assert.equal(unknown.resultHash, undefined);
  assert.equal(unknown.parameters.clientId, undefined);
  fixture.close();
  originalOpen = false;

  const store = new MetadataStore(join(fixture.root, "platform.sqlite"));
  const businessStore = new BusinessQueryStore(join(fixture.root, "business.sqlite"));
  try {
    const manager = new DataServiceManager({ store, businessStore, project: PROJECT, now: () => now });
    await assert.rejects(manager.recheckCall(service.id, unknown.id), { code: "CONSUMPTION_RECEIPT_UNAVAILABLE" });
    await assert.rejects(manager.invoke("DAPI", service.slug, bearer, {}), { status: 429, code: "RATE_LIMITED" });
    now += 60_001;
    const result = await manager.invoke("DAPI", service.slug, bearer, { clientId: "CLIENT-001" });
    assert.deepEqual(result.data, [{ client_id: "CLIENT-001", holding_market_value: "1500.00" }]);
    assert.equal(result.service.versionId, service.publishedVersionId);
    assert.equal(manager.listCalls(service.id).length, 3);
    assert.equal(store.get("service_call", unknown.id, PROJECT).outcome, "PENDING");
    assert.equal(store.get("service_call", result.callId, PROJECT).outcome, "SUCCEEDED");
  } finally {
    businessStore.close();
    store.close();
  }
});

test("revocation during durable admission stops the scheduled lookup before it reads data", async t => {
  let applicationId;
  let actualReads = 0;
  const fixture = setup({
    persistAdmission: async () => { fixture.manager.revokeApplication(applicationId); },
    executeDapi: (version, query) => {
      actualReads++;
      return fixture.businessStore.queryAssets(version.snapshotId, query, version.fields);
    },
  });
  t.after(() => { fixture.close(); rmSync(fixture.root, { recursive: true, force: true }); });
  const service = await publishedDapi(fixture.manager, fixture.releaseRun, {
    name: "虚构授权查询", slug: "holding-revoked-admission", fields: ["client_id", "holding_market_value"],
  });
  const { application, token } = fixture.manager.createApplication({ name: "虚构调用端", serviceIds: [service.id] });
  applicationId = application.id;
  const before = actualReads;
  await assert.rejects(fixture.manager.invoke("DAPI", service.slug, "Bearer " + token, {}), { code: "TOKEN_INVALID" });
  assert.equal(actualReads, before);
  const [saved] = fixture.manager.listCalls(service.id);
  assert.equal(saved.outcome, "FAILED");
  assert.equal(saved.statusCode, 401);
  assert.equal(fixture.manager.listCalls(service.id).length, 1);
});

for(const type of ["DAPI","XAPI"])test(`an in-flight ${type} discards its result after the application grant changes`, async t => {
  const started=Promise.withResolvers(), complete=Promise.withResolvers();
  let now=Date.now(), wait=false;
  const fixture=setup({
    now:()=>now,
    executeDapi:async (version,query)=>{
      if(wait){started.resolve();await complete.promise;}
      return fixture.businessStore.queryAssets(version.snapshotId,query,version.fields);
    },
  });
  t.after(()=>{fixture.close();rmSync(fixture.root,{recursive:true,force:true});});
  const holdings=await publishedDapi(fixture.manager,fixture.releaseRun,{
    name:"虚构持仓",slug:"holdings-delayed",fields:["client_id","holding_market_value"],
  });
  let service=holdings;
  if(type==="XAPI"){
    const cash=await publishedDapi(fixture.manager,fixture.releaseRun,{
      name:"虚构现金",slug:"cash-delayed",fields:["client_id","available_cash"],
    });
    const draft=fixture.manager.createXapi({name:"虚构资产组合",slug:"portfolio-delayed",steps:[
      {alias:"holdings",dapiId:holdings.id},{alias:"cash",dapiId:cash.id},
    ]});
    assert.equal((await fixture.manager.test(draft.id)).test.status,"PASSED");
    service=fixture.manager.publish(draft.id).service;
  }
  const {application,token}=fixture.manager.createApplication({
    name:"虚构在途调用",serviceIds:[service.id],ttlSeconds:1,
  });
  wait=true;
  const pending=fixture.manager.invoke(type,service.slug,"Bearer "+token,{clientId:"CLIENT-001"});
  await started.promise;
  const [admitted]=fixture.manager.listCalls(service.id);
  assert.equal(admitted.outcome,"PENDING");
  if(type==="DAPI")fixture.manager.revokeApplication(application.id);
  else now=Date.parse(application.expiresAt);
  complete.resolve();
  const code=type==="DAPI"?"TOKEN_INVALID":"TOKEN_EXPIRED";
  await assert.rejects(pending,{status:401,code});
  const [settled]=fixture.manager.listCalls(service.id);
  assert.equal(settled.id,admitted.id);
  assert.equal(settled.outcome,"FAILED");
  assert.equal(settled.rowCount,0);
  assert.equal(settled.resultHash,undefined);
  assert.equal(fixture.manager.listCalls(service.id).length,1);
});

test("XAPI pins published DAPI versions and composes holdings with cash", async () => {
  const app = setup();
  try {
    const holdings = await publishedDapi(app.manager, app.releaseRun, {
        name: "持仓查询",
        slug: "holdings-view",
        fields: ["client_id", "holding_market_value", "security_count"],
      }),
      cash = await publishedDapi(app.manager, app.releaseRun, {
        name: "现金与总资产查询",
        slug: "cash-assets-view",
        fields: ["client_id", "available_cash", "total_assets"],
      }),
      xapi = app.manager.createXapi({
        name: "财富顾问客户资产组合查询",
        slug: "advisor-asset-overview",
        steps: [
          { alias: "positions", dapiId: holdings.id },
          { alias: "cash", dapiId: cash.id },
        ],
      }),
      testResult = await app.manager.test(xapi.id, {
        clientId: "CLIENT-001",
      });
    assert.deepEqual(testResult.response.data, [
      {
        client_id: "CLIENT-001",
        positions: {
          holding_market_value: "1500.00",
          security_count: 2,
        },
        cash: { available_cash: "300.00", total_assets: "1800.00" },
      },
    ]);
    const xapiVersion2 = app.manager.createXapiVersion(xapi.id, {
      rateLimitPerMinute: 25,
    });
    assert.equal(xapiVersion2.versionNumber, 2);
    assert.equal(xapiVersion2.steps.length, 2);
    assert.throws(()=>app.manager.createXapi({name:'错误版本提示',slug:'invalid-version-hint',steps:[
      {alias:'positions',dapiId:holdings.id,dapiVersionId:'unreviewed-other-version'},
      {alias:'cash',dapiId:cash.id},
    ]}),{code:'STALE_SERVICE_VERSION'});
    await app.manager.test(xapi.id, { clientId: "CLIENT-001" });
    const published = app.manager.publish(xapi.id).service,
      issued = app.manager.createApplication({
        name: "证券财富分析门户",
        serviceIds: [published.id],
      }),
      response = await app.manager.invoke(
        "XAPI",
        published.slug,
        `Bearer ${issued.token}`,
        { clientId: "CLIENT-002" },
      );
    assert.equal(response.data[0].positions.holding_market_value, "750.00");
    assert.equal(response.data[0].cash.total_assets, "950.00");
    const specification=app.manager.openApi(published.id);
    const schema=specification.paths['/api/v2/open/xapis/'+published.slug].get.responses[200].content['application/json'].schema;
    const row=schema.properties.data.items.properties;
    assert.deepEqual(Object.keys(row).sort(),Object.keys(response.data[0]).sort());
    assert.deepEqual(Object.keys(row.cash.properties).sort(),Object.keys(response.data[0].cash).sort());
    assert.deepEqual(Object.keys(row.positions.properties).sort(),Object.keys(response.data[0].positions).sort());
    assert.equal(row.positions.properties.security_count.oneOf[0].type,'integer');
    assert.equal(schema.properties.service.properties.versionId.const,response.service.versionId);
    assert.deepEqual(schema.properties.service.properties.steps.prefixItems.map(item=>item.properties.dapiVersionId.const),
      response.service.steps.map(step=>step.dapiVersionId));
    assert.equal(response.service.type, "XAPI");
    assert.equal(response.service.version, 2);
    assert.equal(app.manager.listCalls(published.id)[0].outcome, "SUCCEEDED");
  } finally {
    app.close();
  }
});

test("authorization scope and execution timeout fail closed with audit logs", async () => {
  const app = setup();
  try {
    const allowed = await publishedDapi(app.manager, app.releaseRun, {
      name: "允许的服务",
      slug: "allowed-service",
      timeoutMs: 100,
      }),
      denied = await publishedDapi(app.manager, app.releaseRun, {
        name: "未授权服务",
        slug: "denied-service",
      }),
      issued = app.manager.createApplication({
        name: "最小权限调用方",
        serviceIds: [allowed.id],
      });
    await assert.rejects(
      app.manager.invoke("DAPI", denied.slug, `Bearer ${issued.token}`, {}),
      { status: 403 },
    );
    app.manager.executeDapi = () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ rows: [], pagination: {} }), 150),
      );
    await assert.rejects(
      app.manager.invoke("DAPI", allowed.slug, `Bearer ${issued.token}`, {}),
      { status: 504, code: "SERVICE_TIMEOUT" },
    );
    assert.equal(
      app.manager.listCalls(allowed.id).find((item) => item.outcome === "TIMED_OUT")
        .statusCode,
      504,
    );
  } finally {
    app.close();
  }
});

test("DAPI creation rejects simulated, untriggered or unverified runs", () => {
  const app = setup();
  try {
    for (const patch of [
      { published: false },
      { schedulerTriggered: false },
      { engine: "SIMULATED" },
      { engine: "CPython", engineVersion: "3.12.14", codeExecuted: false },
      { validation: { passed: false } },
    ]) {
      const run = app.store.create("release_run", PROJECT, {
        ...app.releaseRun,
        ...patch,
      });
      assert.throws(
        () =>
          app.manager.createDapi({
            name: "不可发布服务",
            slug: `invalid-${run.id.slice(0, 8)}`,
            sourceReleaseRunId: run.id,
          }),
        { status: 409, code: "INVALID_RELEASE_RUN" },
      );
    }
  } finally {
    app.close();
  }
});

test("service hashes are stable across object key order", () => {
  assert.equal(serviceHash({ a: 1, b: 2 }), serviceHash({ b: 2, a: 1 }));
});

test("data-service model adapter sends only governed resource summaries", async () => {
  let request;
  const generated = await generateDataServicePlan(
    {
      message: "创建持仓DAPI",
      services: [],
      releaseRuns: [{ id: "run-demo", releaseId: "release-demo", rows: [{ secret: "not-sent" }] }],
    },
    { DASHSCOPE_API_KEY: "TEST_ONLY" },
    async (url, options) => {
      request = { url, options };
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  serviceType: "DAPI",
                  name: "客户持仓查询",
                  slug: "agent-holdings",
                  sourceReleaseRunId: "run-demo",
                  fields: ["client_id", "holding_market_value"],
                  timeoutMs: 1500,
                  rateLimitPerMinute: 60,
                  explanation: "绑定真实发布批次",
                }),
              },
            },
          ],
          usage: { total_tokens: 120 },
        }),
      );
    },
  );
  const payload = JSON.parse(request.options.body),
    prompt = payload.messages[1].content;
  assert.equal(request.options.headers.Authorization, "Bearer TEST_ONLY");
  assert.equal(request.options.redirect, "error");
  assert.equal(prompt.includes("not-sent"), false);
  assert.equal(generated.plan.slug, "agent-holdings");
  assert.equal(generated.explanation, "绑定真实发布批次");
  assert.equal("explanation" in generated.plan, false);
});

test("relative application lifetimes respect issuer bounds and stop at the expiry instant", async () => {
  const start = Date.now();
  let now = start;
  const app = setup({ now: () => now });
  try {
    const service = await publishedDapi(app.manager, app.releaseRun, {
      name: "短期持仓查询", slug: "expiring-assets", fields: ["client_id", "total_assets"],
    });
    const grant = {name: "短期读取应用", serviceIds: [service.id]};
    for (const ttlSeconds of [null, "300", 0, -3, 0.5, 3601, Infinity]) {
      assert.throws(() => app.manager.createApplication({...grant, ttlSeconds}), {code: "APPLICATION_TTL_INVALID"});
    }
    assert.equal(app.manager.listApplications().length, 0);
    const expiry = offset => new Date(start + offset).toISOString();
    assert.throws(() => app.manager.createApplication({...grant, ttlSeconds: 60}, {expiresAt: expiry(-1)}), {code:"APPLICATION_EXPIRY_INVALID"});
    assert.equal(app.manager.createApplication(grant).application.expiresAt, undefined);
    assert.equal(app.manager.createApplication({...grant, ttlSeconds: 3600}).application.expiresAt, expiry(3600000));
    assert.equal(app.manager.createApplication({...grant, ttlSeconds: 300}, {expiresAt: expiry(60000)}).application.expiresAt, expiry(60000));
    const issued = app.manager.createApplication({...grant, ttlSeconds: 1}, {expiresAt: expiry(10000)});
    assert.equal(issued.application.expiresAt, expiry(1000));
    const invoke = () => app.manager.invoke("DAPI", service.slug, "Bearer " + issued.token, {});
    now = start + 999;
    assert.ok((await invoke()).data.length > 0);
    now = start + 1000;
    await assert.rejects(invoke(), {code: "TOKEN_EXPIRED", status: 401});
    assert.equal(app.manager.application(issued.application.id).status, "EXPIRED");
    assert.equal(app.manager.revokeApplication(issued.application.id).status, "REVOKED");
    await assert.rejects(invoke(), {code: "TOKEN_INVALID", status: 401});
  } finally {
    app.close();
  }
});
