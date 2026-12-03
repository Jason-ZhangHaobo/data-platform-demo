import {useEffect,useRef,useState}from'react';
import {readNativeSyncPublication,submitNativeSyncPublication,nativePublicationLocation,pendingNativePublication}from'../../src/v2/native-sync-publication-client.mjs';
import type{NativeSyncPublicationRequest,NativeSyncPublication as Receipt}from'../../src/v2/native-sync-publication-client.mjs';
import type{NativeSyncReview,NativeSyncReviewBinding}from'../../src/v2/native-sync-review-client.mjs';
import {nativeBatchServiceHref} from './native-sync-service-handoff';
import {chatBatchFromServiceHref} from './agent-report-chat';
import {wealthReportLocation} from './native-report-location';
type Api=<T>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>Promise<T>;
const labels={version:'明确批准上方包摘要、代码和演练所对应的这个版本',batches:'同意启动同一冻结业务日的两批本机虚构数据测试（5秒、35秒）',scope:'知悉这会实际运行两批Spark；不属于公网或生产部署'};
const states:Record<string,string>={SCHEDULED:'等待计时',RUNNING:'运行中',SUCCEEDED:'结果及监控已核对',FAILED:'执行失败',INTERRUPTED:'结果未知，待查证',CANCELLED:'已停止'};
export function NativeSyncPublication({api,binding,review,current,enabled,customerHoldings=false}:{api:Api;binding:NativeSyncReviewBinding;review:NativeSyncReview;current:boolean;enabled:boolean;customerHoldings?:boolean}){
 const client={request:(path:string,opts?:{method?:string;body?:unknown;idempotencyKey?:string})=>api(path,opts?.method==='POST'?opts.body:undefined,{idempotencyKey:opts?.idempotencyKey})};
 const key=JSON.stringify([binding,review.evidence.syncRehearsalDigest,review.review.id,current,enabled]),active=useRef(key);active.current=key;const lock=useRef(false),epoch=useRef(0),[request,setRequest]=useState<NativeSyncPublicationRequest>(),[record,setRecord]=useState<Receipt>(),[checked,setChecked]=useState<Record<string,boolean>>({}),[busy,setBusy]=useState(false),[unknown,setUnknown]=useState(false),[error,setError]=useState('');
 const load=async(r=request)=>{if(!r)return;const n=++epoch.current;setBusy(true);setRecord(undefined);setError('');try{const value=await readNativeSyncPublication(client,r);if(active.current===key&&epoch.current===n){setRecord(value);setUnknown(false);}}catch(cause){if(active.current===key&&epoch.current===n)setError((cause as Error).message);}finally{if(active.current===key&&epoch.current===n)setBusy(false);}};
 useEffect(()=>{epoch.current++;setRecord(undefined);setChecked({});setError('');setUnknown(false);setBusy(false);const original=pendingNativePublication(location.href,binding);setRequest(original);if(original)void load(original);return()=>{epoch.current++;};},[key]);
 const all=Object.keys(labels).every(k=>checked[k]),mayWrite=enabled&&current&&review.schedulerEnabled&&review.review.status==='REVIEWED'&&!busy;
 const publish=async(activateOnly=false)=>{if(!mayWrite||lock.current||unknown||(!activateOnly&&!all))return;lock.current=true;const n=++epoch.current;let original=request;
  if(!original){original={...binding,requestId:crypto.randomUUID(),reviewId:review.review.id!,syncRehearsalDigest:review.evidence.syncRehearsalDigest};history.replaceState(null,'',nativePublicationLocation(location.href,original));setRequest(original);}
  setBusy(true);setRecord(undefined);setError('');try{const value=await submitNativeSyncPublication(client,original,{confirm:true,activateOnly});if(active.current===key&&epoch.current===n){setRecord(value);setChecked({});setUnknown(false);}}catch(cause){if(active.current===key&&epoch.current===n){setUnknown((cause as Error&{publicationWriteAttempted?:boolean}).publicationWriteAttempted===true);setChecked({});setError((cause as Error).message+'；先查询原请求，不会自动重提或重新批准。');}}finally{lock.current=false;if(active.current===key&&epoch.current===n)setBusy(false);}};
 const stop=async()=>{if(!mayWrite||lock.current||!record?.monitor||record.monitor.status!=='ACTIVE_LOCAL')return;lock.current=true;const n=++epoch.current,id=record.monitor.releaseId;setBusy(true);setRecord(undefined);setError('');try{await api('/releases/'+id+'/cancel',{packageDigest:binding.packageDigest});const value=await readNativeSyncPublication(client,request!);if(active.current===key&&epoch.current===n){setRecord(value);setUnknown(false);}}catch(cause){if(active.current===key&&epoch.current===n){setUnknown(true);setError((cause as Error).message+'；先查询原发布，停止结果未确认。');}}finally{lock.current=false;if(active.current===key&&epoch.current===n)setBusy(false);}};
 const restart=()=>{if(busy)return;const url=new URL(location.href);url.searchParams.delete('sync_release');history.replaceState(null,'',url.pathname+url.search+url.hash);setRequest(undefined);setRecord(undefined);setUnknown(false);setError('');setChecked({});};
 return <section className="native-sync-publication" aria-label="原生持仓受控发布与监控"><h4>两批本机测试与监控</h4><p>文件审阅已记录。下面需要独立发布同意；只读查询和重开页面不会启动计算。本机服务关闭时后续计时不会持续运行，未完成批次须按原编号恢复查证。</p>
  {request&&<><small>原发布请求 {request.requestId}</small><button className="button" disabled={busy} onClick={()=>void load()}>查询原发布与两批监控</button></>}
  {error&&<p role="alert" className="input-check-error">{error}。旧正向监控已撤下。</p>}{unknown&&<p role="status">操作结果待确认，须先查询原请求。</p>}
  {!review.schedulerEnabled&&<p>本机调度器未启用；保留查看，不会为你开启。</p>}
  {record?.phase==='APPROVED'&&<><p>原批准已记录，尚未激活。有效至 {record.approval?.expiresAt}；继续只启动原批准的两批。</p><button className="button primary" disabled={!mayWrite||unknown} onClick={()=>void publish(true)}>继续激活原批准的两批</button></>}
  {record?.phase==='EXPIRED'&&<><p>原批准已到期，未自动重新批准。</p><button className="button" disabled={!enabled||!current||busy} onClick={restart}>重新审阅一个新发布请求</button></>}
  {(!request||record?.phase==='NOT_FOUND')&&enabled&&current&&<fieldset disabled={!mayWrite||unknown}><legend>明确批准此版本</legend>{Object.entries(labels).map(([id,label])=><label key={id}><input type="checkbox" checked={Boolean(checked[id])} onChange={e=>setChecked(v=>({...v,[id]:e.target.checked}))}/>{label}</label>)}<button className="button primary" disabled={!mayWrite||!all||unknown} onClick={()=>void publish()}>批准并启动此版本两批本机测试</button></fieldset>}
  {record?.monitor&&<div className="native-sync-monitor" role="status"><strong>{record.monitor.completed?'两批结果及监控证据已核对':record.monitor.health==='RESULT_UNKNOWN'?'已有执行结果未知，不能当作成功':record.monitor.status==='CANCELLED'?'此发布已停止，历史批次保留':'两批测试尚未全部核验通过'}</strong><p>冻结业务日 {record.monitor.businessDate} · 监控事件 {record.monitor.monitorEventCount} · 未关闭告警 {record.monitor.openAlertCount}</p><ol>{record.monitor.runs.map(run=>{
    const serviceHref=!busy&&!error&&!unknown ? nativeBatchServiceHref(location.href,binding,review,record,run.id) : undefined;
    const agentServiceHref=serviceHref ? nativeBatchServiceHref(location.href,binding,review,record,run.id,true) : undefined;
    return <li key={run.id}>
      <strong>第{run.sequence}批：{states[run.status]}</strong><small>{run.id}</small>
      <p>{run.schedulerTriggered?'已由本机计时器触发':'尚未证明触发'}{run.resultUnknown?' · 原执行结果仍未知':''}{run.status==='SUCCEEDED'?` · ${run.rowCount}行结果 · ${run.regressionCount}场景通过`:''}</p>
      {agentServiceHref&&<a className="button" href={agentServiceHref}>在 Agent 内规划第 {run.sequence} 批接口</a>}
      {serviceHref&&<a className="button" href={serviceHref} target="_blank" rel="noopener" aria-label={`用第 ${run.sequence} 批开发接口（新标签页）`}>用第 {run.sequence} 批开发接口</a>}
      {serviceHref&&customerHoldings&&<a className="button" href={chatBatchFromServiceHref(serviceHref)} target="_blank" rel="noopener">在 Agent 对话中使用第 {run.sequence} 批</a>}
      {serviceHref&&customerHoldings&&<a className="button" href={wealthReportLocation(serviceHref)} target="_blank" rel="noopener" aria-label={`查看第 ${run.sequence} 批资产分析报表（新标签页）`}>查看第 {run.sequence} 批资产分析报表</a>}
    </li>;
  })}</ol>{record.monitor.status==='ACTIVE_LOCAL'&&<button className="button" disabled={!mayWrite||unknown} onClick={()=>void stop()}>停止此版本后续本机批次</button>}<p>仅本机测试证据，不计正式云端或真实模型完整E2E。查询不会重跑失败或未知批次。</p></div>}
 </section>;
}
