import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { PROJECT } from "../src/v2/request-scope.mjs";
import {
  modelRecordKinds, persistedWriteRecords, remoteRecordKinds, rollbackRecordKinds as kinds,
  settledRemoteJobStatuses, settledServiceCallOutcomes, settledServiceTestStatuses,
} from "../src/v2/rollback-write-records.mjs";
const rowLimit = 4096;
const protocol = "shuduo-persisted-writer-evidence/v1";
const scope = "PERSISTED_METADATA_ONLY";
const unconfirmed = reason => ({ protocol, scope, status: "UNCONFIRMED", reason });
const numericTimestampTypes = ["INTEGER", "UNSIGNED INTEGER", "DOUBLE"];
const sqlList = values => values.map(value => "'" + value + "'").join(",");
const sqlTimestampTypes = sqlList(numericTimestampTypes);
const recordField = field => `JSON_EXTRACT(d.record_json, '$.${field}')`;
const recordValue = field => `CAST(JSON_UNQUOTE(${recordField(field)}) AS BINARY)`;
const fieldType = field => `JSON_TYPE(${recordField(field)})`;
const jobStatus = recordValue("status"), jobStage = recordValue("stage");
const settledStage = `(${recordField("stage")} IS NULL OR ${fieldType("stage")} = 'NULL'
  OR ${jobStage} = 'COMPLETED' OR ${jobStage} = ${jobStatus})`;
const settledStatuses = sqlList(settledRemoteJobStatuses);

// The project row provides one committed snapshot. JSON_TABLE leaves business
// data, authentication records, requests and signed payloads in the database.
// Keep ambiguous records in the bounded scan. Settled calls and known terminal
// jobs with no unresolved result do not crowd out current writer evidence.
const query = `
  SELECT /*+ MAX_EXECUTION_TIME(5000) */
    s.revision, CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS UNSIGNED) AS observed_at_ms,
    JSON_UNQUOTE(JSON_EXTRACT(s.payload, '$.format')) = 'shuduo-metadata-snapshot/v1'
      AND CAST(JSON_UNQUOTE(JSON_EXTRACT(s.payload, '$.projectId')) AS BINARY) = CAST(s.project_id AS BINARY)
      AND JSON_TYPE(JSON_EXTRACT(s.payload, '$.documents')) = 'ARRAY' AS snapshot_matches,
    d.kind, CAST(d.project AS BINARY) = CAST(s.project_id AS BINARY) AS record_matches,
    JSON_TYPE(d.record_json) = 'OBJECT' AS record_valid,
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.status')), 80) AS job_status,
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.stage')), 80) AS job_stage,
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.state')), 80) AS signed_state,
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.outcome')), 80) AS call_outcome,
    JSON_TYPE(JSON_EXTRACT(d.record_json, '$.result')) AS tick_result_kind,
    LEFT(JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.result.state')), 80) AS tick_result_state,
    JSON_TYPE(JSON_EXTRACT(d.record_json, '$.finishedAt')) AS tick_finished_kind,
    CASE WHEN d.kind = 'agent_tick' AND JSON_TYPE(JSON_EXTRACT(d.record_json, '$.finishedAt')) IN (${sqlTimestampTypes})
      THEN JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.finishedAt')) END AS tick_finished_at,
    CASE WHEN JSON_TYPE(JSON_EXTRACT(d.record_json, '$.expiresAt')) IN (${sqlTimestampTypes})
      THEN JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.expiresAt')) END AS expires_at,
    JSON_TYPE(JSON_EXTRACT(d.record_json, '$.remoteSubmission')) AS remote_kind,
    JSON_TYPE(JSON_EXTRACT(d.record_json, '$.resultUnknown')) AS unknown_kind,
    JSON_UNQUOTE(JSON_EXTRACT(d.record_json, '$.resultUnknown')) = 'true' AS result_unknown
  FROM v2_project_state s
  LEFT JOIN JSON_TABLE(s.payload, '$.documents[*]' COLUMNS (
    kind VARCHAR(100) PATH '$.kind' ERROR ON EMPTY ERROR ON ERROR,
    project VARCHAR(100) PATH '$.project' ERROR ON EMPTY ERROR ON ERROR,
    record_json LONGTEXT PATH '$.data' ERROR ON EMPTY ERROR ON ERROR
  )) AS d ON d.kind IN (${sqlList(kinds)})
    AND CASE WHEN CAST(d.project AS BINARY) = CAST(s.project_id AS BINARY)
      AND JSON_TYPE(d.record_json) = 'OBJECT'
      AND (${recordField("remoteSubmission")} IS NULL OR ${fieldType("remoteSubmission")} IN ('NULL','OBJECT'))
      AND (${recordField("resultUnknown")} IS NULL OR ${fieldType("resultUnknown")} = 'NULL'
        OR (${fieldType("resultUnknown")} = 'BOOLEAN' AND ${recordValue("resultUnknown")} = 'false'))
      THEN NOT COALESCE(
        (CAST(d.kind AS BINARY) = 'service_call' AND ${recordValue("outcome")} IN (${sqlList(settledServiceCallOutcomes)}))
        OR (CAST(d.kind AS BINARY) = 'data_service_test' AND ${jobStatus} IN (${sqlList(settledServiceTestStatuses)}))
        OR (CAST(d.kind AS BINARY) IN (${sqlList(remoteRecordKinds)})
          AND ${jobStatus} IN (${settledStatuses}) AND ${settledStage})
        OR (CAST(d.kind AS BINARY) IN (${sqlList(modelRecordKinds)})
          AND ${jobStatus} IN (${settledStatuses},'APPLIED') AND ${settledStage}),
        FALSE
      )
      ELSE TRUE END
  WHERE s.project_id = ?
  LIMIT ${rowLimit + 1}
`;

