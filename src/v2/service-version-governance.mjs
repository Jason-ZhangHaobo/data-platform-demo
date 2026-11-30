import { serviceHash, serviceVersionConfigValid } from './data-services.mjs';
import { serviceSwitchReadReceipt } from './service-switch-request.mjs';
const fail=(status,message,code)=>Object.assign(new Error(message),{status,code});
const switchKey = (project,scope,actorId,serviceId,key) => [project,"service-switch",scope,actorId,serviceId,key].join(":");
const only=(body,keys)=>{
  if(!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(k=>!keys.includes(k)))
    throw fail(422,'服务版本请求包含未支持字段','INVALID_SERVICE_VERSION_INPUT');
};
export function publishServiceReviewed(manager,serviceId,body){
  only(body,['configHash']);
  const service=manager.detail(serviceId);
  if(body.configHash!==service.currentVersion?.configHash)
    throw fail(409,'草稿版本摘要已变化，请重新审阅并测试','STALE_SERVICE_VERSION');
  return manager.publish(serviceId);
}

// Callers must authenticate and authorize the service before invoking this.
// A durable receipt distinguishes historical application from current state.
export function activateServiceReviewed({manager,store,project,serviceId,actorId,key,body}){
  only(body,['versionId','expectedPublishedVersionId','configHash']);
  if(typeof key!=='string'||key.length<1||key.length>100)
    throw fail(422,'缺少版本切换幂等键','IDEMPOTENCY_KEY_REQUIRED');
  const namespace=switchKey(project,manager.scope,actorId,serviceId,key);
  let preparedGate;
  if(!store.deduplicatedId(namespace)){
    const current=manager.detail(serviceId),target=current.versions.find(v=>v.id===body.versionId);
    if(!target||body.configHash!==target.configHash||!body.expectedPublishedVersionId||body.expectedPublishedVersionId!==current.publishedVersionId)throw fail(409,'线上版本或目标摘要已变化，请重新审阅后切换','STALE_SERVICE_VERSION');
    preparedGate=manager.prepareActivation?.(serviceId,target.id);
  }
  const record=store.deduplicate(namespace,serviceHash(body),()=>{
    const current=manager.detail(serviceId),target=current.versions.find(v=>v.id===body.versionId);
    if(!target || body.configHash!==target.configHash || !body.expectedPublishedVersionId || body.expectedPublishedVersionId!==current.publishedVersionId)
      throw fail(409,'线上版本或目标摘要已变化，请重新审阅后切换','STALE_SERVICE_VERSION');
    manager.activate(serviceId,target.id,{preparedGate});
    return store.create('service_version_switch',project,{serviceId,serviceType:current.serviceType,
      fromVersionId:current.publishedVersionId,toVersionId:target.id,targetConfigHash:target.configHash,
      performedBy:actorId,scope:manager.scope,status:'APPLIED',...(preparedGate?.id?{contractGateDecisionId:preparedGate.id}:{})});
  });
  const receipt=store.get('service_version_switch',record.id,project),service=manager.detail(serviceId);
  return{receipt,service,replayed:Boolean(record.replayed),
    targetStillActive:service.publishedVersionId===receipt.toVersionId};
}

export function readReviewedServiceSwitch({ manager, store, project, actorId, request }) {
  const {type,serviceId,requestId,versionId,expectedPublishedVersionId,configHash}=request;
  const service=manager.detail(serviceId);
  if(service.serviceType!==type.toUpperCase()) throw fail(404,"未找到当前类型的数据服务","SERVICE_NOT_FOUND");
  const namespace=switchKey(project,manager.scope,actorId,serviceId,requestId);
  const id=store.deduplicatedId(namespace);
  if(!id) return serviceSwitchReadReceipt(request,service);
  if(id!==store.deduplicatedId(namespace,serviceHash({versionId,expectedPublishedVersionId,configHash})))
    throw fail(409,"原请求号已绑定其他版本或审阅摘要","SERVICE_SWITCH_REQUEST_MISMATCH");
  const receipt=store.get("service_version_switch",id,project), target=service.versions.find(item=>item.id===versionId);
  if(receipt?.serviceId!==serviceId || receipt.serviceType!==service.serviceType || receipt.performedBy!==actorId ||
      receipt.scope!==manager.scope || receipt.status!=="APPLIED" || receipt.fromVersionId!==expectedPublishedVersionId ||
      receipt.toVersionId!==versionId || receipt.targetConfigHash!==configHash ||
      target?.configHash!==configHash || !serviceVersionConfigValid(target))
    throw fail(409,"原切换回执与保存的版本不一致","SERVICE_SWITCH_RECEIPT_UNCONFIRMED");
  return serviceSwitchReadReceipt(request,service,receipt);
}
