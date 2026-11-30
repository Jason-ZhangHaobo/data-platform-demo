import assert from "node:assert/strict";
import {createHash, webcrypto} from "node:crypto";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { measureAgentStartup, openStartupWebDriver } from "../../scripts/measure-v2-browser-startup.mjs";

const driver = "http://127.0.0.1:9515";
const origin = "https://example.test";
const page = origin + "/v2/?module=agent-center";
const entry = {
  source: "a".repeat(40),
  html: { bytes: 470, digest: "b".repeat(64) },
  script: { path: "/v2/assets/index-fixture.js", bytes: 245000, digest: "c".repeat(64) },
};

function driverFixture(reportedBrowser, pageLoadStrategy = "none") {
  const requests = [];
  const fetchImpl = async (url, { method, body }) => {
    const path = new URL(url).pathname;
    requests.push([method, path, body && JSON.parse(body)]);
    const value = path === "/session" ? {
      sessionId: "browser-fixture",
      capabilities: { browserName: reportedBrowser, browserVersion: "26.5", acceptInsecureCerts: false, pageLoadStrategy },
    } : path.endsWith("/execute/sync") ? {timeOrigin:10, matches:true} : null;
    return Response.json({ value });
  };
  return { fetchImpl, requests };
}

test("startup WebDriver uses an isolated local session with certificate validation", async () => {
  const { fetchImpl, requests } = driverFixture("Safari");
  const session = await openStartupWebDriver({ driver, browser: "safari", fetchImpl });
  assert.deepEqual(session.browser, { name: "safari", version: "26.5" });
  await session.navigate(page);
  await session.refresh();
  assert.deepEqual(await session.inspect(page), {timeOrigin:10, matches:true});
  await session.execute("return arguments[0]", ["fixture"]);
  await session.close();
  assert.deepEqual(requests, [
    ["POST", "/session", { capabilities: { alwaysMatch: {
      browserName: "safari", pageLoadStrategy: "none", acceptInsecureCerts: false,
    } } }],
    ["POST", "/session/browser-fixture/timeouts", { script: 30000, pageLoad: 30000 }],
    ["POST", "/session/browser-fixture/url", { url: page }],
    ["POST", "/session/browser-fixture/refresh", {}],
    ["POST", "/session/browser-fixture/execute/sync", {
      script:"return { timeOrigin:performance.timeOrigin, matches:location.href === arguments[0] };", args:[page],
    }],
    ["POST", "/session/browser-fixture/execute/async", { script: "return arguments[0]", args: ["fixture"] }],
    ["DELETE", "/session/browser-fixture", undefined],
  ]);
});

test("a driver that waits for document load is rejected and its session is closed", async () => {
  const {fetchImpl,requests}=driverFixture("Safari","eager");
  await assert.rejects(openStartupWebDriver({driver,browser:"safari",fetchImpl}),{
    code:"WEBDRIVER_PAGE_LOAD_STRATEGY_MISMATCH",
  });
  assert.equal(requests.at(-1)[0],"DELETE");
});

test("wrong browser is closed and remote WebDriver never contacted", async () => {
  const { fetchImpl, requests } = driverFixture("chrome");
  await assert.rejects(openStartupWebDriver({ driver, browser: "safari", fetchImpl }), {
    code: "WEBDRIVER_BROWSER_MISMATCH",
  });
  assert.deepEqual(requests.map(([method, path]) => [method, path]), [
    ["POST", "/session"], ["DELETE", "/session/browser-fixture"],
  ]);
  await assert.rejects(openStartupWebDriver({ driver: "http://example.test:9515", browser: "chrome", fetchImpl }), {
    code: "BROWSER_ORIGIN_INVALID",
  });
  assert.equal(requests.length, 2);
});

const first = {
  status: "OBSERVED", timeOrigin: 100000, htmlFirstByteMs: 100, viewport: { width: 1200, height: 800 },
  observationStartedMs: 140, openingDocumentLoading: true,
  from: "holdings-t1", to: "stock-cash-t1", selectableMs: 500, changedMs: 550, stage: "PUBLIC_PREVIEW",
  changedBeforeDOMContentLoaded: true, guestReadyMs: 5100, guestReadOnly: true, contextsEndMs: 320,
};
const revisit = { ...first, timeOrigin: 101000, stage: "WORKBENCH", changedBeforeDOMContentLoaded:false };
const readback = { status: "MATCHED", requests: 2, htmlMatches: true, scriptMatches: true };

