import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Real component markup, not a browser/visual acceptance claim.
let source = ts.transpileModule(readFileSync(new URL("../../web/src/AuthDialog.tsx", import.meta.url), "utf8"), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
for (const dependency of ["react", "react/jsx-runtime", "lucide-react"])
  source = source.replaceAll(`from "${dependency}"`, `from ${JSON.stringify(import.meta.resolve(dependency))}`);
const { AuthDialog, ChangePasswordPanel } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("read-only login explains its scope and disables invite redemption", () => {
  const html = renderToStaticMarkup(React.createElement(AuthDialog, {
    readOnly: true, api: () => { throw Error("render cannot authenticate"); }, onClose() {}, onAuthenticated() {},
  }));
  assert.match(html, /当前为只读验收/);
  assert.match(html, /创建、运行、发布及新邀请尚未开放/);
  assert.match(html, /<button disabled=""[^>]*title="当前入口仅支持已有账号登录"/);
  assert.match(html, /autoComplete="current-password"/);
});

test("workbench retains read-only status and invitations stay closed while self-password maintenance remains available", () => {
  const main = readFileSync(new URL("../../web/src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /setSession\(\{ authenticated: false, readOnly: session.readOnly, developmentOnly: session.developmentOnly, developmentTaskOnly: session.developmentTaskOnly, publicationOnly: session.publicationOnly, consumptionOnly: session.consumptionOnly \}\)/);
  assert.match(main, /!session.readOnly && !session.developmentOnly && !session.publicationOnly && !session.consumptionOnly &&\s+session.role === "ADMIN" && <InvitationPanel/);
  assert.match(main, /coreReady && status\?\.mode !== "LOCAL_DEVELOPMENT" &&\s+session.authenticated && \(\s+<ChangePasswordPanel/);
  assert.match(main, /businessReadOnly=\{Boolean\(session.readOnly\)\}/);
  assert.match(main, /allowRedeem=\{!privatePreview && !session.readOnly && !session.developmentOnly && !session.publicationOnly && !session.consumptionOnly && !session.servicePlanningOnly\}/);
  assert.match(main, /受邀开发试点 ·/);
  assert.match(main, /仅限一条新 Agent 任务/);
  assert.match(main, /session.developmentTaskOnly \? "仅续接指定既有任务/);
  assert.match(main, /只读验收入口 · 已有账号可登录查看已保存结果/);
  const workbench = readFileSync(new URL("../../web/src/AgentDevelopmentWorkbench.tsx", import.meta.url), "utf8");
  assert.match(main, /backgroundAvailable=\{Boolean\(status\?\.agentDevelopment\?\.eventBackgroundAvailable\)\} readOnly=\{session.readOnly \|\| session.publicationOnly \|\| session.consumptionOnly\}/);
  assert.match(workbench, /if \(readOnly \|\| !originalCanWrite\) return/);
  assert.match(workbench, /本页不会推进任务或提交计算/);
  assert.match(workbench, /代码只读；编辑与执行尚未开放/);
});
test("self-password form explains business readonly and keeps passwords only in transient masked inputs", () => {
  const html=renderToStaticMarkup(React.createElement(ChangePasswordPanel,{businessReadOnly:true,api:()=>{throw Error('render cannot mutate');},onChanged(){}}));
  assert.match(html,/仅修改本人登录密码，业务仍只读/);assert.match(html,/撤销此前会话/);
  assert.equal((html.match(/type="password"/g)||[]).length,3);
  assert.match(html,/autoComplete="current-password"/);assert.equal((html.match(/autoComplete="new-password"/g)||[]).length,2);
  assert.match(html,/页面不保存密码/);
  const panel=readFileSync(new URL('../../web/src/AuthDialog.tsx',import.meta.url),'utf8').split('export function ChangePasswordPanel')[1].split('export function InvitationPanel')[0];
  assert.doesNotMatch(panel,/localStorage|sessionStorage|console\.|fetch\(/);
  assert.match(panel,/onChanged\(\{ \.\.\.session, authenticated: true \}\)/);
});

test("publication-only login has no redemption control or automatic action", () => {
  const html = renderToStaticMarkup(React.createElement(AuthDialog, {
    publicationOnly: true, allowRedeem: false, api: () => { throw Error("render cannot authenticate"); }, onClose() {}, onAuthenticated() {},
  }));
  assert.match(html, /受邀发布试点/);
  assert.match(html, /不开放代码开发、新邀请或账号管理/);
  assert.doesNotMatch(html, /首次受邀|兑换邀请|一次性邀请码|创建账号并登录/);
  assert.match(html, /autoComplete="current-password"/);
});

test("publication permission cannot enable development or other module writes", () => {
  const main = readFileSync(new URL("../../web/src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /canWrite = Boolean\(\s+!session.readOnly && !session.publicationOnly/);
  assert.match(main, /const canPublish = session.publicationOnly\s+\? Boolean\(session.authenticated && !session.readOnly && !session.developmentOnly && !session.consumptionOnly && session.permissions\?\.includes\("DELIVERY"\) && publicationWindowOpen\)/);
  assert.match(main, /const servicesCanWrite = !session.readOnly && !session.publicationOnly/);
  assert.match(main, /canWrite=\{canWrite\} canPublish=\{canPublish\} publicationTarget=\{publicationTarget\}/);
  assert.match(main, /publicationSourceLocation\(window\.location\.href,publicationTarget,session\.publicationSource\)/);
  assert.match(main, /指定发布来源尚未解析/);
  assert.match(main, /setInterval\(\(\) => setPublicationClock\(Date.now\(\)\), 1000\)/);
  assert.match(main, /publicationClock < Date.parse\(publicationTarget.expiresAt\)/);
  assert.match(main, /同一冻结业务日期运行两批，不代表两个交易日或生产调度/);
  const workbench = readFileSync(new URL("../../web/src/AgentDevelopmentWorkbench.tsx", import.meta.url), "utf8");
  assert.match(workbench, /canWrite=originalCanWrite&&!readOnly&&!publicationTarget/);
  assert.match(workbench, /readOnly=\{derivationActive\|\|readOnly\|\|!scopeEditable\|\|Boolean\(publicationTarget\)\|\|working\|\|\(fundTask&&!takeoverEditing\)\}/);
  assert.match(workbench, /scopeEditable=mayEditScopedTask\(taskOnly,targetTaskId,task\?\.id,originTaskId\)/);
  assert.match(workbench, /canPublish=\{canPublish\} publicationTarget=\{publicationTarget\}/);
  const panel = readFileSync(new URL("../../web/src/AgentDeliveryPanel.tsx", import.meta.url), "utf8");
  assert.match(panel, /publicationTargetMatches\(publicationTarget, \{ taskId, packageDigest: workflow\?\.package\?\.digest, verificationId: workflow\?\.verification\?\.id \}/);
  assert.match(panel, /delivery\?\.verificationId === publicationTarget.verificationId/);
  assert.match(panel, /if \(!publicationWritable \|\| working/);
  assert.match(panel, /if \(!publicationCancellationAllowed\(cancellationInput\)\|\|!selector\) return/);
  assert.match(panel, /taskId:release.sourceAgentTaskId\s*\?\?\s*"",packageDigest:release.packageDigest,verificationId:release.verificationId/);
  assert.match(panel, /if \(!canWrite \|\| publicationTarget\) return/);
});

test("consumption-only login hides redemption and the app never enables non-service writes", () => {
  const html=renderToStaticMarkup(React.createElement(AuthDialog,{consumptionOnly:true,allowRedeem:false,api:()=>{throw Error('render must not authenticate');},onClose(){},onAuthenticated(){}}));
  assert.match(html,/受邀接口消费试点/);assert.doesNotMatch(html,/首次受邀|兑换邀请|一次性邀请码|创建账号并登录/);
  const main=readFileSync(new URL('../../web/src/main.tsx',import.meta.url),'utf8');
  assert.match(main,/!session.readOnly && !session.publicationOnly && !session.consumptionOnly && !session.servicePlanningOnly && \(status\?\.mode/);
  assert.match(main,/: canWrite && !session.developmentOnly && !session.consumptionOnly/);
  assert.match(main,/servicesCanWrite = !session.readOnly && !session.publicationOnly && !session.developmentOnly/);
  assert.match(main,/!session.consumptionOnly \|\| consumptionWindowOpen\(consumptionScope,publicationClock\)/);
  assert.equal((main.match(/consumptionScope=\{consumptionScope\}/g)||[]).length,2);
  assert.match(main,/encodeURIComponent\(session.consumptionTaskId\)/);
  assert.match(main,/consumptionOnly=\{session.consumptionOnly\}/);
});
