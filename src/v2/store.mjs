import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export class MetadataStore {
  constructor(path, { readOnly = false, now = Date.now } = {}) {
    this.now = now;
    if (!readOnly) mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { readOnly });
    if (readOnly) return;
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS documents(kind TEXT NOT NULL,id TEXT PRIMARY KEY,project TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS documents_project_kind ON documents(project,kind); CREATE TABLE IF NOT EXISTS idempotency(key TEXT PRIMARY KEY, signature TEXT NOT NULL, result_id TEXT NOT NULL);",
    );
  }
  list(kind, project) {
    return this.db
      .prepare(
        "SELECT data FROM documents WHERE kind=? AND project=? ORDER BY rowid DESC",
      )
      .all(kind, project)
      .map((r) => JSON.parse(r.data));
  }
  get(kind, id, project) {
    const r = this.db
      .prepare("SELECT data FROM documents WHERE kind=? AND id=? AND project=?")
      .get(kind, id, project);
    return r ? JSON.parse(r.data) : undefined;
  }
  create(kind, project, data) {
    const item = {
      ...data,
      id: randomUUID(),
      projectId: project,
      createdAt: new Date(this.now()).toISOString(),
      version: 1,
    };
    this.db
      .prepare("INSERT INTO documents(kind,id,project,data) VALUES(?,?,?,?)")
      .run(kind, item.id, project, JSON.stringify(item));
    return item;
  }
  update(kind, id, project, patch, { expectedVersion } = {}) {
    const old = this.get(kind, id, project);
    if (!old) return undefined;
    if (expectedVersion !== undefined && old.version !== expectedVersion)
      throw Object.assign(new Error("记录已更新，请刷新后重试"), { status: 409, code: "STALE_DOCUMENT_VERSION" });
    const item = {
      ...old,
      ...patch,
      id,
      projectId: project,
      version: old.version + 1,
      updatedAt: new Date(this.now()).toISOString(),
    };
    const change = this.db
      .prepare(
        "UPDATE documents SET data=?,version=version+1 WHERE kind=? AND id=? AND project=? AND version=?",
      )
      .run(JSON.stringify(item), kind, id, project, old.version);
    if (!change.changes)
      throw Object.assign(new Error("记录已更新，请刷新后重试"), {
        status: 409,
      });
    return item;
  }
  deduplicatedId(key, signature) {
    const row = this.db.prepare("SELECT result_id, signature FROM idempotency WHERE key=?").get(key);
    return signature === undefined || row?.signature === signature ? row?.result_id : undefined;
  }
  // Keep the entire metadata mutation synchronous so observers see one commit.
  transaction(write) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = write();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw e;
    }
  }
  deduplicate(key, signature, create) {
    return this.transaction(() => {
      const prior = this.db
        .prepare("SELECT * FROM idempotency WHERE key=?")
        .get(key);
      if (prior) {
        if (prior.signature !== signature)
          throw Object.assign(new Error("相同幂等键不能用于不同请求"), {
            status: 409,
          });
        return { id: prior.result_id, replayed: true };
      }
      const item = create();
      this.db
        .prepare("INSERT INTO idempotency VALUES(?,?,?)")
        .run(key, signature, item.id);
      return { id: item.id, replayed: false };
    });
  }
  interruptPending(project, { preserveDurableReleaseRuns = false } = {}) {
    for (const kind of [
      "run",
      "python_run",
      "agent",
      "agent_delivery_task",
      "manual_delivery_task",
      "delivery_verification",
      "service_agent_plan",
      "ingestion_agent_plan",
      "realtime_agent_plan",
      "asset_agent_task",
      "quality_agent_plan",
      "security_agent_plan",
      "report_agent_plan",
      "ops_agent_diagnosis",
      "agent_intent",
      "agent_tool_invocation",
      "offline_sync_run",
      "stream_run",
      "release",
      "release_run",
    ])
      for (const item of this.list(kind, project))
        if (
          (["QUEUED", "RUNNING", "DEPLOYING"].includes(item.status) ||
            (kind === "agent_tool_invocation" &&
              ["CLAIMED", "TASK_CREATED"].includes(item.status))) &&
          !(kind === "release_run" && item.status === "SCHEDULED") &&
          !(kind === "run" && item.mode === "DURABLE_REMOTE_SUBMISSION" && item.remoteSubmission?.prepared?.job?.jobId) &&
          !(kind === "agent" && item.executionMode === "DURABLE_SQL_AGENT_V1") &&
          !(kind === "service_agent_plan" && item.executionMode === "DURABLE_PRIVATE_SERVICE_AGENT_V1") &&
          !(kind === "report_agent_plan" && item.executionMode === "SOURCE_BOUND_REPORT_AGENT_V1" && item.sourceBinding) &&
          !(["agent_delivery_task", "delivery_verification"].includes(kind) && item.mode === "DURABLE_AGENT_DELIVERY_V1") &&
          !(["manual_delivery_task", "delivery_verification"].includes(kind) && item.mode === "DURABLE_MANUAL_DELIVERY_V1") &&
          !(kind === "release_run" && item.mode === "DURABLE_PRIVATE_RELEASE_V1" && item.remoteSubmission?.prepared?.job?.jobId) &&
          !(
            preserveDurableReleaseRuns &&
            kind === "release_run" &&
            item.status === "RUNNING" &&
            item.mode === "CLOUD_DURABLE_SCHEDULE" &&
            typeof item.leaseExpiresAt === "string"
          )
        )
          this.update(kind, item.id, project, {
            status: "INTERRUPTED",
            error: "服务已重启，该任务未完成。请检查记录后重新发起。",
          });
  }
  close() {
    this.db.close();
  }
}