function sampleFixture(responses = [first, revisit, readback], inspectResponses = [
  {timeOrigin:99000,matches:false},{timeOrigin:first.timeOrigin,matches:true},
  {timeOrigin:first.timeOrigin,matches:true},{timeOrigin:revisit.timeOrigin,matches:true},
]) {
  const steps = [];
  const session = {
    browser: { name: "chrome", version: "152.0" },
    navigate: async url => { steps.push(["navigate", url]); },
    refresh: async () => { steps.push(["refresh"]); },
    inspect: async url => {
      steps.push(["inspect",url]); const value=inspectResponses.shift();
      if (value instanceof Error) throw value;
      return value;
    },
    execute: async (script, args) => {
      steps.push(["execute", args]);
      return responses.shift();
    },
  };
  return { session, steps };
}

test("both document visits use the same exact entry and only a readback match can pass", async () => {
  const { session, steps } = sampleFixture();
  const sample = await measureAgentStartup(session, { origin, networkLabel: "wifi", entry });
  assert.equal(sample.scope, "HTTPS_TIMING_SAMPLE");
  assert.equal(sample.threeSecondTargetMet, true);
  assert.deepEqual(sample.reads.map(view => [view.visit, view.stage]), [
    ["FIRST", "PUBLIC_PREVIEW"], ["REVISIT", "WORKBENCH"],
  ]);
  assert.equal(sample.protocol,"shuduo-v2-browser-startup-sample/v2");
  assert.equal(sample.reads[0].guestReadyMs,5100);
  assert.equal(sample.reads[0].changedBeforeDOMContentLoaded,true);
  assert.deepEqual(steps.slice(0, 8), [
    ["inspect",page], ["navigate", page], ["inspect",page], ["execute", [page, origin + entry.script.path, first.timeOrigin]],
    ["inspect",page], ["refresh"], ["inspect",page], ["execute", [page, origin + entry.script.path, revisit.timeOrigin]],
  ]);
  assert.deepEqual(steps[8][1].slice(0, 2), [page, entry]);
  assert.equal(steps[8][1].at(-1),revisit.timeOrigin);
});

test("the narrow viewport confirms only a visible guest login and the read-only boundary", async () => {
  const liveGuest = { disabled: false, title: "", textContent: "受邀用户登录", getClientRects: () => [{}] };
  for (const [buttons, boundary, expected] of [
    [[liveGuest], "只读验收", true],
    [[{ ...liveGuest, getClientRects: () => [] }], "只读验收", false],
    [[{ ...liveGuest, title: "退出受邀会话" }], "只读验收", false],
    [[liveGuest], "环境待确认", false],
  ]) {
    const { session } = sampleFixture();
    session.execute = async (script, args) => {
      if (typeof args[1] !== "string") return readback;
      const [expectedUrl, expectedScript, timeOrigin] = args;
      let ms = 140, changed = false;
      const panel = {
        classList: { contains: () => false },
        querySelectorAll: () => [{ textContent: "新建任务", disabled: true }],
        querySelector: selector => selector === ".agent-dev-boundary"
          ? { textContent: boundary }
          : { textContent: changed ? "股票及现金" : "全部持仓" },
      };
      const picker = {
        value: "holdings-t1", disabled: false, options: [{ value: "stock-cash-t1" }],
        closest: () => panel,
        getBoundingClientRect: () => ({ left: 80, top: 120, right: 300, bottom: 152, width: 220, height: 32 }),
        dispatchEvent: () => { changed = true; },
      };
      const document = {
        readyState: "complete",
        body: { innerText: "窄屏界面未显示侧栏身份" },
        scripts: [{ src: expectedScript }],
        querySelector: () => picker,
        querySelectorAll: () => buttons,
        elementFromPoint: () => picker,
      };
      return new Promise(done => runInNewContext("(function(){" + script + "})(...args,done)", {
        args, done, document, location: { href: expectedUrl, origin },
        innerWidth: 390, innerHeight: 844, scrollY: 0, Event,
        performance: {
          now: () => ms, timeOrigin,
          getEntriesByType: () => [{ responseStart: 100, domContentLoadedEventStart: 120 }],
          getEntriesByName: name => {
            if(name===origin+"/api/v2/contexts?view=agent") return [{entryType:"resource",startTime:82,responseEnd:100}];
            if(name===origin+"/api/v2/status?include=session") return [
              {entryType:"resource",startTime:101,responseStart:102,responseEnd:103,responseStatus:503},
              {entryType:"resource",startTime:108,responseStart:117,responseEnd:120,responseStatus:200},
            ];
            if(name===expectedScript) return [{entryType:"resource",startTime:80,responseEnd:95}];
            assert.ok([origin+"/api/v2/contexts",origin+"/api/v2/auth/session",origin+"/api/v2/status"].includes(name));
            return [];
          },
        },
        setTimeout: callback => { ms += 50; callback(); },
      }));
    };
    const sample = await measureAgentStartup(session, { origin, networkLabel: "wifi", entry });
    assert.equal(sample.threeSecondTargetMet, expected);
    assert.equal(sample.reads[0].status, expected ? "OBSERVED" : "SELECTION_OR_GUEST_UNCONFIRMED");
    if (expected) assert.equal(sample.reads[0].contextsEndMs, 100);
    assert.deepEqual(sample.reads[0].resourceTimings,[
      {resource:"ENTRY_SCRIPT",startMs:80,endMs:95},
      {resource:"AGENT_CONTEXTS",startMs:82,endMs:100},
      {resource:"STATUS_WITH_SESSION",startMs:101,endMs:103,firstByteMs:102,httpStatus:503},
      {resource:"STATUS_WITH_SESSION",startMs:108,endMs:120,firstByteMs:117,httpStatus:200},
    ]);
  }
});

