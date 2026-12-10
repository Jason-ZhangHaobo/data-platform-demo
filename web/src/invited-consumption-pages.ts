import {agentConsumptionPath,agentConsumptionReceiptPath} from '../../src/v2/agent-consumption-request.mjs';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import {checkedAgentConsumptionReceipt} from './agent-consumption-view.ts';
import {closeInvitedPagesGrant,inspectInvitedPagesGrant,pagesGrantSelection,type PagesGrantRetry,type PagesGrantSelection,invitedConsumptionRequestId,issueInvitedApplication,readInvitedServiceCatalog,revokeInvitedApplication,type Api,type Scope,type Source} from './invited-batch-services.ts';
import {fundContractId} from './service-composition.ts';
import type {TaskConsumption} from './agent-journey';

export function invitedPaginationStatus(proof:TaskConsumption){
  if(proof.truncated)return 'UNCONFIRMED';
  const complete=proof.services.filter(service=>service.status==='VERIFIED'&&service.call?.verified===true&&
    service.call.coverage===undefined&&service.paginationHistoryTruncated!==true&&service.paginationCoverage?.status==='COMPLETE'&&
    service.paginationCoverage.applicationId===service.call.applicationId);
  const dapis=complete.filter(service=>service.serviceType==='DAPI');
  const xapis=complete.filter(service=>service.serviceType==='XAPI'&&service.fullAssetComposition===true);
  let paired=false;
  for(const dapi of dapis)for(const xapi of xapis){
    if(dapi.call!.applicationId!==xapi.call!.applicationId||
      !xapi.sourceVersions?.some(version=>version.serviceId===dapi.serviceId&&version.versionId===dapi.versionId&&version.configHash===dapi.configHash))continue;
    paired=true;
    if(dapi.call!.applicationStatus==='REVOKED'&&xapi.call!.applicationStatus==='REVOKED')return 'COMPLETE';
  }
  return paired?'REVOCATION_PENDING':proof.services.some(service=>service.status==='NEEDS_ATTENTION'||service.paginationHistoryTruncated)
    ?'UNCONFIRMED':'PENDING';
}

const bad=()=>Error('分页数据、接口版本或授权回执未通过原批次核对。');
const record=(v:unknown):v is Record<string,unknown>=>Boolean(v&&typeof v==='object'&&!Array.isArray(v));
const uuid=(v:unknown)=>typeof v==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const isSlug=(v:string)=>/^[a-z][a-z0-9-]{2,47}$/.test(v);
export function invitedPagePlan(total?:number){
  if(total===undefined||!Number.isSafeInteger(total)||total<1||total>100)return;
  const pageSize=Math.ceil(total/2);
  return {total,pageSize,totalPages:Math.ceil(total/pageSize)};
}
type PagePlan=NonNullable<ReturnType<typeof invitedPagePlan>>;
export function checkedConsumerPage(value:unknown,binding:{type:string;id:string;versionId:string;slug:string},page:number,plan:PagePlan){
  const expectedCount=Math.min(plan.pageSize,plan.total-(page-1)*plan.pageSize);
  if(!record(value)||value.scope!=='PRIVATE_CLOUD_TEST'||value.localTestOnly!==false||!uuid(value.callId)||
    !record(value.service)||!Object.entries(binding).every(([k,v])=>v===(value.service as Record<string,unknown>)[k])||
    !Number.isSafeInteger(page)||page<1||page>plan.totalPages||!Array.isArray(value.data)||value.data.length!==expectedCount||
    !value.data.every(record)||!record(value.pagination)||value.pagination.page!==page||value.pagination.pageSize!==plan.pageSize||
    value.pagination.total!==plan.total||value.pagination.totalPages!==plan.totalPages)throw bad();
  return {rows:value.data as Record<string,unknown>[],steps:value.service.steps,callId:value.callId as string};
}
type VerificationCallbacks=[assertOpen:()=>void,pin:(key:string)=>void,progress:(message:string)=>void,rememberGrant?:(id:string,fingerprint:string)=>void,retry?:PagesGrantRetry];
type ServicePages={pages:PagePlan;rows:Record<string,unknown>[]};

