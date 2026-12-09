import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runSessionCli} from '../../bin/shuduo-session.mjs';
import {LocalArtifactStore} from '../../src/v2/artifact-store.mjs';
import {AuthManager} from '../../src/v2/auth.mjs';
import {V2Client} from '../../src/v2/client.mjs';
import {startCloudV2Listener} from '../../src/v2/cloud-server.mjs';
import {MemoryDataStateBackend} from '../../src/v2/data-state-replica.mjs';
import {MemorySnapshotBackend, ReplicatedMetadataStore} from '../../src/v2/metadata-replica.mjs';
import {PROJECT} from '../../src/v2/server.mjs';

test('a remote CLI recovers the read-only listener, logs in once and reads its saved identity', {timeout:8000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),'shuduo-invited-recovery-'));
  const file=join(root,'session.json');
  const backend=new MemorySnapshotBackend();
  const seed=await ReplicatedMetadataStore.open({backend, project:PROJECT, autoFlush:false});
  const account={email:'recovery-user@example.invalid',password:'Fictional-Cli!48'};
  const owner=new AuthManager({store:seed,project:PROJECT,env:{}}).bootstrapAdmin({
    ...account,displayName:'虚构恢复用户',
  });
  await seed.closeReplicated();

  let time=0,opens=0;
  const env={V2_FC_PUBLIC_HTTP_ENABLED:'true',V2_FC_PUBLIC_READ_ONLY:'true'};
  const listener=startCloudV2Listener(env,{
    root,port:0,host:'127.0.0.1',retryClock:()=>time,
    openMetadataBackend:async()=>{
      if(++opens===1)throw Object.assign(Error('Synthetic metadata outage'),{
        code:'MYSQL_CONNECT_RETRIES_EXHAUSTED',transient:true,
      });
      return backend;
    },
    createDataBackend:()=>new MemoryDataStateBackend(),
    createArtifactStore:()=>new LocalArtifactStore(join(root,'artifacts')),
    createRunner:()=>undefined,
  });
  t.after(async()=>{
    try { await listener.close(); } finally { rmSync(root,{recursive:true,force:true}); }
  });
  await once(listener.server,'listening');
  assert.equal(await listener.ready,undefined);

  const publicOrigin='https://recovery.example.invalid', baseUrl=publicOrigin+'/api/v2';
  const loopback='http://127.0.0.1:'+listener.server.address().port;
  env.V2_PUBLIC_ORIGIN=loopback;
  const events=[];
  // Only the two public login routes are mapped to loopback. Status, headers,
  // response bodies, session persistence and identity checks use the real handlers.
  const fetchImpl=async(url,options)=>{
    assert.ok([baseUrl+'/auth/session',baseUrl+'/auth/login'].includes(url));
    const path=new URL(url).pathname;
    const response=await fetch(loopback+path,options);
    assert.equal(response.url,loopback+path);
    Object.defineProperty(response,'url',{value:url});
    events.push(options.method+' '+response.status);
    return response;
  };
  const input={async *[Symbol.asyncIterator](){
    events.push('password');
    yield account.password;
  }};
  let saved,diagnostic;
  const result=await runSessionCli(['login','--base-url',baseUrl,'--file',file,'--email',account.email],{},{
    input,fetchImpl,wait:async ms=>{events.push('wait '+ms);time+=ms;},
    out:value=>{saved=JSON.parse(value);},error:value=>{diagnostic=value;},
  });
  assert.equal(result,0,diagnostic);
  assert.equal(saved.sessionSaved,true);
  const client=new V2Client({baseUrl,sessionFile:file,fetchImpl});
  const session=await client.request('/auth/session');
  assert.deepEqual(events,['GET 503','wait 60000','GET 200','password','POST 200','GET 200']);
  assert.equal(session.authenticated,true);
  assert.equal(session.user.id,owner.id);
  assert.equal(session.user.projectId,PROJECT);
  assert.equal(session.readOnly,true);
  assert.equal(opens,2);
});