test("a script timeout keeps the already confirmed HTML and never retries or passes", async () => {
  const html="<html>Fictional index</html>";
  const proof={...entry,html:{bytes:Buffer.byteLength(html),digest:createHash("sha256").update(html).digest("hex")}};
  const {session}=sampleFixture();
  const requests=[];
  session.execute = async (script,args) => {
    if (typeof args[1]==="string") return args[2]===first.timeOrigin ? first : revisit;
    const fetch=async(path,options)=>{
      requests.push({path,credentials:options.credentials,redirect:options.redirect});
      if (path==="/v2/") return new Response(html,{headers:{"Content-Type":"text/html"}});
      options.signal.aborted=true;
      throw Error("response lost");
    };
    return new Promise(done=>runInNewContext("(function(){"+script+"})(...args,done)",{
      args,done,fetch,crypto:webcrypto,location:{href:page},performance:{timeOrigin:revisit.timeOrigin},
      AbortSignal:{timeout:()=>({aborted:false})},
    }));
  };
  const sample=await measureAgentStartup(session,{origin,networkLabel:"wifi",entry:proof});
  assert.deepEqual(requests,["/v2/",entry.script.path].map(path=>({path,credentials:"omit",redirect:"error"})));
  assert.deepEqual(sample.entryReadback,{status:"UNCONFIRMED",requests:2,htmlMatches:true,scriptMatches:undefined,
    html:{status:"MATCHED"},script:{status:"UNCONFIRMED",reason:"TIMEOUT"}});
  assert.equal(sample.threeSecondTargetMet,false);
});

test("resource timing accepts only the named public requests and strips arbitrary fields", async () => {
  const timing={resource:"SESSION",startMs:50,endMs:60,httpStatus:200,ignored:"fixture"};
  const project=async timings=>measureAgentStartup(sampleFixture([{...first,resourceTimings:timings},revisit,readback]).session,
    {origin,networkLabel:"wifi",entry});
  const report=await project([timing]);
  assert.deepEqual(report.reads[0].resourceTimings,[{resource:"SESSION",startMs:50,endMs:60,httpStatus:200}]);
  for (const invalid of [
    [{...timing,resource:"/unrelated?private=1"}],
    [{...timing,firstByteMs:61}],
    Array(5).fill(timing),
  ]) await assert.rejects(project(invalid),{code:"BROWSER_SAMPLE_INVALID"});
});

