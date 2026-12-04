import { fundDapiContract } from "./fund-dapi-contract.mjs";
import { serviceHash, serviceVersionConfigValid, dataServiceFields } from './data-services.mjs';
import { readReviewedFundServiceDraft } from './reviewed-fund-service-draft.mjs';

const scope = 'SERVICE_CONSUMPTION_ONLY';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const authPaths = new Set(['/api/v2/auth/login', '/api/v2/auth/logout', '/api/v2/auth/password']);
const fail = (code, message) => Object.assign(new Error(message), { status: 403, code });
const check = (value, code, message) => { if (!value) throw fail(code, message); };
const keys = (value, expected) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const nameValid = value => typeof value === 'string' && value.length >= 2 && value.length <= 80 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
const slugValid = value => typeof value === 'string' && value.length >= 3 && value.length <= 48 && slug.test(value);
const limitsValid = value => Number.isSafeInteger(value.timeoutMs) && value.timeoutMs >= 100 && value.timeoutMs <= 5000 &&
  Number.isSafeInteger(value.rateLimitPerMinute) && value.rateLimitPerMinute >= 1 && value.rateLimitPerMinute <= 600;
const same = (a, b) => { try { return serviceHash(a) === serviceHash(b); } catch { return false; } };
const selected = (config, session) => session?.role === 'ADMIN' && typeof session?.user?.email === 'string' && session.user.email.toLowerCase() === config.email;
const inWindow = (config, now) => Number.isFinite(now) && now >= config.startsAt && now < config.expiresAt;
const fundId=fundDapiContract.id;
const fundMetrics=["exposure_amount","exposure_ratio"];
const fundFields=fundDapiContract.fields.map(field=>field.name);
const validFields=(fields,fund)=>Array.isArray(fields) && fields.length>=1 &&
  new Set(fields).size===fields.length && (fund
    ? fields.length===fundDapiContract.keyFields.length+1 && fundDapiContract.keyFields.every((key,index)=>fields[index]===key) &&
      fields.every(field=>fundFields.includes(field))
    : fields.includes("client_id") && fields.every(field=>dataServiceFields.includes(field)));
const deepFreeze = value => { for (const child of Object.values(value)) if (child && typeof child === 'object') deepFreeze(child); return Object.freeze(value); };

