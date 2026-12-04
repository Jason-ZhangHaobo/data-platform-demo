import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { cloudV3CheckpointCase } from "./cloud-v3-case-selection.mjs";
import { readCheckpoint, stop, uuid } from "./live-lifecycle-checkpoint.mjs";
import { publicationAgentConsumptionProtocol, publicationConsumptionProtocol, publicationHistoryExport, validPublicationObservedCall } from "./publication-history-export.mjs";
import { publicationHistoryDownloadPath } from "./publication-request.mjs";

const id = value => typeof value === "string" && uuid.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const time = value => typeof value === "string" ? Date.parse(value) : NaN;
const releaseStatuses = new Set(["WAITING_SCHEDULER", "RUNNING_CLOUD_TEST", "ACTIVE_CLOUD_TEST", "COMPLETED_CLOUD_TEST", "CANCELLED", "FAILED", "ROLLED_BACK"]);
const terminal = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const batchStatuses = new Set(["SCHEDULED", "QUEUED", "RUNNING", ...terminal]);
const bindings = ["packageId", "packageDigest", "reviewDigest", "sourceKind", "sourceAgentTaskId", "sourceRunId"];

function compareConsumption(consumption, runs, saved, invalid) {
  if (consumption?.protocol !== publicationConsumptionProtocol || Object.keys(consumption).length !== 2 ||
      !Array.isArray(consumption.batches) || consumption.batches.length !== 2) invalid();
  const seen = new Set();
  return consumption.batches.map((batch,index) => {
    const run = runs[index];
    if (batch?.batchId !== run.id || batch.sequence !== run.sequence || Object.keys(batch).length !== 4 ||
        !["READ","UNAVAILABLE","TRUNCATED"].includes(batch.status) || !Array.isArray(batch.calls) || batch.calls.length > 20 ||
        (batch.status === "UNAVAILABLE" && batch.calls.length)) invalid();
    for (const call of batch.calls) {
      if (!validPublicationObservedCall(call) || !(time(run.finishedAt) <= time(call.finishedAt)) || seen.has(call.callIdDigest)) invalid();
      seen.add(call.callIdDigest);
    }
    const proof = saved?.[run.id];
    const services = ["DAPI","XAPI"].map(type => {
      const observed = batch.calls.filter(call => call.type === type);
      const key = type.toLowerCase();
      const matchesSaved = proof && observed.some(call => call.sourceDigest === proof.sourceDigest &&
        call.callIdDigest === proof[key+"CallIdDigest"] && call.rowsDigest === proof[key+"RowsDigest"] && call.applicationStatus === "REVOKED");
      return {type,observedCalls:observed.length,revokedCalls:observed.filter(call=>call.applicationStatus==="REVOKED").length,
        completePaginationCalls:observed.filter(call=>call.paginationComplete).length,
        savedCall:!proof ? "NO_CHECKPOINT_EVIDENCE" : matchesSaved ? "MATCHED" : "NOT_OBSERVED"};
    });
    return {sequence:run.sequence,status:batch.status,services};
  });
}

