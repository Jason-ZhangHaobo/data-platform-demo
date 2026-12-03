import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const displayLimit = 24;
const archiveRowLimit = 10000;
const archiveByteLimit = 2 * 1024 * 1024;
const failure = () => new Error("LIVE_WINDOW_EVIDENCE_MISMATCH");
const digest = value => typeof value==="string" && /^[0-9a-f]{64}$/.test(value);
const runId = value => typeof value==="string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);

function readLocalArtifact(location,limit) {
  if (realpathSync(location)!==location) throw failure();
  const fd=openSync(location,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const stat=fstatSync(fd);
    if (!stat.isFile() || stat.size<1 || stat.size>limit) throw failure();
    const bytes=Buffer.allocUnsafe(stat.size+1);
    let total=0;
    while (total<bytes.length) {
      const count=readSync(fd,bytes,total,bytes.length-total,total);
      if (!count) break;
      total+=count;
    }
    if (total!==stat.size) throw failure();
    return bytes.subarray(0,total);
  } finally { closeSync(fd); }
}

export function liveWindowWorkDirectory(root, id) {
  if (!runId(id)) throw failure();
  return join(root,"run-"+id);
}

export function liveWindowRestoreArtifacts(root, id, evidence) {
  const invalid=()=>new Error("LIVE_WINDOW_RESTORE_UNVERIFIED");
  try {
    if (evidence?.state!=="STOPPED" || !digest(evidence.planDigest) || !digest(evidence.savepointDigest)) throw invalid();
    const base=join(liveWindowWorkDirectory(realpathSync(root),id),"session","run");
    if (realpathSync(base)!==base) throw invalid();
    const plan=join(base,"live-plan.json");
    const savepoints=join(base,"savepoints");
    if (realpathSync(savepoints)!==savepoints) throw invalid();
    const snapshots=readdirSync(savepoints,{withFileTypes:true});
    if (snapshots.length!==1 || !snapshots[0].isDirectory() || !/^savepoint-[a-zA-Z0-9-]+$/.test(snapshots[0].name))
      throw invalid();
    const savepoint=join(savepoints,snapshots[0].name);
    const metadata=join(savepoint,"_metadata");
    const fileDigest=location=>createHash("sha256").update(readLocalArtifact(location,16*1024*1024)).digest("hex");
    if (fileDigest(plan)!==evidence.planDigest || fileDigest(metadata)!==evidence.savepointDigest) throw invalid();
    return {plan,planDigest:evidence.planDigest,savepoint,savepointDigest:evidence.savepointDigest,
      originalFlinkJobId:evidence.flinkJobId};
  } catch {
    throw invalid();
  }
}

export function loopbackKafkaBootstrap(value) {
  if (typeof value !== "string") return;
  const targets = value.split(",");
  if (targets.length > 6 || new Set(targets).size !== targets.length) return;
  if (targets.every(target => {
    const match = /^127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(target);
    return match && +match[1] <= 65535;
  })) return value;
}

export function liveWindowStartMillis(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:[0-5]0$/.test(value)) return NaN;
  return Date.parse(value.replace(" ", "T") + "Z");
}

function checkWindowRows(windowRows) {
  const keys=new Set();
  for (const row of windowRows) {
    if (!row || Object.keys(row).length!==4 ||
        !Number.isFinite(liveWindowStartMillis(row.window_start_utc)) ||
        !["SEC-DEMO-001","SEC-DEMO-002"].includes(row.security_code) ||
        !Number.isSafeInteger(row.event_count) || row.event_count<1 ||
        !Number.isSafeInteger(row.total_volume) || row.total_volume<0)
      throw failure();
    keys.add(row.window_start_utc+row.security_code);
  }
  if (keys.size!==windowRows.length) throw failure();
}

