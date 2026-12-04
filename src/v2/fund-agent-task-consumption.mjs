import { isDeepStrictEqual as same } from "node:util";
import { consumerDigest } from "./consumer-source.mjs";
import { serviceVersionConfigValid } from "./data-services.mjs";
import { fundAgentServiceSources } from "./fund-consumption-source.mjs";
import { fundDapiContract } from "./fund-dapi-contract.mjs";
import { distributionComposition } from "./distribution-services.mjs";

const invalid = () => Object.assign(new Error("基金 Agent 的原批次、固定接口版本或历史调用未确认"), {
  status: 409, code: "FUND_AGENT_CONSUMPTION_UNCONFIRMED",
});

export function fundPublicationPagination(checkedCalls) {
  const groups = new Map();
  for (const call of checkedCalls.toReversed()) {
    const page = call.verifiedFullPage;
    if (!page || call.rowCount === 0 || page.page > page.totalPages) continue;
    const key = JSON.stringify([call.applicationId,page.pageSize,page.total,page.totalPages]);
    const group = groups.get(key) ?? { pages:new Map(), totalPages:page.totalPages };
    if (!group.pages.has(page.page)) group.pages.set(page.page,call);
    groups.set(key,group);
  }
  for (const {pages,totalPages} of groups.values()) {
    if (pages.size !== totalPages) continue;
    const first = pages.get(1);
    return {paginationCoverage:{status:"COMPLETE",applicationId:first.applicationId},
      savedPageCall:{applicationId:first.applicationId,applicationStatus:first.applicationStatus,
        callIdDigest:consumerDigest(first.callId),resultHash:first.resultHash,rowCount:first.rowCount,finishedAt:first.finishedAt}};
  }
}

