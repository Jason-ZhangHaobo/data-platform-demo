import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, isAbsolute, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {parseArgs} from "node:util";
import {getContext, referenceSql, validationFamilyForContext} from "../src/v2/context.mjs";
import {sha256, validateDeliveryPackage, validationMatchesFamily} from "../src/v2/delivery.mjs";
import {createV2Server} from "../src/v2/server.mjs";
import {runSpark, runtimeConfig} from "../src/v2/spark.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const context = getContext("cash-change");
const family = validationFamilyForContext(context.id);
const requirement = "按顾问范围和交易日核算客户持仓市值、可用现金、总资产及去重证券数。现金只累计一次。";
const correctedSql = referenceSql.trim();
const incorrectSql = correctedSql.replace("+ COALESCE(b.available_cash, 0) AS DECIMAL(18,2)", "AS DECIMAL(18,2)");
const expectedRows = [
  {client_id:"CLIENT-001",holding_market_value:"1500.00",available_cash:"800.00",total_assets:"2300.00",security_count:2},
  {client_id:"CLIENT-002",holding_market_value:"750.00",available_cash:"200.00",total_assets:"950.00",security_count:1},
];
const terminal = new Set(["SUCCEEDED", "FAILED", "VALIDATION_FAILED", "CANCELLED", "TIMED_OUT"]);
const elapsed = start => Math.round(performance.now() - start);

