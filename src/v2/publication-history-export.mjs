import {consumerCanonical,consumerDigest,sourceDigest,validateConsumerSource} from "./consumer-source.mjs";
import {fundDapiContract} from "./fund-dapi-contract.mjs";

const binding = ["packageId", "packageDigest", "reviewDigest", "sourceKind", "sourceAgentTaskId", "sourceRunId"];
const pick = (row, keys) => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
export const publicationConsumptionProtocol = "shuduo-publication-consumption-observation/v1";
export const publicationAgentConsumptionProtocol = "shuduo-publication-agent-consumption-observation/v1";
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function validPublicationObservedCall(call) {
  const keys = ["type","versionId","applicationId","applicationStatus","callIdDigest","sourceDigest","rowsDigest","rowCount","finishedAt","paginationComplete"];
  return call && Object.keys(call).length === keys.length && keys.every(key => Object.hasOwn(call,key)) &&
    ["DAPI","XAPI"].includes(call.type) && [call.versionId,call.applicationId].every(uuid) &&
    ["ACTIVE","REVOKED","EXPIRED"].includes(call.applicationStatus) &&
    [call.callIdDigest,call.sourceDigest,call.rowsDigest].every(digest) &&
    Number.isInteger(call.rowCount) && call.rowCount > 0 && call.rowCount <= 100 &&
    typeof call.finishedAt === "string" && Number.isFinite(Date.parse(call.finishedAt)) &&
    typeof call.paginationComplete === "boolean";
}

function publicationCallSourceDigest(entry, release, batch) {
  if (release.fundBusinessDate) {
    const source = entry.source;
    if (entry.call.independentResultVerified !== true || source?.engineClassification !== "ISOLATED_SPARK_RECEIPTS" ||
        source.revisionId !== release.sourceRevisionId || source.developmentRunId !== release.sourceRunId ||
        source.modelMode !== release.modelMode || !digest(source.resultDigest)) return;
    return consumerDigest(consumerCanonical({
      protocol:"shuduo-publication-fund-source/v1",contractId:fundDapiContract.id,scope:release.scope,taskId:release.sourceAgentTaskId,
      releaseId:release.id,batchId:batch.id,packageDigest:release.packageDigest,businessDate:release.fundBusinessDate,
      revisionId:release.sourceRevisionId,revisionHash:release.sourceCodeHash,developmentRunId:release.sourceRunId,
      resultDigest:source.resultDigest,
    }));
  }
  let source;
  try { source = validateConsumerSource(entry.source); }
  catch { return; }
  if (source.scope !== release.scope || source.sourceKind !== release.sourceKind || source.taskId !== release.sourceAgentTaskId ||
      source.releaseId !== release.id || source.packageDigest !== release.packageDigest || source.developmentRunId !== release.sourceRunId ||
      source.revisionId !== release.sourceRevisionId || source.revisionHash !== release.sourceCodeHash ||
      source.sourceReleaseRunId !== batch.id) return;
  return sourceDigest(source);
}

function observedCall(entry, release, batch) {
  const {call} = entry;
  if (entry.status !== "VERIFIED" || call?.verified !== true || call.coverage !== undefined ||
      entry.releaseId !== release.id || entry.sourceKind !== "AGENT" || entry.sourceRunIds?.length !== 1 ||
      entry.sourceRunIds[0] !== batch.id || call.versionId !== entry.versionId ||
      call.configHash !== entry.configHash || !uuid(call.callId)) return;
  const verifiedSourceDigest = publicationCallSourceDigest(entry,release,batch);
  if (!verifiedSourceDigest) return;
  const pages = entry.paginationCoverage;
  const nativeCall = call.invocationChannel === "SIGNED_AGENT_CONSUMPTION"
    ? entry.checkedCalls?.find(item=>item.invocationChannel==="BEARER_HTTP"&&item.rowCount>0) : call;
  const saved = entry.savedPageCall ?? (nativeCall && {...nativeCall,callIdDigest:consumerDigest(nativeCall.callId)});
  if (!saved) return;
  const result = {type:entry.serviceType,versionId:entry.versionId,applicationId:saved.applicationId,applicationStatus:saved.applicationStatus,
    callIdDigest:saved.callIdDigest,sourceDigest:verifiedSourceDigest,rowsDigest:saved.resultHash,rowCount:saved.rowCount,finishedAt:saved.finishedAt,
    paginationComplete:entry.paginationHistoryTruncated !== true && pages?.status === "COMPLETE" && pages.applicationId === saved.applicationId};
  if (validPublicationObservedCall(result) && Date.parse(batch.finishedAt) <= Date.parse(saved.finishedAt)) return result;
}

