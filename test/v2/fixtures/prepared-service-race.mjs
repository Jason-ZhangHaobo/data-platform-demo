import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getContext } from "../../../src/v2/context.mjs";
import { BusinessQueryStore, DataServiceManager } from "../../../src/v2/data-services.mjs";
import { ReplicatedMetadataStore } from "../../../src/v2/metadata-replica.mjs";
import { persistedWriteRecords } from "../../../src/v2/rollback-write-records.mjs";

export function seedPreparedService(manager,store,project) {
  const run = store.create("release_run",project,{
    releaseId:randomUUID(),status:"SUCCEEDED",published:true,publicDeployed:false,schedulerTriggered:true,
    engine:"Apache Spark",engineVersion:"3.5.7",mainSqlExecuted:true,testSqlValidation:{passed:true},
    validation:{passed:true},rows:getContext("holdings-t1").expected,
  });
  const service = manager.createDapi({
    name:"合成持仓查询",slug:"synthetic-holdings",fields:["client_id","total_assets"],sourceReleaseRunId:run.id,
  });
  const version = manager.detail(service.id).currentVersion;
  const binding = {
    serviceId:service.id,versionId:version.id,configHash:version.configHash,sourceReleaseRunId:run.id,
    owner:randomUUID(),pilotId:"b".repeat(64),startsAt:"2026-01-01T00:00:00.000Z",
    expiresAt:"2026-01-01T01:00:00.000Z",taskId:randomUUID(),packageDigest:"a".repeat(64),
  };
  return {service,binding};
}

// The backend belongs to the test harness (in particular its MySQL connection pool).
export async function runPreparedServiceRace({backend, project = `prep-test-${randomUUID()}`}) {
  const shared = {
    load: key => backend.load(key),
    compareAndSwap: (...args) => backend.compareAndSwap(...args),
  };
  const open = () => ReplicatedMetadataStore.open({backend:shared,project,autoFlush:false});
  const seed = await open();
  const businessStore = new BusinessQueryStore(":memory:");
  const stores = [seed];
  const makeManager = (store, options = {}) => new DataServiceManager({
    store, project, businessStore, releaseRunFor: id => store.get("release_run",id,project),
    persistAdmission: () => store.flush(), ...options,
  });
  const admitted = Promise.withResolvers(), proceed = Promise.withResolvers();
  let running;
  try {
    assert.equal(seed.remoteVersion,0,"Use an empty project in the isolated test database");
    const {service,binding} = seedPreparedService(makeManager(seed),seed,project);
    await seed.flush();
    const first = await open(), second = await open();
    stores.push(first,second);
    let queries = 0, admissions = 0;
    const originalQuery = businessStore.queryAssets.bind(businessStore);
    businessStore.queryAssets = (...args) => { ++queries; return originalQuery(...args); };
    const owner = makeManager(first,{
      persistAdmission: async () => {
        await first.flush();
        if (++admissions === 1) {
          admitted.resolve();
          await proceed.promise;
        }
      },
    });
    const other = makeManager(second), assertCurrent = () => {};
    running = owner.testPrepared(service.id,binding,assertCurrent);
    await Promise.race([admitted.promise,running]);
    await assert.rejects(other.testPrepared(service.id,binding,assertCurrent),{code:"CLOUD_METADATA_CONFLICT"});
    await second.refresh({discardPending:true});
    const pending = second.list("data_service_test",project);
    assert.equal(pending.length,1);
    assert.equal(pending[0].status,"RUNNING");
    const writes = () => persistedWriteRecords({store:second,project,now:Date.now()});
    assert.equal(writes().pending.serviceTests,1);
    await assert.rejects(other.testPrepared(service.id,binding,assertCurrent),{code:"SERVICE_PREPARATION_TEST_UNCONFIRMED"});
    assert.equal(queries,0);
    proceed.resolve();
    const complete = await running;
    await second.refresh();
    const replay = await other.testPrepared(service.id,binding,assertCurrent);
    assert.equal(queries,1);
    assert.equal(complete.test.id,pending[0].id);
    assert.equal(complete.test.status,"PASSED");
    assert.equal(complete.test.rowCount,getContext("holdings-t1").expected.length);
    assert.deepEqual(replay,{test:complete.test,replayed:true});
    assert.equal(second.list("data_service_test",project).length,1);
    assert.equal(writes().pending.serviceTests,0);
    return {queries,receipts:1,staleReservationRejected:true,pendingReplayBlocked:true,exactReceiptReplayed:true};
  } finally {
    proceed.resolve();
    await running?.catch(() => undefined);
    for (const store of stores) {
      if (store.lastFlushError) await store.refresh({discardPending:true});
      await store.closeReplicated();
    }
    businessStore.close();
  }
}
