import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {existsSync} from "node:fs";
import {mkdtemp, rename, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, isAbsolute, join, resolve} from "node:path";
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
const terminal = new Set(["SUCCEEDED", "FAILED", "VALIDATION_FAILED", "CANCELLED", "TIMED_OUT",
  "INTERRUPTED", "CLARIFICATION_REQUIRED", "AWAITING_CLARIFICATION"]);
const elapsed = start => Math.round(performance.now() - start);

function loopbackModel(env) {
  let url;
  try { url = new URL(env.V2_MODEL_BASE_URL); }
  catch { throw Error("A local HTTPS model endpoint is required"); }
  assert.ok(url.protocol === "https:" && ["127.0.0.1", "[::1]"].includes(url.hostname) && url.port &&
    ["/v1", "/v1/"].includes(url.pathname) && !url.username && !url.password && !url.search && !url.hash,
  "The live model must use an explicit HTTPS loopback port and /v1");
  assert.ok(typeof env.V2_MODEL === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(env.V2_MODEL),
    "Set the local model name");
  assert.ok(env.DASHSCOPE_API_KEY, "Set the local model credentials");
  return {endpoint:url.origin+"/v1/chat/completions",env:{V2_MODEL_BASE_URL:url.origin+"/v1",V2_MODEL:env.V2_MODEL,
    DASHSCOPE_API_KEY:env.DASHSCOPE_API_KEY,V2_SQL_MODEL_USE_JSON_SCHEMA:"true",V2_MODEL_OUTPUT_LIMIT:"1900",
    V2_MODEL_TOKEN_BUDGET:"32000",V2_SQL_MODEL_TIMEOUT_MS:"120000"}};
}

