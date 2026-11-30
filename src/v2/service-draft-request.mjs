import { isServiceGrantRequestId } from "./service-grant-request.mjs";

const protocol = "shuduo-service-draft-request/v1";
const typeValid = type => type === "dapi" || type === "xapi";
const slugValid = slug => typeof slug === "string" && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 3 && slug.length <= 48;
const digest = /^[a-f0-9]{64}$/;
const exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key));

export function serviceDraftRequestPath(type, requestId) {
  if (!typeValid(type) || !isServiceGrantRequestId(requestId))
    throw Object.assign(Error("草稿回查需要接口类型与原请求 UUID"), { status:422, code:"INVALID_SERVICE_DRAFT_REQUEST" });
  return "/data-services/" + type + "s/requests/" + requestId;
}

export function matchServiceDraftRequest(path) {
  const match = /^\/api\/v2\/data-services\/(dapi|xapi)s\/requests\/([a-f0-9-]+)$/.exec(path);
  if (match && isServiceGrantRequestId(match[2])) return { type: match[1], requestId: match[2] };
}

function validDraft(type, draft) {
  if (!exact(draft,["serviceId","slug","versionId","configHash",type==="dapi"?"sourceReleaseRunId":"steps"]) ||
      !isServiceGrantRequestId(draft.serviceId) || !isServiceGrantRequestId(draft.versionId) ||
      !slugValid(draft.slug) || !digest.test(draft.configHash ?? "")) return false;
  if (type === "dapi")
    return isServiceGrantRequestId(draft.sourceReleaseRunId);
  return Array.isArray(draft.steps) && draft.steps.length >= 2 &&
    draft.steps.length <= 5 && draft.steps.every(step => exact(step,["alias","dapiId","dapiVersionId"]) && typeof step.alias === "string" &&
      /^[a-z][a-z0-9_]{1,29}$/.test(step.alias) && isServiceGrantRequestId(step.dapiId) && isServiceGrantRequestId(step.dapiVersionId));
}

export function serviceDraftReceipt({ type, requestId }, service) {
  const base = { protocol, type, requestId };
  if (!service) return { ...base, state: "NOT_FOUND" };
  const version = service.versions.find(item => item.versionNumber === 1);
  const draft = { serviceId: service.id, slug: service.slug, versionId: version?.id, configHash: version?.configHash,
    ...(type === "dapi" ? { sourceReleaseRunId: version?.sourceReleaseRunId } :
      { steps: version?.steps?.map(({ alias, dapiId, dapiVersionId }) => ({ alias, dapiId, dapiVersionId })) }) };
  if (service.serviceType !== type.toUpperCase() || !validDraft(type,draft))
    throw Object.assign(Error("原接口草稿版本不完整"), { status:409, code:"SERVICE_DRAFT_RECEIPT_UNCONFIRMED" });
  return { ...base, state: "SAVED", draft };
}

export async function readServiceDraftRequest(client, { type, requestId }) {
  const result = await client.request(serviceDraftRequestPath(type, requestId));
  if (!exact(result,["protocol","type","requestId","state",...(result?.state==="SAVED"?["draft"]:[])]) ||
      result.protocol !== protocol || result.type !== type || result.requestId !== requestId ||
      (result.state !== "NOT_FOUND" && (result.state !== "SAVED" || !validDraft(type,result.draft))))
    throw Error("草稿回执与原请求不一致");
  return result;
}