async function checkInvitedPages(api:Api,scope:Scope,source:Source,batchId:string,fund:boolean,
  [assertOpen,pin,progress,rememberGrant,retry]:VerificationCallbacks){
  const current=await readInvitedServiceCatalog(api,scope,source,batchId);
  if(retry){
    const selection=pagesGrantSelection(scope,source,batchId,current.services,retry.requestId);
    if(await reportEvidenceDigest(selection)!==retry.fingerprint)throw Error('原签发窗口或固定版本已变化，不能重发。');
    const original=await inspectInvitedPagesGrant(api,selection,scope,source,batchId,assertOpen);
    if(original)throw Error('原签发已登记，请按原回执核对应用。本次未重发。');
  }
  const exposurePages=invitedPagePlan(current.rowCount);
  if(!exposurePages||current.target||![scope.plan.dapis[0],scope.plan.xapi].every(s=>isSlug(s.slug)&&s.rateLimitPerMinute>=exposurePages.totalPages+1))
    throw Error('分页核验需要 1–100 行发布结果、尚未签发的应用，以及足够完成签名与分页查询的调用限额。');
  const {businessDate,sourceEvidence}=current;
  if(fund&&(!businessDate||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(businessDate)||!record(sourceEvidence)||
    sourceEvidence.protocol!=='shuduo-fund-consumption-source/v1'||sourceEvidence.businessDate!==businessDate||
    sourceEvidence.batchId!==batchId||sourceEvidence.releaseId!==source.releaseId||sourceEvidence.packageDigest!==source.packageDigest||
    sourceEvidence.contractId!==fundContractId||sourceEvidence.rowCount!==exposurePages.total))throw bad();
  const sourceDigest=fund?await reportEvidenceDigest(sourceEvidence):undefined;
  if(location.protocol!=='https:'&&!['localhost','127.0.0.1','[::1]'].includes(location.hostname))
    throw Error('此入口无法通过加密连接核验测试应用。');
  const issueKey=retry?.requestId??'invited-pages-'+crypto.randomUUID();
  let submitted:PagesGrantSelection|undefined, applicationId:string, token:string;
  try {
    const grant=await issueInvitedApplication(api,scope,source,batchId,assertOpen,{requestId:issueKey,prepare:(_selection,fingerprint)=>{
      if(retry&&fingerprint!==retry.fingerprint)throw bad();
      rememberGrant?.(issueKey,fingerprint);
    },dispatch:selection=>{submitted=selection;}});
    if(!grant.token){
      if(retry){submitted=undefined;throw Error('原签发已登记，请核对原应用及其状态。');}
      throw bad();
    }
    applicationId=grant.applicationId;token=grant.token;
  }catch(cause){
    if(!submitted)throw cause;
    const state=await closeInvitedPagesGrant(api,submitted,scope,source,batchId,assertOpen);
    throw Error(state==='REVOKED'?'原分页测试应用已撤销。本次未取得一次性凭证，分页核验未完成。':'原分页测试应用已到期，分页核验未完成。');
  }
  const pathname=(type:string)=>'/api/v2/open/'+(type==='DAPI'?'dapis/'+scope.plan.dapis[0].slug:'xapis/'+scope.plan.xapi.slug);
  const request=(type:string,page:number,plan:PagePlan)=>{
    assertOpen();
    const query=new URLSearchParams({page:String(page),page_size:String(plan.pageSize),...(fund?{trade_date:businessDate!}:{})});
    return fetch(pathname(type)+'?'+query,{credentials:'omit',mode:'same-origin',redirect:'error',cache:'no-store',
      referrerPolicy:'no-referrer',headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)});
  };
  const verified:ServicePages[]=[];
  try{
    const catalog=await readInvitedServiceCatalog(api,scope,source,batchId);
    if(!catalog.grantCurrent||!catalog.target||catalog.target.application.id!==applicationId)throw bad();
    const input=catalog.target.input;
    const requestId=await invitedConsumptionRequestId(input);
    assertOpen();pin(requestId);progress('已签发本批应用，正在核对原签名委托。');
    let raw:unknown;
    try{raw=await api(agentConsumptionPath,input,{idempotencyKey:requestId});}
    catch{raw=await api(agentConsumptionReceiptPath(requestId));}
    let receipt=checkedAgentConsumptionReceipt(raw,requestId,input);
    for(const delay of [750,1500,3000,5000,8000,12000,15000,15000]){
      if(receipt.state==='COMPLETED')break;
      if(receipt.state==='FAILED'||receipt.state==='DELIVERY_UNKNOWN')throw Error('原委托尚未确认完成，请按原编号核对。');
      await new Promise(resolve=>setTimeout(resolve,delay));assertOpen();
      receipt=checkedAgentConsumptionReceipt(await api(agentConsumptionReceiptPath(requestId)),requestId,input);
    }
    if(receipt.state!=='COMPLETED')throw Error('本次等待已结束，可按原编号读取后台结果。');
    const callIds=new Set<string>();
    for(const call of receipt.calls){
      const service=catalog.services.find(s=>s.id===call.serviceId&&s.publishedVersion?.id===call.versionId);
      const dapi=call.type==='DAPI',unit=fund?(dapi?'FUND_EXPOSURE_ROWS':'PORTFOLIO_DATE_GROUPS'):undefined;
      const pages=fund&&!dapi?invitedPagePlan(call.rowCount):exposurePages;
      if(!service||!pages||call.rowCount!==pages.total||pages.total>exposurePages.total||call.paginationUnit!==unit)throw bad();
      const type=service.serviceType,binding={type,id:service.id,slug:service.slug,versionId:call.versionId};
      const rows=[];
      for(let page=1;page<=pages.totalPages;page++){
        progress('正在核对 '+type+' 第 '+page+' 页。');
        const response=await request(type,page,pages);
        if(response.status!==200)throw Error(type+' 第 '+page+' 页返回 HTTP '+response.status+'。');
        const raw=await response.json();
        const checked=checkedConsumerPage(raw,binding,page,pages);
        if(fund){
          const result=raw.sourceEvidence,originals=dapi?[result]:result?.children;
          if(raw.resultContract?.id!==fundContractId||raw.resultContract.paginationUnit!==unit||
            !dapi&&result?.protocol!=='shuduo-fund-composition-source/v1'||!Array.isArray(originals)||originals.length!==(dapi?1:2)||
            (await Promise.all(originals.map(value=>reportEvidenceDigest(value)))).some(hash=>hash!==sourceDigest))throw bad();
        }
        if(callIds.has(checked.callId)||type==='XAPI'&&await reportEvidenceDigest(checked.steps??null)!==await reportEvidenceDigest(service.publishedVersion?.steps))throw bad();
        callIds.add(checked.callId);rows.push(...checked.rows);
      }
      if(rows.length!==call.rowCount||await reportEvidenceDigest(rows)!==call.rowsDigest)throw bad();
      verified.push({pages,rows});
    }
  }finally{
    await revokeInvitedApplication(api,applicationId,assertOpen);
  }
  const denied=await request('DAPI',1,exposurePages);
  if(denied.status!==401||!/^application\/json\b/i.test(denied.headers.get('content-type')??''))throw Error('应用已撤销，旧凭证的拒绝应答待核对。');
  const denial=await denied.json();
  if(denial?.code!=='TOKEN_INVALID'||Object.hasOwn(denial,'data'))throw Error('应用已撤销，旧凭证的拒绝原因待核对。');
  return verified;
}

