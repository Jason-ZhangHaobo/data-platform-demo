import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getContext, validationFamilyForContext } from "../../src/v2/context.mjs";
import { normalizedServiceSourceRows, serviceHash } from "../../src/v2/data-services.mjs";
import { summarizePairedLifecycle,verifyComparisonBatch, verifyComparisonConsumption } from "../../scripts/holdings-comparison-delivery.mjs";

function sample(){
  const family=validationFamilyForContext("cash-change"),expectedRows=getContext("cash-change").expected;
  const release={id:randomUUID()},bundle={id:randomUUID(),digest:"a".repeat(64),
    manifest:{source:{revisionId:randomUUID(),runId:randomUUID()},files:{"tests.sql":{sha256:"c".repeat(64)}}}};
  const batch={id:randomUUID(),releaseId:release.id,sequence:1,packageId:bundle.id,packageDigest:bundle.digest,
    schedulerTriggered:true,clockMode:"WALL_CLOCK_TIMER",publicDeployed:false,status:"SUCCEEDED",
    engine:"Apache Spark",engineVersion:"3.5.9",mainSqlExecuted:true,testSqlValidation:{passed:true,sqlHash:"c".repeat(64)},
    fileHashes:{"tests.sql":"c".repeat(64)},source:structuredClone(bundle.manifest.source),
    validation:{passed:true,issues:[],contractId:family.id,regressions:family.contextIds.map(contextId=>({contextId,passed:true}))},
    rows:structuredClone(expectedRows),finishedAt:"2026-01-02T00:00:10.000Z"};
  const events=[{id:randomUUID(),releaseRunId:batch.id,releaseId:release.id,packageDigest:bundle.digest,
    type:"BATCH_SUCCEEDED",observedAt:"2026-01-02T00:00:11.000Z"}];
  return {batch,sequence:1,release,bundle,expectedRows,family,events};
}

test("paired downstream benchmark requires the original SQL, execution, exact amounts and successful monitoring",()=>{
  const input=sample();
  assert.equal(verifyComparisonBatch(input).rowCount,2);
  for(const change of [
    x=>{x.batch.source.revisionId=randomUUID();},x=>{x.batch.fileHashes["tests.sql"]="d".repeat(64);},
    x=>{x.batch.rows[0].available_cash="999999.00";},x=>{x.batch.testDouble=true;},
    x=>{x.events[0].releaseId=randomUUID();},x=>{x.events[0].observedAt="2026-01-02T00:00:09.000Z";},
  ]){const altered=structuredClone(input);change(altered);assert.throws(()=>verifyComparisonBatch(altered));}
});

test("lost local application issuance is reconciled and revoked without minting another token",async t=>{
  const directory=await mkdtemp(join(tmpdir(),"shuduo-paired-application-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const {batch,release,bundle,expectedRows}=sample(),versions=new Map(),apps=[];let grants=0,revocations=0;
  const request=async(route,body,action)=>{
    if(action==="CREATE_DAPI" || action==="CREATE_XAPI"){
      const id=randomUUID(),version={id:randomUUID(),configHash:"b".repeat(64),sourceReleaseRunId:batch.id,sourceReleaseId:release.id,
        sourcePackageDigest:bundle.digest,snapshotHash:serviceHash(normalizedServiceSourceRows(expectedRows)),steps:body.steps};
      versions.set(id,version);return {id,slug:body.slug,currentVersion:version};
    }
    if(action?.startsWith("TEST_")||action?.startsWith("PUBLISH_")){
      const id=route.split("/").at(-2),version=versions.get(id);
      return action.startsWith("TEST_")?{test:{status:"PASSED",versionId:version.id,configHash:version.configHash}}
        :{service:{id,slug:"fictional-service-"+id,publishedVersionId:version.id},version};
    }
    if(action==="ISSUE_TEST_APPLICATION"){grants++;apps.push({id:randomUUID(),name:body.name,serviceIds:body.serviceIds,status:"ACTIVE"});throw Error("LOST_FICTIONAL_ISSUE_RESPONSE");}
    if(route==="/data-services/applications"&&body===undefined)return apps;
    if(action==="REVOKE_TEST_APPLICATION"){assert.equal(route,"/data-services/applications/"+apps[0].id+"/revoke");revocations++;apps[0].status="REVOKED";return apps[0];}
    assert.fail("unexpected request");
  };
  await assert.rejects(verifyComparisonConsumption({request,origin:"http://127.0.0.1:3100",directory,batch,release,bundle,expectedRows}),/LOST_FICTIONAL_ISSUE_RESPONSE/);
  assert.equal(grants,1);assert.equal(revocations,1);
});

test("only comparable, distinct completed releases yield a time and operator-action comparison",()=>{
  function arm(kind){
    const isAgent=kind==="AGENT",dev=isAgent?["DELEGATE"]:["SAVE","RUN"],actions=[...dev,"REVIEW","REVOKE"];
    return {path:isAgent?"AGENT_LIVE":"MANUAL",status:"SUCCEEDED",actions,developmentActionCount:dev.length,
      firstCorrectMs:15,rehearsalReadyMs:20,fullElapsedMs:isAgent?55:48,
      operatorEvents:actions.map((action,i)=>({action,httpStatus:200,submittedMs:i*3,receivedMs:i*3+1})),
      source:{contextId:"cash-change",contractId:"family",inputDigest:"a".repeat(64),rowsDigest:"b".repeat(64)},
      delivery:{sourceKind:kind,releaseId:randomUUID(),
        milestones:{reviewRecordedMs:22,approvalRecordedMs:24,publishedMs:25,monitoringVerifiedMs:42,consumptionVerifiedMs:46},
        batches:[1,2].map(sequence=>({sequence,batchId:randomUUID(),eventId:randomUUID(),applicationId:randomUUID(),
          rowCount:2,resultDigest:"b".repeat(64),consumerRequests:15,successfulQueries:9,revoked:true}))}};
  }
  const manual=arm("MANUAL"),agent=arm("AGENT");
  assert.deepEqual(summarizePairedLifecycle(manual,agent),{elapsedMsAgentMinusManual:7,scriptedSubmissionsSaved:1,
    developmentSubmissionsSaved:1,commonDownstreamSubmissions:2,humanAuthoringAndReviewTimeMeasured:false});
  for(const mutate of [
    r=>{r.source.inputDigest="x";},r=>{r.delivery.releaseId=manual.delivery.releaseId;},
    r=>{r.delivery.batches[1].eventId=r.delivery.batches[0].eventId;},
    r=>{r.delivery.batches[1].revoked=false;},r=>{r.delivery.batches[0].consumerRequests--;},
    r=>{r.fullElapsedMs=40;},r=>{r.operatorEvents[0].receivedMs=80;},
    r=>{r.actions[1]="OTHER";r.operatorEvents[1].action="OTHER";},
  ]){
    const changed=structuredClone(agent);mutate(changed);
    assert.throws(()=>summarizePairedLifecycle(manual,changed));
  }
});
