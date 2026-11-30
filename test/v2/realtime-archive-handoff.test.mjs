import assert from "node:assert/strict";
import test from "node:test";
import { windowArchiveHandoff, windowAssetMatches } from "../../web/src/realtime-archive-handoff.ts";

const job = "11111111-1111-4111-8111-111111111111";
const run = "22222222-2222-4222-8222-222222222222";
const other = "33333333-3333-4333-8333-333333333333";
const savepoint = "a".repeat(64);
const archive = { status: "COMPLETE", rowCount: 32, byteCount: 3200, sha256: "b".repeat(64) };
const receipt = { committedWindowCount: 32, savepointDigest: savepoint, windowRows: Array(24).fill({}), windowArchive: archive };

test("stopped windows separate archive confirmation, preview limits, and recoverable evidence gaps", () => {
  const expected = windowArchiveHandoff(job,run,"STOPPED",receipt);
  assert.equal(expected.state,"READY");
  assert.equal(expected.count,32);
  assert.equal(expected.assetId,"stream-window:"+run);
  assert.equal(expected.path,"/assets/stream-window:"+run);
  assert.equal(windowArchiveHandoff(job,run,"RUNNING",receipt).state,"RUNNING");
  assert.equal(windowArchiveHandoff(job,run,"STOPPED",{...receipt,windowArchive:{status:"LIMIT_EXCEEDED",rowCount:32}}).state,"LIMIT_EXCEEDED");
  assert.equal(windowArchiveHandoff(job,run,"STOPPED",{committedWindowCount:0,windowRows:[],savepointDigest:savepoint}).state,"EMPTY");
  const legacy = { committedWindowCount: 4, windowRows: Array(4).fill({}), savepointDigest: savepoint };
  assert.equal(windowArchiveHandoff(job,run,"STOPPED",legacy).state,"READY");
  for (const changed of [
    {...receipt,windowArchive:undefined},
    {...legacy,windowArchive:null},
    {...receipt,windowArchive:{...archive,rowCount:24}},
    {...receipt,windowArchive:{...archive,sha256:"unknown"}},
    {...receipt,savepointDigest:undefined},
    {...receipt,windowRows:[]},
  ]) assert.equal(windowArchiveHandoff(job,run,"STOPPED",changed).state,"UNCONFIRMED");
});

test("window asset handoff checks the exact job, run, savepoint, and whole row count", () => {
  const expected = windowArchiveHandoff(job,run,"STOPPED",receipt);
  const node = {id:expected.assetId,kind:"STREAM_WINDOW_SNAPSHOT",system:"LOCAL_KAFKA_FLINK",fields:[],
    name:"windows",businessName:"示例",description:"本机归档",domain:"行情",status:"VERIFIED",evidenceHash:"c".repeat(64),tags:[],
    versionId:run,rowCount:32,streamWindow:{jobId:job,runId:run,savepointDigest:savepoint}};
  const detail = {...node,metrics:[],standards:[],lineage:{focusAssetId:node.id,nodes:[node],edges:[]}};
  assert.equal(windowAssetMatches(detail,expected),true);
  for (const changed of [
    {...detail,id:"stream-window:"+other},
    {...detail,versionId:other},
    {...detail,rowCount:24},
    {...detail,status:"UNCONFIRMED"},
    {...detail,streamWindow:{...detail.streamWindow,jobId:other}},
    {...detail,streamWindow:{...detail.streamWindow,savepointDigest:"f".repeat(64)}},
  ]) assert.equal(windowAssetMatches(changed,expected),false);
});
