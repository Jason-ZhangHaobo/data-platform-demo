import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifiedHandoffArgs } from "../../scripts/verify-saved-sync-sql-handoff.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const names = ["metadata.sqlite", "business.sqlite", "reports.sqlite", "input-evidence.json", "positions.csv",
  "delivery-package.json", "batch-1-lineage.json", "batch-2-lineage.json", "batch-1-quality.json", "batch-2-quality.json"];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "shuduo-synthetic-handoff-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const path = name => join(dir,name), write = (name,data) => writeFileSync(path(name),data);
  for (const name of names) write(name,name);
  const manifest = {protocol:"shuduo-local-frozen-replication/v1",scope:"LOCAL_SAVED_EVIDENCE",sourceCommit:"a".repeat(40),
    project:"fictional-test-project",actor:"local-engineer",releaseId:randomUUID(),batchIds:[randomUUID(),randomUUID()],
    packageDigest:"b".repeat(64),requestId:randomUUID(),testClockUnitMs:1000,files:Object.fromEntries(names.map(name=>[name,sha(name)]))};
  const save = value => { const data=JSON.stringify(value); write("manifest.json",data); return sha(data); };
  return {dir,path,write,save,manifest,digest:save(manifest)};
}

test("the trusted handoff maps to the original publication and both quality receipts without a landing database", t => {
  const f=fixture(t),actual=verifiedHandoffArgs(f.dir,f.digest);
  assert.deepEqual(actual.manifest,f.manifest);
  for (const [flag,value] of [["--release-id",f.manifest.releaseId],["--agent-request-id",f.manifest.requestId],
    ["--input-evidence",f.path("input-evidence.json")]]) {
    assert.equal(actual.args[actual.args.indexOf(flag)+1],value);
  }
  assert.ok(actual.args.includes("--verify-quality"));
  assert.equal(actual.args.filter(value=>value==="--quality-receipt").length,2);
  assert.ok(!actual.args.includes("--landing-snapshots"));
});

test("the handoff rejects digest changes, wrong scope, or a duplicate batch", t => {
  const f=fixture(t);
  assert.throws(()=>verifiedHandoffArgs(f.dir,"0".repeat(64)),{code:"SYNC_HANDOFF_MANIFEST_MISMATCH"});
  for (const patch of [{scope:"VERIFIED_CLOUD"},{batchIds:Array(2).fill(f.manifest.batchIds[0])},
    {files:{...f.manifest.files,"unrelated.sqlite":"a".repeat(64)}}]) {
    const updated=f.save({...f.manifest,...patch});
    assert.throws(()=>verifiedHandoffArgs(f.dir,updated),{code:"SYNC_HANDOFF_MANIFEST_INVALID"});
  }
  f.save(f.manifest);
  f.write("positions.csv","different-source");
  assert.throws(()=>verifiedHandoffArgs(f.dir,f.digest),{code:"SYNC_HANDOFF_FILE_MISMATCH"});
});

test("the handoff requires sealed databases and regular saved files",t=>{
  const f=fixture(t);
  f.write("metadata.sqlite-wal","unfinished");
  assert.throws(()=>verifiedHandoffArgs(f.dir,f.digest),{code:"SYNC_HANDOFF_SQLITE_NOT_SEALED"});
  rmSync(f.path("metadata.sqlite-wal"));
  rmSync(f.path("batch-1-quality.json"));
  assert.throws(()=>verifiedHandoffArgs(f.dir,f.digest),{code:"SYNC_HANDOFF_FILE_MISSING"});
  symlinkSync(f.path("batch-2-quality.json"),f.path("batch-1-quality.json"));
  assert.throws(()=>verifiedHandoffArgs(f.dir,f.digest),{code:"SYNC_HANDOFF_FILE_INVALID"});
});
