import {lazy,Suspense,useCallback,useEffect,useRef,useState} from 'react';
import {RefreshCw} from 'lucide-react';
import AgentConsumptionPanel from './AgentConsumptionPanel';
import {InvitedServiceContract} from './InvitedServiceContract';
import {checkedBatchConsumption} from './agent-delivery-evidence-read';
import {serviceEvidencePath,serviceHandoffLocation} from './service-source-binding';
import {applicationStatusText,serviceApplicationStatus} from './service-consumption-scope';
import {consumptionWindowOpen} from './service-consumption-window';
import {pinInvitedBatch,pinInvitedPagesGrant} from './invited-task-location';
import type {InvitedStartWindow} from './invited-chat-start';
import {InvitedPagesGrantRecovery} from './InvitedPagesGrantRecovery';
import {savedPagesFingerprint,keepPagesFingerprint,clearPagesFingerprint,closeInvitedPagesGrant,pagesGrantSelection,checkedInvitedApplications,invitedConsumptionRequestId,invitedConsumptionRequests,invitedConsumptionWritable,matchesInvitedConsumption,
  countPreparedServices,issueInvitedApplication,prepareInvitedServices,readInvitedServiceCatalog,revokeInvitedApplication,type Api,type Original,type Source} from './invited-batch-services';
import {fundPaginationNotice,invitedPagePlan,invitedPaginationStatus,runInvitedConsumptionPages,runInvitedFundConsumptionPages} from './invited-consumption-pages';
import {fundContractId} from './service-composition';
import {readFundPublicationPagination,type FundPublicationPaginationTarget} from './fund-publication-pagination';
import {supportsBatchCustomerAnalysis} from './validation-family';
const PrivateBatchCustomerAnalysis=lazy(()=>import('./PrivateBatchCustomerAnalysis'));

type Props={api:Api;source:Source;contextId:string;batchIds:string[];access:InvitedStartWindow;verified:boolean;fund:boolean;fundPagination?:FundPublicationPaginationTarget};
type History=ReturnType<typeof checkedBatchConsumption>;
type Catalog=Awaited<ReturnType<typeof readInvitedServiceCatalog>>;
type RecordState={proof:History;originals:Original[];truncated:boolean;applications:ReturnType<typeof checkedInvitedApplications>;appsTruncated:boolean;catalog?:Catalog};
const active=(app:Catalog['target'])=>app&&serviceApplicationStatus(app.application)==='ACTIVE';
const evidencePath=(source:Source,batchId:string,versionHistory:boolean)=>serviceEvidencePath(source)+
  '&release_batch_id='+encodeURIComponent(batchId)+(versionHistory?'&version_history=original':'');
type PaginationStatus=ReturnType<typeof invitedPaginationStatus>;
const paginationLabels:Record<PaginationStatus,string>={
  COMPLETE:'分页通过 · 应用已撤销',
  REVOCATION_PENDING:'分页通过 · 撤销待核对',
  PENDING:'等待 DAPI／XAPI 完整分页',
  UNCONFIRMED:'记录暂未确认',
};

