import { randomUUID } from "node:crypto";
import { readSessionCredential } from "./session-credential.mjs";
import { invitedTaskReadHeaders } from "./invited-sql-context-preference.mjs";

export const V2_OPERATIONS = Object.freeze([
  'agent_clarification_source',
  'agent_clarification_reply',
  'manual_publication_detail',
  'manual_publication_create',
  'manual_publication_cancel',
  'manual_development_workflow',
  'manual_delivery_prepare',
  'manual_delivery_detail',
  'manual_delivery_advance',
  'manual_delivery_cancel',
  'agent_manual_continuation_read',
  'agent_continue_manual',
  'agent_assisted_continuation_read',
  'agent_assisted_continue',
  'agent_repair_comparison_basis',
  'agent_repair_comparison_create',
  'sql_run_comparison_candidates',
  'sql_run_compare',
  'sql_synced_positions',
  'sql_materialized_archives',
  'sql_materialized_positions',
  'sql_sync_archives',
  'sql_archived_positions',
  "agent_background_status",
  "agent_background_enable",
  "agent_background_resume",
  "agent_background_cancel",
  "data_service_sources",
  "data_service_task_evidence",
  "agent_development_workflow",
  "agent_request_lookup",
  "service_agent_plan_list",
  "service_agent_context",
  "service_agent_plan_create",
  "service_agent_plan_detail",
  "service_agent_plan_request",
  "service_agent_plan_apply",
  "service_agent_plan_cancel",
  "service_agent_plan_advance",
  "agent_context_derive",
  "agent_publication_detail",
  "agent_publication_history",
  "agent_publication_create",
  "agent_publication_stop",
  "status",
  "budget_status",
  "agent_intent_list",
  "agent_tool_list",
  "agent_intent_create",
  "agent_report_intent_request",
  "agent_intent_approval_list",
  "agent_intent_approval_create",
  "agent_intent_graph",
  "agent_chat_sql_development",
  "agent_invited_task_context",
  "agent_invited_task_delivery",
  "agent_invited_sql_start",
  "agent_invited_sql_start_request",
  "agent_chat_scope_changes",
  "agent_chat_change_delivery",
  "agent_chat_change_publication",
  "agent_chat_batch_consumption",
  "agent_publish_chat_change",
  "agent_prepare_chat_change_delivery",
  "agent_change_chat_scope",
  "agent_intent_cancel",
  "agent_specialist_cancel",
  "agent_intent_handoff_list",
  "agent_intent_handoff_create",
  "agent_intent_trace",
  "agent_journey",
  "agent_delivery_list",
  "agent_delivery_prepare",
  "agent_delivery_calendar_prepare",
  "agent_delivery_detail",
  "agent_delivery_cancel",
  "release_runs_list",
  "delivery_package_list",
  "delivery_package_detail",
  "delivery_package_create",
  "delivery_input_check",
  "delivery_input_evidence",
  "delivery_schedule_preview",
  "trading_calendar_list",
  "trading_calendar_detail",
  "trading_calendar_resolve",
  "delivery_package_verify",
  "delivery_verification_list",
  "delivery_verification_detail",
  "delivery_verification_cancel",
  "delivery_review_list",
  "sync_review_evidence_read",
  "delivery_review_create",
  "release_approval_list",
  "release_approve",
  "release_list",
  "release_detail",
  "release_create",
  "release_rollback",
  "release_cancel",
  "release_monitor",
  "dapi_list",
  "dapi_create",
  "xapi_list",
  "xapi_create",
  "service_test",
  "service_publish",
  "service_openapi",
  "data_service_batch_openapi",
  "service_recovery",
  "service_detail",
  "service_version_create",
  "service_activate",
  "service_history",
  "service_calls",
  "application_list",
  "application_create",
  "application_revoke",
  "service_invoke",
  "source_list",
  "source_create",
  "source_server_mysql_create",
  "source_test",
  "source_metadata",
  "source_revision",
  "sync_task_list",
  "sync_recovery_preview",
  "sync_recovery_save",
  "sync_task_create",
  "sync_task_run",
  "sync_run_request",
  "sync_run_request_settle",
  "sync_target_rows",
  "sync_run_snapshot",
  "ingestion_plan_list",
  "ingestion_plan_create",
  "ingestion_plan_apply",
  "stream_source_list",
  "stream_source_create",
  "stream_source_revision",
  "stream_job_list",
  "stream_job_create",
  "stream_job_start",
  "stream_job_stop",
  "stream_job_recover",
  "stream_job_state",
  "stream_job_checkpoints",
  "stream_monitor",
  "realtime_plan_list",
  "realtime_plan_create",
  "realtime_plan_apply",
  "asset_list",
  "asset_detail",
  "asset_lineage",
  "asset_impact",
  "asset_annotate",
  "asset_annotation_submit",
  "asset_annotation_request",
  "metric_list",
  "metric_create",
  "metric_run",
  "standard_list",
  "standard_create",
  "standard_check",
  "asset_agent_list",
  "asset_agent_create",
  "asset_agent_request",
  "contract_list",
  "contract_detail",
  "contract_create",
  "contract_assess",
  "contract_version",
  "contract_check",
  "service_contract_gates",
  "service_contract_gate_bind",
  "service_contract_gate_version",
  "service_contract_gate_request",
  "quality_overview",
  "quality_rule_list",
  "quality_rule_create",
  "quality_rule_version",
  "quality_rule_version_request",
  "quality_archive_inputs",
  "quality_run_request",
  "quality_rule_run",
  "quality_plan_list",
  "quality_plan_create",
  "quality_plan_apply",
  "security_overview",
  "security_persona_list",
  "security_policy_list",
  "security_policy_create",
  "security_policy_version",
  "security_query",
  "security_export_csv",
  "member_security_scope",
  "member_security_query",
  "member_security_export",
  "security_request_list",
  "security_request_create",
  "security_request_review",
  "security_audit_list",
  "security_plan_list",
  "security_plan_create",
  "security_plan_apply",
  "report_overview",
  "report_published_create",
  "report_published_request",
  "report_published_resume",
  "report_published_quality",
  "report_published_quality_run",
  "report_wealth_consumption",
  "report_dataset_list",
  "report_dataset_create",
  "report_dataset_refresh",
  "report_list",
  "report_create",
  "report_version",
  "report_run",
  "report_export",
  "report_plan_list",
  "report_plan_create",
  "report_plan_request",
  "report_plan_apply",
  "ops_overview",
  "ops_refresh",
  "ops_incident_list",
  "ops_incident_detail",
  "ops_incident_acknowledge",
  "ops_incident_resolve",
  "ops_diagnosis_list",
  "ops_diagnosis_create",
  "full_lifecycle_evaluation_latest",
]);

