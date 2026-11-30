#!/usr/bin/env node
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { contextIds, getContext, validationContractId } from "../src/v2/context.mjs";
import { parseCsv } from "../src/v2/ingestion.mjs";
import { encodeReportCsv } from "../src/v2/report-csv.mjs";
import { equalValidationNumber } from "../src/v2/validation-number.mjs";

const fields = ["client_id", "holding_market_value", "available_cash", "total_assets", "security_count"];
const maxResultBytes = 65536;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const fail = code => Object.assign(Error(code), { code });

function requireAbsolute(directory) {
  if (typeof directory !== "string" || !isAbsolute(directory)) throw fail("ABSOLUTE_DIRECTORY_REQUIRED");
}

export function prepareHoldingsBenchmark(destination) {
  requireAbsolute(destination);
  mkdirSync(destination, { mode: 0o700 });
  const samples = contextIds.map(id => {
    const { tables, businessDate, advisorId, classification } = getContext(id);
    if (classification !== "SYNTHETIC") throw fail("SYNTHETIC_FIXTURE_REQUIRED");
    mkdirSync(join(destination, id), { mode: 0o700 });
    const inputs = tables.map(({ name, columns, rows }) => {
      const file = `${id}/${name}.csv`;
      const csv = encodeReportCsv([columns.map(([field]) => field), ...rows]);
      writeFileSync(join(destination, file), csv, { flag: "wx", mode: 0o600 });
      return { table: name, file, columns, sha256: hash(csv) };
    });
    return { id, businessDate, advisorId, inputs, resultFile: `${id}.csv` };
  });
  const manifest = { protocol: "shuduo-holdings-benchmark-inputs/v1", contractId: validationContractId,
    classification: "SYNTHETIC", outputFields: fields, samples };
  writeFileSync(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return { protocol: manifest.protocol, contractId: validationContractId, sampleCount: samples.length };
}

function readResult(path) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > maxResultBytes) throw fail("RESULT_FILE_UNSUPPORTED");
    const bytes = Buffer.alloc(maxResultBytes + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(descriptor, bytes, used, bytes.length - used, used);
      if (!count) break;
      used += count;
    }
    if (used > maxResultBytes) throw fail("RESULT_FILE_UNSUPPORTED");
    try { return parseCsv(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used))); }
    catch { throw fail("RESULT_CSV_INVALID"); }
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function scoreSample(directory, id) {
  const { expected } = getContext(id);
  let result;
  try { result = readResult(join(directory, `${id}.csv`)); }
  catch (error) {
    if (error.code === "ENOENT") return { id, status: "MISSING", code: "RESULT_FILE_MISSING" };
    return { id, status: "FAILED", code: error.code === "RESULT_CSV_INVALID" ? error.code : "RESULT_FILE_UNREADABLE" };
  }
  const { headers, rows } = result;
  if (headers.length !== fields.length || !fields.every(field => headers.includes(field)))
    return { id, status: "FAILED", code: "OUTPUT_COLUMNS_MISMATCH" };
  const byClient = new Map(rows.map(row => [row.client_id, row]));
  if (rows.length !== expected.length || byClient.size !== rows.length || !expected.every(row => byClient.has(row.client_id)))
    return { id, status: "FAILED", code: "CLIENT_SCOPE_MISMATCH", rowCount: rows.length };

  const differingFields = fields.slice(1).filter(field =>
    expected.some(row => !equalValidationNumber(row[field], byClient.get(row.client_id)[field])));
  return differingFields.length
    ? { id, status: "FAILED", code: "METRICS_MISMATCH", rowCount: rows.length, differingFields }
    : { id, status: "PASSED", rowCount: rows.length };
}

export function scoreHoldingsBenchmark(directory) {
  requireAbsolute(directory);
  const cases = contextIds.map(id => scoreSample(directory, id));
  const passedCaseCount = cases.filter(item => item.status === "PASSED").length;
  return { protocol: "shuduo-holdings-benchmark-score/v1", scope: "FROZEN_SYNTHETIC_OUTPUT_CHECK",
    contractId: validationContractId, caseCount: cases.length, passedCaseCount,
    status: passedCaseCount === cases.length ? "PASSED" : "FAILED", cases };
}

function invokedDirectly(entry) {
  if (!entry) return false;
  try { return realpathSync(entry) === fileURLToPath(import.meta.url); }
  catch { return false; }
}

if (invokedDirectly(process.argv[1])) {
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true,
      options: { out: { type: "string" }, input: { type: "string" } } });
    const [action] = positionals;
    if (positionals.length !== 1 || !((action === "prepare" && values.out && !values.input) ||
        (action === "score" && values.input && !values.out))) throw fail("INVALID_BENCHMARK_ARGUMENTS");
    const result = action === "prepare" ? prepareHoldingsBenchmark(values.out) : scoreHoldingsBenchmark(values.input);
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "FAILED") process.exitCode = 2;
  } catch (error) {
    console.error(JSON.stringify({ code: ["ABSOLUTE_DIRECTORY_REQUIRED", "INVALID_BENCHMARK_ARGUMENTS", "EEXIST"].includes(error.code)
      ? error.code : "BENCHMARK_UNCONFIRMED" }));
    process.exitCode = 1;
  }
}