export async function readPersistedWriters(connection) {
  let rows;
  try { [rows] = await connection.execute({ sql: query, timeout: 6000 }, [PROJECT]); }
  catch { return unconfirmed("METADATA_READ_FAILED"); }
  if (!Array.isArray(rows) || rows.length === 0) return unconfirmed("METADATA_ROW_MISSING");
  if (rows.length > rowLimit) return unconfirmed("METADATA_RECORD_LIMIT");
  const revision = Number(rows[0]?.revision), time = Number(rows[0]?.observed_at_ms);
  if (rows[0]?.revision == null || !Number.isSafeInteger(revision) || revision < 0 ||
      rows.some(row => row?.snapshot_matches !== 1 || Number(row.revision) !== revision))
    return unconfirmed("METADATA_SNAPSHOT_UNCONFIRMED");
  if (!Number.isSafeInteger(time) || time <= 0 || time > 8.64e15 ||
      rows.some(row => Number(row.observed_at_ms) !== time)) return unconfirmed("OBSERVATION_TIME_UNAVAILABLE");

  const records = new Map(kinds.map(kind => [kind, []]));
  for (const row of rows) {
    if (row.kind === null && rows.length === 1 && row.record_matches === null && row.record_valid === null) break;
    if (!records.has(row.kind) || row.record_matches !== 1 || row.record_valid !== 1 ||
        ![null, "NULL", "OBJECT"].includes(row.remote_kind) ||
        ![null, "NULL", "BOOLEAN"].includes(row.unknown_kind)) return unconfirmed("METADATA_RECORD_UNCONFIRMED");
    if (row.kind === "agent_tick" && (![null, "OBJECT"].includes(row.tick_result_kind) ||
        (row.tick_finished_kind !== null && !numericTimestampTypes.includes(row.tick_finished_kind)))) return unconfirmed("METADATA_RECORD_UNCONFIRMED");
    records.get(row.kind).push({
      status: row.job_status, stage: row.job_stage, state: row.signed_state,
      expiresAt: row.expires_at === null ? undefined : Number(row.expires_at),
      remoteSubmission: row.remote_kind === "OBJECT",
      resultUnknown: row.unknown_kind === "BOOLEAN" && row.result_unknown === 1,
      outcome: row.call_outcome,
      ...(row.kind === "agent_tick" ? {
        result: row.tick_result_kind === "OBJECT" ? { state: row.tick_result_state } : undefined,
        finishedAt: row.tick_finished_at === null ? undefined : Number(row.tick_finished_at),
      } : {}),
    });
  }

  const evidence = persistedWriteRecords({ store: { list: kind => records.get(kind) }, project: PROJECT, now: time });
  const status = evidence.unrecognizedStates ? "UNCONFIRMED"
    : Object.values(evidence.pending).some(Boolean) ? "PENDING_RECORDS" : "NO_PENDING_RECORDS";
  return { protocol, scope, status, observedAt: new Date(time).toISOString(), metadataRevision: revision, ...evidence };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const port = Number(env.V2_MYSQL_PORT ?? 3306);
  let connection;
  let report = unconfirmed("MYSQL_CONNECTION_NOT_CONFIGURED");
  if (process.argv.length === 2 && env.V2_MYSQL_HOST && env.V2_MYSQL_USER && env.V2_MYSQL_PASSWORD &&
      env.V2_MYSQL_DATABASE && Number.isInteger(port) && port > 0 && port <= 65535) {
    try {
      connection = await mysql.createConnection({ host: env.V2_MYSQL_HOST, port, user: env.V2_MYSQL_USER,
        password: env.V2_MYSQL_PASSWORD, database: env.V2_MYSQL_DATABASE, connectTimeout: 5000,
        ...(env.V2_MYSQL_SSL === "true" && { ssl: { rejectUnauthorized: true } }),
      });
      report = await readPersistedWriters(connection);
    } catch { report = unconfirmed("MYSQL_CONNECTION_UNAVAILABLE"); }
    finally { connection?.destroy(); }
  }
  console.log(JSON.stringify(report));
  if (report.status !== "NO_PENDING_RECORDS") process.exitCode = 2;
}
