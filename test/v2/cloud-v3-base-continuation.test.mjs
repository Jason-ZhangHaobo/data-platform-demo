import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runV2Cli } from "../../bin/shuduo.mjs";
import { sha256 } from "../../src/v2/delivery.mjs";
import { cloudV3BaseCases } from "../../src/v2/cloud-v3-case-selection.mjs";
import { currentLiveLifecycleContract, liveLifecyclePlan } from "../../src/v2/live-lifecycle-evaluation.mjs";
import { referenceSqlForContext, validationFamilyForContext } from "../../src/v2/context.mjs";
import { developmentRequestDigest } from "../../src/v2/public-development-access.mjs";
import { cloudWindowApplicationBinding, cloudWindowCheckpointBinding, nextCloudWindowReceiptProtocol } from "../../scripts/first-cloud-v3-window.mjs";
import { continueCloudV3Start, prepareCloudV3Start } from "../../scripts/start-cloud-v3-case.mjs";
import { cloudV3CompletionReceipt, nextCloudV3Definition, readCloudV3Run } from "../../scripts/cloud-v3-run.mjs";
import { invitedCloudEvaluationOverview } from "../../src/v2/invited-cloud-evaluation-overview.mjs";
import { sqlRequirementProtocol } from "../../src/v2/sql-requirement-contract.mjs";
import {requiredOriginMode} from "../../src/v2/cloud-v3-development-drivers.mjs";
import { fixtureFirstCloudIndex, fixtureFirstCloudInspection } from "./fixtures/first-cloud-application-inspection.mjs";

const source = "a".repeat(40);
const read = path => JSON.parse(readFileSync(path,"utf8"));
const write = (path,value) => writeFileSync(path,JSON.stringify(value),{mode:0o600});

// These receipts exercise file and response bindings. The loopback fixture
// never claims model execution, Spark, release or cloud verification.
function recordLocalCompletion(path, completionPath, reserveCny,definition,actorId) {
  const state=read(path), [item]=state.outcomes, taskId=item.taskId??randomUUID(), batchIds=[randomUUID(),randomUUID()];
  const releaseId=randomUUID(), packageDigest=sha256(randomUUID()), verificationId=randomUUID();
  item.taskId=taskId;
  if (!state.submission) state.submission={actorId};
  item.actions.agent={...item.actions.agent,id:taskId,status:"CONFIRMED"};
  item.actions.publication={id:releaseId,packageDigest,verificationId,batchIds,status:"CONFIRMED",bill:{unsettledReserveCny:reserveCny}};
  item.code={revisionId:randomUUID(),runId:randomUUID(),revisionHash:sha256(referenceSqlForContext(definition.contextId))};
  if(item.developmentOriginMode===requiredOriginMode){
    item.phase="DELIVERY_PREPARATION";
    Object.assign(item.code,{taskId,sourceKind:"AGENT",modelAttempts:1});
    item.developmentDriverEvidence={taskId,revisionId:item.code.revisionId,developmentRunId:item.code.runId,
      attempts:[{attempt:1,modelTrigger:"SIGNED_BACKGROUND_EVENT",spark:{runId:item.code.runId,submissionTriggers:["SIGNED_BACKGROUND_EVENT"]}}]};
  }
  item.consumption=Object.fromEntries(batchIds.map(batchId=>[batchId,{batchId,status:"MATCHED_ONLY",
    ...Object.fromEntries(["sourceDigest","planDigest","reportDigest","dapiCallIdDigest","xapiCallIdDigest",
      "dapiRowsDigest","xapiRowsDigest"].map(key=>[key,sha256(randomUUID())]))}]));
  write(path,state);
  const body={protocol:"shuduo-cloud-v3-completion/v1",scope:"LOCAL_MATCHED_ONLY",checkedAt:new Date().toISOString(),
    checkpointDigest:sha256(readFileSync(path)),evaluationRunId:state.evaluationRunId,caseSetDigest:state.caseSetDigest,
    caseId:item.caseId,requestDigest:item.requestDigest,taskId,revisionId:item.code.revisionId,developmentRunId:item.code.runId,
    packageDigest,verificationId,releaseId,batchIds,consumptionDigest:sha256(JSON.stringify(Object.values(item.consumption)))};
  write(completionPath,{...body,completionDigest:sha256(JSON.stringify(body))});
}

