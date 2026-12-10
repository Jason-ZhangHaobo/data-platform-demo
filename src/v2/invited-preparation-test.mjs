import { isDeepStrictEqual } from "node:util";
import { checkedServicePreparation } from "./service-preparation-request.mjs";
import { serviceSession } from "./public-service-access.mjs";

export function preparationTestBinding(config, session, ingress, now, authorization, service) {
  if (authorization !== undefined || ingress !== "HTTP" || config?.sourceKind !== "AGENT_TASK" ||
      serviceSession(config, session, now)?.readOnly !== false) {
    throw Object.assign(Error("请在原受邀消费窗口准备接口。"), {status: 403, code: "PUBLIC_SERVICE_CLOSED"});
  }
  const preparation = {
    pilotId: config.pilotId,
    startsAt: new Date(config.startsAt).toISOString(),
    expiresAt: new Date(config.expiresAt).toISOString(),
    sourceReleaseRunId: config.plan.sourceReleaseRunId,
    versionId: service.currentVersion.id,
    configHash: service.currentVersion.configHash,
  };
  const binding = {
    ...preparation,
    owner: session.user.id,
    serviceId: service.id,
    taskId: config.plan.taskId,
    packageDigest: config.plan.packageDigest,
  };
  return {preparation, binding};
}

export function assertPreparationSelection(value, expected) {
  const preparation = checkedServicePreparation(value);
  if (!isDeepStrictEqual(preparation, expected)) {
    throw Object.assign(Error("接口版本、配置或准备窗口已变化，请重新核对本批记录。"), {
      status: 409,
      code: "SERVICE_PREPARATION_CHANGED",
    });
  }
}
