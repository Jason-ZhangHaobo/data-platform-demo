import {lazy,Suspense,useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Download,RefreshCw,ShieldCheck} from 'lucide-react';
import {publicationHistoryPath,publicationPreflightPath,publicationRequestReceiptPath} from '../../src/v2/publication-request.mjs';
import {privateReleasePendingLabel} from '../../src/v2/private-release-stage.mjs';
import {AgentPublicationApprovalActions} from './AgentPublicationApprovalActions';
import {AgentPublicationReview,publicationTargetMatches} from './AgentPublicationReview';
import {InvitedPublicationBasis} from './InvitedPublicationBasis';
import InvitedPublicationPreview from './InvitedPublicationPreview';
import {checkedAgentPublication,checkedExactPublicationApproval,checkedExactPublicationReceipt,type Publication} from './agent-delivery-evidence-read';
import {invitedApprovalProgress,invitedBatchAssertions,invitedPublicationMonitor,shouldObserveInvitedPublication} from './invited-publication-monitor';
import {checkedCloudPublicationPreflight,invitedPublicationPreviewAvailable,type CloudPublicationPreflight,type Workflow} from './agent-workflow-read';
import {reviewAttestationsComplete} from './delivery-presentation';
import {createPublicationReader,observePublication} from './publication-read';
import {publicationHistoryExportHref,publicationMonitorHref} from './ops-publication';
import {invitedPublicationPin,pinInvitedPublication,type InvitedApprovalPin,type InvitedEditorSource} from './invited-task-location';
import type {InvitedStartWindow} from './invited-chat-start';
import type {PublicationTarget} from './AuthDialog';
import type {FundPublicationPaginationTarget} from './fund-publication-pagination';

type Api=<T>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>Promise<T>;
type Source=InvitedEditorSource & {runId:string};
type Props={source:Source;workflow:Workflow;access:InvitedStartWindow;verified:boolean;api:Api};
const InvitedBatchConsumption=lazy(()=>import('./InvitedBatchConsumption'));
const SqlColumnLineagePanel=lazy(()=>import('./SqlColumnLineagePanel').then(module=>({default:module.SqlColumnLineagePanel})));
const PublicationReceiptReview=lazy(()=>import('./PublicationReceiptReview'));
type SavedApproval=ReturnType<typeof checkedExactPublicationApproval>;
type Saved={history:Publication;approval?:SavedApproval;requestFound:boolean};
type Review={preflight:CloudPublicationPreflight;window:PublicationTarget};
const labels:Record<string,string>={SCHEDULED:'等待调度',QUEUED:'已排队',RUNNING:'运行中',SUCCEEDED:'成功',FAILED:'失败',CANCELLED:'已取消',INTERRUPTED:'已中断'};
const beijing=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});

