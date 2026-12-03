import test from "node:test";
import assert from "node:assert/strict";
import { generateSql, generateAgentIntent, generateReportPlan, modelSettings } from "../../src/v2/model.mjs";
import { safeModelDiagnostic } from "../../src/v2/model-diagnostics.mjs";
import { getContext, referenceSql } from "../../src/v2/context.mjs";
import { syncSqlOutputColumns, syncSqlOutputSchemaCode, syncSqlRepairMessage } from "../../src/v2/sync-sql-input.mjs";
const input = { message: "虚构证券资产加工", context: getContext(), currentSql: referenceSql };
const env = { DASHSCOPE_API_KEY: "SYNTHETIC_SECRET_NEVER_PERSIST" };

test("frozen holdings repair gives Spark's observed precision and requires final-projection casts", async () => {
  const columns = syncSqlOutputColumns.map(column => column.name === "total_assets"
    ? { ...column, type: "decimal(29,2)" } : column);
  const error = syncSqlRepairMessage({ columns, rows: [{ privateValue: "DO_NOT_SEND_SYNTHETIC_ROW" }] });
  assert.match(error, /登记回归断言/);
  assert.match(error, /total_assets 实际为 decimal\(29,2\)，要求 decimal\(18,2\)/);
  const schemaOnly = syncSqlRepairMessage({ columns, code: syncSqlOutputSchemaCode });
  assert.doesNotMatch(schemaOnly, /未通过冻结批次/);
  const injected = syncSqlRepairMessage({ columns: [...columns, { name: "DO_NOT_SEND_EXTRA_NAME", type: "DO_NOT_SEND_INVALID_TYPE" }] });
  assert.doesNotMatch(injected, /DO_NOT_SEND/);
  const grouping = syncSqlRepairMessage({ status: "FAILED", error: "[MISSING_AGGREGATION] DO_NOT_SEND_SPARK_LOG" });
  assert.match(grouping, /Spark MISSING_AGGREGATION.*现金单独按客户汇总/);
  assert.doesNotMatch(grouping, /DO_NOT_SEND_SPARK_LOG/);
  let prompt, system;
  await generateSql({ ...input, error, outputColumns: syncSqlOutputColumns }, env, async (_url, options) => {
    const { messages } = JSON.parse(options.body);
    system = messages[0].content;
    prompt = JSON.parse(messages.at(-1).content);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ sql: referenceSql }) } }] });
  });
  assert.equal(prompt.error,error);
  assert.match(system, /先判断最新需求.*没有历史行情.*CLARIFICATION_REQUIRED/);
  assert.match(prompt.checkRequestedScopeFirst, /已有澄清答复.*最新范围/);
  assert.match(prompt.context.resultColumnsRule, /所有聚合与加法完成后.*CAST/);
  assert.doesNotMatch(JSON.stringify(prompt), /DO_NOT_SEND_SYNTHETIC_ROW/);
});

