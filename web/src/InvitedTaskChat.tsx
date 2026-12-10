import {lazy,Suspense,useEffect,useState} from 'react';
import {ArrowRight,FileCode2,RefreshCw} from 'lucide-react';
import {readInvitedSqlContext,supportsInvitedAssetSummary,type InvitedAssetSummary,type InvitedSqlContextReceipt} from '../../src/v2/invited-sql-context-client.mjs';
import {invitedEditorLocation,invitedEditorSource,invitedTaskSelection,type InvitedTaskSelection} from './invited-task-location';
import type {InvitedStartWindow} from './invited-chat-start';
import './invited-task-chat.css';

const InvitedTaskClarification=lazy(()=>import('./InvitedTaskClarification'));
const InvitedTaskDelivery=lazy(()=>import('./InvitedTaskDelivery'));
const InvitedTaskDebug=lazy(()=>import('./InvitedTaskDebug'));
type Props={api:<T>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>Promise<T>;authenticated:boolean;start?:InvitedStartWindow;observeDevelopment?:boolean;onLogin:()=>void;onEditor:(href:string)=>void};
const labels:Record<string,string>={SUCCEEDED:'成功',FAILED:'失败',CANCELLED:'已取消',INTERRUPTED:'已中断',VALIDATION_FAILED:'断言未通过',
  RUNNING:'运行中',QUEUED:'已排队',PENDING:'等待记录',PASSED:'通过',UNCONFIRMED:'待核对'};
const stages: Record<string,string> = {
  READY_FOR_MODEL:'等待生成 SQL',MODEL_IN_FLIGHT:'正在生成 SQL',READY_FOR_RUN:'SQL 已保存，等待运行',
  WAITING_FOR_RUN:'等待 Spark 结果',MODEL_NOT_SENT:'模型请求尚未发出',MODEL_OUTCOME_UNKNOWN:'模型结果待核对',
  REQUIREMENT_CLARIFICATION_REQUIRED:'需求待澄清',CANCELLING:'正在取消'
};
const refreshDelays = [3000, 6000, 10000, 16000, 25000];
type BackgroundReceipt={protocol?:string;taskId?:string;status?:string;delivery?:string;expiresAt?:number;scopeBlocked?:boolean};
export function invitedBackgroundState(receipt:BackgroundReceipt|null, taskId:string, now=Date.now()){
  if(receipt?.protocol!=='shuduo-agent-event-driver/v1'||receipt.taskId!==taskId)return 'UNKNOWN';
  if(receipt.scopeBlocked)return 'PAUSED';
  if(receipt.status==='INACTIVE')return 'INACTIVE';
  if(receipt.status==='NEEDS_CONFIRMATION'||receipt.delivery==='UNCONFIRMED')return 'UNKNOWN';
  if(receipt.status==='ACTIVE' && typeof receipt.expiresAt==='number' && Number.isFinite(receipt.expiresAt)){
    if(receipt.expiresAt<=now)return 'PAUSED';
    return receipt.delivery==='ACKNOWLEDGED'?'ACTIVE':'UNKNOWN';
  }
  return ['PAUSED','EXPIRED','CANCELLED','COMPLETED'].includes(receipt.status??'')?'PAUSED':'UNKNOWN';
}
const backgroundLabels={ACTIVE:'后台已接收委托',INACTIVE:'原任务已登记，尚未确认后台委托。可在原任务编辑器查看并继续。',PAUSED:'后台委托当前未运行，可在原任务编辑器核对。',UNKNOWN:'后台委托状态待核对，可重新读取原任务。'};

function displayAmount(amount:string){
  const [whole,fraction]=amount.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+fraction;
}

function AssetResult({summary}:{summary:InvitedAssetSummary}){
  const stock=summary.scope==='STOCK_HOLDINGS_AND_AVAILABLE_CASH';
  return <section className="invited-asset-result" aria-label="本次资产结果">
    <header><h4>{stock?'股票持仓与可用现金':'证券持仓与可用现金'}</h4>
      <small><time dateTime={summary.businessDate}>{summary.businessDate}</time> · 金额单位为元</small></header>
    <dl><div><dt>客户数</dt><dd>{summary.customerCount} 人</dd></div>
      <div><dt>{stock?'股票':'证券'}持仓市值</dt><dd>{displayAmount(summary.holdingMarketValue)}</dd></div>
      <div><dt>可用现金</dt><dd>{displayAmount(summary.availableCash)}</dd></div>
      <div className="invited-asset-total"><dt>口径内总资产</dt><dd>{displayAmount(summary.totalAssets)}</dd></div></dl>
  </section>;
}