export default function InvitedBatchConsumption(props:Props){
  const {source,batchIds,api,fund,fundPagination}=props;
  const [batchId,setBatch]=useState(()=>new URL(location.href).searchParams.get('invited_batch')??batchIds[0]);
  const [working,setWorking]=useState(false);
  const [checkingPair,setCheckingPair]=useState(false);
  const [overview,setOverview]=useState<PaginationStatus[]>();
  const alive=useRef(false),pairInFlight=useRef(false),overviewVersion=useRef(0);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  const clearOverview=useCallback(()=>{overviewVersion.current++;setOverview(undefined);},[]);
  const trackWork=useCallback((value:boolean)=>{
    setWorking(value);
    if(value)clearOverview();
  },[clearOverview]);
  function select(id:string){
    history.replaceState(history.state,'',pinInvitedBatch(location.href,source.releaseId,batchIds,id));setBatch(id);
  }
  async function checkPair(afterFundVerification=false){
    if((working&&!afterFundVerification)||pairInFlight.current||fund&&!fundPagination)return;
    pairInFlight.current=true;
    setCheckingPair(true);clearOverview();
    const version=overviewVersion.current;
    try{
      let result:PaginationStatus[];
      if(fundPagination){
        result=await readFundPublicationPagination(api,fundPagination).catch(()=>batchIds.map(()=>'UNCONFIRMED' as const));
      }else{
        result=[];
        for(const id of batchIds){
          if(!alive.current)return;
          try{
            const raw=await api(evidencePath(source,id,true));
            result.push(invitedPaginationStatus(checkedBatchConsumption(raw,source,id,false,true)));
          }catch{
            result.push('UNCONFIRMED');
          }
        }
      }
      if(alive.current&&version===overviewVersion.current)setOverview(result);
    }finally{
      pairInFlight.current=false;
      if(alive.current)setCheckingPair(false);
    }
  }
  return <section className="invited-consumption" aria-label="本批次接口消费">
    <header><h4>本批次接口消费</h4>{(!fund||fundPagination)&&<button type="button" className="button" disabled={working||checkingPair} onClick={()=>void checkPair()}>
      <RefreshCw size={14}/>{checkingPair?'正在核对两批…':'核对两批分页'}</button>}</header>
    {overview&&<ol className="invited-consumption-overview" aria-label="两批消费核对结果" aria-live="polite">
      {overview.map((status,index)=><li key={batchIds[index]} data-status={status}><span>第 {index+1} 批</span>
        <strong>{fund&&status==='PENDING'?'待核对同一应用的签名调用、分页或撤销':paginationLabels[status]}</strong></li>)}
    </ol>}
    <div className="invited-delivery-actions" role="group" aria-label="选择发布批次">
      {batchIds.map((id,index)=><button type="button" className="button" key={id} disabled={working||checkingPair} aria-pressed={batchId===id} onClick={()=>select(id)}>第 {index+1} 批</button>)}
    </div>
    {batchIds.includes(batchId)?<BatchRecord key={JSON.stringify([source.releaseId,batchId,props.access.consumptionScope??null])}
      {...props} batchId={batchId} checkingPair={checkingPair} onWorking={trackWork} clearOverview={clearOverview}
      afterFundVerification={()=>checkPair(true)}/>:
      <p role="alert">原链接中的批次不属于这项发布，请选择要核对的批次。</p>}
  </section>;
}

