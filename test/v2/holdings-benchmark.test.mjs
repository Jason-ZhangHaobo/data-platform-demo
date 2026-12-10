import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contextIds, getContext, validationContractId } from "../../src/v2/context.mjs";
import { encodeReportCsv } from "../../src/v2/report-csv.mjs";
import { prepareHoldingsBenchmark, scoreHoldingsBenchmark } from "../../scripts/benchmark-holdings-workflow.mjs";

const rootFor = t => {
  const root = mkdtempSync(join(tmpdir(), "holdings-benchmark-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test("benchmark exports the same five synthetic input sets without review answers", t => {
  const destination = join(rootFor(t), "inputs");
  const prepared = prepareHoldingsBenchmark(destination);
  const manifestText = readFileSync(join(destination, "manifest.json"), "utf8");
  const manifest = JSON.parse(manifestText);
  assert.equal(prepared.sampleCount, 5);
  assert.equal(manifest.contractId, validationContractId);
  assert.deepEqual(manifest.samples.map(sample => sample.id), contextIds);
  assert.doesNotMatch(manifestText, /expected|referenceSql/);
  for (const sample of manifest.samples) {
    const context = getContext(sample.id);
    assert.equal(sample.businessDate, context.businessDate);
    assert.equal(sample.advisorId, context.advisorId);
    for (const input of sample.inputs) {
      const table = context.tables.find(table => table.name === input.table);
      const source = readFileSync(join(destination, input.file), "utf8");
      assert.equal(source, encodeReportCsv([table.columns.map(([name]) => name), ...table.rows]));
      assert.equal(input.sha256, createHash("sha256").update(source).digest("hex"));
    }
  }
  assert.throws(() => prepareHoldingsBenchmark(destination), { code: "EEXIST" });
  assert.equal(readFileSync(join(destination, "manifest.json"), "utf8"), manifestText);
});

test("benchmark reports case and field failures without returning raw rows", t => {
  const directory = rootFor(t);
  const columns = ["client_id", "available_cash", "total_assets", "holding_market_value", "security_count"];
  const write = (id, rows, headers = columns) => writeFileSync(join(directory, `${id}.csv`),
    encodeReportCsv([headers, ...rows.map(row => headers.map(field => row[field]))]));
  for (const id of contextIds) write(id, getContext(id).expected.toReversed());
  assert.equal(scoreHoldingsBenchmark(directory).passedCaseCount, 5);

  const changed = getContext("cash-change").expected;
  changed[0].available_cash = "1234567.00";
  changed[0].total_assets = "1236067.00";
  write("cash-change", changed);
  write("cash-only-client", getContext("cash-only-client").expected.slice(0, 2));
  write("duplicate-position", getContext("duplicate-position").expected, [...columns, "extra"]);
  rmSync(join(directory, "equal-value-positions.csv"));
  const report = scoreHoldingsBenchmark(directory);
  assert.equal(report.caseCount, 5);
  assert.equal(report.passedCaseCount, 1);
  assert.equal(report.status, "FAILED");
  assert.deepEqual(report.cases[1], { id: "cash-change", status: "FAILED", code: "METRICS_MISMATCH",
    rowCount: 2, differingFields: ["available_cash", "total_assets"] });
  assert.equal(report.cases[2].code, "OUTPUT_COLUMNS_MISMATCH");
  assert.equal(report.cases[3].status, "MISSING");
  assert.equal(report.cases[4].code, "CLIENT_SCOPE_MISMATCH");
  assert.doesNotMatch(JSON.stringify(report), /1234567|CLIENT-001/);
  assert.throws(() => execFileSync(process.execPath, ["scripts/benchmark-holdings-workflow.mjs", "score", "--input", directory],
    { stdio: "pipe" }), error => error.status === 2 && JSON.parse(error.stdout).caseCount === 5);
});

test("CLI runs when invoked through a filesystem alias", t => {
  const root = rootFor(t), alias = join(root, "benchmark.mjs"), destination = join(root, "prepared");
  symlinkSync(fileURLToPath(new URL("../../scripts/benchmark-holdings-workflow.mjs", import.meta.url)), alias);
  const result = execFileSync(process.execPath, [alias, "prepare", "--out", destination], { encoding: "utf8" });
  assert.equal(JSON.parse(result).sampleCount, 5);
  assert.equal(JSON.parse(readFileSync(join(destination, "manifest.json"))).classification, "SYNTHETIC");
});

test("workflow comparison rejects non-loopback and ambiguous model endpoints before recording a run", t => {
  const out = join(rootFor(t), "comparison.json");
  for (const endpoint of ["https://example.invalid:443/v1", "http://127.0.0.1:8080/v1",
    "https://127.0.0.1:8080/v1?ignored=true", "https://127.0.0.1/v1"]) {
    assert.throws(() => execFileSync(process.execPath,
      ["scripts/compare-v2-developer-workflows.mjs", "--live-local-model", "--out", out], {
        env: { PATH: process.env.PATH, V2_MODEL_BASE_URL: endpoint, V2_MODEL: "fictional-local",
          DASHSCOPE_API_KEY: "fixture-credential-not-for-output" },
        stdio: "pipe", timeout: 3000,
      }), error => error.status === 1 && /explicit HTTPS loopback port/.test(String(error.stderr)) &&
        !String(error.stderr).includes("fixture-credential-not-for-output"));
    assert.equal(existsSync(out), false);
  }
});

test("an unavailable runtime records an incomplete pair without starting the other path or overwriting its report",t=>{
  const dir=rootFor(t),out=join(dir,"full.json");
  const args=["scripts/compare-v2-developer-workflows.mjs","--through-consumption","--out",out];
  const options={env:{PATH:process.env.PATH,JAVA_HOME:join(dir,"missing-java"),V2_PYTHON:join(dir,"missing-python")},stdio:"pipe",timeout:5000};
  assert.throws(()=>execFileSync(process.execPath,args,options),error=>error.status===2);
  const bytes=readFileSync(out,"utf8"),report=JSON.parse(bytes);
  assert.equal(report.status,"INCOMPLETE");
  assert.equal(report.manual.failureCode,"LOCAL_SPARK_UNAVAILABLE");
  assert.equal(report.manual.stoppedStage,"DEVELOPMENT");
  assert.equal(report.agent.status,"NOT_RUN");
  assert.equal(report.realModelCalls,0);
  assert.equal(report.comparison,undefined);
  assert.ok(existsSync(join(dir,report.evidenceDirectory,report.manual.projectDirectory)));
  assert.throws(()=>execFileSync(process.execPath,args,options));
  assert.equal(readFileSync(out,"utf8"),bytes);
});
