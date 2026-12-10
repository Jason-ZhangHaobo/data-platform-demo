#!/usr/bin/env node
import {readNativeSyncPublication,submitNativeSyncPublication} from '../src/v2/native-sync-publication-client.mjs';
import {prepareAgentCalendar,agentDeliveryWorkflowPath,agentCalendarRequestWorkflowPath} from '../src/v2/agent-calendar-client.mjs';
import {readPackageInputCheck} from '../src/v2/package-input-check-client.mjs';
import {readNativeSyncReview} from '../src/v2/native-sync-review-client.mjs';
import {readInputEvidence} from '../src/v2/input-evidence-client.mjs';
import {csvChangeConfig,csvChangeRequestId} from '../src/v2/csv-changelog-client.mjs';
import {exportMemberSecurityCsv,exportSecureQueryCsv} from '../src/v2/security-export-client.mjs';
import {qualityRunBody,qualityArchiveInputsPath,qualityRunRequestPath} from '../src/v2/quality-input-client.mjs';
import {readFrozenSchedule} from '../src/v2/frozen-schedule-client.mjs';
import {readTradingCalendars,readTradingCalendarVersion,readTradingDay} from '../src/v2/trading-calendar-client.mjs';
import {readQualityVersionRequest,qualityVersionRequestPath} from '../src/v2/quality-version-request.mjs';
import {syncRunSnapshotPath} from '../src/v2/sync-run-snapshot-client.mjs';
import { readSyncRunRequest, settleSyncRunRequest } from "../src/v2/sync-run-request.mjs";
import {readSyncSqlArchives,readArchivedSyncedPositions,readMaterializedSyncSqlArchives,readMaterializedSyncedPositions} from '../src/v2/sync-sql-output-schema-client.mjs';
import { readDeliveryAdvance, readDeliveryPreparationSource } from "../src/v2/delivery-preparation-request.mjs";
import { submitFundPreparation, readFundPreparation, executeFundPreparation, readFundExecutionPreflight } from "../src/v2/fund-preparation-client.mjs";
import { recheckFundRehearsal } from "../src/v2/fund-rehearsal-recheck.mjs";
import {distributionReportMetricIds} from '../src/v2/distribution-report-contract.mjs';
import { assetResourcePath } from "../src/v2/asset-resource-path.mjs";
import { assetAgentRequestPath } from "../src/v2/asset-agent-request.mjs";
import { readFrozenAssetQuality } from "../src/v2/frozen-asset-quality-client.mjs";
import { submitAssetAnnotation, readAssetAnnotationRequest } from "../src/v2/asset-annotation-client.mjs";
import readline from "node:readline";
import { V2Client, V2_OPERATIONS } from "../src/v2/client.mjs";
import{readSqlRunComparison,readRunComparisonCandidates}from'../src/v2/run-comparison-client.mjs';
import {readSyncSqlOutputSchema,readSyncedPositions,readSyncReviewEvidence} from "../src/v2/sync-sql-output-schema-client.mjs";
import {submitPublishedReport,lookupPublishedReport,resumePublishedReport,readPublishedReportResult,readPublishedReportEvidence,readPublishedReportDevelopment,readPublishedReportConsumption} from '../src/v2/published-report-client.mjs';
import {readCustomerAssetAnalysis} from '../src/v2/customer-asset-analysis-client.mjs';
import {readReportIntent} from '../src/v2/report-intent-client.mjs';
import { readFundReportQuality, runFundReportQuality } from '../src/v2/fund-report-quality-client.mjs';
import { readWealthConsumption } from '../src/v2/wealth-report-consumption-client.mjs';
import {readReportProvenance} from '../src/v2/report-provenance-client.mjs';
import {readPrivateBatchSummary} from "../src/v2/private-batch-report-client.mjs";
import {readPrivateBatchCustomerAnalysis,readPrivateBatchCustomerCsv} from "../src/v2/private-batch-customer-analysis-client.mjs";
import {readBatchArchive} from "../src/v2/private-batch-archive-client.mjs";
import{submitServiceGateWrite,lookupServiceGateWrite}from'../src/v2/service-contract-gate-client.mjs';
import{publishedReportSourceSchema,publishedReportMetricIds}from'../src/v2/published-report-request.mjs';
import {createContextDerivedTask,readChatScopeChanges,submitChatScopeChange} from "../src/v2/agent-derivation-client.mjs";
import {readChatChangeDelivery,prepareChatChangeDelivery} from "../src/v2/chat-change-delivery-client.mjs";
import {readChatChangePublication,publishChatChange} from "../src/v2/chat-change-publication-client.mjs";
import {readChatChangeConsumption} from "../src/v2/chat-change-consumption-client.mjs";
import {readInvitedSqlContext} from "../src/v2/invited-sql-context-client.mjs";
import {readInvitedSqlDebug} from "../src/v2/invited-sql-debug-client.mjs";
import {readInvitedTaskDelivery} from "../src/v2/invited-task-delivery-client.mjs";
import {recoverInvitedSqlStart,submitInvitedSqlStart} from "../src/v2/invited-sql-start.mjs";
import {readDerivedComparison} from "../src/v2/derived-comparison-client.mjs";
import {readRepairComparisonBasis,createComparisonRepairTask} from '../src/v2/repair-comparison-client.mjs';
import {readManualDeliveryWorkflow,prepareManualDelivery} from '../src/v2/manual-delivery-client.mjs';
import {readAssistedContinuation,createAssistedContinuation} from '../src/v2/assisted-continuation-client.mjs';
import {readManualContinuation,createManualContinuation} from '../src/v2/manual-continuation-client.mjs';
import {readSqlClarification,createSqlClarification} from '../src/v2/sql-clarification-client.mjs';
import {readStandaloneWorkflow,readStandaloneDetail,prepareStandaloneManual,mutateStandaloneManual} from '../src/v2/standalone-manual-client.mjs';
import {readStandalonePublication,publishStandaloneManual,cancelStandalonePublication} from '../src/v2/standalone-manual-publication-client.mjs';
import {callServicePlan} from '../src/v2/service-plan-client.mjs';
import {readServiceAgentContext} from '../src/v2/service-agent-context-client.mjs';
import {agentConsumptionPath,agentConsumptionReceiptPath,readAgentConsumption} from '../src/v2/agent-consumption-request.mjs';
import {agentReviewEvidencePath,publicationApprovalStep,publicationSelectorInput,publicationPreflightPath,publicationHistoryPath,publicationReadPath,publicationRequestReceiptPath} from "../src/v2/publication-request.mjs";
import {readPublicationHistoryAttachment} from "../src/v2/publication-history-file.mjs";
import {agentExecutionEvidencePath} from "../src/v2/agent-execution-evidence.mjs";
import {serviceSourceReadPath} from "../src/v2/service-source-request.mjs";
import {serviceGrantRequestPath} from "../src/v2/service-grant-request.mjs";
import {servicePreparationSchema,submitPreparedServiceAction} from "../src/v2/service-preparation-request.mjs";
import {readInvitedPagesGrant} from "../src/v2/invited-pages-grant-client.mjs";
import {revokeServiceApplication} from "../src/v2/service-revocation-client.mjs";
import {readServiceDraftRequest,serviceDraftRequestPath} from "../src/v2/service-draft-request.mjs";
import {readServiceSwitchRequest} from "../src/v2/service-switch-request.mjs";
import {readBatchServiceDocument} from '../src/v2/batch-service-document.mjs';

const publicationIdSchema={type:"string",pattern:"^[A-Za-z0-9_-]{1,100}$"};
const servicePlanSourceSchema={type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'},manualDeliveryTaskId:{type:'string',format:'uuid'},packageDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},releaseId:{type:'string',format:'uuid'},sourceReleaseRunId:{type:'string',format:'uuid'}},required:['packageDigest','releaseId','sourceReleaseRunId'],oneOf:[{required:['taskId'],not:{required:['manualDeliveryTaskId']}},{required:['manualDeliveryTaskId'],not:{required:['taskId']}}]};
const publicationProperties={sourceKind:{type:"string",enum:["AGENT","MANUAL"]},sourceRunId:publicationIdSchema,packageDigest:{type:"string",pattern:"^[a-f0-9]{64}$"},verificationId:publicationIdSchema,releaseId:publicationIdSchema};
const publicationPreflightSchema = {
  type: "object", additionalProperties: false,
  properties: {taskId: publicationIdSchema, sourceRunId: publicationIdSchema,
    packageDigest: publicationProperties.packageDigest, verificationId: publicationIdSchema},
  required: ["taskId", "sourceRunId", "packageDigest", "verificationId"],
};
const fundConsentSchema = { type: "object", additionalProperties: false,
  required: ["scope","packageDigest","verificationId","businessDate","scheduleSpec","preflightDigest","confirmFrozenFictionalData"],
  properties: { scope:{const:"LOCAL_TEST_RELEASE"},packageDigest:publicationProperties.packageDigest,verificationId:publicationIdSchema,
    businessDate:{type:"string",format:"date"},preflightDigest:publicationProperties.packageDigest,confirmFrozenFictionalData:{const:true},
    scheduleSpec:{type:"object",additionalProperties:false,required:["triggerAfterSeconds","intervalSeconds","runCount"],
      properties:{triggerAfterSeconds:{const:5},intervalSeconds:{const:30},runCount:{const:2}}} } };
const manualPublicationCondition=stop=>({if:{properties:{sourceKind:{const:"MANUAL"}},required:["sourceKind"]},then:{required:["sourceRunId","packageDigest","verificationId",...(stop?["releaseId"]:[])]}});

const manualPublicationProperties={sourceRunId:{type:'string',format:'uuid'},taskId:{type:'string',format:'uuid'},packageDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},verificationId:{type:'string',format:'uuid'},releaseId:{type:'string',format:'uuid'}};
const manualPublicationRequired=['sourceRunId','taskId','packageDigest','verificationId'];
const distributionApprovalSchema={type:'object',additionalProperties:false,properties:{scope:{const:'LOCAL_TEST_RELEASE'},packageDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},verificationId:{type:'string',format:'uuid'},metadataHash:{type:'string',pattern:'^[a-f0-9]{64}$'},scheduleSpec:{type:'object',additionalProperties:false,properties:{triggerAfterSeconds:{type:'integer',minimum:1,maximum:300},intervalSeconds:{type:'integer',minimum:1,maximum:300},runCount:{const:2}},required:['triggerAfterSeconds','intervalSeconds','runCount']},confirmFrozenFictionalData:{const:true}},required:['scope','packageDigest','verificationId','metadataHash','scheduleSpec','confirmFrozenFictionalData']};
const syncConsentSchema = { type: "object", additionalProperties: false,
  properties: { scope: { const: "LOCAL_TEST_RELEASE" }, packageDigest: publicationProperties.packageDigest,
    verificationId: publicationIdSchema, snapshotHash: publicationProperties.packageDigest, businessDate: { type: "string", format: "date" },
    scheduleSpec: distributionApprovalSchema.properties.scheduleSpec, confirmFrozenFictionalData: { const: true } },
  required: ["scope", "packageDigest", "verificationId", "snapshotHash", "businessDate", "scheduleSpec", "confirmFrozenFictionalData"] };