export function publicServiceConfig(env) {
  if (env.V2_FC_PUBLIC_WRITE_SCOPE !== scope) return undefined;
  let plan;
  const sourceKind=env.V2_PUBLIC_SERVICE_SOURCE_KIND??"AGENT_TASK",sourceKey=sourceKind==='MANUAL_DELIVERY'?'manualDeliveryTaskId':'taskId';
  const startsAt = typeof env.V2_PUBLIC_SERVICE_STARTS_AT === 'string' ? Date.parse(env.V2_PUBLIC_SERVICE_STARTS_AT) : NaN;
  const expiresAt = typeof env.V2_PUBLIC_SERVICE_EXPIRES_AT === 'string' ? Date.parse(env.V2_PUBLIC_SERVICE_EXPIRES_AT) : NaN;
  const email = typeof env.V2_BOOTSTRAP_ADMIN_EMAIL === 'string' ? env.V2_BOOTSTRAP_ADMIN_EMAIL.trim().toLowerCase() : '';
  try {
    if (typeof env.V2_PUBLIC_SERVICE_PLAN !== 'string' || env.V2_PUBLIC_SERVICE_PLAN.length > 8192) throw Error();
    plan = JSON.parse(env.V2_PUBLIC_SERVICE_PLAN);
    const fund=plan?.outputContractId===fundId,reviewed=plan?.reviewedFundDraft;
    if (fund && sourceKind!=="AGENT_TASK") throw Error();
    if (!["AGENT_TASK","MANUAL_DELIVERY"].includes(sourceKind) || env.V2_LOCAL_DEVELOPMENT !== 'false' || !Number.isFinite(startsAt) || !Number.isFinite(expiresAt) ||
        expiresAt <= startsAt || expiresAt - startsAt > 2 * 3600000 || email.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !keys(plan, [sourceKey, 'packageDigest', 'sourceReleaseRunId', 'dapis', 'xapi', 'applicationName', ...(fund?['outputContractId']:[]), ...(reviewed?['reviewedFundDraft']:[])]) ||
        reviewed&&(!fund||!keys(reviewed,['planId','proposalHash','serviceId','versionId','configHash'])||
          ![reviewed.planId,reviewed.serviceId,reviewed.versionId].every(value=>typeof value==='string'&&uuid.test(value))||
          ![reviewed.proposalHash,reviewed.configHash].every(value=>typeof value==='string'&&digest.test(value))) ||
        typeof plan[sourceKey] !== 'string' || !uuid.test(plan[sourceKey]) || typeof plan.packageDigest !== 'string' || !digest.test(plan.packageDigest) ||
        typeof plan.sourceReleaseRunId !== 'string' || !uuid.test(plan.sourceReleaseRunId) || !nameValid(plan.applicationName) ||
        !Array.isArray(plan.dapis) || plan.dapis.length !== 2 || plan.dapis.some(item =>
          !keys(item, ['name', 'slug', 'fields', 'timeoutMs', 'rateLimitPerMinute']) || !nameValid(item.name) || !slugValid(item.slug) || !limitsValid(item) ||
          !validFields(item.fields,fund)) ||
        fund && !fundMetrics.every((field,index)=>plan.dapis[index].fields.includes(field)) ||
        !keys(plan.xapi, ['name', 'slug', 'timeoutMs', 'rateLimitPerMinute', 'steps']) || !nameValid(plan.xapi.name) || !slugValid(plan.xapi.slug) || !limitsValid(plan.xapi) ||
        new Set([...plan.dapis.map(item => item.slug), plan.xapi.slug]).size !== 3 ||
        !Array.isArray(plan.xapi.steps) || plan.xapi.steps.length !== 2 || plan.xapi.steps.some(step =>
          !keys(step, ['alias', 'dapiSlug']) || typeof step.alias !== 'string' || !/^[a-z][a-z0-9_]{1,29}$/.test(step.alias) ||
          !plan.dapis.some(item => item.slug === step.dapiSlug)) ||
        new Set(plan.xapi.steps.map(step => step.alias)).size !== 2 || new Set(plan.xapi.steps.map(step => step.dapiSlug)).size !== 2) throw Error();
  } catch { throw Error('PUBLIC_SERVICE_CONFIG_INVALID'); }
  return deepFreeze({ scope, sourceKind, startsAt, expiresAt, email, plan, pilotId: serviceHash(plan) });
}

export function serviceSession(config, session, now = Date.now()) {
  if (!config) return undefined;
  const administrator = selected(config, session), allowed = administrator && inWindow(config, now);
  return { readOnly: !allowed, consumptionOnly: true, permissions: allowed ? ['SESSION', 'SERVICES'] : ['SESSION'],
    consumptionStartsAt: new Date(config.startsAt).toISOString(), consumptionExpiresAt: new Date(config.expiresAt).toISOString(),
    ...(config.sourceKind==='MANUAL_DELIVERY'?{manualConsumptionOnly:true}:{}),
    ...(administrator ? { [config.sourceKind==='MANUAL_DELIVERY'?'manualConsumptionTaskId':'consumptionTaskId']:config.plan[config.sourceKind==='MANUAL_DELIVERY'?'manualDeliveryTaskId':'taskId'], consumptionPilotId: config.pilotId, consumptionPlan: config.plan } : {}) };
}

