import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {InvitedAnswerHistory} from './InvitedAnswerHistory';
import {AgentClarificationReply} from './AgentClarificationReply';
import {createAgentSubmission} from './agent-submission';
import {answerFingerprint,readAnswerFingerprint,rememberAnswerFingerprint,restoreClarificationAnswer,forgetAnswerFingerprint,readClarifiedChild,type ClarifiedChild as Child} from './invited-clarification';
import {invitedStartReason,type InvitedStartWindow} from './invited-chat-start';
import {clarifiedTaskLocation,invitedEditorLocation,pinInvitedClarificationReply,invitedTaskSelection} from './invited-task-location';
import {acceptsInvitedSqlContext} from '../../src/v2/invited-sql-start.mjs';
import type {InvitedSqlContextReceipt} from '../../src/v2/invited-sql-context-client.mjs';
import {readSqlClarification,type SqlClarification,type SqlClarificationSource} from '../../src/v2/sql-clarification-client.mjs';

type Api=<T>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>Promise<T>;
type Props={api:Api;task:InvitedSqlContextReceipt;access?:InvitedStartWindow};
type Receipt={href:string;history:SqlClarification};

function tabStorage(){try{return window.sessionStorage;}catch{return undefined;}}

function Reply({api,task,access}:{api:Api;task:InvitedSqlContextReceipt;access?:InvitedStartWindow}){
  const [source,setSource]=useState<SqlClarificationSource>(),[answer,setAnswer]=useState(''),[consent,setConsent]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[missing,setMissing]=useState(false),[receipt,setReceipt]=useState<Receipt>();
  const [memoryOnly,setMemoryOnly]=useState(false);
  const [pending,setPending]=useState<string|undefined>(()=>new URL(location.href).searchParams.get('invited_clarify_request')??undefined);
  const [clock,setClock]=useState(()=>Date.now()),[canReenter,setCanReenter]=useState(false);
  const mounted=useRef(false),flight=useRef(false),auth=useRef(access);
  useLayoutEffect(()=>{auth.current=access;},[access]);
  const controller=useRef<ReturnType<typeof createAgentSubmission<Child>>|undefined>(undefined);
  function reason(window:InvitedStartWindow|undefined,at:number){
    return invitedStartReason(true,window,at)||(!window?.contexts.some(c=>c.id===task.contextId&&acceptsInvitedSqlContext(c))?'本窗口未开放原任务的数据口径。':undefined);
  }
  useEffect(()=>{
    const ends=[access?.startsAt,access?.expiresAt,access?.sessionExpiresAt].map(v=>Date.parse(v??'')).filter(v=>v>Date.now()).sort((a,b)=>a-b);
    if(!ends.length)return;
    const timer=setTimeout(()=>setClock(Date.now()),Math.min(ends[0]-Date.now()+1,2147483647));return()=>clearTimeout(timer);
  },[access?.startsAt,access?.expiresAt,access?.sessionExpiresAt,clock]);
  const active=()=>mounted.current&&invitedTaskSelection(location.href)?.taskId===task.taskId;

  async function perform(action:'submit'|'read'|'retry'|'reenter',original:SqlClarificationSource){
    const c=controller.current;
    if(!c||!active()||flight.current)return;
    const mayWrite=()=>active()&&controller.current===c&&!reason(auth.current,Date.now())&&consent&&Boolean(answer.trim());
    if(action!=='read'&&!mayWrite())return;
    if(action==='reenter'&&(!pending||!missing||!canReenter))return;
    flight.current=true;setBusy(true);setError('');
    let missingRequest=false,keepForm=action==='reenter';
    try{
      let child:Child;
      if(action==='read'){
        try{child=await c.recover();}
        catch(e){missingRequest=(e as {status?:number}).status===404;throw e;}
      }else if(action==='submit'){
        const key=crypto.randomUUID();
        const {body,digest}=await answerFingerprint(key,original,answer,consent);
        if(!mayWrite())return;
        setMemoryOnly(!rememberAnswerFingerprint(tabStorage(),task.taskId,key,digest));
        child=await c.submit(body,key);
      }else{
        if(action==='reenter'){
          const key=c.snapshot().key;
          if(!key||key!==pending||new URL(location.href).searchParams.get('invited_clarify_request')!==key)return;
          await restoreClarificationAnswer(tabStorage(),c,key,original,answer,consent,mayWrite);
        }
        keepForm=false;
        child=await c.retry();
      }
      const key=c.snapshot().key;
      if(!active()||controller.current!==c||!key)return;
      const valid=()=>active()&&controller.current===c&&new URL(location.href).searchParams.get('invited_clarify_request')===key;
      const recorded=readAnswerFingerprint(tabStorage(),task.taskId,key);
      if(recorded&&recorded!==(await answerFingerprint(key,original,child.message,true)).digest)
        throw Error('原请求回执中的答复与本标签保存的指纹不一致。');
      const verified=await readClarifiedChild({request:path=>api(path)},child,original,key,valid,c.expectedBody());
      if(verified&&valid()){
        const href=clarifiedTaskLocation(location.href,child.id,key,task.taskId).href;
        setReceipt({history:verified,href});setMissing(false);setCanReenter(false);
        if(recorded)forgetAnswerFingerprint(tabStorage(),task.taskId,key);
      }
    }catch(cause){
      if(active()&&controller.current===c){
        setError((cause as Error).message);setMissing(missingRequest||keepForm);
        if(missingRequest){
          const key=c.snapshot().key;
          try{setCanReenter(Boolean(key&&readAnswerFingerprint(tabStorage(),task.taskId,key)));}
          catch{setCanReenter(false);}
        }
      }
    }finally{if(active()&&controller.current===c){flight.current=false;setBusy(false);}}
  }

  useLayoutEffect(()=>{
    mounted.current=true;
    const initialKey=new URL(location.href).searchParams.get('invited_clarify_request')??undefined;
    const c=createAgentSubmission<Child>({initialKey,api:<T,>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>{
      if(!active()||body!==undefined&&(reason(auth.current,Date.now())||
        options?.idempotencyKey!==new URL(location.href).searchParams.get('invited_clarify_request')))throw Error('当前窗口不允许提交后续任务。');
      return api<T>(path,body,options);
    },onPending:key=>{
      if(!key||!active())return;
      const url=pinInvitedClarificationReply(location.href,task.taskId,key);
      history.replaceState(null,'',url.href);setPending(key);
    }});
    controller.current=c;
    return()=>{mounted.current=false;c.close();controller.current=undefined;};
  },[api,task.taskId]);
  useEffect(()=>{
    let live=true;
    readSqlClarification({request:path=>api(path)},{taskId:task.taskId,contextId:task.contextId}).then(s=>{
      if(!live||!active())return;
      setSource(s);
      if(controller.current?.snapshot().key)void perform('read',s);
    },cause=>{if(live&&active())setError((cause as Error).message);});
    return()=>{live=false;};
  },[api,task.taskId,task.contextId]);
  const denied=reason(access,Math.max(clock,Date.now()));
  return <section className="invited-chat-demand" aria-label="开发需求澄清"><h3>开发需求澄清</h3>
    {source?<><p>{source.question}</p><small>本次澄清已保存，此次尝试尚未提交 Spark。</small>{source.depth>0&&<p>原需求：{source.originalRequest}</p>}</>:!error&&<p role="status">正在核对原任务的问题…</p>}
    {error&&<p role="alert">{error}</p>}
    {memoryOnly&&!receipt&&<p role="status">当前标签无法保存答复指纹。请留在此页核对原请求；刷新后仍可查询原回执。</p>}
    {receipt?<><InvitedAnswerHistory history={receipt.history}/><a className="button primary" href={receipt.href}>打开后续任务</a></>:
     pending?<><p>原答复请求 <code>{pending}</code></p>{source&&<button className="button" disabled={busy} onClick={()=>void perform('read',source)}>查询原答复请求</button>}
       {missing&&source&&!controller.current?.snapshot().canRetry&&(canReenter&&!denied?
         <AgentClarificationReply answer={answer} onChange={setAnswer} disabled={busy} submitLabel="核对并重发同一答复"
           background={{checked:consent,onChange:setConsent,required:true}} onReply={()=>void perform('reenter',source)}
           reason="服务端尚无原请求，请重新输入之前的答复。内容须与本标签保存的指纹一致，提交前将再次查询同一编号。"/>:
         <div><p role="status">{denied??'当前标签没有可验证的原答复指纹，只能查回执或查看原任务。'}</p>
           <a className="button" href={invitedEditorLocation(location.href,{taskId:task.taskId,requestId:task.requestId}).href}
             target="_blank" rel="noopener noreferrer">打开原任务编辑器</a></div>)}
       {missing&&source&&controller.current?.snapshot().canRetry&&!denied&&<button className="button" disabled={busy} onClick={()=>void perform('retry',source)}>重发同一答复</button>}</>:
     source&&denied?<p role="status">{denied}</p>:
     source&&<AgentClarificationReply answer={answer} onChange={setAnswer} disabled={busy}
       background={{checked:consent,onChange:setConsent,required:true}} onReply={()=>void perform('submit',source)}
       reason="答复会创建独立的后续任务。后台按当前窗口预算生成和验证 SQL，发布仍需审阅。"/>}
  </section>;
}

export default function InvitedTaskClarification(props:Props){
  const parentId=new URL(location.href).searchParams.get('invited_clarified_from');
  return <InvitedAnswerHistory history={props.task.clarification} parentId={parentId}>
    {props.task.taskStage==='REQUIREMENT_CLARIFICATION_REQUIRED'&&<Reply {...props}/>}
  </InvitedAnswerHistory>;
}