function compareFundAgentConsumption(value,runs,external,invalid) {
  const exact=(obj,keys)=>obj&&typeof obj==="object"&&Object.keys(obj).length===keys.length&&keys.every(key=>Object.hasOwn(obj,key));
  if(!exact(value,["protocol","batches"])||value.protocol!==publicationAgentConsumptionProtocol||
    !Array.isArray(value.batches)||value.batches.length!==2||!external) invalid();
  const seen=new Set(external.batches.flatMap(batch=>batch.calls.map(call=>call.callIdDigest)));
  const requests=new Set();
  return value.batches.map((batch,index)=>{
    const run=runs[index];
    if(!exact(batch,["batchId","sequence","status","delegations"])||batch.batchId!==run.id||batch.sequence!==run.sequence||
      !["READ","UNAVAILABLE","TRUNCATED"].includes(batch.status)||!Array.isArray(batch.delegations)||batch.delegations.length>20||
      (batch.status==="UNAVAILABLE"&&batch.delegations.length)) invalid();
    let matchedExternal=0;
    for (const delegation of batch.delegations) {
      if(!exact(delegation,["requestDigest","applicationId","calls"])||!digest(delegation.requestDigest)||
        requests.has(delegation.requestDigest)||!id(delegation.applicationId)||!Array.isArray(delegation.calls)||delegation.calls.length!==2)invalid();
      requests.add(delegation.requestDigest);
      const [dapi,xapi]=delegation.calls;
      for (const [i,call] of delegation.calls.entries()) {
        if(!exact(call,["type","versionId","applicationStatus","callIdDigest","sourceDigest","rowsDigest","rowCount","paginationUnit","paginationDigest","finishedAt"])||
          call.type!==(i===0?"DAPI":"XAPI")||call.paginationUnit!==(i===0?"FUND_EXPOSURE_ROWS":"PORTFOLIO_DATE_GROUPS")||
          !id(call.versionId)||![call.callIdDigest,call.sourceDigest,call.rowsDigest,call.paginationDigest].every(digest)||
          !["ACTIVE","REVOKED","EXPIRED"].includes(call.applicationStatus)||!Number.isInteger(call.rowCount)||
          call.rowCount<1||call.rowCount>100||!instant(call.finishedAt)||!(time(run.finishedAt)<=time(call.finishedAt))||seen.has(call.callIdDigest))invalid();
        seen.add(call.callIdDigest);
      }
      if(dapi.versionId===xapi.versionId||dapi.sourceDigest!==xapi.sourceDigest||dapi.applicationStatus!==xapi.applicationStatus||
        !(time(dapi.finishedAt)<=time(xapi.finishedAt)))invalid();
      if(batch.status==="READ"&&external.batches[index].status==="READ"&&dapi.applicationStatus==="REVOKED"&&
        delegation.calls.every(call=>external.batches[index].calls.some(observed=>observed.type===call.type&&
          observed.applicationId===delegation.applicationId&&observed.versionId===call.versionId&&
          observed.sourceDigest===call.sourceDigest&&observed.applicationStatus==="REVOKED"&&observed.paginationComplete))) matchedExternal++;
    }
    return {sequence:run.sequence,status:batch.status,completedDelegations:batch.delegations.length,
      sameApplicationAndVersionsWithCompleteExternalPagination:matchedExternal};
  });
}

export function comparePublicationHistoryFile(checkpointPath, historyPath) {
  const { item } = cloudV3CheckpointCase(readCheckpoint(checkpointPath, { privateFile: true }).state);
  let file;
  try { file = readCheckpoint(historyPath); }
  catch { stop("请选择可读取的原发布监控 JSON 附件"); }
  return comparePublicationHistoryAttachment(item,file);
}

export function comparePublicationHistoryAttachment(item,{state,text}) {
  const publication = item.actions?.publication;
  const invalid = () => stop("附件与原发布、批次或已保存监控不一致，请核对同一发布的原回执");
  if (publication?.status !== "CONFIRMED" || !Array.isArray(publication.batchIds) || publication.batchIds.length !== 2 ||
      new Set(publication.batchIds).size !== 2 ||
      ![item.taskId, item.code?.revisionId, publication.id, publication.packageId, publication.sourceRunId,
        publication.verificationId, ...publication.batchIds].every(id) ||
      ![item.code.revisionHash, publication.packageDigest, publication.reviewDigest].every(digest))
    stop("原检查点尚未绑定已确认发布、代码版本和两个批次");

  const source = { id: publication.id, sourceAgentTaskId: item.taskId, sourceRevisionId: item.code.revisionId,
    sourceCodeHash: item.code.revisionHash, packageId: publication.packageId, packageDigest: publication.packageDigest,
    reviewDigest: publication.reviewDigest, sourceRunId: publication.sourceRunId, verificationId: publication.verificationId,
    scope: "PRIVATE_CLOUD_TEST", sourceKind: "AGENT", runCount: 2 };
  return {
    scope: "OFFLINE_ATTACHMENT_COMPARISON",
    attachmentSha256: createHash("sha256").update(text).digest("hex"),
    ...compareHistory(state,source,publication,item.consumption,invalid),
    authenticatedReadbackRequired: true,
  };
}

