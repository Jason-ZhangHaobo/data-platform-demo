import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { readCheckpoint } from "../src/v2/live-lifecycle-checkpoint.mjs";
import { inspectedControlEntryScript, WEB_INDEX_LIMIT, WEB_ENTRY_SCRIPT_LIMIT } from "./control-web-entry.mjs";

const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const digest = /^[a-f0-9]{64}$/;
const browserNames = new Set(["safari", "chrome"]);
const navigationProbeMs = 15000;
const fail = code => Object.assign(Error(code), { code });
function requireCondition(condition, code) {
  if (!condition) throw fail(code);
}
function checkedOrigin(value, driver = false) {
  let url;
  try { url = new URL(value); } catch { throw fail("BROWSER_ORIGIN_INVALID"); }
  requireCondition(!url.username && !url.password && url.pathname === "/" && !url.search && !url.hash, "BROWSER_ORIGIN_INVALID");
  requireCondition(driver ? url.protocol === "http:" && loopback.has(url.hostname) && url.port
    : url.protocol === "https:" || url.protocol === "http:" && loopback.has(url.hostname), "BROWSER_ORIGIN_INVALID");
  return url;
}

export async function openStartupWebDriver({ driver, browser, fetchImpl = fetch }) {
  const base = checkedOrigin(driver, true).origin;
  requireCondition(browserNames.has(browser), "BROWSER_NAME_INVALID");
  const command = async (method, path, body, timeoutMs = 40000) => {
    let response;
    try {
      response = await fetchImpl(base + path, {
        method, redirect:"error", signal:AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : {headers:{"content-type":"application/json"},body:JSON.stringify(body)}),
      });
    } catch { throw fail("WEBDRIVER_TRANSPORT_FAILED"); }
    if (method === "DELETE" && response.ok) return undefined;
    const result = await response.json().catch(() => undefined);
    if (path.endsWith("/execute/sync") && result?.value?.error === "unknown error" &&
        /no such execution context|execution context was destroyed/i.test(result.value.message ?? ""))
      throw fail("WEBDRIVER_DOCUMENT_REPLACED");
    requireCondition(response.ok && result && Object.hasOwn(result,"value") && !result.value?.error, "WEBDRIVER_COMMAND_FAILED");
    return result.value;
  };
  const created = await command("POST","/session",{
    capabilities:{alwaysMatch:{browserName:browser,pageLoadStrategy:"none",acceptInsecureCerts:false}},
  });
  const {sessionId, capabilities} = created ?? {};
  requireCondition(typeof sessionId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(sessionId),"WEBDRIVER_SESSION_INVALID");
  const session = "/session/" + sessionId;
  const close = () => command("DELETE",session,undefined,5000);
  try {
    requireCondition(typeof capabilities?.browserName === "string" && capabilities.browserName.toLowerCase() === browser &&
      typeof capabilities.browserVersion === "string" && /^[A-Za-z0-9_. -]{1,80}$/.test(capabilities.browserVersion) &&
      capabilities.acceptInsecureCerts !== true, "WEBDRIVER_BROWSER_MISMATCH");
    requireCondition(capabilities.pageLoadStrategy === "none", "WEBDRIVER_PAGE_LOAD_STRATEGY_MISMATCH");
    await command("POST",session+"/timeouts",{script:30000,pageLoad:30000});
    return {
      browser:{name:browser,version:capabilities.browserVersion},
      navigate:url=>command("POST",session+"/url",{url}),
      refresh:()=>command("POST",session+"/refresh",{}),
      inspect:expectedUrl=>command("POST",session+"/execute/sync",{
        script:"return { timeOrigin:performance.timeOrigin, matches:location.href === arguments[0] };",
        args:[expectedUrl],
      },3000),
      execute:(script,args)=>command("POST",session+"/execute/async",{script,args}),
      close,
    };
  } catch (error) {
    await close().catch(()=>{});
    throw error;
  }
}

