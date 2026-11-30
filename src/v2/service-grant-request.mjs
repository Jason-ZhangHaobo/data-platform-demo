const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const isServiceGrantRequestId = value => typeof value === "string" && uuid.test(value);

export function serviceGrantRequestPath(requestId) {
  if (!isServiceGrantRequestId(requestId))
    throw Object.assign(new Error("审阅后的凭证签发需要 UUID 请求号"), {status:422,code:"INVALID_APPLICATION_REQUEST_ID"});
  return "/data-services/applications/requests/" + requestId;
}

export function serviceGrantReceipt(application) {
  const {id, name, status, serviceIds, versionGrants, createdAt, expiresAt} = application;
  return {application:{id,name,status,serviceIds,versionGrants,createdAt,expiresAt},token:null,tokenShownOnce:false};
}