export function assertServiceMutation(config, session, method, path, now = Date.now()) {
  if (!config || method === 'GET' || (method === 'POST' && authPaths.has(path))) return;
  const administrator = selected(config, session);
  const revoke = new RegExp(`^/api/v2/data-services/applications/${uuid.source.slice(1, -1)}/revoke$`).test(path ?? '');
  // Revocation remains available after expiry, but the router must additionally
  // assertApplication against this pilot's durable record before changing it.
  if (administrator && method === 'POST' && revoke) return;
  check(administrator && inWindow(config, now), 'PUBLIC_SERVICE_CLOSED', '当前数据服务窗口未开放、已到期或此账号未获准；已保存结果仍可查看。');
  const allowed = /^\/api\/v2\/data-services\/(dapis|xapis|applications)$/.test(path ?? '') ||
    (config.sourceKind==='AGENT_TASK'&&path==='/api/v2/data-services/agent/consumption-jobs') ||
    new RegExp(`^/api/v2/data-services/(dapis|xapis)/${uuid.source.slice(1, -1)}/(test|publish)$`).test(path ?? '');
  check(method === 'POST' && allowed, 'PUBLIC_SERVICE_SCOPE_DENIED', '当前仅允许指定发布结果的两个DAPI、一个XAPI及一个短期调用应用；其他写入保持关闭。');
}