function checkedArchive(value,state,count) {
  if (value===undefined) return;
  if (state!=="STOPPED" || !value || typeof value!=="object" || Array.isArray(value) ||
      value.rowCount!==count || count<1) throw failure();
  if (value.status==="LIMIT_EXCEEDED" && Object.keys(value).length===2)
    return {status:value.status,rowCount:count};
  if (value.status!=="COMPLETE" || Object.keys(value).length!==4 || count>archiveRowLimit ||
      !Number.isSafeInteger(value.byteCount) || value.byteCount<1 || value.byteCount>archiveByteLimit ||
      !digest(value.sha256)) throw failure();
  return {status:value.status,rowCount:count,byteCount:value.byteCount,sha256:value.sha256};
}

function checkedWindowObservation(value,sqlDigest) {
  const {protocol,state,flinkJobId,planDigest,restoredSavepointDigest,sourcePartitions,committedWindowCount,windowRows,savepointDigest}=value??{};
  if (protocol!=="shuduo-live-window-stream/v1" || value.sqlDigest!==sqlDigest ||
      (state!=="RUNNING" && state!=="STOPPED") || typeof flinkJobId!=="string" || !/^[0-9a-f]{32}$/.test(flinkJobId) ||
      !digest(planDigest) || (restoredSavepointDigest!==undefined && !digest(restoredSavepointDigest)) ||
      !Number.isInteger(sourcePartitions) || sourcePartitions<1 || sourcePartitions>8 ||
      !Number.isSafeInteger(committedWindowCount) || committedWindowCount<0 ||
      !Array.isArray(windowRows) || windowRows.length!==Math.min(displayLimit,committedWindowCount) ||
      (state==="STOPPED" ? !digest(savepointDigest) : savepointDigest!==undefined)) throw failure();
  checkWindowRows(windowRows);
  const windowArchive=checkedArchive(value.windowArchive,state,committedWindowCount);
  return {protocol,state,flinkJobId,planDigest,sourcePartitions,committedWindowCount,windowRows,
    ...(restoredSavepointDigest ? {restoredSavepointDigest} : {}),
    ...(state==="STOPPED" ? {savepointDigest} : {}),
    ...(windowArchive && {windowArchive})};
}

export function liveWindowObservation(value, sqlDigest, previous) {
  const observation=checkedWindowObservation(value,sqlDigest);
  const {state,flinkJobId,sourcePartitions,planDigest,restoredSavepointDigest,committedWindowCount,windowRows}=observation;
  if (!previous && state!=="RUNNING") throw failure();
  if (previous) {
    if (previous.state!=="RUNNING" || previous.flinkJobId!==flinkJobId || previous.sourcePartitions!==sourcePartitions ||
        previous.planDigest!==planDigest || previous.restoredSavepointDigest!==restoredSavepointDigest ||
        committedWindowCount<previous.committedWindowCount) throw failure();
    const overlap=Math.max(0,previous.committedWindowCount-(committedWindowCount-windowRows.length));
    if (overlap && !isDeepStrictEqual(previous.windowRows.slice(-overlap),windowRows.slice(0,overlap))) throw failure();
  }
  return observation;
}

