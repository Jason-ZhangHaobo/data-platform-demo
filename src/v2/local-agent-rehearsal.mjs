import { validateDeliveryPackage } from "./delivery.mjs";
import { assertSyncSqlRehearsal, matchesStoredHoldingsRehearsal } from "./delivery-runner.mjs";

export function interruptedLocalAgentRehearsal(task) {
  return task?.mode === "VERIFIED_ARTIFACT_ORCHESTRATION" && task.status === "INTERRUPTED" &&
    task.stage === "FILE_REHEARSAL_RUNNING" && typeof task.verificationId === "string";
}

export function finishLocalAgentRehearsal({ store, project, task, verification, receipt }) {
  const recovered = task.status === "INTERRUPTED";
  const finishedAt = recovered ? verification.finishedAt : new Date().toISOString();
  store.db.exec("BEGIN IMMEDIATE");
  try {
    if (recovered) {
      if (store.get("delivery_verification", verification.id, project)?.version !== verification.version)
        throw new Error("原文件演练回执已变化");
    } else if (!store.update("delivery_verification", verification.id, project, {
        ...receipt, scheduledFor: verification.scheduledFor, status: "SUCCEEDED", published: false, fullLifecycleE2E: false, finishedAt,
      }, { expectedVersion: verification.version })) throw new Error("原文件演练回执缺失");
    if (!store.update("agent_delivery_task", task.id, project, {
      status: "SUCCEEDED", stage: "AWAITING_ENGINEER_REVIEW", actualExecution: true,
      verificationId: verification.id, finishedAt, error: undefined,
      ...(recovered ? { recoveredFromStoredVerification: true } : {}),
      notice: "文件演练已通过。发布前须由工程师审阅确切版本。",
    }, { expectedVersion: task.version })) throw new Error("原交付任务缺失");
    store.db.exec("COMMIT");
  } catch (error) {
    if (store.db.isTransaction) store.db.exec("ROLLBACK");
    throw error;
  }
}

export function recoverLocalAgentRehearsal({ store, project, task, assertSource }) {
  if (!interruptedLocalAgentRehearsal(task) || task.signedPackageDigest ||
      typeof task.packageId !== "string" || typeof task.sourceRunId !== "string" ||
      typeof task.sourceAgentTaskId !== "string") return;
  const verification = store.get("delivery_verification", task.verificationId, project);
  const bundle = store.get("delivery_package", task.packageId, project);
  const source = bundle?.manifest?.source;
  if (verification?.status !== "SUCCEEDED" || verification.agentDeliveryTaskId !== task.id ||
      verification.packageId !== bundle?.id || verification.packageDigest !== task.packageDigest ||
      bundle?.digest !== task.packageDigest || !source || source.projectId !== project ||
      source.fundLookthrough || source.outputContract || source.runId !== task.sourceRunId ||
      source.revisionId !== task.sourceRevisionId || source.sqlHash !== task.sourceSqlHash ||
      verification.clockMode !== "EXPLICIT_REHEARSAL_TIME" ||
      !(Date.parse(verification.createdAt) <= Date.parse(verification.startedAt) &&
        Date.parse(verification.startedAt) <= Date.parse(verification.finishedAt))) return;

  const run = store.get("run", source.runId, project), agent = store.get("agent", task.sourceAgentTaskId, project);
  if (run?.status !== "SUCCEEDED" || run.agentTaskId !== agent?.id || agent?.status !== "SUCCEEDED" ||
      agent.runId !== run.id || agent.revisionId !== source.revisionId || run.revisionId !== source.revisionId ||
      run.revisionHash !== source.sqlHash || run.contextId !== source.contextId) return;
  try {
    const plan = validateDeliveryPackage(bundle, task.packageDigest);
    assertSource(bundle);
    if (!matchesStoredHoldingsRehearsal(plan, bundle, verification)) return;
    if (source.syncInput) assertSyncSqlRehearsal(plan, bundle, verification);
  } catch {
    return;
  }
  finishLocalAgentRehearsal({ store, project, task, verification });
}