test("native report schema offers only the pinned source's metrics and a clarification alternative", async () => {
  const input = {
    message: "分析同一发布批次的资产和持仓类别",
    publication: {
      availableWidgets: [{ id: "total_assets" }, { id: "holding_value" }],
      customerAnalysis: { metricIds: ["total_assets", "holding_value", "client_security_count", "asset_class_distribution", "industry_distribution"] },
    },
  };
  const value = { kind: "CLARIFICATION_REQUIRED", question: "请确认是否按当前冻结批次继续？", explanation: "需要确认范围" };
  const request = async (settings, inputWithSource) => {
    let format;
    const result = await generateReportPlan(inputWithSource, settings, async (_url, options) => {
      format = JSON.parse(options.body).response_format;
      return Response.json({ choices: [{ message: { content: JSON.stringify(value) } }], usage: { total_tokens: 10 } });
    });
    assert.deepEqual(result.plan, { kind: value.kind, question: value.question });
    assert.equal(result.explanation, value.explanation);
    return format;
  };
  const optIn = { ...env, V2_MODEL: "local-compatible-model", V2_REPORT_MODEL_USE_JSON_SCHEMA: "true" };
  const format = await request(optIn, input);
  assert.equal(format.type, "json_schema");
  const [report, question] = format.schema.anyOf;
  assert.deepEqual(report.properties.metricIds.items.enum, input.publication.customerAnalysis.metricIds);
  assert.equal(report.properties.metricIds.maxItems, 5);
  assert.equal(report.additionalProperties, false);
  assert.equal(report.properties.source, undefined);
  assert.match(value.question, new RegExp(question.properties.question.pattern, "u"));
  assert.equal((await request(optIn, { ...input, publication: {} })).schema.anyOf.length, 1);
  assert.deepEqual(await request(env, input), { type: "json_object" });
  assert.deepEqual(await request({ ...env, V2_REPORT_MODEL_USE_JSON_SCHEMA: "true" }, { message: input.message }), { type: "json_object" });
});
test("intent generation validates its token bound before I/O and retains safe usage after a malformed reply", async()=>{
  const request={message:"解释虚构证券持仓字段",destinations:[{id:"assets",label:"数据资产",action:"解释字段",risk:"LOW"}]};
  let calls=0;
  await assert.rejects(generateAgentIntent(request,{...env,V2_MODEL_TOKEN_BUDGET:"100"},async()=>{calls++;}),error=>{
    assert.equal(safeModelDiagnostic(error).requestMayHaveBeenSent,false);
    return error.code==="MODEL_CONTEXT_BUDGET";
  });
  assert.equal(calls,0);
  const usage={prompt_tokens:17,completion_tokens:12,total_tokens:29};
  await assert.rejects(generateAgentIntent(request,env,async()=>{
    calls++;return Response.json({choices:[{message:{content:"SYNTHETIC_PROVIDER_BODY"}}],usage});
  }),error=>{
    assert.equal(error.modelResultRecorded,true);assert.deepEqual(error.usage,usage);
    assert.equal(error.model,"qwen3.7-plus");assert.equal(safeModelDiagnostic(error).phase,"PARSE");
    assert.ok(!error.message.includes("SYNTHETIC_PROVIDER_BODY"));return true;
  });
  await assert.rejects(generateAgentIntent(request,env,async()=>new Response("SYNTHETIC_PROVIDER_BODY")),error=>{
    assert.equal(safeModelDiagnostic(error).phase,"PARSE");
    assert.ok(!error.message.includes("SYNTHETIC_PROVIDER_BODY"));return true;
  });
  await assert.rejects(generateAgentIntent(request,env,async()=>{throw Error("SYNTHETIC_PROVIDER_SECRET");}),error=>{
    assert.equal(safeModelDiagnostic(error).phase,"REQUEST");
    assert.equal(safeModelDiagnostic(error).requestMayHaveBeenSent,true);
    assert.ok(!error.message.includes("SYNTHETIC_PROVIDER_SECRET"));return true;
  });
  await assert.rejects(generateAgentIntent(request,env,async()=>new Response("SYNTHETIC_PROVIDER_SECRET",{status:429})),error=>{
    assert.equal(safeModelDiagnostic(error).httpStatus,429);
    assert.equal(safeModelDiagnostic(error).phase,"RESPONSE");
    assert.ok(!error.message.includes("SYNTHETIC_PROVIDER_SECRET"));return true;
  });
});
async function diagnostic(overrides, fetchImpl) {
  try { await generateSql({ ...input, ...overrides }, env, fetchImpl); assert.fail("must fail"); }
  catch (error) { return safeModelDiagnostic(error); }
}
test("safe diagnostics distinguish preflight, HTTP, transport and response errors without provider data", async()=>{
  let sent=0;
  const before=await diagnostic({remainingBudget:100},async()=>{sent++;});
  assert.equal(before.code,"MODEL_CONTEXT_BUDGET"); assert.equal(before.phase,"PREPARE");assert.equal(before.requestMayHaveBeenSent,false);assert.equal(sent,0);
  for(const status of [401,429,503]){
    const d=await diagnostic({},async()=>new Response("SYNTHETIC_SECRET_NEVER_PERSIST",{status}));
    assert.equal(d.code,"MODEL_HTTP_ERROR");assert.equal(d.httpStatus,status);assert.equal(d.phase,"RESPONSE");
    assert.ok(!JSON.stringify(d).includes("SECRET"));
  }
  const net=await diagnostic({},async()=>{throw new Error("SYNTHETIC_SECRET_NEVER_PERSIST");});
  assert.equal(net.code,"MODEL_TRANSPORT_ERROR");assert.equal(net.requestMayHaveBeenSent,true);
  const malformed=await diagnostic({},async()=>new Response("not json"));
  assert.equal(malformed.code,"MODEL_RESPONSE_INVALID");assert.equal(malformed.phase,"PARSE");
  const timeout=await diagnostic({},async()=>{throw new DOMException("secret","TimeoutError");});
  assert.equal(timeout.code,"MODEL_TIMEOUT");
  const forged=safeModelDiagnostic(Object.assign(new Error("secret"),{diagnostic:{phase:"PREPARE",raw:"secret"}}));
  assert.equal(forged.code,"MODEL_STEP_ERROR");assert.equal(forged.requestMayHaveBeenSent,true);assert.ok(!JSON.stringify(forged).includes("secret"));
});
test("Qwen 3.7 SQL protocol explicitly disables thinking and binds JSON output within remaining budget",async()=>{
  let request;
  const generated=await generateSql({...input,remainingBudget:8000},env,async(_url,options)=>{
    request=JSON.parse(options.body);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sql:referenceSql,explanation:"虚构证券测试"})}}],usage:{prompt_tokens:900,completion_tokens:400,total_tokens:1300}}));
  });
  assert.equal(request.model,"qwen3.7-plus");assert.equal(request.enable_thinking,false);
  assert.deepEqual(request.response_format,{type:"json_object"});
  assert.ok(request.max_tokens>=256&&request.max_tokens<=6000);
  assert.equal(generated.sql,referenceSql);assert.equal(generated.usage.total_tokens,1300);
  assert.deepEqual(modelSettings({V2_MODEL:"qwen3-coder-plus"}).requestOptions,{});
  assert.equal(modelSettings({V2_MODEL:"qwen3.7-plus-2026-05-26"}).requestOptions.enable_thinking,false);
});

