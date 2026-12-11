import { isDeepStrictEqual } from "node:util";
import { agentExecutionTrigger } from "./agent-execution-drivers.mjs";
import { uuid } from "./live-lifecycle-checkpoint.mjs";

const id = value => typeof value === "string" && uuid.test(value);
const validTrigger = value => value === agentExecutionTrigger(value);

export function bindCloudV3DevelopmentDrivers(attempts, code, originalRunIds) {
  return bindObservedDrivers(attempts, code, originalRunIds, false);
}

function bindObservedDrivers(attempts, code, originalRunIds, allowMissingSpark) {
  if (code?.sourceKind !== "AGENT" || ![code.taskId, code.revisionId, code.runId].every(id) ||
      !Array.isArray(attempts) || attempts.length < 1 || attempts.length > 3 ||
      attempts.length !== code.modelAttempts) return;
  const allowPendingRuns = allowMissingSpark && validRunIds(originalRunIds, code);
  if (attempts.at(-1)?.spark?.runId !== code.runId &&
      !(allowPendingRuns && attempts.at(-1)?.spark === undefined)) return;
  if (originalRunIds!==undefined && (!Array.isArray(originalRunIds)||originalRunIds.length!==attempts.length||
      !originalRunIds.every((runId,index)=>(runId===null||id(runId))&&
        (runId===(attempts[index]?.spark?.runId??null) || (allowPendingRuns && attempts[index]?.spark===undefined))))) return;

  const usedRuns = new Set(), boundAttempts = [];
  for (const [index, item] of attempts.entries()) {
    if (item?.attempt !== index + 1 || !validTrigger(item.modelTrigger) ||
        Object.keys(item).length !== (item.spark === undefined ? 2 : 3)) return;
    const entry = {attempt:item.attempt, modelTrigger:item.modelTrigger};
    if (item.spark !== undefined) {
      const {runId,submissionTriggers} = item.spark ?? {};
      if (!id(runId) || usedRuns.has(runId) || !Array.isArray(submissionTriggers) ||
          submissionTriggers.length < 1 || submissionTriggers.length > 4 ||
          !submissionTriggers.every(validTrigger) || new Set(submissionTriggers).size !== submissionTriggers.length ||
          Object.keys(item.spark).length !== 2) return;
      usedRuns.add(runId);
      entry.spark = {runId, submissionTriggers:[...submissionTriggers]};
    }
    boundAttempts.push(entry);
  }
  return {taskId:code.taskId, revisionId:code.revisionId, developmentRunId:code.runId, attempts:boundAttempts};
}

export function validStoredCloudV3DevelopmentDrivers(evidence, code) {
  const bound = bindCloudV3DevelopmentDrivers(evidence?.attempts, code);
  return bound !== undefined && isDeepStrictEqual(evidence, bound);
}

export const requiredOriginMode = "REQUIRE_ORIGINAL_DRIVERS_V1";
const allOriginsKnown = evidence => evidence?.attempts.every(attempt => attempt.modelTrigger !== "UNRECORDED" &&
  !attempt.spark?.submissionTriggers.includes("UNRECORDED"));
const validRunIds = (ids,code) => Array.isArray(ids) && ids.length === code.modelAttempts &&
  ids.at(-1) === code.runId && ids.every(v => v === null || id(v)) &&
  new Set(ids.filter(id)).size === ids.filter(id).length;

function consistentOrigins(before, after) {
  if (!before || !after) return true;
  return before.attempts.every((previous,index) => {
    const current=after.attempts[index];
    if (previous.modelTrigger !== "UNRECORDED" && previous.modelTrigger !== current.modelTrigger) return false;
    if (!previous.spark) return true;
    if (!current.spark) return false;
    if (previous.spark.runId !== current.spark.runId) return false;
    const oldTriggers=previous.spark.submissionTriggers, newTriggers=current.spark.submissionTriggers;
    return oldTriggers.includes("UNRECORDED") ?
      oldTriggers.every(trigger => trigger === "UNRECORDED" || newTriggers.includes(trigger)) :
      isDeepStrictEqual(oldTriggers,newTriggers);
  });
}

