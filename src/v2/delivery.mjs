import {outputContractForContext,verifyOutputRows} from './output-contracts.mjs';
import {registeredDeliveryCalendar,validateRegisteredDeliveryCalendar} from './trading-calendar.mjs';
import {distributionDeliveryBinding,createDistributionTestSql,validateDistributionDelivery} from './distribution-delivery.mjs';
import { isFundContext, fundRehearsalAt } from "./fund-contexts.mjs";
import { createFundTestSql, fundAgentAttributionKind, fundAgentDeliveryAttribution, fundDeliveryBinding, fundDevelopmentBinding, fundValidationMatches, validateFundDelivery, verifiedFundRun } from "./fund-delivery.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { resolve, join } from "node:path";
import { getContext, otherHoldingsScope, validationContractId, validationFamilyForContext } from "./context.mjs";
import { validationWithoutRawComparisons } from "./validation-details.mjs";
import {checkedAssistedDevelopmentReference} from './assisted-development-reference.mjs';
import {frozenSqlRequirements,holdingsSqlGenerationForRevision,sqlRequirementBinding,validateFrozenSqlRequirements} from './sql-requirements.mjs';
import {verifiedHoldingsSqlGeneration} from './holdings-sql-stages.mjs';
import { assertSyncSqlOutputSchema, syncSqlContractId, syncSqlContextId, syncSqlDeliverySource, syncSqlRowsMatch, validateSyncSqlDeliveryContext } from "./sync-sql-input.mjs";
import { checkedDeliveryDerivation } from "./agent-context-derivation.mjs";
import {deliverySourceExecutionIssue,supportedDeliverySparkVersion} from './delivery-source-evidence.mjs';

import { deliveryFiles } from "./delivery-file-bytes.mjs";
export { deliveryFiles };
export const deliveryFormat = "shuduo-delivery/v1";
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// Worker receipts historically omit contractId. When present it must match;
// the independently selected family still requires its exact five cases.
export function validationMatchesFamily(validation, family, { requireContract = false } = {}) {
  const ids = family?.contextIds, checks = validation?.regressions;
  return Boolean(family && Array.isArray(ids) && ids.length === 5 && new Set(ids).size === 5 && validation?.passed === true &&
    (requireContract ? validation.contractId === family.id : validation.contractId === undefined || validation.contractId === family.id) &&
    Array.isArray(checks) && checks.length === ids.length && new Set(checks.map(check => check?.contextId)).size === ids.length &&
    ids.every(id => checks.some(check => check?.contextId === id && check.passed === true)));
}
const fail = (message) => Object.assign(new Error(message), { status: 422 });
const canonical = (value) =>
  JSON.stringify(
    value && typeof value === "object"
      ? Array.isArray(value)
        ? value.map((v) => JSON.parse(canonical(v)))
        : Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, JSON.parse(canonical(value[k]))]),
          )
      : value,
  );
const encoded = (value) => JSON.stringify(value, null, 2) + "\n";
const same = (a, b) => canonical(a) === canonical(b);
const keysExactly = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  same(Object.keys(value).sort(), [...keys].sort());
export const computeManifestDigest = (manifest) => sha256(canonical(manifest));
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";

export function createTestSql(expected, contextId) {
  if(contextId!==undefined&&!getContext(contextId))throw fail("测试SQL上下文未登记");
  if (isFundContext(contextId)) return createFundTestSql(expected, contextId);
  if(outputContractForContext(contextId))return createDistributionTestSql(expected,contextId);
  const fields = [
    "holding_market_value",
    "available_cash",
    "total_assets",
    "security_count",
  ];
  const checks = expected.map((row) => {
    const matches = fields.map((field) => {
      if (!/^-?\d+(\.\d+)?$/.test(String(row[field])))
        throw fail("预期金额/数量不是有效数值");
      return (
        "CAST(" +
        field +
        " AS DECIMAL(38,2)) = CAST(" +
        literal(row[field]) +
        " AS DECIMAL(38,2))"
      );
    });
    return (
      "SUM(CASE WHEN client_id = " +
      literal(row.client_id) +
      " AND " +
      matches.join(" AND ") +
      " THEN 1 ELSE 0 END) = 1"
    );
  });
  return (
    "-- Generated from independent synthetic assertions, not from model output.\nSELECT CASE WHEN COUNT(*) = " +
    expected.length +
    " AND COUNT(DISTINCT client_id) = " +
    expected.length +
    "\n  AND " +
    checks.join("\n  AND ") +
    "\nTHEN true ELSE false END AS passed\nFROM __shuduo_result\n"
  );
}

