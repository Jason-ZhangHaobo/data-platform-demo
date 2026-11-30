import { assetDetailValid, assetResourcePath } from "./asset-read.ts";

type Archive = {
  status: string;
  rowCount: number;
  byteCount?: number;
  sha256?: string;
};
export type WindowReceipt = {
  committedWindowCount: number;
  windowRows: readonly unknown[];
  savepointDigest?: string;
  windowArchive?: Archive;
};

const runIdValid = (value: string) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const shaValid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function windowArchiveHandoff(jobId: string, runId: string, status: string, receipt: WindowReceipt) {
  if (status === "RUNNING" || status === "RECOVERING") return { state: "RUNNING" } as const;
  const { committedWindowCount: count, windowRows, savepointDigest, windowArchive } = receipt;
  if (status !== "STOPPED" || !runIdValid(jobId) || !runIdValid(runId) || !shaValid(savepointDigest) ||
      !Number.isSafeInteger(count) || count < 0 || !Array.isArray(windowRows) || windowRows.length !== Math.min(24, count))
    return { state: "UNCONFIRMED" } as const;
  if (!count && !windowArchive) return { state: "EMPTY" } as const;
  if (windowArchive !== undefined) {
    if (!windowArchive || windowArchive.rowCount !== count || !count) return { state: "UNCONFIRMED" } as const;
    if (windowArchive.status === "LIMIT_EXCEEDED" && windowArchive.byteCount === undefined && windowArchive.sha256 === undefined)
      return { state: "LIMIT_EXCEEDED" } as const;
    const bytes = windowArchive.byteCount ?? 0;
    if (windowArchive.status !== "COMPLETE" || count > 10000 || !shaValid(windowArchive.sha256) ||
        !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 2 * 1024 * 1024)
      return { state: "UNCONFIRMED" } as const;
  } else if (count !== windowRows.length) {
    return { state: "UNCONFIRMED" } as const;
  }
  const assetId = `stream-window:${runId}`;
  return {
    state: "READY", jobId, runId, assetId, savepointDigest, count,
    archiveSha: windowArchive?.sha256, path: assetResourcePath(assetId),
  } as const;
}

export type WindowAssetHandoff = Extract<ReturnType<typeof windowArchiveHandoff>, { state: "READY" }>;

export function windowAssetMatches(value: unknown, expected: WindowAssetHandoff) {
  if (!assetDetailValid(value, expected.assetId)) return false;
  const asset = value as {
    kind: string;
    versionId: string;
    status: string;
    rowCount: number;
    streamWindow?: { jobId: string; runId: string; savepointDigest: string };
  };
  const proof = asset.streamWindow;
  return asset.kind === "STREAM_WINDOW_SNAPSHOT" && asset.status === "VERIFIED" &&
    asset.versionId === expected.runId && asset.rowCount === expected.count && proof?.jobId === expected.jobId &&
    proof.runId === expected.runId && proof.savepointDigest === expected.savepointDigest;
}
