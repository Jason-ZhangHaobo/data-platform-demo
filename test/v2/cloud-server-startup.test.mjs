import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalArtifactStore } from "../../src/v2/artifact-store.mjs";
import { AuthManager } from "../../src/v2/auth.mjs";
import { createCloudV2Application, startCloudV2Listener } from "../../src/v2/cloud-server.mjs";
import { emptyDataState, MemoryDataStateBackend } from "../../src/v2/data-state-replica.mjs";
import { MemorySnapshotBackend, ReplicatedMetadataStore } from "../../src/v2/metadata-replica.mjs";
import { OssDataStateBackend } from "../../src/v2/oss-data-state-backend.mjs";
import { PROJECT } from "../../src/v2/server.mjs";

const cloudEnv = { V2_FC_PUBLIC_HTTP_ENABLED: "true", V2_FC_PUBLIC_READ_ONLY: "true" };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "shuduo-cloud-startup-"));
  mkdirSync(join(root, "web-dist"));
  writeFileSync(join(root, "web-dist", "index.html"), "<html>Fictional cloud startup</html>");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, createArtifactStore: () => new LocalArtifactStore(join(root, "artifacts")) };
}
async function closeApp({ app, stateCoordinator }) {
  app.server.closeAllConnections();
  await new Promise(resolve => app.server.close(resolve));
  await stateCoordinator.closeReplicated({ closeDataStores: true });
}

test("cloud startup overlaps only the Worker read and waits for persistence and verification before returning the app", { timeout: 5000 }, async t => {
  const options = fixture(t), metadata = new MemorySnapshotBackend(), dataBackend = new MemoryDataStateBackend();
  const seed = await ReplicatedMetadataStore.open({ backend: metadata, project: PROJECT, autoFlush: false });
  const prior = seed.create("run", PROJECT, { status: "RUNNING" });
  await seed.closeReplicated();
  const events = [];
  const mysql = Promise.withResolvers(), oss = Promise.withResolvers(), worker = Promise.withResolvers(),
    enteredOss = Promise.withResolvers(), prefetched = Promise.withResolvers(), flush = Promise.withResolvers(),
    enteredFlush = Promise.withResolvers(), enteredMysql = Promise.withResolvers();
  t.after(() => { for (const gate of [mysql, oss, worker, flush]) gate.resolve(); });
  const readMeta = metadata.load.bind(metadata);
  metadata.load = project => { events.push("metadata"); return readMeta(project); };
  const readOss = dataBackend.load.bind(dataBackend);
  dataBackend.load = async project => {
    events.push("oss"); enteredOss.resolve();
    await oss.promise;
    events.push("oss-restored");
    return readOss(project);
  };
  const commit = metadata.compareAndSwap.bind(metadata);
  metadata.compareAndSwap = async (...args) => {
    events.push("flush"); enteredFlush.resolve();
    await flush.promise;
    return commit(...args);
  };
  const runner = () => assert.fail("Startup must not execute Spark");
  runner.descriptor = { isolation: "REMOTE_FUNCTION", publicWriteEnabled: false };
  runner.prepareVerification = async () => {
    events.push("worker-read");
    await worker.promise;
    events.push("worker-prefetched"); prefetched.resolve();
    return () => {
      events.push("worker-verified");
      runner.descriptor.healthVerified = true;
      runner.descriptor.publicWriteEnabled = true;
    };
  };
  let returned = false;
  const starting = createCloudV2Application(cloudEnv, {
    ...options,
    openMetadataBackend: async () => { events.push("mysql"); enteredMysql.resolve(); await mysql.promise; return metadata; },
    createDataBackend: () => dataBackend,
    createRunner: () => runner,
  }).then(value => { returned = true; return value; });
  await enteredMysql.promise;
  assert.deepEqual(events, ["worker-read", "mysql"]);
  mysql.resolve();
  await enteredOss.promise;
  worker.resolve();
  await prefetched.promise;
  assert.deepEqual(events, ["worker-read", "mysql", "metadata", "oss", "worker-prefetched"]);
  assert.equal(runner.descriptor.healthVerified, undefined);
  oss.resolve();
  await enteredFlush.promise;
  assert.deepEqual(events, ["worker-read", "mysql", "metadata", "oss", "worker-prefetched", "oss-restored", "worker-verified", "flush"]);
  assert.equal(returned, false);
  flush.resolve();
  const boot = await starting, { app, timing } = boot;
  t.after(() => closeApp(boot));
  assert.equal(app.server.listening, false);
  assert.equal(app.store.get("run", prior.id, PROJECT).status, "INTERRUPTED");
  assert.ok(["applicationModuleLoadMs", "workerEvidenceReadMs", "mysqlOpenMs", "metadataRestoreMs", "dataStateRestoreMs", "workerReadyMs", "initialFlushMs"]
    .every(phase => Number.isSafeInteger(timing[phase])));
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + app.server.address().port;
  assert.equal(await (await fetch(base + "/v2/")).text(), "<html>Fictional cloud startup</html>");
  const denied = await fetch(base + "/api/v2/agent/tasks", { method: "POST", body: "{}" });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "PUBLIC_READ_ONLY");
});