async function comparePath(path, liveModel, evidenceRoot) {
  const directory = await mkdtemp(resolve(evidenceRoot ?? tmpdir(), "shuduo-developer-comparison-"));
  const operatorEvents = [];
  let phase = "DEVELOPMENT", startedAt;
  const actions = [];
  const engineRuns = [];
  const modelAttempts = [];
  const modelRequests = [];
  const runtime = {...runtimeConfig(process.env, repository), artifactRoot:directory, retainArtifacts:false};
  let app;
  try {
    if (!runtime.available) throw Object.assign(Error("Prepare the local Spark runtime first"), {code:"LOCAL_SPARK_UNAVAILABLE"});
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
      engineRuns.push({sqlDigest:sha256(input.sql),kind:phase==="DELIVERY_AND_CONSUMPTION" ? "SCHEDULED_BATCH" : input.testSql ? "REHEARSAL" : "DEVELOPMENT",
        elapsedMs:elapsed(start),status:result.status,engineVersion:result.engineVersion});
      return result;
    };
    const sqlModelFetch = liveModel && (async (url, options) => {
      assert.equal(url,liveModel.endpoint);
      assert.ok(modelRequests.length<3,"Live benchmark reached the local model request limit");
      const started=performance.now(), observation={};
      modelRequests.push(observation);
      try {
        const response=await fetch(url,{...options,redirect:"error"});
        observation.httpStatus=response.status;
        return response;
      } finally { observation.elapsedMs=elapsed(started); }
    });
    app = createV2Server({root:directory,env:{V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:evidenceRoot?"LOCAL_TIMER":"DISABLED",...liveModel?.env},
      runner,...(liveModel ? {sqlModelFetch} : {generator})});
    const server = app.server;
    await new Promise((ready,reject)=>server.listen(0,"127.0.0.1",ready).once("error",reject));
    const base = "http://127.0.0.1:" + server.address().port + "/api/v2";
    const request = async (route, body, action) => {
      const event = evidenceRoot && action ? {action,phase,submittedMs:elapsed(startedAt)} : undefined;
      if (event) operatorEvents.push(event);
      const response = await fetch(base+route, {method:body===undefined?"GET":"POST",signal:AbortSignal.timeout(30000),
        headers:{"Content-Type":"application/json","Idempotency-Key":randomUUID(),"X-Shuduo-Client":"cli"},
        ...(body!==undefined && {body:JSON.stringify(body)})});
      const value = await response.json();
      if (event) Object.assign(event,{httpStatus:response.status,receivedMs:elapsed(startedAt)});
      if (!response.ok) throw Object.assign(Error(`HTTP ${response.status}`),{status:response.status,code:value.code});
      if (action) actions.push(action);
      return value;
    };
    const finish = async route => {
      const expiry=performance.now()+(liveModel?420000:180000);
      do {
        const value=await request(route);
        if (terminal.has(value.status)) return value;
        await delay(100);
      } while(performance.now()<expiry);
      throw Error("Local workflow evidence timed out");
    };
    const start = performance.now();
    startedAt=start;
    let taskId,finalRun, bundle, rehearsal, firstCorrectMs, initialFailure, correctionCount, modelTokens;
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
      phase="DELIVERY_PREPARATION";
      correctionCount=1;
      bundle = await request("/delivery/packages",{name:"现金变更对照",sourceRunId:finalRun.id},"PREPARE_PACKAGE");
      const draft = await request("/delivery/packages/"+bundle.id+"/verify",
        {scheduledFor:"2026-09-11T09:00:00+08:00"},"START_REHEARSAL");
      rehearsal = await finish("/delivery/verifications/"+draft.id);
    } else {
      const draft = await request("/agent/tasks",{contextId:context.id,language:"SPARK_SQL",message:requirement,
        sql:incorrectSql},"SUBMIT_REQUIREMENT");
      taskId=draft.id;
      const completed = await finish("/agent/tasks/"+draft.id);
      if (liveModel) {
        modelTokens=completed.usedTokens;
        for (const attempt of completed.attempts) modelAttempts.push({status:attempt.status,model:attempt.model});
        correctionCount=Math.max(0,completed.attempts.length-1);
        if (completed.status!=="SUCCEEDED") {
          return {path,status:completed.status,elapsedMs:elapsed(start),actions,correctionCount,
            approvals:0,modelAttempts,modelRequests,modelTokens,engineRuns,
            ...(evidenceRoot&&{projectDirectory:basename(directory),taskId,operatorEvents,stoppedStage:phase,
              ...(/^[A-Z0-9_]{1,80}$/.test(completed.code??"")&&{failureCode:completed.code})})};
        }
        assert.ok(modelRequests.length>0 && modelRequests.at(-1).httpStatus===200);
        assert.equal(completed.attempts.at(-1).model,liveModel.env.V2_MODEL);
      } else {
        assert.deepEqual(completed.attempts.map(attempt=>attempt.status),["VALIDATION_FAILED","SUCCEEDED"]);
        initialFailure = await request("/runs/"+completed.attempts[0].runId);
      }
      assert.equal(completed.status,"SUCCEEDED",completed.error);
      correctionCount=completed.attempts.length-1;
      firstCorrectMs=elapsed(start);
      phase="DELIVERY_PREPARATION";
      finalRun = await request("/runs/"+completed.attempts.at(-1).runId);
      const delivery = await request("/agent/tasks/"+draft.id+"/prepare-delivery",{},"PREPARE_AND_REHEARSE");
      const prepared = await finish("/agent/deliveries/"+delivery.id);
      assert.equal(prepared.status,"SUCCEEDED",prepared.error);
      bundle = await request("/delivery/packages/"+prepared.packageId);
      rehearsal = await request("/delivery/verifications/"+prepared.verificationId);
    }
    if (!liveModel) {
      assert.equal(initialFailure.status,"VALIDATION_FAILED");
      assert.ok(initialFailure.validation.issues.some(issue=>issue.includes("total_assets")));
      assert.deepEqual(engineRuns.map(({kind,status})=>[kind,status]),
        [["DEVELOPMENT","VALIDATION_FAILED"],["DEVELOPMENT","SUCCEEDED"],["REHEARSAL","SUCCEEDED"]]);
      assert.equal(modelAttempts.length,path==="MANUAL"?0:2);
    }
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
    const rehearsalReadyMs=elapsed(start), developmentActionCount=actions.length;
    let delivery;
    if (evidenceRoot) {
      phase="DELIVERY_AND_CONSUMPTION";
      await writeFile(join(directory,"reviewed-input.json"),JSON.stringify({
        phase:"REHEARSED_AWAITING_TEST_REVIEW",sourceKind:path==="MANUAL"?"MANUAL":"AGENT",taskId,
        revisionId:finalRun.revisionId,developmentRunId:finalRun.id,packageId:bundle.id,
        packageDigest:bundle.digest,verificationId:rehearsal.id,
        firstCorrectMs,rehearsalReadyMs,developmentActionCount,
      })+"\n",{flag:"wx",mode:0o600});
      const {runComparisonDelivery}=await import("./holdings-comparison-delivery.mjs");
      delivery=await runComparisonDelivery({request,bundle,rehearsal,finalRun,expectedRows,context,
        sourceKind:path==="MANUAL"?"MANUAL":"AGENT",taskId,start,origin:new URL(base).origin,directory});
    }
    return {path,...(liveModel && {status:"SUCCEEDED",modelRequests,modelTokens}),
      ...(delivery&&{status:"SUCCEEDED",projectDirectory:basename(directory),operatorEvents,developmentActionCount,
        delivery,fullElapsedMs:elapsed(start)}),
      firstCorrectMs,rehearsalReadyMs,actions,correctionCount,
      approvals:delivery?1:0,modelAttempts,engineRuns,packageFiles:Object.keys(bundle.files).length,
      source:{contextId:context.id,contractId:family.id,inputDigest:sha256(JSON.stringify(plan.fixtures)),
        rowsDigest:sha256(JSON.stringify(finalRun.rows)),sqlDigest:plan.source.sqlHash,
        testSqlDigest:sha256(bundle.files["tests.sql"])}, assertions:family.contextIds.length};
  } catch (error) {
    if (!evidenceRoot) throw error;
    const failureCode = /^[A-Z0-9_]{1,80}$/.test(error?.code??"") ? error.code : "BENCHMARK_UNCONFIRMED";
    return {path,status:"FAILED",stoppedStage:phase,failureCode,httpStatus:error?.status,
      projectDirectory:basename(directory),actions,operatorEvents,engineRuns,modelRequests,modelAttempts,
      elapsedMs:startedAt===undefined?undefined:elapsed(startedAt)};
  } finally {
    if (app?.server.listening) {
      app.server.closeAllConnections();
      await new Promise(done=>app.server.close(done));
    }
    app?.dispose();
    app?.store.close();
    if (!evidenceRoot) await rm(directory,{recursive:true,force:true});
  }
}