export function InvitedDebugDisclosure({api,task,contexts,onReloadTask}:{api:Props['api'];task:InvitedSqlContextReceipt;contexts?:InvitedStartWindow['contexts'];onReloadTask:()=>void}) {
  const [open,setOpen]=useState(false);
  return <div className="invited-debug-disclosure">
    <button className="button" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'收起调试过程':'查看调试过程'}</button>
    {open&&<Suspense fallback={<p role="status">正在加载调试过程…</p>}>
      <InvitedTaskDebug api={api} task={task} contexts={contexts} onReloadTask={onReloadTask}/>
    </Suspense>}
  </div>;
}

export function InvitedTaskEvidence({value}:{value:InvitedSqlContextReceipt}){
  const {revision,run}=value;
  const needsAnswer=value.taskStage==='REQUIREMENT_CLARIFICATION_REQUIRED';
  const demandLabel=value.clarification?'本次业务答复':'原开发需求';
  return <>
    <section className="invited-chat-demand" aria-label={demandLabel}><h3>{demandLabel}</h3><p>{value.message}</p></section>
    <section className="invited-chat-evidence" aria-label="已保存的运行记录">
      <h3><FileCode2 size={18}/>开发记录</h3>
      <dl><div><dt>数据口径</dt><dd>{value.contextId}</dd></div><div><dt>任务状态</dt><dd>{needsAnswer?'等待业务答复':labels[value.taskStatus]??value.taskStatus}</dd></div>
        {run&&<div><dt>记录来源</dt><dd>{value.evidenceSource==='TEST_HARNESS'?'测试执行记录':value.evidenceSource==='STORED_METADATA'?'已存执行记录':'执行来源待核对'}</dd></div>}
        <div><dt>开发尝试</dt><dd>{value.attemptCount} 次</dd></div>
        {revision&&<div><dt>代码版本</dt><dd><code title={revision.id}>{revision.id.slice(0,8)}</code></dd></div>}
        {run&&<div><dt>运行批次</dt><dd><code title={run.id}>{run.id.slice(0,8)}</code></dd></div>}
      </dl>
      {run?.validation.state==='PASSED'&&value.evidenceSource==='STORED_METADATA'&&supportsInvitedAssetSummary(value.contextId)&&
        (run.assetSummary?<AssetResult summary={run.assetSummary}/>:<p className="invited-asset-unavailable">本次运行没有可核对的资产汇总。</p>)}
      {revision&&<pre tabIndex={0} aria-label="已保存的 SQL"><code>{revision.sql}</code></pre>}
      {!needsAnswer&&value.evidenceState==='PENDING'&&<p role="status">{stages[value.taskStage]??'正在等待下一条执行记录'}。</p>}
      {!needsAnswer&&value.evidenceState==='UNCONFIRMED'&&<p role="status">原版本和运行依据尚待核对。</p>}
      {run&&<><h4>运行与独立断言</h4>
        <p>{[run.engine,run.engineVersion].filter(Boolean).join(' ')}{run.engine?' · ':''}{labels[run.status]??run.status}</p>
        <dl><div><dt>核验结果</dt><dd>{labels[run.validation.state]??run.validation.state}</dd></div></dl>
        {run.validation.regressions.length>0&&<ul className="invited-chat-checks">{run.validation.regressions.map(c=><li key={c.contextId}><span>{c.contextId}</span>
          <strong>{c.passed?'通过':'未通过'}</strong></li>)}</ul>}
      </>}
    </section>
  </>;
}

