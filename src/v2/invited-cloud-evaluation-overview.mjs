import { isAbsolute } from "node:path";
import { readCheckpoint } from "./live-lifecycle-checkpoint.mjs";

const manifestPaths = ["checkpoint", "completionPath", "nextPath", "nextCompletionPath", "recordsPath"];
const casesStatuses = new Set([
  "CLOUD_CHAIN_VERIFIED", "CLOUD_FAILURE_SETTLED", "HUMAN_ASSISTED_OR_NON_NATIVE", "PROVENANCE_UNCONFIRMED",
  "TEST_HARNESS", "ORIGINAL_CHECKPOINT", "SOURCE_VERIFIED", "SOURCE_FAILED", "WAITING_FOR_SOURCE", "NOT_STARTED",
]);
const stages = new Set([
  "PREPARED", "CREATION_UNCONFIRMED", "DEVELOPMENT_PENDING", "DELIVERY_PENDING", "DELIVERY_UNCONFIRMED",
  "REHEARSAL_PENDING", "REHEARSAL_UNCONFIRMED", "REHEARSAL_FAILURE_UNSETTLED", "REVIEW_PENDING", "CANCELLED",
  "PUBLICATION_UNCONFIRMED", "PUBLICATION_FAILURE_UNSETTLED", "MONITORING_PENDING", "MONITORING_UNCONFIRMED", "CONSUMPTION_PENDING",
  "CONSUMPTION_UNCONFIRMED", "COMPLETION_RECEIPT_PENDING",
]);
const publicationStages=new Set(["MONITORING_PENDING","MONITORING_UNCONFIRMED","PUBLICATION_FAILURE_UNSETTLED",
  "CONSUMPTION_PENDING","CONSUMPTION_UNCONFIRMED","COMPLETION_RECEIPT_PENDING"]);
export const maxInvitedPublicationAttachmentBytes=64*1024;
const fail=(status,message)=>Object.assign(Error(message),{status,publicMessage:message});

function readManifest(manifestPath) {
  const {state:manifest}=readCheckpoint(manifestPath,{privateFile:true});
  if(!manifest||typeof manifest!=="object"||Array.isArray(manifest)||!Object.hasOwn(manifest,"checkpoint")||
    Object.entries(manifest).some(([key,value])=>!manifestPaths.includes(key)||typeof value!=="string"||!isAbsolute(value)))
    throw fail(409,"本机评测的原检查点未通过核对。");
  return manifest;
}

export async function invitedCloudEvaluationOverview(manifestPath) {
  if (manifestPath === undefined) return;
  try {
    const {checkpoint,...paths}=readManifest(manifestPath);
    const {readCloudV3Run}=await import("./cloud-v3-run.mjs");
    const run=readCloudV3Run(checkpoint,{...paths,requireHttps:true});
    const current=run.cases.find(item=>item.caseId===run.nextCaseId);
    return {
      status:"VERIFIED", evidenceScope:"OFFLINE_INVITED_CLOUD_RECEIPTS",
      caseCount:run.expectedCaseCount, verifiedCaseCount:run.verifiedCloudCaseCount,
      directAutonomousSuccesses:run.score.directAutonomousSuccesses,
      directAutonomousCompletionRate:run.score.directAutonomousCompletionRate,
      targetRequired:run.score.requiredSuccesses, targetRate:run.score.targetRate, nextCaseId:run.nextCaseId,
      ...(publicationStages.has(current?.checkpointStage)&&{
        publicationAttachmentCheck:{caseId:current.caseId,maxBytes:maxInvitedPublicationAttachmentBytes}}),
      cases:run.cases.map(({caseId,status,checkpointStage,monitoringObservation})=>({caseId,
        status:casesStatuses.has(status)?status:"UNCONFIRMED",
        ...(checkpointStage!==undefined && {stage:stages.has(checkpointStage)?checkpointStage:"UNCONFIRMED"}),
        ...(monitoringObservation && {monitoringObservation:{
          observedAt:monitoringObservation.observedAt,
          batches:monitoringObservation.batches.map(({status,stage})=>({status,...(stage ? {stage} : {})})),
        }}),
      })),
    };
  } catch {
    // Paths and verifier diagnostics can contain private operator input.
    return {status:"UNCONFIRMED"};
  }
}

export async function inspectInvitedPublicationAttachment(manifestPath,body) {
  const {caseId,attachment}=body;
  if(Object.keys(body).length!==2||typeof caseId!=="string"||!/^v3-[a-z0-9-]{1,85}$/.test(caseId)||
    typeof attachment!=="string"||!attachment.length)throw fail(422,"请选择当前续接案例的原两批 JSON 回执。");
  if(Buffer.byteLength(attachment)>maxInvitedPublicationAttachmentBytes)throw fail(413,"原两批 JSON 回执超过 64 KiB。");
  let state;
  try {state=JSON.parse(attachment);}
  catch {throw fail(422,"无法读取 JSON。请选择下载的原两批回执。");}

  let original;
  try {
    const {checkpoint,...paths}=readManifest(manifestPath),{readCloudV3Cases}=await import("./cloud-v3-run.mjs");
    const run=readCloudV3Cases(checkpoint,paths),current=run.entries.at(-1);
    if(new URL(run.original.state.origin).protocol!=="https:"||current?.completion||current?.item.caseId!==caseId)
      throw fail(409,"当前续接案例已变化。请重新读取评测记录。");
    original=current.item;
  } catch(error) {
    if(error.status===409)throw error;
    throw fail(409,"本机评测的原检查点未通过核对。");
  }

  const {comparePublicationHistoryAttachment}=await import("./publication-history-file.mjs");
  try {
    const result=comparePublicationHistoryAttachment(original,{state,text:attachment});
    const {monitoring,batches,consumption,openAlerts}=result;
    return {caseId,evidenceScope:"OFFLINE_PUBLICATION_COMPARISON",monitoring,
      batches:batches.map((batch,index)=>{
        const observed=consumption?.batches[index];
        return {...batch,consumption:observed?{status:observed.status,dapiCount:observed.services[0].observedCalls,
          xapiCount:observed.services[1].observedCalls}:{status:"NOT_RECORDED"}};
      }),openAlerts,
      authenticatedReadbackRequired:true};
  } catch {
    throw fail(422,"附件与当前案例的原发布、批次或监控记录不一致。");
  }
}
