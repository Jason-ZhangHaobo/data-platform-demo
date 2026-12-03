import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("development workspace declares bounded scope and preserves explicit recovery boundaries", () => {
  const ui = readFileSync("web/src/AgentDevelopmentWorkbench.tsx", "utf8");
  for (const label of ["任务历史", "本次数据与业务口径", "按此口径生成并验证", "查看代码差异", "保存并运行我的代码", "刷新 / 恢复", "确认重试", "修复后重试原任务", "不是永久云调度", "含未发送或未知结果的保留额度", "未保存的编辑已保留"])
    assert.ok(ui.includes(label), label);
  assert.match(ui, /expectedVersion: original\.version/);
  assert.match(ui, /pauseModelRecovery\(current\.stage/);
  assert.match(ui, /modelRecoveryNeedsAction\(current\.stage\)/);
  assert.match(ui, /confirmModelRetry: true/);
  // The creation path is delegated to the tested submission controller;
  // key/body preservation and unknown replies have behavioral coverage in
  // agent-submission.test.mjs instead of depending on the old ref name.
  assert.match(ui, /controller\.submit\(body\)/);
  assert.doesNotMatch(ui, /api\s*<Task>\s*\(\s*["']\/agent\/tasks["']/);
  assert.match(ui, /beforeunload/);
  assert.match(ui, /token !== epoch\.current/);
  assert.doesNotMatch(ui, /localStorage|sessionStorage/);
  assert.doesNotMatch(ui, /\/prepare-delivery|\/releases|PRIVATE_AGENT_TICK/);
});

test("workspace is lazy loaded, identity scoped and private preview is opt-in", () => {
  const main = readFileSync("web/src/main.tsx", "utf8");
  assert.match(main, /const AgentDevelopmentWorkbench = lazy/);
  assert.match(main, /key=\{session\.user\?\.id \?\? "anonymous"\}/);
  assert.match(main, /shuduo-agent-development/);
  assert.match(main, /idempotencyKey \?\? crypto\.randomUUID/);
  const css = readFileSync("web/src/agent-development.css", "utf8");
  assert.match(css, /max-width:1250px/); assert.match(css, /max-width:850px/);
  assert.match(css, /minmax\(0,1fr\)/);
});

test("the lazy SQL editor still supports saved code and editable blanks without loading on an empty read-only view", () => {
  const ui = readFileSync("web/src/AgentDevelopmentWorkbench.tsx", "utf8");
  assert.match(ui, /const showEditor = Boolean\(task \|\| draft \|\| baselineRevisionId \|\| originalCanWrite && !readOnly\)/);
  assert.match(ui, /className="agent-dev-editor">\{showEditor\s*\? <Suspense[\s\S]*?<SqlEditor/);
  assert.match(ui, /const LazyAgentDeliveryPanel = lazy\(/);
  assert.match(ui, /<Suspense fallback=\{<p id="agent-delivery"[^>]*>[^<]+<\/p>\}>\s*<LazyAgentDeliveryPanel/);
});

test("the workbench exposes its single business context selector before history and details", () => {
  const ui = readFileSync("web/src/AgentDevelopmentWorkbench.tsx", "utf8");
  const header = ui.slice(ui.indexOf('<header className="agent-dev-heading">'), ui.indexOf('<div className="agent-dev-grid">'));
  assert.match(header, /<p>\{context\?\.name \?\? "证券数据开发"\}/);
  assert.match(header, /!derivationActive && <label className="agent-dev-context-picker">/);
  assert.match(header, /aria-label="Agent 验证数据" disabled=\{contextLocked\} value=\{contextId\}/);
  assert.equal(ui.match(/aria-label="Agent 验证数据"/g)?.length, 1);
  assert.match(ui, /<summary>本次数据与业务口径/);
});

test("a failed task switch preserves the accepted selection and can retry the exact failed task", () => {
  const ui = readFileSync("web/src/AgentDevelopmentWorkbench.tsx", "utf8");
  const selection = ui.slice(ui.indexOf("async function selectTask("), ui.indexOf("async function delegateSavedTask("));
  const identityCheck = selection.indexOf("const current = checkedAgentTask");
  assert.ok(identityCheck >= 0 && !selection.slice(0, identityCheck).includes("rememberSelection(id)"));
  assert.match(selection, /if\(!agentReturnSourceMatches[^\n]+\n\s*rememberSelection\(id\);/);
  assert.match(selection, /else setTaskReadFailure\(\{ id, message \}\)/);
  assert.match(ui, /selectTask\(taskReadFailure\.id\).*重新读取此任务/);
  assert.match(ui, /if \(taskRead\.current\?\.epoch === previousEpoch\) taskRead\.current\.epoch = epoch\.current/);
});
