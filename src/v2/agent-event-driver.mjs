import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { durableSqlAgentMode } from "./durable-agent.mjs";
import {privateServiceAgentMode} from './private-service-agent-policy.mjs';
import { SPARK_QUEUE_PREFIXES, verifyQueuedSparkResult } from "./remote-spark-queue.mjs";

export const AGENT_WAKE_PREFIX = "data-platform-demo/v2/agent-wakes";
export const agentEventProtocol = "shuduo-agent-event-driver/v1";
export const serviceAgentEventProtocol='shuduo-service-agent-event-driver/v1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hash = text => createHash("sha256").update(text).digest("hex");
const fail = (status, code) => Object.assign(new Error(code), {status,code});
const ready = new Set(["READY_FOR_MODEL","READY_FOR_RUN"]);
const terminal = new Set(["SUCCEEDED","FAILED","CANCELLED"]);
const safeCode = e => /^[A-Z][A-Z0-9_]{2,64}$/.test(e?.code ?? "") ? e.code : "AGENT_EVENT_FAILED";
const signature = (body, secret,protocol='shuduo-agent-wake/v1') => createHmac("sha256", secret).update(`${protocol}\n${JSON.stringify(body)}`).digest("hex");
const equal = (a,b) => typeof a === "string" && /^[a-f0-9]{64}$/.test(a) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

export function agentEventConfigFromEnvironment(env) {
  if (env.V2_AGENT_DRIVER_MODE !== "OSS_EVENTS") return undefined;
  const config = {bucket:env.OSS_BUCKET,accountId:env.V2_AGENT_EVENT_ACCOUNT_ID,project:env.V2_PROJECT_ID ?? "project-securities-lab",
    wakePrefix:AGENT_WAKE_PREFIX,resultPrefix:env.V2_SPARK_QUEUE_RESULT_PREFIX ?? SPARK_QUEUE_PREFIXES.results};
  // Release signing can be enabled/rotated independently of queued Agent wakes.
  // Keep the existing queue signer as the stable source when both are present.
  const master=env.V2_SPARK_EXECUTOR_SECRET || env.V2_SCHEDULER_TICK_SECRET;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket ?? "") || !/^\d{12,20}$/.test(config.accountId ?? "") ||
    typeof master !== "string" || master.length<32 || master.length>512 || /\s/.test(master) ||
    config.resultPrefix!==SPARK_QUEUE_PREFIXES.results || config.project!=="project-securities-lab") throw fail(503,"AGENT_EVENT_CONFIG_INVALID");
  config.secret=createHmac("sha256",master).update(`shuduo-agent-wake-key/v1\n${config.project}`).digest("hex");
  return config;
}

export function parseAgentObjectEvent(event,config) {
  if(!config || !event || !Array.isArray(event.events) || event.events.length!==1)throw fail(422,"AGENT_OBJECT_EVENT_INVALID");
  const item=event.events[0],key=item?.oss?.object?.key;
  if(item?.eventSource!=="acs:oss" || item.eventName!=="ObjectCreated:PutObject" || item.eventVersion!=="1.0" ||
    item.oss?.bucket?.name!==config.bucket || item.oss?.bucket?.ownerIdentity!==config.accountId ||
    !Number.isFinite(Date.parse(item.eventTime)) || typeof key!=="string")throw fail(401,"AGENT_OBJECT_SOURCE_INVALID");
  for(const [kind,prefix] of [["WAKE",config.wakePrefix],["RESULT",config.resultPrefix]]){
    if(key.startsWith(prefix+"/") && key.endsWith(".json")){
      const id=key.slice(prefix.length+1,-5);
      if(uuid.test(id))return{kind,key,id};
    }
  }
  throw fail(422,"AGENT_OBJECT_KEY_INVALID");
}