export async function runInvitedConsumptionPages(api:Api,scope:Scope,source:Source,batchId:string,...callbacks:VerificationCallbacks){
  if(scope.plan.outputContractId===fundContractId)throw bad();
  const [,xapi]=await checkInvitedPages(api,scope,source,batchId,false,callbacks);
  return xapi.rows.map(row=>{
    const aliases=scope.plan.xapi.steps.map(s=>row[s.alias]).filter(record);
    const amount=aliases.map(v=>v.total_assets).find(v=>typeof v==='string');
    return {clientId:String(row.client_id),...(typeof amount==='string'?{assets:amount}:{})};
  });
}

export async function runInvitedFundConsumptionPages(api:Api,scope:Scope,source:Source,batchId:string,...callbacks:VerificationCallbacks){
  if(scope.plan.outputContractId!==fundContractId)throw bad();
  const [dapi,xapi]=await checkInvitedPages(api,scope,source,batchId,true,callbacks);
  return {dapiPages:dapi.pages.totalPages,exposures:dapi.pages.total,xapiPages:xapi.pages.totalPages,groups:xapi.pages.total};
}

export function fundPaginationNotice(result:Awaited<ReturnType<typeof runInvitedFundConsumptionPages>>){
  return `分页通过。金额 DAPI ${result.dapiPages} 页、${result.exposures} 条敞口，组合 XAPI ${result.xapiPages} 页、${result.groups} 个组合日期组。应用已撤销，原凭证返回 HTTP 401。`;
}
