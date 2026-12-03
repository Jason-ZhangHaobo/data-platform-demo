#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const protocol = "shuduo-local-frozen-replication/v1";
const files = ["metadata.sqlite", "business.sqlite", "reports.sqlite", "input-evidence.json", "positions.csv",
  "delivery-package.json", "batch-1-lineage.json", "batch-2-lineage.json", "batch-1-quality.json", "batch-2-quality.json"];
const sha = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const text = value => typeof value === "string" && value.trim() === value && value.length > 0 && value.length <= 128;
const exact = (object, keys) => object && typeof object === "object" && !Array.isArray(object) &&
  Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key));
const bad = code => { throw Object.assign(Error(code), { code }); };
const digest = value => createHash("sha256").update(value).digest("hex");

export function verifiedHandoffArgs(directory, expectedManifestSha256) {
  if (typeof directory !== "string" || !directory.trim() || !sha(expectedManifestSha256))
    bad("SYNC_HANDOFF_ARGUMENTS_REQUIRED");
  const root = resolve(directory), path = name => join(root, name);
  if (!lstatSync(root).isDirectory()) bad("SYNC_HANDOFF_DIRECTORY_INVALID");
  const raw = checkedFile(path("manifest.json"), 64 * 1024);
  if (digest(raw) !== expectedManifestSha256) bad("SYNC_HANDOFF_MANIFEST_MISMATCH");
  let manifest;
  try { manifest = JSON.parse(raw.toString("utf8")); }
  catch { bad("SYNC_HANDOFF_MANIFEST_INVALID"); }
  if (!exact(manifest, ["protocol", "scope", "sourceCommit", "project", "actor", "releaseId", "batchIds", "packageDigest",
    "requestId", "testClockUnitMs", "files"]) || manifest.protocol !== protocol || manifest.scope !== "LOCAL_SAVED_EVIDENCE" ||
    typeof manifest.sourceCommit !== "string" || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit) || !text(manifest.actor) ||
    !text(manifest.project) || !uuid(manifest.releaseId) || !Array.isArray(manifest.batchIds) || manifest.batchIds.length !== 2 ||
    !manifest.batchIds.every(uuid) || manifest.batchIds[0] === manifest.batchIds[1] || !sha(manifest.packageDigest) ||
    typeof manifest.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(manifest.requestId) ||
    !Number.isSafeInteger(manifest.testClockUnitMs) || manifest.testClockUnitMs < 1 ||
    !exact(manifest.files, files) || !files.every(name => sha(manifest.files[name]))) bad("SYNC_HANDOFF_MANIFEST_INVALID");
  for (const name of files) {
    if (name.endsWith(".sqlite") && ["-wal", "-shm", "-journal"].some(suffix => existsSync(path(name + suffix))))
      bad("SYNC_HANDOFF_SQLITE_NOT_SEALED");
    if (digest(checkedFile(path(name), name.endsWith(".sqlite") ? 32 * 1024 * 1024 : 5_000_000)) !== manifest.files[name])
      bad("SYNC_HANDOFF_FILE_MISMATCH");
  }
  return { manifest, args: [
    "--metadata", path("metadata.sqlite"), "--business-snapshots", path("business.sqlite"), "--report-snapshots", path("reports.sqlite"),
    "--source-csv", path("positions.csv"), "--package-file", path("delivery-package.json"), "--input-evidence", path("input-evidence.json"),
    "--package-digest", manifest.packageDigest, "--release-id", manifest.releaseId, "--agent-request-id", manifest.requestId,
    "--lineage", path("batch-1-lineage.json"), "--lineage", path("batch-2-lineage.json"), "--verify-quality",
    "--quality-receipt", path("batch-1-quality.json"), "--quality-receipt", path("batch-2-quality.json"),
    `--project=${manifest.project}`, `--actor=${manifest.actor}`, "--test-clock-unit-ms", String(manifest.testClockUnitMs),
  ] };
}

function checkedFile(path, limit) {
  let stat;
  try { stat = lstatSync(path); }
  catch { bad("SYNC_HANDOFF_FILE_MISSING"); }
  if (!stat.isFile() || stat.size < 1 || stat.size > limit) bad("SYNC_HANDOFF_FILE_INVALID");
  const data = readFileSync(path);
  if (data.length !== stat.size) bad("SYNC_HANDOFF_FILE_MISMATCH");
  return data;
}

function main() {
  try {
    const { values } = parseArgs({options:{directory:{type:"string"},"manifest-sha256":{type:"string"}}});
    const {manifest,args} = verifiedHandoffArgs(values.directory, values["manifest-sha256"]);
    const script = fileURLToPath(new URL("./verify-saved-sync-sql-lifecycle.mjs", import.meta.url));
    const child = spawnSync(process.execPath, [script, ...args], {encoding:"utf8", env:{}, timeout:60_000, maxBuffer:2 * 1024 * 1024});
    if (child.error || child.status===null) bad("SYNC_HANDOFF_VERIFIER_FAILED");
    if (!child.stdout && child.status===0) bad("SYNC_HANDOFF_REPORT_MISMATCH");
    if (child.stderr) process.stderr.write(child.stderr);
    if (child.stdout) {
      const report=JSON.parse(child.stdout), batches=report.publication?.batches;
      if (report.protocol!=="shuduo-saved-sync-sql-lifecycle/v3" || report.publication?.releaseId!==manifest.releaseId ||
          report.publication.packageDigest!==manifest.packageDigest || report.requirement?.requestId!==manifest.requestId ||
          batches?.length!==2 || !batches.every((batch,index)=>batch.batchId===manifest.batchIds[index])) bad("SYNC_HANDOFF_REPORT_MISMATCH");
      process.stdout.write(child.stdout);
    }
    process.exitCode = child.status;
  } catch (error) {
    const code=typeof error?.code==="string" && /^SYNC_HANDOFF_[A-Z0-9_]+$/.test(error.code)?error.code:"SYNC_HANDOFF_FAILED";
    process.stderr.write(JSON.stringify({status:"FAILED",code})+"\n");
    process.exitCode=1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) main();
