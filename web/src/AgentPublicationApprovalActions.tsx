import React, {useEffect,useRef,useState} from "react";
import {publicationRequestReceiptPath} from "../../src/v2/publication-request.mjs";
import {checkedExactPublicationApproval,checkedExactPublicationReceipt} from "./agent-delivery-evidence-read";
import type {ExactPublicationSource} from "./agent-delivery-evidence-read";

type Approval = ReturnType<typeof checkedExactPublicationApproval>;
type ApprovalState = {phase:"LOADING"|"READY"|"SENDING"|"UNKNOWN"|"RELEASED"; approval?:Approval; message?:string};
type Props = {
  requestId:string;
  expected:ExactPublicationSource;
  window:{startsAt:string;expiresAt:string};
  disabled:boolean;
  confirmed:boolean;
  backgroundSupported?:boolean;
  approvalAndDispatchSupported?:boolean;
  api:<T>(path:string,body?:unknown,options?:{idempotencyKey?:string})=>Promise<T>;
  beforeWrite:()=>Promise<void>;
  onSaved:(approval:Approval)=>void;
  onReleased:(releaseId:string)=>void;
  onClose:()=>void;
};

export function AgentPublicationApprovalActions({requestId,expected,window,disabled,confirmed,backgroundSupported,approvalAndDispatchSupported,api,beforeWrite,onSaved,onReleased,onClose}:Props) {
  const [state,setState]=useState<ApprovalState>({phase:"LOADING"});
  const epoch=useRef(0), busy=useRef(false);
  const path=publicationRequestReceiptPath(expected.taskId,requestId);

  async function read(approval?:Approval) {
    const current=++epoch.current;
    setState({phase:"LOADING",approval});
    try {
      const value=await api<{protocol?:string}>(path);
      if (epoch.current!==current) return;
      if (value?.protocol==="shuduo-cloud-publication-receipt/v1") {
        const releaseId=checkedExactPublicationReceipt(value,expected,approval?.approvalId);
        setState({phase:"RELEASED"}); onReleased(releaseId);
      } else {
        const saved=checkedExactPublicationApproval(value,expected,window);
        if (approval && approval.approvalId!==saved.approvalId) throw Error("原批准编号发生变化。");
        setState({phase:"READY",approval:saved});
        onSaved(saved);
      }
    } catch (cause) {
      if (epoch.current!==current) return;
      if ((cause as {status?:number}).status===404 && !approval) setState({phase:"READY"});
      else setState({phase:"UNKNOWN",approval,message:"未能核对原请求。请重新读取回执。"});
    }
  }
  useEffect(()=>{void read();return()=>{epoch.current++;};},[path]);

  async function submit(approveAndDispatch=false) {
    const approval=state.approval;
    if (busy.current || disabled || state.phase!=="READY" || !approval&&!confirmed || approval?.background?.state==='QUEUED' ||
        approveAndDispatch && (approval || !approvalAndDispatchSupported)) return;
    busy.current=true;
    const current=++epoch.current;
    setState({phase:"SENDING",approval});
    try {
      await beforeWrite();
      if (epoch.current!==current) return;
      const value=await api<{protocol?:string}>(`/agent/tasks/${expected.taskId}/publication`,{
        sourceKind:"AGENT",sourceRunId:expected.runId,packageDigest:expected.packageDigest,verificationId:expected.verificationId,
        reviewDigest:expected.reviewDigest,attestations:{code:true,assertions:true,deliveryFiles:true,cloudScope:true},
        ...(approveAndDispatch?{approveAndDispatch:true}:approval?{approvalId:approval.approvalId,...(backgroundSupported?{dispatchInBackground:true}:{})}:{approvalOnly:true})
      },{idempotencyKey:requestId});
      if (epoch.current!==current) return;
      if ((approval || approveAndDispatch) && value?.protocol==="shuduo-cloud-publication-receipt/v1") {
        const releaseId=checkedExactPublicationReceipt(value,expected,approval?.approvalId);
        setState({phase:"RELEASED"}); onReleased(releaseId);
      } else {
        const saved=checkedExactPublicationApproval(value,expected,window);
        if(approval && (saved.approvalId!==approval.approvalId || !saved.background) || approveAndDispatch && !saved.background)
          throw Error("原后台发布请求尚未确认。");
        setState({phase:"READY",approval:saved});
        onSaved(saved);
      }
    } catch (cause) {
      if (epoch.current===current) setState({phase:"UNKNOWN",approval,message:`${(cause as Error).message} 请先核对原请求回执。`});
    } finally {busy.current=false;}
  }

  const approval=state.approval;
  const launchPending=approval?.background;
  return <>
    <p role={state.message?"alert":"status"}>{state.message??(state.phase==="LOADING"?"正在读取原请求回执…":
      state.phase==="SENDING"?(approval?"正在发起原批准的测试发布…":"正在保存确切批准…"):
      state.phase==="RELEASED"?"已确认原发布，正在读取批次…":
      launchPending?<>{launchPending.state==='QUEUED'?"已委托后台，等待发起测试发布。":"原后台事件是否送达尚未确认。"}<br/>事件编号 {launchPending.wakeId}</>:
      approval?<>批准已保存 · 尚未发起测试发布。<br/>批准编号 {approval.approvalId}</>:
      approvalAndDispatchSupported?"可在批准后委托后台发起两个测试批次，或仅保存批准。":"先保存此版本的批准，再单独发起两个测试批次。")}</p>
    <div className="agent-delivery-actions">
      {(state.phase==="UNKNOWN"||state.phase==="READY"&&launchPending)&&<button className="button" type="button" onClick={()=>void read(approval)}>核对原请求回执</button>}
      {approvalAndDispatchSupported && !approval && state.phase==="READY" &&
        <button className="button primary" type="button" disabled={disabled||!confirmed} onClick={()=>void submit(true)}>批准此版本并委托后台</button>}
      {state.phase!=="UNKNOWN"&&launchPending?.state!=='QUEUED'&&
        <button className={approvalAndDispatchSupported&&!approval?"button":"button primary"} type="button" disabled={disabled||state.phase!=="READY"||!approval&&!confirmed} onClick={()=>void submit()}>
          {launchPending?"重投原后台事件":approval?(backgroundSupported?"委托后台发起测试发布":"使用原批准发起测试发布"):"保存此版本的批准"}
        </button>}
      <button className="button" type="button" disabled={state.phase==="SENDING"} onClick={onClose}>关闭审阅</button>
    </div>
  </>;
}