test("an empty document, destroyed context, or old same-URL document never triggers interaction or reload again", async () => {
  const {session,steps} = sampleFixture([first,revisit,readback], [
    {timeOrigin:99000,matches:false},{timeOrigin:99000,matches:false},
    Object.assign(new Error("context changed"),{code:"WEBDRIVER_DOCUMENT_REPLACED"}),
    {timeOrigin:first.timeOrigin,matches:true},{timeOrigin:first.timeOrigin,matches:true},
    {timeOrigin:first.timeOrigin,matches:true},{timeOrigin:revisit.timeOrigin,matches:true},
  ]);
  const report=await measureAgentStartup(session,{origin, networkLabel:"wifi",entry});
  assert.equal(report.threeSecondTargetMet,true);
  assert.deepEqual(steps.map(([step])=>step),[
    "inspect","navigate","inspect","inspect","inspect","execute","inspect","refresh","inspect","inspect","execute","execute",
  ]);
});

test("the sample preserves only the public HTML handler timing and still applies the browser target", async () => {
  const opening={phase:"opening",durationMs:1.2},ready={phase:"ready",durationMs:2.5};
  const visits=[{...first,indexTiming:{...opening,ignored:"fixture"}},{...revisit,indexTiming:ready,changedMs:3500},readback];
  const report=await measureAgentStartup(sampleFixture(visits).session,{origin,networkLabel:"wifi",entry});
  assert.deepEqual(report.reads.map(view=>view.indexTiming),[opening,ready]);
  assert.equal(report.threeSecondTargetMet,false);
  for(const indexTiming of [{phase:"unknown",durationMs:0},{phase:"ready",durationMs:-1}]){
    const {session}=sampleFixture([{...first,indexTiming}]);
    await assert.rejects(measureAgentStartup(session,{origin,networkLabel:"wifi",entry}),{code:"BROWSER_SAMPLE_INVALID"});
  }
});

test("an entry mismatch stops without refreshing or reading from the wrong bytes", async () => {
  const {session,steps}=sampleFixture([{...first,status:"ENTRY_SCRIPT_MISMATCH"}]);
  const report=await measureAgentStartup(session,{origin,networkLabel:"wifi",entry});
  assert.equal(report.threeSecondTargetMet,false);
  assert.equal(report.entryReadback.requests,0);
  assert.equal(steps.at(-1)[0],"execute");
  assert.equal(steps.filter(([step])=>step==="execute").length,1);
});

test("an intervening navigation does not refresh an unrelated page or fetch its bytes", async () => {
  const {session,steps} = sampleFixture([first],[
    {timeOrigin:99000,matches:false},{timeOrigin:first.timeOrigin,matches:true},
    {timeOrigin:100500,matches:false},
  ]);
  const report=await measureAgentStartup(session,{origin,networkLabel:"wifi",entry});
  assert.equal(report.threeSecondTargetMet,false);
  assert.equal(report.reads[1].status,"NAVIGATION_NOT_CONFIRMED");
  assert.equal(report.entryReadback.requests,0);
  assert.equal(steps.filter(([step])=>step==="execute").length,1);
  assert.ok(!steps.some(([step])=>step==="refresh"));
});

test("slow, incomplete, and wrong-byte samples do not pass the startup target", async () => {
  for (const responses of [
    [first, { ...revisit, changedMs: 3001 }, readback],
    [first, { ...revisit, status: "SELECTION_OR_GUEST_UNCONFIRMED" }, readback],
    [first, revisit, { ...readback, status: "MISMATCH", scriptMatches: false }],
    [first, revisit, { ...readback, requests: 1 }],
  ]) {
    const { session } = sampleFixture(responses);
    assert.equal((await measureAgentStartup(session, { origin, networkLabel: "wifi", entry })).threeSecondTargetMet, false);
  }
});

test("invalid navigation evidence and arbitrary entry paths are rejected", async () => {
  const { session, steps } = sampleFixture([first, first]);
  await assert.rejects(measureAgentStartup(session, { origin, networkLabel: "wifi", entry: {
    ...entry, script: { ...entry.script, path: "/v2/assets/../../api" },
  } }), { code: "BROWSER_INSPECTION_INVALID" });
  assert.equal(steps.length, 0);
  await assert.rejects(measureAgentStartup(session, { origin, networkLabel: "wifi", entry }), {
    code: "BROWSER_SAMPLE_INVALID",
  });
  const impossible=sampleFixture([{...first,guestReadyMs:first.changedMs-1}]);
  await assert.rejects(measureAgentStartup(impossible.session,{origin,networkLabel:"wifi",entry}),{
    code:"BROWSER_SAMPLE_INVALID",
  });
});