async function waitForOpeningDocument(session, expectedUrl, previousTimeOrigin) {
  const expires = performance.now() + navigationProbeMs;
  do {
    let page;
    try { page = await session.inspect(expectedUrl); }
    catch (error) { if (error.code !== "WEBDRIVER_DOCUMENT_REPLACED") throw error; }
    if (page !== undefined) {
      requireCondition(Number.isFinite(page?.timeOrigin) && page.timeOrigin > 0 &&
        typeof page.matches === "boolean", "BROWSER_SAMPLE_INVALID");
      if (page.matches && page.timeOrigin > previousTimeOrigin) return page.timeOrigin;
    }
    await delay(50);
  } while (performance.now() < expires);
}

function observeInPage(expectedUrl, expectedScript, timeOrigin, done) {
  const deadline = performance.now() + 12000;
  const timing = performance.getEntriesByType("navigation")[0];
  const indexTimings = Array.from(timing?.serverTiming ?? []).filter(entry =>
    entry.name === "shuduo_index_opening" || entry.name === "shuduo_index_ready");
  const samples = { timeOrigin:performance.timeOrigin, htmlFirstByteMs:Math.round(timing?.responseStart ?? 0),
    observationStartedMs:Math.round(performance.now()), openingDocumentLoading:document.readyState === "loading",
    viewport:{width:innerWidth,height:innerHeight} };
  if (indexTimings.length === 1) {
    const {name, duration}=indexTimings[0];
    samples.indexTiming={phase:name.slice("shuduo_index_".length),durationMs:duration};
  }
  const origin = location.origin;
  const resources = [
    ["ENTRY_SCRIPT", expectedScript],
    ["AGENT_CONTEXTS", origin + "/api/v2/contexts?view=agent"],
    ["CONTEXTS", origin + "/api/v2/contexts"],
    ["STATUS_WITH_SESSION", origin + "/api/v2/status?include=session"],
    ["STATUS", origin + "/api/v2/status"],
    ["SESSION", origin + "/api/v2/auth/session"],
  ];
  const complete = result => {
    const resourceTimings = resources.flatMap(([resource, url]) =>
      performance.getEntriesByName(url).filter(item => item.entryType === "resource").slice(-4).map(item => ({
        resource, startMs:Math.round(item.startTime), endMs:Math.round(item.responseEnd),
        ...(item.responseStart > 0 && {firstByteMs:Math.round(item.responseStart)}),
        ...(item.responseStatus > 0 && {httpStatus:item.responseStatus}),
      })));
    done({...samples,...result,resourceTimings});
  };
  let selected, initialDefinition;
  function tick() {
    if (location.href !== expectedUrl || performance.timeOrigin !== timeOrigin)
      return complete({status:"NAVIGATION_NOT_CONFIRMED"});
    if (![...document.scripts].some(script => script.src === expectedScript)) {
      if (document.readyState === "loading" && performance.now() < deadline) return setTimeout(tick,50);
      return complete({status:"ENTRY_SCRIPT_MISMATCH"});
    }
    const picker = document.querySelector('select[aria-label="Agent 验证数据"]');
    const panel = picker?.closest(".agent-startup-preview, .agent-dev");
    const task = panel && [...panel.querySelectorAll("button")].find(button => button.textContent.trim() === "新建任务");
    const preview = panel?.classList.contains("agent-startup-preview");
    const definition = (preview ? panel?.querySelector("p:last-child")
      : panel?.querySelector(".agent-dev-context > p"))?.textContent?.trim();
    if (picker && task?.disabled && definition && definition !== "正在加载数据上下文…") {
      if (!selected && !picker.disabled && scrollY === 0) {
        const box = picker.getBoundingClientRect();
        const fits = box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
          box.right <= innerWidth && box.bottom <= innerHeight;
        const center = fits && document.elementFromPoint(box.left + box.width/2,box.top + box.height/2) === picker;
        const to = picker.value === "stock-cash-t1" ? "holdings-t1" : "stock-cash-t1";
        if (center && [...picker.options].some(option=>option.value===to && !option.disabled)) {
          selected = { from:picker.value,to,selectableMs:Math.round(performance.now()),stage:preview ? "PUBLIC_PREVIEW" : "WORKBENCH" };
          initialDefinition = definition;
          picker.value = to;
          picker.dispatchEvent(new Event("change",{bubbles:true}));
        }
      } else if (selected && picker.value === selected.to && definition !== initialDefinition) {
        if (selected.changedMs === undefined) {
          const changed = performance.now();
          selected.changedMs = Math.round(changed);
          selected.changedBeforeDOMContentLoaded = !timing?.domContentLoadedEventStart ||
            changed < timing.domContentLoadedEventStart;
        }
        // Narrow screens hide the sidebar identity label. Confirm the visible
        // guest-only control and the workbench's confirmed read-only boundary.
        const guestControls = document.querySelectorAll(".topbar .auth-session-button-v2");
        const guestLogin = guestControls.length === 1 && guestControls[0];
        if (!preview && guestLogin && !guestLogin.disabled && !guestLogin.title &&
            guestLogin.textContent.trim() === "受邀用户登录" && guestLogin.getClientRects().length > 0 &&
            panel.querySelector(".agent-dev-boundary")?.textContent.includes("只读验收")) {
          const catalog = performance.getEntriesByName(location.origin+"/api/v2/contexts?view=agent")[0]
            ?? performance.getEntriesByName(location.origin+"/api/v2/contexts")[0];
          return complete({...selected,status:"OBSERVED",guestReadOnly:true,guestReadyMs:Math.round(performance.now()),contextsEndMs:
            Math.round(catalog?.responseEnd ?? 0)});
        }
      }
    }
    if (performance.now() >= deadline) return complete({...selected,status:selected ? "SELECTION_OR_GUEST_UNCONFIRMED" : "FIRST_SCREEN_UNCONFIRMED"});
    setTimeout(tick,50);
  }
  tick();
}