export function createDeliveryPackage({
  run,
  revision,
  agent,
  name,
  developmentReference,
  manualAuthor = false,
  syncContext,
  calendarSelection,
  invitedRegisteredCalendar = false,
}) {
  const syncInput = agent?.syncInput || revision?.syncInput || run?.syncInput
    ? syncSqlDeliverySource({ agent, run, revision }) : undefined;
  if (syncInput) {
    validateSyncSqlDeliveryContext(syncInput, syncContext);
    if (run.validation?.selectedPassed !== true || !syncSqlRowsMatch(run.rows, syncContext))
      throw fail("源 Spark 运行与冻结持仓的独立断言不一致");
    assertSyncSqlOutputSchema(run.columns);
  } else if (syncContext !== undefined) throw fail("没有原同步批次可供交付");
  const distribution=outputContractForContext(revision?.contextId);
  const fund = isFundContext(revision?.contextId);
  if(distribution&&(run?.isolation==="FUNCTION_PROCESS"||run?.mainSqlExecuted!==true||run?.testDouble===true||!verifyOutputRows(run?.rows,getContext(revision.contextId))))throw fail("分布交付须来自本机真实Spark及独立复合键核验，尚未开放云端");
  const reference=developmentReference===undefined?undefined:checkedAssistedDevelopmentReference(developmentReference);
  const authored=revision?.source==='MANUAL'&&revision.manualProvenance?.kind==='ENGINEER_EDIT'&&revision.manualProvenance.actorId===revision.author&&revision.manualProvenance.agentIndependentE2E===false;
  const remoteExecution = run?.isolation === "FUNCTION_PROCESS";
  const fundDevelopment = fund && remoteExecution && agent?.fundPreparation
    ? fundDevelopmentBinding({agent,run,revision}) : undefined;
  const fundAgent = fundDevelopment?.attribution ?? (fund && (agent?.fundPreparation || revision?.fundPreparation || run?.fundPreparation)
    ? fundAgentDeliveryAttribution({ agent, run, revision }) : undefined);
  if (fund && (!fundAgent && (!authored || revision.manualProvenance.originAgentTaskId !== undefined) || (!fundDevelopment && !verifiedFundRun(run, revision.contextId)) ||
      run.contextId !== revision.contextId || !Number.isFinite(Date.parse(run.finishedAt))))
    throw fail("基金交付须来自原作者的本机真实 Spark 运行与独立组合断言");
  if(manualAuthor&&!authored)throw Object.assign(new Error('独立手工文件必须属于原作者和保存版本'),{status:409});
  if(reference&&manualAuthor&&(reference.kind!=='MANUAL_SUCCESS_REFERENCE'||reference.sourceRunId!==run?.id||reference.sourceRevisionId!==revision.id||reference.sourceRevisionHash!==revision.hash))throw Object.assign(new Error('手工文件与成功来源引用不一致'),{status:409});
  if(reference&&!manualAuthor&&(revision?.sourceAttribution?.kind!=='ENGINEER_ASSISTED'||revision.sourceKind!=='MANUAL'||revision.agentIndependentE2E!==false||
    (reference.kind==='ASSISTED_CONTINUATION'?revision.sourceAttribution.parentRunId:revision.sourceAttribution.sourceRunId)!==reference.sourceRunId))throw Object.assign(new Error('开发依据与人工辅助版本不一致'),{status:409});
  const registeredFamily = validationFamilyForContext(revision?.contextId);
  const family = syncInput ? { ...registeredFamily, id: syncSqlContractId } : registeredFamily;
  if (syncInput && (name === undefined || name === "客户资产 T+1" || name === "客户资产 T+1 · Agent交付准备"))
    name = syncContext.name;
  if (name === undefined || (distribution&&["客户资产 T+1","客户资产 T+1 · Agent交付准备"].includes(name)) || (family?.id !== validationContractId && name === "客户资产 T+1"))
    name = fund ? family.name : distribution ? distribution.name+" · T+1交付" : family?.id === validationContractId ? "客户资产 T+1" : "股票持仓＋可用现金 T+1（非客户全资产）";
  if (
    ![run?.id, run?.projectId, revision?.id, revision?.projectId].every(
      (value) =>
        typeof value === "string" && value.length > 0 && value.length <= 100,
    )
  )
    throw Object.assign(new Error("缺少有效的源运行、项目或代码版本标识"), {
      status: 409,
    });
  const executionIssue=run&&deliverySourceExecutionIssue(run);
  if(executionIssue)throw Object.assign(new Error(executionIssue.message),{status:409,code:executionIssue.code});
  if (
    !run ||
    !revision ||
    run.projectId !== revision.projectId ||
    run.revisionId !== revision.id ||
    run.status !== "SUCCEEDED" ||
    run.engine !== "Apache Spark" ||
    !supportedDeliverySparkVersion(run.engineVersion) ||
    (remoteExecution && !supportedDeliverySparkVersion(run.engineVersion,true)) ||
    !family || !run.validation?.passed ||
    run.validation.contractId !== family.id ||
    (run.contextId !== undefined && run.contextId !== revision.contextId) ||
    (run.validationContractId !== undefined && run.validationContractId !== family.id) ||
    run.revisionHash !== revision.hash ||
    sha256(revision.sql) !== revision.hash
  )
    throw Object.assign(
      new Error(
        "只能从当前验证范围通过、代码哈希一致的真实 Spark 运行生成交付包",
      ),
      { status: 409 },
    );
  if (
    !fund && !validationMatchesFamily(run.validation, family, { requireContract: true })
  )
    throw Object.assign(new Error("缺少五场景验证证据，请先重新运行 SQL"), {
      status: 409,
    });
  if (typeof name !== "string" || !name.trim() || name.length > 80)
    throw fail("任务名称需为1–80个字符");
  const context = syncContext ?? getContext(revision.contextId);
  if (!context) throw fail("输入上下文不存在");
  const requirements=frozenSqlRequirements({agent: syncInput?.developmentMode === "MANUAL" ? undefined : agent,run,revision});
  const holdingsCompilation=holdingsSqlGenerationForRevision(agent,revision);
  if(distribution&&revision.source==='LIVE_MODEL'&&!requirements)throw fail("分布Agent交付缺少当前版本的冻结需求依据");
  if (calendarSelection !== undefined && remoteExecution &&
      (!invitedRegisteredCalendar || !agent || fund || distribution || manualAuthor || reference || syncInput))
    throw fail('此远程来源不支持登记交易日历');
  const calendar = calendarSelection===undefined ? {
    schema: "shuduo-calendar/v1",
    kind: "SYNTHETIC_DEMO",
    timezone: "Asia/Shanghai",
    range: { start: "2026-09-10", end: "2026-09-14" },
    tradingDays: ["2026-09-10", "2026-09-11", "2026-09-14"],
    notice: "仅验证样例 T+1 关系，不是交易所官方日历；范围外拒绝推断。",
  } : registeredDeliveryCalendar(calendarSelection);
  const nodes = [
    { id: "execute", kind: "spark_sql", file: "main.sql", dependsOn: [] },
    {
      id: "validate",
      kind: "sql_assertions",
      file: "tests.sql",
      dependsOn: ["execute"],
    },
    { id: "evidence", kind: "record_evidence", dependsOn: ["validate"] },
  ];
  const schedule = {
    schema: "shuduo-schedule/v1",
    timezone: "Asia/Shanghai",
    at: "09:00:00",
    calendar: "calendar.json",
    businessDate: { rule: "previous_trading_day" },
    concurrency: 1,
    retries: 0,
    nodes,
  };
  const deployment = {
    schema: "shuduo-deployment/v1",
    adapter: remoteExecution ? "remote-spark-worker-v1" : "local-spark-v1",
    environment: remoteExecution
      ? "cloud-isolated-rehearsal"
      : "local-rehearsal",
    runtime: {
      engine: "Apache Spark",
      version: run.engineVersion,
      timeoutSeconds: 90,
      parallelism: 1,
      driverMemoryMiB: remoteExecution ? 2048 : 768,
    },
    entrypoint: "main.sql",
    tests: "tests.sql",
    schedule: "schedule.json",
    inputs: "fixtures.json",
    secretReferences: [],
    published: false,
    notice: remoteExecution
      ? "隔离Worker文件演练；仍未发布上线，必须保留Worker运行与断言证据。"
      : "本机文件演练；未创建云资源，未发布上线，不代表OS级沙箱。",
  };
  const files = {
    "main.sql": revision.sql,
    "tests.sql": createTestSql(context.expected,context.id),
    "schedule.json": encoded(schedule),
    "deployment.json": encoded(deployment),
    "calendar.json": encoded(calendar),
    "fixtures.json": encoded({
      context,
      validationContexts: family.contextIds.map(getContext),
      ...(distribution?{outputContract:distribution}:{}),
    }),
    "validation.json": encoded({
      sourceRunId: run.id,
      revisionHash: revision.hash,
      engine: run.engine,
      engineVersion: run.engineVersion,
      isolation: run.isolation ?? "LOCAL_PROCESS",
      report: validationWithoutRawComparisons(run.validation),
      ...(fund ? { inputEvidence: run.inputEvidence } : {}),
      ...(requirements?{requirements}:{}),
    }),
    "README.md":
      `# ${remoteExecution ? "隔离Worker" : "本机"}交付包\n\n包含 SQL、${fund ? "测试 SQL" : "实际执行的测试 SQL"}、调度、部署和样例交易日历。\n适配器 ${deployment.adapter}，Spark ${run.engineVersion}；当前只是演练，尚未发布或适配 DataWorks/EMR。\n演练时间：${fundRehearsalAt(context.id) ?? "2026-09-11T09:00:00+08:00"}，对应业务日${fund ? context.businessDate : "2026-09-10"}。\n散列只能校验与指定摘要一致，不构成生产审批或发布签名。\n`,
  };
  const manifest = {
    format: deliveryFormat,
    name: name.trim(),
    source: {
      runId: run.id,
      revisionId: revision.id,
      projectId: run.projectId,
      sqlHash: revision.hash,
      contextId: context.id,
      validationContractId: family.id,
      ...(agent?.derivedFrom && revision.source==="LIVE_MODEL" && !revision.sourceAttribution && !fundAgent
        ? {derivation:checkedDeliveryDerivation(agent.derivedFrom,context.id)} : {}),
      ...(syncInput ? { syncInput } : {}),
      ...(fundDevelopment ? { fundDevelopment: fundDevelopment.evidence } : {}),
      ...(fund ? { fundLookthrough: fundDeliveryBinding(context.id) } : {}),
      ...(distribution?{outputContract:distributionDeliveryBinding(context.id)}:{}),
      ...(requirements?{requirement:sqlRequirementBinding(requirements)}:{}),
      ...(holdingsCompilation ? {holdingsCompilation} : {}),
      ...(fundAgent ? { attribution: fundAgent } : {}),
      ...(revision.sourceAttribution?.kind==='ENGINEER_ASSISTED'?{attribution:{kind:'ENGINEER_ASSISTED',originAgentTaskId:revision.sourceAttribution.originAgentTaskId,
        actorId:revision.sourceAttribution.actorId,agentIndependentE2E:false,...(reference?{developmentReference:reference}:{})}}:{}),
      ...(!manualAuthor&&revision.source === "MANUAL" && revision.manualProvenance?.originAgentTaskId ? {attribution: {
        kind: "ENGINEER_ASSISTED", originAgentTaskId: revision.manualProvenance.originAgentTaskId,
        actorId: revision.manualProvenance.actorId, agentIndependentE2E: false,
      }} : {}),
      ...(authored&&(manualAuthor||!revision.manualProvenance.originAgentTaskId)?{attribution:{kind:'ENGINEER_AUTHORED',actorId:revision.author,agentIndependentE2E:false,...(reference?{developmentReference:reference}:{})}}:{}),
    },
    files: Object.fromEntries(
      deliveryFiles.map((file) => [
        file,
        { sha256: sha256(files[file]), bytes: Buffer.byteLength(files[file]) },
      ]),
    ),
    releaseState: "NOT_PUBLISHED",
    // Keep the digest stable for deliveries bound to a frozen source.
    createdAt: fund || syncInput ? new Date(run.finishedAt).toISOString() : new Date().toISOString(),
  };
  return { manifest, files, digest: computeManifestDigest(manifest) };
}