function BatchRecord({api,source,contextId,batchIds,batchId,access,verified,fund,checkingPair,onWorking,clearOverview,afterFundVerification}:Props & {
  batchId:string;checkingPair:boolean;onWorking:(value:boolean)=>void;clearOverview:()=>void;afterFundVerification:()=>Promise<void>;
}){
  const scope=access.consumptionScope;
  const [record,setRecord]=useState<RecordState>(),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false),[reading,setReading]=useState(true),[confirmRevoke,setConfirmRevoke]=useState(false);
  const [confirmPages,setConfirmPages]=useState(false),[preparationStopped,setPreparationStopped]=useState(false);
  const [observed,setObserved]=useState(0);
  const [pagesKey,setPagesKey]=useState(()=>{
    const id=new URL(location.href).searchParams.get('invited_pages_grant');
    return id?'invited-pages-'+id:undefined;
  });
  const rememberGrant=(requestId:string,fingerprint:string)=>{
    const url=pinInvitedPagesGrant(location.href,source.releaseId,batchIds,batchId,requestId);
    history.replaceState(history.state,'',url);keepPagesFingerprint(requestId,fingerprint);setPagesKey(requestId);
  };
  const mounted=useRef(false),epoch=useRef(0),working=useRef(false),latest=useRef({access,verified});
  latest.current={access,verified};
  const matches=matchesInvitedConsumption(scope,source,batchId),target=record?.catalog?.target;
  const writable=verified&&invitedConsumptionWritable(scope,source,batchId,access);
  const versionHistory=!fund&&!writable;
  function assertOpen(){
    const q=new URL(location.href).searchParams;
    const currentScope=latest.current.access.consumptionScope;
    if(!mounted.current||!latest.current.verified||!invitedConsumptionWritable(currentScope,source,batchId,latest.current.access)||
      currentScope?.pilotId!==scope?.pilotId||currentScope?.startsAt!==scope?.startsAt||currentScope?.expiresAt!==scope?.expiresAt||
      q.get('invited_release')!==source.releaseId||(q.get('invited_batch')??batchIds[0])!==batchId)
      throw Error('消费窗口或所选批次已变化，请重新核对本批记录。');
  }
  const load=useCallback(async()=>{
    const stamp=++epoch.current;
    setReading(true);setError('');
    const current=()=>mounted.current&&epoch.current===stamp;
    try{
      const raw=await api<History & {agentConsumptionRequests?:unknown;agentConsumptionRequestsTruncated?:boolean;applications?:unknown;applicationsTruncated?:boolean}>(evidencePath(source,batchId,versionHistory));
      const proof=checkedBatchConsumption(raw,source,batchId,fund,versionHistory);
      const originals=invitedConsumptionRequests(raw.agentConsumptionRequests??[],source,batchId);
      const applications=checkedInvitedApplications(raw.applications??[],proof.services.map(s=>s.serviceId),proof.truncated);
      let catalog:Catalog|undefined;
      if(raw.agentConsumptionRequests!==undefined&&matches&&!versionHistory){
        try{catalog=await readInvitedServiceCatalog(api,scope,source,batchId);}
        catch(cause){if(current())setError('已保存的消费记录可查看。当前操作范围暂未核实。'+(cause as Error).message);}
      }
      if(current())setRecord({proof,originals,catalog,applications,appsTruncated:raw.applicationsTruncated===true,truncated:raw.agentConsumptionRequestsTruncated===true});
    }catch(cause){if(current()){setRecord(undefined);setError((cause as Error).message);}}
    finally{if(current())setReading(false);}
  },[api,source,batchId,fund,matches,scope,versionHistory]);
  useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false;epoch.current++;};},[load,observed]);
  const refresh=()=>{clearOverview();setObserved(v=>v+1);};
  useEffect(()=>()=>onWorking(false),[onWorking]);
  async function mutate(action:'prepare'|'issue'|'pages'|'revoke'|'close-pages'|'retry-pages',confirmation?:string){
    if(!record?.catalog||!matches||working.current||reading)return;
    if(pagesKey&&(action==='issue'||action==='pages'))return;
    working.current=true;setBusy(true);onWorking(true);setNotice('');setError('');
    try{
      assertOpen();
      if(action==='close-pages'){
        if(!pagesKey||!confirmation)return;
        const selection=pagesGrantSelection(scope,source,batchId,record.catalog.services,pagesKey);
        const guard=()=>{
          assertOpen();
          if('invited-pages-'+new URL(location.href).searchParams.get('invited_pages_grant')!==pagesKey)
            throw Error('原签发请求已变化，请重新核对。');
        };
        const status=await closeInvitedPagesGrant(api,selection,scope,source,batchId,guard,confirmation);
        if(mounted.current)setNotice(status==='REVOKED'?'原分页测试应用已撤销。':'原分页测试应用已到期。');
      }else if(action==='prepare'){
        setPreparationStopped(false);
        await prepareInvitedServices(api,scope,source,batchId,assertOpen,message=>{if(mounted.current)setNotice(message);});
        if(mounted.current)setNotice('本批两个 DAPI 和一个 XAPI 已测试并发布。');
      }else if(action==='issue'){
        await issueInvitedApplication(api,scope,source,batchId,assertOpen);
        if(mounted.current)setNotice('测试应用已签发，可以委托 Agent 读取固定版本。');
      }else if(action==='pages'||action==='retry-pages'){
        const retry=action==='retry-pages'&&pagesKey&&confirmation?{requestId:pagesKey,fingerprint:confirmation}:undefined;
        if(action==='pages'?!confirmPages:!retry||savedPagesFingerprint(retry.requestId)!==retry.fingerprint)return;
        const pinRequest=(key:string)=>history.replaceState(history.state,'',pinInvitedBatch(location.href,source.releaseId,batchIds,batchId,key));
        const showProgress=(message:string)=>{if(mounted.current)setNotice(message);};
        if(fund){
          const result=await runInvitedFundConsumptionPages(api,scope,source,batchId,assertOpen,pinRequest,showProgress,rememberGrant,retry);
          showProgress(fundPaginationNotice(result));
          if(mounted.current)await afterFundVerification();
        }else{
          const rows=await runInvitedConsumptionPages(api,scope,source,batchId,assertOpen,pinRequest,showProgress,rememberGrant,retry);
          showProgress('本次核验通过。DAPI 与 XAPI 各 '+invitedPagePlan(rows.length)?.totalPages+' 页、'+rows.length+' 行，均与原批结果一致。'+
            rows.slice(0,5).map(row=>row.clientId+(row.assets?' 口径内资产 '+row.assets+' 元':'')).join('，')+(rows.length>5?'（前五行）':'')+'。应用已撤销，旧凭证返回 HTTP 401（TOKEN_INVALID）。');
        }
        if(mounted.current){
          const url=new URL(location.href);
          const id=url.searchParams.get('invited_pages_grant');if(id)clearPagesFingerprint('invited-pages-'+id);
          url.searchParams.delete('invited_pages_grant');
          history.replaceState(history.state,'',url);setPagesKey(undefined);
        }
      }else{
        const fresh=await readInvitedServiceCatalog(api,scope,source,batchId);
        if(!confirmRevoke||!target||!fresh.grantCurrent||target.application.id!==fresh.target?.application.id||!active(fresh.target))
          throw Error('原测试应用的授权状态已变化，请刷新本批记录。');
        await revokeInvitedApplication(api,target.application.id,assertOpen);
        if(mounted.current)setNotice('已撤销本批测试应用。');
      }
    }catch(cause){
      if(mounted.current){
        const code=(cause as {code?:string})?.code;
        setPreparationStopped(action==='prepare'&&(code==='SERVICE_PREPARATION_TEST_FAILED'||code==='SERVICE_PREPARATION_TEST_UNCONFIRMED'));
        setNotice('请按原批次核对已保存进度。'+(cause as Error).message);
      }
    }
    finally{working.current=false;if(mounted.current){onWorking(false);setBusy(false);setConfirmRevoke(false);setConfirmPages(false);await load();}}
  }
  const pin=new URL(location.href).searchParams.get('invited_consume_request')??undefined;
  const currentOriginal=target?record?.originals.find(o=>o.applicationId===target.application.id):undefined;
  const selectedOriginal=pin?record?.originals.find(o=>o.requestId===pin):target?currentOriginal:record?.originals[0];
  const requestId=pin??selectedOriginal?.requestId;
  const {requestId:ignored,...savedInput}=selectedOriginal??{} as Original;
  const sameTarget=!selectedOriginal||target&&target.input.applicationId===selectedOriginal.applicationId&&
    target.input.dapiVersionId===selectedOriginal.dapiVersionId&&target.input.xapiVersionId===selectedOriginal.xapiVersionId;
  const sourceBinding={taskId:source.taskId,releaseId:source.releaseId,packageDigest:source.packageDigest,sourceReleaseRunId:batchId};
  async function beforeWrite(){
    assertOpen();
    if(!target||!matches||working.current)throw Error('请先核对本批已发布版本与有效测试应用。');
    const fresh=await readInvitedServiceCatalog(api,scope,source,batchId);
    if(!fresh.grantCurrent||!active(fresh.target)||JSON.stringify(target.input)!==JSON.stringify(fresh.target?.input))throw Error('授权或接口版本已变化，请刷新本批记录。');
    assertOpen();
    clearOverview();
  }
  const mayAct=writable&&!reading&&!busy&&!checkingPair;
  const preparedCount=countPreparedServices(record?.catalog?.services??[]);
  const versionsReady=preparedCount===3;
  const serviceWorkspace=preparationStopped?serviceHandoffLocation(location.href,source):undefined;
  serviceWorkspace?.searchParams.set('release_batch',batchId);
  const pages=invitedPagePlan(record?.catalog?.rowCount);
  const canVerifyPages=pages&&matches&&fund===(scope.plan.outputContractId===fundContractId)&&
    [scope.plan.dapis[0],scope.plan.xapi].every(service=>service.rateLimitPerMinute>=pages.totalPages+1);
  return <>
    <p className="invited-batch-id">所选批次 <code>{batchId}</code></p>
    <button type="button" className="button" disabled={busy||reading||checkingPair} onClick={refresh}><RefreshCw size={14}/>刷新本批记录</button>
    {error&&<p role="alert">{error}</p>}
    {reading&&!record&&<p role="status">正在核对本批接口与调用…</p>}
    {notice&&<p role="status">{notice}</p>}
    {serviceWorkspace&&<a className="button" href={serviceWorkspace.href}>打开本批数据服务</a>}
    {record&&<>
      {verified&&!fund&&!reading&&!busy&&!error&&supportsBatchCustomerAnalysis(contextId)&&
        <Suspense fallback={null}><PrivateBatchCustomerAnalysis api={api} sequence={batchIds.indexOf(batchId)+1}
          source={{kind:'AGENT',taskId:source.taskId,releaseId:source.releaseId,revisionId:source.revisionId,
            runId:source.runId,packageDigest:source.packageDigest,batchId}}/></Suspense>}
      <h5>已保存的接口与调用</h5>
      {record.proof.truncated&&<p>仅展示已读取的记录，仍有接口待核对。</p>}
      {record.truncated&&<p>原委托数量超过显示上限，可使用保存的原请求链接核对。</p>}
      {record.proof.services.length?<ul className="invited-service-records">{record.proof.services.map(s=><li key={s.serviceId+':'+s.versionId}>
        <strong>{s.serviceType} · {s.name}</strong><p>版本 <code>{s.versionId}</code>{s.versionStatus==='RETIRED'&&' · 已退役'}</p>
        {s.status==='VERIFIED'&&s.call?.verified?<p>{s.call.coverage==='SINGLE_CUSTOMER'?'单客户授权调用':'已核对调用'} · {s.call.rowCount} 行 · {applicationStatusText(s.call.applicationStatus,true)}</p>:<p>{s.notice}</p>}
        {!fund&&(s.paginationCoverage?<p>分页核对 {s.paginationCoverage.verifiedPages.length} / {s.paginationCoverage.totalPages} 页 · 每页 {s.paginationCoverage.pageSize} 行 · 已核对页码 {s.paginationCoverage.verifiedPages.join('、')||'暂无'}</p>:s.call&&<p>分页记录待核对。</p>)}
        {!fund&&<InvitedServiceContract service={s} batchId={batchId}/>}
      </li>)}</ul>:<p>此批次暂无已保存的接口记录。</p>}
      {record.applications.length>0&&<><h5>本批已签发应用</h5><ul className="invited-service-records">{record.applications.map(app=>
        <li key={app.applicationId}><strong>{app.name} · {applicationStatusText(app.status)}</strong><p>应用 <code>{app.applicationId}</code></p>
          <p>到期 {new Date(app.expiresAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}（北京）{app.revokedAt&&' · 撤销于 '+new Date(app.revokedAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京）'}</p></li>)}</ul></>}
      {record.appsTruncated&&<p>已签发应用超过显示上限，以下仅展示已返回的记录。</p>}
      {!writable&&<p>{matches&&!consumptionWindowOpen(scope)?'该批次的消费窗口尚未开放或已到期，可查看已保存记录。':'查看本批历史记录。接口操作需要此批次的有效消费窗口。'}</p>}
      {pagesKey&&!busy&&!reading&&<InvitedPagesGrantRecovery api={api} requestId={pagesKey} scope={matches?scope:undefined} source={source} batchId={batchId} assertOpen={assertOpen}
        selection={matches&&writable&&versionsReady&&record.catalog?pagesGrantSelection(scope,source,batchId,record.catalog.services,pagesKey):undefined}
        canAct={mayAct} onRevoke={id=>void mutate('close-pages',id)} onRetry={fingerprint=>void mutate('retry-pages',fingerprint)}/>}
      {matches&&record.catalog&&!target&&writable&&!pin&&!pagesKey&&!record.truncated&&<>
        {!versionsReady?<><h5>{scope.plan.reviewedFundDraft?'已审阅的基金 XAPI 草稿':'准备冻结计划中的接口'}</h5>
        <p>已发布 {preparedCount}/3 个接口。{scope.plan.reviewedFundDraft?'沿用两个已发布的固定 DAPI。原草稿通过查询测试后发布同一版本。':
          `${scope.plan.dapis.map(s=>s.name).join('、')} 和 ${scope.plan.xapi.name}。查询测试通过后发布固定版本。`}</p>
        <button type="button" className="button" disabled={!mayAct} onClick={()=>void mutate('prepare')}>
          {scope.plan.reviewedFundDraft?'测试并发布原草稿':'准备本批接口'}</button></>:<>
          <h5>测试应用 · {scope.plan.applicationName}</h5>
          {canVerifyPages?<>
            <p>{fund?'Agent 将按登记交易日查询金额 DAPI 和组合 XAPI。随后以同一应用核对敞口明细和组合日期组的全部分页。':
              `Agent 将读取两个接口各一次。随后使用同一应用查询全部 ${pages.total} 行，每个接口 ${pages.totalPages} 页，每页上限 ${pages.pageSize} 行，并用旧凭证验证撤销结果。`}</p>
            <label><input type="checkbox" disabled={!mayAct} checked={confirmPages} onChange={event=>setConfirmPages(event.target.checked)}/>同意签发一次、委托 Agent 查询，并在分页核验后撤销授权。</label>
            <button type="button" className="button primary" disabled={!mayAct||!confirmPages} onClick={()=>void mutate('pages')}>
              {fund?'核对基金分页并撤销测试应用':`用短期测试应用验证${pages.totalPages===2?'两页':'一页'}并撤销`}</button>
          </>:<p>分页核验支持 1–100 行，并要求每个接口的限额能覆盖一次签名查询和所有分页请求。</p>}
          <details><summary>仅使用后台委托</summary><p>单独签发后可使用原应用委托 Agent 查询。一次性凭证无法重新领取。</p>
            <button type="button" className="button" disabled={!mayAct} onClick={()=>void mutate('issue')}>仅签发本批测试应用</button></details>
        </>}
      </>}
      {(requestId||target)&&<AgentConsumptionPanel key={[requestId??'',target?.application.id??''].join(':')} api={api}
        target={sameTarget?target:undefined} readOnlySelection={selectedOriginal?savedInput:undefined}
        applicationStatus={target?serviceApplicationStatus(target.application):undefined} canAct={Boolean(!pagesKey&&mayAct&&sameTarget&&active(target)&&record.catalog?.grantCurrent)}
        inChat={{requestId,source:sourceBinding,requestKey:invitedConsumptionRequestId,beforeWrite,afterRead:refresh,
          pin:key=>history.replaceState(history.state,'',pinInvitedBatch(location.href,source.releaseId,batchIds,batchId,key))}}/>}
      {record.originals.filter(o=>o.requestId!==requestId).map(({requestId,...input})=><AgentConsumptionPanel key={requestId} api={api} readOnlySelection={input}
        inChat={{requestId,source:sourceBinding,requestKey:invitedConsumptionRequestId,beforeWrite,afterRead:refresh,pin:()=>{}}}/>)}
      {target&&!record.catalog?.grantCurrent&&<p>此应用签发于另一个窗口，可查阅已保存回执。</p>}
      {!pagesKey&&target&&record.catalog?.grantCurrent&&active(target)&&writable&&<div className="invited-revoke">
        {!confirmRevoke?<button type="button" className="button" disabled={!mayAct} onClick={()=>setConfirmRevoke(true)}>撤销本批测试应用</button>:<>
          <p>撤销后，该应用立即失去调用权限，本窗口无法补发。已保存的调用记录可继续查看。</p>
          <button type="button" className="button" disabled={!mayAct} onClick={()=>void mutate('revoke')}>确认撤销</button>
          <button type="button" className="button" onClick={()=>setConfirmRevoke(false)}>保留授权</button></>}
      </div>}
    </>}
  </>;
}