function compareHistory(value, source, publication, savedConsumption, invalid) {
  const { release, runs, alerts, events, monitoringVerified, consumption, agentConsumption } = value ?? {};
  if (value?.readMode !== "SAVED_HISTORY" || !releaseStatuses.has(release?.status) ||
      Object.entries(source).some(([key, value]) => release[key] !== value) ||
      (monitoringVerified !== undefined && typeof monitoringVerified !== "boolean") ||
      !Array.isArray(runs) || runs.length !== 2 || !Array.isArray(events) || !Array.isArray(alerts)) invalid();

  const ordered = publication.batchIds.map((batchId, index) => {
    const run = runs.find(row => row?.id === batchId && row.sequence === index + 1);
    const previous = publication.monitoringObservation?.batches?.find(row => row.id === batchId);
    if (!run || run.releaseId !== release.id || bindings.some(key => run[key] !== release[key]) ||
        !batchStatuses.has(run.status) || typeof run.schedulerTriggered !== "boolean" ||
        (run.status === "SCHEDULED" && run.schedulerTriggered) ||
        (["RUNNING", "SUCCEEDED"].includes(run.status) && !run.schedulerTriggered) ||
        (terminal.has(previous?.status) && run.status !== previous.status)) invalid();
    return run;
  });
  if (alerts.some(alert => !id(alert?.id) || !["OPEN", "RESOLVED"].includes(alert.status) ||
      (alert.releaseId !== undefined && alert.releaseId !== release.id))) invalid();

  const openAlerts = alerts.filter(alert => alert.status === "OPEN").length;
  if (monitoringVerified === true) {
    if (release.status !== "COMPLETED_CLOUD_TEST" || release.health !== "HEALTHY" || openAlerts) invalid();
    const observed = ordered.map(run => {
      const completed = events.filter(event => event?.type === "BATCH_SUCCEEDED" && event.releaseRunId === run.id);
      const [event] = completed;
      const triggeredAt = time(run.triggeredAt), finishedAt = time(run.finishedAt), observedAt = time(event?.observedAt);
      if (run.status !== "SUCCEEDED" || run.engine !== "Apache Spark" || run.mainSqlExecuted !== true ||
          run.testSqlValidation?.passed !== true || run.validation?.passed !== true || completed.length !== 1 ||
          !id(event?.id) || event.releaseId !== release.id || event.packageDigest !== release.packageDigest ||
          event.status !== "SUCCEEDED" || !Number.isFinite(observedAt) || !(triggeredAt <= finishedAt && finishedAt <= observedAt) ||
          (publication.approvalTiming && !(time(publication.approvalTiming.approvedAt) <= triggeredAt))) invalid();
      return event;
    });
    if (observed[0].id === observed[1].id || time(observed[0].observedAt) > time(ordered[1].triggeredAt) ||
        (publication.monitoring &&
        (publication.monitoring.length !== 2 || observed.some((event, index) => {
          const previous = publication.monitoring[index];
          return previous?.batchId !== event.releaseRunId || previous.eventId !== event.id || previous.observedAt !== event.observedAt;
        })))) invalid();
  } else if (publication.monitoring) invalid();
  if (consumption !== undefined && monitoringVerified !== true) invalid();
  const consumptionBatches = consumption === undefined ? undefined : compareConsumption(consumption,ordered,savedConsumption,invalid);
  if(agentConsumption!==undefined&&(!date(release.fundBusinessDate)||monitoringVerified!==true))invalid();
  const agentBatches=agentConsumption===undefined?undefined:compareFundAgentConsumption(agentConsumption,ordered,consumption,invalid);

  return {
    releaseStatus: release.status,
    monitoring: monitoringVerified === true ? "MATCHED" : openAlerts || ordered.some(run => run.status === "FAILED") ? "NEEDS_ATTENTION" : "UNCONFIRMED",
    batches: ordered.map(({sequence,status,schedulerTriggered}) => ({sequence,status,schedulerTriggered})),
    ...(consumptionBatches ? {consumption:{scope:"OFFLINE_PLATFORM_OBSERVATION",batches:consumptionBatches}} : {}),
    ...(agentBatches ? {agentConsumption:{scope:"OFFLINE_PLATFORM_OBSERVATION",batches:agentBatches}} : {}),
    openAlerts,
  };
}