export async function fundAgentTaskConsumption({ store, project, agent, packageDigest, releaseId, callIdDigest, manager, timeUnitMs, batchId, fundSignedExecutionFor, privateSources, canReadService, publicationAttachment = false, reviewedSelection }) {
  const selection = { taskId: agent.id, packageDigest, releaseId };
  const scope = privateSources ? "PRIVATE_CLOUD_TEST" : "LOCAL_TEST_ONLY";
  if (publicationAttachment && (!privateSources || !batchId || callIdDigest !== undefined)) throw invalid();
  const sources = privateSources ?? (() => fundAgentServiceSources({ store, project, selection, timeUnitMs, fundSignedExecutionFor }));
  const original = sources();
  if (original.length !== 2) throw invalid();
  const byBatch = new Map(original.filter(run => batchId === undefined || run.id === batchId).map(run => [run.id, run.sourceEvidence]));
  if (!byBatch.size) throw invalid();
  const services = [];
  let matchingCount = 0;
  for (const service of manager.list()) {
    if (canReadService && !canReadService(service)) continue;
    if(reviewedSelection&&!reviewedSelection.versions.has(service.id))continue;
    const logs = manager.listCalls(service.id).filter(call => call.outcome === "SUCCEEDED" && call.statusCode === 200 &&
      (!reviewedSelection||reviewedSelection.applications.has(call.applicationId)));
    const exact = callIdDigest && logs.find(call => consumerDigest(call.id) === callIdDigest);
    if (callIdDigest && !exact) continue;
    const candidates = exact ? service.versions.filter(version => version.id === exact.serviceVersionId) :
      [service.publishedVersion, ...service.versions.filter(version => version.id !== service.publishedVersionId && version.status === "RETIRED")];
    const childrenFor = version => version.serviceType === "DAPI" ? [version] :
      (version.steps ?? []).map(step => store.get("data_service_version", step.dapiVersionId, project));
    const scoped = candidates.filter(value => value?.outputContractId === fundDapiContract.id &&
      (!reviewedSelection||reviewedSelection.versions.get(service.id)===value.id) &&
      childrenFor(value).some(child => child?.sourcePackageDigest === packageDigest && byBatch.has(child.sourceReleaseRunId)));
    const version = scoped.find(value => logs.some(call => call.serviceVersionId === value.id)) ?? scoped[0];
    if (!version) continue;
    matchingCount++;
    if (services.length >= 20) continue;
    const entry = { serviceId: service.id, serviceType: service.serviceType, name: service.name, versionId: version.id,
      configHash: version.configHash, status: "PENDING", sourceRunIds: [], releaseId, sourceKind: "AGENT",
      agentIndependentE2E: false, fundExposureComposition: false, notice: "等待这一个固定版本的非空授权调用。" };
    try {
      const children = childrenFor(version), batchId = children[0]?.sourceReleaseRunId, evidence = byBatch.get(batchId);
      if (!evidence || !serviceVersionConfigValid(version) || version.scope !== scope ||
          version.serviceType !== service.serviceType || children.some(child => !child || !serviceVersionConfigValid(child) ||
            child.outputContractId !== fundDapiContract.id || child.sourceReleaseRunId !== batchId ||
            child.sourceReleaseId !== releaseId || child.sourcePackageDigest !== packageDigest ||
            !same(child.sourceEvidence, evidence)) ||
          version.serviceType === "XAPI" && (children.length < 2 || children.some((child, i) => child.serviceId !== version.steps[i].dapiId))) throw invalid();
      if (version.serviceType === "XAPI" && !same(distributionComposition(children, version.steps),
        Object.fromEntries(["sourceEvidence", "outputContractId", "composition", "groupKeys", "joinKeys"].map(key => [key, version[key]])))) throw invalid();
      entry.sourceRunIds = [batchId];
      entry.source = { revisionId: evidence.revisionId, developmentRunId: evidence.developmentRunId,
        modelMode: evidence.modelMode, engineClassification: evidence.engineClassification, resultDigest: evidence.resultDigest,
        ...(privateSources ? {sourceReleaseRunId:batchId} : {}) };
      entry.sourceVersions = children.map(child => ({ serviceId: child.serviceId, versionId: child.id,
        configHash: child.configHash, snapshotHash: child.snapshotHash, fields: child.fields }));
      entry.fundExposureComposition = version.serviceType === "XAPI" &&
        fundDapiContract.fields.every(field => children.some(child => child.fields.includes(field.name)));
      const matching = (exact ? [exact] : logs.filter(call => call.serviceVersionId === version.id))
        .sort((left, right) => String(right.finishedAt).localeCompare(String(left.finishedAt)));
      if (matching.length > 10) throw invalid();
      entry.checkedCalls = [];
      for (const call of matching) {
        const proof = await manager.recheckFundCall(service.id, call.id, {publicationAttachment});
        if (!proof.verified || !proof.independentResultVerified) throw invalid();
        const app = manager.application(call.applicationId);
        entry.checkedCalls.push({ ...proof, applicationId: app.id, applicationStatus: app.status, finishedAt: call.finishedAt,
          page: call.parameters.page, pageSize: call.parameters.pageSize,
          ...(privateSources && ["SIGNED_AGENT_CONSUMPTION","BEARER_HTTP"].includes(call.invocationEvidence?.channel)
            ? {invocationChannel:call.invocationEvidence.channel} : {}) });
      }
      entry.call = entry.checkedCalls.find(call => call.rowCount > 0);
      if (entry.call) {
        entry.status = "VERIFIED";
        entry.notice = "原授权调用的分页结果、固定版本和独立基金预期一致。";
        if (publicationAttachment) Object.assign(entry,fundPublicationPagination(entry.checkedCalls));
      }
    } catch (error) {
      if (![400, 403, 404, 409, 422, 504].includes(error.status)) throw error;
      delete entry.call;
      delete entry.checkedCalls;
      entry.status = "NEEDS_ATTENTION";
      entry.notice = "原调用的结果、版本或授权未确认。";
    }
    services.push(entry);
  }
  if (!same(sources(), original)) throw invalid();
  const truncated = matchingCount > services.length;
  const checkedBatches = new Set(services.filter(entry=>entry.status==="VERIFIED" && entry.fundExposureComposition &&
    services.some(dapi=>dapi.serviceType==="DAPI" && dapi.status==="VERIFIED" &&
      dapi.sourceRunIds[0]===entry.sourceRunIds[0] && entry.sourceVersions.some(child=>child.versionId===dapi.versionId)))
    .map(entry=>entry.sourceRunIds[0]));
  const complete = !truncated && (privateSources ? [...byBatch.keys()].every(id=>checkedBatches.has(id)) : checkedBatches.size>0);
  return { protocol: privateSources ? "shuduo-private-fund-agent-consumption/v1" : "shuduo-local-fund-agent-consumption/v1", scope, taskId: agent.id,
    releaseId, packageDigest, ...(batchId ? (privateSources ? {sourceReleaseRunId:batchId} : {batchId}) : {}), sourceKind: "AGENT", outputContractId: fundDapiContract.id, status: complete ? "VERIFIED" : "PENDING",
    checkedAt: new Date().toISOString(), matchingCount, truncated, services,
    publicDeployed: false, externalSystemVerified: false, agentIndependentE2E: false,
    notice: "历史消费仅核对原批次的固定版本和调用结果。凭证状态以本次读取为准。" };
}
