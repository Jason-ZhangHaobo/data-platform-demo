import { validationDetails, validationWithoutRawComparisons } from "./validation-details.mjs";
import { syncSqlOutputSchemaDetails } from "./sync-sql-input.mjs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { verifiedWorkerResultDigest } from "./worker-result-evidence.mjs";
import { createFundTestSql, fundRunMatchesRegisteredResult } from "./fund-delivery.mjs";
import { fundContext } from "./fund-lookthrough.mjs";
import { agentExecutionTrigger } from "./agent-execution-drivers.mjs";
import { retainedSparkColumnLineage } from "./sql-column-lineage.mjs";

const terminal = new Set(["SUCCEEDED", "FAILED", "VALIDATION_FAILED", "CANCELLED"]);

export function publicDevelopmentRun(run, revision, sourceStore) {
  if (!run) return run;
  const { remoteSubmission, workerResultDigest, syncOutputSchema: storedSchema, ...visible } = run;
  if (!terminal.has(run.status)) delete visible.durationMs;
  const syncOutputSchema = syncSqlOutputSchemaDetails(run, revision, sourceStore);
  return { ...visible, validation: validationWithoutRawComparisons(visible.validation), validationDetails: validationDetails(run, revision),
    ...(syncOutputSchema ? { syncOutputSchema } : {}) };
}

export async function submitDurableDevelopment(run, revision, { runner, store, project, persist, context, validationContexts }) {
  let current = store.get("run", run.id, project);
  if (terminal.has(current.status) || current.remoteSubmission?.submitted) return current;
  if (!current.remoteSubmission) {
    const prepared = runner.prepare({ sql: revision.sql, context, validationContexts }, run.id);
    current = store.update("run", run.id, project, {
      remoteSubmission: { prepared, submitted: false },
      isolation: "FUNCTION_PROCESS", mode: "DURABLE_REMOTE_SUBMISSION",
      stage: "SUBMITTING", durationMs: 30000,
    });
    await persist();
  }
  await runner.submit(current.remoteSubmission.prepared);
  current = store.update("run", run.id, project, {
    remoteSubmission: { ...current.remoteSubmission, submitted: true },
    stage: "WAITING_FOR_WORKER_RESULT", submittedAt: new Date().toISOString(),
  });
  await persist();
  return current;
}