test("SQL schema can bind provider output to the selected contract while preserving clarification", async () => {
  const context = getContext("stock-cash-t1");
  const sql = "SELECT 1 AS placeholder";
  const demoProvider = { ...env, V2_MODEL: "local-compatible-model",
    V2_MODEL_BASE_URL: "https://127.0.0.1:17433/v1", V2_SQL_MODEL_USE_JSON_SCHEMA: "true" };
  const result = await generateSql({ ...input, context, currentSql: sql }, demoProvider, async (_url, options) => {
    const request = JSON.parse(options.body);
    const prompt = JSON.parse(request.messages[1].content);
    const [development, clarification] = request.response_format.schema.anyOf;
    const developed = development.properties.requirement.properties;
    const clarified = clarification.properties.requirement.properties;
    assert.equal(request.response_format.type, "json_schema");
    assert.equal(developed.kind.const, "DEVELOPMENT");
    assert.equal(developed.grain.const, prompt.requirementBasis.grain);
    assert.equal(developed.basisDigest.const, prompt.requirementBasis.digest);
    assert.deepEqual(developed.constraints.const, prompt.requirementBasis.constraints);
    assert.deepEqual(developed.metrics.prefixItems.map(({ properties }) => ({
      field: properties.field.const, sourceFields: properties.sourceFields.const,
    })), prompt.requirementBasis.metrics.map(({ field, sourceFields }) => ({ field, sourceFields })));
    assert.deepEqual(development.properties.sql, { type: "string", minLength: 6 });
    assert.equal(clarified.kind.const, "CLARIFICATION_REQUIRED");
    assert.equal(clarified.basisDigest.const, developed.basisDigest.const);
    const questionShape = new RegExp(clarified.question.pattern, "u");
    assert.match("请补充每日行情，还是先按已登记口径继续？", questionShape);
    assert.doesNotMatch("您提供的表结构仅包含单个", questionShape);
    assert.doesNotMatch("范围是什么？日期是哪天？", questionShape);
    assert.match(prompt.requirementResponse.clarification.question, /可直接回答的完整短问句/);
    assert.deepEqual(clarification.properties.sql, { type: "null" });
    assert.ok(prompt.context.tables.every(table => !Object.hasOwn(table, "rows")));
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      requirement: { kind: "CLARIFICATION_REQUIRED", basisDigest: clarified.basisDigest.const, summary: "请补齐口径", question: "统计范围是什么？" },
      sql: null, explanation: "等待确认",
    }) } }] });
  });
  assert.equal(result.requirement.kind, "CLARIFICATION_REQUIRED");
});