export function observedFundAgentCalls(report,release,batch) {
  const receipts=report.agentReceipts ?? [];
  return receipts.flatMap(receipt=>{
    const binding=receipt.sourceBinding;
    if(receipt.state!=="COMPLETED"||receipt.agentInitiated!==true||receipt.externalSystemVerified!==false||!uuid(receipt.requestId)||
      !uuid(receipt.applicationId)||binding?.taskId!==release.sourceAgentTaskId||binding?.releaseId!==release.id||
      binding?.packageDigest!==release.packageDigest||binding?.sourceReleaseRunId!==batch.id||receipt.calls.length!==2) return [];
    const entries=[];
    const calls=receipt.calls.flatMap(call=>{
      const versionId=call.type==="DAPI"?receipt.dapiVersionId:receipt.xapiVersionId;
      const entry=report.services.find(value=>value.status==="VERIFIED"&&value.serviceType===call.type&&value.serviceId===call.serviceId&&
        value.versionId===versionId&&call.versionId===versionId&&value.sourceRunIds?.length===1&&value.sourceRunIds[0]===batch.id);
      const stored=entry?.checkedCalls?.find(value=>value.invocationChannel==="SIGNED_AGENT_CONSUMPTION"&&
        value.applicationId===receipt.applicationId&&consumerDigest(value.callId)===call.callIdDigest&&
        value.resultHash===call.rowsDigest&&value.rowCount===call.rowCount&&value.paginationUnit===call.paginationUnit);
      const source=stored&&publicationCallSourceDigest(entry,release,batch);
      if(!source || Date.parse(stored.finishedAt)<Date.parse(batch.finishedAt)) return [];
      entries.push(entry);
      return [{type:call.type,versionId,applicationStatus:stored.applicationStatus,callIdDigest:call.callIdDigest,
        sourceDigest:source,rowsDigest:call.rowsDigest,rowCount:call.rowCount,paginationUnit:call.paginationUnit,
        paginationDigest:call.paginationDigest,finishedAt:stored.finishedAt}];
    });
    if(calls.length!==2||calls[0].type!=="DAPI"||calls[1].type!=="XAPI"||!entries[1].fundExposureComposition||
      !entries[1].sourceVersions.some(child=>child.versionId===calls[0].versionId)||
      calls[0].applicationStatus!==calls[1].applicationStatus) return [];
    return [{requestDigest:consumerDigest(receipt.requestId),applicationId:receipt.applicationId,calls}];
  });
}

export async function publicationConsumptionObservation(history, loadBatch) {
  const {release,runs} = history;
  if (history.monitoringVerified !== true || release.scope !== "PRIVATE_CLOUD_TEST" || release.sourceKind !== "AGENT") return;
  const fund = Boolean(release.fundBusinessDate);
  const protocol = fund ? "shuduo-private-fund-agent-consumption/v1" : "shuduo-private-task-consumption/v1";
  const batches = [], agentBatches = [];
  for (const batch of runs) {
    let report;
    try { report = await loadBatch(batch.id); }
    catch (error) {
      if (![403,404,409,422,503].includes(error.status)) throw error;
    }
    const aligned = report?.protocol === protocol && report.scope === release.scope &&
      (!fund || report.outputContractId === fundDapiContract.id) &&
      report.taskId === release.sourceAgentTaskId && report.releaseId === release.id &&
      report.packageDigest === release.packageDigest && report.sourceReleaseRunId === batch.id && Array.isArray(report.services) && report.services.length <= 20;
    const status=!aligned ? "UNAVAILABLE" : report.truncated ? "TRUNCATED" : "READ";
    batches.push({batchId:batch.id,sequence:batch.sequence,status,
      calls:aligned ? report.services.flatMap(entry => observedCall(entry,release,batch) ?? []) : []});
    if(fund) agentBatches.push({batchId:batch.id,sequence:batch.sequence,
      status:aligned&&report.agentConsumptionRequestsTruncated?"TRUNCATED":status,
      delegations:aligned ? observedFundAgentCalls(report,release,batch) : []});
  }
  return {consumption:{protocol:publicationConsumptionProtocol,batches},
    ...(agentBatches.some(batch=>batch.delegations.length>0)
      ? {agentConsumption:{protocol:publicationAgentConsumptionProtocol,batches:agentBatches}} : {})};
}

// The saved-history reader has already verified the owner, approval, package,
// batches and monitor records. Keep only the fields needed for offline comparison.
export function publicationHistoryExport(history, consumption, agentConsumption) {
  const { release, runs, alerts, events, monitoringVerified } = history;
  return {
    readMode: "SAVED_HISTORY",
    monitoringVerified,
    release: pick(release, [...binding, "id", "scope", "status", "health", "sourceRevisionId", "sourceCodeHash", "verificationId", "runCount", "fundBusinessDate"]),
    runs: runs.map(run => ({
      ...pick(run, [...binding, "id", "releaseId", "sequence", "status", "schedulerTriggered", "durationMs", "triggeredAt", "finishedAt", "engine", "mainSqlExecuted"]),
      testSqlValidation: run.testSqlValidation && pick(run.testSqlValidation, ["passed"]),
      validation: run.validation && pick(run.validation, ["passed"]),
    })),
    alerts: alerts.map(alert => ({
      ...pick(alert, ["id", "status", "releaseId", "recoveryRunId"]),
      message: alert.status === "OPEN" ? "原发布有未解除告警" : "原发布告警已恢复",
    })),
    events: events.map(event => pick(event, ["id", "type", "status", "observedAt", "releaseId", "releaseRunId", "packageDigest"])),
    ...(consumption ? {consumption} : {}),
    ...(agentConsumption ? {agentConsumption} : {}),
  };
}