// source(id) is the existing verifiedPrivateServiceSource adapter. detail(id)
// returns the authoritative service and versions. These guards never create,
// revoke, compute or return a token. Creation guards belong inside dedup callbacks.
export function createServicePilotGuard({ config, store, project, source, detail, now = Date.now }) {
  if (!config) return { assertCreate: () => {}, assertService: item => item,
    assertApplicationCreate: () => {}, assertApplication: item => item, assertApplicationGrant: item => item, recordTags: {}, applicationTags: {} };
  const open = () => check(inWindow(config, now()), 'PUBLIC_SERVICE_CLOSED', '数据服务窗口已关闭；不会新增接口、版本或凭证。');
  const allowed = (value, message = '数据服务必须绑定本次允许的任务、发布批次和计划。') => check(value, 'PUBLIC_SERVICE_TARGET_MISMATCH', message);
  const sourceMatches = () => {
    const run = source(config.plan.sourceReleaseRunId);
    const release = run && store.get('release', run.releaseId, project);
    allowed(run?.id === config.plan.sourceReleaseRunId && run.packageDigest === config.plan.packageDigest &&
      release?.id === run.releaseId && (config.sourceKind==='MANUAL_DELIVERY'?release.manualDeliveryTaskId===config.plan.manualDeliveryTaskId&&release.sourceAgentTaskId===undefined:release.sourceAgentTaskId===config.plan.taskId&&release.manualDeliveryTaskId===undefined) && release.packageDigest === config.plan.packageDigest && run.outputContractId === config.plan.outputContractId);
    return run;
  };
  const specFor = item => item?.serviceType === 'DAPI' ? config.plan.dapis.find(spec => spec.slug === item.slug)
    : item?.serviceType === 'XAPI' && item.slug === config.plan.xapi.slug ? config.plan.xapi : undefined;
  const selection=config.plan.reviewedFundDraft;
  const reviewedDraft=()=>{
    const run=sourceMatches(),owner=store.get('agent',config.plan.taskId,project)?.submittedBy;
    const draft=readReviewedFundServiceDraft({store,project,selection,owner,sourceBinding:{taskId:config.plan.taskId,
      packageDigest:run.packageDigest,releaseId:run.releaseId,sourceReleaseRunId:run.id}});
    allowed(draft&&draft.service.currentVersionId===draft.version.id,'原基金草稿或已审阅的固定版本已变化');
    return draft;
  };
  const dapiFieldsMatch = (version, spec) => version.serviceType === 'DAPI' && version.sourceReleaseRunId === config.plan.sourceReleaseRunId &&
    version.sourceReleaseId === sourceMatches().releaseId && version.sourcePackageDigest === config.plan.packageDigest &&
    version.outputContractId===config.plan.outputContractId && same(version.fields, spec.fields) && version.timeoutMs === spec.timeoutMs && version.rateLimitPerMinute === spec.rateLimitPerMinute;
  const serviceById = id => {
    allowed(typeof id === 'string' && uuid.test(id));
    const item = detail(id), spec = specFor(item);
    allowed(item?.id === id && item.scope === 'PRIVATE_CLOUD_TEST' && spec && item.name === spec.name);
    if(selection){
      const {service,version,children}=reviewedDraft(),pinned=item.serviceType==='XAPI'
        ? (service.id===id?version:undefined):children.find(child=>child.serviceId===id);
      allowed(pinned&&pinned.id===item.currentVersionId&&pinned.configHash===item.currentVersion?.configHash);
    }else allowed(item.pilotId===config.pilotId);
    return { item, spec };
  };
  const assertDapi = id => {
    const { item, spec } = serviceById(id); allowed(item.serviceType === 'DAPI');
    const version = item.currentVersion;
    allowed(version?.serviceId === item.id && version.id === item.currentVersionId && version.scope === 'PRIVATE_CLOUD_TEST' &&
      (selection || version.versionNumber === 1) && serviceVersionConfigValid(version) && dapiFieldsMatch(version, spec));
    if (item.publishedVersionId) allowed(item.publishedVersion?.id === item.publishedVersionId && item.publishedVersionId === version.id &&
      serviceVersionConfigValid(item.publishedVersion) && dapiFieldsMatch(item.publishedVersion, spec));
    return item;
  };
  const xapiSteps = steps => {
    allowed(Array.isArray(steps) && steps.length === 2);
    for (const [index, step] of steps.entries()) {
      const expected = config.plan.xapi.steps[index];
      allowed(keys(step, ['alias', 'dapiId', 'dapiVersionId']) && step.alias === expected.alias);
      const dapi = assertDapi(step.dapiId);
      allowed(dapi.slug === expected.dapiSlug && dapi.status === 'PUBLISHED' && dapi.publishedVersion?.status === 'PUBLISHED' &&
        step.dapiVersionId === dapi.publishedVersionId, 'XAPI只能引用本次两个DAPI已发布的确切版本，不能替换或混用来源。');
    }
  };
  const assertService = value => {
    const { item, spec } = serviceById(value?.id);
    if (item.serviceType === 'DAPI') return assertDapi(item.id);
    const version = item.currentVersion;
    allowed(version?.serviceId === item.id && version.id === item.currentVersionId && version.scope === 'PRIVATE_CLOUD_TEST' &&
      version.versionNumber === 1 && version.serviceType === 'XAPI' && version.outputContractId === config.plan.outputContractId &&
      version.joinKey === (config.plan.outputContractId === fundId ? 'portfolio_id' : 'client_id') && serviceVersionConfigValid(version) &&
      version.timeoutMs === spec.timeoutMs && version.rateLimitPerMinute === spec.rateLimitPerMinute);
    xapiSteps(version.steps);
    if (item.publishedVersionId) allowed(item.publishedVersion?.id === item.publishedVersionId && item.publishedVersionId === version.id &&
      serviceVersionConfigValid(item.publishedVersion) && item.publishedVersion.configHash === version.configHash);
    return item;
  };
  const assertCreate = (type, body) => {
    open(); sourceMatches();
    check(!selection,'PUBLIC_SERVICE_SLOT_USED','此窗口已绑定原草稿和两个固定 DAPI，不再创建接口。');
    const spec = type === 'DAPI' ? config.plan.dapis.find(item => item.slug === body?.slug) : type === 'XAPI' ? config.plan.xapi : undefined;
    allowed(spec && keys(body, type === 'DAPI' ? ['name', 'slug', 'sourceReleaseRunId', 'fields', 'timeoutMs', 'rateLimitPerMinute']
      : ['name', 'slug', 'steps', 'timeoutMs', 'rateLimitPerMinute']));
    if (type === 'DAPI') allowed(same(body, { ...spec, sourceReleaseRunId: config.plan.sourceReleaseRunId }));
    else {
      allowed(body.name === spec.name && body.slug === spec.slug && body.timeoutMs === spec.timeoutMs && body.rateLimitPerMinute === spec.rateLimitPerMinute);
      xapiSteps(body.steps);
    }
    check(!store.list('data_service', project).some(item => item.pilotId === config.pilotId && item.slug === spec.slug),
      'PUBLIC_SERVICE_SLOT_USED', '本次接口名额已使用；请查询原幂等请求，不会换编号重复创建。');
  };
  const assertApplicationCreate = body => {
    open(); allowed(keys(body, ['name', 'serviceIds']) && body.name === config.plan.applicationName && Array.isArray(body.serviceIds) &&
      body.serviceIds.length >= 1 && body.serviceIds.length <= 3 && new Set(body.serviceIds).size === body.serviceIds.length);
    for (const id of body.serviceIds) {
      const item = assertService({ id }); allowed(item.status === 'PUBLISHED' && item.publishedVersionId && item.publishedVersion?.status === 'PUBLISHED');
    }
    if(config.plan.outputContractId===fundId){
      const expected=[config.plan.dapis.find(spec=>spec.fields.includes("exposure_amount")).slug,config.plan.xapi.slug];
      allowed(body.serviceIds.length===expected.length && expected.every(slug=>body.serviceIds.some(id=>detail(id)?.slug===slug)),
        "基金凭证仅授权金额 DAPI 与组合 XAPI");
    }
    check(!store.list('service_app', project).some(app => app.pilotId === config.pilotId),
      'PUBLIC_SERVICE_APPLICATION_USED', '本次调用应用名额已使用；撤销或到期后不会自动签发第二个凭证。');
  };
  const assertApplication = value => {
    const app = typeof value?.id === 'string' && store.get('service_app', value.id, project);
    allowed(app && app.pilotId === config.pilotId && app.scope === 'PRIVATE_CLOUD_TEST' && app.name === config.plan.applicationName,
      '只能操作本次数据服务试点的调用应用。');
    return value;
  };
  const assertApplicationGrant = value => {
    open();
    assertApplication(value);
    const app=store.get('service_app',value.id,project);
    // Older grants contain the original deadline and creation time. New grants
    // additionally pin the exact opening time, even for overlapping windows.
    allowed(Date.parse(app.expiresAt)===config.expiresAt &&
      (app.pilotStartsAt===undefined ? Date.parse(app.createdAt)>=config.startsAt && Date.parse(app.createdAt)<config.expiresAt :
        app.pilotStartsAt===config.startsAt),'调用应用的签发窗口与当前消费窗口不一致');
    return app;
  };
  const projectService = (item, actorId) => {
    if(!selection || item.createdBy!==actorId || !specFor(item))return item;
    try {assertService(item);return {...item,authorizedPilotId:config.pilotId};}
    catch(error){if(![403,404,409,422].includes(error.status))throw error;return item;}
  };
  const assertServiceMutation = (item,action) => {
    if(selection)allowed(item.id===selection.serviceId&&['test','publish'].includes(action),'此窗口只测试与发布原 XAPI 草稿。');
    return assertService(item);
  };
  const reviewedApplicationVersions = selection ? serviceIds=>Object.fromEntries(serviceIds.map(id=>[id,assertService({id}).publishedVersionId])) : undefined;
  return { assertCreate, assertService, assertServiceMutation, projectService, reviewedApplicationVersions, assertApplicationCreate, assertApplication, assertApplicationGrant,
    recordTags: Object.freeze({ pilotId: config.pilotId }),
    applicationTags: Object.freeze({ pilotId: config.pilotId, pilotStartsAt:config.startsAt, expiresAt: new Date(config.expiresAt).toISOString(),
      ...(selection?{reviewedFundDraft:selection}:{}) }) };
}
