import {serviceHash} from './data-services.mjs';
import {serviceSession} from './public-service-access.mjs';

export {isInvitedPagesGrantKey} from './invited-pages-grant-request.mjs';
const denied = () => Object.assign(Error('本次签发与原分页验收范围不一致'), {status:403,code:'INVITED_PAGES_GRANT_SCOPE_DENIED'});
const missing = () => Object.assign(Error('未找到本窗口原分页签发请求'), {status:404,code:'INVITED_PAGES_GRANT_NOT_FOUND'});

export function assertPagesGrantWindow(config, session, ingress, now, authorization) {
  if (authorization!==undefined || ingress!=='HTTP' || config?.sourceKind!=='AGENT_TASK' ||
      serviceSession(config,session,now)?.readOnly!==false) throw denied();
}

// Resolve immutable published versions through the same authoritative pilot
// guard used for the ordinary grant. Neither the request key nor a display
// name is sufficient to identify the grant after an interrupted response.
export function pagesGrantBinding(config,serviceIds,readService) {
  if (!Array.isArray(serviceIds) || serviceIds.length!==2 || new Set(serviceIds).size!==2) throw denied();
  const [dapi,xapi]=serviceIds.map(readService), plan=config.plan;
  if (dapi.serviceType!=='DAPI' || dapi.slug!==plan.dapis[0].slug || xapi.serviceType!=='XAPI' || xapi.slug!==plan.xapi.slug ||
      [dapi,xapi].some(s=>s.status!=='PUBLISHED'||!s.publishedVersion||s.publishedVersion.id!==s.publishedVersionId) ||
      !xapi.publishedVersion.steps.some(s=>s.dapiId===dapi.id && s.dapiVersionId===dapi.publishedVersion.id)) throw denied();
  return {pilotId:config.pilotId,startsAt:new Date(config.startsAt).toISOString(),expiresAt:new Date(config.expiresAt).toISOString(),
    sourceBinding:{taskId:plan.taskId,releaseId:dapi.publishedVersion.sourceReleaseId,packageDigest:plan.packageDigest,sourceReleaseRunId:plan.sourceReleaseRunId},
    dapiServiceId:dapi.id,dapiVersionId:dapi.publishedVersion.id,xapiServiceId:xapi.id,xapiVersionId:xapi.publishedVersion.id,
    configHashes:{dapi:dapi.publishedVersion.configHash,xapi:xapi.publishedVersion.configHash}};
}

export function pagesGrantSelection(requestId,{configHashes,...visible}) {
  return {requestId,...visible};
}

export function readPagesGrant({store,project,owner,requestId,config,getApplication,guard,readService}) {
  const namespace=project+':private-service:'+owner+':pages-grant:'+requestId;
  const id=store.deduplicatedId(namespace);
  if (!id) throw missing();
  const app=getApplication(id);
  if (app.id!==id || app.createdBy!==owner || app.projectId!==project || app.customerAccess!==undefined ||
      app.name!==config.plan.applicationName || app.pilotStartsAt!==config.startsAt ||
      app.expiresAt!==new Date(config.expiresAt).toISOString() || !['ACTIVE','REVOKED','EXPIRED'].includes(app.status)) throw missing();
  guard.assertApplicationGrant(app);
  const binding=pagesGrantBinding(config,app.serviceIds,readService);
  const grants=app.versionGrants;
  if (app.reviewedVersionGrants!==true || !grants || Object.keys(grants).length!==2 ||
      grants[binding.dapiServiceId]!==binding.dapiVersionId || grants[binding.xapiServiceId]!==binding.xapiVersionId ||
      store.deduplicatedId(namespace,serviceHash({body:{name:app.name,serviceIds:app.serviceIds},binding}))!==id) throw missing();
  return {protocol:'shuduo-invited-pages-grant/v1',applicationId:id,status:app.status,...pagesGrantSelection(requestId,binding)};
}