const optional = (value, check) => value === undefined || check(value);
const boolean = value => typeof value === "boolean";
const date = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time(value)) &&
  new Date(value).toISOString().slice(0,10) === value;
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(time(value));
const passed = value => value !== null && typeof value === "object" && optional(value.passed,boolean);
const malformedAttachment = () => stop("服务端附件与所选发布、批次或导出格式不一致");

export async function readPublicationHistoryAttachment(client, taskId, selector) {
  const path = publicationHistoryDownloadPath(taskId,selector);
  if (![taskId,selector.sourceRunId,selector.verificationId,selector.releaseId].every(id))
    stop("下载原附件需要确切任务、运行、演练及发布编号");
  const bytes = await client.request(path,{attachmentFilename:`shuduo-publication-${selector.releaseId}.json`});
  let attachment;
  try { attachment = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
  catch { malformedAttachment(); }
  const {release,runs,alerts,events,consumption,agentConsumption} = attachment ?? {};
  if (![release?.packageId,release?.sourceRevisionId].every(id) ||
      ![release.reviewDigest,release.sourceCodeHash].every(digest) ||
      !["PENDING","OBSERVING","HEALTHY","CRITICAL","RECOVERED_WITH_FAILURE","STOPPED"].includes(release.health) ||
      !optional(release.fundBusinessDate,date) || !Array.isArray(runs) || runs.length !== 2 ||
      !runs.every(run => id(run?.id) && optional(run.durationMs,n=>Number.isSafeInteger(n)&&n>=0) &&
        optional(run.triggeredAt,instant) && optional(run.finishedAt,instant) &&
        optional(run.engine,engine=>engine==="Apache Spark") && optional(run.mainSqlExecuted,boolean) &&
        optional(run.testSqlValidation,passed) && optional(run.validation,passed)) ||
      runs[0].id === runs[1].id || !Array.isArray(alerts) || !alerts.every(alert=>alert && optional(alert.recoveryRunId,id)) ||
      !Array.isArray(events) || !events.every(event=>id(event?.id) && event.releaseId===selector.releaseId &&
        ["BATCH_SUCCEEDED","BATCH_FAILED"].includes(event.type) && event.type === "BATCH_"+event.status &&
        runs.some(run=>run.id===event.releaseRunId) && event.packageDigest===selector.packageDigest && instant(event.observedAt)))
    malformedAttachment();
  const source = { id:selector.releaseId,sourceAgentTaskId:taskId,sourceKind:"AGENT",scope:"PRIVATE_CLOUD_TEST",
    sourceRunId:selector.sourceRunId,packageDigest:selector.packageDigest,verificationId:selector.verificationId,runCount:2 };
  const batchIds = runs.map(run=>run.id);
  const {agentConsumption:verifiedAgentConsumption}=compareHistory(attachment,source,{batchIds},undefined,malformedAttachment);
  if (!isDeepStrictEqual(attachment,JSON.parse(JSON.stringify(publicationHistoryExport(attachment,consumption,agentConsumption)))))
    malformedAttachment();
  return {bytes,attachment,sha256:createHash("sha256").update(bytes).digest("hex"),
    ...(verifiedAgentConsumption?{agentConsumption:verifiedAgentConsumption}:{})};
}