function jsonFile(bundle, name) {
  try {
    return JSON.parse(bundle.files[name]);
  } catch {
    throw fail(name + " 不是有效 JSON");
  }
}
export function validateDeliveryPackage(bundle, expectedDigest) {
  if (
    !bundle ||
    bundle.manifest?.format !== deliveryFormat ||
    typeof bundle.files !== "object" ||
    !bundle.files
  )
    throw fail("交付包格式不支持");
  if (!/^[a-f0-9]{64}$/.test(expectedDigest ?? ""))
    throw fail("必须提供从可信项目记录取得的交付包摘要");
  if (
    bundle.digest !== expectedDigest ||
    computeManifestDigest(bundle.manifest) !== expectedDigest
  )
    throw fail("交付包摘要不一致，文件或清单已变更");
  if (
    !same(Object.keys(bundle.files).sort(), [...deliveryFiles].sort()) ||
    !same(
      Object.keys(bundle.manifest.files ?? {}).sort(),
      [...deliveryFiles].sort(),
    )
  )
    throw fail("交付包缺少文件或包含不允许的路径");
  let total = 0;
  for (const name of deliveryFiles) {
    const content = bundle.files[name],
      entry = bundle.manifest.files[name];
    if (
      typeof content !== "string" ||
      Buffer.byteLength(content) > 250000 ||
      entry.bytes !== Buffer.byteLength(content) ||
      entry.sha256 !== sha256(content)
    )
      throw fail(name + " 内容或校验值不一致");
    total += Buffer.byteLength(content);
  }
  if (total > 750000) throw fail("交付包超过本机演练大小限制");
  const source = bundle.manifest.source;
  const registeredFamily = validationFamilyForContext(source?.contextId);
  const syncInput = source?.syncInput;
  const family = syncInput ? { ...registeredFamily, id: syncSqlContractId } : registeredFamily;
  const fund = isFundContext(source?.contextId);
  if (
    !keysExactly(bundle.manifest, [
      "format",
      "name",
      "source",
      "files",
      "releaseState",
      "createdAt",
    ]) ||
    !keysExactly(source, [
      "runId",
      "revisionId",
      "projectId",
      "sqlHash",
      "contextId",
      "validationContractId",
      ...(source?.derivation === undefined ? [] : ["derivation"]),
      ...(source?.attribution === undefined ? [] : ["attribution"]),
      ...(source?.requirement === undefined ? [] : ["requirement"]),
      ...(source?.holdingsCompilation === undefined ? [] : ["holdingsCompilation"]),
      ...(source?.outputContract === undefined ? [] : ["outputContract"]),
      ...(source?.fundDevelopment === undefined ? [] : ["fundDevelopment"]),
      ...(source?.fundLookthrough === undefined ? [] : ["fundLookthrough"]),
      ...(source?.fundSignedExecution === undefined ? [] : ["fundSignedExecution"]),
      ...(syncInput === undefined ? [] : ["syncInput"]),
    ])
  )
    throw fail("交付清单包含未定义字段");
  const fundAgent = source.attribution?.kind === fundAgentAttributionKind;
  if (source.attribution !== undefined && (!keysExactly(source.attribution, ["kind", ...(source.attribution?.kind==='ENGINEER_AUTHORED'?[]:['originAgentTaskId']), "actorId", "agentIndependentE2E",
        ...(fundAgent ? ["modelMode", "preparation", ...(source.attribution.compilation === undefined ? [] : ["compilation"])]
          : source.attribution?.developmentReference === undefined ? [] : ["developmentReference"])]) ||
      !['ENGINEER_ASSISTED','ENGINEER_AUTHORED',fundAgentAttributionKind].includes(source.attribution.kind) || source.attribution.agentIndependentE2E !== false ||
      source.attribution.kind!=='ENGINEER_AUTHORED'&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(source.attribution.originAgentTaskId ?? "") ||
      fundAgent && (!fund || !["LIVE_MODEL", "SYNTHETIC_MODEL"].includes(source.attribution.modelMode)) ||
      typeof source.attribution.actorId !== "string" || !source.attribution.actorId || source.attribution.actorId.length > 100))
    throw fail("人工交付归因不完整");
  if(source.attribution?.developmentReference!==undefined)checkedAssistedDevelopmentReference(source.attribution.developmentReference);
  if (source.derivation!==undefined) {
    if (source.attribution!==undefined) throw fail("派生交付不能混用人工来源");
    checkedDeliveryDerivation(source.derivation,source.contextId);
  }
  if (
    !source ||
    source.sqlHash !== sha256(bundle.files["main.sql"]) ||
    !family || source.validationContractId !== family.id ||
    bundle.manifest.releaseState !== "NOT_PUBLISHED"
  )
    throw fail("源代码或验证契约已过期，需要重新生成交付包");
  const schedule = jsonFile(bundle, "schedule.json"),
    deployment = jsonFile(bundle, "deployment.json");
  const calendar = jsonFile(bundle, "calendar.json"),
    fixtures = jsonFile(bundle, "fixtures.json"),
    proof = jsonFile(bundle, "validation.json"),
    localTarget =
      deployment.adapter === "local-spark-v1" &&
      deployment.environment === "local-rehearsal" &&
      deployment.runtime?.driverMemoryMiB === 768,
    remoteTarget =
      deployment.adapter === "remote-spark-worker-v1" &&
      deployment.environment === "cloud-isolated-rehearsal" &&
      deployment.runtime?.driverMemoryMiB === 2048;
  if (
    !keysExactly(schedule, [
      "schema",
      "timezone",
      "at",
      "calendar",
      "businessDate",
      "concurrency",
      "retries",
      "nodes",
    ]) ||
    !keysExactly(schedule.businessDate, ["rule"]) ||
    schedule.schema !== "shuduo-schedule/v1" ||
    schedule.timezone !== "Asia/Shanghai" ||
    schedule.at !== "09:00:00" ||
    schedule.calendar !== "calendar.json" ||
    schedule.businessDate?.rule !== "previous_trading_day" ||
    schedule.concurrency !== 1 ||
    schedule.retries !== 0
  )
    throw fail("当前仅支持样例交易日09:00、T+1、串行且不自动重试的演练调度");
  const order = validateDag(schedule.nodes);
  if (
    !keysExactly(deployment, [
      "schema",
      "adapter",
      "environment",
      "runtime",
      "entrypoint",
      "tests",
      "schedule",
      "inputs",
      "secretReferences",
      "published",
      "notice",
    ]) ||
    deployment.schema !== "shuduo-deployment/v1" ||
    (!localTarget && !remoteTarget) ||
    deployment.published !== false ||
    deployment.entrypoint !== "main.sql" ||
    deployment.tests !== "tests.sql" ||
    deployment.schedule !== "schedule.json" ||
    deployment.inputs !== "fixtures.json" ||
    !same(deployment.secretReferences, []) ||
    !keysExactly(deployment.runtime, [
      "engine",
      "version",
      "timeoutSeconds",
      "parallelism",
      "driverMemoryMiB",
    ]) ||
    deployment.runtime.engine !== "Apache Spark" ||
    !supportedDeliverySparkVersion(deployment.runtime.version) ||
    (remoteTarget && !supportedDeliverySparkVersion(deployment.runtime.version,true)) ||
    deployment.runtime.timeoutSeconds !== 90 ||
    deployment.runtime.parallelism !== 1
  )
    throw fail(
      "部署清单包含未实现的目标、命令、资源配置或凭证；不会尝试云端部署",
    );
  if (syncInput !== undefined) {
    if (!localTarget || source.contextId !== syncSqlContextId ||
        source.outputContract !== undefined || source.fundLookthrough !== undefined || source.fundSignedExecution !== undefined ||
        proof.isolation !== "LOCAL_PROCESS" || proof.report?.selectedPassed !== true ||
        !keysExactly(fixtures, ["context", "validationContexts"]))
      throw fail("同步冻结持仓仅支持原业务日的本机文件演练");
    validateSyncSqlDeliveryContext(syncInput, fixtures.context);
    if (bundle.files["tests.sql"] !== createTestSql(fixtures.context.expected, source.contextId))
      throw fail("测试 SQL 与冻结持仓的独立断言不一致");
  }
  if (
    (syncInput === undefined && !same(fixtures.context, getContext(source.contextId))) ||
    !same(fixtures.validationContexts, family.contextIds.map(getContext))
  )
    throw fail("演练输入不是当前已登记的合成数据契约");
  if (
    proof.sourceRunId !== source.runId ||
    proof.revisionHash !== source.sqlHash ||
    proof.engine !== deployment.runtime.engine ||
    proof.engineVersion !== deployment.runtime.version ||
    (remoteTarget && proof.isolation !== "FUNCTION_PROCESS") ||
    !(fund ? proof.report?.contractId === family.id && fundValidationMatches(proof.report, undefined, source.contextId) :
      validationMatchesFamily(proof.report, family, { requireContract: true }))
  )
    throw fail("源验证报告与代码或契约不一致");
  validateDistributionDelivery({source,fixtures,testSql:bundle.files["tests.sql"],localTarget});
  validateFundDelivery({ source, proof, testSql: bundle.files["tests.sql"], localTarget });
  validateCalendar(calendar);
  if (syncInput && resolveDeliverySchedule({ schedule, calendar }, "2026-09-11T09:00:00+08:00").businessDate !== fixtures.context.businessDate)
    throw fail("演练日历与冻结持仓的原交易日不一致");
  if (fund && resolveDeliverySchedule({ schedule, calendar }, fundRehearsalAt(source.contextId)).businessDate !== fixtures.context.businessDate)
    throw fail("基金演练日历与登记交易日不一致");
  const requirements=validateFrozenSqlRequirements(proof.requirements,source.requirement,source,bundle.files['main.sql']);
  if(source.holdingsCompilation!==undefined &&
    (source.attribution!==undefined||syncInput||!otherHoldingsScope(source.contextId)||
     source.holdingsCompilation?.sqlHash!==source.sqlHash||
     !verifiedHoldingsSqlGeneration(source.holdingsCompilation,bundle.files['main.sql'],requirements?.basis)))
    throw fail("持仓明细无法还原该交付包的 SQL");
  return {
    source,
    schedule,
    deployment,
    calendar,
    fixtures,
    order,
    digest: expectedDigest,
    ...(requirements?{requirements}:{}),
  };
}

