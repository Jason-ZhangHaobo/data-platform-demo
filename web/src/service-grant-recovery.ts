import { isServiceGrantRequestId, serviceGrantRequestPath } from "../../src/v2/service-grant-request.mjs";
import type { ServiceDraftType } from "../../src/v2/service-draft-request.mjs";
import { validServiceSwitchRequest, type ServiceSwitchRequest } from "../../src/v2/service-switch-request.mjs";
export { readServiceSwitchRequest, type ServiceSwitchRequest, type ServiceSwitchReadReceipt } from "../../src/v2/service-switch-request.mjs";
export { readServiceDraftRequest, serviceDraftRequestPath, type ServiceDraftReceipt } from "../../src/v2/service-draft-request.mjs";
export { readServiceApplicationStatus, revokeServiceApplication } from "../../src/v2/service-revocation-client.mjs";

type VersionMap = Record<string, string>;
export type ReviewedGrantRequest = {requestId:string;serviceId:string;versionId:string;additionalVersions?:VersionMap};
type GrantReceipt = {application:{id:string;status:"ACTIVE"|"EXPIRED"|"REVOKED";serviceIds:string[];versionGrants:Record<string,string>};token:null;tokenShownOnce:false};

export function reviewedGrantVersions(request:ReviewedGrantRequest):VersionMap {
  return {[request.serviceId]:request.versionId,...request.additionalVersions};
}

export function matchesReviewedGrant(app:{serviceIds:string[];versionGrants?:VersionMap}, request:ReviewedGrantRequest) {
  const versions = reviewedGrantVersions(request), ids = Object.keys(versions);
  return Array.isArray(app.serviceIds) && app.serviceIds.length===ids.length &&
    Object.keys(app.versionGrants??{}).length===ids.length &&
    ids.every(id=>app.serviceIds.includes(id)&&app.versionGrants?.[id]===versions[id]);
}

export function loadReviewedGrant(storageKey: string): ReviewedGrantRequest | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (![value?.requestId, value?.serviceId, value?.versionId].every(isServiceGrantRequestId)) return;
    const {requestId,serviceId,versionId,additionalVersions}=value;
    if (additionalVersions===undefined) return {requestId,serviceId,versionId};
    if (!additionalVersions||typeof additionalVersions!=="object"||Array.isArray(additionalVersions)) return;
    const entries=Object.entries(additionalVersions), versions:VersionMap={};
    if (entries.length>19) return;
    for(const [id,version] of entries) {
      if(id===serviceId||!isServiceGrantRequestId(id)||!isServiceGrantRequestId(version)) return;
      versions[id]=version;
    }
    return {requestId,serviceId,versionId,additionalVersions:versions};
  } catch { /* Same-page recovery still works if storage is unavailable. */ }
}

export function saveReviewedGrant(storageKey: string, value?: ReviewedGrantRequest) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch { /* Storage is optional and never holds a credential. */ }
}

export function loadPendingRevocation(storageKey: string) {
  try {
    const id=sessionStorage.getItem(storageKey);
    if (isServiceGrantRequestId(id)) return id;
  } catch { /* The current page still retains its pending state. */ }
}

export function savePendingRevocation(storageKey: string, id?: string) {
  try {
    if (id) sessionStorage.setItem(storageKey,id);
    else sessionStorage.removeItem(storageKey);
  } catch { /* This marker contains only the application ID. */ }
}

export type PendingServiceDraft = {type:ServiceDraftType;requestId:string;input:Record<string,unknown>};
export function loadPendingServiceDraft(storageKey:string):PendingServiceDraft|undefined {
  try {
    const value=JSON.parse(sessionStorage.getItem(storageKey)??"null"),type=value?.type,input=value?.input;
    if((type!=="dapi"&&type!=="xapi")||!isServiceGrantRequestId(value.requestId)||!input||typeof input!=="object"||Array.isArray(input)||
      typeof input.name!=="string"||input.name.length>80||typeof input.slug!=="string"||input.slug.length>48)return;
    const allowed=["name","slug","timeoutMs","rateLimitPerMinute",...(type==="dapi"?["sourceReleaseRunId","fields"]:["steps"])];
    if(Object.keys(input).some(key=>!allowed.includes(key))||
      ["timeoutMs","rateLimitPerMinute"].some(key=>Object.hasOwn(input,key)&&!Number.isSafeInteger(input[key])))return;
    if(type==="dapi" && (!isServiceGrantRequestId(input.sourceReleaseRunId) || !Array.isArray(input.fields) ||
      input.fields.length>32 || input.fields.some((field:unknown)=>typeof field!=="string"||field.length>100)))return;
    if(type==="xapi" && (!Array.isArray(input.steps)||input.steps.length<2||input.steps.length>5||
      input.steps.some((step:Record<string,unknown>)=>!step||Object.keys(step).length!==3||typeof step.alias!=="string"||step.alias.length>30||
        !isServiceGrantRequestId(step.dapiId)||!isServiceGrantRequestId(step.dapiVersionId))))return;
    return {type,requestId:value.requestId,input};
  } catch { /* Avoid using stale or unreadable request data. */ }
}

export function savePendingServiceDraft(storageKey:string,value?:PendingServiceDraft) {
  try {
    if(value)sessionStorage.setItem(storageKey,JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch { /* The current page still retains its pending request. */ }
}

export function loadServiceSwitchRequest(storageKey:string) {
  try {
    const request=JSON.parse(sessionStorage.getItem(storageKey)??"null");
    if (validServiceSwitchRequest(request)) return request;
  } catch { /* The current page can still read back the original request. */ }
}

export function saveServiceSwitchRequest(storageKey:string,request?:ServiceSwitchRequest) {
  try {
    if(request)sessionStorage.setItem(storageKey,JSON.stringify(request));
    else sessionStorage.removeItem(storageKey);
  } catch { /* The same-page fallback uses the pending state. */ }
}

export async function readReviewedGrant(api:<T>(path:string)=>Promise<T>, request:ReviewedGrantRequest) {
  const result = await api<GrantReceipt>(serviceGrantRequestPath(request.requestId));
  const app = result?.application;
  if (result?.token !== null || result?.tokenShownOnce !== false || !isServiceGrantRequestId(app?.id) ||
      !["ACTIVE","EXPIRED","REVOKED"].includes(app.status) || !matchesReviewedGrant(app,request))
    throw Error("原签发回执与所审阅的服务版本不一致，请核对原请求编号。");
  return app;
}

type GrantVersion = {id:string;outputContractId?:string;sourceReleaseRunId?:string;snapshotHash?:string;
  steps?:{dapiId:string;dapiVersionId:string}[]};
type GrantService = {id:string;status:string;serviceType:"DAPI"|"XAPI";publishedVersion?:GrantVersion;versions:GrantVersion[]};

export function customerGrantBatch(service:GrantService|undefined, dapis:GrantService[]) {
  const version=service?.publishedVersion;
  if (!version||service?.status!=="PUBLISHED"||version.outputContractId) return;
  const sources=service.serviceType==="DAPI"?[version]:version.steps?.map(step=>
    dapis.find(dapi=>dapi.id===step.dapiId)?.versions.find(child=>child.id===step.dapiVersionId));
  const first=sources?.[0];
  if (first?.sourceReleaseRunId&&first.snapshotHash&&sources?.every(source=>source&&
      !source.outputContractId&&source.sourceReleaseRunId===first.sourceReleaseRunId&&source.snapshotHash===first.snapshotHash))
    return first.sourceReleaseRunId+":"+first.snapshotHash;
}
