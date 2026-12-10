import {uuid,digest} from './chat-change-resource.mjs';
import {invitedPagesGrantPath} from './invited-pages-grant-request.mjs';
import {servicePlanSourceBinding} from './service-plan-request.mjs';

const bindings=['pilotId','startsAt','expiresAt','sourceBinding','dapiServiceId','dapiVersionId','xapiServiceId','xapiVersionId'];
const only=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
const invalid=()=>Error('签发回执与本次窗口、批次或固定接口版本不一致。');
const time=value=>typeof value==='string'?Date.parse(value):NaN;
const canonicalTime=value=>Number.isFinite(time(value)) && new Date(time(value)).toISOString()===value;

// The receipt never contains the application token. A caller that will act on
// it supplies its pinned selection; the same read also serves CLI inspection.
export async function readInvitedPagesGrant(client,input) {
  if (!only(input,['requestId',...bindings])) throw invalid();
  const path=invitedPagesGrantPath(input.requestId);
  const receipt=await client.request(path);
  const keys=['protocol','requestId','applicationId','status',...bindings];
  if (!only(receipt,keys)||!keys.every(key=>Object.hasOwn(receipt,key))||
      receipt.protocol!=='shuduo-invited-pages-grant/v1'||receipt.requestId!==input.requestId||
      !['ACTIVE','REVOKED','EXPIRED'].includes(receipt.status)||!digest(receipt.pilotId)||
      ![receipt.applicationId,receipt.dapiServiceId,receipt.dapiVersionId,receipt.xapiServiceId,receipt.xapiVersionId].every(uuid)||
      receipt.dapiServiceId===receipt.xapiServiceId||receipt.dapiVersionId===receipt.xapiVersionId||
      !canonicalTime(receipt.startsAt) || !canonicalTime(receipt.expiresAt) ||
      time(receipt.startsAt)>=time(receipt.expiresAt)) throw invalid();
  const source=servicePlanSourceBinding(receipt.sourceBinding);
  if(!source.taskId)throw invalid();
  if(input.sourceBinding!==undefined) {
    const expected=servicePlanSourceBinding(input.sourceBinding);
    if (!expected.taskId||Object.keys(source).some(key=>source[key]!==expected[key])) throw invalid();
  }
  for(const key of ['pilotId','dapiServiceId','dapiVersionId','xapiServiceId','xapiVersionId'])
    if(input[key]!==undefined && input[key]!==receipt[key])throw invalid();
  for(const key of ['startsAt','expiresAt'])
    if(input[key]!==undefined && time(input[key])!==time(receipt[key]))throw invalid();
  return receipt;
}