export function validateDag(nodes) {
  if (!Array.isArray(nodes) || nodes.length !== 3)
    throw fail("演练 DAG 必须包含执行、SQL测试和证据三个节点");
  const kinds = {
      spark_sql: "main.sql",
      sql_assertions: "tests.sql",
      record_evidence: undefined,
    },
    map = new Map();
  for (const node of nodes) {
    if (
      !node ||
      !keysExactly(
        node,
        node.kind === "record_evidence"
          ? ["id", "kind", "dependsOn"]
          : ["id", "kind", "file", "dependsOn"],
      ) ||
      !/^[a-z][a-z0-9_-]{0,40}$/.test(node.id ?? "") ||
      map.has(node.id) ||
      !Object.hasOwn(kinds, node.kind) ||
      node.file !== kinds[node.kind] ||
      !Array.isArray(node.dependsOn) ||
      !node.dependsOn.every((id) => typeof id === "string") ||
      new Set(node.dependsOn).size !== node.dependsOn.length
    )
      throw fail("DAG 节点类型、文件或依赖不合法");
    map.set(node.id, node);
  }
  if (new Set(nodes.map((n) => n.kind)).size !== 3)
    throw fail("DAG 节点类型必须各一个");
  const order = [],
    visiting = new Set(),
    done = new Set();
  const visit = (id) => {
    if (done.has(id)) return;
    if (visiting.has(id) || !map.has(id)) throw fail("DAG 存在环或缺失依赖");
    visiting.add(id);
    for (const dependency of map.get(id).dependsOn) visit(dependency);
    visiting.delete(id);
    done.add(id);
    order.push(map.get(id));
  };
  for (const node of nodes) visit(node.id);
  const execute = nodes.find((n) => n.kind === "spark_sql"),
    validate = nodes.find((n) => n.kind === "sql_assertions"),
    evidence = nodes.find((n) => n.kind === "record_evidence");
  if (
    execute.dependsOn.length ||
    !same(validate.dependsOn, [execute.id]) ||
    !same(evidence.dependsOn, [validate.id])
  )
    throw fail("必须按 SQL执行 → SQL测试 → 记录证据的真实依赖执行");
  return order;
}

