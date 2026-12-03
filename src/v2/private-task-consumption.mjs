import { serviceVersionConfigValid } from "./data-services.mjs";
import {assetQueryContract,assetQueryFields as assetFields} from './asset-query-contract.mjs';
import {validateDeliveryPackage} from "./delivery.mjs";
import {consumerDigest,validateConsumerSource} from "./consumer-source.mjs";

// Private, owner-authorized projection of persisted calls. No tokens, rows,
// parameters, rematerialization, model invocation or new consumer calls.
export async function privateTaskConsumption({ taskId, manualDeliveryTaskId, packageDigest, releaseId, callIdDigest, batchId, includeRetiredBatchVersions = false, registeredBatchCatalog = false, services, ownedService, getVersion, source, getRelease, getPackage, application, calls, recheckCall, callAttribution, scope = "PRIVATE_CLOUD_TEST",now=Date.now }) {
  if (!["PRIVATE_CLOUD_TEST", "LOCAL_TEST_ONLY"].includes(scope)) throw new Error("Unsupported consumption scope");
  const entries = [], limit = 20;
  const sourceField=manualDeliveryTaskId?'manualDeliveryTaskId':'sourceAgentTaskId',sourceId=manualDeliveryTaskId??taskId,identity=manualDeliveryTaskId?{manualDeliveryTaskId}:{taskId},matches=r=>r?.[sourceField]===sourceId&&(!manualDeliveryTaskId||r.sourceAgentTaskId===undefined);
  if(manualDeliveryTaskId&&(taskId!==undefined||!releaseId||scope!=='PRIVATE_CLOUD_TEST'))throw Error('Invalid manual consumption identity');
  if (callIdDigest !== undefined && (!releaseId || typeof callIdDigest !== "string" || !/^[a-f0-9]{64}$/.test(callIdDigest)))
    throw Error("Invalid exact consumption call");
  if (includeRetiredBatchVersions && (!batchId || !releaseId ||
      scope === "PRIVATE_CLOUD_TEST" && (!taskId || callIdDigest !== undefined || registeredBatchCatalog)))
    throw Error("Invalid frozen batch version history");
  if (registeredBatchCatalog && !includeRetiredBatchVersions) throw Error("Exact batch history is required");
  const selectedRelease=releaseId===undefined?undefined:getRelease(releaseId);
  const selectedMatches=releaseId===undefined||selectedRelease?.id===releaseId&&matches(selectedRelease)&&selectedRelease.packageDigest===packageDigest;
  const attribution=release=>({sourceKind:release.sourceKind??"AGENT",
    ...(release.sourceKind==="MANUAL"?{sourceAttribution:release.sourceAttribution??"ENGINEER_ASSISTED"}:{}),agentIndependentE2E:false});
  const exactCall = callIdDigest === undefined || !selectedMatches ? undefined : calls().find(call =>
    typeof call.id === "string" && typeof call.serviceVersionId === "string" && consumerDigest(call.id) === callIdDigest);
  const successfulReceipt = call => call.outcome === "SUCCEEDED" && call.statusCode === 200 && call.rowCount > 0;
  const candidatesFor = service => {
    if (service.status !== "PUBLISHED") return [];
    if (callIdDigest !== undefined)
      return exactCall?.serviceId === service.id ? [{service,root:getVersion(exactCall.serviceVersionId)}] : [];
    if (!includeRetiredBatchVersions || !selectedMatches) return [{service,root:service.publishedVersion}];
    // A batch catalog also needs cash components never called directly. Its
    // caller verifies page receipts across grants instead of choosing one call.
    if (registeredBatchCatalog) return (service.versions ?? []).filter(v=>['PUBLISHED','RETIRED'].includes(v.status)).map(root=>({service,root}));
    const savedCalls = calls(service.id);
    const roots = [service.publishedVersion];
    const retiredIds = new Set(savedCalls.filter(call=>successfulReceipt(call) && typeof call.serviceVersionId === "string")
      .map(call=>call.serviceVersionId));
    retiredIds.delete(service.publishedVersion?.id);
    for (const id of retiredIds) {
      const version = getVersion(id);
      if (version?.status === "RETIRED") roots.push(version);
    }
    return roots.map(root=>({service,root,savedCalls}));
  };
  let matchingCount = 0;
  for (const {service,root,savedCalls} of services.flatMap(candidatesFor)) {
    const historical = includeRetiredBatchVersions && root?.status === "RETIRED";
    if (!root || root.serviceId !== service.id || root.serviceType !== service.serviceType ||
        ((exactCall || includeRetiredBatchVersions) && !["PUBLISHED", "RETIRED"].includes(root.status))) continue;
    let children;
    try {
      children = root.serviceType === "XAPI" ? (Array.isArray(root.steps) ? root.steps.slice(0,5) : []).map(step => {
        ownedService(step.dapiId);
        const child = getVersion(step.dapiVersionId);
        return child?.serviceId === step.dapiId ? child : undefined;
      }) : [root];
    } catch (error) { if ([403,404].includes(error.status)) continue; throw error; }
    const related = children.filter(Boolean).some(v => {
      const release = getRelease(v.sourceReleaseId);
      return selectedMatches && matches(release) && v.sourcePackageDigest === packageDigest &&
        (releaseId===undefined||release.id===releaseId);
    });
    if (!related || batchId && !children.every(version=>version?.sourceReleaseRunId===batchId)) continue;
    const successful = c => c.serviceVersionId === root.id && successfulReceipt(c);
    const granted = c => {
      const app = application(c.applicationId);
      return app?.scope === scope && app.serviceIds?.includes(service.id) && ["ACTIVE", "REVOKED", "EXPIRED"].includes(app.status);
    };
    if (exactCall && (!successful(exactCall) || !granted(exactCall))) continue;
    matchingCount++;
    if (entries.length >= limit) continue;
    const entry = { serviceId: service.id, serviceType: service.serviceType, name: service.name,
      versionId: root.id, configHash: root.configHash, status: "PENDING", sourceRunIds: [],
      ...(includeRetiredBatchVersions ? {versionStatus:root.status} : {}),
      notice: "尚无当前发布版本的成功授权调用；测试或打开模块不算消费。" };
    try {
      if (!serviceVersionConfigValid(root) || !children.length || root.serviceType==="XAPI"&&(!Array.isArray(root.steps)||root.steps.length<2||root.steps.length>5) ||
          children.some(v => !v || !serviceVersionConfigValid(v) || !Array.isArray(v.fields) || v.fields.length>assetFields.length ||
            new Set(v.fields).size!==v.fields.length || v.fields.some(field=>!assetFields.includes(field)))) throw Object.assign(new Error(), {status:409, code:"SERVICE_VERSION_CORRUPT"});
      const sourceReleases=[],sourceRuns=[];
      const sources = children.map(v => {
        const run = source(v.sourceReleaseRunId), release = getRelease(run.releaseId);
        if (!matches(release) || run.packageDigest !== packageDigest || v.sourcePackageDigest !== packageDigest || v.sourceReleaseId !== release.id ||
          (releaseId!==undefined&&release.id!==releaseId))
          throw Object.assign(new Error(), {status:409, code:"MIXED_SOURCE_VERSIONS"});
        sourceReleases.push(release);
        sourceRuns.push(run);
        return run.id;
      });
      if (new Set(sourceReleases.map(release=>release.id)).size!==1||root.serviceType === "XAPI" && new Set(sources).size !== 1)
        throw Object.assign(new Error(), {status:409, code:"MIXED_SOURCE_VERSIONS"});
      entry.sourceRunIds = [...new Set(sources)];
      Object.assign(entry,attribution(sourceReleases[0]),{releaseId:sourceReleases[0].id});
      if(typeof getPackage==='function'){
        try{
          const run=sourceRuns[0],release=sourceReleases[0],bundle=getPackage(run.packageId),origin=validateDeliveryPackage(bundle,packageDigest).source,
            sourceKind=release.sourceKind??'AGENT';
          if(bundle.id!==release.packageId||bundle.digest!==packageDigest||!matches(release)||
            origin.projectId!==bundle.projectId||bundle.projectId!==run.projectId||run.projectId!==release.projectId||
            release.sourceRevisionId!==undefined&&release.sourceRevisionId!==origin.revisionId||
            (release.sourceCodeHash??release.sourceSqlHash)!==undefined&&(release.sourceCodeHash??release.sourceSqlHash)!==origin.sqlHash||
            sourceKind==='AGENT'&&origin.attribution!==undefined||sourceKind==='MANUAL'&&
              (manualDeliveryTaskId?origin.attribution?.kind!=='ENGINEER_AUTHORED'||origin.attribution.originAgentTaskId!==undefined||origin.attribution.agentIndependentE2E!==false:origin.attribution?.kind!=='ENGINEER_ASSISTED'||origin.attribution.originAgentTaskId!==taskId||origin.attribution.agentIndependentE2E!==false))throw Error('UNBOUND_SOURCE');
          entry.source=validateConsumerSource({schema:manualDeliveryTaskId?'shuduo-service-consumer-source/v2':'shuduo-service-consumer-source/v1',scope,sourceKind,...identity,...(manualDeliveryTaskId?{sourceAttribution:'ENGINEER_AUTHORED',agentIndependentE2E:false}:{}),
            revisionId:origin.revisionId,revisionHash:origin.sqlHash,developmentRunId:origin.runId,contextId:origin.contextId,
            validationContractId:origin.validationContractId,packageDigest,releaseId:release.id,sourceReleaseRunId:run.id});
        }catch{throw Object.assign(new Error(),{status:409,code:'CONSUMER_SOURCE_IDENTITY_UNAVAILABLE'});}
      }
      // Bounded immutable child references, not data rows or query parameters.
      // Consumers can independently check the exact versions and release batch
      // instead of trusting a top-level VERIFIED label or composition boolean.
      entry.sourceVersions = children.map((version,index)=>({serviceId:version.serviceId,versionId:version.id,configHash:version.configHash,
        releaseId:sourceReleases[index].id,sourceReleaseRunId:sources[index],packageDigest:version.sourcePackageDigest,
        sourceKind:sourceReleases[index].sourceKind??"AGENT",fields:assetFields.filter(field=>version.fields.includes(field))}));
      if(scope==='PRIVATE_CLOUD_TEST' && batchId && entry.source?.sourceKind==='AGENT' && entry.source.sourceReleaseRunId===batchId){
        const contract=assetQueryContract(service,root,children);
        if(contract)entry.queryContract=contract;
      }
      const fields = new Set(children.flatMap(v => v.fields ?? []));
      entry.fullAssetComposition = root.serviceType === "XAPI" && assetFields.every(field => fields.has(field));
      // A later restricted receipt should remain readable by exact ID, but
      // cannot stand in for or displace the ordinary batch evidence.
      const limited = call => call.customerAccessHash !== undefined || Object.hasOwn(application(call.applicationId) ?? {}, "customerAccess");
      const candidates = exactCall || registeredBatchCatalog ? [] : (savedCalls ?? calls(service.id)).filter(c=>successful(c) && granted(c))
        .sort((a,b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
      const call = exactCall ?? candidates.find(candidate=>!limited(candidate)) ?? candidates[0];
      if (historical && !call && !registeredBatchCatalog) { matchingCount--; continue; }
      if (call) {
        const proof = await recheckCall(service.id, call.id, exactCall || historical ? { pinnedVersionId: root.id } : undefined);
        if (proof.coverage !== (limited(call) ? "SINGLE_CUSTOMER" : undefined))
          throw Object.assign(new Error(), {status:409,code:"CONSUMPTION_SCOPE_UNCONFIRMED"});
        entry.status = proof.verified ? "VERIFIED" : "NEEDS_ATTENTION";
        entry.code = proof.verified ? "OK" : "CONSUMPTION_RESULT_MISMATCH";
        const evidence=exactCall && proof.verified ? callAttribution?.(call,root,entry.source) : undefined;
        entry.call = { ...proof, applicationId: call.applicationId, applicationStatus: application(call.applicationId).status, finishedAt: call.finishedAt,
          ...(evidence?{attribution:evidence}:{}) };
        entry.notice = proof.verified ? proof.coverage === "SINGLE_CUSTOMER"
          ? "单客户授权范围内的历史调用已核验，批次消费验收仍需独立证据。"
          : "历史授权调用结果与当前不可变快照对照通过；不表示应用现在仍获授权。"
          : "持久调用结果与当前快照不一致。";
      }
    } catch (error) {
      if (![400,403,404,409,422,504].includes(error.status)) throw error;
      entry.status = "NEEDS_ATTENTION"; entry.code = error.code ?? "CONSUMPTION_EVIDENCE_UNAVAILABLE";
      entry.notice = "来源、固定版本、快照或调用证据未通过，不能标记完成。";
    }
    entries.push(entry);
  }
  const truncated = matchingCount > limit;
  const verified = !truncated && entries.some(e => e.status === "VERIFIED" && e.fullAssetComposition === true && e.call?.coverage === undefined);
  const sourceKinds=[...new Set(entries.map(entry=>entry.sourceKind).filter(Boolean))];
  const sourceMetadata=selectedMatches&&selectedRelease?attribution(selectedRelease):sourceKinds.length===1?
    {sourceKind:sourceKinds[0],...(sourceKinds[0]==="MANUAL"?{sourceAttribution:manualDeliveryTaskId?"ENGINEER_AUTHORED":"ENGINEER_ASSISTED"}:{})}:{};
  return { protocol: manualDeliveryTaskId?"shuduo-private-manual-consumption/v1":scope === "LOCAL_TEST_ONLY" ? "shuduo-local-task-consumption/v1" : "shuduo-private-task-consumption/v1", ...identity, packageDigest,
    ...(releaseId===undefined?{}:{releaseId}),...(batchId ? {sourceReleaseRunId:batchId} : {}),...sourceMetadata,
    scope, status: verified ? "VERIFIED" : "PENDING", checkedAt: new Date(now()).toISOString(),
    services: entries, matchingCount, truncated, publicDeployed: false, externalSystemVerified: false, agentIndependentE2E: false,
    notice: "持久授权调用与现有快照的只读对照；不新增调用、不消耗限流，不等同外部客户端独立断言或自主E2E验收。" };
}
