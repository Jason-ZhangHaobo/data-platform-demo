import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { cloudV3CheckpointCase } from "./cloud-v3-case-selection.mjs";
import { readCheckpoint, stop, uuid } from "./live-lifecycle-checkpoint.mjs";
import { publicationHistoryExport } from "./publication-history-export.mjs";
import { comparePublicationHistoryEvidence } from "./publication-history-evidence.mjs";
import { publicationHistoryDownloadPath } from "./publication-request.mjs";

const id = value => typeof value === "string" && uuid.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const time = value => typeof value === "string" ? Date.parse(value) : NaN;

export function comparePublicationHistoryFile(checkpointPath, historyPath) {
  const { item } = cloudV3CheckpointCase(readCheckpoint(checkpointPath, { privateFile: true }).state);
  let file;
  try { file = readCheckpoint(historyPath); }
  catch { stop("请选择可读取的原发布监控 JSON 附件"); }
  return comparePublicationHistoryAttachment(item,file);
}

export function comparePublicationHistoryAttachment(item,{state,text}) {
  const publication = item.actions?.publication;
  const invalid = () => stop("附件与原发布、批次或已保存监控不一致，请核对同一发布的原回执");
  if (publication?.status !== "CONFIRMED" || !Array.isArray(publication.batchIds) || publication.batchIds.length !== 2 ||
      new Set(publication.batchIds).size !== 2 ||
      ![item.taskId, item.code?.revisionId, publication.id, publication.packageId, publication.sourceRunId,
        publication.verificationId, ...publication.batchIds].every(id) ||
      ![item.code.revisionHash, publication.packageDigest, publication.reviewDigest].every(digest))
    stop("原检查点尚未绑定已确认发布、代码版本和两个批次");

  const source = { id: publication.id, sourceAgentTaskId: item.taskId, sourceRevisionId: item.code.revisionId,
    sourceCodeHash: item.code.revisionHash, packageId: publication.packageId, packageDigest: publication.packageDigest,
    reviewDigest: publication.reviewDigest, sourceRunId: publication.sourceRunId, verificationId: publication.verificationId,
    scope: "PRIVATE_CLOUD_TEST", sourceKind: "AGENT", runCount: 2 };
  return {
    scope: "OFFLINE_ATTACHMENT_COMPARISON",
    attachmentSha256: createHash("sha256").update(text).digest("hex"),
    ...comparePublicationHistoryEvidence(state,source,publication,item.consumption,invalid),
    authenticatedReadbackRequired: true,
  };
}

const optional = (value, check) => value === undefined || check(value);
const boolean = value => typeof value === "boolean";
const date = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time(value)) &&
  new Date(value).toISOString().slice(0,10) === value;
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(time(value));
const passed = value => value !== null && typeof value === "object" && optional(value.passed,boolean);
const malformedAttachment = () => stop("服务端附件与所选发布、批次或导出格式不一致");

export async function readPublicationHistoryAttachment(client, taskId, selector) {
  const path = publicationHistoryDownloadPath(taskId,selector);
  if (![taskId,selector.sourceRunId,selector.verificationId,selector.releaseId].every(id))
    stop("下载原附件需要确切任务、运行、演练及发布编号");
  const bytes = await client.request(path,{attachmentFilename:`shuduo-publication-${selector.releaseId}.json`});
  let attachment;
  try { attachment = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
  catch { malformedAttachment(); }
  const {release,runs,alerts,events,consumption,agentConsumption} = attachment ?? {};
  if (![release?.packageId,release?.sourceRevisionId].every(id) ||
      ![release.reviewDigest,release.sourceCodeHash].every(digest) ||
      !["PENDING","OBSERVING","HEALTHY","CRITICAL","RECOVERED_WITH_FAILURE","STOPPED"].includes(release.health) ||
      !optional(release.fundBusinessDate,date) || !Array.isArray(runs) || runs.length !== 2 ||
      !runs.every(run => id(run?.id) && optional(run.durationMs,n=>Number.isSafeInteger(n)&&n>=0) &&
        optional(run.triggeredAt,instant) && optional(run.finishedAt,instant) &&
        optional(run.engine,engine=>engine==="Apache Spark") && optional(run.mainSqlExecuted,boolean) &&
        optional(run.testSqlValidation,passed) && optional(run.validation,passed)) ||
      runs[0].id === runs[1].id || !Array.isArray(alerts) || !alerts.every(alert=>alert && optional(alert.recoveryRunId,id)) ||
      !Array.isArray(events) || !events.every(event=>id(event?.id) && event.releaseId===selector.releaseId &&
        ["BATCH_SUCCEEDED","BATCH_FAILED"].includes(event.type) && event.type === "BATCH_"+event.status &&
        runs.some(run=>run.id===event.releaseRunId) && event.packageDigest===selector.packageDigest && instant(event.observedAt)))
    malformedAttachment();
  const source = { id:selector.releaseId,sourceAgentTaskId:taskId,sourceKind:"AGENT",scope:"PRIVATE_CLOUD_TEST",
    sourceRunId:selector.sourceRunId,packageDigest:selector.packageDigest,verificationId:selector.verificationId,runCount:2 };
  const batchIds = runs.map(run=>run.id);
  const {agentConsumption:verifiedAgentConsumption}=comparePublicationHistoryEvidence(attachment,source,{batchIds},undefined,malformedAttachment);
  if (!isDeepStrictEqual(attachment,JSON.parse(JSON.stringify(publicationHistoryExport(attachment,consumption,agentConsumption)))))
    malformedAttachment();
  return {bytes,attachment,sha256:createHash("sha256").update(bytes).digest("hex"),
    ...(verifiedAgentConsumption?{agentConsumption:verifiedAgentConsumption}:{})};
}
