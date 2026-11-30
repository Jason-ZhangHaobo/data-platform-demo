import { isServiceGrantRequestId, serviceGrantRequestPath } from "../../src/v2/service-grant-request.mjs";

export type ReviewedGrantRequest = {requestId:string;serviceId:string;versionId:string};
type GrantReceipt = {application:{id:string;status:"ACTIVE"|"EXPIRED"|"REVOKED";serviceIds:string[];versionGrants:Record<string,string>};token:null;tokenShownOnce:false};

export function loadReviewedGrant(storageKey: string): ReviewedGrantRequest | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if ([value?.requestId, value?.serviceId, value?.versionId].every(isServiceGrantRequestId)) return value;
  } catch { /* Same-page recovery still works if storage is unavailable. */ }
}

export function saveReviewedGrant(storageKey: string, value?: ReviewedGrantRequest) {
  try {
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
  } catch { /* Storage is optional and never holds a credential. */ }
}

export async function readReviewedGrant(api:<T>(path:string)=>Promise<T>, request:ReviewedGrantRequest) {
  const result = await api<GrantReceipt>(serviceGrantRequestPath(request.requestId));
  const app = result?.application;
  if (result?.token !== null || result?.tokenShownOnce !== false || !isServiceGrantRequestId(app?.id) ||
      !["ACTIVE","EXPIRED","REVOKED"].includes(app.status) || app.serviceIds?.length !== 1 ||
      app.serviceIds[0] !== request.serviceId || app.versionGrants?.[request.serviceId] !== request.versionId)
    throw Error("原签发回执与所审阅的服务版本不一致，请核对原请求编号。");
  return app;
}
