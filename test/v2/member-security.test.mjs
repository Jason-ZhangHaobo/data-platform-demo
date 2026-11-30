import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runV2Cli } from "../../bin/shuduo.mjs";
import { handleV2Mcp } from "../../bin/shuduo-mcp.mjs";
import { V2Client } from "../../src/v2/client.mjs";
import { createFcIngress } from "../../src/v2/fc-ingress.mjs";
import { memberSecurityScopes } from "../../src/v2/member-security.mjs";
import { createV2Server } from "../../src/v2/server.mjs";
import { loginSession, readSessionCredential } from "../../src/v2/session-credential.mjs";
import { memberSecurityFixture } from "./fixtures/member-security.mjs";

test("member queries and export use authenticated customer grants in a read-only HTTP ingress",async t=>{
  const root=mkdtempSync(join(tmpdir(),"shuduo-member-security-"));
  let clock=Date.now();
  const f=memberSecurityFixture(root,{now:()=>clock});
  t.after(async()=>{await f.close();rmSync(root,{recursive:true,force:true});});
  await new Promise(done=>f.app.server.listen(0,"127.0.0.1",done));
  const baseUrl="http://127.0.0.1:"+f.app.server.address().port+"/api/v2";
  assert.equal(f.run.finalCount,3);
  const [a,b,unassigned]=await Promise.all(f.members.map(async (identity,i)=>{
    const sessionFile=join(root,"session-"+i+".json");
    await loginSession({baseUrl,projectId:"project-securities-lab",email:identity.email,password:identity.password,path:sessionFile});
    return new V2Client({baseUrl,client:"cli",sessionFile});
  }));
  const scope=await a.request("/security/member/scope");
  assert.deepEqual(scope,{actorId:f.members[0].id,assetId:f.assetId,expiresAt:f.expiresAt});
  const query=client=>client.request("/security/member/query",{method:"POST",body:{}});
  const [first,second]=await Promise.all([query(a),query(b)]);
  for(const [view,index] of [[first,0],[second,1]]){
    assert.equal(view.actor.id,f.members[index].id);
    assert.equal(view.rowCount,1);
    assert.equal(view.authentication,"INVITED_MEMBER_SESSION");
    assert(!Object.hasOwn(view,"assetEvidenceHash"));
    assert.deepEqual(view.rows.map(row=>[row.position_id,row.client_id,row.security_code]),
      [["******",index===0?"CLI***001":"CLI***002",index===0?"SEC-ONE":"SEC-TWO"]]);
    assert(!Object.hasOwn(view.rows[0],"industry"));
  }
  await assert.rejects(query(unassigned),{status:403,code:"MEMBER_SECURITY_SCOPE_REQUIRED"});
  await assert.rejects(new V2Client({baseUrl,client:"cli"}).request("/security/member/scope"),{status:401});
  for(const path of ["/sync/targets/raw_positions/rows","/assets","/security/audits"])
    await assert.rejects(a.request(path),{status:403,code:"MEMBER_SECURITY_ROUTE_DENIED"});
  await assert.rejects(a.request("/security/member/query",{method:"POST",body:{clientId:"CLIENT-002"}}),{status:422});
  await assert.rejects(a.request("/security/member/query",{method:"POST",body:{},actorId:"user-data-owner"}),
    {message:"SESSION_ACTOR_OVERRIDE_FORBIDDEN"});
  const credential=readSessionCredential(a.sessionFile,baseUrl,"project-securities-lab");
  for(const [headers,code] of [[{},"CSRF_REQUIRED"],[{ "X-CSRF-Token":credential.csrfToken,
    "X-Actor-Id":"user-data-owner"},"MEMBER_SECURITY_SESSION_REQUIRED"]]) {
    const refused=await fetch(baseUrl+"/security/member/query",{method:"POST",headers:{
      "Content-Type":"application/json","X-Shuduo-Client":"cli",Cookie:credential.cookie,...headers,
    },body:"{}"});
    assert.equal(refused.status,403);
    assert.equal((await refused.json()).code,code);
  }
  const exportBody=previewAuditId=>({method:"POST",body:{previewAuditId}});
  await assert.rejects(b.request("/security/member/export",exportBody(first.auditId)),{status:409,code:"SECURITY_EXPORT_PREVIEW_CHANGED"});
  const attachment=await a.request("/security/member/export",exportBody(first.auditId));
  assert.doesNotMatch(attachment.csv,/CLIENT-|POS-|SEC-TWO|SEC-THREE|私有行业/);
  assert.match(attachment.csv,/\*{6},CLI\*{3}001,SEC-ONE/);
  const output=[], file=join(root,"holdings.csv");
  assert.equal(await runV2Cli(["security","member-export","--preview-audit-id",first.auditId,"--out-file",file],{},
    {client:a,output:value=>output.push(value),error:()=>{}}),0);
  assert.equal(readFileSync(file,"utf8"),attachment.csv);
  assert(!Object.hasOwn(JSON.parse(output[0]),"csv"));
  const mcp=JSON.parse(await handleV2Mcp({jsonrpc:"2.0",id:1,method:"tools/call",
    params:{name:"member_security_export",arguments:{previewAuditId:second.auditId}}},{client:b}));
  assert.match(mcp.result.structuredContent.csv,/CLI\*{3}002,SEC-TWO/);
  await b.request("/auth/logout",{method:"POST",body:{}});
  await assert.rejects(query(b),{status:401,code:"AUTHENTICATION_REQUIRED"});
  clock+=61*60*1000;
  await assert.rejects(a.request("/security/member/export",exportBody(first.auditId)),{status:403,code:"MEMBER_SECURITY_SCOPE_REQUIRED"});
  await assert.rejects(a.request("/sync/targets/raw_positions/rows"),{status:403,code:"MEMBER_SECURITY_ROUTE_DENIED"});
  const audits=f.store.list("security_audit","project-securities-lab");
  assert(audits.some(event=>event.action==="SECURE_EXPORT"&&event.actorId===f.members[0].id&&event.containsRowData===false));
  assert.doesNotMatch(JSON.stringify(audits),/SEC-ONE|SEC-TWO|SEC-THREE|owner@example/);
});

test("member scope configuration rejects local impersonation, unknown options and duplicate principals",()=>{
  const valid={userId:"11111111-1111-4111-8111-111111111111",assetId:"landing:demo",
    clientId:"CLIENT-001",expiresAt:"2026-11-30T10:00:00.000Z"};
  assert.equal(memberSecurityScopes({}),undefined);
  assert.equal(memberSecurityScopes({V2_LOCAL_DEVELOPMENT:"false",V2_INVITED_SECURITY_SCOPES:JSON.stringify([valid])}).size,1);
  for(const [local,scopes] of [["true",[valid]],["false",[valid,valid]],["false",[{...valid,role:"ADMIN"}]]])
    assert.throws(()=>memberSecurityScopes({V2_LOCAL_DEVELOPMENT:local,V2_INVITED_SECURITY_SCOPES:JSON.stringify(scopes)}),
      {code:"MEMBER_SECURITY_CONFIG_INVALID"});
  assert.throws(()=>createV2Server({env:{V2_LOCAL_DEVELOPMENT:"false",V2_INVITED_SECURITY_SCOPES:JSON.stringify([valid])},
    ingress:createFcIngress({publicHttpEnabled:true,memberSecurityEnabled:true,publicReadOnly:false})}),
  /只支持已启用的公开只读入口/);
});
