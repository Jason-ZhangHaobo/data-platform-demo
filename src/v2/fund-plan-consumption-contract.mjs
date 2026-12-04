import {fundPlanConsumptionProtocol,servicePlanSourceBinding} from './service-plan-request.mjs';

const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const count=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;

export function checkedFundPlanConsumption(value,plan) {
  const invalid=()=>{throw Error('原接口消费证据与当前规划、发布批次或固定版本不一致');};
  const amount=plan.selectedVersions?.find(version=>version.fields?.includes('exposure_amount'));
  if(!exact(value,['protocol','planId','sourceBinding','dapiVersionId','xapiVersionId','status','applications'])||
    value.protocol!==fundPlanConsumptionProtocol||value.planId!==plan.id||!uuid(value.planId)||
    !uuid(value.dapiVersionId)||value.dapiVersionId!==amount?.versionId||!uuid(value.xapiVersionId)||value.xapiVersionId!==plan.appliedVersionId||
    JSON.stringify(servicePlanSourceBinding(value.sourceBinding))!==JSON.stringify(servicePlanSourceBinding(plan.sourceBinding))||
    !['READ','NO_APPLICATION','UNVERIFIED'].includes(value.status)||!Array.isArray(value.applications)||
    !count(value.applications.length,value.status==='READ'?1:0,value.status==='READ'?20:0)||
    new Set(value.applications.map(app=>app?.applicationId)).size!==value.applications.length)invalid();
  const matchesVersion=(row,index)=>row?.type===(index===0?'DAPI':'XAPI')&&row.versionId===(index===0?value.dapiVersionId:value.xapiVersionId);
  for(const app of value.applications){
    if(!exact(app,['applicationId','name','status','signed','external'])||!uuid(app.applicationId)||
      typeof app.name!=='string'||!count(app.name.length,1,80)||!['ACTIVE','REVOKED','EXPIRED'].includes(app.status)||
      !Array.isArray(app.signed)||![0,2].includes(app.signed.length)||!Array.isArray(app.external)||app.external.length!==2||
      app.signed.some((row,index)=>!exact(row,['type','versionId','rowCount','rowsDigest','callIdDigest'])||!matchesVersion(row,index)||
        !count(row.rowCount,1,100)||!digest(row.rowsDigest)||!digest(row.callIdDigest))||
      app.external.some((row,index)=>!exact(row,['type','versionId','verifiedCallCount','paginationComplete'])||!matchesVersion(row,index)||
        !count(row.verifiedCallCount,0,10)||typeof row.paginationComplete!=='boolean'||(row.paginationComplete&&row.verifiedCallCount===0)))invalid();
  }
  return value;
}
