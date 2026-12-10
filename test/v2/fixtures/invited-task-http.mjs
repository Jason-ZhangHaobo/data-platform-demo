import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {MetadataStore} from '../../../src/v2/store.mjs';
import {createV2Server,PROJECT} from '../../../src/v2/server.mjs';
import {createFcIngress} from '../../../src/v2/fc-ingress.mjs';
import {seedContextDerivation} from './agent-context-derivation.mjs';

// Persisted fictional rows exercise both FC modes. No Worker or provider is
// contacted; assertions below check what this stored data can actually prove.
export async function invitedTaskHttpFixture(t,readOnly) {
  const root=mkdtempSync(join(tmpdir(),'invited-context-')),store=new MetadataStore(':memory:');
  const ownerEmail='owner@example.invalid',otherEmail='other@example.invalid',password='SyntheticInvite#2027';
  const now=Date.now(), effects=[];
  const forbidden=async()=>{effects.push('compute');throw Error('Unexpected compute');};
  const runner=Object.assign(forbidden,{durable:{prepare:forbidden,submit:forbidden,read:forbidden,cancel:forbidden}});
  const env={V2_LOCAL_DEVELOPMENT:'false',V2_ALLOW_INSECURE_PUBLIC_COOKIES:'true',V2_HOST:'127.0.0.1',
    V2_PUBLIC_ORIGIN:'https://fixture.invalid',V2_PROVISIONING_ONLY:'true',V2_PRIVATE_SMOKE_ENABLED:'true',
    ...(!readOnly?{V2_FC_PUBLIC_WRITE_SCOPE:'DEVELOPMENT_ONLY',V2_DURABLE_SQL_AGENT_ENABLED:'true',
      V2_PUBLIC_DEVELOPMENT_STARTS_AT:new Date(now-60000).toISOString(),V2_PUBLIC_DEVELOPMENT_EXPIRES_AT:new Date(now+3600000).toISOString(),
      V2_BOOTSTRAP_ADMIN_EMAIL:ownerEmail}:{})};
  const app=createV2Server({root,store,env,runner,generator:forbidden,intentPlanner:forbidden,
    ingress:createFcIngress({publicHttpEnabled:true,publicReadOnly:readOnly})});
  app.auth.bootstrapAdmin({email:otherEmail,password,displayName:'其他管理员'});
  let owner;
  if (readOnly) {
    const issuerSession=app.auth.login({email:otherEmail,password});
    const issuer=app.auth.sessionFromHeaders({cookie:'shuduo_session='+issuerSession.rawToken});
    const invite=app.auth.createInvitation(issuer,{email:ownerEmail,role:'ENGINEER'});
    owner=app.auth.redeemInvitation({inviteCode:invite.inviteCode,displayName:'原工程师',password}).user;
  } else owner=app.auth.bootstrapAdmin({email:ownerEmail,password,displayName:'原创建者'});
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.dispose();store.close();rmSync(root,{recursive:true,force:true});});
  const base='http://127.0.0.1:'+app.server.address().port+'/api/v2';
  async function call(path,cookie,body,headers={}) {
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{origin:env.V2_PUBLIC_ORIGIN,
      'content-type':'application/json','x-shuduo-client':'workbench',...(cookie?{cookie}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:r.status,body:await r.json(),cookie:r.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')};
  }
  const logged=await call('/auth/login',null,{email:ownerEmail,password});
  assert.equal(logged.status,200);
  assert.equal(logged.body.readOnly,readOnly);
  assert.equal(logged.body.role,readOnly?'ENGINEER':'ADMIN');
  const other=await call('/auth/login',null,{email:otherEmail,password});assert.equal(other.status,200);
  function seed(contextId) {
    const f=seedContextDerivation(store,PROJECT,{actorId:owner.id,contextId});
    const task=store.update('agent',f.task.id,PROJECT,{initialSql:'SELECT 1',message:'请按登记口径核对 '+contextId+' 的客户资产',
      executionMode:'DURABLE_SQL_AGENT_V1',stage:'SUCCEEDED',error:'SYNTHETIC_PRIVATE_ERROR_TEXT'});
    const run=store.update('run',f.run.id,PROJECT,{mode:'DURABLE_REMOTE_SUBMISSION',isolation:'FUNCTION_PROCESS',
      stage:'COMPLETED',finishedAt:new Date().toISOString(),remoteSubmission:{prepared:{job:{jobId:f.run.id,privateField:'SYNTHETIC_PRIVATE_JOB'}}}});
    const key=randomUUID();store.deduplicate(PROJECT+':durable-agent:'+owner.id+':'+key,'fixture',()=>task);
    return {...f,task,run,key,path:'/agent/tasks/'+task.id+'/chat-context'};
  }
  return {base,store,owner,call,seed,cookie:logged.cookie,csrf:logged.body.csrfToken,other:other.cookie,effects};
}