function beforeDownstream(item) {
  return item.phase === "CODE_AND_DEBUG" && item.status === "PAUSED" && !item.code &&
    item.actions?.agent?.status === "CONFIRMED" && item.actions.agent.id === item.taskId &&
    !hasDownstreamWork(item);
}

function hasDownstreamWork(item) {
  return Boolean(item.delivery || item.rehearsal || item.consumption ||
    Object.keys(item.actions ?? {}).some(name => name !== "agent"));
}

export function validOriginCaptureState(state,item) {
  const pending=item.pendingDevelopmentOrigins;
  if (item.developmentOriginMode===undefined) return pending===undefined;
  if (item.developmentOriginMode!==requiredOriginMode) return false;
  if (item.code) return pending===undefined && item.code.taskId===item.taskId &&
    item.actions?.agent?.status==="CONFIRMED" && item.actions.agent.id===item.taskId &&
    validStoredCloudV3DevelopmentDrivers(item.developmentDriverEvidence,item.code) && allOriginsKnown(item.developmentDriverEvidence);
  if (item.developmentDriverEvidence!==undefined || hasDownstreamWork(item) ||
      !["REQUIREMENT","CODE_AND_DEBUG"].includes(item.phase)) return false;
  if (pending===undefined) return true;
  if (!pending || typeof pending!=="object" || Array.isArray(pending)) return false;
  return beforeDownstream(item) && pending.actorId===state.submission?.actorId && id(pending.actorId) &&
    pending.projectId===state.projectId && pending.requestId===item.actions.agent.key && id(pending.requestId) &&
    pending.code?.sourceKind==="AGENT" && pending.code.taskId===item.taskId &&
    id(pending.code.taskId) && id(pending.code.revisionId) && id(pending.code.runId) &&
    Number.isSafeInteger(pending.code.modelAttempts) && pending.code.modelAttempts>=1 && pending.code.modelAttempts<=3 &&
    /^[a-f0-9]{64}$/.test(pending.code.revisionHash) && Number.isSafeInteger(pending.taskVersion) && pending.taskVersion>0 &&
    (pending.attemptRunIds===undefined || validRunIds(pending.attemptRunIds,pending.code)) &&
    (pending.knownDrivers===undefined || isDeepStrictEqual(pending.knownDrivers,
      bindObservedDrivers(pending.knownDrivers?.attempts,pending.code,pending.attemptRunIds,true)));
}

// Only new opt-in checkpoints use this branch. Missing fields are never inferred from a grant or a successful run.
export function collectOriginalDrivers(state,item,code,view,execution) {
  const previous=item.pendingDevelopmentOrigins, runIds=view.developmentAttemptRunIds;
  const conflict={reason:"ORIGINAL_DEVELOPMENT_DRIVERS_MISMATCH"};
  if (!beforeDownstream(item) || !validOriginCaptureState(state,item) ||
      runIds!==undefined && !validRunIds(runIds,code)) return conflict;
  if (previous && (!isDeepStrictEqual(previous.code,code) || execution.taskVersion<previous.taskVersion ||
      previous.attemptRunIds===undefined && previous.taskVersion!==execution.taskVersion ||
      previous.attemptRunIds && runIds && !isDeepStrictEqual(previous.attemptRunIds,runIds))) return conflict;
  const originalIds=runIds ?? previous?.attemptRunIds;
  const drivers=bindCloudV3DevelopmentDrivers(view.developmentDrivers,code,originalIds);
  // Keep the observed model trigger while waiting for a named run's source record.
  // An absent Spark record is never accepted as complete execution evidence.
  const observation=drivers ?? bindObservedDrivers(view.developmentDrivers,code,originalIds,true);
  if (previous?.knownDrivers && !bindObservedDrivers(previous.knownDrivers.attempts,code,originalIds,true)) return conflict;
  if (view.developmentDrivers!==undefined && (!observation || !consistentOrigins(previous?.knownDrivers,observation))) return conflict;
  if (drivers && runIds && allOriginsKnown(drivers)) return {drivers};
  const knownDrivers=observation ?? previous?.knownDrivers;
  return {pending:{projectId:state.projectId,actorId:state.submission.actorId,requestId:item.actions.agent.key,code,
    taskVersion:execution.taskVersion,...(originalIds&&{attemptRunIds:originalIds}),
    ...(knownDrivers&&{knownDrivers})}};
}