test("the first validated cloud receipt exposes its derived source in the offline run report", async t=>{
  const dir=mkdtempSync(join(tmpdir(),"shuduo-cloud-report-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const checkpoint=join(dir,"first.json"), completionPath=join(dir,"completion.json");
  const {selectedCases:catalog}=liveLifecyclePlan(20,{contractId:currentLiveLifecycleContract.id});
  const [firstDefinition,nextDefinition]=catalog;
  const child=catalog.find(item=>item.sourceCaseId===firstDefinition.id);
  const client={baseUrl:"https://demo.example/api/v2",projectId:"fictional-securities",
    request:()=>assert.fail("offline run report must not call the application")};
  const actorId=randomUUID();
  prepareCloudV3Start(checkpoint,client,source);
  recordLocalCompletion(checkpoint,completionPath,64,firstDefinition,actorId);
  const state=read(checkpoint), [item]=state.outcomes;
  const publication=item.actions.publication;
  const moment=seconds=>new Date(Date.parse(item.evaluationStartedAt)+seconds*1000).toISOString();

  // Assemble fictional evidence in the accepted cloud shape to regress the
  // reporting path. This test never creates a cloud task or requests a service.
  Object.assign(state.submission,{
    windowApprovalDigest:sha256("approval"),application:{applicationSource:source,inspectionDigest:sha256("inspection")},
  });
  Object.assign(item.code,{
    taskId:item.taskId, sourceKind:"AGENT", model:"qwen3-coder-plus", createdAt:moment(1),
    requirementBinding:{protocol:sqlRequirementProtocol,taskId:item.taskId,basisDigest:sha256("basis"),reportDigest:sha256("requirement")},
    modelAttempts:1,accountedTokens:12,reportedTokens:12,reservedTokens:0,unattributedTokens:0,
  });
  item.actions.delivery={id:randomUUID(),status:"CONFIRMED",packageId:randomUUID(),packageDigest:publication.packageDigest};
  item.rehearsal={id:publication.verificationId,status:"SUCCEEDED",stage:"AWAITING_ENGINEER_REVIEW"};
  Object.assign(publication,{
    packageId:item.actions.delivery.packageId, sourceRunId:item.code.runId, reviewDigest:sha256("review"),
    reviewId:randomUUID(), approvalId:randomUUID(), approvalTiming:{readyAt:moment(2),reviewedAt:moment(3),approvedAt:moment(4)},
    monitoring:publication.batchIds.map(batchId=>({batchId,eventId:randomUUID(),observedAt:moment(5)})),
  });
  for (const proof of Object.values(item.consumption)) proof.status="MATCHED";
  write(checkpoint,state);
  const original=readFileSync(checkpoint,"utf8");
  const receipt=cloudV3CompletionReceipt({state,text:original},item,moment(6));
  assert.equal(receipt.scope,"INVITED_CLOUD_MATCHED");
  write(completionPath,receipt);

  let report;
  const result=await runV2Cli(["agent","v3-run","--checkpoint",checkpoint,"--completion-file",completionPath],{},{
    client,output:line=>{report=JSON.parse(line);},error:line=>assert.fail(line),
  });
  assert.equal(result,0);
  assert.equal(report.cases.length,20);
  assert.equal(report.cases[0].status,"CLOUD_CHAIN_VERIFIED");
  assert.equal(Object.hasOwn(report.cases[0],"developmentDriverEvidence"),false);
  assert.equal(report.verifiedCloudCaseCount,1);
  assert.equal(report.score.reviewedCloudCompletionRate,null);
  assert.equal(report.score.directAutonomousCompletionRate,null);
  assert.equal(report.nextCaseId,nextDefinition.id);
  const derived=report.cases.find(candidate=>candidate.caseId===child.id);
  assert.equal(derived.status,"SOURCE_VERIFIED");
  assert.deepEqual(derived.source,{
    evaluationRunId:state.evaluationRunId,requestDigest:item.requestDigest,taskId:item.taskId,
    revisionId:item.code.revisionId,revisionHash:item.code.revisionHash,developmentRunId:item.code.runId,
    completionDigest:receipt.completionDigest,
  });
  assert.equal(report.cases.filter(candidate=>candidate.status==="SOURCE_VERIFIED").length,1);
  assert.equal(readFileSync(checkpoint,"utf8"),original);

  const manifest=join(dir,"overview.json");
  write(manifest,{checkpoint,completionPath});
  const official=await invitedCloudEvaluationOverview(manifest);
  assert.equal(official.status,"VERIFIED");
  assert.equal(official.evidenceScope,"OFFLINE_INVITED_CLOUD_RECEIPTS");
  assert.equal(official.caseCount,20);
  assert.equal(official.verifiedCaseCount,1);
  assert.equal(official.directAutonomousCompletionRate,null);
  assert.equal(official.targetRequired,17);
  const {stageEvidence,...reviewed}=official.cases[0];
  assert.deepEqual(reviewed,{caseId:firstDefinition.id,status:"CLOUD_CHAIN_VERIFIED"});
  assert.deepEqual(official.directAutonomousProgress,{settled:0,unconfirmedCompleted:1,additionalRequired:17,highestPossible:20,reachable:true});
  assert.equal(stageEvidence.outcome,"UNCONFIRMED");
  assert.deepEqual(stageEvidence.approval,{status:"RECORDED",waitMs:2000});
  assert.deepEqual(stageEvidence.stages.filter(stage=>stage.matched),
    [{phase:"requirements",origin:"STRUCTURED_MODEL_RESULT",matched:true}]);
  assert.equal(stageEvidence.stages.length,8);
  assert.deepEqual(stageEvidence.stages.at(-1),{phase:"authorizedConsumption",origin:"MATCHED_RESULTS_CALLER_UNCONFIRMED",matched:false});
  assert.deepEqual(official.cases.find(candidate=>candidate.caseId===child.id),{caseId:child.id,status:"SOURCE_VERIFIED"});
  assert.equal(official.cases[0].businessOutcome,undefined);
  write(manifest,{checkpoint,completionPath,businessEvidence:[{caseId:item.caseId,batches:[]}]});
  const badBusiness=await invitedCloudEvaluationOverview(manifest);
  assert.equal(badBusiness.verifiedCaseCount,official.verifiedCaseCount);
  assert.deepEqual(badBusiness.cases[0].businessOutcome,{status:"UNCONFIRMED"});
  write(manifest,{checkpoint,completionPath,businessEvidence:[{caseId:"unknown",batches:[]}]});
  const badIndex=await invitedCloudEvaluationOverview(manifest);
  assert.equal(badIndex.businessEvidenceStatus,"UNCONFIRMED");
  assert.equal(badIndex.verifiedCaseCount,official.verifiedCaseCount);
  write(manifest,{checkpoint,completionPath});
  const projection=JSON.stringify(official);
  for(const privateValue of [actorId,state.origin,checkpoint,item.taskId,item.code.revisionId,item.code.runId,publication.id,
    publication.packageDigest,publication.approvalId,receipt.completionDigest])
    assert.equal(projection.includes(privateValue),false);
  write(completionPath,{...receipt,completionDigest:"c".repeat(64)});
  assert.deepEqual(await invitedCloudEvaluationOverview(manifest),{status:"UNCONFIRMED"});
  assert.equal(readFileSync(checkpoint,"utf8"),original);
  write(completionPath,receipt);
  write(manifest,{checkpoint,completionPath,publicUrl:"https://not-an-input.invalid"});
  assert.deepEqual(await invitedCloudEvaluationOverview(manifest),{status:"UNCONFIRMED"});

  const waiting=structuredClone(state);
  const waitingItem=waiting.outcomes[0], waitingPublication=waitingItem.actions.publication;
  delete waitingItem.consumption;
  delete waitingPublication.monitoring;
  waitingPublication.initiationEvidence={trigger:"INVITED_SESSION_CONFIRMATION",originalRequestDigest:sha256("original-request"),
    acceptedAt:moment(4),taskId:waitingItem.taskId,revisionId:waitingItem.code.revisionId,developmentRunId:waitingItem.code.runId,
    releaseId:waitingPublication.id,approvalId:waitingPublication.approvalId,packageDigest:waitingPublication.packageDigest,
    reviewDigest:waitingPublication.reviewDigest};
  waitingPublication.monitoringObservation={releaseId:publication.id,observedAt:moment(5),
    batches:[{id:publication.batchIds[0],status:"SUCCEEDED"},
      {id:publication.batchIds[1],status:"RUNNING",stage:"WORKER_RESULT_UNCONFIRMED"}]};
  const waitingPath=join(dir,"waiting.json");
  write(waitingPath,waiting);
  write(manifest,{checkpoint:waitingPath});
  const waitingView=await invitedCloudEvaluationOverview(manifest);
  assert.equal(waitingView.verifiedCaseCount,0);
  const {stageEvidence:waitingEvidence,...waitingCase}=waitingView.cases[0];
  assert.deepEqual(waitingCase,{caseId:firstDefinition.id,status:"ORIGINAL_CHECKPOINT",stage:"MONITORING_PENDING",
    monitoringObservation:{observedAt:moment(5),batches:[{status:"SUCCEEDED"},{status:"RUNNING",stage:"WORKER_RESULT_UNCONFIRMED"}]}});
  assert.equal(waitingEvidence.outcome,"PENDING");
  assert.deepEqual(waitingEvidence.stages[5],{phase:"publication",origin:"INVITED_SESSION_CONFIRMATION",matched:false});
  assert.deepEqual(waitingEvidence.stages[6],{phase:"schedulingAndMonitoring",origin:"EVIDENCE_PENDING",matched:false});
  assert.equal(JSON.stringify(waitingView).includes(publication.id),false);
  for (const batchId of publication.batchIds) assert.equal(JSON.stringify(waitingView).includes(batchId),false);
  const observed=waitingPublication.monitoringObservation;
  observed.failureConfirmed=false;
  observed.batches[0].status="FAILED";
  write(waitingPath,waiting);
  assert.equal((await invitedCloudEvaluationOverview(manifest)).cases[0].stage,"MONITORING_UNCONFIRMED");
  observed.failureConfirmed=true;
  write(waitingPath,waiting);
  assert.deepEqual(await invitedCloudEvaluationOverview(manifest),{status:"UNCONFIRMED"});
  observed.batches[1]={id:publication.batchIds[1],status:"SUCCEEDED"};
  write(waitingPath,waiting);
  const failedView=await invitedCloudEvaluationOverview(manifest);
  assert.equal(failedView.verifiedCaseCount,0);
  assert.deepEqual(failedView.cases[0],{caseId:firstDefinition.id,status:"ORIGINAL_CHECKPOINT",stage:"PUBLICATION_FAILURE_UNSETTLED",stageEvidence:waitingEvidence,
    monitoringObservation:{observedAt:moment(5),batches:[{status:"FAILED"},{status:"SUCCEEDED"}]}});
  assert.equal(JSON.stringify(failedView).includes("failureConfirmed"),false);
  waitingPublication.monitoringObservation.batches.reverse();
  write(waitingPath,waiting);
  assert.deepEqual(await invitedCloudEvaluationOverview(manifest),{status:"UNCONFIRMED"});

  const partial=structuredClone(state);
  const incomplete=partial.outcomes[0].consumption[publication.batchIds[1]];
  delete incomplete.reportDigest;
  const partialPath=join(dir,"incomplete.json");
  write(partialPath,partial);
  const partialBytes=readFileSync(partialPath,"utf8");
  const unsettled=readCloudV3Run(partialPath);
  assert.equal(unsettled.cases[0].checkpointStage,"CONSUMPTION_UNCONFIRMED");
  assert.equal(unsettled.verifiedCloudCaseCount,0);
  assert.equal(unsettled.score.uncertainCases,1);
  assert.equal(readFileSync(partialPath,"utf8"),partialBytes);
});

test("the ordinary prepare-next command preserves a new origin requirement through later cases and refuses a downgraded child",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"shuduo-next-origins-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=name=>join(dir,name+".json"),actorId=randomUUID();
  const client={baseUrl:"http://127.0.0.1:3100/api/v2",projectId:"fictional-securities",request:()=>assert.fail("preparing a base case must stay offline")};
  const {selectedCases}=liveLifecyclePlan(20,{contractId:currentLiveLifecycleContract.id});
  const first=file("first"),firstCompleted=file("first-complete"),second=file("second"),secondCompleted=file("second-complete");
  prepareCloudV3Start(first,client,source);
  recordLocalCompletion(first,firstCompleted,1,selectedCases[0],actorId);
  const firstBytes=readFileSync(first);
  async function prepareNext(path,flags=[],expectedCode=0){
    let result,error;
    const code=await runV2Cli(["agent","v3-prepare-next","--checkpoint",path,"--first-checkpoint",first,
      "--completion-file",firstCompleted,"--source-revision",source,...flags],{},{client,output:s=>{result=JSON.parse(s);},error:s=>{error=s;}});
    assert.equal(code,expectedCode,error);return expectedCode?error:result;
  }
  const legacy=file("previously-prepared");
  assert.equal((await prepareNext(legacy)).status,"PREPARED");
  const originalLegacy=readFileSync(legacy);
  assert.match(await prepareNext(legacy,["--require-development-origins"],1),/不可更改/);
  assert.deepEqual(readFileSync(legacy),originalLegacy);
  assert.equal((await prepareNext(second,["--require-development-origins"])).status,"PREPARED");
  const strictBytes=readFileSync(second);
  assert.equal(read(second).outcomes[0].developmentOriginMode,requiredOriginMode);
  assert.equal((await prepareNext(second)).status,"PREPARED_REUSED");
  assert.deepEqual(readFileSync(second),strictBytes);
  const staged=read(second);
  staged.submission={actorId,windowApprovalDigest:sha256("fixture-window")};
  write(second,staged);recordLocalCompletion(second,secondCompleted,2,selectedCases[1],actorId);
  const records=file("records"),third=file("third"),flags=["--case-records",records];
  const predecessors=[{checkpoint:second,completion:secondCompleted}];
  write(records,predecessors);
  assert.equal((await prepareNext(third,flags)).status,"PREPARED");
  assert.equal(read(third).outcomes[0].developmentOriginMode,requiredOriginMode);
  const inherited=readFileSync(third);
  assert.equal((await prepareNext(third,flags)).status,"PREPARED_REUSED");
  assert.deepEqual(readFileSync(third),inherited);
  write(records,[...predecessors,{checkpoint:third}]);
  assert.equal(readCloudV3Run(first,{completionPath:firstCompleted,recordsPath:records}).cases[2].checkpointStage,"PREPARED");
  const oldFormat=read(third);delete oldFormat.outcomes[0].developmentOriginMode;write(third,oldFormat);
  assert.throws(()=>readCloudV3Run(first,{completionPath:firstCompleted,recordsPath:records}),/来源采集模式/);
  write(records,predecessors);
  assert.match(await prepareNext(third,flags,1),/不可更改/);
  assert.deepEqual(readFileSync(first),firstBytes);
});

test("all twenty fixed V3 cases continue with distinct requests, checked parent bindings and retained approvals",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"shuduo-cloud-base-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=name=>join(dir,name+".json");
  const firstPath=file("first"), completionPath=file("first-completion"), recordsPath=file("case-records");
  const appPath=file("inspection"), billPath=file("bill"), windowPath=file("window");
  const baseUrl="http://127.0.0.1:3100/api/v2", projectId="fictional-securities", actorId=randomUUID();
  const inspection=fixtureFirstCloudInspection(source,"b".repeat(40)), requests=[], parents=new Map(), revisions=new Map();
  let session, budget, receipt, activeKey, staleSeed=false;
  const client={baseUrl,projectId,
    fetchImpl:async (url,options)=>{
      assert.equal(new URL(url).pathname,"/v2/");
      requests.push(options.method+" /v2/");
      return new Response(fixtureFirstCloudIndex,{headers:{"content-type":"text/html"}});
    },
    request:async (path,options)=>{
      requests.push((options?.method??"GET")+" "+path);
      if (path==="/status?include=session") return {session,status:{mode:"PUBLIC_INVITATION",projectId,budget,
        model:{configured:true},spark:{available:true,healthVerified:true,isolation:"REMOTE_FUNCTION"},
        agentDevelopment:{durableEnabled:true,derivationBindingSupported:true,sqlMaxAttempts:3,sqlTokenBudget:32000}}};
      if (path==="/auth/session") return {authenticated:true,user:{id:actorId,projectId}};
      if (parents.has(path)) return parents.get(path);
      if (revisions.has(path)) return staleSeed?{...revisions.get(path),sql:"SELECT changed"}:revisions.get(path);
      if (path==="/agent/tasks" && options?.method==="POST") {
        assert.equal(options.idempotencyKey,activeKey);
        receipt={id:randomUUID(),contextId:options.body.contextId,message:options.body.message,
          initialSql:options.body.derivation?options.body.sql:options.body.sql.trim(),mode:"LIVE_MODEL",language:"SPARK_SQL",version:1,attempts:[],
          executionMode:"DURABLE_SQL_AGENT_V1",createdAt:new Date().toISOString()};
        if (options.body.derivation) {
          const parent=revisions.get("/revisions/"+options.body.derivation.revisionId);
          assert.equal(options.body.sql,parent.sql);
          receipt.derivedFrom={...options.body.derivation,contextId:parent.contextId,
            validationContractId:validationFamilyForContext(parent.contextId).id};
        }
        throw Error("fixture response lost");
      }
      assert.equal(path,"/agent/requests/"+activeKey);
      return receipt;
    },
  };
  const fullPlan=liveLifecyclePlan(20,{contractId:currentLiveLifecycleContract.id}), catalog=fullPlan.selectedCases;
  const saveParent=(path,definition)=>{
    if (definition.kind!=="FRESH") return;
    const state=read(path), [item]=state.outcomes, code=item.code;
    const sql=referenceSqlForContext(definition.contextId), family=validationFamilyForContext(definition.contextId);
    const binding={revisionId:code.revisionId,revisionHash:code.revisionHash,runId:code.runId};
    revisions.set("/revisions/"+code.revisionId,{id:code.revisionId,hash:code.revisionHash,sql,
      source:"LIVE_MODEL",contextId:definition.contextId});
    parents.set("/agent/requests/"+item.actions.agent.key+"/execution-evidence",{
      protocol:"shuduo-agent-execution-evidence/v1",scope:"PRIVATE_CLOUD_TEST",verificationMode:"STORED_METADATA_ONLY",
      status:"EXECUTION_RECORDED",fullLifecycleE2E:false,publicDeployed:false,taskId:item.taskId,
      contextId:definition.contextId,requestSha256:sha256(definition.request),seedSqlSha256:sha256(definition.seedSql.trim()),
      taskCreatedAt:state.submission?.submittedAt??item.evaluationStartedAt,
      development:{...binding,engine:"Apache Spark",engineVersion:"3.5.9",validationContractId:family.id,
        regressionCount:family.contextIds.length,model:"qwen3-coder-plus"},
      execution:{state:"RECORDED",taskId:item.taskId,taskVersion:6,evidence:"STORED_METADATA",
        spark:{...binding,state:"RESULT_RECORDED",resultStatus:"SUCCEEDED",pinned:false},
        model:{state:"OUTPUT_RECORDED",usage:"RECORDED",attempts:1,unconfirmedAttempts:0,
          ledgerTokens:12,reportedTokens:12,reservedTokens:0,unattributedTokens:0}},
    });
  };
  write(appPath,inspection);
  prepareCloudV3Start(firstPath,client,source);
  recordLocalCompletion(firstPath,completionPath,64,catalog[0],actorId);
  saveParent(firstPath,catalog[0]);
  const original=readFileSync(firstPath), evaluation=read(firstPath);
  const entries=[], keys=new Set(), approvals=[];
  const fresh=cloudV3BaseCases();
  assert.equal(fresh.length,10);
  const prepare=async(path,exit=0)=>{
    let result,message;
    const code=await runV2Cli(["agent","v3-prepare-next","--checkpoint",path,"--first-checkpoint",firstPath,
      "--completion-file",completionPath,"--case-records",recordsPath,"--source-revision",source],{},
    {client,output:line=>{result=JSON.parse(line);},error:line=>{message=line;}});
    assert.equal(code,exit,message);
    return result;
  };

  for (const [offset,definition] of catalog.slice(1).entries()) {
    const index=offset+1, checkpoint=file("case-"+index), completion=file("completion-"+index);
    write(recordsPath,entries);
    requests.length=0;
    const prepared=await prepare(checkpoint);
    const derived=definition.kind==="DERIVED";
    assert.equal(requests.length,derived?3:0);
    assert.ok(requests.every(request=>request.startsWith("GET ")));
    requests.length=0;
    assert.equal(prepared.caseId,definition.id);
    assert.equal(prepared.evaluationRunId,evaluation.evaluationRunId);
    assert.equal(read(checkpoint).startedAt,evaluation.startedAt);
    activeKey=read(checkpoint).outcomes[0].actions.agent.key;
    const binding=cloudWindowCheckpointBinding(checkpoint);
    assert.equal(binding.contextId,definition.contextId);
    assert.ok(!keys.has(binding.requestKeyHash));
    keys.add(binding.requestKeyHash);
    assert.deepEqual(binding.previousCase.approvalDigests,index===1?undefined:approvals);
    if (derived) assert.equal(binding.derivationSource.sourceCaseId,definition.sourceCaseId);
    assert.ok(!Object.hasOwn(read(checkpoint).outcomes[0],"sql"));
    const reserveCny=64+index-1;
    assert.equal(binding.previousCase.reserveCny,reserveCny);
    if (index===1 || index===10) {
      const preparedBytes=readFileSync(checkpoint);
      const reused=await prepare(checkpoint);
      assert.equal(reused.status,"PREPARED_REUSED");
      assert.equal(reused.caseId,prepared.caseId);
      assert.equal(reused.reusedCheckpoint,true);
      assert.deepEqual(readFileSync(checkpoint),preparedBytes);
      assert.equal(requests.length,derived?3:0);
      assert.ok(requests.every(request=>request.startsWith("GET ")));
      requests.length=0;
      if (index===1) {
        const drift=file("wrong-predecessor-reserve"), wrong=read(checkpoint);
        wrong.previousCase.reserveCny--;
        write(drift,wrong);
        await prepare(drift,1);
        assert.deepEqual(read(drift),wrong);
        assert.deepEqual(requests,[]);
      }
    }
    const now=Date.now(), startsAt=new Date(now-1000).toISOString(), expiresAt=new Date(now+60000).toISOString();
    const month=new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit"}).format(now);
    if (index>1) assert.deepEqual(binding.previousCase.usageFloor,{
      month,modelCalls:index-1,remoteSparkRuns:(index-1)*4,remoteSparkSeconds:(index-1)*24,
    });
    const approvalDigest=sha256(randomUUID());
    const window={protocol:nextCloudWindowReceiptProtocol,checkpoint:binding,approvalDigest,startsAt,expiresAt,
      application:{...cloudWindowApplicationBinding(inspection,binding),crc64:"123456789"},
      bill:{month,checkedAt:startsAt,spendCny:12,recordCount:1,pagesDigest:sha256("pages"),unsettledReserveCny:reserveCny,maxIncrementCny:2}};
    write(billPath,{checkedAt:new Date(now).toISOString(),unsettledReserveCny:reserveCny,maxIncrementCny:2,
      pages:[{Success:true,Data:{PageNum:1,PageSize:300,TotalCount:1,BillingCycle:month,Items:{Item:[{Currency:"CNY",PretaxAmount:"12.00"}]}}}]});
    session={authenticated:true,role:"ADMIN",user:{id:actorId,projectId},readOnly:false,developmentOnly:true,
      developmentStartsAt:startsAt,developmentExpiresAt:expiresAt,developmentRequestOnly:true,
      developmentRequestDigest:developmentRequestDigest(binding.requestKeyHash,binding.requestBodyHash)};
    budget={enforced:"ALLOW",month,hardLimitCny:200,account:{observedSpendCny:12},model:{recordedCalls:index},
      remoteSpark:{runCount:index*4,seconds:index*24}};
    const options={billPath,windowPath,applicationPath:appPath};
    if (index===3) {
      write(windowPath,{...window,approvalDigest:approvals[0]});
      await assert.rejects(continueCloudV3Start(checkpoint,client,options),/独立开发窗口/);
      assert.deepEqual(requests,[]);
    }
    write(windowPath,window);
    if (index===10) {
      staleSeed=true;
      await assert.rejects(continueCloudV3Start(checkpoint,client,options),/派生父版本 SQL/);
      assert.ok(requests.every(request=>request.startsWith("GET ")));
      requests.length=0;
      staleSeed=false;
    }
    if (index===3) {
      budget.model.recordedCalls=0;
      await assert.rejects(continueCloudV3Start(checkpoint,client,options),/用量低于/);
      assert.deepEqual(requests,["GET /status?include=session"]);
      requests.length=0;
      budget.model.recordedCalls=index;
    }
    assert.equal((await continueCloudV3Start(checkpoint,client,options)).status,"PENDING");
    assert.deepEqual(requests,["GET /status?include=session","GET /v2/",
      ...(derived?["GET /revisions/"+binding.derivationSource.revisionId]:[]),"POST /agent/tasks"]);
    assert.equal(receipt.contextId,definition.contextId);
    assert.equal(receipt.message,definition.request);
    requests.length=0;
    if (index===1 || index===10) {
      const submittedBytes=readFileSync(checkpoint);
      const existing=await prepare(checkpoint);
      assert.equal(existing.status,"ORIGINAL_CASE_RECONCILE_REQUIRED");
      assert.equal(existing.caseId,prepared.caseId);
      assert.equal(existing.creationStatus,read(checkpoint).outcomes[0].actions.agent.status);
      assert.equal(existing.reusedCheckpoint,true);
      assert.deepEqual(readFileSync(checkpoint),submittedBytes);
      assert.deepEqual(requests,[]);
    }
    assert.equal((await continueCloudV3Start(checkpoint,client,options)).status,"PENDING");
    assert.deepEqual(requests,[]);
    if (index===10) {
      const originalReceipt=receipt;
      receipt={...receipt,derivedFrom:{...receipt.derivedFrom,runId:randomUUID()}};
      assert.equal((await continueCloudV3Start(checkpoint,client,{reconcile:true})).status,"PENDING");
      assert.deepEqual(requests,["GET /auth/session","GET /agent/requests/"+activeKey]);
      requests.length=0;
      receipt=originalReceipt;
    }
    assert.equal((await continueCloudV3Start(checkpoint,client,{reconcile:true})).taskId,receipt.id);
    assert.deepEqual(requests,["GET /auth/session","GET /agent/requests/"+activeKey]);
    assert.equal(read(checkpoint).submission.usage.remoteSparkRuns,index*4);
    if (index===2) {
      write(recordsPath,[...entries,{checkpoint}]);
      await prepare(file("skipped-case"),1);
      assert.throws(()=>readCloudV3Run(firstPath,{completionPath,recordsPath,nextPath:checkpoint}));
      const saved=readFileSync(checkpoint);
      const copied=read(checkpoint);
      copied.outcomes[0].taskId=evaluation.outcomes[0].taskId;
      write(checkpoint,copied);
      assert.throws(()=>readCloudV3Run(firstPath,{completionPath,recordsPath}),/不能复用其他案例/);
      writeFileSync(checkpoint,saved);
    }
    recordLocalCompletion(checkpoint,completion,reserveCny+1,definition,actorId);
    saveParent(checkpoint,definition);
    entries.push({checkpoint,completion});
    approvals.push(approvalDigest);
  }
  write(recordsPath,entries);
  const run=readCloudV3Run(firstPath,{completionPath,recordsPath});
  assert.equal(run.cases.length,20);
  assert.equal(run.cases.filter(item=>item.status==="LOCAL_MATCHED_ONLY").length,20);
  assert.equal(run.cases.filter(item=>item.status==="WAITING_FOR_SOURCE").length,0);
  assert.equal(run.cases[10].sourceCaseId,catalog[0].id);
  assert.equal(run.verifiedCloudCaseCount,0);
  assert.equal(run.nextCaseId,null);
  assert.equal(run.score.localOnlySuccesses,20);
  assert.equal(run.score.pendingCloudCases,20);
  assert.equal(run.score.cloudCoverage,0);
  assert.equal(run.score.reviewedCloudCompletionRate,null);
  assert.deepEqual(readFileSync(firstPath),original);
  await prepare(file("beyond-base-cases"),1);
  write(recordsPath,[entries[1],entries[0],...entries.slice(2)]);
  assert.throws(()=>readCloudV3Run(firstPath,{completionPath,recordsPath}),/上一例完成回执/);
});

test("a failed source removes only its own dependent case from the runnable sequence",()=>{
  const fullPlan=liveLifecyclePlan(20,{contractId:currentLiveLifecycleContract.id});
  const entries=fullPlan.selectedCases.slice(0,10).map((definition,index)=>({
    item:{caseId:definition.id},completion:index===0?{failure:{}}:{scope:"LOCAL_MATCHED_ONLY"},
  }));
  assert.equal(nextCloudV3Definition(fullPlan,entries).id,fullPlan.selectedCases[11].id);
});
