import { createAgentSubmission } from "./agent-submission.ts";
import { assetAgentRequestPath, isAssetAgentRequestId } from "../../src/v2/asset-agent-request.mjs";

type Api = <T>(path: string, body?: unknown, options?: { idempotencyKey?: string }) => Promise<T>;
type Answer = { id: string; requestId: string; message: string; status: string };
const requestParam = "asset_agent_request";
const statuses = new Set(["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED"]);

export function assetAgentRecoveryMarker(href: string) {
  const ids = new URL(href).searchParams.getAll(requestParam);
  if (ids.length === 0) return { state: "ABSENT" as const };
  if (ids.length === 1 && isAssetAgentRequestId(ids[0])) return { state: "VALID" as const, requestId: ids[0] };
  return { state: "INVALID" as const };
}

export function assetAgentRecoveryLocation(href: string, requestId: string) {
  assetAgentRequestPath(requestId);
  const url = new URL("/v2/", new URL(href).origin);
  url.searchParams.set("module", "assets");
  url.searchParams.set(requestParam, requestId);
  return url;
}

export function createAssetAgentSubmission<T extends { id: string; message: string; status: string }>({ api, initialKey, onPending, makeKey }: {
  api: Api;
  initialKey?: string;
  onPending: (requestId: string | undefined) => void;
  makeKey?: () => string;
}) {
  const controller: ReturnType<typeof createAgentSubmission<T>> = createAgentSubmission<T>({ initialKey, onPending, makeKey, api: async <U,>(path: string, body?: unknown,
    options?: { idempotencyKey?: string }) => {
    const key = options?.idempotencyKey ?? path.match(/^\/agent\/requests\/([^/]+)$/)?.[1];
    if (!isAssetAgentRequestId(key)) throw Error("资产问答恢复编号不合法");
    let answer: Answer;
    if (path === "/agent/tasks" && body !== undefined) answer = await api("/assets/agent/tasks", body, options);
    else {
      try { answer = await api(assetAgentRequestPath(key)); }
      catch (cause) {
        const error = cause as { status?: number; code?: string };
        if (error?.status === 404 && error.code !== "ASSET_AGENT_REQUEST_MISSING")
          throw Error("当前服务尚未确认原问答查询，请保留恢复编号。");
        throw cause;
      }
    }
    const question = controller.expectedBody()?.message;
    if (answer?.requestId !== key || !isAssetAgentRequestId(answer.id) || !statuses.has(answer.status) ||
        typeof answer.message !== "string" || (question !== undefined && question !== answer.message))
      throw Error("回执与原问答不一致，请保留恢复编号。");
    return answer as U;
  } });
  return controller;
}
