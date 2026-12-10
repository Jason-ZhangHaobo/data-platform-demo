import {preparationTestBinding,assertPreparationSelection} from './invited-preparation-test.mjs';
import { DataServiceManager, serviceHash, serviceVersionConfigValid } from "./data-services.mjs";
import { readPrivateReleaseBatch } from "./private-release-source.mjs";
import {servicePlanSourceBinding,servicePlanSourceQuery} from './service-plan-request.mjs';
import {getContext,validationFamilyForContext} from './context.mjs';
import { matchSavedServicePlanRead, privateServiceRoute, privateServiceSourceSelection } from "./private-service-routes.mjs";
import { serviceGrantReceipt, serviceGrantRequestPath } from "./service-grant-request.mjs";
import { matchServiceDraftRequest, serviceDraftReceipt } from "./service-draft-request.mjs";
import { privateServiceRecovery } from "./private-service-recovery.mjs";
import { publishServiceReviewed, activateServiceReviewed, readReviewedServiceSwitch } from "./service-version-governance.mjs";
import { matchServiceSwitchRequest, parseServiceSwitchRequest } from "./service-switch-request.mjs";
import { fundDapiContract } from "./fund-dapi-contract.mjs";
import { expectedFundCallPage } from "./fund-call-result.mjs";
import { fundContext } from "./fund-lookthrough.mjs";
import { fundAgentTaskConsumption } from "./fund-agent-task-consumption.mjs";
import { privateTaskConsumption } from "./private-task-consumption.mjs";
import { createServicePilotGuard, assertServiceMutation } from "./public-service-access.mjs";
import {isInvitedPagesGrantKey,assertPagesGrantWindow,pagesGrantBinding,pagesGrantSelection,readPagesGrant} from './invited-pages-grant.mjs';
import {createDurableServiceAgent} from './durable-service-agent.mjs';
import {assertServiceAgentMutation} from './private-service-agent-policy.mjs';
import {consumerCredentialProof,consumerDigest} from './consumer-source.mjs';
import {storedServiceCallAttribution} from './service-consumption-attribution.mjs';
import {invitedBatchPages,invitedBatchApplications} from './invited-batch-consumption.mjs';
import {createAgentConsumptionWake,readAgentConsumptionReceipt,savedBatchConsumptionRequests} from './agent-consumption-wake.mjs';
import {agentConsumptionPath,readAgentConsumption} from './agent-consumption-request.mjs';
import {bindServicePlanProposal} from './service-plan-proposal.mjs';
import {reviewedFundDeliveryReceipt} from './reviewed-fund-service-draft.mjs';
import {reviewedFundConsumption} from './reviewed-fund-consumption.mjs';
const uuid="[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const fail=(status,message,code="PRIVATE_SERVICE_ACCESS_DENIED")=>Object.assign(new Error(message),{status,code});

// One shared allowlist for the private transport, temporary preview and router.
export { privateServiceRoute } from "./private-service-routes.mjs";