async function comparePath(path) {
  const directory = await mkdtemp(resolve(tmpdir(), "shuduo-developer-comparison-"));
  const actions = [];
  const engineRuns = [];
  const modelAttempts = [];
  const runtime = {...runtimeConfig(process.env, repository), artifactRoot:directory, retainArtifacts:false};
  let app;
  try {
    assert.ok(runtime.available, "Prepare the local Spark runtime first");
    const generator = async input => {
      assert.equal(path, "AGENT_FIXTURE", "Manual flow must never invoke a model");
      assert.equal(input.context.id, context.id);
      assert.equal(input.message, requirement);
      const repair = modelAttempts.length === 1;
      assert.equal(Boolean(input.error), repair);
      assert.equal(input.currentSql, incorrectSql);
      const sql = repair ? correctedSql : incorrectSql;
      modelAttempts.push({repair, sqlDigest:sha256(sql)});
      return {sql,model:"LOCAL_COMPARISON_FIXTURE",usage:{total_tokens:20},explanation:"固定本机对照模型响应"};
    };
    const runner = async input => {
      const start = performance.now();
      const result = await runSpark(input,runtime);
      engineRuns.push({sqlDigest:sha256(input.sql),kind:input.testSql ? "REHEARSAL" : "DEVELOPMENT",
        elapsedMs:elapsed(start),status:result.status,engineVersion:result.engineVersion});
      return result;
    };
    app = createV2Server({root:directory, env:{V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:"DISABLED"},
      runner, generator});
    const server = app.server;
    await new Promise((ready,reject)=>server.listen(0,"127.0.0.1",ready).once("error",reject));
    const base = "http://127.0.0.1:" + server.address().port + "/api/v2";
    const request = async (route, body, action) => {
      const response = await fetch(base+route, {method:body===undefined?"GET":"POST",signal:AbortSignal.timeout(10000),
        headers:{"Content-Type":"application/json","Idempotency-Key":randomUUID(),"X-Shuduo-Client":"cli"},
        ...(body!==undefined && {body:JSON.stringify(body)})});
      const value = await response.json();
      assert.ok(response.ok, `HTTP ${response.status}: ${value.code ?? value.message ?? route}`);
      if (action) actions.push(action);
      return value;
    };
    const finish = async route => {
      const expiry=performance.now()+180000;
      do {
        const value=await request(route);
        if (terminal.has(value.status)) return value;
        await delay(100);
      } while(performance.now()<expiry);
      throw Error("Local workflow evidence timed out");
    };
    const start = performance.now();
    let finalRun, bundle, rehearsal, firstCorrectMs, initialFailure, correctionCount;
    if (path === "MANUAL") {
      const submit = async (sql, repair) => {
        const revision = await request("/revisions",{contextId:context.id,sql},repair?"SAVE_CORRECTION":"SAVE_INITIAL_SQL");
        const execution = await request("/runs",{revisionId:revision.id},repair?"RUN_CORRECTION":"RUN_INITIAL_SQL");
        return finish("/runs/"+execution.id);
      };
      initialFailure = await submit(incorrectSql,false);
      assert.equal(initialFailure.status,"VALIDATION_FAILED");
      finalRun = await submit(correctedSql,true);
      firstCorrectMs=elapsed(start);
      correctionCount=1;
      bundle = await request("/delivery/packages",{name:"现金变更对照",sourceRunId:finalRun.id},"PREPARE_PACKAGE");
      const draft = await request("/delivery/packages/"+bundle.id+"/verify",
        {scheduledFor:"2026-09-11T09:00:00+08:00"},"START_REHEARSAL");
      rehearsal = await finish("/delivery/verifications/"+draft.id);
    } else {
      const draft = await request("/agent/tasks",{contextId:context.id,language:"SPARK_SQL",message:requirement,
        sql:incorrectSql},"SUBMIT_REQUIREMENT");
      const completed = await finish("/agent/tasks/"+draft.id);
      assert.equal(completed.status,"SUCCEEDED",completed.error);
      assert.deepEqual(completed.attempts.map(attempt=>attempt.status),["VALIDATION_FAILED","SUCCEEDED"]);
      correctionCount=completed.attempts.length-1;
      firstCorrectMs=elapsed(start);
      initialFailure = await request("/runs/"+completed.attempts[0].runId);
      finalRun = await request("/runs/"+completed.attempts.at(-1).runId);
      const delivery = await request("/agent/tasks/"+draft.id+"/prepare-delivery",{},"PREPARE_AND_REHEARSE");
      const prepared = await finish("/agent/deliveries/"+delivery.id);
      assert.equal(prepared.status,"SUCCEEDED",prepared.error);
      bundle = await request("/delivery/packages/"+prepared.packageId);
      rehearsal = await request("/delivery/verifications/"+prepared.verificationId);
    }
    assert.equal(initialFailure.status,"VALIDATION_FAILED");
    assert.ok(initialFailure.validation.issues.some(issue=>issue.includes("total_assets")));
    assert.equal(finalRun.status,"SUCCEEDED");
    assert.equal(finalRun.engineVersion,"3.5.9");
    assert.equal(finalRun.mainSqlExecuted,true);
    assert.deepEqual(finalRun.rows,expectedRows);
    assert.ok(validationMatchesFamily(finalRun.validation,family));
    const plan = validateDeliveryPackage(bundle,bundle.digest);
    assert.equal(plan.source.runId,finalRun.id);
    assert.equal(plan.source.revisionId,finalRun.revisionId);
    assert.equal(plan.source.sqlHash,finalRun.revisionHash);
    assert.equal(plan.fixtures.context.id,context.id);
    assert.equal(sha256(bundle.files["main.sql"]),finalRun.revisionHash);
    assert.equal(rehearsal.packageDigest,bundle.digest);
    assert.equal(rehearsal.status,"SUCCEEDED",rehearsal.error);
    assert.equal(rehearsal.engineVersion,"3.5.9");
    assert.equal(rehearsal.testSqlValidation?.passed,true);
    assert.deepEqual(rehearsal.rows,expectedRows);
    assert.ok(validationMatchesFamily(rehearsal.validation,family));
    assert.deepEqual(engineRuns.map(({kind,status})=>[kind,status]),
      [["DEVELOPMENT","VALIDATION_FAILED"],["DEVELOPMENT","SUCCEEDED"],["REHEARSAL","SUCCEEDED"]]);
    assert.equal(modelAttempts.length,path==="MANUAL"?0:2);
    return {path,firstCorrectMs,rehearsalReadyMs:elapsed(start),actions,correctionCount,
      approvals:0,modelAttempts,engineRuns,packageFiles:Object.keys(bundle.files).length,
      source:{contextId:context.id,contractId:family.id,inputDigest:sha256(JSON.stringify(plan.fixtures)),
        rowsDigest:sha256(JSON.stringify(finalRun.rows)),sqlDigest:plan.source.sqlHash,
        testSqlDigest:sha256(bundle.files["tests.sql"])}, assertions:family.contextIds.length};
  } finally {
    if (app?.server.listening) {
      app.server.closeAllConnections();
      await new Promise(done=>app.server.close(done));
    }
    await rm(directory,{recursive:true,force:true});
  }
}

const {values} = parseArgs({options:{out:{type:"string"}}});
assert.ok(isAbsolute(values.out ?? ""), "Provide an absolute --out report path");
assert.notEqual(incorrectSql,correctedSql);
const manual=await comparePath("MANUAL");
const agent=await comparePath("AGENT_FIXTURE");
assert.deepEqual(manual.source,agent.source);
const report={protocol:"shuduo-developer-workflow-comparison/v1",scope:"LOCAL_SPARK_WITH_MODEL_FIXTURE",
  recordedAt:new Date().toISOString(),requirement,formalE2ECasesAdded:0,realModelCalls:0,
  actionDefinition:"Explicit workflow mutations issued by the scripted operator; polling, reading, and human authoring time excluded.",
  manual,agent};
await writeFile(values.out,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
console.log(JSON.stringify({scope:report.scope,paths:[manual,agent].map(({path,firstCorrectMs,rehearsalReadyMs,actions,correctionCount})=>
  ({path,firstCorrectMs,rehearsalReadyMs,operatorActions:actions.length,correctionCount}))}));
