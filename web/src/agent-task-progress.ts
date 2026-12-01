type ModelAttempt = { status: string; startedAt?: string };
export type ProgressTask = {
  id: string;
  contextId: string;
  version: number;
  stage?: string;
  executionMode?: string;
  runId?: string;
  recovery?: { modelLeaseExpiresAt?: string };
  attempts: ModelAttempt[];
};

export function observesModelStart(original: ProgressTask, observed: ProgressTask) {
  return original.stage === "READY_FOR_MODEL" && observed.stage === "MODEL_IN_FLIGHT" &&
    original.executionMode === "DURABLE_SQL_AGENT_V1" && observed.executionMode === original.executionMode &&
    observed.id === original.id && observed.contextId === original.contextId && observed.version > original.version;
}

export function agentWaitProgress(task: ProgressTask, run?: {id:string;status:string;startedAt?:string}, now = Date.now()) {
  const secondsFrom = (time?: string) => {
    const start = Date.parse(time ?? "");
    return Number.isFinite(start) && start <= now ? Math.floor((now - start) / 1000) : undefined;
  };
  if (task.stage === "MODEL_IN_FLIGHT") {
    const expires = Date.parse(task.recovery?.modelLeaseExpiresAt ?? "");
    if (expires <= now) return { description:"模型回执尚待核对。刷新原任务可读取当前结果。" };
    const attempt = task.attempts.at(-1);
    return { description:"模型请求正在等待回执。", seconds:attempt?.status === "MODEL_IN_FLIGHT" ? secondsFrom(attempt.startedAt) : undefined };
  }
  if (task.stage === "WAITING_FOR_RUN") {
    const original = run && run.id === task.runId ? run : undefined;
    return {
      description:"正在等待 Spark 原批次的执行与校验回执。",
      seconds:original?.status === "RUNNING" ? secondsFrom(original.startedAt) : undefined,
    };
  }
}