test("the extended inference deadline is accepted only in local development over loopback HTTPS", async () => {
  const local = { ...env, V2_MODEL_BASE_URL: "https://127.0.0.1:9931/v1", V2_LOCAL_DEVELOPMENT: "true",
    V2_SQL_MODEL_TIMEOUT_MS: "120000" };
  let sent = 0;
  const provider = async () => {
    sent++;
    return Response.json({ choices: [{ message: { content: JSON.stringify({ sql: referenceSql, explanation: "虚构测试" }) } }] });
  };
  for (const override of [{ V2_LOCAL_DEVELOPMENT: "false" }, { V2_MODEL_BASE_URL: "https://llm.example.net/v1" },
    { V2_MODEL_BASE_URL: "http://127.0.0.1:9931/v1" }, { V2_SQL_MODEL_TIMEOUT_MS: "180001" }]) {
    await assert.rejects(generateSql(input, { ...local, ...override }, provider),
      error => safeModelDiagnostic(error).code === "MODEL_CONFIG_INVALID" &&
        !safeModelDiagnostic(error).requestMayHaveBeenSent);
  }
  assert.equal(sent, 0);
  assert.equal((await generateSql(input, local, provider)).sql, referenceSql);
  assert.equal(sent, 1);
});

test("SQL repair carries grain and rejoin constraints without independent answers or fixture rows",async()=>{
  const context=getContext("stock-cash-t1"),currentSql="SELECT SUM(market_value) FROM positions";
  const error="重复持仓场景：holding_market_value 结果不符";
  let request,calls=0;
  await generateSql({message:"股票持仓与现金加工",context,currentSql,error,remainingBudget:12000},env,async(_url,options)=>{
    calls++;request=JSON.parse(options.body);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sql:currentSql,explanation:"合成请求契约测试，不代表生成正确"})}}],usage:{total_tokens:800}}));
  });
  const prompt=JSON.parse(request.messages[1].content),contract=prompt.executionContract;
  assert.equal(prompt.currentSql,currentSql);assert.equal(prompt.error,error);assert.equal(calls,1);
  assert.match(contract.grainReview.join("\n"),/position_id.*JOIN 原始 positions/);
  assert.match(contract.grainReview.join("\n"),/SUM\(DISTINCT market_value\)/);
  assert.match(contract.repairReview,/真实错误和当前 SQL/);
  assert.match(prompt.context.definition,/仅统计 asset_class = '股票'/);
  assert.deepEqual(prompt.context.tables,context.tables.map(({name,columns})=>({name,columns})));
  assert.equal(Object.hasOwn(prompt.context,"expected"),false);
  assert.equal(Object.hasOwn(prompt.context,"referenceSql"),false);
  assert.equal(request.messages[1].content.includes('"rows"'),false);
  assert.equal(request.messages[1].content.includes('"total_assets":"1300.00"'),false);
  assert.ok(request.max_tokens>=256&&request.max_tokens<=6000);
});
