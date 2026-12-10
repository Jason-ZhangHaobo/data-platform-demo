import {uuid, digest} from './chat-change-resource.mjs';

const properties = {
  pilotId: {type:'string',pattern:'^[a-f0-9]{64}$'},
  startsAt: {type:'string',format:'date-time'},
  expiresAt: {type:'string',format:'date-time'},
  sourceReleaseRunId: {type:'string',format:'uuid'},
  versionId: {type:'string',format:'uuid'},
  configHash: {type:'string',pattern:'^[a-f0-9]{64}$'},
};
export const servicePreparationSchema = {
  type:'object', properties, required:Object.keys(properties), additionalProperties:false,
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const utc = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const bad = () => Object.assign(Error('请核对原准备窗口、批次、接口版本和配置摘要。'),
  {status:422,code:'INVALID_SERVICE_PREPARATION_BINDING'});

export function checkedServicePreparation(value) {
  if (!record(value) || Object.keys(value).length !== servicePreparationSchema.required.length ||
      !servicePreparationSchema.required.every(field=>Object.hasOwn(value,field)) ||
      !digest(value.pilotId) || !digest(value.configHash) || !uuid(value.sourceReleaseRunId) ||
      !uuid(value.versionId) || !utc(value.startsAt) || !utc(value.expiresAt) ||
      Date.parse(value.startsAt) >= Date.parse(value.expiresAt)) throw bad();
  return {...value};
}

function checkedTest(t,serviceId,expected) {
  if (!record(t) || !uuid(serviceId) ||
      !uuid(t.id) || t.serviceId!==serviceId || t.versionId!==expected.versionId || t.configHash!==expected.configHash ||
      t.status!=='PASSED' || !Number.isSafeInteger(t.rowCount) || t.rowCount<0 || t.rowCount>20 ||
      !digest(t.resultHash) || !Number.isFinite(t.durationMs) || t.durationMs<0 ||
      !record(t.parameters) || t.parameters.page!==1 || t.parameters.pageSize!==20 ||
      Object.keys(t.parameters).some(k=>!['page','pageSize'].includes(k)))
    throw Error('查询测试回执与本批接口版本或默认查询不一致，请读取原草稿。');
  const {id,versionId,configHash,status,rowCount,resultHash,durationMs}=t;
  return {id,serviceId,versionId,configHash,status,rowCount,resultHash,durationMs,parameters:{page:1,pageSize:20}};
}

export function checkedPreparedServiceTest(value,{serviceId,preparation}) {
  const expected=checkedServicePreparation(preparation);
  if (!record(value) || typeof value.replayed!=='boolean') throw Error('查询测试回执缺少复用状态，请读取原草稿。');
  return {test:checkedTest(value.test,serviceId,expected),replayed:value.replayed};
}

export function checkedPreparedServicePublication(value,{type,serviceId,preparation,testId}) {
  const expected=checkedServicePreparation(preparation);
  const service=value?.service,version=value?.version;
  const serviceType=type==='dapi'?'DAPI':type==='xapi'?'XAPI':undefined;
  if (!serviceType || !uuid(serviceId) || !uuid(testId) || !record(service) || !record(version) ||
      service.id!==serviceId || service.serviceType!==serviceType || service.status!=='PUBLISHED' ||
      (service.authorizedPilotId??service.pilotId)!==expected.pilotId ||
      service.currentVersionId!==expected.versionId || service.publishedVersionId!==expected.versionId ||
      typeof service.slug!=='string' || service.slug.length<3 || service.slug.length>48 ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(service.slug) || service.endpoint!=='/api/v2/open/'+type+'s/'+service.slug ||
      version.id!==expected.versionId || version.serviceId!==serviceId || version.serviceType!==serviceType ||
      version.configHash!==expected.configHash || version.testId!==testId || value.test?.id!==testId ||
      version.status!=='PUBLISHED' || !utc(version.publishedAt) ||
      (type==='dapi' && version.sourceReleaseRunId!==expected.sourceReleaseRunId) ||
      (Object.hasOwn(value,'replayed') && typeof value.replayed!=='boolean'))
    throw Error('发布回执与本批已核对的版本或测试不符，请重新读取原记录。');
  const test=checkedTest(value.test,serviceId,expected);
  return {
    service:{id:serviceId,serviceType,status:service.status,slug:service.slug,endpoint:service.endpoint,
      currentVersionId:service.currentVersionId,publishedVersionId:service.publishedVersionId},
    version:{id:version.id,serviceId,serviceType,status:version.status,configHash:version.configHash,
      testId,publishedAt:version.publishedAt},
    test,replayed:value.replayed??false,
  };
}

export async function submitPreparedServiceAction(client, action, input) {
  if(!record(input))throw bad();
  const {type,serviceId,testId,configHash}=input;
  const preparation=checkedServicePreparation(input.preparation);
  if (!['dapi','xapi'].includes(type) || !uuid(serviceId) || !['test','publish'].includes(action)) throw bad();
  const allowed=['type','serviceId','preparation',...(action==='publish'?['testId','configHash']:[])];
  if(Object.keys(input).some(k=>!allowed.includes(k)))throw bad();
  if (action==='publish' && (!uuid(testId)||configHash!==preparation.configHash)) throw bad();
  const body=action==='publish'?{preparation,configHash,testId}:{preparation};
  const value=await client.request('/data-services/'+type+'s/'+serviceId+'/'+action,{method:'POST',body});
  if(action==='test')return checkedPreparedServiceTest(value,{serviceId,preparation});
  return checkedPreparedServicePublication(value,{type,serviceId,preparation,testId});
}
