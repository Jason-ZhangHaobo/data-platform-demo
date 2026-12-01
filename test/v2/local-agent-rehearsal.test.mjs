import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getContext, referenceSqlForContext, validationFamilyForContext } from "../../src/v2/context.mjs";
import { createDeliveryPackage, resolveDeliverySchedule, sha256, validateDeliveryPackage } from "../../src/v2/delivery.mjs";
import { finishLocalAgentRehearsal } from "../../src/v2/local-agent-rehearsal.mjs";
import { createV2Server, PROJECT } from "../../src/v2/server.mjs";
import { MetadataStore } from "../../src/v2/store.mjs";

const phase = "FILE_REHEARSAL_RUNNING";

test("local rehearsal success and the Agent review state commit together", () => {
  const store = new MetadataStore(":memory:");
  try {
    const task = store.create("agent_delivery_task", PROJECT, { status:"RUNNING", stage:phase });
    const verification = store.create("delivery_verification", PROJECT, { status:"RUNNING", scheduledFor:"fixture" });
    const args = { store,project:PROJECT,task,verification,receipt:{engine:"Apache Spark"} };
    const update = store.update.bind(store);
    store.update = (kind,...args) => {
      if (kind === "agent_delivery_task") throw Error("fixture transaction failure");
      return update(kind,...args);
    };
    assert.throws(() => finishLocalAgentRehearsal(args), /fixture transaction failure/);
    assert.deepEqual(store.get("delivery_verification",verification.id,PROJECT),verification);
    assert.deepEqual(store.get("agent_delivery_task",task.id,PROJECT),task);
    store.update=update;
    finishLocalAgentRehearsal(args);
    assert.equal(store.get("delivery_verification",verification.id,PROJECT).status,"SUCCEEDED");
    assert.equal(store.get("agent_delivery_task",task.id,PROJECT).stage,"AWAITING_ENGINEER_REVIEW");
  } finally { store.close(); }
});

test("restart settles the original recorded holdings rehearsal or leaves it unconfirmed without replay", async t => {
  for (const tamper of [false,true]) await t.test(tamper ? "changed file hash" : "matching receipt", async t => {
    const root=mkdtempSync(join(tmpdir(),"shuduo-recover-agent-rehearsal-"));
    const store=new MetadataStore(":memory:");
    const context=getContext("stock-cash-cash-only-client"), family=validationFamilyForContext(context.id);
    const sql=referenceSqlForContext(context.id), hash=sha256(sql), at="2026-09-11T09:00:00+08:00";
    let agent=store.create("agent",PROJECT,{language:"SPARK_SQL",status:"SUCCEEDED",mode:"LIVE_MODEL",
      contextId:context.id,submittedBy:"local-engineer",message:"生成虚构客户股票现金结果",sql,validationContractId:family.id});
    const revision=store.create("revision",PROJECT,{source:"LIVE_MODEL",sql,hash,contextId:context.id,author:"local-engineer"});
    const validation={passed:true,regressions:family.contextIds.map(contextId=>({contextId,passed:true}))};
    const source=store.create("run",PROJECT,{agentTaskId:agent.id,status:"SUCCEEDED",engine:"Apache Spark",engineVersion:"3.5.9",
      mainSqlExecuted:true,contextId:context.id,revisionId:revision.id,revisionHash:hash,rows:context.expected,
      validation:{...validation,contractId:family.id}});
    agent=store.update("agent",agent.id,PROJECT,{runId:source.id,revisionId:revision.id,attempts:[
      {attempt:1,model:"fixture",runId:source.id,revisionId:revision.id,status:"SUCCEEDED"},
    ]});
    const packaged=createDeliveryPackage({name:"客户资产 T+1 · Agent交付准备",run:source,revision,agent});
    const bundle=store.create("delivery_package",PROJECT,{...packaged,sourceRunId:source.id,published:false});
    const plan=validateDeliveryPackage(bundle,bundle.digest);
    const task=store.create("agent_delivery_task",PROJECT,{mode:"VERIFIED_ARTIFACT_ORCHESTRATION",status:"RUNNING",stage:phase,
      sourceAgentTaskId:agent.id,sourceRunId:source.id,sourceRevisionId:revision.id,sourceSqlHash:hash,
      packageId:bundle.id,packageDigest:bundle.digest});
    const hashes=Object.fromEntries(Object.entries(bundle.manifest.files).map(([name,item])=>[name,item.sha256]));
    if(tamper)hashes["main.sql"]="0".repeat(64);
    let receipt=store.create("delivery_verification",PROJECT,{agentDeliveryTaskId:task.id,packageId:bundle.id,
      packageDigest:bundle.digest,status:"SUCCEEDED",engine:"Apache Spark",engineVersion:"3.5.9",
      mainSqlExecuted:true,mode:"LOCAL_FILE_REHEARSAL",clockMode:"EXPLICIT_REHEARSAL_TIME",published:false,schedulerTriggered:false,
      scheduledFor:at,source:plan.source,occurrence:resolveDeliverySchedule(plan,at),rows:context.expected,validation,
      testSqlValidation:{passed:true,sqlHash:sha256(bundle.files["tests.sql"])},
      fileHashes:hashes,workflowTrace:plan.order.map(({id,kind})=>({id,kind,status:"SUCCEEDED"}))});
    receipt=store.update("delivery_verification",receipt.id,PROJECT,{startedAt:receipt.createdAt,finishedAt:receipt.createdAt});
    store.update("agent_delivery_task",task.id,PROJECT,{verificationId:receipt.id});
    let reruns=0;
    const forbid=async()=>{reruns++;throw Error("fixture execution is forbidden");};
    const app=createV2Server({root,store,env:{V2_LOCAL_DEVELOPMENT:"true",V2_RELEASE_SCHEDULER_MODE:"DISABLED"},
      generator:forbid,runner:forbid,deliveryRunner:forbid});
    await new Promise(resolve=>app.server.listen(0,"127.0.0.1",resolve));
    t.after(async()=>{app.server.closeAllConnections();await new Promise(resolve=>app.server.close(resolve));store.close();rmSync(root,{recursive:true,force:true});});
    const path=`http://127.0.0.1:${app.server.address().port}/api/v2/agent/tasks/${agent.id}`;
    const expected=tamper?"INTERRUPTED":"SUCCEEDED";
    const workflow=await (await fetch(path+"/workflow")).json();
    assert.equal(workflow.delivery.id,task.id);
    assert.equal(workflow.delivery.status,expected);
    assert.equal(workflow.verification.status,expected);
    assert.equal(Boolean(workflow.delivery.recoveredFromStoredVerification),!tamper);
    const response=await fetch(path+"/prepare-delivery",{method:"POST",headers:{"content-type":"application/json",
      "x-shuduo-client":"cli","idempotency-key":"local-replay-fixture"},body:"{}"});
    const replay=await response.json();
    assert.equal(response.status,200,replay.message);
    assert.equal(replay.id,task.id);
    assert.equal(replay.status,expected);
    assert.deepEqual(store.get("delivery_verification",receipt.id,PROJECT),receipt);
    assert.equal(store.list("agent_delivery_task",PROJECT).length,1);
    assert.equal(reruns,0);
  });
});