export class V2ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = "V2ApiError";
    this.status = status;
    this.code = code;
  }
}

async function readJsonAttachment(response, filename) {
  const limit = 128 * 1024;
  if (response.status !== 200 ||
      response.headers.get("content-disposition") !== `attachment; filename="${filename}"` ||
      response.headers.get("cache-control") !== "no-store" ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "") ||
      Number(response.headers.get("content-length")) > limit || !response.body) {
    await response.body?.cancel().catch(() => {});
    const message = response.status === 409 ? "附件摘要已变化，请重新核对"
      : `无法取得所选 JSON 附件（HTTP ${response.status}）`;
    throw new V2ApiError(message, response.status, "JSON_ATTACHMENT_REJECTED");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > limit) throw new V2ApiError("JSON 附件超过大小限制", response.status, "JSON_ATTACHMENT_TOO_LARGE");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof V2ApiError) throw error;
    throw new V2ApiError("JSON 附件读取中断", response.status, "JSON_ATTACHMENT_INTERRUPTED");
  } finally {
    reader.releaseLock();
  }
}

export class V2Client {
  constructor({
    baseUrl = "http://127.0.0.1:3100/api/v2",
    client = "cli",
    projectId = "project-securities-lab",
    fetchImpl = fetch,
    timeoutMs = 15000,
    sessionFile,
  } = {}) {
    const parsed = new URL(baseUrl);
    if (!["http:", "https:"].includes(parsed.protocol))
      throw new Error("V2 API地址必须使用HTTP或HTTPS");
    if (!['workbench', 'cli', 'mcp'].includes(client))
      throw new Error("V2客户端类型不受支持");
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.client = client;
    this.projectId = projectId;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.sessionFile = sessionFile;
  }

  async request(
    path,
    {
      method = "GET",
      body,
      authorization,
      actorId,
      idempotencyKey,
      timeoutMs,
      attachmentFilename,
    } = {},
  ) {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//"))
      throw new Error("V2 API路径不合法");
    if (attachmentFilename !== undefined &&
        (method !== "GET" || typeof attachmentFilename !== "string" || !/^[A-Za-z0-9_-]+\.json$/.test(attachmentFilename)))
      throw new Error("JSON 附件请求参数不合法");
    const session=this.sessionFile&&!authorization?readSessionCredential(this.sessionFile,this.baseUrl,this.projectId):undefined;
    if(authorization&&actorId)throw Error('APPLICATION_ACTOR_OVERRIDE_FORBIDDEN');
    if(session){const target=new URL(this.baseUrl+path),base=new URL(this.baseUrl);if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname+'/'))throw Error('SESSION_REQUEST_SCOPE_INVALID');if(actorId)throw Error('SESSION_ACTOR_OVERRIDE_FORBIDDEN');}
    const controller = AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      response = await this.fetchImpl(this.baseUrl + path, {
        method,
        redirect: "error",
        signal: controller,
        headers: {
          Accept: "application/json",
          "X-Shuduo-Client": this.client,
          "X-Project-Id": this.projectId,
          ...invitedTaskReadHeaders(method,path),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...(method === "GET"
            ? {}
            : { "Idempotency-Key": idempotencyKey ?? randomUUID() }),
          ...(authorization ? { Authorization: authorization } : {}),
          ...(session ? {Cookie:session.cookie,...(method==='GET'?{}:{'X-CSRF-Token':session.csrfToken})}:{}),
          ...(actorId ? { "X-Actor-Id": actorId } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    if (attachmentFilename !== undefined) return readJsonAttachment(response, attachmentFilename);
    let value;
    try {
      value = await response.json();
    } catch {
      throw new V2ApiError("V2 API返回了无法解析的响应", response.status);
    }
    if (!response.ok)
      throw new V2ApiError(
        value.message ?? `V2 API请求失败（${response.status}）`,
        response.status,
        value.code,
      );
    return value;
  }
}
