const binding = ["packageId", "packageDigest", "reviewDigest", "sourceKind", "sourceAgentTaskId", "sourceRunId"];
const pick = (row, keys) => Object.fromEntries(keys.filter(key => row[key] !== undefined).map(key => [key, row[key]]));

// The saved-history reader has already verified the owner, approval, package,
// batches and monitor records. Keep only the fields needed for offline comparison.
export function publicationHistoryExport(history) {
  const { release, runs, alerts, events, monitoringVerified } = history;
  return {
    readMode: "SAVED_HISTORY",
    monitoringVerified,
    release: pick(release, [...binding, "id", "scope", "status", "health", "sourceRevisionId", "sourceCodeHash", "verificationId", "runCount"]),
    runs: runs.map(run => ({
      ...pick(run, [...binding, "id", "releaseId", "sequence", "status", "schedulerTriggered", "durationMs", "triggeredAt", "finishedAt", "engine", "mainSqlExecuted"]),
      testSqlValidation: run.testSqlValidation && pick(run.testSqlValidation, ["passed"]),
      validation: run.validation && pick(run.validation, ["passed"]),
    })),
    alerts: alerts.map(alert => ({
      ...pick(alert, ["id", "status", "releaseId", "recoveryRunId"]),
      message: alert.status === "OPEN" ? "原发布有未解除告警" : "原发布告警已恢复",
    })),
    events: events.map(event => pick(event, ["id", "type", "status", "observedAt", "releaseId", "releaseRunId", "packageDigest"])),
  };
}