export async function reconcileDurableDevelopment(run, { runner, store, project, persist, contextIds, contractId, allowSubmit = true,
  settleResultEvent, agentSubmissionTrigger }) {
  if(run.validationContractId!==undefined&&run.validationContractId!==contractId)
    throw Object.assign(new Error("运行批次与业务口径验证契约不一致"),{code:"REMOTE_SPARK_CONTRACT_MISMATCH"});
  if (!run.remoteSubmission || (!settleResultEvent && terminal.has(run.status))) return run;
  const prepared = run.remoteSubmission.prepared;
  let result, workerResultDigest;
  try {
    result = await runner.read(prepared);
    if (!result) {
      if (settleResultEvent) throw Object.assign(new Error("原开发结果对象暂不可读取"), {status:503});
      if (!run.remoteSubmission.submitted && allowSubmit && !settleResultEvent) {
        const recorded = run.remoteSubmission.agentSubmissionTriggers;
        if (Array.isArray(recorded)) {
          const trigger = agentExecutionTrigger(agentSubmissionTrigger);
          if (!recorded.includes(trigger)) {
            run = store.update("run", run.id, project, {
              remoteSubmission: { ...run.remoteSubmission, agentSubmissionTriggers: [...recorded, trigger] },
            }, { expectedVersion: run.version });
          }
          await persist();
        }
        await runner.submit(run.remoteSubmission.prepared);
        const current = store.get("run", run.id, project);
        if (terminal.has(current.status) || current.remoteSubmission?.submitted) return current;
        const submitted = store.update("run", run.id, project, {
          remoteSubmission: { ...current.remoteSubmission, submitted: true },
          stage: "WAITING_FOR_WORKER_RESULT", submittedAt: new Date().toISOString(),
        });
        await persist();
        return submitted;
      }
      return run;
    }
    if (settleResultEvent) {
      workerResultDigest = verifiedWorkerResultDigest(result);
      if (!workerResultDigest || typeof prepared.serialized!=="string" ||
          result.queueJobDigest!==createHash("sha256").update(prepared.serialized).digest("hex")) return run;
      if (result.status==="VALIDATION_FAILED" && (result.mainSqlExecuted!==true || result.validation?.passed!==false ||
          !Array.isArray(result.validation.regressions) || result.validation.regressions.length!==contextIds.length ||
          !contextIds.every(id=>result.validation.regressions.filter(check=>check?.contextId===id && typeof check.passed==="boolean").length===1) ||
          !result.validation.regressions.some(check=>check?.passed===false)))
        throw Object.assign(new Error("云端任务缺少独立校验失败证据"), {status:502,code:"REMOTE_SPARK_INVALID_RESULT"});
    }
    if (!terminal.has(result.status) || result.engine !== "Apache Spark" ||
        (result.engineVersion !== undefined && result.engineVersion !== "3.5.9"))
      throw Object.assign(new Error("云端任务回执不合法"), { code: "REMOTE_SPARK_INVALID_RESULT" });
    if(result.validation?.contractId!==undefined&&result.validation.contractId!==contractId)
      throw Object.assign(new Error("云端回执声明了不同的业务口径验证契约"),{code:"REMOTE_SPARK_INVALID_RESULT"});
    if (run.fundPreparation) {
      const context=fundContext(run.contextId), binding=run.fundPreparation;
      const testSql=createFundTestSql(context.expected,context.id);
      workerResultDigest=verifiedWorkerResultDigest(result);
      const resultBelongsToRun = workerResultDigest && typeof prepared.serialized === "string" &&
        result.queueJobDigest === createHash("sha256").update(prepared.serialized).digest("hex");
      const matchesInput = result.inputEvidence?.inputHash === binding.inputDigest &&
        result.inputEvidence?.schemaHash === binding.schemaDigest && result.inputEvidence?.contextId === context.id;
      const matchesTest = result.testSqlValidation?.sqlHash === createHash("sha256").update(testSql).digest("hex");
      const sqlFinished = result.status === "SUCCEEDED" || result.status === "VALIDATION_FAILED";
      if (!resultBelongsToRun || (result.inputEvidence !== undefined && !matchesInput) ||
          (result.testSqlValidation !== undefined && !matchesTest) ||
          (sqlFinished && (result.engineVersion !== "3.5.9" || result.mainSqlExecuted !== true || !matchesInput || !matchesTest)) ||
          (result.status === "VALIDATION_FAILED" && result.validation?.passed !== false) ||
          (result.status === "SUCCEEDED" && (result.testSqlValidation?.passed !== true || !fundRunMatchesRegisteredResult(result, context.id))))
        throw Object.assign(new Error("签名基金结果与原交易日、登记输入或独立断言不一致"), {status:502,code:"REMOTE_SPARK_INVALID_RESULT"});
    }
    if (result.status === "SUCCEEDED" &&
        (result.engine !== "Apache Spark" || result.engineVersion !== "3.5.9" ||
         result.mainSqlExecuted !== true || result.testDouble === true || result.validation?.passed !== true ||
         !Array.isArray(result.validation?.regressions)||result.validation.regressions.length!==contextIds.length||
         new Set(result.validation.regressions.map(c=>c?.contextId)).size!==contextIds.length||
         !contextIds.every(id => result.validation.regressions.some(c => c?.contextId === id && c.passed === true))))
      throw Object.assign(new Error("云端任务缺少完整独立验证"), { code: "REMOTE_SPARK_INVALID_RESULT" });
  } catch (error) {
    if (settleResultEvent || error.code !== "REMOTE_SPARK_TIMEOUT") throw error;
    result = { status: "FAILED", code: error.code, error: "云端任务超时" };
  }
  const current = store.get("run", run.id, project);
  if (!settleResultEvent && terminal.has(current.status)) return current;
  const receipt = Object.fromEntries([
    "status", "engine", "engineVersion", "mainSqlExecuted", "validation", "rows", "columns", "durationMs",
    "log", "stdout", "stderr", "code", "error", "isolation", "adapter", "mode", "remoteWorker","inputEvidence","testSqlValidation",
  ].filter(key => result[key] !== undefined).map(key => [key, result[key]]));
  const columnLineage = result.columnLineage && (workerResultDigest ?? verifiedWorkerResultDigest(result)) &&
    prepared.job?.jobId === run.id && prepared.job?.projectId === project &&
    typeof prepared.serialized === "string" &&
    result.queueJobDigest === createHash("sha256").update(prepared.serialized).digest("hex")
    ? retainedSparkColumnLineage({ ...current, ...receipt, columnLineage: result.columnLineage },
      store.get("revision", current.revisionId, project))
    : undefined;
  const outcome = {
    ...receipt, durationMs: typeof receipt.durationMs === "number" ? receipt.durationMs : undefined,
    stage: "COMPLETED",
    ...(receipt.validation ? { validation: { ...receipt.validation, contractId } } : {}),
  };
  // An older controller may have persisted the run just before it stopped.
  // Only the matching signed receipt can complete that pending Agent update.
  if (settleResultEvent && terminal.has(current.status) &&
      (!Object.entries(outcome).every(([key,value])=>isDeepStrictEqual(current[key],value)) ||
        (current.columnLineage !== undefined && !isDeepStrictEqual(current.columnLineage,columnLineage))))
    throw Object.assign(new Error("原开发回执与已保存批次不一致"), {status:409,code:"REMOTE_SPARK_RESULT_MISMATCH"});
  const save = () => store.update("run", run.id, project, {
    ...outcome, finishedAt: terminal.has(current.status) ? current.finishedAt : new Date().toISOString(),
    ...(!terminal.has(current.status) && columnLineage ? {columnLineage} : {}),
    ...(workerResultDigest ? {workerResultDigest} : {}),
  }, {expectedVersion:run.version});
  if (settleResultEvent) {
    store.deduplicate(`${project}:agent-development-result:${run.id}`,workerResultDigest,()=>{
      const saved=save();
      settleResultEvent(saved);
      return saved;
    });
  } else {
    save();
  }
  await persist();
  return store.get("run",run.id,project);
}
