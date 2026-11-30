import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readServiceApplicationStatus, revokeServiceApplication } from "../../src/v2/service-revocation-client.mjs";

test("a lost revoke response is reconciled using one read and no second mutation", async () => {
  const id = randomUUID(), calls = [], app = { id, status: "REVOKED" };
  const result = await revokeServiceApplication({ request: async (path, options) => {
    calls.push([path, options?.method ?? "GET"]);
    if (options?.method === "POST") throw new TypeError("response lost");
    return [app];
  } }, id);
  assert.deepEqual(result, app);
  assert.deepEqual(calls, [["/data-services/applications/" + id + "/revoke", "POST"], ["/data-services/applications", "GET"]]);
});

test("an exact status is required and permission errors are preserved", async () => {
  const id = randomUUID(), app = { id, status: "ACTIVE" };
  await assert.rejects(readServiceApplicationStatus({ request: async () => [app, app] }, id), { code: "SERVICE_REVOCATION_UNCONFIRMED" });
  let writes = 0;
  await assert.rejects(revokeServiceApplication({ request: async (path, options) => {
    if (options?.method === "POST") { writes++; return { id: randomUUID(), status: "REVOKED" }; }
    return [app];
  } }, id), { code: "SERVICE_REVOCATION_UNCONFIRMED" });
  assert.equal(writes, 1);
  await assert.rejects(revokeServiceApplication({ request: async (path, options) => {
    assert.equal(options?.method, "POST");
    throw Object.assign(Error("explicitly forbidden"), { status: 403 });
  } }, id), { status: 403 });
});