export default function InvitedTaskChat({api,authenticated,start,observeDevelopment=false,onLogin,onEditor}:Props){
  const selection=invitedTaskSelection(location.href),pin=invitedEditorSource(location.href);
  const taskId=selection?.taskId,requestId=selection?.requestId;
  const [attempt,setAttempt]=useState(0);
  const [saved,setSaved]=useState<{key:string;value:InvitedSqlContextReceipt;background?:keyof typeof backgroundLabels}|{key:string;error:string}>();
  const recordKey=JSON.stringify([taskId,requestId,attempt,authenticated]);
  const current=saved?.key===recordKey?saved:undefined;
  useEffect(()=>{
    if(!authenticated||!taskId)return;
    const original={taskId,requestId,includeFundPreparation:true,includeClarification:true};
    let active=true;
    let watching=false,readCount=0,timer:ReturnType<typeof setTimeout>|undefined;
    function schedule() {
      clearTimeout(timer);
      if(active&&watching&&document.visibilityState==='visible'&&readCount<refreshDelays.length)
        timer=setTimeout(()=>{readCount++;void read();},refreshDelays[readCount]);
    }
    async function read(){
      watching=false;
      try {
        const value=await readInvitedSqlContext({request:path=>api(path)},original);
        if(!active)return;
        const pending=observeDevelopment&&['QUEUED','RUNNING'].includes(value.taskStatus)&&
          value.evidenceState!=='UNCONFIRMED'&&!['REQUIREMENT_CLARIFICATION_REQUIRED','MODEL_NOT_SENT','MODEL_OUTCOME_UNKNOWN'].includes(value.taskStage);
        let background:keyof typeof backgroundLabels|undefined;
        if(pending){
          const grant=await api<BackgroundReceipt>('/agent/tasks/'+original.taskId+'/background').catch(()=>null);
          if(!active)return;
          background=invitedBackgroundState(grant,original.taskId);
        }
        setSaved({key:recordKey,value,background});
        watching=background==='ACTIVE';
        schedule();
      } catch(cause) {
        if(active)setSaved({key:recordKey,error:(cause as Error).message});
      }
    }
    void read();
    document.addEventListener('visibilitychange',schedule);
    return()=>{active=false;clearTimeout(timer);document.removeEventListener('visibilitychange',schedule);};
  },[api,authenticated,observeDevelopment,recordKey,requestId,taskId]);
  const value=current&&'value' in current?current.value:undefined;
  const changed=Boolean(pin&&value&&(pin.contextId!==value.contextId||pin.revisionId!==value.revision?.id||
    pin.revisionHash!==value.revision?.hash||pin.runId!==value.run?.id));
  function returnToEditor(selected:InvitedTaskSelection,receipt:InvitedSqlContextReceipt) {
    const {revision,run,contextId}=receipt;
    onEditor(invitedEditorLocation(location.href,selected,revision?{...selected,contextId,revisionId:revision.id,revisionHash:revision.hash,...(run?{runId:run.id}:{})}:undefined).href);
  }
  return <section className="invited-task-chat" aria-label="受邀 SQL 任务上下文">
    <header><h2>SQL 开发对话</h2></header>
    {!selection?<p role="alert">原任务链接不完整或混用了其他来源。</p>
      :!authenticated?<div className="invited-chat-access"><p>请使用创建此任务的受邀账号查看开发记录。</p><button className="button primary" onClick={onLogin}>登录查看原任务</button></div>
      :<><div className="invited-chat-toolbar"><span>原任务 <code title={taskId}>{taskId?.slice(0,8)}</code></span>
        <button className="button" disabled={!current} onClick={()=>setAttempt(n=>n+1)}><RefreshCw size={13}/>重新读取</button></div>
        {changed&&<p role="status">此任务的代码或运行记录已更新。下方显示当前保存的版本。</p>}
        {!current?<p role="status">正在读取原任务…</p>:('error' in current?<p role="alert">原任务暂不可用。{current.error}</p>:<InvitedTaskEvidence value={current.value}/>)}
        {!changed&&value&&<InvitedDebugDisclosure
          key={JSON.stringify([recordKey,value.taskStage,value.taskStatus,value.attemptCount,value.revision?.hash,value.run?.id,value.run?.status])}
          api={api} task={value} contexts={start?.contexts} onReloadTask={()=>setAttempt(n=>n+1)}/>}
        {value&&(value.clarification||value.taskStage==='REQUIREMENT_CLARIFICATION_REQUIRED'||new URL(location.href).searchParams.has('invited_clarified_from'))&&
          <Suspense fallback={<p role="status">正在核对原问题…</p>}><InvitedTaskClarification key={recordKey}
            api={api} task={value} access={start}/></Suspense>}
        {current&&'value' in current&&current.background&&<p role="status">{backgroundLabels[current.background]}</p>}
        {value&&value.evidenceState!=='UNCONFIRMED'&&<button className="button primary" onClick={()=>returnToEditor(selection,value)}>{changed?'打开当前版本编辑器':'返回原任务编辑器'}<ArrowRight size={14}/></button>}
        {!changed&&value?.taskStatus==='SUCCEEDED'&&value.revision&&value.run&&start?.deliverySupported&&
          <Suspense fallback={<p role="status">正在打开交付文件…</p>}><InvitedTaskDelivery
            key={[value.taskId,value.requestId,value.revision.id,value.revision.hash,value.run.id].join(':')} api={api}
            source={{...selection,contextId:value.contextId,revisionId:value.revision.id,revisionHash:value.revision.hash,runId:value.run.id}}
            fundPreparation={value.fundPreparation}
            verified={value.evidenceSource==='STORED_METADATA'&&value.run.validation.state==='PASSED'}
            testSource={value.evidenceSource==='TEST_HARNESS'} access={start}/></Suspense>}
      </>}
  </section>;
}