const {values} = parseArgs({options:{out:{type:"string"},"live-local-model":{type:"boolean"},"through-consumption":{type:"boolean"}}});
assert.ok(isAbsolute(values.out ?? "") && !existsSync(values.out), "Provide a new absolute --out report path");
assert.notEqual(incorrectSql,correctedSql);
const liveModel=values["live-local-model"] ? loopbackModel(process.env) : undefined;
const full=values["through-consumption"]===true;
const evidenceRoot=full?await mkdtemp(join(dirname(values.out),"paired-evidence-")):undefined;
const report={protocol:full?"shuduo-developer-workflow-comparison/v2":"shuduo-developer-workflow-comparison/v1",
  scope:liveModel?"LOCAL_SPARK_WITH_LIVE_LOCAL_MODEL":"LOCAL_SPARK_WITH_MODEL_FIXTURE",
  recordedAt:new Date().toISOString(),requirement,formalE2ECasesAdded:0,
  actionDefinition:"Explicit workflow mutations issued by the scripted operator; polling, reading, and human authoring time excluded.",
  ...(full&&{status:"IN_PROGRESS",activePath:"MANUAL",evidenceDirectory:basename(evidenceRoot),
    operator:"SCRIPTED_OPERATOR",review:"SCRIPTED_LOCAL_TEST_REVIEW",modelWaitBoundary:"REQUEST_TO_RESPONSE_HEADERS",
    routeOrder:["MANUAL",liveModel?"AGENT_LIVE":"AGENT_FIXTURE"]})};

async function saveProgress() {
  const temp=values.out+"."+randomUUID()+".tmp";
  await writeFile(temp,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
  await rename(temp,values.out);
}
if(full)await writeFile(values.out,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
const manual=await comparePath("MANUAL",undefined,evidenceRoot);
report.manual=manual;
if (full) {
  report.activePath=manual.status==="SUCCEEDED"?report.routeOrder[1]:null;
  await saveProgress();
}
const agent=full&&manual.status!=="SUCCEEDED"?{path:report.routeOrder[1],status:"NOT_RUN",actions:[]}
  :await comparePath(liveModel?"AGENT_LIVE":"AGENT_FIXTURE",liveModel,evidenceRoot);
report.agent=agent;
report.realModelCalls=agent.modelRequests?.length??0;
if (full) {
  report.activePath=null;
  report.status=manual.status==="SUCCEEDED" && agent.status==="SUCCEEDED" ? "SUCCEEDED" : "INCOMPLETE";
  if(report.status==="SUCCEEDED") {
    const {summarizePairedLifecycle}=await import("./holdings-comparison-delivery.mjs");
    try {report.comparison=summarizePairedLifecycle(manual,agent);}
    catch {report.status="INCOMPLETE";report.failureCode="PAIRED_EVIDENCE_MISMATCH";}
  }
  report.finishedAt=new Date().toISOString();
  await saveProgress();
} else {
  report.recordedAt=new Date().toISOString();
  if (!liveModel) assert.deepEqual(manual.source,agent.source);
  if (liveModel && agent.status==="SUCCEEDED")
    for (const field of ["contextId","contractId","inputDigest","rowsDigest"]) assert.equal(agent.source[field],manual.source[field]);
  await writeFile(values.out,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
}
console.log(JSON.stringify({scope:report.scope,...(full&&{status:report.status,comparison:report.comparison}),paths:[manual,agent].map(
  ({path,firstCorrectMs,rehearsalReadyMs,fullElapsedMs,actions,correctionCount})=>
    ({path,firstCorrectMs,rehearsalReadyMs,fullElapsedMs,operatorActions:actions.length,correctionCount}))}));
if (full ? report.status!=="SUCCEEDED" : liveModel&&agent.status!=="SUCCEEDED") process.exitCode=2;