function PublicationBatches({history,source,current,api}:{history:Publication;source:Source;current:boolean;api:Api}){
  const {release,runs,alerts}=history;
  if(!release)return null;
  const {pair,complete}=invitedPublicationMonitor(history);
  const target=pair&&release.packageDigest&&release.verificationId&&release.reviewDigest?{
    taskId:source.taskId,releaseId:release.id,revisionId:source.revisionId,firstBatchId:pair.firstBatchId,secondBatchId:pair.secondBatchId,
    source:{runId:source.runId,packageDigest:release.packageDigest,verificationId:release.verificationId,reviewDigest:release.reviewDigest}}:undefined;
  const downloadHref=current&&target&&publicationHistoryExportHref(target);
  const receiptTarget=downloadHref&&target&&release.packageId?{
    ...target, attachmentIdentity:{packageId:release.packageId,revisionHash:source.revisionHash},
  }:undefined;
  return <div className="invited-batch-history" aria-label="原发布的两个批次">
    <p role="status">{!current?'以下为上次确认的原批次记录。':complete?'两个测试批次均已完成并通过监控核验':pair?.triggered!==undefined?
      `发布已登记，调度器已触发 ${pair.triggered} / 2 批。`:'发布已登记，调度依据待核对。'}</p>
    <dl className="invited-rehearsal"><div><dt>发布编号</dt><dd><code>{release.id}</code></dd></div></dl>
    <ol>{runs.map(batch=>{
      const event=history.events.find(item=>item.releaseId===release.id&&item.releaseRunId===batch.id&&item.packageDigest===release.packageDigest&&
        (item.type==='BATCH_SUCCEEDED'&&batch.status==='SUCCEEDED'||item.type==='BATCH_FAILED'&&batch.status==='FAILED'));
      const checks=pair?invitedBatchAssertions(batch,source.contextId):undefined;
      return <li key={batch.id}><h4>第 {batch.sequence} 批 · {batch.resultUnknown?'结果待核对':privateReleasePendingLabel(batch)??labels[batch.status]??'状态待核对'}</h4>
        <dl><dt>批次编号</dt><dd><code>{batch.id}</code></dd>
          <dt>调度状态</dt><dd>{batch.schedulerTriggered===true?'已触发':batch.schedulerTriggered===false?'尚未触发':'待核对'}</dd>
          {batch.triggeredAt&&<><dt>触发时间</dt><dd>{beijing.format(new Date(batch.triggeredAt))}（北京）</dd></>}
          {batch.finishedAt&&<><dt>完成时间</dt><dd>{beijing.format(new Date(batch.finishedAt))}（北京）</dd></>}
          {batch.durationMs!==undefined&&<><dt>执行耗时</dt><dd>{(batch.durationMs/1000).toLocaleString('zh-CN')} 秒</dd></>}
          {checks?.testSql!==undefined&&<><dt>测试 SQL</dt><dd>{checks.testSql?'通过':'未通过'}</dd></>}
          {checks?.regression&&<><dt>回归断言</dt><dd>{checks.regression.passed} / {checks.regression.total} 通过</dd></>}
          {event&&<><dt>监控事件</dt><dd>{event.type==='BATCH_SUCCEEDED'?'批次成功':'批次失败'} · {beijing.format(new Date(event.observedAt))}（北京）</dd></>}
        </dl>
        {batch.fieldLineage&&<Suspense fallback={<p role="status">正在加载此批字段来源…</p>}>
          <SqlColumnLineagePanel items={[batch.fieldLineage]}/>
        </Suspense>}</li>;
    })}</ol>
    {alerts.map(alert=><p key={alert.id} role={alert.status==='OPEN'?'alert':undefined}>{alert.status==='OPEN'?'未解除告警':'已恢复告警'} · {alert.message}</p>)}
    {target&&<div className="agent-delivery-actions">
      {downloadHref&&<a className="button" href={downloadHref} download><Download size={14}/>下载原两批回执</a>}
      <a className="button" href={publicationMonitorHref(target)}>在运维监控查看原批次</a>
    </div>}
    {receiptTarget&&<Suspense fallback={null}>
      <PublicationReceiptReview key={JSON.stringify([receiptTarget,release.status,history.monitoringVerified,
        runs.map(batch=>[batch.status,batch.schedulerTriggered])])} api={api} target={receiptTarget}/>
    </Suspense>}
  </div>;
}