const distributionRollbackSchema={type:'object',additionalProperties:false,properties:{scope:{const:'LOCAL_TEST_RELEASE'},targetPackageDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},metadataHash:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmFrozenFictionalData:{const:true}},required:['scope','targetPackageDigest','metadataHash','confirmFrozenFictionalData']};
const nativeSyncReleaseRequestSchema={type:'object',additionalProperties:false,properties:Object.fromEntries(['taskId','deliveryId','packageId','verificationId','reviewId','requestId'].map(k=>[k,{type:'string',pattern:'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$'}]).concat(['packageDigest','syncRehearsalDigest'].map(k=>[k,{type:'string',pattern:'^[a-f0-9]{64}$'}]))),required:['taskId','deliveryId','packageId','verificationId','reviewId','requestId','packageDigest','syncRehearsalDigest']};
const batchReportInputSchema = {
  type:"object", properties:{source:{...publishedReportSourceSchema,
    properties:{...publishedReportSourceSchema.properties,kind:{const:"AGENT"}},
    required:[...publishedReportSourceSchema.required,"taskId"]}},
  required:["source"],additionalProperties:false,
};
const tools = [
  {name:'data_service_batch_openapi',description:'取得原受邀任务指定发布批次、指定在服 DAPI 或 XAPI 版本的 OpenAPI 3.1 文档。只读已有记录。',inputSchema:{type:'object',additionalProperties:false,
    properties:{taskId:{type:'string',format:'uuid'},packageDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},releaseId:{type:'string',format:'uuid'},batchId:{type:'string',format:'uuid'},
      serviceId:{type:'string',format:'uuid'},versionId:{type:'string',format:'uuid'}},required:['taskId','packageDigest','releaseId','batchId','serviceId','versionId']},annotations:{readOnlyHint:true}},
  {name:"agent_publication_history",description:"创建者读取确切交付包已登记的测试发布、批次和监控记录。指定原发布编号并设 attachment 为 true 时，只读取得监控和已保存授权调用的附件。",inputSchema:{
    type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,...publicationProperties,sourceKind:{const:"AGENT"},attachment:{const:true}},
    dependentRequired:{attachment:["releaseId"]},
    required:["taskId","sourceKind","sourceRunId","packageDigest","verificationId"]},annotations:{readOnlyHint:true}},
  {name:"agent_invited_task_delivery",description:"受邀创建者按自己的任务、SQL 版本和原运行读取已保存的交付文件与演练记录，逐文件核对摘要。",inputSchema:{
    type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,revisionId:publicationIdSchema,
      revisionHash:{type:"string",pattern:"^[a-f0-9]{64}$"},runId:publicationIdSchema,deliveryId:publicationIdSchema},
    required:["taskId","revisionId","revisionHash","runId"]},annotations:{readOnlyHint:true}},
  { name: "fund_preparation_submit", description: "保存指定基金交易日和固定输出字段的本机需求准备，不运行模型或 Spark。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" }, contextId: { type: "string" },
      businessDate: { type: "string", format: "date" }, message: { type: "string" },
      metrics: { type: "array", items: { type: "string", enum: ["portfolio_id","trade_date","asset_class","exposure_amount","exposure_ratio"] }, minItems: 5, maxItems: 5, uniqueItems: true } },
      required: ["requestId","contextId","businessDate","message","metrics"], additionalProperties: false } },
  { name: "fund_preparation_read", description: "按本账号原编号只读基金口径和执行准备。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" } }, required: ["requestId"], additionalProperties: false } },
  { name: "fund_execution_preflight", description: "核对本人基金需求、日期、SQL 版本和独立断言，返回只读预检摘要。",
    inputSchema: { type: "object", additionalProperties: false,
      properties: { taskId: { type: "string", format: "uuid" }, requestId: { type: "string", format: "uuid" },
        revisionId: { type: "string", format: "uuid" }, runId: { type: "string", format: "uuid" },
        basisDigest: { type: "string", pattern: "^[a-f0-9]{64}$" } },
      required: ["taskId", "requestId", "revisionId", "runId", "basisDigest"] }, annotations: { readOnlyHint: true } },
  { name: "fund_preparation_execute", description: "经人工确认原口径摘要后提交同一份本机基金开发，可能调用模型及 Spark。未知结果按原 requestId 查任务；不发布。",
    inputSchema: { type: "object", additionalProperties: false, required: ["requestId", "basisDigest", "confirm"],
      properties: { requestId: { type: "string", format: "uuid" }, basisDigest: { type: "string", pattern: "^[a-f0-9]{64}$" }, confirm: { const: true } } },
    annotations: { readOnlyHint: false } },
  {name:'agent_derived_result_comparison',description:'读取本人派生任务和原任务已核验的客户资产结果，按客户对照持仓、现金、总资产和证券数量。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'}},required:['taskId']},annotations:{readOnlyHint:true}},
  {name:'agent_clarification_source',description:'只读本人原SQL澄清问题、输入与摘要，不调用模型或计算。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'}},required:['taskId']},annotations:{readOnlyHint:true}},
  {name:'agent_clarification_reply',description:'明确回答已读取的原问题后新建独立任务，可能调用模型和Spark；保留原用量，不继承批准，不计直接自主完成。仅显式设置 background 才委托后台。未知结果先按 requestId 查询。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'},evidenceDigest:{type:'string',pattern:'^[a-f0-9]{64}$'},answer:{type:'string',minLength:1,maxLength:1000},requestId:{type:'string',format:'uuid'},confirm:{const:true},background:{const:true}},required:['taskId','evidenceDigest','answer','requestId','confirm']},annotations:{readOnlyHint:false}},
  {name:'manual_publication_detail',description:'只读本人独立手工交付的确切发布、批次和告警，不借用Agent身份或创建新计算。',inputSchema:{type:'object',additionalProperties:false,properties:manualPublicationProperties,required:manualPublicationRequired},annotations:{readOnlyHint:true}},
  {name:'manual_publication_create',description:'人工逐项审阅指定包与成功演练后，创建两个冻结虚构样例批次。需有效确切窗口、稳定requestId及confirm；不调用模型或安装定时器，不计自主完成。未知结果先读原发布。',inputSchema:{type:'object',additionalProperties:false,properties:{...manualPublicationProperties,requestId:{type:'string',format:'uuid'},confirm:{const:true},attestations:{type:'object',additionalProperties:false,properties:Object.fromEntries(['code','assertions','deliveryFiles','cloudScope'].map(k=>[k,{const:true}])),required:['code','assertions','deliveryFiles','cloudScope']}},required:[...manualPublicationRequired,'requestId','confirm','attestations']}},
  {name:'manual_publication_cancel',description:'明确确认后停止确切手工发布，保留历史。无需成功读取Worker回执；仅确认停止，不把它当结果验收。',inputSchema:{type:'object',additionalProperties:false,properties:{...manualPublicationProperties,confirm:{const:true}},required:[...manualPublicationRequired,'releaseId','confirm']}},

  {name:'manual_development_workflow',description:'只读本人手工SQL的完整成功核验与原交付文件；不要求模型或Agent任务。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'}},required:['sourceRunId']},annotations:{readOnlyHint:true}},
  {name:'manual_delivery_prepare',description:'明确确认后固定本人手工版本并准备八文件；不调用模型、不创建Agent、不自动演练或发布。未知结果先查workflow，沿用requestId。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},requestId:{type:'string',format:'uuid'},confirm:{const:true}},required:['sourceRunId','requestId','confirm']}},
  {name:'manual_delivery_detail',description:'只读指定手工交付的原文件与演练回执；不提交计算。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},taskId:{type:'string',format:'uuid'}},required:['sourceRunId','taskId']},annotations:{readOnlyHint:true}},
  ...['advance','cancel'].map(operation=>({name:'manual_delivery_'+operation,description:operation==='advance'?'明确确认后推进原手工文件演练，可能启动一次隔离Spark；未知结果只读原记录，不自动重提。':'明确确认后停止原手工交付，保留历史文件及计算记录。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},taskId:{type:'string',format:'uuid'},expectedVersion:{type:'integer',minimum:1},confirm:{const:true}},required:['sourceRunId','taskId','expectedVersion','confirm']}})),

  {name:'agent_manual_continuation_read',description:'只读核对本人手工保存SQL的成功运行，不要求已有Agent任务，不调用模型或计算。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'}},required:['sourceRunId']},annotations:{readOnlyHint:true}},
  {name:'agent_continue_manual',description:'明确委托后从手工成功版本新建Agent续改任务；保留手工来源，不复制批准或结果。需稳定requestId，未知结果先查原请求。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},message:{type:'string',minLength:4,maxLength:2000},requestId:{type:'string',format:'uuid'},confirm:{const:true}},required:['sourceRunId','message','requestId','confirm']},annotations:{readOnlyHint:false}},
  {name:'agent_assisted_continuation_read',description:'只读核对本人成功辅助版本及原参考链，固定续改父任务、版本、运行和证据；不调用模型或计算。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'}},required:['taskId']},annotations:{readOnlyHint:true}},
  {name:'agent_assisted_continue',description:'明确委托后从成功辅助版本新建续改任务；保留人工来源与原历史，不继承包、批准或付费结果。需稳定requestId，未知结果先查询原请求。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'},message:{type:'string',minLength:4,maxLength:2000},requestId:{type:'string',format:'uuid'},confirm:{const:true}},required:['taskId','message','requestId','confirm']},annotations:{readOnlyHint:false}},
  {name:'agent_repair_comparison_basis',description:'只读核对本人失败SQL与成功基线，冻结代码及证据摘要；不运行模型或Spark，不继承批准。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},baselineRunId:{type:'string',format:'uuid'}},required:['sourceRunId','baselineRunId']},annotations:{readOnlyHint:true}},
  {name:'agent_repair_comparison_create',description:'明确委托后新建对照辅助修正任务；后台重核双方归属、代码和证据，只传脱敏摘要。记为人工辅助，不计自主完成，不批准发布。未知结果用同一requestId查询原请求，不另建任务。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceRunId:{type:'string',format:'uuid'},baselineRunId:{type:'string',format:'uuid'},message:{type:'string',minLength:4,maxLength:2000},requestId:{type:'string',format:'uuid'},confirm:{const:true}},required:['sourceRunId','baselineRunId','message','requestId','confirm']},annotations:{readOnlyHint:false}},
  {name:'sql_run_comparison_candidates',description:'只读当前用户可见的同口径运行候选，最多50条元数据；不读业务行、不推进运行。',inputSchema:{type:'object',additionalProperties:false,properties:{runId:{type:'string',format:'uuid'}},required:['runId']},annotations:{readOnlyHint:true}},
  {name:'sql_run_output_schema',description:'按原运行编号只读冻结持仓的实际与预期输出结构差异。读取保存回执，不执行 SQL。',inputSchema:{type:'object',additionalProperties:false,properties:{runId:{type:'string',format:'uuid'}},required:['runId']},annotations:{readOnlyHint:true}},
  {name:'sql_materialized_archives',description:'只读列出全量、合并、显式变更或 MySQL 镜像后的完整持仓目标快照。空持仓保留登记现金，使用前核对。',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:'sql_materialized_positions',description:'按原任务和运行核对完整物化快照、落地回执及控制摘要，不启动模型或计算，不用当前表替代。',inputSchema:{type:'object',properties:{taskId:{type:'string'},runId:{type:'string'},targetTable:{type:'string'},mode:{type:'string'},targetHash:{type:'string'},landingSnapshotHash:{type:'string'},landingReceiptHash:{type:'string'},changeEpochId:{type:'string'},changeStateHash:{type:'string'},rowCount:{type:'integer'}},required:['taskId','runId'],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:'sql_sync_archives',description:'读取本机全量虚构持仓归档候选回执，不代表行数据已核对，不调用模型或Spark。',inputSchema:{type:'object',additionalProperties:false,properties:{}},annotations:{readOnlyHint:true}},
  {name:'sql_archived_positions',description:'按任务与运行核对 CSV 或 MySQL 原全量持仓归档，返回可供开发使用的快照选择、元数据版本及来源信息。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string'},runId:{type:'string'},sourceType:{type:'string',enum:['LOCAL_CSV','SERVER_MYSQL']},targetHash:{type:'string'},landingSnapshotHash:{type:'string'}},required:['taskId','runId']},annotations:{readOnlyHint:true}},
  {name:'sql_synced_positions',description:'只读核对可选择的全量持仓同步批次、元数据、摘要及币种条件。',inputSchema:{type:'object',additionalProperties:false,properties:{}},annotations:{readOnlyHint:true}},
  {name:'sql_run_compare',description:'只读两个确切已保存运行的代码/值来源/条件引用及验证对照；缺旧证据不当新增或删除，不证明业务因果，不解析草稿或计算。',inputSchema:{type:'object',additionalProperties:false,properties:{runId:{type:'string',format:'uuid'},baselineRunId:{type:'string',format:'uuid'}},required:['runId','baselineRunId']},annotations:{readOnlyHint:true}},
  {name:'service_agent_plan_advance',description:'显式推进已读取的持久私有服务规划。直接模式可能调用模型，事件模式只登记原任务的受控唤醒。须有效独立窗口和原版本；未知结果不自动重试，confirmModelRetry仅表示本次明确确认。不会确认草稿、发布或发凭证。',inputSchema:{type:'object',additionalProperties:false,properties:{planId:{type:'string',format:'uuid'},expectedVersion:{type:'integer',minimum:1},confirmModelRetry:{type:'boolean'}},required:['planId','expectedVersion']}},
  {name:'service_agent_context',description:'只读核对确切私有发布批次、业务口径和可用DAPI固定版本。不调用模型，不创建任务或接口，不构成规划/发布授权。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceBinding:servicePlanSourceSchema},required:['sourceBinding']},annotations:{readOnlyHint:true}},
  {name:'service_agent_consume',description:'经明确确认后委托 Agent 调用同一发布批次的 DAPI 和 XAPI 各一次。应用及接口必须已授权，未知结果查询原请求。',inputSchema:{type:'object',additionalProperties:false,
    properties:{sourceBinding:servicePlanSourceSchema,applicationId:{type:'string',format:'uuid'},dapiVersionId:{type:'string',format:'uuid'},
      xapiVersionId:{type:'string',format:'uuid'},requestId:{type:'string',format:'uuid'},confirm:{const:true}},
    required:['sourceBinding','applicationId','dapiVersionId','xapiVersionId','requestId','confirm']}},
  {name:'service_agent_consumption_request',description:'按原请求编号只读 Agent 消费委托及确切版本结果。',inputSchema:{type:'object',additionalProperties:false,
    properties:{requestId:{type:'string',format:'uuid'}},required:['requestId']},annotations:{readOnlyHint:true}},
  {name:'service_agent_plan_create',description:'基于确切发布来源创建DAPI/XAPI规划；本机模式排队模型，持久私有模式仅保存待推进任务。未知结果查询原requestId，不自动重试，不创建草稿、发布或发凭证。',inputSchema:{type:'object',additionalProperties:false,properties:{message:{type:'string',minLength:4,maxLength:2000},sourceBinding:servicePlanSourceSchema,requestId:{type:'string',format:'uuid'}},required:['message','sourceBinding','requestId']}},
  {name:'service_agent_plan_list',description:'只读当前确切来源的本人规划记录。',inputSchema:{type:'object',additionalProperties:false,properties:{sourceBinding:servicePlanSourceSchema},required:['sourceBinding']},annotations:{readOnlyHint:true}},
  {name:'service_agent_plan_consumption',description:'按原基金规划只读核对固定 DAPI、XAPI 的签名委托、HTTP 分页和应用当前状态。',inputSchema:{type:'object',additionalProperties:false,properties:{planId:{type:'string',format:'uuid'}},required:['planId']},annotations:{readOnlyHint:true}},
  ...['detail','request','apply','cancel'].map(operation=>({name:'service_agent_plan_'+operation,description:operation==='apply'?'应用本人原同源方案为草稿；不测试、发布或发令牌。':operation==='cancel'?'取消本人原同源规划并保留记录，不取消其他资源。':operation==='request'?'按原请求编号只读找回规划，不重新调用模型。':'只读原同源规划与固定版本。',inputSchema:{type:'object',additionalProperties:false,properties:{[operation==='request'?'requestId':'planId']:{type:'string',format:'uuid'}},required:[operation==='request'?'requestId':'planId']},annotations:{readOnlyHint:['detail','request'].includes(operation)}})),
  {name:"agent_background_status",description:"读取原任务的有界云后台状态；不会推进任务或调用模型。",inputSchema:{type:"object",additionalProperties:false,properties:{taskId:{type:"string",format:"uuid"}},required:["taskId"]}},
  {name:"agent_background_resume",description:"审阅后恢复原任务15分钟后台；保留原预算和次数。未知模型结果可能已收费，必须明确确认重试。",inputSchema:{type:"object",additionalProperties:false,properties:{taskId:{type:"string",format:"uuid"},expectedVersion:{type:"integer",minimum:1},confirm:{type:"boolean",const:true},confirmModelRetry:{type:"boolean"}},required:["taskId","expectedVersion","confirm"]}},
  {name:"agent_background_enable",description:"委托原任务的云端事件后台，15分钟/最多20个开发事件。prepareFiles 授权核验后准备一个原交付包。rehearseFiles 再明确授权同一原包一次 Spark 文件演练。发布须单独确认。必须先取得用户对任务、预算和所选范围的确认。",inputSchema:{type:"object",additionalProperties:false,properties:{taskId:{type:"string",format:"uuid"},expectedVersion:{type:"integer",minimum:1},confirm:{type:"boolean",const:true},prepareFiles:{type:"boolean",const:true},rehearseFiles:{type:"boolean",const:true}},required:["taskId","expectedVersion","confirm"]}},
  {name:"agent_background_cancel",description:"停止指定任务后续后台推进，已提交计算及检查点保留；须确认，不删除记录。",inputSchema:{type:"object",additionalProperties:false,properties:{taskId:{type:"string",format:"uuid"},confirm:{type:"boolean",const:true}},required:["taskId","confirm"]}},
  { name: "v2_status", description: "读取数舵V2真实/本机/公网能力边界。", inputSchema: { type: "object", properties: {} } },
  { name: "budget_status", description: "读取当月模型估算、远程Spark用量、账号账单连接状态和预算门；未连接账号账单时不代表全站费用。", inputSchema: { type: "object", properties: {} } },
  { name: "agent_intent_list", description: "读取跨模块 Data Agent 的任务理解与受治理路由结果。", inputSchema: { type: "object", properties: {} } },
  { name: "agent_tool_list", description: "读取十个专业Agent域的版本化工具目录、风险、资源路径、前置依赖和批准边界。", inputSchema: { type: "object", properties: {} } },
  { name: "agent_tool_validate", description: "按工具目录版本和摘要校验专业Agent输入；只做契约预检，不创建任务或批准。", inputSchema: { type: "object", properties: { toolId: { type: "string" }, catalogVersion: { type: "string" }, contractDigest: { type: "string", pattern: "^[a-f0-9]{64}$" }, input: { type: "object" } }, required: ["toolId", "catalogVersion", "contractDigest", "input"], additionalProperties: false } },
  { name: "agent_tool_invoke", description: "以当前父意图、目录摘要和步骤批准调用一个专业Agent原子能力，并原子绑定任务图；不应用草稿、不发布、不授权。调用前必须取得用户对该步骤的明确批准。", inputSchema: { type: "object", properties: { intentId: { type: "string" }, toolId: { type: "string" }, approvalId: { type: "string" }, catalogVersion: { type: "string" }, contractDigest: { type: "string", pattern: "^[a-f0-9]{64}$" }, input: { type: "object" } }, required: ["intentId", "toolId", "approvalId", "catalogVersion", "contractDigest", "input"], additionalProperties: false } },
  { name: "agent_context_derive", description: "从本人已成功并核验的SQL版本创建新口径任务，可能执行真实模型与Spark。先确认新任务与预算范围；不继承原成功或发布批准。rehearseFiles 可明确委托新版本核验后生成原包并执行一次 Spark 文件演练。不自动重试，结果未知先用agent_request_lookup按原requestId查询。", inputSchema: {type:'object',additionalProperties:false,properties:{derivation:{type:'object',additionalProperties:false,properties:{kind:{const:'REGISTERED_CONTEXT_CHANGE'},taskId:{type:'string',format:'uuid'},revisionId:{type:'string',format:'uuid'},runId:{type:'string',format:'uuid'},revisionHash:{type:'string',pattern:'^[a-f0-9]{64}$'}},required:['kind','taskId','revisionId','runId','revisionHash']},contextId:{type:'string',minLength:2,maxLength:80},message:{type:'string',minLength:4,maxLength:2000},requestId:{type:'string',format:'uuid'},confirm:{const:true},rehearseFiles:{const:true}},required:['derivation','contextId','message','requestId','confirm']} },
  { name: "agent_intent_create", description: "理解需求并推荐下一步，可按原请求编号绑定报表发布来源供专业规划使用。", inputSchema: { type: "object", properties: { message: { type: "string", minLength: 4, maxLength: 2000 },approvalMode:{type:'string',enum:['PLAN_ONLY','REQUEST_APPROVAL']},reportSource:publishedReportSourceSchema,requestId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,100}$'} }, required: ["message"] } },
  { name:"agent_report_intent_request",description:"按原请求编号读取本人的报表会话，可核对原发布来源。",inputSchema:{type:'object',properties:{requestId:{type:'string',pattern:'^[A-Za-z0-9_-]{1,100}$'},source:publishedReportSourceSchema},required:['requestId'],additionalProperties:false},annotations:{readOnlyHint:true}},
  { name: "agent_intent_approval_list", description: "读取一个Data Agent意图中已批准和已绑定的专业步骤；不返回批准者内部标识。", inputSchema: { type: "object", properties: { intentId: { type: "string" } }, required: ["intentId"] } },
  { name: "agent_intent_approval_create", description: "批准REQUEST_APPROVAL任务中的一个精确专业步骤；只生成版本绑定批准，不执行专业任务。调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { intentId: { type: "string" }, destinationId: { type: "string" } }, required: ["intentId", "destinationId"] } },
  { name: "agent_intent_graph", description: "读取意图、逐步批准、专业任务绑定与状态组成的统一任务图；不返回原始任务描述、业务数据或批准者标识。", inputSchema: { type: "object", properties: { intentId: { type: "string" } }, required: ["intentId"] } },
  { name:"agent_chat_sql_development", description:"读取本人对话所绑定的 SQL、代码版本、已保存的调试批次及断言。", inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"}},required:["intentId"],additionalProperties:false},annotations:{readOnlyHint:true} },
  {name:"agent_invited_task_debug",description:"读取本人受邀 SQL 任务逐次保存的版本、运行和独立断言，可对照失败后的修正。",
    inputSchema:{type:"object",properties:{taskId:{type:"string",format:"uuid"},requestId:{type:"string",pattern:"^[A-Za-z0-9_-]{1,100}$"}},
      required:["taskId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"agent_invited_task_context",description:"按任务编号读取当前受邀创建者保存的 SQL 需求、版本和运行状态。可按原编号核对请求，或通过 includeClarification 回看本任务的业务问答。",inputSchema:{type:"object",properties:{includeClarification:{type:"boolean"},taskId:{type:"string",format:"uuid"},requestId:{type:"string",pattern:"^[A-Za-z0-9_-]{1,100}$"}},required:["taskId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"agent_invited_sql_start",description:"使用原 UUID 在普通受邀开发窗口提交一条签名后台 SQL 任务。可调用模型及 Spark。rehearseFiles 可明确授权核验通过后生成原包并执行一次 Spark 文件演练。发布须另行审阅。应答未知时只读原 UUID。",inputSchema:{type:"object",properties:{requestId:{type:"string",format:"uuid"},contextId:{type:"string"},message:{type:"string",minLength:4,maxLength:2000},confirm:{type:"boolean",const:true},rehearseFiles:{type:"boolean",const:true}},required:["requestId","contextId","message","confirm"],additionalProperties:false}},
  {name:"agent_invited_sql_start_request",description:"用原创建者的会话和原请求 UUID 只读找回受邀 SQL 任务、核对原始来源，返回选中任务和请求编号。",inputSchema:{type:"object",properties:{requestId:{type:"string",format:"uuid"}},required:["requestId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  { name:"agent_chat_scope_changes", description:"查询原开发对话的来源、可选口径和已经提交的变更。", inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"}},required:["intentId"],additionalProperties:false},annotations:{readOnlyHint:true} },
  {name:"agent_chat_change_delivery",description:"从原会话读取指定口径变更的交付文件和已保存的演练记录。",inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"},changeRequestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"}},required:["intentId","changeRequestId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"agent_chat_change_publication",description:"读取已演练子版本的本机发布预检、测试批次及调度监控证据。",inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"},changeRequestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"}},required:["intentId","changeRequestId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"agent_chat_batch_consumption",description:"查询原开发对话中指定发布批次的 DAPI、XAPI 版本，以及已记录的调用、分页和授权状态。",inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"},changeRequestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"},batchId:{type:"string",format:"uuid"},releaseId:{type:"string",format:"uuid"}},required:["intentId","changeRequestId","batchId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  {name:"agent_publish_chat_change",description:"仅在工程师逐项审阅并批准后注册确切子版本的两个本机虚构测试批次，可能执行两次 Spark。",inputSchema:{type:"object",properties:{
    intentId:{type:"string",format:"uuid"},changeRequestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"},sourceRunId:{type:"string",format:"uuid"},
    packageId:{type:"string",format:"uuid"},packageDigest:{type:"string",pattern:"^[a-f0-9]{64}$"},verificationId:{type:"string",format:"uuid"},
    requestId:{type:"string",format:"uuid"},reviewDigest:{type:"string",pattern:"^[a-f0-9]{64}$"},confirm:{const:true},
    attestations:{type:"object",properties:{code:{const:true},assertions:{const:true},deliveryFiles:{const:true},localScope:{const:true}},required:["code","assertions","deliveryFiles","localScope"],additionalProperties:false},
  },required:["intentId","changeRequestId","sourceRunId","packageId","packageDigest","verificationId","requestId","reviewDigest","attestations","confirm"],additionalProperties:false},annotations:{readOnlyHint:false}},
  {name:"agent_prepare_chat_change_delivery",description:"明确确认后为选定的派生版本准备交付文件并进行文件演练，可能运行 Spark。",inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"},changeRequestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"},sourceRunId:{type:"string",format:"uuid"},requestId:{type:"string",format:"uuid"},confirm:{const:true}},required:["intentId","changeRequestId","sourceRunId","requestId","confirm"],additionalProperties:false},annotations:{readOnlyHint:false}},
  { name:"agent_change_chat_scope", description:"按审阅过的会话来源和目标口径创建独立开发任务。可能运行模型与 Spark。请求结果未知时，从原会话查询变更记录。", inputSchema:{type:"object",properties:{intentId:{type:"string",format:"uuid"},sourceRunId:{type:"string",format:"uuid"},contextId:{type:"string"},message:{type:"string",minLength:4,maxLength:2000},requestId:{type:"string",pattern:"^chat-derive-v1-[a-f0-9]{64}$"},confirm:{const:true}},required:["intentId","sourceRunId","contextId","message","requestId","confirm"],additionalProperties:false},annotations:{readOnlyHint:false} },
  { name: "agent_intent_cancel", description: "停止父意图的后续编排并撤销未绑定批准；已有专业子任务时拒绝，须分别处理。调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { intentId: { type: "string" } }, required: ["intentId"] } },
  { name: "agent_specialist_cancel", description: "取消父意图中仍在排队或运行的指定专业子任务；保留父意图、批准、交接和取消证据。调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { intentId: { type: "string" }, destinationId: { type: "string" } }, required: ["intentId", "destinationId"] } },
  { name: "agent_intent_handoff_list", description: "读取一个跨模块Agent意图的受控交接记录。", inputSchema: { type: "object", properties: { intentId: { type: "string" } }, required: ["intentId"] } },
  { name: "agent_intent_handoff_create", description: "把一个已完成的Agent意图交接到其推荐链路中的专业模块；只记录交接并预填草稿，不执行下游任务。", inputSchema: { type: "object", properties: { intentId: { type: "string" }, destinationId: { type: "string" } }, required: ["intentId", "destinationId"] } },
  { name: "agent_intent_trace", description: "读取一个Agent意图的路由与专业模块交接轨迹摘要；不返回原始任务描述或业务数据。", inputSchema: { type: "object", properties: { intentId: { type: "string" } }, required: ["intentId"] } },
  { name: "agent_journey", description: "只读串联代码Agent、交付包、审批、计时发布和监控证据；人工步骤不冒充Agent自主E2E。", inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] } },
  { name: "agent_review_evidence", description: "读取指定云端交付的已保存待审阅证据。", inputSchema: { type: "object", additionalProperties:false,
    properties: {taskId:{type:"string",format:"uuid"},deliveryId:{type:"string",format:"uuid"},requestSha256:{type:"string",pattern:"^[a-f0-9]{64}$"}},
    required:["taskId","deliveryId","requestSha256"] } },
  {name:'agent_development_workflow',description:'读取指定任务的核验与文件。人工辅助来源须指定sourceKind=MANUAL及sourceRunId，读取不计算。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'},sourceKind:{enum:['AGENT','MANUAL']},sourceRunId:{type:'string',format:'uuid'},deliveryTaskId:{type:'string',format:'uuid'},preparationRequestId:{type:'string',format:'uuid'}},required:['taskId'],allOf:[{if:{properties:{sourceKind:{const:'MANUAL'}},required:['sourceKind']},then:{required:['sourceRunId']}}]}},
  { name: "agent_request_lookup",description:"按当前创建者与原幂等请求编号找回Agent任务；只读，不重发需求或调用模型。",inputSchema:{type:"object",additionalProperties:false,properties:{requestId:{type:"string",pattern:"^[A-Za-z0-9_-]{1,100}$"}},required:["requestId"]},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  { name: "agent_execution_evidence",description:"按原创建请求编号读取已保存的模型用量、Spark阶段及通过核验的版本。",inputSchema:{type:"object",additionalProperties:false,properties:{requestId:publicationIdSchema},required:["requestId"]},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
  { name: "agent_publication_detail", description: "按来源、包摘要及演练读取云端测试发布，不创建计算。MANUAL必须提供sourceRunId、packageDigest、verificationId；已知releaseId时一并绑定，不选择其他历史包。执行者来自会话。", inputSchema: {type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,...publicationProperties},required:["taskId"],allOf:[manualPublicationCondition(false)]} },
  { name: "agent_publication_create", description: "人工逐项审阅当前不可变包及成功演练后创建两个云端测试批次。指定 approvalOnly 仅保存批准。approveAndDispatch 表示同一次明确审阅并委托后台。凭原 requestId、reviewDigest 和 approvalId 也可发起已保存的批准。未知结果先查原请求。", inputSchema:{type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,sourceKind:publicationProperties.sourceKind,sourceRunId:publicationIdSchema,packageDigest:publicationProperties.packageDigest,verificationId:publicationIdSchema,requestId:publicationIdSchema,reviewDigest:publicationProperties.packageDigest,approvalOnly:{const:true},approvalId:{type:"string",format:"uuid"},dispatchInBackground:{const:true},approveAndDispatch:{const:true},attestations:{type:"object",additionalProperties:false,properties:{code:{const:true},assertions:{const:true},deliveryFiles:{const:true},cloudScope:{const:true}},required:["code","assertions","deliveryFiles","cloudScope"]}},required:["taskId","packageDigest","verificationId","attestations"],dependentRequired:{dispatchInBackground:["approvalId","requestId","reviewDigest"],approveAndDispatch:["requestId","reviewDigest","sourceKind","sourceRunId"]},allOf:[manualPublicationCondition(false)]} },
  { name: "agent_publication_request", description: "按原请求编号只读核对已保存的确切批准或发布回执。", inputSchema:{type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,requestId:publicationIdSchema},required:["taskId","requestId"]},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false} },
  { name: "agent_publication_stop", description:"停止指定来源、交付包及演练的后续云端批次，保留记录。不选择其他历史发布。MANUAL必须提供sourceRunId、packageDigest、verificationId、releaseId；提供任何selector时也须releaseId，执行者来自会话。",inputSchema:{type:"object",additionalProperties:false,properties:{taskId:publicationIdSchema,...publicationProperties},required:["taskId"],allOf:[manualPublicationCondition(true)]} },
  { name: "agent_delivery_advance", description: "按当前版本推进原持久交付任务。明确指定 dispatchInBackground 可委托原包的一次 Spark 文件演练，须先确认授权。", inputSchema: { type: "object", additionalProperties: false, properties: { deliveryTaskId: { type: "string", format: "uuid" }, expectedVersion: { type: "integer", minimum: 1 },dispatchInBackground:{const:true}, rehearsal:{type:"object",additionalProperties:false,properties:{
    packageId:publicationIdSchema,packageDigest:publicationProperties.packageDigest,verificationId:publicationIdSchema},
    required:["packageId","packageDigest"]},confirm:{const:true} }, required: ["deliveryTaskId", "expectedVersion"],
    dependentRequired:{rehearsal:["confirm"],confirm:["rehearsal"],dispatchInBackground:["rehearsal","confirm"]} } },
  { name: "fund_delivery_receipt_recheck", description: "核对本机基金交付的原签名演练回执。仅在证据吻合时恢复原交付状态，不运行模型或 Spark。", inputSchema: { type: "object", additionalProperties: false, properties: { deliveryTaskId: { type: "string", format: "uuid" }, expectedVersion: { type: "integer", minimum: 1 } }, required: ["deliveryTaskId", "expectedVersion"] } },
  { name: "agent_delivery_list", description: "列出代码Agent的后台交付准备、不可变包与文件演练结果。", inputSchema: { type: "object", properties: { sourceAgentTaskId: { type: "string" } } } },
  {name:'agent_delivery_calendar_prepare',description:'确认原生 SQL 的确切来源与日历后准备交付。本机及专门开放的受邀原任务支持。未知结果按原 requestId 回读。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:publicationIdSchema,source:{type:'object',additionalProperties:false,properties:{revisionId:publicationIdSchema,revisionHash:publicationProperties.packageDigest,runId:publicationIdSchema,requirementBinding:{type:'object',additionalProperties:false,properties:{protocol:{const:'shuduo-sql-requirements/v1'},taskId:publicationIdSchema,basisDigest:publicationProperties.packageDigest,reportDigest:publicationProperties.packageDigest},required:['protocol','taskId','basisDigest','reportDigest']}},required:['revisionId','revisionHash','runId']},calendarSelection:{type:'object',additionalProperties:false,properties:{calendarId:{type:'string'},calendarDigest:publicationProperties.packageDigest},required:['calendarId','calendarDigest']},requestId:publicationIdSchema,confirm:{const:true}},required:['taskId','source','calendarSelection','requestId','confirm']}},
  {name:'agent_delivery_prepare',description:'准备已核验版本的交付文件；人工辅助版本须指定MANUAL、原运行和稳定requestId并明确confirm，沿用人工流程；不审批或发布。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:{type:'string',format:'uuid'},sourceKind:{enum:['AGENT','MANUAL']},sourceRunId:{type:'string',format:'uuid'},requestId:{type:'string',format:'uuid'},confirm:{const:true},
    expectedSource:{type:'object',additionalProperties:false,properties:{revisionId:publicationIdSchema,revisionHash:publicationProperties.packageDigest,runId:publicationIdSchema,
      requirementBinding:{type:'object',additionalProperties:false,properties:{protocol:{const:'shuduo-sql-requirements/v1'},taskId:publicationIdSchema,
        basisDigest:publicationProperties.packageDigest,reportDigest:publicationProperties.packageDigest},required:['protocol','taskId','basisDigest','reportDigest']}},
      required:['revisionId','revisionHash','runId']}},required:['taskId'],
    dependentRequired:{expectedSource:['requestId','confirm']},allOf:[{if:{properties:{sourceKind:{const:'MANUAL'}},required:['sourceKind']},then:{required:['sourceRunId','requestId','confirm'],not:{required:['expectedSource']}}}]}},
  { name: "agent_delivery_detail", description: "读取交付准备任务的阶段、包摘要、演练编号与明确失败。", inputSchema: { type: "object", properties: { deliveryTaskId: { type: "string" } }, required: ["deliveryTaskId"] } },
  { name: "agent_delivery_cancel", description: "取消未完成的交付准备并保留包/演练证据；调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { deliveryTaskId: { type: "string" } }, required: ["deliveryTaskId"] } },
  { name: "python_revision_list", description: "列出本机受限Python代码版本；不是云端Python沙箱。", inputSchema: { type: "object", properties: {} } },
  { name: "python_revision_create", description: "保存只含transform(data, params)的受限Python版本，不自动执行。", inputSchema: { type: "object", properties: { code: { type: "string", minLength: 20, maxLength: 20000 }, contextId: { type: "string" } }, required: ["code", "contextId"] } },
  { name: "python_run_list", description: "列出本机受限Python运行、五场景断言和失败证据。", inputSchema: { type: "object", properties: {} } },
  { name: "python_run_create", description: "在隔离子进程中执行受限Python版本并做独立证券断言；当前仅本机范围。", inputSchema: { type: "object", properties: { revisionId: { type: "string" } }, required: ["revisionId"] } },
  { name: "python_run_detail", description: "读取受限Python运行及验证证据。", inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"] } },
  { name: "python_run_cancel", description: "取消排队或运行中的Python子进程并保留记录；调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { runId: { type: "string" } }, required: ["runId"] } },
  { name: "release_runs_list", description: "列出真实调度发布批次及验证证据。", inputSchema: { type: "object", properties: {} } },
  { name: "delivery_package_list", description: "列出交付包摘要、源代码版本和发布状态，不返回文件正文。", inputSchema: { type: "object", properties: {} } },
  { name: "delivery_package_detail", description: "读取指定不可变交付包、文件与可信摘要。", inputSchema: { type: "object", properties: { packageId: { type: "string" } }, required: ["packageId"] } },
  {name:'agent_sync_release_read',description:'按原请求只读核对本机批准、两批及监控，不自动激活或重跑。',inputSchema:{type:'object',additionalProperties:false,properties:{request:nativeSyncReleaseRequestSchema},required:['request']},annotations:{readOnlyHint:true}},
  {name:'agent_sync_release',description:'明确批准后，复用原请求提交本机两批测试或继续激活原批准；未知结果先只读查询，不自动重试。',inputSchema:{type:'object',additionalProperties:false,properties:{request:nativeSyncReleaseRequestSchema,confirm:{const:true},activateOnly:{type:'boolean'}},required:['request','confirm']}},
  {name:'agent_sync_review_preflight',description:'只读核对本机原生冻结持仓的确切交付、八文件、成功演练、本人审阅和两批测试范围；不创建批准、不运行计算。',inputSchema:{type:'object',additionalProperties:false,properties:{taskId:publicationIdSchema,deliveryId:publicationIdSchema,packageId:publicationIdSchema,packageDigest:publicationProperties.packageDigest,verificationId:publicationIdSchema},required:['taskId','deliveryId','packageId','packageDigest','verificationId']},annotations:{readOnlyHint:true}},
  {name:'delivery_input_check',description:'按确切交付包核验冻结输入。MySQL 持仓核验原同步回执和全量快照；文件源核验登记 CSV 及相应落地证据。返回只读输入核验回执。',inputSchema:{type:'object',additionalProperties:false,properties:{packageId:{type:'string'},packageDigest:{type:'string'}},required:['packageId','packageDigest']},annotations:{readOnlyHint:true}},
  {name:'delivery_input_evidence',description:'只读导出确切原包的最小输入证明，含所选持仓和必要来源记录；不含原CSV或全库，不计算、不审批、不发布。',inputSchema:{type:'object',additionalProperties:false,properties:{packageId:{type:'string'},packageDigest:{type:'string'}},required:['packageId','packageDigest']},annotations:{readOnlyHint:true}},
  {name:'delivery_schedule_preview',description:'只读核对确切冻结包的调度日、T+1业务日、原日历覆盖与依赖，不计算、不审批、不发布。',inputSchema:{type:'object',properties:{packageId:{type:'string'},packageDigest:{type:'string'},scheduledFor:{type:'string'}},required:['packageId','packageDigest']},annotations:{readOnlyHint:true}},
  {name:'trading_calendar_list',description:'列出本机登记的沪深A股公告推导交易日历、覆盖和来源，不推断范围外日期。',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}},
  {name:'trading_calendar_detail',description:'读取确切日历版本及日期，只读。',inputSchema:{type:'object',properties:{calendarId:{type:'string'}},required:['calendarId']},annotations:{readOnlyHint:true}},
  {name:'trading_calendar_resolve',description:'按登记版本预检交易日和T+1，不触发计算、调度或发布；范围不足明确拒绝。',inputSchema:{type:'object',properties:{calendarId:{type:'string'},date:{type:'string'},calendarDigest:{type:'string'}},required:['calendarId','date']},annotations:{readOnlyHint:true}},
  { name: "delivery_package_create", description: "从真实Spark且独立断言通过的代码运行生成交付包；只生成文件，不审批或发布。", inputSchema: { type: "object", properties: { sourceRunId: { type: "string" }, name: { type: "string" }, calendarSelection:{type:"object",properties:{calendarId:{type:"string"},calendarDigest:{type:"string"}},required:["calendarId","calendarDigest"],additionalProperties:false} }, required: ["sourceRunId", "name"] } },
  { name: "delivery_package_verify", description: "按包内DAG和样例交易日实际执行文件演练；不是发布。", inputSchema: { type: "object", properties: { packageId: { type: "string" }, scheduledFor: { type: "string" } }, required: ["packageId", "scheduledFor"] } },
  { name: "delivery_verification_list", description: "列出交付包文件演练状态与证据。", inputSchema: { type: "object", properties: {} } },
  { name: "delivery_verification_detail", description: "读取指定文件演练的步骤和验证证据。", inputSchema: { type: "object", properties: { verificationId: { type: "string" } }, required: ["verificationId"] } },
  { name: "delivery_verification_cancel", description: "取消未完成的文件演练并保留记录；调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { verificationId: { type: "string" } }, required: ["verificationId"] } },
  { name: "delivery_review_list", description: "列出按包摘要与文件演练绑定的工程师审阅记录。", inputSchema: { type: "object", properties: {} } },
  {name:"sync_review_evidence_read",description:"按原演练编号导出冻结持仓的只读审阅证据与摘要。",inputSchema:{type:"object",additionalProperties:false,properties:{verificationId:{type:"string",format:"uuid"}},required:["verificationId"]},annotations:{readOnlyHint:true}},
  { name: "delivery_review_create", description: "记录工程师已完成的实际审阅。冻结持仓须传入原回执的 syncRehearsalDigest；调用前需要明确确认。", inputSchema: { type: "object", properties: { packageId: { type: "string" }, packageDigest: { type: "string", pattern: "^[a-f0-9]{64}$" }, verificationId: { type: "string" }, syncRehearsalDigest:{type:"string",pattern:"^[a-f0-9]{64}$"}, reviewNote: { type: "string" }, attestations: { type: "object", properties: { code: { type: "boolean", const: true }, assertions: { type: "boolean", const: true }, deliveryFiles: { type: "boolean", const: true }, localScope: { type: "boolean", const: true } }, required: ["code", "assertions", "deliveryFiles", "localScope"], additionalProperties: false } }, required: ["packageId", "packageDigest", "verificationId", "reviewNote", "attestations"] } },
  { name: "release_approval_list", description: "列出绑定交付包摘要的发布审批记录。", inputSchema: { type: "object", properties: {} } },
  { name: "agent_publication_preflight", description: "只读预览本人原生 Agent 任务的指定交付包、演练依据与两批测试范围。", inputSchema:publicationPreflightSchema,annotations:{readOnlyHint:true} },
  { name: "fund_agent_publication_preflight", description: "只读核对指定基金任务、开发运行、交付包及成功文件演练，返回工程师审阅和两批本机计划。",
    inputSchema:publicationPreflightSchema,annotations:{readOnlyHint:true} },
  { name: "release_approve", description: "审批已成功演练且已有摘要绑定审阅记录的交付包；会授予本机发布资格，调用前必须取得用户明确确认。基金 Agent 须提供已核对的 fundConsent。", inputSchema: { type: "object", properties: { packageId: { type: "string" }, packageDigest: { type: "string", pattern: "^[a-f0-9]{64}$" }, reviewId: { type: "string" },distributionConsent:distributionApprovalSchema,fundConsent:fundConsentSchema,syncConsent:syncConsentSchema }, required: ["packageId", "packageDigest", "reviewId"] } },
  { name: "release_list", description: "列出本机发布版本、健康度和调度状态。", inputSchema: { type: "object", properties: {} } },
  { name: "release_detail", description: "读取指定本机发布版本及批次摘要。", inputSchema: { type: "object", properties: { releaseId: { type: "string" } }, required: ["releaseId"] } },
  { name: "release_create", description: "消费一次审批并激活本机发布、安排两个墙上时钟批次；调用前必须取得用户明确确认，且不代表公网发布。", inputSchema: { type: "object", properties: { approvalId: { type: "string" }, triggerAfterSeconds: { type: "integer", minimum: 1, maximum: 300 }, intervalSeconds: { type: "integer", minimum: 1, maximum: 300 }, runCount: { type: "integer", minimum: 2, maximum: 3 } }, required: ["approvalId"] } },
  { name:"release_cancel",description:"停止确切本机受控测试发布的后续批次；需明确确认并提供包摘要，不改变历史成功记录。",inputSchema:{type:"object",properties:{releaseId:{type:"string"},packageDigest:{type:"string",pattern:"^[a-f0-9]{64}$"}},required:["releaseId","packageDigest"]}},
  { name: "release_rollback", description: "回滚到已有健康本机版本并安排恢复批次；调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { releaseId: { type: "string" }, targetReleaseId: { type: "string" }, triggerAfterSeconds: { type: "integer", minimum: 1, maximum: 30 }, intervalSeconds: { type: "integer", minimum: 1, maximum: 60 }, reason: { type: "string" },distributionRollback:distributionRollbackSchema,requestId:{type:"string",format:"uuid"} }, required: ["releaseId", "targetReleaseId", "reason"] } },
  { name: "release_monitor", description: "读取本机发布批次、告警、恢复和健康度；明确不是公网监控。", inputSchema: { type: "object", properties: {} } },
  { name: "dapi_list", description: "列出版本化DAPI。", inputSchema: { type: "object", properties: {} } },
  { name: "dapi_create", description: "从已验证发布批次创建DAPI草稿，不自动发布。", inputSchema: { type: "object", properties: { requestId:{type:"string",format:"uuid"}, name: { type: "string" }, slug: { type: "string" }, sourceReleaseRunId: { type: "string" }, fields: { type: "array", items: { type: "string" } } }, required: ["name", "slug", "sourceReleaseRunId"] } },
  { name: "xapi_list", description: "列出版本化XAPI。", inputSchema: { type: "object", properties: {} } },
  { name: "xapi_create", description: "声明式编排2—5个已发布DAPI版本，不自动发布。", inputSchema: { type: "object", properties: { requestId:{type:"string",format:"uuid"}, name: { type: "string" }, slug: { type: "string" }, steps: { type: "array", items: { type: "object", properties: { alias: { type: "string" }, dapiId: { type: "string" }, dapiVersionId:{type:"string",format:"uuid"} }, required: ["alias", "dapiId"], additionalProperties: false } } }, required: ["name", "slug", "steps"] } },
  { name: "data_service_draft_request", description: "按原创建者和请求号只读查询 DAPI 或 XAPI 的初始草稿版本。", inputSchema:{type:"object",additionalProperties:false,properties:{type:{enum:["dapi","xapi"]},requestId:{type:"string",format:"uuid"}},required:["type","requestId"]},annotations:{readOnlyHint:true} },
  { name: "data_service_switch_request", description: "只读核对原审阅账号的 DAPI／XAPI 切换回执及当前线上版本。", inputSchema:{type:"object",additionalProperties:false,properties:{
    type:{enum:["dapi","xapi"]},serviceId:{type:"string",format:"uuid"},requestId:{type:"string",format:"uuid"},
    versionId:{type:"string",format:"uuid"},expectedPublishedVersionId:{type:"string",format:"uuid"},configHash:{type:"string",pattern:"^[a-f0-9]{64}$"}},
    required:["type","serviceId","requestId","versionId","expectedPublishedVersionId","configHash"]},annotations:{readOnlyHint:true} },
  { name: "data_service_test", description: "测试当前接口，提供 preparation 时按本批固定版本复用已确认的默认查询测试。", inputSchema: {
    type:"object",properties:{type:{enum:["dapi","xapi"]},serviceId:{type:"string"},clientId:{type:"string"},preparation:servicePreparationSchema},
    required:["type","serviceId"],allOf:[{if:{required:["preparation"]},then:{not:{required:["clientId"]}}}],
  } },
  { name: "data_service_publish", description: "调用前向用户展示服务、版本摘要和端点，发布审阅过的 configHash。冻结发布同时提供 preparation 和原测试回执的 testId。", inputSchema: {
    type:"object",properties:{type:{enum:["dapi","xapi"]},serviceId:{type:"string"},configHash:{type:"string",pattern:"^[a-f0-9]{64}$"},
      preparation:servicePreparationSchema,testId:{type:"string",format:"uuid"}},
    required:["type","serviceId","configHash"],allOf:[{if:{required:["preparation"]},then:{required:["testId"]}},
      {if:{required:["testId"]},then:{required:["preparation"]}}],
  } },
  { name: "data_service_detail", description: "读取指定服务当前草稿、线上版本与不可变版本列表。", inputSchema: { type:"object",additionalProperties:false,properties:{type:{type:"string",enum:["dapi","xapi"]},serviceId:{type:"string",format:"uuid"}},required:["type","serviceId"]}},
  { name: "data_service_history", description: "只读版本切换/回滚回执，不包含调用密钥。", inputSchema: { type:"object",additionalProperties:false,properties:{type:{type:"string",enum:["dapi","xapi"]},serviceId:{type:"string",format:"uuid"}},required:["type","serviceId"]}},
  { name: "data_service_new_version", description: "创建新草稿，不测试、发布或改变已有线上端点；XAPI未传steps时保留原固定子版本。", inputSchema:{type:"object",additionalProperties:false,properties:{type:{type:"string",enum:["dapi","xapi"]},serviceId:{type:"string",format:"uuid"},input:{type:"object",additionalProperties:false,properties:{sourceReleaseRunId:{type:"string",format:"uuid"},fields:{type:"array",items:{type:"string"}},timeoutMs:{type:"integer",minimum:100,maximum:5000},rateLimitPerMinute:{type:"integer",minimum:1,maximum:600},steps:{type:"array",items:{type:"object"}}}}},required:["type","serviceId","input"]}},
  { name: "data_service_activate", description: "审阅后切换到已测试发布的目标版本，或回滚；必须确认当前线上版本和目标摘要，恢复原requestId。失败或重放不重复改变端点。", inputSchema:{type:"object",additionalProperties:false,properties:{type:{type:"string",enum:["dapi","xapi"]},serviceId:{type:"string",format:"uuid"},versionId:{type:"string",format:"uuid"},expectedPublishedVersionId:{type:"string",format:"uuid"},configHash:{type:"string",pattern:"^[a-f0-9]{64}$"},requestId:{type:"string",minLength:1,maxLength:100},confirm:{type:"boolean",const:true}},required:["type","serviceId","versionId","expectedPublishedVersionId","configHash","requestId","confirm"]}},
  {name:"data_service_sources",description:"只读已核验批次。旧agentTaskId范围保留；独立手工用manualDeliveryTaskId并同时提供packageDigest和releaseId，两种身份不能混用。",inputSchema:{type:"object",additionalProperties:false,properties:{agentTaskId:{type:"string",format:"uuid"},manualDeliveryTaskId:{type:"string",format:"uuid"},packageDigest:{type:"string",pattern:"^[a-f0-9]{64}$"},releaseId:{type:"string",format:"uuid"}},allOf:[{not:{required:["agentTaskId","manualDeliveryTaskId"]}},{if:{required:["manualDeliveryTaskId"]},then:{required:["packageDigest","releaseId"]},else:{dependentRequired:{packageDigest:["agentTaskId","releaseId"],releaseId:["agentTaskId","packageDigest"]}}}]}},
  {name:"data_service_task_evidence",description:"只读确切来源的历史授权调用。可用 batchId 限定 Agent 发布批次，callIdDigest 定位原调用。",inputSchema:{type:"object",additionalProperties:false,properties:{agentTaskId:{type:"string",format:"uuid"},manualDeliveryTaskId:{type:"string",format:"uuid"},packageDigest:{type:"string",pattern:"^[a-f0-9]{64}$"},releaseId:{type:"string",format:"uuid"},batchId:{type:"string",format:"uuid"},callIdDigest:{type:"string",pattern:"^[a-f0-9]{64}$"}},required:["packageDigest"],dependentRequired:{callIdDigest:["releaseId"],batchId:["releaseId","agentTaskId"]},oneOf:[{required:["agentTaskId"],not:{required:["manualDeliveryTaskId"]}},{required:["manualDeliveryTaskId","releaseId"],not:{required:["agentTaskId"]}}]}},
  { name: "data_service_openapi", description: "读取指定DAPI/XAPI的OpenAPI 3.1文档。", inputSchema: { type: "object", properties: { type: { type: "string", enum: ["dapi", "xapi"] }, serviceId: { type: "string" } }, required: ["type", "serviceId"] } },
  { name: "data_service_recovery", description: "使用当前平台身份读取私有服务启动标识、快照完整性和恢复对照；不执行计算、不发凭证，单份报告不代表冷启动验收。", inputSchema: { type: "object", additionalProperties: false, properties: { type: { type: "string", enum: ["dapi", "xapi"] }, serviceId: { type: "string", format: "uuid" } }, required: ["type", "serviceId"] } },
  { name: "data_service_calls", description: "读取数据服务调用日志，可按服务过滤。", inputSchema: { type: "object", properties: { serviceId: { type: "string" } } } },
  { name: "service_application_list", description: "列出调用应用与授权，不返回令牌或令牌哈希。", inputSchema: { type: "object", properties: {} } },
  { name:"service_invited_pages_grant",description:"在本次受邀消费窗口只读核对本人原分页签发请求，仅返回原应用、批次、授权版本及状态。",
    inputSchema:{type:"object",properties:{requestId:{type:"string",pattern:"^invited-pages-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$"}},required:["requestId"],additionalProperties:false},annotations:{readOnlyHint:true}},
  { name: "service_application_request", description: "按原请求号只读核对已审阅的凭证签发结果，不返回令牌。", inputSchema:{type:"object",additionalProperties:false,properties:{requestId:{type:"string",format:"uuid"}},required:["requestId"]},annotations:{readOnlyHint:true} },
  { name: "service_application_create", description: "创建调用应用并仅显示一次令牌。可为客户资产服务限定单一客户并脱敏指定字段。请先取得用户对服务范围和有效期的明确确认。", inputSchema: { type: "object", properties: {
    name: { type: "string" }, serviceIds: { type: "array", items: { type: "string" } },
    ttlSeconds: {type:"integer",minimum:1,maximum:3600,description:"本机调用应用的有效秒数；既有更早的强制到期时间优先。"},
    expectedVersionGrants: {type:"object",description:"服务 UUID 到已审阅的发布版本 UUID 映射",minProperties:1,maxProperties:20,additionalProperties:{type:"string",format:"uuid"}},
    requestId: {type:"string",format:"uuid"},
    customerAccess: { type: "object", additionalProperties: false, properties: {
      clientId: { type: "string" }, maskedFields: { type: "array", items: { type: "string", enum: ["client_id","holding_market_value","available_cash","total_assets","security_count"] } },
    }, required: ["clientId","maskedFields"] },
  }, required: ["name", "serviceIds"],dependentRequired:{expectedVersionGrants:["requestId"]} } },
  { name: "service_application_revoke", description: "撤销本机调用应用。该操作会使令牌立即失效，调用前必须取得用户明确确认。", inputSchema: { type: "object", properties: { applicationId: { type: "string" } }, required: ["applicationId"] } },
  { name: "data_service_invoke", description: "使用服务器环境中的SHUDUO_APP_TOKEN调用已授权服务；令牌不进入模型参数。", inputSchema: { type: "object", properties: { type: { type: "string", enum: ["dapi", "xapi"] }, slug: { type: "string" }, clientId: { type: "string" }, page: { type: "integer", minimum: 1 }, pageSize: { type: "integer", minimum: 1, maximum: 100 } }, required: ["type", "slug"] } },
  { name: "source_list", description: "列出V2真实数据源、版本、连接测试和元数据摘要。", inputSchema: { type: "object", properties: {} } },
  { name: "source_create", description: "登记仓库合成目录中的LOCAL_CSV源，不接受任意路径或凭证。", inputSchema: { type: "object", properties: { name: { type: "string" }, fileName: { type: "string" } }, required: ["name", "fileName"] } },
  { name: "source_server_mysql_create", description: "登记服务端环境已配置且白名单允许的合成MySQL表；不接收主机、账号、密码或连接串，首期只支持连接与元数据采集。", inputSchema: { type: "object", properties: { name: { type: "string" }, tableName: { type: "string", pattern: "^[a-z][a-z0-9_]{0,62}$" } }, required: ["name", "tableName"] } },
  { name: "source_test", description: "真实读取当前CSV版本并记录连接证据。", inputSchema: { type: "object", properties: { sourceId: { type: "string" } }, required: ["sourceId"] } },
  { name: "source_metadata_collect", description: "基于已测试版本扫描字段类型、基数和结构变化。", inputSchema: { type: "object", properties: { sourceId: { type: "string" } }, required: ["sourceId"] } },
  { name: "source_revision_create", description: "为现有数据源创建新的合成CSV版本，不复用旧元数据。", inputSchema: { type: "object", properties: { sourceId: { type: "string" }, fileName: { type: "string" } }, required: ["sourceId", "fileName"] } },
  { name: "sync_task_list", description: "列出V2离线同步任务和全部运行证据。", inputSchema: { type: "object", properties: {} } },
  { name: "sync_recovery_preview", description: "只读原失败的全量或增量同步任务及当前已采集字段，用于审阅 CSV 或 MySQL 恢复映射。", inputSchema: {type:"object",additionalProperties:false,properties:{taskId:{type:"string"}},required:["taskId"]}, annotations:{readOnlyHint:true} },
  { name: "sync_recovery_save", description: "明确审阅后保存恢复草稿。保留原失败记录，执行需另行确认。", inputSchema: {type:"object",additionalProperties:false,properties:{taskId:{type:"string"},basisDigest:{type:"string"},confirm:{const:true},mapping:{type:"object",additionalProperties:{type:"string"}}},required:["taskId","basisDigest","confirm","mapping"]} },
  { name: "sync_task_create", description: "创建同步草稿。INCREMENTAL_MIRROR 仅限本机 MySQL 完整快照及独占新目标，未来运行会同步源端删除。mapping 使用源到目标字段。普通本机 MySQL 任务可绑定明确的目标数据契约版本。", inputSchema: { type: "object", properties: { name: { type: "string" }, sourceId: { type: "string" }, sourceRevisionId: { type: "string" }, metadataVersionId: { type: "string" }, targetTable: { type: "string" }, mode: { type: "string", enum: ["FULL", "INCREMENTAL_UPSERT","INCREMENTAL_CHANGELOG","INCREMENTAL_MIRROR"] }, mapping: { type: "object", additionalProperties: { type: "string" } }, keyFields: { type: "array", items: { type: "string" } }, watermarkField: { type: "string" },requestId:{type:"string"},contractSelection:{type:"object",additionalProperties:false,properties:{contractId:{type:"string"},versionId:{type:"string"}},required:["contractId","versionId"]},changeConfig:{type:"object",properties:{epochId:{type:"string"},operationField:{type:"string"},sequenceField:{type:"string"}},required:["epochId","operationField","sequenceField"],additionalProperties:false} }, required: ["name", "sourceId", "targetTable", "mode", "mapping", "keyFields"] } },
  { name: "sync_task_run", description: "实际执行离线同步并返回读写、摘要和水位。", inputSchema: { type: "object", properties: { taskId: { type: "string" },requestId:{type:"string"} }, required: ["taskId"] } },
  { name: "sync_run_request", description: "按原任务和执行请求编号只读查询离线同步回执，保留落地已提交、结果待核对及终态信息。", inputSchema: {
    type: "object", additionalProperties: false,
    properties: { taskId: { type: "string", format: "uuid" }, requestId: { type: "string", minLength: 1, maxLength: 100 } },
    required: ["taskId", "requestId"],
  }, annotations: { readOnlyHint: true } },
  { name: "sync_run_request_settle", description: "确认已核验原落地回执后补记运行状态，使用原运行编号和回执摘要，不重新落地。", inputSchema: {
    type: "object", additionalProperties: false,
    properties: { taskId: { type: "string", format: "uuid" }, requestId: { type: "string", minLength: 1, maxLength: 100 },
      runId: { type: "string", format: "uuid" }, receiptHash: { type: "string", pattern: "^[a-f0-9]{64}$" }, confirm: { const: true } },
    required: ["taskId", "requestId", "runId", "receiptHash", "confirm"],
  }, annotations: { readOnlyHint: false } },
  { name:'sync_run_snapshot', description:'只读核对指定任务原成功批次的落地快照，每次重算摘要；本机虚构数据范围。未留存或损坏不以当前表代替，不触发计算。',inputSchema:{type:'object',properties:{taskId:{type:'string'},runId:{type:'string'},page:{type:'integer',minimum:1},pageSize:{type:'integer',minimum:1,maximum:100}},required:['taskId','runId'],additionalProperties:false} },
  { name: "sync_target_rows", description: "读取本机合成落地区目标行，用于验收。", inputSchema: { type: "object", properties: { targetTable: { type: "string" } }, required: ["targetTable"] } },
  { name: "ingestion_plan_list", description: "列出受治理的同步Agent方案。", inputSchema: { type: "object", properties: {} } },
  { name: "ingestion_plan_create", description: "让真实模型基于现有元数据生成同步方案，不执行同步。", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  { name: "ingestion_plan_apply", description: "把已验证的同步Agent方案应用为READY草稿，不自动运行。", inputSchema: { type: "object", properties: { planId: { type: "string" } }, required: ["planId"] } },
  { name: "stream_source_list", description: "列出本机合成实时源与不可变事件日志版本。", inputSchema: { type: "object", properties: {} } },
  { name: "stream_source_create", description: "登记仓库合成目录中的JSONL实时源；当前不连接Kafka/Flink。", inputSchema: { type: "object", properties: { name: { type: "string" }, topic: { type: "string" }, fileName: { type: "string" } }, required: ["name", "topic", "fileName"] } },
  { name: "stream_source_revision", description: "为实时源登记新的合成事件日志版本。", inputSchema: { type: "object", properties: { sourceId: { type: "string" }, fileName: { type: "string" } }, required: ["sourceId", "fileName"] } },
  { name: "stream_job_list", description: "列出实时任务、运行、Checkpoint、状态和告警。", inputSchema: { type: "object", properties: {} } },
  { name: "stream_job_create", description: "创建绑定源版本的实时任务草稿，不自动启动。", inputSchema: { type: "object", properties: { name: { type: "string" }, sourceId: { type: "string" }, targetTable: { type: "string" }, checkpointEvery: { type: "integer", minimum: 1, maximum: 100 }, maxOutOfOrderSeconds: { type: "integer", minimum: 0, maximum: 300 } }, required: ["name", "sourceId", "targetTable"] } },
  { name: "stream_job_start", description: "启动指定实时任务。依据已登记适配器运行 JSONL 或本机 Kafka / Flink 验收。", inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] } },
  { name: "stream_job_stop", description: "停止当前运行中的实时任务并保留终止证据。", inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] } },
  { name: "stream_job_recover", description: "从修正日志版本或原持续窗口运行的保存点恢复。", inputSchema: { type: "object", properties: { jobId: { type: "string" }, sourceRevisionId: { type: "string" }, liveSourceRunId: { type: "string" } }, required: ["jobId"], oneOf:[{required:["sourceRevisionId"]},{required:["liveSourceRunId"]}] } },
  { name: "stream_job_state", description: "读取实时任务实际物化的最新证券状态。", inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] } },
  { name: "stream_job_checkpoints", description: "读取实时任务持久Checkpoint证据。", inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] } },
  { name: "stream_monitor", description: "读取延迟、吞吐、运行状态和告警；明确本机适配器边界。", inputSchema: { type: "object", properties: {} } },
  { name: "realtime_plan_list", description: "列出受治理的实时同步Agent方案。", inputSchema: { type: "object", properties: {} } },
  { name: "realtime_plan_create", description: "让真实模型基于实时源契约生成任务草稿，不读取事件行、不启动任务。", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  { name: "realtime_plan_apply", description: "把已验证实时方案应用为READY草稿，不自动启动。", inputSchema: { type: "object", properties: { planId: { type: "string" } }, required: ["planId"] } },
  { name: "asset_list", description: "搜索由实际版本绑定生成的数据资产目录。", inputSchema: { type: "object", properties: { query: { type: "string" }, kind: { type: "string" } } } },
  { name: "asset_detail", description: "读取资产字段、证据摘要、指标、标准和血缘。", inputSchema: { type: "object", properties: { assetId: { type: "string" } }, required: ["assetId"] } },
  { name: "asset_quality_receipt", description: "按原冻结发布资产读取质量检测回执，读取不执行检测。", inputSchema: { type: "object", properties: { assetId: { type: "string" } }, required: ["assetId"] } },
  { name: "asset_lineage", description: "只读版本血缘、原批次保存的SQL值来源及筛选/关联/分组/去重字段引用；引用完整不代表语义影响完整，无字段引用不代表无影响，读取不解析或计算。", inputSchema: { type: "object", properties: { assetId: { type: "string" } }, required: ["assetId"] } },
  { name: "asset_impact", description: "读取指定资产的下游版本绑定影响范围。", inputSchema: { type: "object", properties: { assetId: { type: "string" } }, required: ["assetId"] } },
  { name: "asset_annotate", description: "为合成资产保存版本化业务名称、说明、域、负责人和标签。", inputSchema: { type: "object", properties: { assetId: { type: "string" }, businessName: { type: "string" }, description: { type: "string" }, domain: { type: "string" }, owner: { type: "string" }, classification: { type: "string", enum: ["PUBLIC_DEMO", "INTERNAL_DEMO", "RESTRICTED_DEMO"] }, tags: { type: "array", items: { type: "string" } } }, required: ["assetId", "businessName", "description", "domain", "owner"] } },
  { name: "asset_annotation_submit", description: "按确切已读版本提交完整标注；检查回执outcome，REJECTED没有写入标注。未知结果先按原requestId查询，不换编号重写。", inputSchema: { type:"object",properties:{assetId:{type:"string"},request:{type:"object",properties:{protocol:{type:"string",enum:["shuduo-asset-annotation-write/v2"]},requestId:{type:"string"},expected:{type:"object",properties:{revision:{type:"integer",minimum:0},evidenceHash:{type:"string"}},required:["revision","evidenceHash"]},annotation:{type:"object",properties:{businessName:{type:"string"},description:{type:"string"},domain:{type:"string"},owner:{type:"string"},classification:{type:"string",enum:["PUBLIC_DEMO","INTERNAL_DEMO","RESTRICTED_DEMO"]},tags:{type:"array",items:{type:"string"}}},required:["businessName","description","domain","owner","classification","tags"]}},required:["protocol","requestId","expected","annotation"]}},required:["assetId","request"]} },
  { name: "asset_annotation_request", description:"只读恢复当前账号的原标注回执，区分原写入结果与当前版本；不创建新标注。",inputSchema:{type:"object",properties:{assetId:{type:"string"},requestId:{type:"string"}},required:["assetId","requestId"]} },
  { name: "metric_list", description: "列出版本化指标定义及实际运行。", inputSchema: { type: "object", properties: {} } },
  { name: "metric_create", description: "在可执行的落地或实时状态资产上创建SUM/COUNT指标定义。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, aggregation: { type: "string", enum: ["SUM", "COUNT_DISTINCT", "COUNT_ROWS"] }, field: { type: "string" }, groupBy: { type: "string" }, definition: { type: "string" } }, required: ["name", "code", "assetId", "aggregation", "definition"] } },
  { name: "metric_run", description: "对当前资产实际行执行指标并保存摘要。", inputSchema: { type: "object", properties: { metricId: { type: "string" } }, required: ["metricId"] } },
  { name: "standard_list", description: "列出数据标准及实际检查结果。", inputSchema: { type: "object", properties: {} } },
  { name: "standard_create", description: "为可执行资产字段创建受限语义标准。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, field: { type: "string" }, semanticType: { type: "string", enum: ["SECURITY_CODE", "CLIENT_ID", "DECIMAL_18_2", "TRADE_DATE"] }, description: { type: "string" } }, required: ["name", "code", "assetId", "field", "semanticType", "description"] } },
  { name: "standard_check", description: "在实际资产行上检查标准；无效值只返回哈希。", inputSchema: { type: "object", properties: { standardId: { type: "string" } }, required: ["standardId"] } },
  { name: "asset_agent_list", description: "列出受治理的数据资产Agent回答。", inputSchema: { type: "object", properties: {} } },
  { name: "asset_agent_create", description: "依据资产摘要和版本血缘发起问答。保留 requestId 可在结果未知时查回原请求。", inputSchema: { type: "object", properties: { message: { type: "string" }, requestId: { type: "string" } }, required: ["message"] } },
  { name: "asset_agent_request", description: "按原提交账号和请求编号只读核对资产问答。", inputSchema: { type: "object", properties: { requestId: { type: "string" } }, required: ["requestId"], additionalProperties: false } },
  {name:'service_contract_gates',description:'只读查询数据服务契约门禁配置和历史判定；可指定确切版本，历史放行不代表当前时效。',inputSchema:{type:'object',properties:{serviceId:{type:'string'},versionId:{type:'string'}},required:['serviceId']}},
  {name:'service_contract_gate_bind',description:'为本机数据服务绑定确切契约版本和时间依据，不发布服务。',inputSchema:{type:'object',properties:{serviceId:{type:'string'},requestId:{type:'string'},input:{type:'object',properties:{contractId:{type:'string'},contractVersionId:{type:'string'},freshnessBasis:{type:'string',enum:['SOURCE_ROWS','PUBLICATION_FINISHED']}},required:['contractId','contractVersionId'],additionalProperties:false}},required:['serviceId','input','requestId']}},
  {name:'service_contract_gate_version',description:'审阅后保存门禁新版本，要求原绑定修订号、契约版本与理由；不发布服务。',inputSchema:{type:'object',properties:{serviceId:{type:'string'},bindingId:{type:'string'},requestId:{type:'string'},input:{type:'object',properties:{expectedBindingVersion:{type:'integer'},contractVersionId:{type:'string'},freshnessBasis:{type:'string',enum:['SOURCE_ROWS','PUBLICATION_FINISHED']},changeReason:{type:'string'}},required:['expectedBindingVersion','contractVersionId','freshnessBasis','changeReason'],additionalProperties:false}},required:['serviceId','bindingId','input','requestId']}},
  {name:'service_contract_gate_request',description:'只读恢复本账号原门禁保存回执，区分当时应用版本和当前版本。',inputSchema:{type:'object',properties:{serviceId:{type:'string'},requestId:{type:'string'}},required:['serviceId','requestId']}},
  { name: "contract_list", description: "列出版本化数据契约、兼容策略、检查、告警和下游影响。", inputSchema: { type: "object", properties: {} } },
  { name: "contract_detail", description: "读取一个数据契约的全部不可变版本、评估和检查证据。", inputSchema: { type: "object", properties: { contractId: { type: "string" } }, required: ["contractId"] } },
  { name: "contract_create", description: "从当前实际资产元数据创建契约V1，不修改源资产。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, compatibility: { type: "string", enum: ["BACKWARD", "FULL", "NONE"] }, owner: { type: "string" }, description: { type: "string" }, qualitySlo: { type: "object", properties: { minPassRate: { type: "number", minimum: 0.5, maximum: 1 }, maxFreshnessSeconds: { type: "integer", minimum: 1, maximum: 2678400 } } } }, required: ["name", "code", "assetId", "compatibility", "owner", "description"] } },
  { name: "contract_assess", description: "评估提议字段相对当前契约的兼容性和下游影响，不自动创建版本。", inputSchema: { type: "object", properties: { contractId: { type: "string" }, fields: { type: "array", items: { type: "object", properties: { name: { type: "string" }, type: { type: "string" }, nullable: { type: "boolean" }, description: { type: "string" } }, required: ["name", "type", "nullable"], additionalProperties: false } } }, required: ["contractId"] } },
  { name: "contract_version", description: "把已评估方案创建为新契约版本；不兼容变更必须明确acknowledgeBreaking。", inputSchema: { type: "object", properties: { contractId: { type: "string" }, assessmentId: { type: "string" }, acknowledgeBreaking: { type: "boolean" } }, required: ["contractId", "assessmentId", "acknowledgeBreaking"] } },
  { name: "contract_check", description: "以当前真实资产元数据和可用实际行检查契约，失败产生告警。", inputSchema: { type: "object", properties: { contractId: { type: "string" } }, required: ["contractId"] } },
  { name: "quality_overview", description: "读取质量规则健康、运行和告警汇总。", inputSchema: { type: "object", properties: {} } },
  { name: "quality_rule_list", description: "列出版本化质量规则、运行与告警。", inputSchema: { type: "object", properties: {} } },
  { name: "quality_rule_create", description: "在已登记可读取的虚构资产上创建质量规则，不自动运行。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, field: { type: "string" }, type: { type: "string", enum: ["NOT_NULL", "UNIQUE", "VALUE_RANGE", "ALLOWED_VALUES", "FRESHNESS_SECONDS"] }, config: { type: "object" }, description: { type: "string" } }, required: ["name", "code", "assetId", "field", "type", "config", "description"] } },
  {name:'quality_rule_version_request',description:'按原规则和请求UUID只读找回保存版本，不重新创建。',inputSchema:{type:'object',properties:{ruleId:{type:'string'},requestId:{type:'string'}},required:['ruleId','requestId'],additionalProperties:false},annotations:{readOnlyHint:true}},
  { name: "quality_rule_version", description: "创建质量规则新版本并保留旧版本，新版本待检测，不继承旧通过。", inputSchema: { type: "object", properties: { ruleId: { type: "string" }, expectedVersionId:{type:"string"},requestId:{type:"string"}, field: { type: "string" }, type: { type: "string" }, config: { type: "object" }, description: { type: "string" } }, required: ["ruleId", "config", "description"] } },
  {name:'quality_archive_inputs',description:'只读列出本机规则对应留存批次，使用前重核摘要。',inputSchema:{type:'object',properties:{ruleId:{type:'string'}},required:['ruleId']},annotations:{readOnlyHint:true}},
  {name:'quality_run_request',description:'按原规则及请求UUID回读已保存检测，不重跑。',inputSchema:{type:'object',properties:{ruleId:{type:'string'},requestId:{type:'string'}},required:['ruleId','requestId']},annotations:{readOnlyHint:true}},
  { name: "quality_rule_run", description: "检测当前表或显式原归档批次。历史复检不改变当前健康/告警；来源须完整，未知字段拒绝。", inputSchema: { type: "object", properties: { ruleId: { type: "string" },expectedVersionId:{type:"string"},sourceSelection:{type:"object",properties:{kind:{const:"SYNC_RUN_ARCHIVE_V1"},taskId:{type:"string"},runId:{type:"string"},metadataVersionId:{type:"string"},snapshotHash:{type:"string"}},required:["kind","taskId","runId","metadataVersionId","snapshotHash"],additionalProperties:false},requestId:{type:"string"} }, required: ["ruleId"],additionalProperties:false } },
  { name: "quality_plan_list", description: "列出受治理质量Agent规则方案。", inputSchema: { type: "object", properties: {} } },
  { name: "quality_plan_create", description: "让真实模型基于字段元数据和聚合质量结果生成规则草稿，不读取业务行。", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  { name: "quality_plan_apply", description: "把已验证质量方案应用为规则草稿，不自动运行或解除告警。", inputSchema: { type: "object", properties: { planId: { type: "string" } }, required: ["planId"] } },
  { name: "security_overview", description: "读取本机合成身份、策略、申请、授权与审计汇总；不是公网认证。", inputSchema: { type: "object", properties: {} } },
  { name: "security_persona_list", description: "列出本机虚构身份和角色。", inputSchema: { type: "object", properties: {} } },
  { name: "security_policy_list", description: "列出版本化行列权限与脱敏策略。", inputSchema: { type: "object", properties: {} } },
  { name: "security_policy_create", description: "创建绑定实际合成资产的最小权限策略，不自动查询。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, roles: { type: "array", items: { type: "string" } }, rowScope: { type: "string", enum: ["ALL", "ADVISOR_CLIENTS", "DENY"] }, defaultAction: { type: "string", enum: ["ALLOW", "MASK_PARTIAL", "MASK_FULL", "HASH", "DENY"] }, fieldActions: { type: "object", additionalProperties: { type: "string" } }, description: { type: "string" } }, required: ["name", "code", "assetId", "roles", "rowScope", "fieldActions", "description"] } },
  { name: "security_policy_version", description: "创建安全策略新版本并保留旧版本。", inputSchema: { type: "object", properties: { policyId: { type: "string" }, roles: { type: "array", items: { type: "string" } }, rowScope: { type: "string" }, defaultAction: { type: "string" }, fieldActions: { type: "object" }, description: { type: "string" } }, required: ["policyId", "description"] } },
  { name: "security_query", description: "以指定本机合成身份实际执行行过滤和列脱敏，并写审计。", inputSchema: { type: "object", properties: { assetId: { type: "string" }, actorId: { type: "string" } }, required: ["assetId", "actorId"] } },
  { name: "security_export_csv", description: "按本机原安全查询预览重新核对身份、策略和可见结果后导出有界合成数据 CSV，并写独立审计。", inputSchema: {type:"object",additionalProperties:false,properties:{assetId:{type:"string"},actorId:{type:"string"},previewAuditId:{type:"string",format:"uuid"}},required:["assetId","actorId","previewAuditId"]} },
  {name:"member_security_scope",description:"读取当前受邀会话分配的资产范围。",inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"member_security_query",description:"在现有受邀会话范围内读取已脱敏的虚构客户持仓。",inputSchema:{type:"object",properties:{},additionalProperties:false}},
  {name:"member_security_export",description:"复核原受邀预览并返回已脱敏的有界 CSV。",inputSchema:{type:"object",properties:{previewAuditId:{type:"string",format:"uuid"}},required:["previewAuditId"],additionalProperties:false}},
  { name: "security_request_list", description: "列出权限申请及审批状态。", inputSchema: { type: "object", properties: {} } },
  { name: "security_request_create", description: "以本机合成身份申请临时READ_MASKED或READ_FULL访问。", inputSchema: { type: "object", properties: { actorId: { type: "string" }, assetId: { type: "string" }, scope: { type: "string", enum: ["READ_MASKED", "READ_FULL"] }, reason: { type: "string" } }, required: ["actorId", "assetId", "scope", "reason"] } },
  { name: "security_request_review", description: "由user-data-owner审批权限申请并创建有期限授权。", inputSchema: { type: "object", properties: { actorId: { type: "string" }, requestId: { type: "string" }, decision: { type: "string", enum: ["APPROVE", "REJECT"] }, durationHours: { type: "integer", minimum: 1, maximum: 168 }, reviewNote: { type: "string" } }, required: ["actorId", "requestId", "decision", "reviewNote"] } },
  { name: "security_audit_list", description: "列出不含业务行的安全决策审计。", inputSchema: { type: "object", properties: {} } },
  { name: "security_plan_list", description: "列出受治理安全Agent策略方案。", inputSchema: { type: "object", properties: {} } },
  { name: "security_plan_create", description: "让真实模型基于合成身份和字段元数据生成最小权限草稿，不读取业务行。", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  { name: "security_plan_apply", description: "把已验证安全方案应用为策略V1，不执行查询或审批。", inputSchema: { type: "object", properties: { planId: { type: "string" } }, required: ["planId"] } },
  { name: "report_overview", description: "读取报表数据集、报告和实际运行汇总。", inputSchema: { type: "object", properties: {} } },
  { name: "report_dataset_list", description: "列出报表数据集和不可变快照摘要。", inputSchema: { type: "object", properties: {} } },
  { name: "report_published_create", description: "从确切已核验本机发布批次实际生成快照和聚合报表；固定requestId可恢复，不运行模型或Spark。", inputSchema: {type:"object",properties:{name:{type:"string"},requestId:{type:"string"},metricIds:{type:"array",items:{type:"string",enum:[...publishedReportMetricIds,...distributionReportMetricIds]},minItems:1,maxItems:5},source:{type:"object",properties:{kind:{type:"string",enum:["AGENT","MANUAL"]},releaseId:{type:"string"},packageDigest:{type:"string"},revisionId:{type:"string"},runId:{type:"string"},batchId:{type:"string"},taskId:{type:"string"}},required:["kind","releaseId","packageDigest","revisionId","runId","batchId"],additionalProperties:false}},required:["name","source","requestId"],additionalProperties:false}},
  { name: "report_published_request",description:"只读查询本账号原报表创建请求，不创建或聚合。",inputSchema:{type:"object",properties:{requestId:{type:"string"}},required:["requestId"],additionalProperties:false}},
  { name: "report_published_result", description: "按本账号原报表请求只读核对固定历史运行和脱敏组件，可附原来源。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" }, source: publishedReportSourceSchema },
      required: ["requestId"], additionalProperties: false } },
  { name: "report_published_lineage", description: "按本人原报表请求核对快照、同批次运维或授权调用证据。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" }, source: publishedReportSourceSchema },
      required: ["requestId"], additionalProperties: false } },
  { name:"report_customer_asset_analysis",description:"从本人已发布批次的报表读取脱敏客户资产、持仓市值、去重证券数及资产类别和行业分布。按原交易日和顾问范围核对冻结持仓。",
    inputSchema:{type:"object",properties:{requestId:{type:"string",format:"uuid"},source:publishedReportSourceSchema},required:["requestId"],additionalProperties:false},annotations:{readOnlyHint:true} },
  { name: "report_published_development", description: "按本账号原基金报表请求读取原 SQL 和已保存的独立核验，只读。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" }, source: publishedReportSourceSchema },
      required: ["requestId"], additionalProperties: false } },
  { name: "report_published_consumption", description: "按原基金 Agent 报表请求只读核对同一批次的 DAPI 和 XAPI 历史授权调用。",
    inputSchema: { type: "object", properties: { requestId: { type: "string", format: "uuid" }, source: publishedReportSourceSchema },
      required: ["requestId"], additionalProperties: false }, annotations:{readOnlyHint:true} },
  { name: 'report_published_quality', description: '只读核对原基金报表快照、规则版本与质量回执。',
    inputSchema: { type: 'object', properties: { requestId: { type: 'string', format: 'uuid' } }, required: ['requestId'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'report_wealth_consumption', description: '只读核对确切财富管理报表运行的原发布批次及同批 DAPI/XAPI 授权调用。',
    inputSchema: { type: 'object', properties: { reportId: { type: 'string', format: 'uuid' }, runId: { type: 'string', format: 'uuid' } },
      required: ['reportId', 'runId'], additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'report_published_quality_run', description: '经明确确认后，在固定本机报表快照执行一次质量检测，复用原回执。',
    inputSchema: { type: 'object', properties: { requestId: { type: 'string', format: 'uuid' }, snapshotId: { type: 'string', format: 'uuid' },
      basisDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' }, confirm: { type: 'boolean', const: true } },
      required: ['requestId', 'snapshotId', 'basisDigest', 'confirm'], additionalProperties: false } },
  { name: "report_published_resume",description:"续接已有报表创建任务，复用原数据集、快照和运行；不改变原来源。",inputSchema:{type:"object",properties:{id:{type:"string"}},required:["id"],additionalProperties:false}},
  { name: "report_dataset_create", description: "从可报表资产创建字段受限数据集草稿，不复制数据。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, assetId: { type: "string" }, fields: { type: "array", items: { type: "string" } } }, required: ["name", "code", "assetId", "fields"] } },
  { name: "report_dataset_refresh", description: "将实际资产行物化到独立报表快照库并保存摘要。", inputSchema: { type: "object", properties: { datasetId: { type: "string" } }, required: ["datasetId"] } },
  { name: "report_list", description: "列出版本化报表、聚合组件和运行。", inputSchema: { type: "object", properties: {} } },
  { name: "report_create", description: "创建绑定数据集快照的聚合报表草稿，不自动执行。", inputSchema: { type: "object", properties: { name: { type: "string" }, code: { type: "string" }, datasetId: { type: "string" }, description: { type: "string" }, widgets: { type: "array", items: { type: "object" } } }, required: ["name", "code", "datasetId", "description", "widgets"] } },
  { name: "report_version", description: "创建报表新版本并固定当前数据集快照。", inputSchema: { type: "object", properties: { reportId: { type: "string" }, description: { type: "string" }, widgets: { type: "array", items: { type: "object" } } }, required: ["reportId", "description", "widgets"] } },
  { name: "report_run", description: "对固定快照实际运行KPI/柱状/饼图聚合并保存摘要。", inputSchema: { type: "object", properties: { reportId: { type: "string" } }, required: ["reportId"] } },
  {name:"report_provenance",description:"只读核对确切报表运行的冻结需求、澄清、审阅与产物摘要；不依赖当前聊天、不计算。",inputSchema:{type:"object",properties:{reportId:{type:"string"},runId:{type:"string"}},required:["reportId","runId"],additionalProperties:false}},
  {name:"report_batch_summary",description:"读取本人私有 Agent 发布批次的固定快照汇总和发布溯源。",inputSchema:batchReportInputSchema},
  {name:"report_batch_customer_csv",description:"从已核对的原发布批次导出一个脱敏客户的五指标 CSV。使用该批客户分析返回的客户键和摘要。",
    inputSchema:{...batchReportInputSchema,properties:{...batchReportInputSchema.properties,
      customerKey:publicationProperties.packageDigest,analysisDigest:publicationProperties.packageDigest},
      required:["source","customerKey","analysisDigest"]},annotations:{readOnlyHint:true}},
  {name:"report_batch_customer_analysis",description:"读取本人 Agent 发布批次内各脱敏客户的资产、持仓、证券数量、资产类别和行业分布。",inputSchema:batchReportInputSchema,annotations:{readOnlyHint:true}},
  {name:"report_batch_archive",description:"按原请求编号只读核对本账号的报表归档及审阅依据。",inputSchema:{type:"object",properties:{requestId:{type:"string"}},required:["requestId"],additionalProperties:false}},
  { name: "report_export", description: "导出指定运行的聚合CSV。未指定时导出最后一次成功运行。", inputSchema: { type: "object", properties: { reportId: { type: "string" }, runId: { type: "string" } }, required: ["reportId"] } },
  { name: "report_plan_list", description: "列出传统报表方案；sourceBatchId指定时只列本账号同批次方案。", inputSchema: { type: "object", properties: {sourceBatchId:{type:'string'}} } },
  {name:'report_plan_clarification',description:'只读查询原同源报表澄清问题、来源及历史用量，不调用模型。',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}},
  {name:'report_plan_clarify',description:'回答原报表问题后创建独立后续规划，保留原来源和历史用量；可能调用模型，须独立审阅新方案。',inputSchema:{type:'object',properties:{id:{type:'string'},evidenceDigest:{type:'string'},answer:{type:'string',minLength:1,maxLength:1000},requestId:{type:'string'}},required:['id','evidenceDigest','answer','requestId'],additionalProperties:false}},
  {name:'report_plan_resume',description:'显式续接模型尚未调用的原同源报表规划；未知模型结果不能重试，不新建编号。',inputSchema:{type:'object',properties:{id:{type:'string'}},required:['id'],additionalProperties:false}},
  { name: "report_plan_request",description:"只读恢复本账号原同源报表规划请求，不再次调用模型。",inputSchema:{type:'object',properties:{requestId:{type:'string'}},required:['requestId']}},
  { name: "report_plan_create", description: "模型基于字段摘要规划报表。可绑定source及requestId；缺字段须澄清，不读取业务行或执行。", inputSchema: { type: "object", properties: { message: { type: "string" },source:publishedReportSourceSchema,requestId:{type:'string'} }, required: ["message"] } },
  { name: "report_plan_apply", description: "应用审阅方案：普通方案创建草稿；同源方案必须提供proposalHash，将实际物化并聚合，不导出或发布生产。", inputSchema: { type: "object", properties: { planId: { type: "string" },proposalHash:{type:'string'} }, required: ["planId"] } },
  { name: "ops_overview", description: "读取跨开发、同步、发布、质量、服务、报表和安全审计的本机运行健康。", inputSchema: { type: "object", properties: {} } },
  { name: "ops_refresh", description: "扫描实际失败与恢复证据并幂等归一为运维事故。", inputSchema: { type: "object", properties: {} } },
  { name: "ops_incident_list", description: "列出开放、已确认和已恢复事故。", inputSchema: { type: "object", properties: {} } },
  { name: "ops_incident_detail", description: "读取事故源证据、恢复证据和人工事件，不返回业务行。", inputSchema: { type: "object", properties: { incidentId: { type: "string" } }, required: ["incidentId"] } },
  { name: "ops_incident_acknowledge", description: "确认开放事故并记录操作人和说明；不等于解决。", inputSchema: { type: "object", properties: { incidentId: { type: "string" }, actor: { type: "string" }, note: { type: "string" } }, required: ["incidentId", "note"] } },
  { name: "ops_incident_resolve", description: "仅用同资源、晚于失败的成功运行证据解除事故。", inputSchema: { type: "object", properties: { incidentId: { type: "string" }, actor: { type: "string" }, evidenceKind: { type: "string" }, evidenceId: { type: "string" }, note: { type: "string" } }, required: ["incidentId", "evidenceKind", "evidenceId", "note"] } },
  { name: "ops_diagnosis_list", description: "列出受治理运维Agent诊断。", inputSchema: { type: "object", properties: {} } },
  { name: "ops_diagnosis_create", description: "让真实模型基于事故与聚合证据诊断，不读取业务行、不执行处置。", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
  { name: "full_lifecycle_evaluation_latest", description: "读取最新20条本机完整链路评测、各阶段证据和失败/取消/救援记录；不是公网E2E。", inputSchema: { type: "object", properties: {} } },
];

export const V2_MCP_OPERATIONS = Object.freeze([...V2_OPERATIONS]);
export const V2_MCP_TOOL_NAMES = Object.freeze(tools.map((tool) => tool.name));

const defaultClient = new V2Client({
  baseUrl:
    process.env.SHUDUO_V2_API_BASE_URL ??
    "http://127.0.0.1:3100/api/v2",
  client: "mcp",
  sessionFile: process.env.SHUDUO_V2_SESSION_FILE,
});
const typePath = (value) => {
  if (!['dapi', 'xapi'].includes(value)) throw new Error("type必须是dapi或xapi");
  return value + "s";
};
async function callTool(name, args = {}, client=defaultClient) {
  if(name==='manual_publication_detail')return readStandalonePublication(client,args);
  if(name==='manual_publication_create')return publishStandaloneManual(client,args);
  if(name==='manual_publication_cancel')return cancelStandalonePublication(client,args);
  if(name==='manual_development_workflow')return readStandaloneWorkflow(client,args);
  if(name==='manual_delivery_detail')return readStandaloneDetail(client,args);
  if(name==='manual_delivery_prepare')return prepareStandaloneManual(client,args);
  if(['manual_delivery_advance','manual_delivery_cancel'].includes(name))return mutateStandaloneManual(client,{...args,operation:name.slice('manual_delivery_'.length)});
  if(name==='agent_clarification_source')return readSqlClarification(client,args);
  if(name==='agent_clarification_reply')return createSqlClarification(client,args);
  if(name==='agent_manual_continuation_read')return readManualContinuation(client,args);
  if(name==='agent_continue_manual')return createManualContinuation(client,args);
  if(name==='agent_assisted_continuation_read')return readAssistedContinuation(client,args);
  if(name==='agent_assisted_continue')return createAssistedContinuation(client,args);
  if(name==='sql_run_comparison_candidates')return readRunComparisonCandidates(client,args);
  if(name==='sql_run_output_schema')return readSyncSqlOutputSchema(client,args);
  if(name==='sql_synced_positions')return readSyncedPositions(client);
  if(name==='sql_materialized_archives')return readMaterializedSyncSqlArchives(client);
  if(name==='sql_materialized_positions')return readMaterializedSyncedPositions(client,args);
  if(name==='sql_sync_archives')return readSyncSqlArchives(client);
  if(name==='sql_archived_positions')return readArchivedSyncedPositions(client,args);
  if(name==='sql_run_compare')return readSqlRunComparison(client,args);
  if(name==='agent_repair_comparison_basis')return readRepairComparisonBasis(client,args);
  if(name==='agent_repair_comparison_create')return createComparisonRepairTask(client,args);
  if(name==='service_agent_context')return readServiceAgentContext(client,args);
  if(name==='service_agent_consume'){
    const {requestId,confirm,...body}=args;
    if(confirm!==true)throw Error('须明确确认此批次的单次消费委托');
    return client.request(agentConsumptionPath,{method:'POST',idempotencyKey:requestId,body:readAgentConsumption(body,requestId)});
  }
  if(name==='data_service_batch_openapi')return readBatchServiceDocument(client,args);
  if(name==='service_agent_consumption_request'){
    if(Object.keys(args).length!==1)throw Error('只接受原委托请求编号');
    return client.request(agentConsumptionReceiptPath(args.requestId));
  }
  if(typeof name==='string'&&name.startsWith('service_agent_plan_'))return callServicePlan(client,name.slice('service_agent_plan_'.length),args);
  if (name === "v2_status") return client.request("/status");
  if (name === "budget_status") return client.request("/budget");
  if (name === "agent_intent_list") return client.request("/agent/intents");
  if (name === "agent_tool_list") return client.request("/agent/tools");
  if (name === "agent_tool_validate")
    return client.request(
      `/agent/tools/${encodeURIComponent(args.toolId)}/validate`,
      {
        method: "POST",
        body: {
          catalogVersion: args.catalogVersion,
          contractDigest: args.contractDigest,
          input: args.input,
        },
      },
    );
  if (name === "agent_tool_invoke")
    return client.request(
      `/agent/intents/${encodeURIComponent(args.intentId)}/tools/${encodeURIComponent(args.toolId)}/invoke`,
      {
        method: "POST",
        body: {
          catalogVersion: args.catalogVersion,
          contractDigest: args.contractDigest,
          approvalId: args.approvalId,
          input: args.input,
        },
      },
    );
  if (name === "agent_intent_create")
    return client.request("/agent/intents", {
      method: "POST",
      ...(args.requestId===undefined?{}:{idempotencyKey:args.requestId}),
      body: { message: args.message,...(args.approvalMode===undefined?{}:{approvalMode:args.approvalMode}),...(args.reportSource===undefined?{}:{reportSource:args.reportSource}) },
    });
  if(name==='agent_report_intent_request')return readReportIntent(client,args);
  if (name === "agent_intent_approval_list")
    return client.request(`/agent/intents/${encodeURIComponent(args.intentId)}/approvals`);
  if (name === "agent_intent_approval_create")
    return client.request(
      `/agent/intents/${encodeURIComponent(args.intentId)}/approvals`,
      { method: "POST", body: { destinationId: args.destinationId } },
    );
  if (name === "agent_intent_graph")
    return client.request(`/agent/intents/${encodeURIComponent(args.intentId)}/graph`);
  if (name === "agent_chat_sql_development")
    return client.request(`/agent/intents/${encodeURIComponent(args.intentId)}/development`);
  if (name === "agent_invited_task_debug") return readInvitedSqlDebug(client,args);
  if (name === "agent_invited_task_context") return readInvitedSqlContext(client,args);
  if (name === "agent_invited_task_delivery") return readInvitedTaskDelivery(client,args);
  if (name === "agent_invited_sql_start") return submitInvitedSqlStart(client,args);
  if (name === "agent_invited_sql_start_request") return recoverInvitedSqlStart(client,args);
  if (name === "agent_chat_scope_changes") return readChatScopeChanges(client,args);
  if (name === "agent_chat_change_delivery") return readChatChangeDelivery(client,args);
  if (name === "agent_chat_change_publication") return readChatChangePublication(client,args);
  if (name === "agent_chat_batch_consumption") return readChatChangeConsumption(client,args);
  if (name === "agent_publish_chat_change") return publishChatChange(client,args);
  if (name === "agent_prepare_chat_change_delivery") return prepareChatChangeDelivery(client,args);
  if (name === "agent_change_chat_scope") return submitChatScopeChange(client,args);
  if (name === "agent_intent_cancel")
    return client.request(
      `/agent/intents/${encodeURIComponent(args.intentId)}/cancel`,
      { method: "POST", body: {} },
    );
  if (name === "agent_specialist_cancel")
    return client.request(
      `/agent/intents/${encodeURIComponent(args.intentId)}/children/${encodeURIComponent(args.destinationId)}/cancel`,
      { method: "POST", body: {} },
    );
  if (name === "agent_intent_handoff_list")
    return client.request(`/agent/intents/${encodeURIComponent(args.intentId)}/handoffs`);
  if (name === "agent_intent_handoff_create")
    return client.request(
      `/agent/intents/${encodeURIComponent(args.intentId)}/handoffs`,
      { method: "POST", body: { destinationId: args.destinationId } },
    );
  if (name === "agent_intent_trace")
    return client.request(`/agent/intents/${encodeURIComponent(args.intentId)}/trace`);
  if (name === "agent_journey")
    return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/journey`);
  if (name === "agent_review_evidence")
    return client.request(agentReviewEvidencePath(args));
  if (name === "agent_execution_evidence")
    return client.request(agentExecutionEvidencePath(args.requestId));
  if(name==='agent_delivery_prepare'&&['calendarSelection','calendarId','calendarDigest'].some(k=>Object.hasOwn(args,k)))throw Error('日历选择请使用agent_delivery_calendar_prepare，不会按默认日历提交');
  if(['agent_development_workflow','agent_delivery_prepare'].includes(name)&&!(name==='agent_delivery_prepare'&&args.expectedSource!==undefined)&&args.sourceKind!=='MANUAL'&&['sourceRunId','requestId','confirm'].some(k=>Object.hasOwn(args,k)))throw Error('人工辅助参数必须显式选择MANUAL来源');
  if(name==='agent_delivery_calendar_prepare')return prepareAgentCalendar(client,args);
  if (name === "agent_development_workflow") {
    if(args.deliveryTaskId!==undefined||args.preparationRequestId!==undefined){if(args.sourceKind==='MANUAL'||args.sourceRunId!==undefined||args.deliveryTaskId!==undefined&&args.preparationRequestId!==undefined)throw Error('指定交付不能混用人工来源');return client.request(args.preparationRequestId!==undefined?agentCalendarRequestWorkflowPath(args.taskId,args.preparationRequestId):agentDeliveryWorkflowPath(args.taskId,args.deliveryTaskId));}
    return args.sourceKind==='MANUAL'?readManualDeliveryWorkflow(client,args):client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/workflow`);
  }
  if(name==='agent_context_derive')return createContextDerivedTask(client,args);
  if(name==='agent_derived_result_comparison')return readDerivedComparison(client,args);
  if(name==="agent_request_lookup"){
    if(!/^[A-Za-z0-9_-]{1,100}$/.test(args.requestId??""))throw Error("原请求编号格式不合法");
    return client.request(`/agent/requests/${encodeURIComponent(args.requestId)}`);
  }
  if(name==="agent_background_status")return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/background`);
  if(name==="agent_background_enable"){
    if(args.confirm!==true)throw new Error("必须先确认云后台任务与预算范围");
    if(args.prepareFiles!==undefined && args.prepareFiles!==true)throw new Error("准备交付文件参数须为 true");
    if(args.rehearseFiles!==undefined&&(args.rehearseFiles!==true||args.prepareFiles!==true))throw new Error("委托原包一次文件演练须同时确认准备交付文件");
    return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/background`,{method:"POST",body:{
      expectedVersion:args.expectedVersion,...(args.prepareFiles?{prepareFiles:true}:{}),...(args.rehearseFiles?{rehearseFiles:true}:{})}});
  }
  if(name==="agent_background_resume"){
    if(args.confirm!==true)throw new Error("必须先审阅原任务与剩余预算");
    return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/background/resume`,{method:"POST",body:{expectedVersion:args.expectedVersion,confirmModelRetry:args.confirmModelRetry??false}});
  }
  if(name==="agent_background_cancel"){
    if(args.confirm!==true)throw new Error("必须先确认停止后台推进");
    return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/background/cancel`,{method:"POST",body:{}});
  }
  if(name==="agent_publication_history"){
    const {taskId,attachment,...selector}=args;
    if(attachment!==undefined){
      if(attachment!==true)throw Error("附件读取标记须为 true");
      return (await readPublicationHistoryAttachment(client,taskId,selector)).attachment;
    }
    return client.request(publicationHistoryPath(taskId,selector));
  }
  if(name==="agent_publication_request"){
    if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).some(key=>!["taskId","requestId"].includes(key)))throw Error("核对原发布请求只接受任务和请求编号");
    return client.request(publicationRequestReceiptPath(args.taskId,args.requestId));
  }
  if(["agent_publication_detail","agent_publication_create","agent_publication_stop"].includes(name)){
    const creating=name==="agent_publication_create";
    const allowed=new Set(["taskId",...Object.keys(publicationProperties),...(creating?["attestations","requestId","reviewDigest","approvalOnly","approvalId","dispatchInBackground","approveAndDispatch"]:[])]);
    if(!args||typeof args!=="object"||Array.isArray(args)||Object.keys(args).some(key=>!allowed.has(key)))throw Error("发布工具包含未知参数；执行者只能来自当前会话");
    const {taskId,attestations,requestId,reviewDigest,approvalOnly,approvalId,dispatchInBackground,approveAndDispatch,...rawSelector}=args,selector=publicationSelectorInput(rawSelector);
    const path=publicationReadPath(taskId);
    if(name==="agent_publication_detail")return client.request(publicationReadPath(taskId,selector));
    if(name==="agent_publication_stop"){
      if(Object.keys(selector).length&&!selector.releaseId)throw Error("停止指定版本必须提供releaseId，不选择其他历史发布");
      return client.request(path+"/cancel",{method:"POST",body:selector});
    }
    const required=["code","assertions","deliveryFiles","cloudScope"];
    if(!selector.packageDigest||!selector.verificationId||selector.releaseId||!attestations||typeof attestations!=="object"||Array.isArray(attestations)||Object.keys(attestations).length!==required.length||!required.every(key=>attestations[key]===true))throw Error("请逐项审阅确切包、成功演练和四项云端测试依据，不自动代批");
    if(requestId!==undefined&&(typeof requestId!=="string"||!/^[A-Za-z0-9_-]{1,100}$/.test(requestId)))throw Error("原发布requestId不合法");
    if(reviewDigest!==undefined&&(typeof reviewDigest!=="string"||!/^[a-f0-9]{64}$/.test(reviewDigest)))throw Error("确切审阅摘要不合法");
    const step=publicationApprovalStep({approvalOnly,approvalId,reviewDigest,requestId,selector,dispatchInBackground,approveAndDispatch});
    return client.request(path,{method:"POST",body:{...selector,attestations:Object.fromEntries(required.map(key=>[key,true])),
      ...(reviewDigest===undefined?{}:{reviewDigest}),...step},...(requestId===undefined?{}:{idempotencyKey:requestId})});
  }
  if (name === "agent_delivery_advance") {
    if (args.rehearsal!==undefined && args.confirm!==true) throw Error("须确认原包和演练批次");
    const body={expectedVersion:args.expectedVersion,...(args.rehearsal===undefined?{}:{rehearsal:args.rehearsal}),
      ...(args.dispatchInBackground===undefined?{}:{dispatchInBackground:args.dispatchInBackground})};
    readDeliveryAdvance(body);
    return client.request(`/agent/deliveries/${encodeURIComponent(args.deliveryTaskId)}/advance`,{method:"POST",body});
  }
  if (name === "fund_delivery_receipt_recheck") return recheckFundRehearsal(client, args);
  if (name === "agent_delivery_list")
    return client.request(
      `/agent/deliveries${args.sourceAgentTaskId ? `?sourceAgentTaskId=${encodeURIComponent(args.sourceAgentTaskId)}` : ""}`,
    );
  if (name === "agent_delivery_prepare" && args.expectedSource!==undefined) {
    if (args.confirm!==true || args.sourceKind==='MANUAL' || args.sourceRunId!==undefined ||
        typeof args.requestId!=="string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(args.requestId))
      throw Error("须确认原交付来源和请求编号");
    const expectedSource=readDeliveryPreparationSource({expectedSource:args.expectedSource},args.taskId);
    return client.request(`/agent/tasks/${encodeURIComponent(args.taskId)}/prepare-delivery`,
      {method:"POST",body:{expectedSource},idempotencyKey:args.requestId});
  }
  if (name === "agent_delivery_prepare")
    return args.sourceKind==='MANUAL'?prepareManualDelivery(client,args):client.request(
      `/agent/tasks/${encodeURIComponent(args.taskId)}/prepare-delivery`,
      { method: "POST", body: {} },
    );
  if (name === "agent_delivery_detail")
    return client.request(`/agent/deliveries/${encodeURIComponent(args.deliveryTaskId)}`);
  if (name === "agent_delivery_cancel")
    return client.request(
      `/agent/deliveries/${encodeURIComponent(args.deliveryTaskId)}/cancel`,
      { method: "POST", body: {} },
    );
  if (name === "python_revision_list")
    return client.request("/python/revisions");
  if (name === "python_revision_create")
    return client.request("/python/revisions", {
      method: "POST",
      body: { code: args.code, contextId: args.contextId },
    });
  if (name === "python_run_list") return client.request("/python/runs");
  if (name === "python_run_create")
    return client.request("/python/runs", {
      method: "POST",
      body: { revisionId: args.revisionId },
    });
  if (name === "python_run_detail")
    return client.request(`/python/runs/${encodeURIComponent(args.runId)}`);
  if (name === "python_run_cancel")
    return client.request(
      `/python/runs/${encodeURIComponent(args.runId)}/cancel`,
      { method: "POST", body: {} },
    );
  if (name === "release_runs_list") return client.request("/release/runs");
  if (name === "delivery_package_list") return client.request("/delivery/packages");
  if (name === "delivery_package_detail")
    return client.request(
      `/delivery/packages/${encodeURIComponent(args.packageId)}`,
    );
  if(name==='agent_sync_release_read')return readNativeSyncPublication(client,args.request);
  if(name==='agent_sync_release')return submitNativeSyncPublication(client,args.request,{confirm:args.confirm,activateOnly:args.activateOnly??false});
  if(name==='agent_sync_review_preflight')return readNativeSyncReview(client,args);
  if(name==='delivery_input_check')return readPackageInputCheck(client,args);
  if(name==='delivery_input_evidence')return readInputEvidence(client,args);
  if(name==='delivery_schedule_preview')return readFrozenSchedule(client,args);
  if(name==='trading_calendar_list')return readTradingCalendars(client);
  if(name==='trading_calendar_detail')return readTradingCalendarVersion(client,args.calendarId);
  if(name==='trading_calendar_resolve')return readTradingDay(client,args);
  if (name === "delivery_package_create")
    return client.request("/delivery/packages", {
      method: "POST",
      body: { sourceRunId: args.sourceRunId, name: args.name,...(args.calendarSelection===undefined?{}:{calendarSelection:args.calendarSelection}) },
    });
  if (name === "delivery_package_verify")
    return client.request(
      `/delivery/packages/${encodeURIComponent(args.packageId)}/verify`,
      { method: "POST", body: { scheduledFor: args.scheduledFor } },
    );
  if (name === "delivery_verification_list")
    return client.request("/delivery/verifications");
  if (name === "delivery_verification_detail")
    return client.request(
      `/delivery/verifications/${encodeURIComponent(args.verificationId)}`,
    );
  if (name === "delivery_verification_cancel")
    return client.request(
      `/delivery/verifications/${encodeURIComponent(args.verificationId)}/cancel`,
      { method: "POST", body: {} },
    );
  if (name === "delivery_review_list")
    return client.request("/delivery/reviews");
  if(name==="sync_review_evidence_read")return readSyncReviewEvidence(client,args);
  if (name === "delivery_review_create")
    return client.request(
      `/delivery/packages/${encodeURIComponent(args.packageId)}/review`,
      {
        method: "POST",
        body: {
          packageDigest: args.packageDigest,
          verificationId: args.verificationId,
          ...(args.syncRehearsalDigest === undefined ? {} : {syncRehearsalDigest:args.syncRehearsalDigest}),
          reviewNote: args.reviewNote,
          attestations: args.attestations,
        },
      },
    );
  if (name === "release_approval_list")
    return client.request("/release/approvals");
  if (name === "agent_publication_preflight" || name === "fund_agent_publication_preflight") {
    const { taskId, ...selector } = args;
    if (name === "agent_publication_preflight" && Object.keys(args).some(key=>!Object.hasOwn(publicationPreflightSchema.properties,key)))
      throw new Error("请指定原任务、运行、包摘要和演练编号。");
    return client.request(publicationPreflightPath(taskId, { ...selector, sourceKind: "AGENT" }));
  }
  if (name === "release_approve")
    return client.request(
      `/delivery/packages/${encodeURIComponent(args.packageId)}/approve`,
      {
        method: "POST",
        body: {
          packageDigest: args.packageDigest,
          reviewId: args.reviewId,
          ...(args.distributionConsent?{distributionConsent:args.distributionConsent}:{}),
          ...(args.syncConsent?{syncConsent:args.syncConsent}:{}),
          ...(args.fundConsent?{fundConsent:args.fundConsent}:{}),
        },
      },
    );
  if (name === "release_list") return client.request("/releases");
  if (name === "release_detail")
    return client.request(`/releases/${encodeURIComponent(args.releaseId)}`);
  if (name === "release_create")
    return client.request("/releases", {
      method: "POST",
      body: {
        approvalId: args.approvalId,
        triggerAfterSeconds: args.triggerAfterSeconds ?? 5,
        intervalSeconds: args.intervalSeconds ?? 15,
        runCount: args.runCount ?? 2,
      },
    });
  if(name==="release_cancel")return client.request(`/releases/${encodeURIComponent(args.releaseId)}/cancel`,{method:"POST",body:{packageDigest:args.packageDigest}});
  if (name === "release_rollback")
    return client.request(
      `/releases/${encodeURIComponent(args.releaseId)}/rollback`,
      {
        method: "POST",
        ...(args.requestId?{idempotencyKey:args.requestId}:{}),
        body: {
          targetReleaseId: args.targetReleaseId,
          ...(args.distributionRollback?{distributionRollback:args.distributionRollback}:{triggerAfterSeconds:args.triggerAfterSeconds??5,intervalSeconds:args.intervalSeconds??15}),
          reason: args.reason,
        },
      },
    );
  if (name === "release_monitor")
    return client.request("/monitoring/overview");
  if (name === "dapi_list") return client.request("/data-services/dapis");
  if (name === "xapi_list") return client.request("/data-services/xapis");
  if (name === "data_service_draft_request")
    return readServiceDraftRequest(client,args);
  if (name === "data_service_switch_request")
    return readServiceSwitchRequest(client,args);
  if (name === "dapi_create" || name === "xapi_create") {
    const type=name==="dapi_create"?"dapi":"xapi",{requestId,...body}=args;
    if(requestId!==undefined)serviceDraftRequestPath(type,requestId);
    return client.request("/data-services/"+type+"s",{method:"POST",body,...(requestId===undefined?{}:{idempotencyKey:requestId})});
  }
  if(name==="data_service_sources"||name==="data_service_task_evidence")
    return client.request(serviceSourceReadPath(name==="data_service_sources"?'sources':'task-evidence',args));
  if(["data_service_detail","data_service_history"].includes(name))return client.request(`/data-services/${typePath(args.type)}/${encodeURIComponent(args.serviceId)}${name==="data_service_history"?"/history":""}`);
  if(name==="data_service_new_version")return client.request(`/data-services/${typePath(args.type)}/${encodeURIComponent(args.serviceId)}/versions`,{method:"POST",body:args.input});
  if(name==="data_service_activate"){
    if(args.confirm!==true)throw new Error("必须先确认版本切换/回滚范围");
    if(typeof args.requestId!=="string"||!args.requestId||args.requestId.length>100)throw new Error("必须提供原版本切换requestId");
    return client.request(`/data-services/${typePath(args.type)}/${encodeURIComponent(args.serviceId)}/activate`,{method:"POST",idempotencyKey:args.requestId,body:{versionId:args.versionId,expectedPublishedVersionId:args.expectedPublishedVersionId,configHash:args.configHash}});
  }
  if (["data_service_test", "data_service_publish", "data_service_openapi", "data_service_recovery"].includes(name)) {
    if (args.preparation!==undefined || args.testId!==undefined) {
      if (!["data_service_test","data_service_publish"].includes(name)) throw Error("此读取不接受准备参数");
      return submitPreparedServiceAction(client,name==="data_service_test"?"test":"publish",args);
    }
    if(name==="data_service_publish"&&!/^[a-f0-9]{64}$/.test(args.configHash??""))throw new Error("发布必须携带审阅过的configHash");
    const action = { data_service_test: "test", data_service_publish: "publish", data_service_openapi: "openapi", data_service_recovery: "recovery" }[name],
      path = `/data-services/${typePath(args.type)}/${encodeURIComponent(args.serviceId)}/${action}`;
    return client.request(path, {
      ...(["openapi", "recovery"].includes(action)
        ? {}
        : {
            method: "POST",
            body:
              action === "test"
                ? { clientId: args.clientId, page: 1, pageSize: 20 }
                : args.configHash ? {configHash:args.configHash} : {},
          }),
    });
  }
  if (name === "data_service_calls")
    return client.request(
      `/data-services/calls${args.serviceId ? `?service_id=${encodeURIComponent(args.serviceId)}` : ""}`,
    );
  if (name === "service_application_list")
    return client.request("/data-services/applications");
  if (name === "service_invited_pages_grant") return readInvitedPagesGrant(client,args);
  if (name === "service_application_request")
    return client.request(serviceGrantRequestPath(args.requestId));
  if (name === "service_application_create") {
    const {requestId,...body}=args;
    if (requestId!==undefined||body.expectedVersionGrants!==undefined) serviceGrantRequestPath(requestId);
    return client.request("/data-services/applications", {method:"POST",body,...(requestId===undefined?{}:{idempotencyKey:requestId})});
  }
  if (name === "service_application_revoke")
    return revokeServiceApplication(client, args.applicationId);
  if (name === "data_service_invoke") {
    if (!process.env.SHUDUO_APP_TOKEN)
      throw new Error("MCP服务未配置SHUDUO_APP_TOKEN");
    const query = new URLSearchParams({
      page: String(args.page ?? 1),
      page_size: String(args.pageSize ?? 20),
      ...(args.clientId ? { client_id: args.clientId } : {}),
    });
    return client.request(
      `/open/${typePath(args.type)}/${encodeURIComponent(args.slug)}?${query}`,
      { authorization: `Bearer ${process.env.SHUDUO_APP_TOKEN}` },
    );
  }
  if (name === "source_list") return client.request("/sources");
  if (name === "source_create")
    return client.request("/sources", {
      method: "POST",
      body: { ...args, sourceType: "LOCAL_CSV" },
    });
  if (name === "source_server_mysql_create")
    return client.request("/sources", {
      method: "POST",
      body: { name: args.name, sourceType: "SERVER_MYSQL", tableName: args.tableName },
    });
  if (["source_test", "source_metadata_collect"].includes(name))
    return client.request(
      `/sources/${encodeURIComponent(args.sourceId)}/${name === "source_test" ? "test" : "metadata"}`,
      { method: "POST", body: {} },
    );
  if (name === "source_revision_create")
    return client.request(
      `/sources/${encodeURIComponent(args.sourceId)}/revisions`,
      { method: "POST", body: { fileName: args.fileName } },
    );
  if (name === "sync_run_request" || name === "sync_run_request_settle") {
    const settling = name === "sync_run_request_settle";
    const keys = ["taskId", "requestId", ...(settling ? ["runId", "receiptHash", "confirm"] : [])];
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).length !== keys.length || !keys.every(key => Object.hasOwn(args, key)))
      throw Error("原同步请求的参数不完整或含未知字段");
    const selected = { taskId: args.taskId, requestKey: args.requestId };
    if (!settling) return readSyncRunRequest(client, selected);
    if (args.confirm !== true) throw Error("请先核对原落地回执并明确确认");
    return settleSyncRunRequest(client, selected, { runId: args.runId, receiptHash: args.receiptHash });
  }
  if (name === 'sync_run_snapshot') return client.request(syncRunSnapshotPath(args));
  if (name === "sync_task_list") return client.request("/sync/tasks");
  if (name === "sync_recovery_preview" || name === "sync_recovery_save") {
    const {taskId,...body} = args;
    return client.request(`/sync/tasks/${encodeURIComponent(taskId)}/recovery`,
      name === "sync_recovery_save" ? {method:"POST",body} : undefined);
  }
  if (name === "sync_task_create") {const {requestId,...body}=args;if(body.changeConfig!==undefined){if(body.mode!=='INCREMENTAL_CHANGELOG')throw Error('变更配置仅供独立CSV变更模式');body.changeConfig=csvChangeConfig(body.changeConfig);}return client.request('/sync/tasks',{method:'POST',body,...(requestId===undefined?{}:{idempotencyKey:csvChangeRequestId(requestId)})});}
  if (name === "sync_task_run")return client.request(`/sync/tasks/${encodeURIComponent(args.taskId)}/run`,{method:'POST',body:{},...(args.requestId===undefined?{}:{idempotencyKey:csvChangeRequestId(args.requestId)})});
  if (name === "sync_target_rows")
    return client.request(
      `/sync/targets/${encodeURIComponent(args.targetTable)}/rows`,
    );
  if (name === "ingestion_plan_list") return client.request("/sync/agent/plans");
  if (name === "ingestion_plan_create")
    return client.request("/sync/agent/plans", {
      method: "POST",
      body: { message: args.message },
    });
  if (name === "ingestion_plan_apply")
    return client.request(
      `/sync/agent/plans/${encodeURIComponent(args.planId)}/apply`,
      { method: "POST", body: {} },
    );
  if (name === "stream_source_list") return client.request("/streams/sources");
  if (name === "stream_source_create")
    return client.request("/streams/sources", {
      method: "POST",
      body: { ...args, adapter: "local-event-log-v1" },
    });
  if (name === "stream_source_revision")
    return client.request(
      `/streams/sources/${encodeURIComponent(args.sourceId)}/revisions`,
      { method: "POST", body: { fileName: args.fileName } },
    );
  if (name === "stream_job_list") return client.request("/streams/jobs");
  if (name === "stream_job_create")
    return client.request("/streams/jobs", { method: "POST", body: args });
  if (["stream_job_start", "stream_job_stop"].includes(name))
    return client.request(
      `/streams/jobs/${encodeURIComponent(args.jobId)}/${name === "stream_job_start" ? "start" : "stop"}`,
      { method: "POST", body: {} },
    );
  if (name === "stream_job_recover") {
    if ((args.sourceRevisionId===undefined)===(args.liveSourceRunId===undefined))
      throw new Error("须选择单一日志版本或原持续窗口运行");
    return client.request(
      `/streams/jobs/${encodeURIComponent(args.jobId)}/recover`,
      {
        method: "POST",
        body: args.liveSourceRunId===undefined ? {sourceRevisionId:args.sourceRevisionId} : {liveSourceRunId:args.liveSourceRunId},
      },
    );
  }
  if (["stream_job_state", "stream_job_checkpoints"].includes(name))
    return client.request(
      `/streams/jobs/${encodeURIComponent(args.jobId)}/${name === "stream_job_state" ? "state" : "checkpoints"}`,
    );
  if (name === "stream_monitor") return client.request("/streams/monitor");
  if (name === "realtime_plan_list")
    return client.request("/streams/agent/plans");
  if (name === "realtime_plan_create")
    return client.request("/streams/agent/plans", {
      method: "POST",
      body: { message: args.message },
    });
  if (name === "realtime_plan_apply")
    return client.request(
      `/streams/agent/plans/${encodeURIComponent(args.planId)}/apply`,
      { method: "POST", body: {} },
    );
  if (name === "asset_list") {
    const query = new URLSearchParams({
      ...(args.query ? { q: args.query } : {}),
      ...(args.kind ? { kind: args.kind } : {}),
    });
    return client.request(`/assets${query.size ? `?${query}` : ""}`);
  }
  if (name === "asset_quality_receipt") return readFrozenAssetQuality(client, {assetId:args.assetId});
  if (["asset_detail", "asset_lineage", "asset_impact"].includes(name)) {
    const action = {
      asset_detail: undefined,
      asset_lineage: "lineage",
      asset_impact: "impact",
    }[name];
    return client.request(assetResourcePath(args.assetId, action));
  }
  if(name==='asset_annotation_submit')return submitAssetAnnotation(client,args.assetId,args.request);
  if(name==='asset_annotation_request')return readAssetAnnotationRequest(client,args.assetId,args.requestId);
  if (name === "asset_annotate") {
    const { assetId, ...body } = args;
    return client.request(assetResourcePath(assetId, "annotation"), {
      method: "POST",
      body,
    });
  }
  if (name === "metric_list") return client.request("/metrics");
  if (name === "metric_create")
    return client.request("/metrics", { method: "POST", body: args });
  if (name === "metric_run")
    return client.request(`/metrics/${encodeURIComponent(args.metricId)}/run`, {
      method: "POST",
      body: {},
    });
  if (name === "standard_list") return client.request("/standards");
  if (name === "standard_create")
    return client.request("/standards", { method: "POST", body: args });
  if (name === "standard_check")
    return client.request(
      `/standards/${encodeURIComponent(args.standardId)}/check`,
      { method: "POST", body: {} },
    );
  if (name === "asset_agent_list") return client.request("/assets/agent/tasks");
  if (name === "asset_agent_request") return client.request(assetAgentRequestPath(args.requestId));
  if (name === "asset_agent_create") {
    if (args.requestId !== undefined) assetAgentRequestPath(args.requestId);
    return client.request("/assets/agent/tasks", {
      method: "POST",
      body: { message: args.message },
      ...(args.requestId && { idempotencyKey: args.requestId }),
    });
  }
  if(name==='service_contract_gates')return client.request(`/data-services/${encodeURIComponent(args.serviceId)}/contract-gates${args.versionId?'?version_id='+encodeURIComponent(args.versionId):''}`);
  if(name==='service_contract_gate_bind'||name==='service_contract_gate_version')return submitServiceGateWrite(client,args);
  if(name==='service_contract_gate_request')return lookupServiceGateWrite(client,args);
  if (name === "contract_list") return client.request("/contracts");
  if (name === "contract_detail")
    return client.request(
      `/contracts/${encodeURIComponent(args.contractId)}`,
    );
  if (name === "contract_create")
    return client.request("/contracts", { method: "POST", body: args });
  if (name === "contract_assess") {
    const { contractId, ...body } = args;
    return client.request(
      `/contracts/${encodeURIComponent(contractId)}/assess`,
      { method: "POST", body },
    );
  }
  if (name === "contract_version") {
    const { contractId, ...body } = args;
    return client.request(
      `/contracts/${encodeURIComponent(contractId)}/versions`,
      { method: "POST", body },
    );
  }
  if (name === "contract_check")
    return client.request(
      `/contracts/${encodeURIComponent(args.contractId)}/check`,
      { method: "POST", body: {} },
    );
  if (name === "quality_overview") return client.request("/quality/overview");
  if (name === "quality_rule_list") return client.request("/quality/rules");
  if (name === "quality_rule_create")
    return client.request("/quality/rules", { method: "POST", body: args });
  if(name==='quality_rule_version_request')return readQualityVersionRequest(client,args);
  if (name === "quality_rule_version") {
    const { ruleId, requestId, ...body } = args;
    if(requestId!==undefined)qualityVersionRequestPath(ruleId,requestId);
    return client.request(
      `/quality/rules/${encodeURIComponent(ruleId)}/versions`,
      { method: "POST", body,...(requestId!==undefined?{idempotencyKey:requestId}:{}) },
    );
  }
  if(name==='quality_archive_inputs')return client.request(qualityArchiveInputsPath(args.ruleId));
  if(name==='quality_run_request')return client.request(qualityRunRequestPath(args.ruleId,args.requestId));
  if (name === "quality_rule_run") {const {ruleId,requestId,...input}=args;if(requestId!==undefined)qualityRunRequestPath(ruleId,requestId);return client.request(`/quality/rules/${encodeURIComponent(ruleId)}/run`,{method:'POST',body:qualityRunBody(input),...(requestId===undefined?{}:{idempotencyKey:requestId})});}
  if (name === "quality_plan_list")
    return client.request("/quality/agent/plans");
  if (name === "quality_plan_create")
    return client.request("/quality/agent/plans", {
      method: "POST",
      body: { message: args.message },
    });
  if (name === "quality_plan_apply")
    return client.request(
      `/quality/agent/plans/${encodeURIComponent(args.planId)}/apply`,
      { method: "POST", body: {} },
    );
  if (name === "security_overview") return client.request("/security/overview");
  if (name === "security_persona_list") return client.request("/security/personas");
  if (name === "security_policy_list") return client.request("/security/policies");
  if (name === "security_policy_create")
    return client.request("/security/policies", { method: "POST", body: args });
  if (name === "security_policy_version") {
    const { policyId, ...body } = args;
    return client.request(
      `/security/policies/${encodeURIComponent(policyId)}/versions`,
      { method: "POST", body },
    );
  }
  if (name === "security_query")
    return client.request(`/security/query/${encodeURIComponent(args.assetId)}`, {
      method: "POST",
      body: {},
      actorId: args.actorId,
    });
  if (name === "security_export_csv") return exportSecureQueryCsv(client,args);
  if (name === "member_security_scope") return client.request("/security/member/scope");
  if (name === "member_security_query") return client.request("/security/member/query",{method:"POST",body:{}});
  if (name === "member_security_export") {
    const scope=await client.request("/security/member/scope");
    return exportMemberSecurityCsv(client,{actorId:scope.actorId,assetId:scope.assetId,previewAuditId:args.previewAuditId});
  }
  if (name === "security_request_list") return client.request("/security/requests");
  if (name === "security_request_create") {
    const { actorId, ...body } = args;
    return client.request("/security/requests", {
      method: "POST",
      body,
      actorId,
    });
  }
  if (name === "security_request_review") {
    const { actorId, requestId, ...body } = args;
    return client.request(
      `/security/requests/${encodeURIComponent(requestId)}/review`,
      { method: "POST", body, actorId },
    );
  }
  if (name === "security_audit_list") return client.request("/security/audits");
  if (name === "security_plan_list") return client.request("/security/agent/plans");
  if (name === "security_plan_create")
    return client.request("/security/agent/plans", {
      method: "POST",
      body: { message: args.message },
    });
  if (name === "security_plan_apply")
    return client.request(
      `/security/agent/plans/${encodeURIComponent(args.planId)}/apply`,
      { method: "POST", body: {} },
    );
  if (name === "fund_preparation_submit") {
    const { requestId, ...input } = args;
    return submitFundPreparation(client, input, requestId);
  }
  if (name === "fund_preparation_read") return readFundPreparation(client, args.requestId);
  if (name === "fund_execution_preflight") return readFundExecutionPreflight(client, args);
  if (name === "fund_preparation_execute") return executeFundPreparation(client, args);
  if(name==='report_published_create')return submitPublishedReport(client,args);
  if(name==='report_published_request')return lookupPublishedReport(client,args);
  if(name==='report_published_result')return readPublishedReportResult(client,args);
  if(name==='report_published_lineage')return readPublishedReportEvidence(client,args);
  if(name==='report_customer_asset_analysis')return readCustomerAssetAnalysis(client,args);
  if(name==='report_published_development')return readPublishedReportDevelopment(client,args);
  if(name==='report_published_consumption')return readPublishedReportConsumption(client,args);
  if (name === 'report_published_quality') return readFundReportQuality(client, args);
  if (name === 'report_wealth_consumption') return readWealthConsumption(client, args);
  if (name === 'report_published_quality_run') return runFundReportQuality(client, args);
  if(name==='report_published_resume')return resumePublishedReport(client,args);
  if (name === "report_overview") return client.request("/reports/overview");
  if (name === "report_dataset_list") return client.request("/reports/datasets");
  if (name === "report_dataset_create")
    return client.request("/reports/datasets", { method: "POST", body: args });
  if (name === "report_dataset_refresh")
    return client.request(
      `/reports/datasets/${encodeURIComponent(args.datasetId)}/refresh`,
      { method: "POST", body: {} },
    );
  if (name === "report_list") return client.request("/reports");
  if (name === "report_create")
    return client.request("/reports", { method: "POST", body: args });
  if (name === "report_version") {
    const { reportId, ...body } = args;
    return client.request(`/reports/${encodeURIComponent(reportId)}/versions`, {
      method: "POST",
      body,
    });
  }
  if (name === "report_run")
    return client.request(`/reports/${encodeURIComponent(args.reportId)}/run`, {
      method: "POST",
      body: {},
    });
  if(name==='report_provenance')return readReportProvenance(client,args);
  if(name==='report_batch_summary')return readPrivateBatchSummary(client,{source:args.source});
  if(name==='report_batch_customer_csv') return readPrivateBatchCustomerCsv(client,args);
  if(name==='report_batch_customer_analysis'){
    const summary=await readPrivateBatchSummary(client,{source:args.source});
    return readPrivateBatchCustomerAnalysis(client,summary);
  }
  if(name==='report_batch_archive')return readBatchArchive(client,{requestId:args.requestId});
  if (name === "report_export") {
    const path = `/reports/${encodeURIComponent(args.reportId)}/export`;
    return client.request(args.runId === undefined ? path : `${path}?run_id=${encodeURIComponent(args.runId)}`);
  }
  if (name === "report_plan_list") return client.request('/reports/agent/plans'+(args.sourceBatchId?'?source_batch_id='+encodeURIComponent(args.sourceBatchId):''));
  if(name==='report_plan_clarification')return client.request('/reports/agent/plans/'+encodeURIComponent(args.id)+'/clarification');
  if(name==='report_plan_clarify')return client.request('/reports/agent/plans/'+encodeURIComponent(args.id)+'/clarify',{method:'POST',body:{evidenceDigest:args.evidenceDigest,answer:args.answer},idempotencyKey:args.requestId});
  if(name==='report_plan_resume')return client.request('/reports/agent/plans/'+encodeURIComponent(args.id)+'/resume',{method:'POST',body:{}});
  if(name==='report_plan_request')return client.request('/reports/agent/requests/'+encodeURIComponent(args.requestId));
  if (name === "report_plan_create")
    return client.request("/reports/agent/plans", {
      method: "POST",
      body: { message: args.message,...(args.source===undefined?{}:{source:args.source}) },
      ...(args.requestId?{idempotencyKey:args.requestId}:{}),
    });
  if (name === "report_plan_apply")
    return client.request(
      `/reports/agent/plans/${encodeURIComponent(args.planId)}/apply`,
      { method: "POST", body: args.proposalHash===undefined?{}:{proposalHash:args.proposalHash} },
    );
  if (name === "ops_overview") return client.request("/operations/overview");
  if (name === "ops_refresh")
    return client.request("/operations/refresh", { method: "POST", body: {} });
  if (name === "ops_incident_list")
    return client.request("/operations/incidents");
  if (name === "ops_incident_detail")
    return client.request(
      `/operations/incidents/${encodeURIComponent(args.incidentId)}`,
    );
  if (name === "ops_incident_acknowledge") {
    const { incidentId, ...body } = args;
    return client.request(
      `/operations/incidents/${encodeURIComponent(incidentId)}/acknowledge`,
      { method: "POST", body },
    );
  }
  if (name === "ops_incident_resolve") {
    const { incidentId, ...body } = args;
    return client.request(
      `/operations/incidents/${encodeURIComponent(incidentId)}/resolve`,
      { method: "POST", body },
    );
  }
  if (name === "ops_diagnosis_list")
    return client.request("/operations/agent/diagnoses");
  if (name === "ops_diagnosis_create")
    return client.request("/operations/agent/diagnoses", {
      method: "POST",
      body: { message: args.message },
    });
  if (name === "full_lifecycle_evaluation_latest")
    return client.request("/evaluations/full-lifecycle/latest");
  throw new Error(`未知V2 MCP工具：${name}`);
}
const response = (id, result) => JSON.stringify({ jsonrpc: "2.0", id, result });
const errorResponse = (id, code, message, data) =>
  JSON.stringify({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
export async function handleV2Mcp(message, options = {}) {
  if (message.method === "initialize")
    return response(message.id, {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "shuduo-v2-mcp", version: "0.1.0" },
    });
  if (message.method === "notifications/initialized") return undefined;
  if (message.method === "tools/list") return response(message.id, { tools });
  if (message.method === "tools/call") {
    try {
      const result = await callTool(
        message.params?.name,
        message.params?.arguments,
        options.client ?? defaultClient,
      );
      return response(message.id, {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
        ...(message.params?.name==='asset_annotation_submit'&&result?.protocol==='shuduo-asset-annotation-result/v2'&&result.receipt.outcome==='REJECTED'?{isError:true}:{}),
      });
    } catch (error) {
      return errorResponse(message.id, -32000, error.message, {
        status: error.status,
        code: error.code,
      });
    }
  }
  return errorResponse(message.id, -32601, `不支持的方法：${message.method}`);
}

if (process.argv[1] && process.argv[1].endsWith("shuduo-mcp.mjs")) {
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    try {
      const output = await handleV2Mcp(JSON.parse(line));
      if (output) process.stdout.write(output + "\n");
    } catch (error) {
      process.stdout.write(errorResponse(null, -32700, error.message) + "\n");
    }
  }
}