export function createPrivateDataServices({store,businessStore,project,auth,now,origin,bootId,pilotConfig,ownerOnlyReviewedSources=Boolean(pilotConfig),persist=async()=>store.flush?.(),consumptionTransport,
  agentConfig,planner,assertModelBudget=()=>{throw Error('Model budget not configured');},budgetOverview=()=>{throw Error('Budget not configured');},modelLeaseMs,waitForModel,backgroundView,dispatchPlan,cancelPlan}) {
  const get=(kind,id)=>typeof id==="string"?store.get(kind,id,project):undefined;
  const source=id=>readPrivateReleaseBatch(store,project,id).batch;
  const manager=new DataServiceManager({store,businessStore,project,scope:"PRIVATE_CLOUD_TEST",releaseRunFor:source,verifySource:run=>source(run?.id),fundSourceFor:run=>run?.fundSource,now,
    persistAdmission:persist});
  const pilot = pilotConfig ? createServicePilotGuard({config:pilotConfig,store,project,source,detail:id=>manager.detail(id),now}) : undefined;
  const actor=req=>{const a=auth.sessionFromHeaders(req.headers);if(!a)throw fail(401,"请先登录受邀账号","AUTHENTICATION_REQUIRED");return a;};
  function readPlan(id,owner){
    const plan=agentPlanner.read(id,owner),delivery=reviewedFundDeliveryReceipt({store,project,plan,owner});
    return delivery?{...plan,delivery}:plan;
  }
  const manualReleaseOwned=(a,release)=>{
    const bundle=get("delivery_package",release?.packageId),origin=bundle?.manifest?.source,attribution=origin?.attribution;
    if(!release||!bundle)return false;
    if (origin?.fundDevelopment)
      return Boolean(attribution?.kind==="FUND_AGENT_GENERATED" && a?.user?.id===attribution.actorId &&
        release.submittedBy===a.user.id && release.sourceAgentTaskId===attribution.originAgentTaskId &&
        release.sourceKind==="AGENT" && get("agent",release.sourceAgentTaskId)?.submittedBy===a.user.id);
    const manual=attribution!==undefined||[release,bundle].some(item=>item.sourceKind==="MANUAL"||item.sourceAttribution==="ENGINEER_ASSISTED");
    if(!manual) {
      if(ownerOnlyReviewedSources && release.sourceKind==="AGENT" && release.reviewDigest) {
        const owner=a?.user?.id;
        if(!owner || release.submittedBy!==owner || get("agent",release.sourceAgentTaskId)?.submittedBy!==owner)return false;
      }
      return [undefined,"AGENT"].includes(release.sourceKind)&&[undefined,"AGENT"].includes(bundle.sourceKind);
    }
    if(attribution?.kind==='ENGINEER_AUTHORED')return Boolean(a?.user?.id&&attribution.actorId===a.user.id&&release.submittedBy===a.user.id&&release.manualDeliveryTaskId===bundle.manualDeliveryTaskId&&release.sourceAgentTaskId===undefined&&get('manual_delivery_task',release.manualDeliveryTaskId)?.submittedBy===a.user.id&&release.sourceKind==='MANUAL'&&release.sourceAttribution==='ENGINEER_AUTHORED'&&release.agentIndependentE2E===false&&bundle.digest===release.packageDigest&&bundle.sourceRunId===origin.runId&&release.sourceRunId===origin.runId&&release.sourceRevisionId===origin.revisionId&&release.sourceCodeHash===origin.sqlHash);
    const owner=a?.user?.id;
    return Boolean(typeof owner==="string"&&owner&&release.sourceKind==="MANUAL"&&release.sourceAttribution==="ENGINEER_ASSISTED"&&release.agentIndependentE2E===false&&
      bundle.sourceKind==="MANUAL"&&bundle.agentIndependentE2E===false&&bundle.digest===release.packageDigest&&
      attribution?.kind==="ENGINEER_ASSISTED"&&attribution.agentIndependentE2E===false&&attribution.actorId===owner&&
      attribution.originAgentTaskId===release.sourceAgentTaskId&&release.submittedBy===owner&&get("agent",release.sourceAgentTaskId)?.submittedBy===owner&&
      bundle.sourceRunId===origin.runId&&release.sourceRunId===origin.runId&&release.sourceRevisionId===origin.revisionId&&release.sourceCodeHash===origin.sqlHash);
  };
  const versionOwned=(a,version)=>{
    if(!version||version.scope!=="PRIVATE_CLOUD_TEST")return false;
    if(version.serviceType==="DAPI"){
      const run=get("release_run",version.sourceReleaseRunId),release=get("release",version.sourceReleaseId);
      if(!run||!release||run.releaseId!==release.id||run.packageId!==release.packageId||run.packageDigest!==version.sourcePackageDigest||
        release.packageDigest!==version.sourcePackageDigest||!manualReleaseOwned(a,release))return false;
      if(release.manualDeliveryTaskId)return run.sourceKind==='MANUAL'&&run.sourceAttribution==='ENGINEER_AUTHORED'&&run.agentIndependentE2E===false&&run.submittedBy===a?.user?.id&&run.manualDeliveryTaskId===release.manualDeliveryTaskId&&run.sourceAgentTaskId===undefined&&run.sourceRunId===release.sourceRunId;
      return release.sourceKind==="MANUAL"
        ? run.sourceKind==="MANUAL"&&run.sourceAttribution==="ENGINEER_ASSISTED"&&run.agentIndependentE2E===false&&run.submittedBy===a?.user?.id&&
          run.sourceAgentTaskId===release.sourceAgentTaskId&&run.sourceRunId===release.sourceRunId
        : [undefined,"AGENT"].includes(run.sourceKind)&&run.sourceAttribution!=="ENGINEER_ASSISTED";
    }
    if(version.serviceType!=="XAPI"||!Array.isArray(version.steps)||version.steps.length<2||version.steps.length>5)return false;
    return version.steps.every(step=>{
      const child=get("data_service_version",step.dapiVersionId);
      return child?.serviceId===step.dapiId&&child.serviceType==="DAPI"&&versionOwned(a,child);
    });
  };
  const assertApplicationVersion=({service,application,version})=>{
    // Invoke supplies the actual published root and pinned children. A private
    // draft or an unrelated historical version must not alter a live Agent grant.
    if(!application||application.scope!=="PRIVATE_CLOUD_TEST"||version?.serviceId!==service.id||!versionOwned({user:{id:application.createdBy}},version))
      throw fail(403,"应用创建者无权调用当前人工来源版本","MANUAL_SERVICE_APPLICATION_OWNER_REQUIRED");
  };
  // ADMIN retains the legacy Agent policy, but cannot inherit another
  // engineer's manual services, pinned children, applications or call history.
  const manualSourcesOwned=(a,item,seen=new Set())=>{
    if(!item)return false;
    const key=`${item.serviceType??"app"}:${item.id}`;
    if(seen.has(key))return true;
    seen.add(key);
    if(item.serviceType===undefined&&Array.isArray(item.serviceIds))return item.serviceIds.every(id=>manualSourcesOwned(a,get("data_service",id),seen));
    // Detail/history/recovery expose all saved versions, not only the two current
    // pointers. Switching back to Agent cannot unprotect an earlier manual source.
    const versions=store.list("data_service_version",project).filter(version=>version.serviceId===item.id);
    return versions.some(version=>version.id===item.currentVersionId)&&(!item.publishedVersionId||versions.some(version=>version.id===item.publishedVersionId))&&
      versions.every(version=>versionOwned(a,version));
  };
  const owned=(a,item)=>{
    if(!item||item.scope!=="PRIVATE_CLOUD_TEST")return false;
    // Losing access to a service version must not remove an application's own
    // creator's ability to inspect/revoke that token. This exposes no service history.
    if(item.serviceType===undefined&&Array.isArray(item.serviceIds)&&item.createdBy===a.user.id)return true;
    return Boolean((a.role==="ADMIN"||item.createdBy===a.user.id)&&manualSourcesOwned(a,item));
  };
  const requireOwned=(a,item)=>{if(!owned(a,item))throw fail(403,"无权管理其他用户的数据服务");return item;};
  const sourceOwner=(a,run)=>{const release=get("release",run.releaseId),task=get(release.manualDeliveryTaskId?"manual_delivery_task":"agent",release.manualDeliveryTaskId??release.sourceAgentTaskId);if(!task || (a.role!=="ADMIN" && task.submittedBy!==a.user.id)||!manualReleaseOwned(a,release))throw fail(403,"无权使用该发布批次");};
  const planningFields=run=>run.fundSource?fundDapiContract.fields.map(field=>field.name):
    ['client_id','holding_market_value','available_cash','total_assets','security_count'];
  const planningSnapshotMatches=(version,run)=>{
    const snapshot=businessStore.snapshotEvidence(version.snapshotId);
    return version.snapshotId===`release-run:${run.id}`&&snapshot?.integrityVerified&&snapshot.contentHash===version.snapshotHash&&
      (run.fundSource?version.outputContractId===fundDapiContract.id&&version.sourceEvidence&&
        serviceHash(version.sourceEvidence)===serviceHash(run.fundSource.evidence):version.outputContractId!==fundDapiContract.id);
  };
  // This is a read-only authority adapter, not a model execution grant. Keep it
  // behind the same source/ownership checks as manual service development.
  const agentContext=(a,input)=>{
    const binding=servicePlanSourceBinding(input),run=source(binding.sourceReleaseRunId),release=get('release',run.releaseId);
    sourceOwner(a,run);
    if(run.releaseId!==binding.releaseId||run.packageDigest!==binding.packageDigest||(binding.manualDeliveryTaskId?release.manualDeliveryTaskId!==binding.manualDeliveryTaskId||release.sourceAgentTaskId!==undefined:release.sourceAgentTaskId!==binding.taskId||release.manualDeliveryTaskId!==undefined))
      throw fail(409,'发布批次与所选任务、交付包或发布不一致','SERVICE_PLAN_SOURCE_MISMATCH');
    if(pilotConfig&&((binding.manualDeliveryTaskId?pilotConfig.plan.manualDeliveryTaskId!==binding.manualDeliveryTaskId||pilotConfig.plan.taskId!==undefined:pilotConfig.plan.taskId!==binding.taskId||pilotConfig.plan.manualDeliveryTaskId!==undefined)||pilotConfig.plan.packageDigest!==binding.packageDigest||pilotConfig.plan.sourceReleaseRunId!==run.id))
      throw fail(403,'上下文不属于当前限定消费来源','PUBLIC_SERVICE_TARGET_MISMATCH');
    const bundle=get('delivery_package',run.packageId),origin=bundle.manifest.source,context=getContext(origin.contextId),family=validationFamilyForContext(origin.contextId);
    if (run.fundSource && get('agent',binding.taskId)?.submittedBy!==a.user.id)
      throw fail(403,"基金接口规划须由原任务所属人操作","SERVICE_PLAN_SOURCE_OWNER");
    // getContext has a legacy default. A missing/unregistered manifest context
    // must never acquire that default or borrow a mutable Agent context instead.
    if(typeof origin.contextId!=='string'||context.id!==origin.contextId||family?.id!==origin.validationContractId||!family?.contextIds.includes(context.id))
      throw fail(409,'发布包业务口径未登记或与独立断言契约不一致','SERVICE_PLAN_CONTEXT_UNAVAILABLE');
    const fields=planningFields(run),available=[];let unavailableServiceCount=0;
    for(const item of store.list('data_service',project)){
      if(item.serviceType!=='DAPI'||item.scope!=='PRIVATE_CLOUD_TEST'||item.status!=='PUBLISHED'||!owned(a,item))continue;
      const version=get('data_service_version',item.publishedVersionId);
      if(!version||version.sourceReleaseRunId!==run.id||version.sourceReleaseId!==release.id||version.sourcePackageDigest!==binding.packageDigest)continue;
      if(version.serviceId!==item.id||version.status!=='PUBLISHED'||!versionOwned(a,version)||!serviceVersionConfigValid(version)||
        !planningSnapshotMatches(version,run)||
        !Array.isArray(version.fields)||version.fields.length<1||version.fields.length>5||new Set(version.fields).size!==version.fields.length||
        version.fields.some(field=>!fields.includes(field))){unavailableServiceCount++;continue;}
      available.push({id:item.id,name:item.name,slug:item.slug,serviceType:'DAPI',status:'PUBLISHED',publishedVersion:{id:version.id,configHash:version.configHash,fields:[...version.fields]}});
    }
    const services=available.sort((a,b)=>a.id.localeCompare(b.id)).slice(0,100);
    return {protocol:'shuduo-service-agent-context/v1',scope:'PRIVATE_CLOUD_TEST',sourceBinding:binding,sourceKind:release.sourceKind??'AGENT',
      ...(release.sourceKind==='MANUAL'?{sourceAttribution:binding.manualDeliveryTaskId?'ENGINEER_AUTHORED':'ENGINEER_ASSISTED'}:{}),
      sourceContext:{id:context.id,name:context.name,definition:context.definition,validationContractId:family.id,metricLabels:family.metricLabels},
      releaseRuns:[{id:run.id,releaseId:release.id,packageDigest:binding.packageDigest,...(binding.manualDeliveryTaskId?{manualDeliveryTaskId:binding.manualDeliveryTaskId}:{sourceAgentTaskId:binding.taskId}),sourceRevisionId:origin.revisionId,sourceRunId:origin.runId,
        scope:'PRIVATE_CLOUD_TEST',sourceKind:release.sourceKind??'AGENT',status:run.status,published:true,schedulerTriggered:true,engine:run.engine,engineVersion:run.engineVersion}],
      services,resourceVersions:services.map(item=>({serviceId:item.id,versionId:item.publishedVersion.id,configHash:item.publishedVersion.configHash,fields:[...item.publishedVersion.fields]})),
      resourcesTruncated:available.length>100,unavailableServiceCount,planning:{enabled:false,code:'PRIVATE_SERVICE_AGENT_EXECUTION_NOT_ENABLED'},agentIndependentE2E:false,publicDeployed:false};
  };
  const bodyKeys=(b,keys)=>{if(!b || Array.isArray(b)||Object.keys(b).some(k=>!keys.includes(k)))throw fail(422,"请求包含未支持字段","INVALID_PRIVATE_SERVICE_INPUT");return b;};
  const service=(a,id)=>requireOwned(a,manager.detail(id));
  const readDraftRequest = (req, lookup) => {
    if(req.headers.authorization!==undefined)throw fail(401,"请使用原草稿账号登录","AUTHENTICATION_REQUIRED");
    const a=actor(req), type=lookup.type.toUpperCase();
    const id=store.deduplicatedId(`${project}:private-service:${a.user.id}:${type}:${lookup.requestId}`);
    const item=id&&get("data_service",id);
    if (!item || item.createdBy!==a.user.id) return serviceDraftReceipt(lookup);
    const ownedService=service(a,id);
    pilot?.assertService(ownedService);
    return serviceDraftReceipt(lookup,ownedService);
  };
  const readSwitchRequest = (req, lookup, params) => {
    if(req.headers.authorization!==undefined)throw fail(401,"请使用原审阅账号登录","AUTHENTICATION_REQUIRED");
    const a=actor(req), request=parseServiceSwitchRequest(lookup,params), item=service(a,request.serviceId);
    pilot?.assertService(item);
    return readReviewedServiceSwitch({manager,store,project,actorId:a.user.id,request});
  };
  const callOwned=(a,call)=>{
    const version=get("data_service_version",call.serviceVersionId);
    return version?.serviceId===call.serviceId&&versionOwned(a,version);
  };
  const checkInput=(a,type,b,version=false)=>{
    bodyKeys(b,type==="DAPI"?[...(version?[]:["name","slug"]),"sourceReleaseRunId","fields","timeoutMs","rateLimitPerMinute"]:[...(version?[]:["name","slug"]),"steps","timeoutMs","rateLimitPerMinute"]);
    if(type==="DAPI"){
      const batch=source(b.sourceReleaseRunId);
      sourceOwner(a,batch);
      if (batch.fundSource && !pilot) throw fail(403,"基金接口须使用确切的消费窗口","PUBLIC_SERVICE_TARGET_MISMATCH");
    }
    else if(b.steps!==undefined){if(!Array.isArray(b.steps))throw fail(422,"XAPI步骤无效");for(const s of b.steps){bodyKeys(s,["alias","dapiId","dapiVersionId"]);const child=service(a,s.dapiId);if (!pilot && child.publishedVersion?.outputContractId===fundDapiContract.id) throw fail(403,"基金接口须使用确切的消费窗口","PUBLIC_SERVICE_TARGET_MISMATCH");if(s.dapiVersionId && s.dapiVersionId!==child.publishedVersionId)throw fail(409,"XAPI子版本已经变更","STALE_SERVICE_VERSION");}}
  };
  const identity=id=>{const user=get('auth_user',id);return {user,role:user?.memberships?.find(item=>item.projectId===project)?.role};};
  const consumptionRoute='/api/v2'+agentConsumptionPath;
  const authorizeConsumption=binding=>{
    const a=identity(binding.actorId),s=binding.sourceBinding, nowMs=now?.()??Date.now();
    assertServiceMutation(pilotConfig,a,'POST',consumptionRoute,nowMs);
    if(a.user?.status!=='ACTIVE'||binding.pilotId!==pilotConfig.pilotId||binding.startsAt!==pilotConfig.startsAt||binding.expiresAt!==pilotConfig.expiresAt||
      s.taskId!==pilotConfig.plan.taskId||s.packageDigest!==pilotConfig.plan.packageDigest||s.sourceReleaseRunId!==pilotConfig.plan.sourceReleaseRunId)
      throw fail(403,'原委托与消费窗口不一致','AGENT_CONSUMPTION_SCOPE_DENIED');
    const batch=source(s.sourceReleaseRunId),release=get('release',s.releaseId),owner=get('agent',s.taskId);
    if(
      release?.sourceKind!=='AGENT'||release.sourceAgentTaskId!==s.taskId||release.submittedBy!==binding.actorId||owner?.submittedBy!==binding.actorId||
      !release.reviewDigest||batch.reviewDigest!==release.reviewDigest||batch.releaseId!==s.releaseId||batch.packageDigest!==s.packageDigest)
      throw fail(403,'原委托与消费窗口或发布批次不一致','AGENT_CONSUMPTION_SCOPE_DENIED');
    const app=get('service_app',binding.applicationId);
    pilot.assertApplicationGrant(app);
    if(app?.createdBy!==binding.actorId||app.status!=='ACTIVE'||Object.hasOwn(app,'customerAccess')||!(Date.parse(app.expiresAt)>nowMs)||!app.issuanceEvidence||
      serviceHash(app.issuanceEvidence)!==binding.issuanceDigest)
      throw fail(403,'原应用授权已失效','AGENT_CONSUMPTION_GRANT_INVALID');
    const targets={DAPI:get('data_service_version',binding.dapiVersionId),XAPI:get('data_service_version',binding.xapiVersionId)};
    for(const [type,version] of Object.entries(targets)) {
      const item=version&&pilot.assertService({id:version.serviceId});
      if(version?.serviceType!==type||version.configHash!==binding.configHashes[type]||item?.publishedVersionId!==version.id||!app.serviceIds.includes(item.id))
        throw fail(403,'原应用未授权确切 DAPI 及 XAPI 版本','AGENT_CONSUMPTION_GRANT_INVALID');
      assertApplicationVersion({service:item,application:app,version});
    }
    if (batch.fundSource) {
      const contextId=batch.source?.contextId;
      const context=typeof contextId==='string' && fundContext(contextId);
      if (!context || context.outputContractId!==pilotConfig.plan.outputContractId ||
          context.businessDate!==batch.fundSource.evidence.businessDate || !context.expected.length || context.expected.length>100 ||
          Object.values(targets).some(version=>version.outputContractId!==context.outputContractId))
        throw fail(409,'原基金交易日、固定接口版本或独立预期未确认','AGENT_CONSUMPTION_ASSERTION_UNAVAILABLE');
      const children=targets.XAPI.steps.map(step=>get('data_service_version',step.dapiVersionId));
      const page={page:1,pageSize:100};
      const fundResult=(version,selected)=>{
        const {rows,pagination}=expectedFundCallPage(version,selected,page,context);
        return {data:rows,pagination};
      };
      return {targets,expected:{DAPI:fundResult(targets.DAPI,[targets.DAPI]),XAPI:fundResult(targets.XAPI,children)}};
    }
    const fixture=getContext(get('delivery_package',batch.packageId).manifest.source.contextId).expected;
    if(!Array.isArray(fixture)||fixture.length<1||fixture.length>100)throw fail(409,'原业务口径缺少登记预期','AGENT_CONSUMPTION_ASSERTION_UNAVAILABLE');
    const rows=[...fixture].sort((left,right)=>left.client_id.localeCompare(right.client_id));
    const projectRow=(row,fields)=>Object.fromEntries(fields.map(field=>[field,row[field]]));
    const pagination={page:1,pageSize:100,total:rows.length,totalPages:1};
    const expected={DAPI:{data:rows.map(row=>projectRow(row,targets.DAPI.fields)),pagination},
      XAPI:{data:rows.map(row=>({client_id:row.client_id,...Object.fromEntries(targets.XAPI.steps.map(step=>[
        step.alias,projectRow(row,get('data_service_version',step.dapiVersionId).fields.filter(name=>name!=='client_id'))]))})),pagination}};
    return {targets,expected};
  };
  const consumptionWake=consumptionTransport&&pilotConfig?.sourceKind==='AGENT_TASK'
    ? createAgentConsumptionWake({...consumptionTransport,store,project,manager,authorize:authorizeConsumption,persist}):undefined;
  const readConsumptionJob=(req,requestId)=>readAgentConsumptionReceipt(store,project,actor(req).user.id,requestId);
  const assertPlanVersions=(actorId,binding,refs,current)=>{
    const a=identity(actorId),run=source(binding.sourceReleaseRunId);
    if(!Array.isArray(refs)||refs.length>100||new Set(refs.map(ref=>ref?.serviceId)).size!==refs.length)throw fail(409,'原规划固定版本记录不完整','SERVICE_PLAN_VERSION_CHANGED');
    for(const ref of refs){
      const item=get('data_service',ref?.serviceId),v=get('data_service_version',ref?.versionId);
      if(!item||!owned(a,item)||item.serviceType!=='DAPI'||!v||v.serviceId!==item.id||!versionOwned(a,v)||!serviceVersionConfigValid(v)||
        v.sourceReleaseRunId!==binding.sourceReleaseRunId||v.sourceReleaseId!==binding.releaseId||v.sourcePackageDigest!==binding.packageDigest||v.configHash!==ref.configHash||
        serviceHash(v.fields)!==serviceHash(ref.fields)||!planningSnapshotMatches(v,run)||
        current&&(item.status!=='PUBLISHED'||item.publishedVersionId!==v.id||v.status!=='PUBLISHED'))throw fail(409,'原规划DAPI固定版本、权限或快照已经变化','SERVICE_PLAN_VERSION_CHANGED');
    }
  };
  const isFundPlan=context=>context.sourceContext.validationContractId===fundDapiContract.id;
  const validateProposal=(value,context)=>{
    if(isFundPlan(context)&&value?.serviceType!=='XAPI')
      throw fail(422,'基金规划须组合原批次的金额与占比 DAPI','FUND_XAPI_PLAN_REQUIRED');
    const proposal=manager.validateAgentPlan(value);
    if(isFundPlan(context)){
      const versions=bindServicePlanProposal(proposal,context);
      if(versions.length!==2||!['exposure_amount','exposure_ratio'].every(field=>versions.some(version=>version.fields.includes(field))))
        throw fail(422,'方案须引用同批次的金额与占比固定版本','FUND_XAPI_PLAN_REQUIRED');
    }
    return proposal;
  };
  const agentPlanner=createDurableServiceAgent({store,project,config:agentConfig,now,modelLeaseMs,persist,planner,waitForModel,backgroundView,assertBudget:assertModelBudget,budgetOverview,
    contextFor:(actorId,binding)=>agentContext(identity(actorId),binding),assertVersions:assertPlanVersions,validateProposal,
    createDraft:(proposal,actorId)=>{
      const {serviceType,...body}=proposal,a=identity(actorId),context=agentContext(a,agentConfig.sourceBinding);
      if(isFundPlan(context))validateProposal(proposal,context);
      else checkInput(a,serviceType,body);
      const made=serviceType==='DAPI'?manager.createDapi(body):manager.createXapi(body);
      return store.update('data_service',made.id,project,{createdBy:actorId,scope:'PRIVATE_CLOUD_TEST'});
    },draftDetail:(id,actorId)=>service(identity(actorId),id)});
  async function readTaskEvidence(req, params, verifySavedRelease, {publicationAttachment=false,reviewedSelection}={}) {
    const a = actor(req), owner = a.user.id;
    const selection = privateServiceSourceSelection(params, true);
    if (!selection || (verifySavedRelease && (!selection.taskId || !selection.releaseId)))
      throw fail(422, "需提供任务编号、确切包摘要及合法发布选择", "INVALID_CONSUMPTION_INPUT");
    const { taskId, manualDeliveryTaskId, packageDigest, releaseId, callIdDigest, batchId, versionHistory } = selection;
    const history=publicationAttachment||versionHistory==="original";
    const task = get(manualDeliveryTaskId ? "manual_delivery_task" : "agent", manualDeliveryTaskId ?? taskId);
    if (!task || ((task.fundPreparation || manualDeliveryTaskId || batchId || verifySavedRelease || a.role !== "ADMIN") && task.submittedBy !== owner))
      throw fail(403, "无权读取此任务消费证据");
    const releases = store.list("release", project).filter(release =>
      (manualDeliveryTaskId
        ? release.manualDeliveryTaskId === manualDeliveryTaskId && release.sourceAgentTaskId === undefined
        : release.sourceAgentTaskId === taskId && release.manualDeliveryTaskId === undefined) &&
      release.packageDigest === packageDigest && (releaseId === undefined || release.id === releaseId));
    if (releases.some(release => !manualReleaseOwned(a, release)))
      throw fail(403, "仅原任务创建者与发布者可读取该来源的消费记录");
    if (batchId) {
      const selectedRun = get('release_run',batchId);
      if (releases.length !== 1 || releases[0].submittedBy !== owner || selectedRun?.releaseId !== releaseId)
        throw fail(409, "消费记录与所选原发布批次不一致", "CONSUMPTION_PUBLICATION_UNCONFIRMED");
      const batch = source(batchId);
      sourceOwner(a,batch);
      if (releases.length !== 1 || releases[0].sourceKind !== "AGENT" || !releases[0].reviewDigest ||
          batch.releaseId !== releaseId || batch.packageDigest !== packageDigest || batch.reviewDigest !== releases[0].reviewDigest)
        throw fail(409, "消费记录与所选原发布批次不一致", "CONSUMPTION_PUBLICATION_UNCONFIRMED");
    }
    if (verifySavedRelease) {
      if (releases.length !== 1) throw fail(409, "原发布与所选消费来源不一致", "CONSUMPTION_PUBLICATION_UNCONFIRMED");
      verifySavedRelease(taskId, releases[0], owner);
    }
    const withBatchDelegation=report=>({...report,...invitedBatchApplications({store,project,manager,report,owner,batchId,reviewedSelection}),
      ...savedBatchConsumptionRequests(store,project,owner,{taskId,packageDigest,releaseId,sourceReleaseRunId:batchId},reviewedSelection?.applications)});
    if (task.fundPreparation) {
      if(versionHistory)throw fail(422,"此批次版本历史仅用于客户持仓消费核对","INVALID_CONSUMPTION_INPUT");
      if (!releaseId || releases.length!==1) throw fail(409,"基金消费须选择原发布和包","FUND_AGENT_CONSUMPTION_UNCONFIRMED");
      const report=await fundAgentTaskConsumption({store,project,agent:task,packageDigest,releaseId,batchId,callIdDigest,manager,publicationAttachment,reviewedSelection,
        canReadService:item=>owned(a,item),privateSources:()=>store.list("release_run",project)
          .filter(run=>run.releaseId===releaseId).sort((a,b)=>a.sequence-b.sequence).map(run=>{
            const verified=source(run.id);sourceOwner(a,verified);
            return {id:verified.id,sourceEvidence:verified.fundSource?.evidence};
          })});
      if (!batchId || callIdDigest) return report;
      const observed=withBatchDelegation(report);
      return publicationAttachment ? {...observed,agentReceipts:observed.agentConsumptionRequests
        .map(({requestId})=>readAgentConsumptionReceipt(store,project,owner,requestId))} : observed;
    }
    const report=await privateTaskConsumption({ taskId, manualDeliveryTaskId, packageDigest, releaseId, callIdDigest, batchId,
      includeRetiredBatchVersions:history,
      now,
      getPackage: id => get("delivery_package", id),
      services: manager.list().filter(item => owned(a, item)), ownedService: id => service(a, id),
      getVersion: id => get("data_service_version", id),
      source: id => { const run = source(id); sourceOwner(a, run); return run; }, getRelease: id => get("release", id),
      application: id => get("service_app", id) ? manager.application(id) : undefined,
      calls: id => manager.listCalls(id).filter(call => callOwned(a, call)),
      callAttribution: (call,version,source) => storedServiceCallAttribution({store,project,call,version,source}),
      recheckCall: (id, callId, options) => {
        const call = get("service_call", callId);
        assertApplicationVersion({ service: manager.detail(id), application: get("service_app", call?.applicationId),
          version: get("data_service_version", call?.serviceVersionId) });
        return manager.recheckCall(id, callId, options);
      },
    });
    if (!batchId || callIdDigest) return report;
    const calls=manager.listCalls();
    for (const entry of report.services) {
      const pages=await invitedBatchPages({store,project,manager,entry,calls,owner,includeSavedPageCall:history});
      if (pages) Object.assign(entry,pages);
    }
    return withBatchDelegation(versionHistory?{...report,versionHistory}:report);
  }
  function readSavedPlan(req,{id,consumption}){
    const owner=actor(req).user.id,plan=readPlan(id,owner);
    if(!consumption)return plan;
    return reviewedFundConsumption({store,project,plan,owner,loadReport:reviewedSelection=>{
      const source=plan.sourceBinding;
      const query=new URLSearchParams({agent_task_id:source.taskId,package_digest:source.packageDigest,
        release_id:source.releaseId,release_batch_id:source.sourceReleaseRunId});
      return readTaskEvidence(req,query,undefined,{publicationAttachment:true,reviewedSelection});
    }});
  }
  function readReleaseSources(req, params, verifySavedRelease) {
    const a=actor(req),selection=privateServiceSourceSelection(params);
    if(!selection)throw fail(422,"发布来源选择不完整");
    const {taskId,manualDeliveryTaskId,packageDigest,releaseId}=selection,selected=releaseId&&get("release",releaseId);
    if(verifySavedRelease){
      if(!taskId||!releaseId||!packageDigest||manualDeliveryTaskId)throw fail(422,"须提供原任务、包摘要及发布编号","INVALID_CONSUMPTION_INPUT");
      const task=get("agent",taskId);
      if(!task||task.submittedBy!==a.user.id)throw fail(403,"无权读取此任务消费证据");
      if(!selected||selected.sourceAgentTaskId!==taskId||selected.manualDeliveryTaskId!==undefined||selected.packageDigest!==packageDigest)
        throw fail(409,"原发布与所选消费来源不一致","CONSUMPTION_PUBLICATION_UNCONFIRMED");
      verifySavedRelease(taskId,selected,a.user.id);
    }
    if(selected&&(manualDeliveryTaskId?selected.manualDeliveryTaskId===manualDeliveryTaskId:selected.sourceAgentTaskId===taskId)&&selected.packageDigest===packageDigest&&!manualReleaseOwned(a,selected))
      throw fail(403,"仅原任务创建者与发布者可读取该发布来源");
    const rows=[];
    for(const r of store.list("release_run",project)){
      if(releaseId&&r.releaseId!==releaseId)continue;
      try{
        const run=source(r.id);
        sourceOwner(a,run);
        const release=get("release",run.releaseId);
        if(manualDeliveryTaskId&&(release.manualDeliveryTaskId!==manualDeliveryTaskId||release.sourceAgentTaskId!==undefined)||
            taskId&&(release.sourceAgentTaskId!==taskId||release.manualDeliveryTaskId!==undefined)||
            packageDigest&&run.packageDigest!==packageDigest)continue;
        const sourceInfo=get("delivery_package",run.packageId).manifest.source;
        rows.push({id:run.id,releaseId:run.releaseId,
          ...(release.manualDeliveryTaskId?{manualDeliveryTaskId:release.manualDeliveryTaskId}:{sourceAgentTaskId:release.sourceAgentTaskId}),
          sourceKind:release.sourceKind??"AGENT",scope:"PRIVATE_CLOUD_TEST",
          sourceRevisionId:sourceInfo.revisionId,sourceRunId:sourceInfo.runId,sourceRevisionHash:sourceInfo.sqlHash,
          ...(release.sourceKind==="MANUAL"?{sourceAttribution:release.sourceAttribution}:{}),agentIndependentE2E:false,
          ...(run.fundSource?{outputContractId:run.outputContractId,businessDate:run.businessDate,sourceEvidence:run.fundSource.evidence}:{}),
          status:run.status,published:run.published,schedulerTriggered:run.schedulerTriggered,engine:run.engine,engineVersion:run.engineVersion,
          mainSqlExecuted:run.mainSqlExecuted,testSqlValidation:{passed:true},validation:{passed:true},packageDigest:run.packageDigest,
          sequence:run.sequence,createdAt:run.createdAt,rowCount:run.rows.length});
      }catch(error){
        if(verifySavedRelease||![403,409,422].includes(error.status))throw error;
      }
    }
    if(verifySavedRelease&&(rows.length!==2||!rows.some(row=>row.sequence===1)||!rows.some(row=>row.sequence===2)))
      throw fail(409,"原发布的两个成功批次尚未核对","CONSUMPTION_PUBLICATION_UNCONFIRMED");
    return rows;
  }
  let queryTail=Promise.resolve(),queries=0;
  async function handle(req,url,readBody,ingress) {
    const method=req.method,path=url.pathname;
    if(!privateServiceRoute(method,url.pathname+url.search,{agentRead:true,agentPlanning:Boolean(agentConfig)}))throw fail(404,"私有数据服务接口未开放");
    const open=path.match(/^\/api\/v2\/open\/(dapis|xapis)\/([a-z][a-z0-9-]{2,47})$/);
    if(open){if(queries>=8)throw fail(429,"私有查询队列已满","PRIVATE_SERVICE_QUEUE_FULL");queries++;const query=queryTail.then(async()=>{try{return {status:200,body:await manager.invoke(open[1]==="dapis"?"DAPI":"XAPI",open[2],req.headers.authorization,Object.fromEntries(url.searchParams),{ingress,assertAccess:input=>{
      if(input.application.reviewedFundDraft&&!pilot?.reviewedApplicationVersions)
        throw fail(403,"原基金草稿的授权消费窗口已关闭","PUBLIC_SERVICE_CLOSED");
      pilot?.assertService(input.service);pilot?.assertApplicationGrant(input.application);assertApplicationVersion(input);
    }})};}finally{await persist();}});queryTail=query.catch(()=>{});try{return await query;}finally{queries--;}}
    const a=actor(req),owner=a.user.id;
    const projectService=item=>pilot?.projectService(item,owner)??item;
    assertServiceMutation(pilotConfig,a,method,path,now?.()??Date.now());
    assertServiceAgentMutation(agentConfig,a,method,path);
    if(method==="POST")auth.requireMutation(req.headers,path);
    if(path===consumptionRoute&&method==='POST'){
      if(!consumptionWake||ingress!=='HTTP')throw fail(503,'当前窗口尚未启用 Agent 消费委托');
      const requestId=req.headers['idempotency-key'],selected=readAgentConsumption(await readBody(req),requestId);
      const issuance=get('service_app',selected.applicationId)?.issuanceEvidence;
      await consumptionWake.enqueue({...selected,requestId,actorId:owner,pilotId:pilotConfig.pilotId,startsAt:pilotConfig.startsAt,expiresAt:pilotConfig.expiresAt,
        issuanceDigest:issuance?serviceHash(issuance):null,configHashes:{DAPI:get('data_service_version',selected.dapiVersionId)?.configHash??null,
          XAPI:get('data_service_version',selected.xapiVersionId)?.configHash??null}});
      return {status:202,body:readConsumptionJob(req,requestId)};
    }
    if(method==='GET'&&path.startsWith(consumptionRoute+'/'))return {status:200,body:readConsumptionJob(req,path.slice(consumptionRoute.length+1))};
    if(method==='GET'&&path==='/api/v2/data-services/agent/context')return {status:200,body:agentContext(a,servicePlanSourceQuery(url.searchParams))};
    if(path==='/api/v2/data-services/agent/plans'){
      if(method==='GET')return {status:200,body:agentPlanner.list(servicePlanSourceQuery(url.searchParams),owner)};
      const b=bodyKeys(await readBody(req),['message','sourceBinding']);return {status:202,body:await agentPlanner.create({...b,actorId:owner,requestId:req.headers['idempotency-key']})};
    }
    const planRequest=path.match(new RegExp(`^/api/v2/data-services/agent/requests/(${uuid})$`));
    if(planRequest&&method==='GET')return {status:200,body:agentPlanner.request(planRequest[1],owner)};
    const savedPlan=method==='GET'&&matchSavedServicePlanRead(path);
    if(savedPlan)return {status:200,body:await readSavedPlan(req,savedPlan)};
    const planPath=path.match(new RegExp(`^/api/v2/data-services/agent/plans/(${uuid})(?:/(advance|apply|cancel))?$`));
    if(planPath){
      const id=planPath[1],action=planPath[2];
      const b=await readBody(req);
      if(action==='advance'){bodyKeys(b,['expectedVersion','confirmModelRetry']);if(agentConfig?.driver==='OSS_EVENTS'&&!dispatchPlan)throw fail(503,'受控事件驱动未就绪');return {status:agentConfig?.driver==='OSS_EVENTS'?202:200,body:await(dispatchPlan?dispatchPlan(id,owner,b):agentPlanner.advance(id,owner,b))};}
      if(action==='apply'){bodyKeys(b,['proposalHash']);return {status:200,body:await agentPlanner.apply(id,owner,b.proposalHash)};}
      if(action==='cancel'){bodyKeys(b,['sourceBoundOnly']);if(b.sourceBoundOnly!==undefined&&b.sourceBoundOnly!==true)throw fail(422,'仅可取消原同源规划');return {status:200,body:await(cancelPlan?cancelPlan(id,owner):agentPlanner.cancel(id,owner))};}
    }
    if(method==="GET" && path.endsWith("/task-evidence"))
      return {status:200,body:await readTaskEvidence(req,url.searchParams)};
    if(path.endsWith("/sources"))return {status:200,body:readReleaseSources(req,url.searchParams)};
    const draftRequest=method==="GET" && matchServiceDraftRequest(path);
    if(draftRequest)return {status:200,body:readDraftRequest(req,draftRequest)};
    const switchRequest=method==="GET" && matchServiceSwitchRequest(path);
    if(switchRequest)return {status:200,body:readSwitchRequest(req,switchRequest,url.searchParams)};
    if(method==="GET" && /\/data-services\/(dapis|xapis)$/.test(path))return {status:200,body:manager.list(path.endsWith("dapis")?"DAPI":"XAPI").filter(s=>owned(a,s)).map(projectService)};
    if(method==="GET" && path.endsWith("/applications"))return {status:200,body:manager.listApplications().filter(s=>owned(a,s))};
    if(method==="GET" && path.endsWith("/calls") && !path.match(new RegExp(`/${uuid}/calls$`))){const id=url.searchParams.get("service_id");if(id)service(a,id);return {status:200,body:manager.listCalls(id??undefined).filter(c=>owned(a,get("data_service",c.serviceId))&&callOwned(a,c))};}
    const key=req.headers["idempotency-key"];
    const dedup=(namespace,b,create)=>{if(typeof key!=="string"||key.length<1||key.length>100)throw fail(422,"缺少幂等键");return store.deduplicate(`${project}:private-service:${owner}:${namespace}:${key}`,serviceHash(b),create);};
    const appRequestPrefix='/api/v2/data-services/applications/requests/';
    const pagesReadService=id=>pilot.assertService(service(a,id));
    if(method==='GET' && path.startsWith(appRequestPrefix) && isInvitedPagesGrantKey(path.slice(appRequestPrefix.length))){
      assertPagesGrantWindow(pilotConfig,a,ingress,now?.()??Date.now(),req.headers.authorization);
      return {status:200,body:readPagesGrant({store,project,owner,requestId:path.slice(appRequestPrefix.length),config:pilotConfig,
        getApplication:id=>manager.application(id),guard:pilot,readService:pagesReadService})};
    }
    const reviewedRequest=path.match(new RegExp(`^/api/v2/data-services/applications/requests/(${uuid})$`));
    if (method==="GET" && reviewedRequest) {
      const id=store.deduplicatedId(`${project}:private-service:${owner}:app:${reviewedRequest[1]}`);
      if (!id) throw fail(404,"未找到原凭证签发请求");
      const application=requireOwned(a,manager.application(id));
      if (!application.reviewedVersionGrants) throw fail(404,"未找到原凭证签发请求");
      pilot?.assertApplication(application);
      return {status:200,body:serviceGrantReceipt(application)};
    }
    if(method==="POST" && path.endsWith("/applications")){
      const pages=typeof key==='string' && key.startsWith('invited-pages-');
      const {pagesGrantDigest,...b}=bodyKeys(await readBody(req),["name","serviceIds","customerAccess","expectedVersionGrants",...(pages?["pagesGrantDigest"]:[])]);
      const reviewed=Object.hasOwn(b,"expectedVersionGrants");
      if (reviewed) serviceGrantRequestPath(key);
      if(!Array.isArray(b.serviceIds))throw fail(422,"授权服务列表无效");for(const id of b.serviceIds){
        const item=service(a,id);
        if (!pilot && item.publishedVersion?.outputContractId===fundDapiContract.id)
          throw fail(403,"基金凭证须在确切的消费窗口签发","PUBLIC_SERVICE_TARGET_MISMATCH");
      }
      let binding;
      if(pages){
        if(!isInvitedPagesGrantKey(key)||reviewed||Object.hasOwn(b,'customerAccess'))throw fail(422,'分页签发请求格式无效');
        assertPagesGrantWindow(pilotConfig,a,ingress,now?.()??Date.now(),req.headers.authorization);
        if(b.name!==pilotConfig.plan.applicationName)throw fail(403,'签发名称不属于本次分页计划');
        if(typeof pagesGrantDigest!=='string' || !/^[a-f0-9]{64}$/.test(pagesGrantDigest))
          throw fail(422,'分页签发需要原窗口和固定版本的确认摘要','INVITED_PAGES_GRANT_DIGEST_REQUIRED');
        binding=pagesGrantBinding(pilotConfig,b.serviceIds,pagesReadService);
        if(pagesGrantDigest!==serviceHash(pagesGrantSelection(key,binding)))
          throw fail(409,'原分页签发窗口或固定版本已经变化，请核对原申请','INVITED_PAGES_GRANT_BINDING_CHANGED');
      }
      let issued;const record=dedup(pages?'pages-grant':'app',pages?{body:b,binding}:b,()=>{
        pilot?.assertApplicationCreate(b);
        const versions=pages?{[binding.dapiServiceId]:binding.dapiVersionId,[binding.xapiServiceId]:binding.xapiVersionId}:pilot?.reviewedApplicationVersions?.(b.serviceIds);
        issued=manager.createApplication(versions&&!reviewed?{...b,expectedVersionGrants:versions}:b,{expiresAt:pilot?.applicationTags.expiresAt});
        return store.update("service_app",issued.application.id,project,{createdBy:owner,...pilot?.applicationTags,
          ...(ingress==='HTTP'||ingress==='INTERNAL'?{issuanceEvidence:{mode:'AUTHENTICATED_SESSION',requestDigest:consumerDigest(key),
            credentialProofDigest:consumerCredentialProof(consumerDigest(issued.token))}}:{})});
      });
      if(record.replayed)return {status:200,body:{application:manager.application(record.id),token:null,tokenShownOnce:false}};
      return {status:201,body:{...issued,application:manager.application(record.id)}};
    }
    const app=path.match(new RegExp(`^/api/v2/data-services/applications/(${uuid})/revoke$`));
    if(app){const application=requireOwned(a,manager.application(app[1]));pilot?.assertApplication(application);bodyKeys(await readBody(req),[]);return {status:200,body:manager.revokeApplication(app[1])};}
    if(method==="POST" && /\/data-services\/(dapis|xapis)$/.test(path)){
      const type=path.endsWith("dapis")?"DAPI":"XAPI",b=await readBody(req);checkInput(a,type,b);
      const d=dedup(type,b,()=>{pilot?.assertCreate(type,b);const s=type==="DAPI"?manager.createDapi(b):manager.createXapi(b);return store.update("data_service",s.id,project,{createdBy:owner,scope:"PRIVATE_CLOUD_TEST",...pilot?.recordTags});});return {status:d.replayed?200:201,body:manager.detail(d.id)};
    }
    const match=path.match(new RegExp(`^/api/v2/data-services/(dapis|xapis)/(${uuid})(?:/(versions|test|publish|activate|openapi|calls|recovery|history))?$`));
    if(match){const type=match[1]==="dapis"?"DAPI":"XAPI",s=service(a,match[2]),action=match[3];if(s.serviceType!==type)throw fail(404,"服务类型不匹配");
      if (method!=="GET" && !pilot && s.currentVersion?.outputContractId===fundDapiContract.id)
        throw fail(403,"基金接口写入须使用确切的消费窗口","PUBLIC_SERVICE_TARGET_MISMATCH");
      if(method!=="GET")pilot?.assertServiceMutation(s,action);
      if(method==="GET" && action==="history")return {status:200,body:store.list("service_version_switch",project).filter(r=>r.serviceId===s.id)};
      if(method==="GET" && action==="recovery")return {status:200,body:privateServiceRecovery({
        service:s,bootId,businessStore,source,ownedService:id=>service(a,id),
        getVersion:id=>get("data_service_version",id),
        applications:manager.listApplications().filter(app=>owned(a,app)&&app.serviceIds.includes(s.id)),
        calls:manager.listCalls(s.id).filter(call=>callOwned(a,call)),
      })};
      if(method==="GET")return {status:200,body:action==="openapi"?manager.openApi(s.id,origin??"/"):action==="calls"?manager.listCalls(s.id).filter(call=>callOwned(a,call)):projectService(s)};
      const b=await readBody(req);
      assertServiceMutation(pilotConfig,a,method,path,now?.()??Date.now());
      if(action==="versions"){checkInput(a,type,b,true);const d=dedup(`${type}:${s.id}:version`,b,()=>type==="DAPI"?manager.createDapiVersion(s.id,b):manager.createXapiVersion(s.id,b));return {status:d.replayed?200:201,body:get("data_service_version",d.id)};}
      const currentBinding=()=>{
        const session=actor(req),active=service(session,s.id);
        pilot?.assertServiceMutation(active,action);
        return preparationTestBinding(pilotConfig,session,ingress,now?.()??Date.now(),req.headers.authorization,active);
      };
      if(action==="test"){
        if(Object.hasOwn(b,'preparation')){
          bodyKeys(b,['preparation']);
          const {binding,preparation}=currentBinding();
          assertPreparationSelection(b.preparation,preparation);
          return {status:200,body:await manager.testPrepared(s.id,binding,()=>{
            const renewed=currentBinding();
            assertPreparationSelection(b.preparation,renewed.preparation);
            if(renewed.binding.owner!==binding.owner)throw fail(403,'请使用原测试账号');
          })};
        }
        const sameWindow=ingress==='HTTP' && pilotConfig?.sourceKind==='AGENT_TASK' && req.headers.authorization===undefined;
        const hash=sameWindow?serviceHash(currentBinding().binding):undefined;
        return {status:200,body:await manager.test(s.id,b,hash)};
      }
      if(action==="publish"){
        if(Object.hasOwn(b,'preparation') || Object.hasOwn(b,'testId')){
          bodyKeys(b,['configHash','preparation','testId']);
          const {binding,preparation}=currentBinding();
          assertPreparationSelection(b.preparation,preparation);
          if(b.configHash!==binding.configHash || typeof b.testId!=='string' || !(new RegExp('^'+uuid+'$')).test(b.testId))
            throw fail(422,'准备发布需要原配置摘要与测试回执','INVALID_SERVICE_PREPARATION_BINDING');
          const result=manager.publishPrepared(s.id,binding,b.testId);
          return {status:200,body:{...result,service:projectService(result.service)}};
        }
        const result=publishServiceReviewed(manager,s.id,b);
        return {status:200,body:{...result,service:projectService(result.service)}};
      }
      if(action==="activate"){
        return {status:200,body:activateServiceReviewed({manager,store,project,serviceId:s.id,actorId:owner,key,body:b})};
      }
    }
    throw fail(404,"接口不存在");
  }
  return {handle,manager,agentPlanner,readTaskEvidence,readReleaseSources,consumptionWake,readConsumptionJob,readDraftRequest,readSwitchRequest,
    readSavedPlan};
}
