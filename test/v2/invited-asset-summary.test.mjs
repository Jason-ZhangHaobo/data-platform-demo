import test from "node:test";
import assert from "node:assert/strict";
import { MetadataStore } from "../../src/v2/store.mjs";
import { invitedTaskContext } from "../../src/v2/invited-task-context.mjs";
import { formatCents, observedAssetRows, sumAssetRows } from "../../src/v2/derived-amounts.mjs";
import { distributionContextIds } from "../../src/v2/output-contracts.mjs";
import { fundContextId } from "../../src/v2/fund-contexts.mjs";
import { seedContextDerivation } from "./fixtures/agent-context-derivation.mjs";

function fixture(t, contextId = "holdings-t1") {
  const project = "synthetic-project", actorId = "synthetic-owner", store = new MetadataStore(":memory:");
  t.after(() => store.close());
  const {task,run,revision,family} = seedContextDerivation(store,project,{contextId,actorId});
  store.update("agent",task.id,project,{executionMode:"DURABLE_SQL_AGENT_V1",message:"核对登记结果",stage:"SUCCEEDED"});
  const storedRun = store.update("run",run.id,project,{mode:"DURABLE_REMOTE_SUBMISSION",isolation:"FUNCTION_PROCESS",
    stage:"COMPLETED",remoteSubmission:{prepared:{job:{jobId:run.id,projectId:project}}}});
  const view = (overrides = {}) => invitedTaskContext({store,project,actorId,taskId:task.id,includeAssetSummary:true,...overrides});
  return {project,actorId,store,task,run:storedRun,revision,family,view};
}

test("the legacy task context omits the asset summary unless explicitly requested", t => {
  const f = fixture(t);
  const input = {store:f.store,project:f.project,actorId:f.actorId,taskId:f.task.id};
  const original = invitedTaskContext(input);
  assert.equal(Object.hasOwn(original.run,"assetSummary"),false);
  assert.deepEqual(invitedTaskContext({...input,includeAssetSummary:"true"}),original);
  const {assetSummary,...originalRun} = f.view().run;
  assert.equal(assetSummary.totalAssets,"2750.00");
  assert.deepEqual(originalRun,original.run);
});

for (const [contextId,scope,customerCount,holdingMarketValue,availableCash,totalAssets] of [
  ["holdings-t1","ALL_HOLDINGS_AND_AVAILABLE_CASH",2,"2250.00","500.00","2750.00"],
  ["cash-change","ALL_HOLDINGS_AND_AVAILABLE_CASH",2,"2250.00","1000.00","3250.00"],
  ["cash-only-client","ALL_HOLDINGS_AND_AVAILABLE_CASH",3,"2250.00","600.00","2850.00"],
  ["stock-cash-t1","STOCK_HOLDINGS_AND_AVAILABLE_CASH",2,"1750.00","500.00","2250.00"],
  ["stock-cash-cash-change","STOCK_HOLDINGS_AND_AVAILABLE_CASH",2,"1750.00","1000.00","2750.00"],
]) test("the approved SQL run exposes only measured aggregate amounts for " + contextId,t => {
  const f = fixture(t,contextId), receipt = f.view();
  assert.equal(receipt.run.validation.state,"PASSED");
  assert.deepEqual(receipt.run.assetSummary,{
    protocol:"shuduo-invited-asset-summary/v1",taskId:f.task.id,revisionId:f.revision.id,revisionHash:f.revision.hash,
    runId:f.run.id,contextId,validationContractId:f.family.id,businessDate:"2026-09-10",scope,
    customerCount,holdingMarketValue,availableCash,totalAssets,
  });
  assert.doesNotMatch(JSON.stringify(receipt.run.assetSummary),/CLIENT-|client_id|rows|submittedBy|advisorId/);
  assert.throws(() => f.view({actorId:"another-owner"}),{status:404});
  assert.throws(() => f.view({project:"another-project"}),{status:404});
});

for (const [label,change] of [
  ["altered cash while saved assertions still pass",r=>({rows:r.rows.map((v,i)=>i?v:{...v,available_cash:"310.00",total_assets:"1810.00"})})],
  ["truncated customer set",r=>({rows:r.rows.slice(1)})],
  ["declared truncation",()=>({rowsTruncated:true})],
  ["contradictory total count",()=>({rowCount:3})],
  ["duplicate client",r=>({rows:[r.rows[0],r.rows[0]]})],
  ["additional raw result column",r=>({rows:r.rows.map(v=>({...v,privateColumn:"synthetic name"}))})],
  ["missing run rows",()=>({rows:undefined})],
  ["another worker project",r=>({remoteSubmission:{prepared:{job:{jobId:r.id,projectId:"unrelated-project"}}}})],
  ["another actor",()=>({submittedBy:"unrelated-owner"})],
  ["another business day",()=>({businessDate:"2026-09-11"})],
  ["failed Spark run",()=>({status:"FAILED"})],
  ["test double",()=>({testDouble:true})],
  ["unknown result",()=>({resultUnknown:true})],
  ["selected assertion failed",r=>({validation:{...r.validation,selectedPassed:false}})],
  ["malformed selected assertion",r=>({validation:{...r.validation,selectedPassed:"true"}})],
  ["contradictory per-case comparison",r=>({validation:{...r.validation,regressions:r.validation.regressions.map((v,i)=>i?v:
    {...v,comparison:{schema:"shuduo-result-comparison/v1",mismatches:[],truncated:true,totalMismatches:1}})}})],
  ["different contract",()=>({validationContractId:"other-contract"})],
  ["other code hash",()=>({revisionHash:"f".repeat(64)})],
]) test("asset totals are withheld for " + label,t => {
  const f = fixture(t);
  f.store.update("run",f.run.id,f.project,change(f.run));
  assert.equal(f.view().run?.assetSummary,undefined);
});

for (const contextId of [fundContextId,distributionContextIds[0]]) {
  test("the customer asset summary excludes the registered out-of-scope grain " + contextId,t => {
    const f = fixture(t,contextId);
    assert.equal(f.view().run?.assetSummary,undefined);
  });
}

test("summing observed rows preserves cents above the safe Number range",() => {
  const amounts = (client_id,holding_market_value,available_cash,total_assets) =>
    ({client_id,holding_market_value,available_cash,total_assets,security_count:1});
  const rows = observedAssetRows([
    amounts("A","9007199254740993.19","0.01","9007199254740993.20"),
    amounts("B","0.11","-0.01","0.10"),
  ]);
  const sum = sumAssetRows(rows);
  assert.equal(formatCents(sum.holding_market_value),"9007199254740993.30");
  assert.equal(formatCents(sum.available_cash),"0.00");
  assert.equal(formatCents(sum.total_assets),"9007199254740993.30");
});