async function checkEntryInPage(expectedUrl, entry, htmlLimit, scriptLimit, timeOrigin, done) {
  if (location.href !== expectedUrl || performance.timeOrigin !== timeOrigin)
    return done({status:"NAVIGATION_NOT_CONFIRMED",requests:0});
  let requests = 0;
  const check = async (path, limit, expected, mime) => {
    requests++;
    const signal = AbortSignal.timeout(8000);
    try {
      const response = await fetch(path,{credentials:"omit",cache:"no-store",redirect:"error",signal});
      if (response.status !== 200) {
        await response.body?.cancel();
        return {status:"UNCONFIRMED",reason:"HTTP_STATUS",httpStatus:response.status};
      }
      if (!mime.test(response.headers.get("content-type") ?? "") || Number(response.headers.get("content-length")) > limit) {
        await response.body?.cancel();
        return {status:"MISMATCH",reason:"CONTENT"};
      }
      const buffer = new Uint8Array(limit), reader=response.body?.getReader();
      let bytes = 0;
      if (!reader) return {status:"UNCONFIRMED",reason:"TRANSPORT"};
      try {
        for (;;) {
          const {done:ended,value} = await reader.read();
          if (ended) break;
          if (bytes + value.length > limit) { await reader.cancel(); return {status:"MISMATCH",reason:"CONTENT"}; }
          buffer.set(value,bytes); bytes += value.length;
        }
      } finally { reader.releaseLock(); }
      if (bytes !== expected.bytes) return {status:"MISMATCH",reason:"CONTENT"};
      const hash = await crypto.subtle.digest("SHA-256",buffer.subarray(0,bytes));
      const digest = [...new Uint8Array(hash)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
      return digest === expected.digest ? {status:"MATCHED"} : {status:"MISMATCH",reason:"CONTENT"};
    } catch {
      return {status:"UNCONFIRMED",reason:signal.aborted?"TIMEOUT":"TRANSPORT"};
    }
  };
  const html = await check("/v2/",htmlLimit,entry.html,/^text\/html(?:;|$)/i);
  const script = html.status === "MATCHED" && location.href === expectedUrl && performance.timeOrigin === timeOrigin
    ? await check(entry.script.path,scriptLimit,entry.script,/^(?:text|application)\/javascript(?:;|$)/i)
    : {status:"NOT_REQUESTED"};
  const status = html.status !== "MATCHED" ? html.status : script.status === "NOT_REQUESTED" ? "NAVIGATION_NOT_CONFIRMED" : script.status;
  done({status,requests,html,script,
    ...(html.status !== "UNCONFIRMED" && {htmlMatches:html.status === "MATCHED"}),
    ...(["MATCHED","MISMATCH"].includes(script.status) && {scriptMatches:script.status === "MATCHED"})});
}

const timedResources = new Set(["ENTRY_SCRIPT","AGENT_CONTEXTS","CONTEXTS","STATUS_WITH_SESSION","STATUS","SESSION"]);
function verifiedResourceTimings(value) {
  if (value === undefined) return undefined;
  requireCondition(Array.isArray(value) && value.length<=timedResources.size*4,"BROWSER_SAMPLE_INVALID");
  const counts=new Map();
  return Array.from(value,item => {
    const {resource,startMs,endMs,firstByteMs,httpStatus} = item ?? {};
    const count=(counts.get(resource) ?? 0)+1;
    counts.set(resource,count);
    requireCondition(timedResources.has(resource) && count<=4 &&
      Number.isFinite(startMs) && startMs>=0 && Number.isFinite(endMs) && endMs>=startMs &&
      (firstByteMs===undefined || Number.isFinite(firstByteMs) && firstByteMs>=startMs && firstByteMs<=endMs) &&
      (httpStatus===undefined || Number.isInteger(httpStatus) && httpStatus>=100 && httpStatus<=599),"BROWSER_SAMPLE_INVALID");
    return {resource,startMs,endMs,...(firstByteMs!==undefined && {firstByteMs}),...(httpStatus!==undefined && {httpStatus})};
  });
}

function verifiedReadbackPart(value) {
  if (value===undefined) return undefined;
  const {status,reason,httpStatus}=value ?? {};
  const valid=(status==="MATCHED" || status==="NOT_REQUESTED") ? reason===undefined && httpStatus===undefined
    : status==="MISMATCH" ? reason==="CONTENT" && httpStatus===undefined
    : status==="UNCONFIRMED" && (reason==="HTTP_STATUS" ? Number.isInteger(httpStatus) && httpStatus>=100 && httpStatus<=599 && httpStatus!==200
      : ["TIMEOUT","TRANSPORT"].includes(reason) && httpStatus===undefined);
  requireCondition(valid,"BROWSER_SAMPLE_INVALID");
  return {status,...(reason && {reason}),...(httpStatus!==undefined && {httpStatus})};
}

export async function measureAgentStartup(session, { origin, networkLabel, entry }) {
  const url = checkedOrigin(origin), expectedUrl = url.origin + "/v2/?module=agent-center";
  requireCondition(typeof networkLabel === "string" && /^[A-Za-z0-9_-]{1,32}$/.test(networkLabel),"BROWSER_NETWORK_LABEL_INVALID");
  requireCondition(/^\/v2\/assets\/index-[A-Za-z0-9_-]+\.js$/.test(entry?.script?.path) &&
    /^[a-f0-9]{40}$/.test(entry?.source) &&
    [ [entry?.html, WEB_INDEX_LIMIT], [entry?.script, WEB_ENTRY_SCRIPT_LIMIT] ].every(([file, limit]) =>
      digest.test(file?.digest) && Number.isSafeInteger(file?.bytes) && file.bytes > 0 && file.bytes <= limit),
    "BROWSER_INSPECTION_INVALID");
  const invoke = (fn,args) => session.execute(`(${fn.toString()})(...arguments)`,args);
  const reads = [];
  let readbackOrigin;
  for (const visit of ["FIRST","REVISIT"]) {
    const previous = await session.inspect(expectedUrl);
    requireCondition(Number.isFinite(previous?.timeOrigin) && previous.timeOrigin > 0, "BROWSER_SAMPLE_INVALID");
    if (visit === "REVISIT" && (!previous.matches || previous.timeOrigin !== readbackOrigin)) {
      reads.push({visit,status:"NAVIGATION_NOT_CONFIRMED"});
      readbackOrigin = undefined;
      break;
    }
    if (visit === "FIRST") await session.navigate(expectedUrl); else await session.refresh();
    const confirmed = await waitForOpeningDocument(session,expectedUrl,previous.timeOrigin);
    readbackOrigin = undefined;
    if (confirmed === undefined) {
      reads.push({visit,status:"NAVIGATION_NOT_CONFIRMED"});
      break;
    }
    const view = await invoke(observeInPage,[expectedUrl,url.origin+entry.script.path,confirmed]);
    requireCondition(view && ["OBSERVED","NAVIGATION_NOT_CONFIRMED","ENTRY_SCRIPT_MISMATCH",
      "SELECTION_OR_GUEST_UNCONFIRMED","FIRST_SCREEN_UNCONFIRMED"].includes(view.status),"BROWSER_SAMPLE_INVALID");
    const {status,timeOrigin,htmlFirstByteMs,viewport,from,to,selectableMs,changedMs,stage,guestReadOnly,contextsEndMs,
      observationStartedMs,openingDocumentLoading,changedBeforeDOMContentLoaded,guestReadyMs,indexTiming}=view;
    requireCondition(Number.isFinite(timeOrigin) && timeOrigin>0 && Number.isFinite(htmlFirstByteMs) && htmlFirstByteMs>=0 &&
      Number.isFinite(observationStartedMs) && observationStartedMs>=0 && typeof openingDocumentLoading==="boolean" &&
      Number.isInteger(viewport?.width) && viewport.width>0 && Number.isInteger(viewport?.height) && viewport.height>0 &&
      (indexTiming === undefined || ["opening","ready"].includes(indexTiming?.phase) &&
        Number.isFinite(indexTiming.durationMs) && indexTiming.durationMs >= 0) &&
      (status==="NAVIGATION_NOT_CONFIRMED" || timeOrigin===confirmed) &&
      (status!=="OBSERVED" || guestReadOnly===true &&
        typeof from==="string" && /^[a-z0-9-]{1,100}$/.test(from) &&
        ["stock-cash-t1","holdings-t1"].includes(to) && from!==to && ["PUBLIC_PREVIEW","WORKBENCH"].includes(stage) &&
        Number.isFinite(selectableMs) && selectableMs>=Math.max(htmlFirstByteMs,observationStartedMs) &&
        Number.isFinite(changedMs) && changedMs>=selectableMs && typeof changedBeforeDOMContentLoaded==="boolean" &&
        Number.isFinite(guestReadyMs) && guestReadyMs>=changedMs &&
        Number.isFinite(contextsEndMs) && contextsEndMs>=0),
    "BROWSER_SAMPLE_INVALID");
    const resourceTimings=verifiedResourceTimings(view.resourceTimings);
    reads.push({visit,status,timeOrigin,htmlFirstByteMs,viewport:{width:viewport.width,height:viewport.height},
      observationStartedMs,openingDocumentLoading,from,to,selectableMs,changedMs,stage,guestReadOnly,contextsEndMs,
      changedBeforeDOMContentLoaded,guestReadyMs,...(resourceTimings && {resourceTimings}),...(indexTiming && {
        indexTiming:{phase:indexTiming.phase,durationMs:indexTiming.durationMs},
      })});
    if (status==="NAVIGATION_NOT_CONFIRMED" || status==="ENTRY_SCRIPT_MISMATCH") break;
    readbackOrigin = confirmed;
  }
  const checked = readbackOrigin === undefined
    ? {status:reads.at(-1)?.status==="ENTRY_SCRIPT_MISMATCH" ? "MISMATCH" : "NAVIGATION_NOT_CONFIRMED",requests:0}
    : await invoke(checkEntryInPage,[expectedUrl,entry,WEB_INDEX_LIMIT,WEB_ENTRY_SCRIPT_LIMIT,readbackOrigin]);
  requireCondition(checked && ["MATCHED","MISMATCH","UNCONFIRMED","NAVIGATION_NOT_CONFIRMED"].includes(checked.status) &&
    Number.isInteger(checked.requests) && checked.requests >= 0 && checked.requests <= 2,"BROWSER_SAMPLE_INVALID");
  const html=verifiedReadbackPart(checked.html),script=verifiedReadbackPart(checked.script);
  if (html || script) requireCondition(html?.status!=="NOT_REQUESTED" && script &&
    checked.requests===(script.status==="NOT_REQUESTED"?1:2) &&
    (html?.status==="MATCHED" || script.status==="NOT_REQUESTED") &&
    checked.status===(html?.status!=="MATCHED"?html?.status:script.status==="NOT_REQUESTED"?"NAVIGATION_NOT_CONFIRMED":script.status) &&
    checked.htmlMatches===(html?.status==="UNCONFIRMED"?undefined:html?.status==="MATCHED") &&
    checked.scriptMatches===(script.status==="NOT_REQUESTED"||script.status==="UNCONFIRMED"?undefined:script.status==="MATCHED"),
  "BROWSER_SAMPLE_INVALID");
  const entryReadback = {status:checked.status,requests:checked.requests,htmlMatches:checked.htmlMatches,scriptMatches:checked.scriptMatches,
    ...(html && {html}),...(script && {script})};
  const targetMet = entryReadback.status==="MATCHED" && entryReadback.requests===2 &&
    entryReadback.htmlMatches===true && entryReadback.scriptMatches===true &&
    reads.length===2 && reads[0].timeOrigin<reads[1].timeOrigin && reads.every(view=>view.status==="OBSERVED" &&
    view.guestReadOnly===true && Number.isFinite(view.changedMs) && view.changedMs>0 && view.changedMs<=3000);
  return {
    protocol:"shuduo-v2-browser-startup-sample/v2",scope:loopback.has(url.hostname)?"LOOPBACK_DIAGNOSTIC":"HTTPS_TIMING_SAMPLE",
    browser:session.browser,origin:url.origin,networkLabel,entry,reads,entryReadback,threeSecondTargetMet:targetMet,
  };
}

function verifiedEntry(inspectionFile, zipFile) {
  const {state:inspection} = readCheckpoint(inspectionFile,{privateFile:true});
  requireCondition(inspection?.protocol==="shuduo-control-artifact-inspection/v1" && inspection.zipValid===true &&
    inspection.sensitivePaths===0 && digest.test(inspection.sha256) && digest.test(inspection.webIndexSha256) &&
    /^[a-f0-9]{40}$/.test(inspection.applicationSource) &&
    Number.isSafeInteger(inspection.bytes) && inspection.bytes>0 && inspection.bytes<=67108864 &&
    Number.isSafeInteger(inspection.webIndexBytes) && inspection.webIndexBytes>0 && inspection.webIndexBytes<=WEB_INDEX_LIMIT,"BROWSER_INSPECTION_INVALID");
  return {source:inspection.applicationSource,html:{bytes:inspection.webIndexBytes,digest:inspection.webIndexSha256},
    script:inspectedControlEntryScript(zipFile,inspection)};
}

async function main() {
  const { values }=parseArgs({options:Object.fromEntries(
    ["driver","browser","origin","network-label","inspection-file","zip-file","out"].map(name=>[name,{type:"string"}]))});
  requireCondition(isAbsolute(values.out ?? "") && !existsSync(values.out),"BROWSER_REPORT_PATH_INVALID");
  checkedOrigin(values.origin);
  requireCondition(/^[A-Za-z0-9_-]{1,32}$/.test(values["network-label"] ?? ""),"BROWSER_NETWORK_LABEL_INVALID");
  const entry=verifiedEntry(values["inspection-file"],values["zip-file"]);
  const session=await openStartupWebDriver({driver:values.driver,browser:values.browser});
  let result;
  try { result=await measureAgentStartup(session,{origin:values.origin,networkLabel:values["network-label"],entry}); }
  finally { await session.close(); }
  writeFileSync(values.out,JSON.stringify(result,null,2)+"\n",{mode:0o600,flag:"wx"});
  process.stdout.write(JSON.stringify({scope:result.scope,browser:result.browser,threeSecondTargetMet:result.threeSecondTargetMet})+"\n");
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main().catch(error=>{process.stderr.write((error.code??"BROWSER_STARTUP_MEASUREMENT_FAILED")+"\n");process.exitCode=1;});
