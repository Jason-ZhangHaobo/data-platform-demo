import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referenceSql } from "../../src/v2/context.mjs";
import { V2Client } from "../../src/v2/client.mjs";
import { createV2Server, PROJECT } from "../../src/v2/server.mjs";
import { runtimeConfig } from "../../src/v2/spark.mjs";
import { MetadataStore } from "../../src/v2/store.mjs";

test("local Spark reports a missing worker before creating a task or calling its model", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "shuduo-spark-readiness-"));
  const javaHome = join(root, "java");
  const python = join(root, "python");
  const worker = join(root, "src", "v2", "worker.py");
  mkdirSync(join(javaHome, "bin"), { recursive: true });
  mkdirSync(join(root, "src", "v2"), { recursive: true });
  writeFileSync(join(javaHome, "bin", "java"), "");
  writeFileSync(python, "");

  const env = {
    V2_LOCAL_DEVELOPMENT: "true",
    V2_RELEASE_SCHEDULER_MODE: "DISABLED",
    JAVA_HOME: javaHome,
    V2_PYTHON: python,
  };
  const store = new MetadataStore(join(root, "metadata.sqlite"));
  let modelCalls = 0;
  const { server } = createV2Server({
    root, env, store,
    generator: async () => { modelCalls++; throw new Error("unexpected model call"); },
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const client = new V2Client({ baseUrl: `http://127.0.0.1:${server.address().port}/api/v2` });

  assert.equal((await client.request("/status")).spark.available, false);
  await assert.rejects(client.request("/agent/tasks", {
    method: "POST",
    idempotencyKey: randomUUID(),
    body: { message: "计算虚构证券客户的资产", contextId: "holdings-t1", sql: referenceSql, language: "SPARK_SQL" },
  }), (error) => error.status === 503 && /Spark/.test(error.message));
  assert.equal(modelCalls, 0);
  assert.equal(store.list("agent", PROJECT).length, 0);
  assert.equal(store.list("run", PROJECT).length, 0);

  mkdirSync(worker);
  assert.equal(runtimeConfig(env, root).available, false);
  rmSync(worker, { recursive: true });
  writeFileSync(worker, "");
  assert.equal(runtimeConfig(env, root).available, true);
});