export default function InvitedTaskPublication({api,source,workflow,access,verified}:Props){
  const {taskId,revisionId,revisionHash,runId}=source;
  const deliveryId=workflow.delivery!.id,packageId=workflow.package!.id,
    packageDigest=workflow.package!.digest,verificationId=workflow.verification!.id;
  const exact=useMemo(()=>({taskId,revisionId,revisionHash,runId,packageId,packageDigest,verificationId}),
    [taskId,revisionId,revisionHash,runId,packageId,packageDigest,verificationId]);
  const selector=useMemo(()=>({sourceKind:'AGENT' as const,sourceRunId:runId,packageDigest,verificationId}),[runId,packageDigest,verificationId]);
  const [saved,setSaved]=useState<Saved>(),[error,setError]=useState(''),[readError,setReadError]=useState(''),[reading,setReading]=useState(true);
  const [review,setReview]=useState<Review>(),[busy,setBusy]=useState(false),[section,setSection]=useState('');
  const [checked,setChecked]=useState<Record<string,boolean>>({}),[approval,setApproval]=useState<SavedApproval>();
  const evidenceButton=useRef<HTMLButtonElement|null>(null),reviewButton=useRef<HTMLButtonElement|null>(null);
  const publicationHeading=useRef<HTMLHeadingElement>(null);
  const reviewHeading=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{if(review)reviewHeading.current?.focus();},[review]);
  const mounted=useRef(false),opening=useRef(false);
  const reader=useRef<ReturnType<typeof createPublicationReader<Saved>> | undefined>(undefined);
  const latest=useRef({access,verified,workflow,checked,approval,saved,readError,reading});
  latest.current={access,verified,workflow,checked,approval,saved,readError,reading};
  const target=access.publicationTarget;
  const previewedDigest=useRef<string|undefined>(undefined);
  const [,refreshClock]=useState(0);
  useEffect(()=>{
    const now=Date.now();
    const times=[access.sessionExpiresAt,target?.startsAt,target?.expiresAt].map(value=>Date.parse(value??''));
    const timers=times.filter(time=>time>now&&time-now<2147483647).map(time=>
      setTimeout(()=>refreshClock(n=>n+1),time-now+1));
    return ()=>timers.forEach(clearTimeout);
  },[access.sessionExpiresAt,target?.startsAt,target?.expiresAt]);
  const observedWriteWindow=useRef(false);
  function activeWindow(){
    const {access,verified,readError}=latest.current,window=access.publicationTarget;
    return verified&&!readError&&access.publicationSupported&&window&&Date.now()<Date.parse(access.sessionExpiresAt??'')&&
      publicationTargetMatches(window,exact)?window:undefined;
  }
  const closeReview=useCallback(()=>{setReview(undefined);setSection('');setChecked({});setApproval(undefined);},[]);

  const readSaved=useCallback(async():Promise<Saved>=>{
    setReading(true);
    const pin=invitedPublicationPin(location.href);
    if(!pin)throw Error('原发布链接不完整。');
    let releaseId=pin.releaseId,approved:SavedApproval|undefined,requestFound=false,originalBatches:string[]|undefined;
    if(pin.approval){
      let original: {protocol:string;runs?:{id:string}[]}|undefined;
      try {original=await api(publicationRequestReceiptPath(taskId,pin.approval.requestId));}
      catch(cause){if((cause as {status?:number}).status!==404)throw cause;}
      if(original){
        requestFound=true;
        const expected={...exact,reviewDigest:pin.approval.reviewDigest};
        if(original.protocol==='shuduo-cloud-publication-receipt/v1'){
          const found=checkedExactPublicationReceipt(original,expected);
          if(releaseId&&found!==releaseId)throw Error('原请求对应另一发布。');
          releaseId=found;originalBatches=original.runs!.map(batch=>batch.id);
        }else approved=checkedExactPublicationApproval(original,expected,pin.approval);
      }
    }
    const history=checkedAgentPublication(await api(publicationHistoryPath(taskId,{...selector,...(releaseId?{releaseId}:{})})),{
      taskId,scope:'PRIVATE_CLOUD_TEST',selector,releaseId});
    if(history.readMode!=='SAVED_HISTORY')throw Error('原发布监控的保存状态尚未核实。');
    // A signed event may create the release between the two GETs.
    const sameApproval=!approved||approved.approvalId===(history.release as {approvalId?:string}|undefined)?.approvalId;
    if(history.release&&(history.release.packageId!==packageId||history.release.sourceRevisionId!==revisionId||
      pin.approval&&(!requestFound||!sameApproval||history.release.reviewDigest!==pin.approval.reviewDigest)||
      originalBatches&&!originalBatches.every((id,i)=>history.runs.find(row=>row.sequence===i+1)?.id===id)))
      throw Error('原发布请求、交付包或批次未能对应。');
    return {history,approval:approved,requestFound};
  },[api,exact,packageId,revisionId,selector,taskId]);
  const load=useCallback(()=>reader.current?.refresh(),[]);
  function dismiss(){
    closeReview();
    const original=invitedPublicationPin(location.href)?.approval;
    if(original)void load();
    requestAnimationFrame(()=>(original?publicationHeading.current:reviewButton.current)?.focus());
  }
  useEffect(()=>{
    mounted.current=true;
    setSaved(undefined);
    setReadError('');
    const publicationReader=createPublicationReader<Saved>({
      read:readSaved,
      onValue:value=>{
        if(value.history.release){
          const url=pinInvitedPublication(location.href,{...exact,contextId:source.contextId,requestId:source.requestId},deliveryId,undefined,value.history.release.id);
          if(url.href!==location.href)window.history.replaceState(null,'',url);
          closeReview();
        }
        setSaved(value);setReadError('');setError('');setReading(false);
      },
      onError:cause=>{
        const {message,status,code}=cause as Error & {status?:number;code?:string};
        if(code==='WORKBENCH_SESSION_CHANGED'||(status!==undefined&&status<500&&status!==408&&status!==429))setSaved(undefined);
        setReadError(message);setReading(false);closeReview();
      },
    });
    reader.current=publicationReader;
    void publicationReader.refresh();
    return()=>{mounted.current=false;publicationReader.close();reader.current=undefined;};
  },[readSaved,closeReview,deliveryId,exact,source.contextId,source.requestId]);
  useEffect(()=>{
    const closed=observedWriteWindow.current&&!target;
    observedWriteWindow.current=Boolean(target);
    closeReview();
    if(closed)void load();
  },[closeReview,load,target?.startsAt,target?.expiresAt,target?.taskId,target?.packageDigest,target?.verificationId]);

  const release=saved?.history.release,approvalProgress=invitedApprovalProgress(saved?.approval);
  const consumptionSource=useMemo(()=>release?{sourceKind:'AGENT' as const,scope:'PRIVATE_CLOUD_TEST' as const,
    taskId,revisionId,runId,packageDigest,releaseId:release.id}:undefined,[release?.id,taskId,revisionId,runId,packageDigest]);
  const monitor=saved&&invitedPublicationMonitor(saved.history);
  const fund=Boolean(release?.fundBusinessDate);
  const fundPagination:FundPublicationPaginationTarget|undefined=release?.fundBusinessDate&&release.reviewDigest&&monitor?.pair?{
    ...exact,releaseId:release.id,sourceRunId:runId,reviewDigest:release.reviewDigest,businessDate:release.fundBusinessDate,
    batchIds:[monitor.pair.firstBatchId,monitor.pair.secondBatchId],
  }:undefined;
  const observe=shouldObserveInvitedPublication(saved?.history,approval?.background?.state==='QUEUED'||approvalProgress.queued);
  useEffect(()=>{
    if(observe&&!readError)return observePublication(load);
  },[observe,readError,load]);

  async function preflight(purpose:'approve'|'preview'='approve'){
    return checkedCloudPublicationPreflight(await api(publicationPreflightPath(taskId,selector)),latest.current.workflow,purpose);
  }
  function mayReadPreview(){
    const {workflow,access,verified,reading,readError,saved}=latest.current;
    return invitedPublicationPreviewAvailable(workflow,source.contextId)&&verified&&access.publicationSupported&&
      Date.now()<Date.parse(access.sessionExpiresAt??'')&&!activeWindow()&&!reading&&!readError&&Boolean(saved)&&
      !saved?.history.release&&saved?.approval?.background?.state!=='QUEUED';
  }
  async function readPreview(){
    if(!mayReadPreview())throw Error('原发布依据的访问状态已变化。');
    const basis=await preflight('preview');
    if(!mayReadPreview())throw Error('原发布依据的访问状态已变化。');
    return basis;
  }
  async function openReview(){
    if(opening.current||reading||!saved||release||!activeWindow())return;
    opening.current=true;setBusy(true);setError('');closeReview();
    try{
      const p=await preflight(),window=activeWindow(),pin=invitedPublicationPin(location.href);
      if(!mounted.current)return;
      if(!window||!p.approvalRequestId||!pin||pin.releaseId)throw Error('当前窗口或独立批准请求未能核实。');
      if(previewedDigest.current&&p.reviewDigest!==previewedDigest.current){
        previewedDigest.current=undefined;
        throw Error('当前审阅摘要与此前预览不同，请重新打开本次发布审阅并核对当前依据。');
      }
      if(pin.approval&&pin.approval.requestId!==p.approvalRequestId&&latest.current.saved?.approval?.background)
        throw Error('原批准已委托后台，请先核对该请求的发布结果。');
      setReview({preflight:p,window});
    }catch(cause){if(mounted.current)setError((cause as Error).message);}
    finally{opening.current=false;if(mounted.current)setBusy(false);}
  }
  async function beforeWrite(){
    const window=activeWindow();
    if(!window||!review||latest.current.reading||window.startsAt!==review.window.startsAt||window.expiresAt!==review.window.expiresAt||
      latest.current.saved?.history.release||!latest.current.approval&&!reviewAttestationsComplete(latest.current.checked,true))
      throw Error('须核对当前窗口、原发布记录和四项审阅依据。');
    const p=await preflight(),requestId=p.approvalRequestId;
    if(!mounted.current||latest.current.reading||activeWindow()?.expiresAt!==window.expiresAt||p.reviewDigest!==review.preflight.reviewDigest||!requestId||
      requestId!==review.preflight.approvalRequestId||p.backgroundPublicationSupported!==review.preflight.backgroundPublicationSupported||
      p.approvalAndDispatchSupported!==review.preflight.approvalAndDispatchSupported){
      if(mounted.current)closeReview();
      throw Error('窗口或审阅版本已变化，请重新读取并审阅。');
    }
    if(!latest.current.approval&&!reviewAttestationsComplete(latest.current.checked,true))
      throw Error('审阅确认项已变化，请核对后再保存批准。');
    const pin:InvitedApprovalPin={requestId,reviewDigest:p.reviewDigest,startsAt:window.startsAt,expiresAt:window.expiresAt};
    history.replaceState(null,'',pinInvitedPublication(location.href,source,deliveryId,pin));
  }
  const mayReview=Boolean(activeWindow()&&saved&&!release&&!reading&&!busy);
  const mayPreview=!busy&&mayReadPreview();
  return <section className="invited-publication" aria-label="测试发布与运行监控">
    <header><h3 ref={publicationHeading} tabIndex={-1}><ShieldCheck size={17}/>测试发布与运行监控</h3><button type="button" className="button" disabled={reading||busy} onClick={()=>void load()}><RefreshCw size={14}/>刷新发布记录</button></header>
    {!saved&&!readError&&<p role="status">正在读取原发布记录…</p>}
    {error&&<p role="alert">{error}</p>}
    {readError&&<p role="alert">原发布监控暂未确认。{readError} 可刷新原记录。</p>}
    {release&&saved?<PublicationBatches history={saved.history} source={source} current={!readError} api={api}/>:saved&&!readError&&<>
      <p role="status">{reading?'正在核对原发布请求…':approvalProgress.notice}</p>
      {mayReview&&!review&&approvalProgress.action&&<button ref={reviewButton} type="button" className="button primary" onClick={()=>void openReview()}>{approvalProgress.action}</button>}
      {!review&&!activeWindow()&&<p>{verified?'发布操作须进入此包及演练的受邀发布窗口。':'原开发或签名演练依据尚待核对。'}</p>}
      {mayPreview&&<InvitedPublicationPreview key={[taskId,packageDigest,verificationId,access.sessionExpiresAt,target?.startsAt,target?.expiresAt].join(':')}
        workflow={workflow} read={readPreview} onVerified={digest=>{previewedDigest.current=digest;}}/>}
    </>}
    {consumptionSource&&access.consumptionSupported&&!readError&&monitor?.complete&&monitor.pair&&<Suspense fallback={<p role="status">正在打开批次接口记录…</p>}>
      <InvitedBatchConsumption key={JSON.stringify(fundPagination??consumptionSource)} api={api} source={consumptionSource} contextId={source.contextId} access={access}
        verified={verified&&!reading&&!busy} fund={fund} fundPagination={fundPagination} batchIds={[monitor.pair.firstBatchId,monitor.pair.secondBatchId]}/>
    </Suspense>}
    {review&&!release&&activeWindow()&&review.preflight.approvalRequestId&&<>
      <AgentPublicationReview cloud packageDigest={packageDigest} revisionId={revisionId} runId={runId} verificationId={verificationId}
        preflight={review.preflight} confirmed={checked} disabled={reading||busy} approvalSaved={Boolean(approval)} headingRef={reviewHeading}
        onOpenEvidence={(id,trigger)=>{evidenceButton.current=trigger;setSection(id);}} onConfirm={(id,value)=>setChecked(old=>({...old,[id]:value}))}
        onCancel={dismiss} approvalActions={<AgentPublicationApprovalActions key={review.preflight.approvalRequestId}
          requestId={review.preflight.approvalRequestId} expected={{...exact,reviewDigest:review.preflight.reviewDigest}} window={review.window}
          disabled={reading||busy||!activeWindow()} confirmed={reviewAttestationsComplete(checked,true)} backgroundSupported={review.preflight.backgroundPublicationSupported}
          approvalAndDispatchSupported={review.preflight.approvalAndDispatchSupported}
          api={api} beforeWrite={beforeWrite} onSaved={setApproval} onClose={dismiss} onReleased={id=>{
            history.replaceState(null,'',pinInvitedPublication(location.href,source,deliveryId,undefined,id));closeReview();
            reader.current?.invalidate();void load();
          }}/>} />
      {section&&<InvitedPublicationBasis section={section} workflow={workflow} preflight={review.preflight} onClose={()=>{setSection('');evidenceButton.current?.focus();}}/>}
    </>}
  </section>;
}
