import { isServiceGrantRequestId } from "./service-grant-request.mjs";

const applications = "/data-services/applications";
const statuses = new Set(["ACTIVE", "EXPIRED", "REVOKED"]);

function assertApplicationId(id) {
  if (!isServiceGrantRequestId(id)) throw Error("应用编号不合法");
}

export async function readServiceApplicationStatus(client, id) {
  assertApplicationId(id);
  const records = await client.request(applications);
  const matches = Array.isArray(records) ? records.filter(record => record?.id === id) : [];
  if (matches.length !== 1 || !statuses.has(matches[0].status))
    throw Object.assign(new Error("当前账号未能确认原应用状态"), { code: "SERVICE_REVOCATION_UNCONFIRMED" });
  return matches[0];
}

export async function revokeServiceApplication(client, id) {
  assertApplicationId(id);
  let failure;
  try {
    const app = await client.request(applications + "/" + id + "/revoke", { method: "POST", body: {} });
    if (app?.id === id && app.status === "REVOKED") return app;
  } catch (error) {
    if (error?.status >= 400 && error.status < 500 && ![408, 409, 429].includes(error.status)) throw error;
    failure = error;
  }
  const current = await readServiceApplicationStatus(client, id).catch(() => undefined);
  if (current?.status === "REVOKED") return current;
  throw Object.assign(new Error("撤销结果尚未确认。请先核对原应用状态。", { cause: failure }), {
    code: "SERVICE_REVOCATION_UNCONFIRMED",
  });
}
