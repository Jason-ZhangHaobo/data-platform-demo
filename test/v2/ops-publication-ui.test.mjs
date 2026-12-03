import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import ts from "typescript";
import {publicationMonitorHref, readOpsPublication} from "../../web/src/ops-publication.ts";

const componentUrl=new URL("../../web/src/OpsPublicationPanel.tsx",import.meta.url);
let compiled=ts.transpileModule(readFileSync(componentUrl,"utf8"),{compilerOptions:{
  jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,
}}).outputText;
for(const name of ["react","react/jsx-runtime","lucide-react"])
  compiled=compiled.replaceAll(`from "${name}"`,`from ${JSON.stringify(import.meta.resolve(name))}`);
for(const name of ["ops-publication","publication-read"])
  compiled=compiled.replaceAll(`from "./${name}"`,`from ${JSON.stringify(new URL(`./${name}.ts`,componentUrl).href)}`);
const {OpsPublicationBatches,OpsPublicationPanel}=await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const target={taskId:id(1),releaseId:id(2),revisionId:id(3),firstBatchId:id(4),secondBatchId:id(5),
  source:{runId:id(6),verificationId:id(7),packageDigest:"a".repeat(64),reviewDigest:"b".repeat(64)}};
const binding={releaseId:target.releaseId,sourceAgentTaskId:target.taskId,sourceRunId:target.source.runId,sourceKind:"AGENT",
  packageId:id(8),packageDigest:target.source.packageDigest,reviewDigest:target.source.reviewDigest};
const batchIds=[target.firstBatchId,target.secondBatchId];

async function rowsFor({second={},openFailure=false}={}) {
  const release={...binding,id:target.releaseId,sourceRevisionId:target.revisionId,verificationId:target.source.verificationId,
    scope:"PRIVATE_CLOUD_TEST",runCount:2,status:"COMPLETED_CLOUD_TEST",health:openFailure?"CRITICAL":"HEALTHY",
    monitoringEvidence:{status:"VERIFIED",batches:batchIds.map((batchId,index)=>({batchId,eventId:id(9+index),observedAt:"2026-10-10T09:00:00Z"}))}};
  const runs=batchIds.map((batchId,index)=>({...binding,id:batchId,sequence:index+1,status:"SUCCEEDED",
    schedulerTriggered:true,published:true,engine:"Apache Spark",mainSqlExecuted:true,testSqlValidation:{passed:true},validation:{passed:true},
    ...(index===1?second:{})}));
  const evidence=await readOpsPublication(async path=>path.startsWith("/releases/")?release:runs.find(run=>path.endsWith(run.id)),target);
  const html=renderToStaticMarkup(React.createElement(OpsPublicationBatches,{target,evidence,selectedBatchId:batchIds[1],
    lineagePanelId:"ops-publication-batch-lineage",onViewLineage:()=>assert.fail("render must not read the batch")}));
  return {html, rows:html.match(/<tr role="row">.*?<\/tr>/g).slice(1)};
}

test("the original two rows group only their own report, service and lineage controls",async()=>{
  const {html,rows}=await rowsFor();
  assert.match(html,/<table role="table" aria-label="确切发布批次"/);
  assert.equal(rows.length,2);
  rows.forEach((row,index)=>{
    const batchId=batchIds[index], siblingId=batchIds[1-index];
    assert.match(row,/role="rowheader"/);
    assert.ok(row.includes(`<code>${batchId}</code>`));
    assert.ok(row.includes(`release_batch=${batchId}`) && row.includes(`reportBatchId=${batchId}`));
    assert.ok(!row.includes(`release_batch=${siblingId}`) && !row.includes(`reportBatchId=${siblingId}`));
    for (const action of ["接口记录","批次报表","字段来源"])
      assert.ok(row.includes(`aria-label="第 ${index+1} 批 · ${action}"`));
  });
  assert.match(rows[1],/aria-pressed="true" aria-controls="ops-publication-batch-lineage"/);
  assert.match(rows[0],/aria-pressed="false"/);
});

test("an unconfirmed schedule and a failed Worker retain their read-only labels",async()=>{
  const {html,rows}=await rowsFor({second:{status:"FAILED",schedulerTriggered:undefined},openFailure:true});
  assert.match(html,/Worker 回执<\/th>/);
  assert.match(rows[1],/调度状态<\/span>待核对/);
  assert.match(rows[1],/Worker 回执<\/span>待核对/);
  assert.match(rows[1],/暂无可用操作/);
  assert.doesNotMatch(html,/release_batch=|reportBatchId=/);
  assert.doesNotMatch(rows[1],/<button|未触发/);
});

test("the saved-publication entry prompts the guest to sign in and preserves an incomplete task link",()=>{
  const page=(href,access="sign-in")=>{
    globalThis.window={location:{href:"https://preview.invalid"+href}};
    try {
      return renderToStaticMarkup(React.createElement(OpsPublicationPanel,{
        agent:true, access, api:()=>assert.fail("render must not read private records"),onLogin:()=>{},
      }));
    } finally {delete globalThis.window;}
  };
  const href=publicationMonitorHref(target,true);
  assert.match(page(href),/登录查看原两批回执/);
  assert.doesNotMatch(page(href),/重新读取批次|下载原两批回执|确切发布批次/);
  assert.match(page(href,"checking"),/正在核对当前会话权限/);
  assert.match(page(href,"ready"),/正在核对原发布与两个批次/);
  const incomplete="/v2/?module=agent-center&task="+target.taskId;
  assert.ok(page(incomplete+"#agent-publication-history").includes('href="'+incomplete.replace("&","&amp;")+'#agent-delivery"'));
  assert.doesNotMatch(page(incomplete+"&releaseId="+target.releaseId+"#agent-publication-history"),/返回原任务的核验与交付/);
});