export function readStoppedLiveWindow(root,run,sqlDigest) {
  if (run?.status!=="STOPPED" || run.actualExecution!==true || run.publicDeployed!==false ||
      !digest(sqlDigest) || run.liveSqlDigest!==sqlDigest) throw failure();
  const paths=liveWindowRestoreArtifacts(root,run.id,run.liveWindow);
  const planBytes=readLocalArtifact(paths.plan,65536);
  const plan=JSON.parse(planBytes);
  const evidence=JSON.parse(readLocalArtifact(join(dirname(paths.plan),"evidence.json"),65536));
  const observed=checkedWindowObservation(evidence,sqlDigest);
  if (createHash("sha256").update(planBytes).digest("hex")!==observed.planDigest || plan.sqlDigest!==sqlDigest ||
      !Array.isArray(plan.offsets) || plan.offsets.length!==observed.sourcePartitions ||
      !plan.offsets.every(({partition,offset},index)=>partition===index && Number.isSafeInteger(offset) && offset>=0) ||
      observed.state!=="STOPPED" || !isDeepStrictEqual(observed,run.liveWindow) ||
      observed.committedWindowCount===0) throw failure();
  const archive=observed.windowArchive;
  if (!archive) {
    if (observed.windowRows.length!==observed.committedWindowCount) throw failure();
    return observed;
  }
  if (archive.status!=="COMPLETE") throw failure();
  const bytes=readLocalArtifact(join(dirname(paths.plan),"committed-windows.jsonl"),archiveByteLimit);
  if (bytes.length!==archive.byteCount || createHash("sha256").update(bytes).digest("hex")!==archive.sha256) throw failure();
  const lines=bytes.toString("utf8").split("\n");
  if (lines.pop()!=="" || lines.length!==archive.rowCount) throw failure();
  const rows=lines.map(line=>JSON.parse(line));
  checkWindowRows(rows);
  if (!isDeepStrictEqual(rows.slice(-displayLimit),observed.windowRows)) throw failure();
  return {...observed,windowRows:rows};
}

export function runLiveWindowProcess({script,work,repo,env,signal,sqlDigest,onProgress,restore}) {
  return new Promise((resolve,reject)=>{
    const child=spawn("/bin/bash",[script,work,"--live-windows"],{
      cwd:repo,env,detached:true,stdio:["pipe","pipe","ignore"],
    });
    let buffer="", failed, observation, header=false, stopTimer;
    const kill=()=>{
      if (child.pid) {
        try { process.kill(-child.pid,"SIGKILL"); } catch {}
      }
    };
    const fail=reason=>{
      if (failed) return;
      failed=reason;
      kill();
    };
    const requestStop=()=>{
      if (stopTimer) return;
      child.stdin.end("STOP\n");
      stopTimer=setTimeout(()=>fail(new Error("LIVE_WINDOW_STOP_UNCONFIRMED")),60_000);
    };
    const startupTimer=setTimeout(()=>fail(new Error("LIVE_WINDOW_STARTUP_TIMEOUT")),180_000);
    signal.addEventListener("abort",requestStop,{once:true});
    if (signal.aborted) requestStop();
    child.stdin.on("error",()=>{});
    child.stdout.setEncoding("utf8");
    child.stdout.on("data",chunk=>{
      if (failed) return;
      buffer+=chunk;
      try {
        let end;
        while ((end=buffer.indexOf("\n"))!==-1) {
          if (end>32768) throw failure();
          const line=buffer.slice(0,end);
          buffer=buffer.slice(end+1);
          if (!header) {
            if (!line.startsWith("Run directory: ")) throw failure();
            header=true;
            continue;
          }
          observation=liveWindowObservation(JSON.parse(line),sqlDigest,observation);
          if (observation.restoredSavepointDigest!==restore?.savepointDigest ||
              (restore && (observation.planDigest!==restore.planDigest || observation.flinkJobId===restore.originalFlinkJobId)))
            throw failure();
          clearTimeout(startupTimer);
          if (observation.state==="RUNNING") onProgress(observation);
        }
        if (buffer.length>32768) throw failure();
      } catch {
        fail(failure());
      }
    });
    child.once("error",()=>fail(new Error("KAFKA_FLINK_EXECUTION_FAILED")));
    child.once("close",code=>{
      clearTimeout(startupTimer);
      clearTimeout(stopTimer);
      signal.removeEventListener("abort",requestStop);
      if (failed || code!==0 || buffer.length || !signal.aborted || observation?.state!=="STOPPED")
        reject(failed ?? new Error(signal.aborted ? "LIVE_WINDOW_STOP_UNCONFIRMED" : "KAFKA_FLINK_EXECUTION_FAILED"));
      else resolve(observation);
    });
  });
}