test("early public shell and catalog are readable while the application module is still loading", {timeout:5000}, async t=>{
  const options=fixture(t), load=Promise.withResolvers(), entered=Promise.withResolvers();
  let restores=0;
  const listener=startCloudV2Listener(cloudEnv,{...options,port:0,host:"127.0.0.1",
    loadApplication:async()=>{
      entered.resolve();
      await load.promise;
      return import("../../src/v2/cloud-application.mjs");
    },
    openMetadataBackend:async()=>{restores++;return new MemorySnapshotBackend();},
    createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{load.resolve();await listener.close();});
  await once(listener.server,"listening");
  await entered.promise;
  const base="http://127.0.0.1:"+listener.server.address().port;
  const html=await fetch(base+"/v2/");
  assert.equal(await html.text(),"<html>Fictional cloud startup</html>");
  assert.match(html.headers.get("server-timing"),/shuduo_index_opening/);
  assert.ok((await (await fetch(base+"/api/v2/contexts")).json()).some(context=>context.id==="holdings-t1"));
  assert.equal((await fetch(base+"/api/v2/auth/session")).status,503);
  assert.equal((await fetch(base+"/api/v2/agent/tasks",{method:"POST",body:"{}"})).status,403);
  assert.equal(restores,0);
  load.resolve();
  const ready=await listener.ready;
  assert.equal(restores,1);
  assert.ok(Number.isSafeInteger(ready.timing.applicationModuleLoadMs));
  const session=await (await fetch(base+"/api/v2/auth/session")).json();
  assert.equal(session.authenticated,false);
  assert.equal(session.readOnly,true);
});

test("an unreachable MySQL keeps only the public preview and restores the original session after one shared retry", {timeout:8000}, async t=>{
  const options=fixture(t), metadata=new MemorySnapshotBackend(), retry=Promise.withResolvers();
  const seed=await ReplicatedMetadataStore.open({backend:metadata,project:PROJECT,autoFlush:false});
  const auth=new AuthManager({store:seed,project:PROJECT,env:{}});
  const credentials={email:"outage-owner@example.invalid",password:"SyntheticStartup!2026"};
  const owner=auth.bootstrapAdmin({...credentials,displayName:"虚构持仓开发者"});
  const task=seed.create("agent",PROJECT,{submittedBy:owner.id,status:"SUCCEEDED",message:"虚构持仓"});
  const {cookies}=auth.sessionResponse(auth.login(credentials),true);
  await seed.closeReplicated();
  let time=0,opens=0;
  const unavailable=Object.assign(Error("PRIVATE_MYSQL_HOST_FIXTURE"),{code:"MYSQL_CONNECT_RETRIES_EXHAUSTED",transient:true});
  const env={...cloudEnv,V2_PRIVATE_SMOKE_ENABLED:"true",V2_PROVISIONING_ONLY:"true"};
  const listener=startCloudV2Listener(env,{...options,port:0,host:"127.0.0.1",retryClock:()=>time,
    openMetadataBackend:async()=>{
      opens++;
      if(opens===1)throw unavailable;
      await retry.promise;
      return metadata;
    },createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{retry.resolve();await listener.close();});
  await once(listener.server,"listening");
  assert.equal(await listener.ready,undefined);
  const base="http://127.0.0.1:"+listener.server.address().port;
  env.V2_PUBLIC_ORIGIN=base;
  const path="/api/v2/status?include=session";
  const headers={"x-shuduo-client":"workbench",cookie:cookies.map(value=>value.split(";",1)[0]).join("; ")};
  const read=(target,init={})=>fetch(base+target,{signal:AbortSignal.timeout(3800),...init});
  const privateStatus={method:"POST",headers:{"x-fc-control-path":"/invoke","content-type":"application/octet-stream"},
    body:JSON.stringify({operation:"PRIVATE_STATUS_V1"})};
  for(const entry of ["/v2","/v2/","/v2/?module=agent-center&task="+task.id])assert.match(await (await read(entry,{headers})).text(),/Fictional cloud startup/);
  const contexts=await (await read("/api/v2/contexts?view=agent")).json();
  assert.ok(contexts.some(value=>value.id==="holdings-t1"));
  for(const [target,init] of [[path,{headers}],["/api/v2/agent/tasks/"+task.id,{headers}],
    ["/api/v2/auth/login",{method:"POST",body:JSON.stringify(credentials)}],["/invoke",privateStatus]]){
    const response=await read(target,init);
    assert.equal(response.status,503);
    assert.equal(response.headers.get("retry-after"),"60");
    assert.equal(response.headers.get("set-cookie"),null);
    const raw=await response.text();
    assert.equal(JSON.parse(raw).code,"CLOUD_STARTUP_UNAVAILABLE");
    assert.doesNotMatch(raw,/PRIVATE_MYSQL_HOST_FIXTURE|虚构持仓/);
  }
  assert.equal((await read("/api/v2/agent/tasks",{method:"POST",body:"{}"})).status,403);
  assert.equal(opens,1);
  time=60_000;
  assert.equal((await read("/v2/")).status,200);
  assert.equal((await read("/api/v2/contexts?view=agent")).status,200);
  assert.equal(opens,1);
  const firstArrival=once(listener.server,"request");
  const event=read("/invoke",privateStatus);
  event.catch(()=>{});
  await firstArrival;
  const restoredIdentity=read(path,{headers});
  restoredIdentity.catch(()=>{});
  const page=await read("/v2/");
  assert.equal(page.status,200);
  assert.equal(opens,2);
  retry.resolve();
  const [delivered,authenticated]=await Promise.all([event,restoredIdentity]);
  assert.equal(delivered.status,200);
  assert.equal(authenticated.status,200);
  const {session}=await authenticated.json();
  assert.equal(session.user.id,owner.id);
  assert.equal(session.readOnly,true);
  assert.equal((await read("/api/v2/agent/tasks/"+task.id)).status,401);
  assert.equal((await (await read("/api/v2/agent/tasks/"+task.id,{headers})).json()).id,task.id);
  assert.equal((await read("/api/v2/agent/tasks",{method:"POST",headers,body:"{}"})).status,403);
  assert.equal(listener.server.listenerCount("request"),1);
});

test("the anonymous CLI session read can start one shared recovery after the MySQL cooldown", { timeout: 8000 }, async t => {
  const options = fixture(t), gate = Promise.withResolvers(), reopening = Promise.withResolvers();
  const env = { ...cloudEnv };
  let time = 0, opens = 0;
  const listener = startCloudV2Listener(env, {
    ...options, host: "127.0.0.1", port: 0, retryClock: () => time,
    openMetadataBackend: async () => {
      if (++opens === 1) throw Object.assign(Error("Fictional MySQL outage"), {
        code: "MYSQL_CONNECT_RETRIES_EXHAUSTED", transient: true,
      });
      reopening.resolve();
      await gate.promise;
      return new MemorySnapshotBackend();
    },
    createDataBackend: () => new MemoryDataStateBackend(), createRunner: () => undefined,
  });
  t.after(async () => { gate.resolve(); await listener.close(); });
  await once(listener.server, "listening");
  assert.equal(await listener.ready, undefined);
  const base = "http://127.0.0.1:" + listener.server.address().port;
  env.V2_PUBLIC_ORIGIN = base;
  const path = "/api/v2/auth/session", combined = "/api/v2/status?include=session";
  const cli = { "x-shuduo-client": "cli" }, workbench = { "x-shuduo-client": "workbench" };
  const read = (target, init = {}) => fetch(base + target, { signal: AbortSignal.timeout(3800), ...init });
  const cooling = await read(path, { headers: cli });
  assert.equal(cooling.status, 503);
  assert.equal(cooling.headers.get("retry-after"), "60");
  assert.equal((await cooling.json()).code, "CLOUD_STARTUP_UNAVAILABLE");

  time = 60_000;
  for (const [target, headers] of [
    [path, {}], [path, workbench], [combined, cli], [path + "?probe=1", cli], [path + "/", cli],
    [path, { ...cli, cookie: "" }], [path, { ...cli, cookie: "session=fixture" }],
    [path, { ...cli, authorization: "" }], [path, { ...cli, authorization: "Bearer fixture" }],
  ]) {
    const denied = await read(target, { headers });
    assert.equal(denied.status, 503);
    assert.equal((await denied.json()).code, "CLOUD_STARTUP_UNAVAILABLE");
    assert.equal(denied.headers.get("set-cookie"), null);
  }
  assert.equal((await read(path, { method: "POST", headers: cli })).status, 403);
  assert.equal((await read(path, { headers: { ...cli, origin: "https://other.invalid" } })).status, 403);
  assert.equal((await read(path, { headers: { ...cli, "x-project-id": "foreign-project" } })).status, 403);
  assert.equal(opens, 1);

  const guestRead = read(path, { headers: cli });
  assert.equal(await Promise.race([reopening.promise.then(() => "started"), guestRead.then(() => "returned")]), "started");
  const arrival = once(listener.server, "request");
  const combinedRead = read(combined, { headers: workbench });
  await arrival;
  const excess = await read(path, { headers: cli });
  assert.equal(excess.status, 503);
  assert.equal((await excess.json()).code, "CLOUD_STARTUP_PENDING");
  assert.equal((await read("/v2/")).status, 200);
  gate.resolve();

  const [guest, status] = await Promise.all([guestRead, combinedRead]);
  assert.equal(guest.status, 200);
  assert.equal(guest.headers.get("set-cookie"), null);
  const session = await guest.json();
  assert.equal(session.authenticated, false);
  assert.equal(session.readOnly, true);
  assert.deepEqual(session, await (await read(path)).json());
  assert.equal(status.status, 200);
  assert.deepEqual((await status.json()).session, session);
  assert.equal(opens, 2);
});

test("a failed prefetched Worker check preserves restored read-only state", async t => {
  const options = fixture(t);
  const runner = () => assert.fail("Startup must not execute Spark");
  runner.descriptor = { isolation: "REMOTE_FUNCTION", healthVerified: false };
  runner.prepareVerification = async () => { throw Object.assign(Error("test evidence unavailable"), { code: "REMOTE_SPARK_NOT_READY" }); };
  const boot = await createCloudV2Application(cloudEnv, {
    ...options, openMetadataBackend: async () => new MemorySnapshotBackend(),
    createDataBackend: () => new MemoryDataStateBackend(), createRunner: () => runner,
  });
  t.after(() => closeApp(boot));
  const { app } = boot;
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + app.server.address().port;
  assert.equal((await fetch(base + "/v2/")).status, 200);
  const session = await (await fetch(base + "/api/v2/auth/session")).json();
  assert.equal(session.authenticated, false);
  assert.equal(session.readOnly, true);
});

test("a persistence failure never commits prefetched Worker readiness and closes the opened backends", async t => {
  const options = fixture(t), metadata = new MemorySnapshotBackend();
  const closed = [];
  metadata.close = async () => { closed.push("metadata"); };
  const runner = () => assert.fail("Startup must not execute Spark");
  runner.prepareVerification = async () => () => assert.fail("Failed startup must not mark the Worker ready");
  const failure = Error("Fictional state restore failure");
  await assert.rejects(createCloudV2Application(cloudEnv, {
    ...options, openMetadataBackend: async () => metadata, createRunner: () => runner,
    createDataBackend: () => ({
      load: async () => { throw failure; },
      close: async () => { closed.push("oss"); },
    }),
  }), failure);
  assert.deepEqual(closed.sort(), ["metadata", "oss"]);
});

test("the read-only listener serves the same public files with a returning session during recovery", {timeout:5000}, async t => {
  const options = fixture(t), gate = Promise.withResolvers();
  const metadata = new MemorySnapshotBackend();
  const seed = await ReplicatedMetadataStore.open({backend:metadata,project:PROJECT,autoFlush:false});
  const auth = new AuthManager({store:seed,project:PROJECT,env:{}});
  const credentials = {email:"returning-engineer@example.invalid",password:"SyntheticReturning!2026"};
  const owner = auth.bootstrapAdmin({...credentials,displayName:"虚构回访工程师"});
  const session = auth.sessionResponse(auth.login(credentials),true);
  await seed.closeReplicated();
  mkdirSync(join(options.root, "web-dist", "assets"));
  writeFileSync(join(options.root, "web-dist", "assets", "index-FictionalHash.js"), "export const sample = true;");
  const env = {...cloudEnv,V2_PROVISIONING_ONLY:"true",V2_PRIVATE_SMOKE_ENABLED:"true"};
  const listener = startCloudV2Listener(env,{...options,port:0,host:"127.0.0.1",
    openMetadataBackend:async()=>{await gate.promise;return metadata;},
    createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{gate.resolve();await listener.close();});
  await once(listener.server,"listening");
  const base = "http://127.0.0.1:" + listener.server.address().port;
  env.V2_PUBLIC_ORIGIN = base;
  const read = (path,init) => fetch(base+path,init);
  const html = await read("/v2/?module=agent-center");
  assert.equal(await html.text(),"<html>Fictional cloud startup</html>");
  assert.equal(html.headers.get("cache-control"),"no-cache");
  assert.match(html.headers.get("server-timing"),/^shuduo_index_opening;dur=\d+\.\d$/);
  const script=await read("/v2/assets/index-FictionalHash.js",{headers:{origin:base}});
  assert.equal(await script.text(),"export const sample = true;");
  assert.match(script.headers.get("cache-control"),/immutable/);
  assert.equal(script.headers.get("server-timing"),null);
  const catalog=await (await read("/api/v2/contexts")).json();
  assert.ok(catalog.some(context=>context.id==="holdings-t1"));
  const compactPath = "/api/v2/contexts?view=agent";
  const compactInit = { headers: { "accept-encoding": "gzip" }, signal: AbortSignal.timeout(1000) };
  const compactOpening = await read(compactPath, compactInit);
  assert.equal(compactOpening.status, 200);
  assert.equal(compactOpening.headers.get("content-encoding"), "gzip");
  assert.equal(compactOpening.headers.get("cache-control"), "no-store");
  const compactCatalog = await compactOpening.json();
  assert.deepEqual(compactCatalog.map(context=>context.id), catalog.map(context=>context.id));
  assert.ok(compactCatalog.every(context=>!Object.hasOwn(context,"referenceSql") &&
    context.tables.every(table=>!Object.hasOwn(table,"rows"))));
  const [sessionCookie,csrfCookie]=session.cookies.map(cookie=>cookie.split(";",1)[0]);
  const returning={headers:{cookie:[sessionCookie,csrfCookie].join("; ")},signal:AbortSignal.timeout(1000)};
  const returningPage=await read("/v2/?module=agent-center",{
    ...returning,headers:{cookie:csrfCookie},
  });
  assert.equal(await returningPage.text(),"<html>Fictional cloud startup</html>");
  assert.equal(returningPage.headers.get("set-cookie"),null);
  const returningScript=await read("/v2/assets/index-FictionalHash.js",returning);
  assert.equal(await returningScript.text(),"export const sample = true;");
  assert.deepEqual(await (await read("/api/v2/contexts",returning)).json(),catalog);
  const pendingDeepLink=await read("/v2/?module=agent-center&task=00000000-0000-4000-8000-000000000001",returning);
  assert.equal(await pendingDeepLink.text(),"<html>Fictional cloud startup</html>");
  for (const [path,headers] of [["/v2/",{origin:"https://wrong.example"}],
    ["/api/v2/contexts",{"x-project-id":"different-project"}],["/api/v2/internal/status",{}],["/v2/%69ndex",{}]]) {
    const denied=await read(path,{headers});
    assert.ok([403,404].includes(denied.status));
  }
  for (const path of ["/api/v2/status?include=session","/api/v2/auth/session","/api/v2/agent/tasks"]) {
    const pending = await read(path,returning);
    assert.equal(pending.status,503);
    assert.equal(pending.headers.get("server-timing"),null);
    assert.equal(pending.headers.get("retry-after"),"1");
    assert.equal((await pending.json()).code,"CLOUD_STARTUP_PENDING");
  }
  assert.equal((await read("/api/v2/agent/tasks",{method:"POST",body:"{}"})).status,403);
  let eventSettled=false;
  const event=read("/invoke",{method:"POST",headers:{"x-fc-control-path":"/invoke","content-type":"application/octet-stream"},
    body:JSON.stringify({operation:"PRIVATE_STATUS_V1"})}).then(value=>{eventSettled=true;return value;});
  // The private event still waits for recovered state.
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(eventSettled,false);
  gate.resolve();
  const boot = await listener.ready;
  assert.equal(boot.app.server,listener.server);
  assert.equal(listener.server.listenerCount("request"),1);
  const readyPage=await read("/v2/?module=agent-center");
  assert.equal(await readyPage.text(),"<html>Fictional cloud startup</html>");
  assert.match(readyPage.headers.get("server-timing"),/^shuduo_index_ready;dur=\d+\.\d$/);
  assert.deepEqual(await (await read("/api/v2/contexts")).json(),catalog);
  const compactReady = await read(compactPath, compactInit);
  assert.equal(compactReady.headers.get("content-encoding"), "gzip");
  assert.equal(compactReady.headers.get("content-length"), compactOpening.headers.get("content-length"));
  assert.deepEqual(await compactReady.json(), compactCatalog);
  const delivered=await event;
  assert.equal(delivered.status,200);
  assert.equal((await delivered.json()).mode,"PRIVATE_CONTROL_PLANE");
  const authenticated=await (await read("/api/v2/auth/session",{headers:returning.headers})).json();
  assert.equal(authenticated.authenticated,true);
  assert.equal(authenticated.user.id,owner.id);
  assert.equal(authenticated.readOnly,true);
  const guest=await (await read("/api/v2/auth/session")).json();
  assert.equal(guest.authenticated,false);
  assert.equal(guest.readOnly,true);
  assert.equal((await read("/api/v2/agent/tasks",{method:"POST",headers:returning.headers,body:"{}"})).status,403);
});

test("a bounded startup identity read waits for recovered state and releases disconnected capacity", {timeout:5000}, async t => {
  const options = fixture(t), gate = Promise.withResolvers();
  const metadata = new MemorySnapshotBackend();
  const seed = await ReplicatedMetadataStore.open({backend:metadata,project:PROJECT,autoFlush:false});
  const auth = new AuthManager({store:seed,project:PROJECT,env:{}});
  const credentials = {email:"startup-waiter@example.invalid",password:"SyntheticStartup!2026"};
  const owner = auth.bootstrapAdmin({...credentials,displayName:"虚构回访顾问"});
  const {cookies}=auth.sessionResponse(auth.login(credentials),true);
  await seed.closeReplicated();
  const env={...cloudEnv};
  const listener=startCloudV2Listener(env,{...options,port:0,host:"127.0.0.1",
    openMetadataBackend:async()=>{await gate.promise;return metadata;},
    createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{gate.resolve();await listener.close();});
  await once(listener.server,"listening");
  const base="http://127.0.0.1:"+listener.server.address().port;
  env.V2_PUBLIC_ORIGIN=base;
  const path="/api/v2/status?include=session";
  const headers={"x-shuduo-client":"workbench",cookie:cookies.map(cookie=>cookie.split(";",1)[0]).join("; ")};
  const requests=[];
  const seen = () => new Promise(resolve => listener.server.once("request", (_req,res)=>resolve(res)));
  for(let i=0;i<2;i++){
    const arrived=seen(), controller=new AbortController();
    const response=fetch(base+path,{headers,signal:controller.signal});
    response.catch(()=>{});
    requests.push({controller,response,res:await arrived});
  }
  assert.ok(requests.every(({res})=>!res.headersSent));
  for(const target of [path,"/api/v2/auth/session","/api/v2/agent/tasks",path+"&extra=1"]){
    const pending=await fetch(base+target,{headers,signal:AbortSignal.timeout(600)});
    assert.equal(pending.status,503);
    assert.equal((await pending.json()).code,"CLOUD_STARTUP_PENDING");
  }
  const closed=once(requests[0].res,"close");
  requests[0].controller.abort();
  await closed;
  await assert.rejects(requests[0].response,{name:"AbortError"});
  const arrived=seen();
  const replacement=fetch(base+path,{headers,signal:AbortSignal.timeout(2000)});
  const third=await arrived;
  assert.equal(third.headersSent,false);
  gate.resolve();
  await listener.ready;
  for(const read of [requests[1].response,replacement]){
    const response=await read;
    assert.equal(response.status,200);
    assert.equal(response.headers.get("cache-control"),"no-store");
    const {session}=await response.json();
    assert.equal(session.authenticated,true);
    assert.equal(session.user.id,owner.id);
    assert.equal(session.readOnly,true);
  }
});

test("the read-only cloud listener cold-starts from the original OSS state and returns the authenticated record", {
  timeout:10000,
}, async t=>{
  const key="data-platform-v2/state/fictional-startup.json", basePath="/"+key;
  const slot=revision=>basePath+".revisions/"+revision+".json";
  const digest=value=>createHash("sha256").update(value).digest("hex");
  const hash=(revision,payload)=>digest(revision+"\n"+JSON.stringify(payload));
  // Encode the original wire layout independently of today's empty snapshot.
  const genesis={format:"shuduo-data-state/v1",projectId:PROJECT,tables:{
    landingRows:[],streamEvents:[],streamState:[],streamCheckpoints:[],
    serviceSnapshots:[],customerAssets:[],reportSnapshots:[],
  }};
  const reportId="fictional-wealth-report", reportRows=[{client_id:"FICTIONAL-CLIENT",total_assets:"1750.00"}];
  const storedRow={id:reportId,asset_id:"fictional-assets",content_hash:digest(JSON.stringify(reportRows)),
    row_count:1,rows_json:JSON.stringify(reportRows),created_at:"2026-09-10T00:00:00Z"};
  const first=structuredClone(genesis), latest=emptyDataState(PROJECT);
  latest.tables.reportSnapshots.push(storedRow);
  const envelope=(revision,previousHash,payload)=>JSON.stringify({
    format:"shuduo-data-state-envelope/v1",revision,previousHash,payload,
  });
  const revisionOne=envelope(1,hash(0,genesis),first);
  const scenarios=[
    {name:"missing legacy anchor",keepAnchor:false,corrupt:false},
    {name:"retained legacy anchor",keepAnchor:true,corrupt:false},
    {name:"broken successor chain",keepAnchor:false,corrupt:true},
  ];
  for(const {name,keepAnchor,corrupt} of scenarios)await t.test(name,async child=>{
    const options=fixture(child), metadata=new MemorySnapshotBackend();
    const seed=await ReplicatedMetadataStore.open({backend:metadata,project:PROJECT,autoFlush:false});
    const auth=new AuthManager({store:seed,project:PROJECT,env:{}});
    const credentials={email:"fictional-oss-engineer@example.invalid",password:"SyntheticStartup!2026"};
    const owner=auth.bootstrapAdmin({...credentials,displayName:"虚构证券工程师"});
    const task=seed.create("agent",PROJECT,{submittedBy:owner.id,status:"SUCCEEDED",message:"虚构证券持仓 T+1"});
    const {cookies}=auth.sessionResponse(auth.login(credentials),true);
    await seed.closeReplicated();

    const objects=new Map([[slot(1),revisionOne],
      [slot(2),envelope(2,corrupt?hash(0,genesis):hash(1,first),latest)]]);
    if(keepAnchor)objects.set(basePath,revisionOne);
    const saved=[...objects], entered=Promise.withResolvers(), release=Promise.withResolvers(), requests=[];
    const config={bucket:"synthetic-startup-bucket",endpoint:"oss-cn-hangzhou-internal.aliyuncs.com",key,maxBytes:1024*1024,
      credentials:{accessKeyId:"fictional-key",accessKeySecret:"fictional-secret"}};
    const backend=new OssDataStateBackend(config,async(url,opts)=>{
      const path=new URL(url).pathname;
      requests.push({path,method:opts.method});
      assert.equal(opts.method,"GET","readonly recovery must not rewrite OSS objects");
      if(path===basePath){entered.resolve();await release.promise;}
      return objects.has(path)?new Response(objects.get(path)):new Response("",{status:404});
    });
    const listener=startCloudV2Listener({...cloudEnv},{...options,port:0,host:"127.0.0.1",
      openMetadataBackend:async()=>metadata,createDataBackend:()=>backend,createRunner:()=>undefined});
    child.after(async()=>{release.resolve();await listener.close();});
    // The known failing control may complete before the HTTP response finishes.
    listener.ready.catch(()=>{});
    await Promise.all([once(listener.server,"listening"),entered.promise]);
    const base="http://127.0.0.1:"+listener.server.address().port;
    const headers={"x-shuduo-client":"workbench",cookie:cookies.map(cookie=>cookie.split(";",1)[0]).join("; ")};
    const read=async(path,init={})=>fetch(base+path,{...init,signal:AbortSignal.timeout(4000)});
    assert.equal(await (await read("/v2/?module=agent-center",{headers})).text(),"<html>Fictional cloud startup</html>");
    const arrived=once(listener.server,"request");
    const waiting=read("/api/v2/status?include=session",{headers});
    waiting.catch(()=>{});
    const [,response]=await arrived;
    assert.equal(response.headersSent,false);
    release.resolve();
    if(corrupt){
      await assert.rejects(listener.ready,{code:"CLOUD_DATA_STATE_INVALID_CHAIN"});
      await assert.rejects(waiting);
      assert.equal(listener.server.listening,false);
    }else{
      const boot=await listener.ready;
      const reply=await waiting;
      assert.equal(reply.status,200);
      assert.equal(reply.headers.get("cache-control"),"no-store");
      const {session}=await reply.json();
      assert.equal(session.authenticated,true);
      assert.equal(session.user.id,owner.id);
      assert.equal(session.readOnly,true);
      assert.deepEqual(boot.app.reportStore.read(reportId).rows,reportRows);
      assert.equal(boot.app.reportStore.read(reportId).contentHash,storedRow.content_hash);
      assert.equal(boot.stateCoordinator.replicationStatus().dataState.remoteRevision,2);
      const path="/api/v2/agent/tasks/"+task.id;
      assert.equal((await read(path)).status,401);
      const ownerRead=await read(path,{headers});
      assert.equal(ownerRead.status,200);
      assert.equal((await ownerRead.json()).id,task.id);
      const denied=await read("/api/v2/agent/tasks",{method:"POST",headers,body:"{}"});
      assert.equal(denied.status,403);
      assert.equal((await denied.json()).code,"PUBLIC_READ_ONLY");
    }
    const readOrder=keepAnchor?[basePath,slot(2)]:[basePath,slot(1),slot(2)];
    assert.deepEqual(requests.slice(0,readOrder.length).map(({path})=>path),readOrder);
    assert.deepEqual([...objects],saved);
  });
});

test("an unfinished startup releases the combined read with the existing retry response", {timeout:5000}, async t => {
  const options=fixture(t), gate=Promise.withResolvers();
  const listener=startCloudV2Listener(cloudEnv,{...options,port:0,host:"127.0.0.1",
    openMetadataBackend:async()=>{await gate.promise;return new MemorySnapshotBackend();},
    createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{gate.resolve();await listener.close();});
  await once(listener.server,"listening");
  const base="http://127.0.0.1:"+listener.server.address().port;
  const response=await fetch(base+"/api/v2/status?include=session",{
    headers:{"x-shuduo-client":"workbench"},signal:AbortSignal.timeout(3800),
  });
  assert.equal(response.status,503);
  assert.equal(response.headers.get("retry-after"),"1");
  assert.equal((await response.json()).code,"CLOUD_STARTUP_PENDING");
});

test("private and writable configurations bind after recovery and failed early listeners close", {timeout:5000}, async t => {
  const options=fixture(t);
  for (const env of [{V2_FC_PUBLIC_HTTP_ENABLED:"false"},{...cloudEnv,V2_FC_PUBLIC_READ_ONLY:"false"}]) {
    const gate=Promise.withResolvers();
    const listener=startCloudV2Listener(env,{...options,port:0,host:"127.0.0.1",
      openMetadataBackend:async()=>{await gate.promise;return new MemorySnapshotBackend();},
      createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
    t.after(async()=>{gate.resolve();await listener.close();});
    assert.equal(listener.server.listening,false);
    gate.resolve();
    await listener.ready;
    assert.equal(listener.server.listening,true);
    await listener.close();
  }
  const gate=Promise.withResolvers(), failure=Error("fictional restore failure");
  const listener=startCloudV2Listener(cloudEnv,{...options,port:0,host:"127.0.0.1",
    openMetadataBackend:()=>gate.promise,createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{gate.reject(failure);await listener.close();});
  const rejected=assert.rejects(listener.ready,failure);
  await once(listener.server,"listening");
  const requested=once(listener.server,"request");
  const event=fetch("http://127.0.0.1:"+listener.server.address().port+"/invoke",{
    method:"POST",headers:{"x-fc-control-path":"/invoke","content-type":"application/octet-stream"},body:"{}",
  });
  const notAcknowledged=assert.rejects(event);
  await requested;
  gate.reject(failure);
  await rejected;
  await notAcknowledged;
  assert.equal(listener.server.listening,false);
  await listener.close();

  const opening=Promise.withResolvers(), remaining=Promise.withResolvers(), metadata=new MemorySnapshotBackend();
  let closes=0;
  metadata.close=async()=>{closes++;};
  const stopping=startCloudV2Listener(cloudEnv,{...options,port:0,host:"127.0.0.1",
    openMetadataBackend:async()=>{opening.resolve();await remaining.promise;return metadata;},
    createDataBackend:()=>new MemoryDataStateBackend(),createRunner:()=>undefined});
  t.after(async()=>{remaining.resolve();await stopping.close();});
  await opening.promise;
  assert.equal(stopping.server.listening,true);
  const stopped=stopping.close();
  assert.equal(stopping.server.listening,false);
  remaining.resolve();
  await stopped;
  assert.equal(closes,1);
  assert.equal(stopping.server.listening,false);
});
