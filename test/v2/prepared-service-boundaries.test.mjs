import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BusinessQueryStore, DataServiceManager } from "../../src/v2/data-services.mjs";
import { MemorySnapshotBackend, ReplicatedMetadataStore } from "../../src/v2/metadata-replica.mjs";
import { persistedWriteRecords } from "../../src/v2/rollback-write-records.mjs";
import { seedPreparedService } from "./fixtures/prepared-service-race.mjs";

async function fixture(t, afterCommit = () => {}) {
  const project = "prep-boundary-" + randomUUID();
  const memory = new MemorySnapshotBackend(), businessStore = new BusinessQueryStore(":memory:");
  const backend = {
    load: key => memory.load(key),
    compareAndSwap: async (key,expected,payload) => {
      const revision = await memory.compareAndSwap(key,expected,payload);
      const row = payload.documents.find(d => d.kind === "data_service_test");
      if (row) afterCommit(JSON.parse(row.data));
      return revision;
    },
  };
  const stores = [];
  t.after(async () => {
    for (const store of stores) {
      await store.refresh({discardPending:true});
      await store.closeReplicated();
    }
    businessStore.close();
  });
  async function connect() {
    const store = await ReplicatedMetadataStore.open({backend,project,autoFlush:false});
    stores.push(store);
    // Outside the cloud coordinator, the service must still commit through the replica itself.
    const manager = new DataServiceManager({store,businessStore,project,
      releaseRunFor:id => store.get("release_run",id,project)});
    return {store,manager};
  }
  const {store,manager} = await connect();
  const {service,binding} = seedPreparedService(manager,store,project);
  await store.flush();
  const query = businessStore.queryAssets.bind(businessStore);
  let queries = 0;
  businessStore.queryAssets = (...args) => { ++queries; return query(...args); };
  return {project,store,manager,connect,service,binding,queries:() => queries};
}

for (const [phase,expectedQueries] of [["at admission",0],["during the query",1]]) {
  test("a preparation that loses its scope " + phase + " settles without leaving a writer",async t => {
    const f = await fixture(t);
    const assertScope = () => {
      if (f.queries() === expectedQueries)
        throw Object.assign(new Error("synthetic scope change"),{code:"SERVICE_PREPARATION_CHANGED"});
    };
    await assert.rejects(f.manager.testPrepared(f.service.id,f.binding,assertScope),{code:"SERVICE_PREPARATION_CHANGED"});
    const {store,manager} = await f.connect(), [receipt] = store.list("data_service_test",f.project);
    assert.equal(receipt.status,"FAILED");
    assert.equal(persistedWriteRecords({store,project:f.project,now:Date.now()}).pending.serviceTests,0);
    await assert.rejects(manager.testPrepared(f.service.id,f.binding,() => {}),{code:"SERVICE_PREPARATION_TEST_FAILED"});
    assert.throws(() => manager.publishPrepared(f.service.id,f.binding,receipt.id),{code:"SERVICE_PREPARATION_TEST_UNCONFIRMED"});
    assert.equal(f.queries(),expectedQueries);
  });
}

for (const status of ["RUNNING","PASSED"]) {
  test("loss of the " + status + " CAS acknowledgement reconciles the original claim",async t => {
    let injected = false;
    const f = await fixture(t, receipt => {
      if (!injected && receipt.status === status) {
        injected = true;
        throw Object.assign(new Error("synthetic connection closed after commit"),{code:"CAS_REPLY_LOST"});
      }
    });
    const assertCurrent = () => {};
    await assert.rejects(f.manager.testPrepared(f.service.id,f.binding,assertCurrent),{code:"CAS_REPLY_LOST"});
    const {store,manager} = await f.connect();
    const [original] = store.list("data_service_test",f.project);
    assert.equal(original.status,status);
    if (status === "RUNNING") {
      await assert.rejects(manager.testPrepared(f.service.id,f.binding,assertCurrent),{code:"SERVICE_PREPARATION_TEST_UNCONFIRMED"});
      assert.equal(f.queries(),0);
    } else {
      const replay = await manager.testPrepared(f.service.id,f.binding,assertCurrent);
      assert.equal(replay.replayed,true);
      assert.equal(replay.test.id,original.id);
      assert.equal(f.queries(),1);
    }
    assert.equal(store.list("data_service_test",f.project).length,1);
  });
}

test("a failed frozen publication restores all version pointers and can publish its original test after restart",async t => {
  const f = await fixture(t);
  const first = await f.manager.testPrepared(f.service.id,f.binding,() => {});
  f.manager.publishPrepared(f.service.id,f.binding,first.test.id);
  f.manager.createDapiVersion(f.service.id,{sourceReleaseRunId:f.binding.sourceReleaseRunId});
  const draft = f.manager.detail(f.service.id), current = draft.currentVersion;
  const binding = {...f.binding,versionId:current.id,configHash:current.configHash};
  const prepared = await f.manager.testPrepared(f.service.id,binding,() => {});
  const update = f.store.update.bind(f.store);
  let versionWrites = 0;
  f.store.update = (...args) => {
    if (args[0] === "data_service_version" && ++versionWrites === 2) throw Error("synthetic interrupted publish");
    return update(...args);
  };
  assert.throws(() => f.manager.publishPrepared(f.service.id,binding,prepared.test.id),/synthetic interrupted publish/);
  assert.equal(versionWrites,2);
  await f.store.flush();
  const {store,manager} = await f.connect();
  const restored = manager.detail(f.service.id);
  assert.equal(restored.publishedVersionId,first.test.versionId);
  assert.equal(restored.publishedVersion.status,"PUBLISHED");
  assert.equal(restored.currentVersion.id,current.id);
  assert.equal(restored.currentVersion.status,"DRAFT");
  const result = manager.publishPrepared(f.service.id,binding,prepared.test.id);
  assert.equal(result.version.testId,prepared.test.id);
  assert.equal(result.service.publishedVersionId,current.id);
  assert.equal(manager.detail(f.service.id).versions.find(v => v.id === first.test.versionId).status,"RETIRED");
  assert.equal(store.list("data_service_test",f.project).length,2);
  assert.equal(f.queries(),2);
});

test("a stored preparation receipt cannot exceed the frozen query page size",async t => {
  const f = await fixture(t);
  const {test:receipt} = await f.manager.testPrepared(f.service.id,f.binding,() => {});
  f.store.update("data_service_test",receipt.id,f.project,{rowCount:receipt.parameters.pageSize+1});
  await assert.rejects(f.manager.testPrepared(f.service.id,f.binding,() => {}),{code:"SERVICE_PREPARATION_TEST_UNCONFIRMED"});
  assert.throws(() => f.manager.publishPrepared(f.service.id,f.binding,receipt.id),{code:"SERVICE_PREPARATION_TEST_UNCONFIRMED"});
  assert.equal(f.manager.detail(f.service.id).status,"DRAFT");
  assert.equal(f.queries(),1);
});