const isDate = (value) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
export function validateCalendar(calendar) {
  if(calendar?.schema==='shuduo-calendar/v2'){validateRegisteredDeliveryCalendar(calendar);return;}
  if (
    !keysExactly(calendar, [
      "schema",
      "kind",
      "timezone",
      "range",
      "tradingDays",
      "notice",
    ]) ||
    !keysExactly(calendar.range, ["start", "end"]) ||
    calendar?.schema !== "shuduo-calendar/v1" ||
    calendar.kind !== "SYNTHETIC_DEMO" ||
    calendar.timezone !== "Asia/Shanghai" ||
    !isDate(calendar.range?.start) ||
    !isDate(calendar.range?.end) ||
    calendar.range.start > calendar.range.end ||
    !Array.isArray(calendar.tradingDays) ||
    !calendar.tradingDays.length ||
    calendar.tradingDays.length > 100 ||
    !calendar.tradingDays.every(
      (day) =>
        isDate(day) && day >= calendar.range.start && day <= calendar.range.end,
    ) ||
    !same(calendar.tradingDays, [...new Set(calendar.tradingDays)].sort())
  )
    throw fail("样例交易日历无效");
}
export function resolveDeliverySchedule(plan, scheduledFor) {
  if(plan.calendar?.schema==='shuduo-calendar/v2')validateRegisteredDeliveryCalendar(plan.calendar);
  if (
    typeof scheduledFor !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(scheduledFor)
  )
    throw fail("请提供北京时间，例如2026-09-11T09:00:00+08:00");
  const day = scheduledFor.slice(0, 10),
    time = scheduledFor.slice(11, 19);
  if (!isDate(day) || time !== plan.schedule.at)
    throw fail("演练时间必须落在配置的09:00调度时刻");
  if (day < plan.calendar.range.start || day > plan.calendar.range.end)
    throw fail(plan.calendar.schema==='shuduo-calendar/v2'?"超出登记日历覆盖范围，不能推断交易日":"超出样例日历范围，不能推断真实交易日");
  const index = plan.calendar.tradingDays.indexOf(day);
  if (index === -1)
    return { eligible: false, reason: "NON_TRADING_DAY", scheduledFor };
  if (index === 0) throw fail("日历缺少前一个交易日，不能推断业务日期");
  return {
    eligible: true,
    scheduledFor,
    businessDate: plan.calendar.tradingDays[index - 1],
    timezone: "Asia/Shanghai",
  };
}

export function unpackDeliveryPackage(bundle, directory, expectedDigest) {
  validateDeliveryPackage(bundle, expectedDigest);
  const target = resolve(directory);
  mkdirSync(target, { recursive: false });
  for (const name of deliveryFiles)
    writeFileSync(join(target, name), bundle.files[name], {
      flag: "wx",
      mode: 0o600,
    });
  writeFileSync(join(target, "manifest.json"), encoded(bundle.manifest), {
    flag: "wx",
    mode: 0o600,
  });
  return target;
}
export function loadDeliveryDirectory(directory, expectedDigest) {
  const target = resolve(directory);
  const read = (name) => {
    const path = join(target, name),
      stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 250000)
      throw fail("交付文件不能为符号链接、目录或超限文件");
    return readFileSync(path, "utf8");
  };
  let manifest;
  try {
    manifest = JSON.parse(read("manifest.json"));
  } catch {
    throw fail("无法读取交付清单");
  }
  const bundle = {
    manifest,
    digest: expectedDigest,
    files: Object.fromEntries(deliveryFiles.map((name) => [name, read(name)])),
  };
  return { bundle, plan: validateDeliveryPackage(bundle, expectedDigest) };
}
