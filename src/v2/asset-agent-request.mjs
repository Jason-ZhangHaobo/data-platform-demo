export function isAssetAgentRequestId(value) {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

export function assetAgentRequestPath(requestId) {
  if (!isAssetAgentRequestId(requestId)) throw Error("资产问答恢复编号不合法");
  return `/assets/agent/requests/${requestId}`;
}
