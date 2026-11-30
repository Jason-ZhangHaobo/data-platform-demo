import { isServiceGrantRequestId } from "./service-grant-request.mjs";

const protocol = "shuduo-service-switch-request/v1";
const queryKeys = ["versionId", "expectedPublishedVersionId", "configHash"];
const keys = ["type", "serviceId", "requestId", ...queryKeys];
const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value,field));

export function validServiceSwitchRequest(value) {
  return exact(value,keys) && (value.type === "dapi" || value.type === "xapi") &&
    [value.serviceId,value.requestId,value.versionId,value.expectedPublishedVersionId].every(isServiceGrantRequestId) &&
    typeof value.configHash === "string" && /^[a-f0-9]{64}$/.test(value.configHash);
}

const invalid = () => Object.assign(Error("版本切换回查需要原服务、请求号和审阅版本"),
  {status:422,code:"INVALID_SERVICE_SWITCH_REQUEST"});

export function serviceSwitchRequestPath(request) {
  if (!validServiceSwitchRequest(request)) throw invalid();
  const {type,serviceId,requestId,...query}=request;
  return "/data-services/"+type+"s/"+serviceId+"/switch-requests/"+requestId+"?"+new URLSearchParams(query);
}

export function matchServiceSwitchRequest(path) {
  const match=/^\/api\/v2\/data-services\/(dapi|xapi)s\/([a-f0-9-]+)\/switch-requests\/([a-f0-9-]+)$/.exec(path);
  if (match && isServiceGrantRequestId(match[2]) && isServiceGrantRequestId(match[3]))
    return {type:match[1],serviceId:match[2],requestId:match[3]};
}

export function parseServiceSwitchRequest(lookup, params) {
  if (params.size !== queryKeys.length || !queryKeys.every(key=>params.getAll(key).length===1)) throw invalid();
  const request={...lookup,...Object.fromEntries(params)};
  if (!validServiceSwitchRequest(request)) throw invalid();
  return request;
}

export function serviceSwitchReadReceipt(request, service, receipt) {
  return {
    protocol, request, publishedVersionId: service.publishedVersionId ?? null,
    ...(receipt ? {state:"APPLIED",receipt:{id:receipt.id,appliedAt:receipt.createdAt}} : {state:"NOT_FOUND"}),
  };
}

export async function readServiceSwitchRequest(client, request) {
  const result=await client.request(serviceSwitchRequestPath(request));
  if (!exact(result,["protocol","request","publishedVersionId","state",...(result?.state==="APPLIED"?["receipt"]:[])]) ||
      result.protocol !== protocol || !validServiceSwitchRequest(result.request) ||
      !keys.every(key=>result.request[key]===request[key]) ||
      (result.publishedVersionId!==null && !isServiceGrantRequestId(result.publishedVersionId)) ||
      (result.state!=="NOT_FOUND" && (result.state!=="APPLIED" || !exact(result.receipt,["id","appliedAt"]) ||
        !isServiceGrantRequestId(result.receipt.id) || !Number.isFinite(Date.parse(result.receipt.appliedAt)))))
    throw Error("版本切换回执与原审阅请求不一致");
  return result;
}
