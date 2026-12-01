import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fundContext } from "../../src/v2/fund-lookthrough.mjs";
import { getContext, referenceSqlForContext } from "../../src/v2/context.mjs";
import { runSpark } from "../../src/v2/spark.mjs";

const python = existsSync(".runtime/python/bin/python") ? resolve(".runtime/python/bin/python") : "python3";
const wrongSource = "SELECT synthetic_alias.manager_id FROM fund_positions synthetic_alias";
const missingProjection = "WITH weights AS (SELECT fund_code FROM fund_allocations) SELECT asset_class FROM weights";

test("the local worker rejects registered fields before starting Spark", async t => {
  const root = mkdtempSync(join(tmpdir(), "fund-column-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { python, root: resolve("."), artifactRoot: root, javaHome: join(root, "no-java-here"),
    pythonPath: process.env.PYTHONPATH, available: true, retainArtifacts: false };
  for (const [sql, field] of [[wrongSource, "manager_id"], [missingProjection, "asset_class"]]) {
    const run = await runSpark({ sql, context: fundContext(), fundColumnPreflight: true }, config);
    assert.equal(run.exitCode, 0);
    assert.equal(run.status, "FAILED");
    assert.equal(run.mainSqlExecuted, false);
    assert.equal(run.code, "FUND_SQL_FIELD_UNRESOLVED");
    assert.equal(run.preflightField, field);
    assert.match(run.error, /未提交 Spark/);
    assert.doesNotMatch(run.error, /synthetic_alias|SELECT/);
    assert.equal(run.rows, undefined);
  }
});

test("the field check accepts valid CTEs and leaves grouping validation to Spark", () => {
  const context = fundContext();
  const harness = [
    "import json, sys",
    "sys.path.insert(0, 'src/v2')",
    "from worker import unresolved_fund_field, validate_sql",
    "p = json.load(sys.stdin)",
    "print(json.dumps([unresolved_fund_field(validate_sql(sql, p['context']), p['context']) for sql in p['queries']]))",
  ].join("\n");
  const queries = [
    referenceSqlForContext(context.id),
    "WITH owned(id) AS (SELECT p.portfolio_id FROM portfolios p) SELECT id FROM owned",
    "SELECT P.MANAGER_ID FROM portfolios P",
    "SELECT portfolio_id, fund_code, SUM(market_value) FROM fund_positions GROUP BY portfolio_id",
    "SELECT synthetic_private_field FROM fund_positions",
  ];
  const result = spawnSync(python, ["-c", harness], {
    input: JSON.stringify({ context: getContext(context.id), queries }), encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), queries.map(() => null));
});

test("fund grouping locations require one unaggregated reference and a simple analyzer parameter", () => {
  const harness = [
    "import json, sys",
    "sys.path.insert(0, 'src/v2')",
    "from worker import fund_grouping_line",
    "p = json.load(sys.stdin)",
    "print(json.dumps([fund_grouping_line(sql, expression) for sql, expression in p]))",
  ].join("\n");
  const sql = "SELECT portfolio_id,\nmarket_value, SUM(market_value)\nFROM fund_positions GROUP BY portfolio_id";
  const queries = [
    [sql, '"market_value"'],
    [sql, "`market_value`"],
    [sql, "market_value"],
    [sql, 'market_value || "PRIVATE_TEXT"'],
    ["SELECT SUM(market_value) FROM fund_positions GROUP BY portfolio_id", '"market_value"'],
    ["SELECT market_value, market_value FROM fund_positions GROUP BY portfolio_id", '"market_value"'],
    ["SELECT market_value FROM fund_positions", '"market_value"'],
  ];
  const result = spawnSync(python, ["-c", harness], {
    input: JSON.stringify(queries), encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [2, 2, 2, null, null, null, null]);
});