// Each event can claim only its opted-in task. File preparation and explicitly
// delegated rehearsal reuse the verified package and existing signed wakes.
export function createAgentEventDriver({store,project,dispatcher,engine,transport,config,queueConfig,persist,now=Date.now,assertExecutionScope=()=>{},taskKind='agent',assertCancelScope,settleRehearsal,preparePackage,dispatchRehearsal}) {
  const servicePlanning=taskKind==='service_agent_plan',eventProtocol=servicePlanning?serviceAgentEventProtocol:agentEventProtocol,
    wakeProtocol=servicePlanning?'shuduo-service-agent-wake/v1':'shuduo-agent-wake/v1',
    owns=item=>Boolean(item&&(servicePlanning?item.taskKind===taskKind:item.taskKind===undefined||item.taskKind==='agent')),
    contextDigest=task=>servicePlanning?task.policyFingerprint:task.durable.contextDigest,
    readyFor=task=>servicePlanning?task.stage==='READY_FOR_MODEL':ready.has(task.stage),
    terminalFor=task=>terminal.has(task.status)||servicePlanning&&task.status==='APPLIED',
    reviewed=(task,g)=>servicePlanning&&g.review?.taskVersion===task.version&&(task.stage!=='MODEL_OUTCOME_UNKNOWN'||g.review.confirmModelRetry===true);
  if(!['agent','service_agent_plan'].includes(taskKind)||!dispatcher || !transport?.create || !transport?.read || config?.project!==project || !servicePlanning&&queueConfig?.projectId!==project)
    throw fail(503,"AGENT_EVENT_DEPENDENCY_INVALID");
  const getTask=id=>{
    const task=store.get(taskKind,id,project);
    if(!task || task.executionMode!==(servicePlanning?privateServiceAgentMode:durableSqlAgentMode)||servicePlanning&&task.eventMode!=='OSS_EVENTS')throw fail(404,"AGENT_EVENT_TASK_NOT_FOUND");
    return task;
  };
  const ownerAllowed=task=>{
    const owner=store.get("auth_user",task.submittedBy,project);
    return owner?.status==="ACTIVE" && owner.memberships?.some(m=>m.projectId===project && (servicePlanning?["ADMIN","ENGINEER","PRODUCT_MANAGER"]:["ADMIN","ENGINEER"]).includes(m.role));
  };
  const grantFor=id=>store.list("agent_background",project).find(g=>owns(g)&&g.taskId===id && g.status==="ACTIVE");
  const preparationPending=(g,task)=>!servicePlanning && g.prepareFiles===true &&
    !g.preparedDelivery && task.status==="SUCCEEDED";
  const rehearsalPending=(g,task)=>!servicePlanning&&g.rehearseFiles===true&&task.status==="SUCCEEDED"&&
    (!g.rehearsalDispatch||g.rehearsalDispatch.state==="DELIVERY_UNKNOWN");
  const deliveryPending=(g,task)=>preparationPending(g,task)||rehearsalPending(g,task);
  const view=(g,delivery)=>({protocol:eventProtocol,taskId:g.taskId,status:g.status,expiresAt:g.expiresAt,maxEvents:g.maxEvents,
    consumedEvents:g.consumedEvents,delivery:delivery ?? g.delivery,state:g.state,code:g.code,
    ...(g.prepareFiles?{prepareFiles:true}:{}),...(g.preparedDelivery?{preparedDelivery:g.preparedDelivery}:{}),
    ...(g.rehearseFiles?{rehearseFiles:true}:{}),...(g.rehearsalDispatch?{rehearsalDispatch:g.rehearsalDispatch}:{}),
    cloudDriverVerified:false,publicationAutomatic:false});
  const patch=(g,value)=>store.update("agent_background",g.id,project,value,{expectedVersion:g.version});
  const stop=async(g,status,code)=>{g=patch(g,{status,state:status,code});await persist();return view(g);};
  // Rollout denial is read-only: do not consume foreign events, change their
  // grants or send/read OSS objects. A new window requires a fresh review.
  const scoped=(task,g)=>{
    try{assertExecutionScope(task,g?.developmentBoundary);}
    catch(error){
      if(!String(error.code??'').startsWith(servicePlanning?'SERVICE_AGENT_':'PUBLIC_DEVELOPMENT_'))throw error;
      return {protocol:eventProtocol,state:'SCOPE_DENIED',code:error.code};
    }
  };
  const live=async(g,task)=>{
    const denied=scoped(task,g);if(denied)return denied;
    if(g.expiresAt<=now())return stop(g,"EXPIRED","AGENT_BACKGROUND_DEADLINE");
    if(!ownerAllowed(task))return stop(g,"PAUSED","AGENT_OWNER_PERMISSION_REVOKED");
    if(contextDigest(task)!==g.contextDigest)return stop(g,"PAUSED","AGENT_BACKGROUND_CONTEXT_CHANGED");
    if(terminalFor(task) && !deliveryPending(g,task))return stop(g,"COMPLETED",undefined);
    if(task.stage==='CLARIFICATION_SOURCE_CHANGED')return stop(g,'PAUSED','CLARIFICATION_SOURCE_CHANGED');
    if(task.stage==="MODEL_NOT_SENT"&&!reviewed(task,g))return stop(g,"PAUSED","MODEL_NOT_SENT");
    if(task.stage==="MODEL_OUTCOME_UNKNOWN"&&!reviewed(task,g))return stop(g,"NEEDS_CONFIRMATION","MODEL_OUTCOME_UNKNOWN");
    return undefined;
  };
  async function schedule(g,task) {
    const gated=await live(g,task);if(gated)return gated;
    if(!readyFor(task)&&!reviewed(task,g) && !deliveryPending(g,task) &&
        (servicePlanning||task.stage!=="WAITING_FOR_RUN" && task.stage!=="CANCELLING"))return view(g,"WAITING_FOR_CHECKPOINT");
    if(g.consumedEvents>=g.maxEvents)return stop(g,"PAUSED","AGENT_BACKGROUND_EVENT_LIMIT");
    const generation=deliveryPending(g,task) ? `:${g.expiresAt}` : "";
    const dedup=store.deduplicate(`${project}:agent-wake:${g.id}:${task.version}${generation}`,task.stage,()=>store.create("agent_wake",project,{...(servicePlanning?{taskKind}:{}),grantId:g.id,taskId:task.id,taskVersion:task.version,status:"PREPARED"}));
    let wake=store.get("agent_wake",dedup.id,project);
    if(!wake.body){
      const body={protocol:wakeProtocol,...(servicePlanning?{taskKind}:{}),wakeId:wake.id,grantId:g.id,taskId:task.id,taskVersion:task.version,projectId:project,expiresAt:g.expiresAt};
      const serialized=JSON.stringify({body,signature:signature(body,config.secret,wakeProtocol)});
      wake=store.update("agent_wake",wake.id,project,{body:serialized,bodyHash:hash(serialized)},{expectedVersion:wake.version});
    }
    if(wake.status==="DONE")return view(g,"ALREADY_CONSUMED");
    await persist(); // Stable wake id/body before external Put, including unknown ACK.
    try{
      await transport.create(`${config.wakePrefix}/${wake.id}.json`,wake.body);
      if(wake.status==="PREPARED")store.update("agent_wake",wake.id,project,{status:"SENT"},{expectedVersion:wake.version});
      g=patch(g,{state:"QUEUED",delivery:"ACKNOWLEDGED",code:undefined});await persist();
      return view(g,"ACKNOWLEDGED");
    }catch(e){
      g=store.get("agent_background",g.id,project);
      g=patch(g,{delivery:"UNCONFIRMED",code:safeCode(e)});await persist();
      // Caller may retry this exact outbox, never recreate the task/model call.
      return view(g,"UNCONFIRMED");
    }
  }
  async function enable(taskId,actorId,{expectedVersion,maxEvents=20,durationMs=15*60000,developmentBoundary,prepareFiles=false,rehearseFiles=false}={}) {
    const task=getTask(taskId);
    if(task.submittedBy!==actorId || !ownerAllowed(task))throw fail(403,"AGENT_BACKGROUND_OWNER_REQUIRED");
    if(expectedVersion!==task.version)throw fail(409,"STALE_AGENT_VERSION");
    assertExecutionScope(task,developmentBoundary);
    if(typeof prepareFiles!=="boolean")throw fail(422,"AGENT_BACKGROUND_PREPARATION_INVALID");
    if(prepareFiles && (servicePlanning || !preparePackage))throw fail(503,"AGENT_BACKGROUND_PREPARATION_UNAVAILABLE");
    if(typeof rehearseFiles!=="boolean"||rehearseFiles&&!prepareFiles)throw fail(422,"AGENT_BACKGROUND_REHEARSAL_INVALID");
    if(rehearseFiles&&(servicePlanning||!dispatchRehearsal))throw fail(503,"AGENT_BACKGROUND_REHEARSAL_UNAVAILABLE");
    if(!Number.isSafeInteger(maxEvents)||maxEvents<1||maxEvents>20||!Number.isSafeInteger(durationMs)||durationMs<60000||durationMs>30*60000)
      throw fail(422,"AGENT_BACKGROUND_LIMIT_INVALID");
    let g=store.list("agent_background",project).find(x=>owns(x)&&x.taskId===taskId);
    if(g && g.status!=="ACTIVE")throw fail(409,"AGENT_BACKGROUND_REVIEW_REQUIRED");
    if(g && prepareFiles && !g.prepareFiles)throw fail(409,"AGENT_BACKGROUND_PREPARATION_NOT_GRANTED");
    if(g && rehearseFiles && !g.rehearseFiles)throw fail(409,"AGENT_BACKGROUND_REHEARSAL_NOT_GRANTED");
    if(g)assertExecutionScope(task,g.developmentBoundary);
    if(!g)g=store.create("agent_background",project,{...(servicePlanning?{taskKind}:{}),taskId,actorId,status:"ACTIVE",state:"QUEUED",contextDigest:contextDigest(task),
      ...(prepareFiles?{prepareFiles:true}:{}),
      ...(rehearseFiles?{rehearseFiles:true}:{}),
      expiresAt:now()+durationMs,maxEvents,consumedEvents:0,scope:servicePlanning?'DATA_SERVICE_DESIGN':"SQL_DEVELOPMENT",publicationAutomatic:false,...(developmentBoundary?{developmentBoundary}:{})});
    await persist();return schedule(g,task);
  }
  async function cancel(taskId,actorId,{developmentBoundary}={}) {
    const task=getTask(taskId),g=grantFor(taskId);
    if(task.submittedBy!==actorId)throw fail(403,"AGENT_BACKGROUND_OWNER_REQUIRED");
    (assertCancelScope??assertExecutionScope)(task,developmentBoundary??g?.developmentBoundary);
    if(!g)return{protocol:eventProtocol,taskId,status:"INACTIVE"};
    return stop(g,"CANCELLED","USER_STOPPED_BACKGROUND");
  }
  async function resume(taskId,actorId,{expectedVersion,confirmModelRetry=false,durationMs=15*60000,developmentBoundary}={}) {
    const task=getTask(taskId);
    if(task.submittedBy!==actorId || !ownerAllowed(task))throw fail(403,"AGENT_BACKGROUND_OWNER_REQUIRED");
    assertExecutionScope(task,developmentBoundary);
    if(!Number.isSafeInteger(durationMs)||durationMs<60000||durationMs>15*60000)throw fail(422,"AGENT_BACKGROUND_LIMIT_INVALID");
    let g=store.list("agent_background",project).find(x=>owns(x)&&x.taskId===taskId);
    const expiredOrRebound=g?.status==='ACTIVE'&&(g.expiresAt<=now()||scoped(task,g));
    const reviewedServiceRedrive=servicePlanning&&g?.status==='ACTIVE'&&task.stage==='READY_FOR_MODEL';
    if(!g || !["NEEDS_CONFIRMATION","EXPIRED","PAUSED","CANCELLED"].includes(g.status)&&!expiredOrRebound&&!reviewedServiceRedrive)throw fail(409,"AGENT_BACKGROUND_REVIEW_REQUIRED");
    if(g.contextDigest!==contextDigest(task))throw fail(409,"AGENT_BACKGROUND_CONTEXT_CHANGED");
    if(g.consumedEvents>=g.maxEvents)throw fail(409,"AGENT_BACKGROUND_EVENT_LIMIT");
    if(deliveryPending(g,task)){
      if(preparationPending(g,task)&&!preparePackage)throw fail(503,"AGENT_BACKGROUND_PREPARATION_UNAVAILABLE");
      if(rehearsalPending(g,task)&&!dispatchRehearsal)throw fail(503,"AGENT_BACKGROUND_REHEARSAL_UNAVAILABLE");
      if(expectedVersion!==task.version)throw fail(409,"STALE_AGENT_VERSION");
      if(confirmModelRetry!==false)throw fail(422,"AGENT_BACKGROUND_PREPARATION_INVALID");
    }else{
      if(!engine?.prepareResume)throw fail(503,"AGENT_BACKGROUND_RESUME_UNAVAILABLE");
      await engine.prepareResume(taskId,{expectedVersion,confirmModelRetry});
    }
    // No limit/count reset. The review renews only a bounded execution window.
    g=patch(g,{status:"ACTIVE",state:"QUEUED",code:undefined,expiresAt:now()+durationMs,developmentBoundary,
      review:{actorId,taskVersion:servicePlanning?getTask(taskId).version:expectedVersion,...(servicePlanning?{reviewedTaskVersion:expectedVersion}:{}),reviewedAt:new Date(now()).toISOString(),confirmModelRetry}});
    await persist();return schedule(g,getTask(taskId));
  }
  const status=taskId=>{
    const g=store.list("agent_background",project).find(x=>owns(x)&&x.taskId===taskId);
    return g?{...view(g),...(scoped(getTask(taskId),g)?{scopeBlocked:true}:{})}:{protocol:eventProtocol,taskId,status:"INACTIVE",cloudDriverVerified:false};
  };
  async function consumeWake(object) {
    const wake=store.get("agent_wake",object.id,project);
    if(!owns(wake))return{protocol:eventProtocol,state:"IGNORED_UNREGISTERED"};
    let g=store.get("agent_background",wake.grantId,project);
    if(!owns(g) || g.status!=="ACTIVE")return{protocol:eventProtocol,state:"INACTIVE"};
    const denied=scoped(getTask(g.taskId),g);if(denied)return denied;
    const raw=await transport.read(object.key);
    if(typeof raw!=="string"||Buffer.byteLength(raw)>16384||hash(raw)!==wake.bodyHash)throw fail(401,"AGENT_WAKE_BODY_MISMATCH");
    let envelope;try{envelope=JSON.parse(raw);}catch{throw fail(422,"AGENT_WAKE_INVALID");}
    const b=envelope?.body;
    if(!b || b.wakeId!==wake.id || b.grantId!==g.id || b.taskId!==g.taskId || b.taskVersion!==wake.taskVersion || b.projectId!==project ||
      b.protocol!==wakeProtocol || servicePlanning&&b.taskKind!==taskKind || !equal(envelope.signature,signature(b,config.secret,wakeProtocol)))throw fail(401,"AGENT_WAKE_SIGNATURE_INVALID");
    if(b.expiresAt!==g.expiresAt)return{protocol:eventProtocol,state:"IGNORED_SUPERSEDED"};
    if(wake.status==="DONE"){
      const current=getTask(g.taskId);
      if(readyFor(current)||deliveryPending(g,current)){
        const next=await schedule(g,current);
        if(next.delivery==="UNCONFIRMED")throw fail(503,"AGENT_WAKE_DELIVERY_UNCONFIRMED");
        return next;
      }
      return{protocol:eventProtocol,state:"REPLAYED"};
    }
    const task=getTask(g.taskId),gated=await live(g,task);if(gated)return gated;
    if(wake.status!=="CLAIMED"){
      if(g.consumedEvents>=g.maxEvents)return stop(g,"PAUSED","AGENT_BACKGROUND_EVENT_LIMIT");
      if(task.version!==wake.taskVersion){
        store.update("agent_wake",wake.id,project,{status:"DONE",outcome:"STALE"},{expectedVersion:wake.version});await persist();
        return readyFor(task)||deliveryPending(g,task)?schedule(g,task):view(g,"STALE_EVENT");
      }
      g=patch(g,{consumedEvents:g.consumedEvents+1,state:"RUNNING"});
      store.update("agent_wake",wake.id,project,{status:"CLAIMED"},{expectedVersion:wake.version});await persist();
    }
    const result=deliveryPending(g,task) ? {state:"PACKAGE_PREPARATION"}
      : await dispatcher.tick({requestId:wake.id,taskId:g.taskId,signedBackgroundEvent:true});
    if(["BUSY","IN_PROGRESS","LEASE_EXPIRED"].includes(result.state))throw fail(503,"AGENT_EVENT_LEASE_BUSY");
    g=store.get("agent_background",g.id,project);
    if(!owns(g)||g.status!=='ACTIVE')return{protocol:eventProtocol,state:'INACTIVE'};
    const fresh=getTask(g.taskId);
    if(result.state==="STEP_FAILED")return stop(g,"PAUSED",result.code);
    let ended=await live(g,fresh);
    if(!ended && preparationPending(g,fresh)){
      if(!preparePackage)return stop(g,"PAUSED","AGENT_BACKGROUND_PREPARATION_UNAVAILABLE");
      // Replayed claims use the original grant id, including after a lost
      // artifact acknowledgement. This callback only persists the package.
      const preparedDelivery=await preparePackage(fresh,g.id);
      g=patch(g,{preparedDelivery});
      if(g.rehearseFiles)await persist();
      ended=await live(g,fresh);
    }
    if(!ended&&rehearsalPending(g,fresh)){
      if(!dispatchRehearsal)return stop(g,"PAUSED","AGENT_BACKGROUND_REHEARSAL_UNAVAILABLE");
      const rehearsalDispatch=await dispatchRehearsal(fresh,g);
      g=patch(g,{rehearsalDispatch,...(rehearsalDispatch.state==="DELIVERY_UNKNOWN"?
        {delivery:"UNCONFIRMED",code:"AGENT_BACKGROUND_REHEARSAL_DELIVERY_UNCONFIRMED"}:{delivery:"ACKNOWLEDGED"})});
      if(rehearsalDispatch.state==="DELIVERY_UNKNOWN"){
        await persist();
        throw fail(503,"AGENT_BACKGROUND_REHEARSAL_DELIVERY_UNCONFIRMED");
      }
      ended=await live(g,fresh);
    }
    const receipt=store.get("agent_wake",wake.id,project);
    store.update("agent_wake",receipt.id,project,{status:"DONE",outcome:result.state},{expectedVersion:receipt.version});await persist();
    if(ended)return ended;
    if(readyFor(fresh)){
      const next=await schedule(g,fresh);
      if(next.delivery==="UNCONFIRMED")throw fail(503,"AGENT_WAKE_DELIVERY_UNCONFIRMED");
      return next;
    }
    g=patch(g,{state:fresh.stage==="WAITING_FOR_RUN"?"WAITING_FOR_RESULT":fresh.stage});await persist();return view(g);
  }
  async function consumeResult(object) {
    const run=store.get("run",object.id,project);
    if(!run) {
      const rehearsal=await settleRehearsal?.(object);
      return {protocol:agentEventProtocol,...(rehearsal??{state:"IGNORED_UNREGISTERED"})};
    }
    if(run.remoteSubmission?.prepared?.resultKey!==object.key)return{protocol:agentEventProtocol,state:"IGNORED_UNREGISTERED"};
    const task=store.list("agent",project).find(t=>t.executionMode===durableSqlAgentMode && t.runId===run.id),g=task&&grantFor(task.id);
    if(!g)return{protocol:agentEventProtocol,state:"INACTIVE"};
    const gated=await live(g,task);if(gated)return gated;
    const raw=await transport.read(object.key);
    if(typeof raw!=="string" || Buffer.byteLength(raw)>2*1024*1024)throw fail(422,"AGENT_RESULT_OBJECT_INVALID");
    let envelope;try{envelope=JSON.parse(raw);}catch{throw fail(422,"AGENT_RESULT_OBJECT_INVALID");}
    verifyQueuedSparkResult(envelope,run.id,queueConfig);
    if(task.stage!=="WAITING_FOR_RUN"&&!deliveryPending(g,task))return view(g,"STALE_RESULT");
    return schedule(g,task);
  }
  async function consume(event) {
    const object=parseAgentObjectEvent(event,config);
    if(servicePlanning&&object.kind!=='WAKE')return{protocol:eventProtocol,state:'IGNORED_UNRELATED'};
    return object.kind==="WAKE"?consumeWake(object):consumeResult(object);
  }
  return{enable,resume,cancel,status,consume};
}
