import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {PublicationVersionDetails} from './AgentPublicationReview';
import {InvitedPublicationBasis} from './InvitedPublicationBasis';
import type {CloudPublicationPreflight,Workflow} from './agent-workflow-read';

const sections=[['code','加工 SQL'],['assertions','断言与演练'],['deliveryFiles','调度与部署文件'],['cloudScope','两批测试范围']];
type Props={workflow:Workflow;read:()=>Promise<CloudPublicationPreflight>;onVerified:(digest:string)=>void};

export default function InvitedPublicationPreview({workflow,read,onVerified}:Props){
  const [basis,setBasis]=useState<CloudPublicationPreflight>();
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const epoch=useRef(0),working=useRef(false),trigger=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>()=>{epoch.current++;working.current=false;},[]);

  async function open(){
    if(working.current)return;
    const ticket=++epoch.current;
    working.current=true;setLoading(true);setError('');
    try{
      const current=await read();
      if(ticket!==epoch.current)return;
      onVerified(current.reviewDigest);setBasis(current);
    }catch(cause){
      if(ticket!==epoch.current)return;
      const status=(cause as {status?:number})?.status;
      setError(status===401?'会话已到期，请登录后重新预览。':status===403?'当前账号或窗口无权读取此包的发布依据。':
        status===503?'发布预检服务暂不可用。仍可查看上方已保存的交付文件。':'此包的发布依据尚未核对，请重新读取。');
    }finally{
      if(ticket===epoch.current){working.current=false;setLoading(false);}
    }
  }
  if(!basis)return <div className="invited-preview-entry">
    <button className="button" ref={trigger} type="button" disabled={loading} onClick={()=>void open()}>预览发布依据</button>
    {loading&&<p role="status">正在核对交付包与演练记录…</p>}{error&&<p role="alert">{error}</p>}
  </div>;
  return <PublicationPreviewContents workflow={workflow} basis={basis} onClose={()=>{
    setBasis(undefined);requestAnimationFrame(()=>trigger.current?.focus());
  }}/>;
}

export function PublicationPreviewContents({workflow,basis,onClose}:{workflow:Workflow;basis:CloudPublicationPreflight;onClose:()=>void}){
  const [section,setSection]=useState('');
  const heading=useRef<HTMLHeadingElement>(null),selectedButton=useRef<HTMLButtonElement|null>(null);
  useEffect(()=>{heading.current?.focus();},[]);
  return <section className="agent-review-form invited-readonly-preview" aria-label="发布依据预览">
    <h4 ref={heading} tabIndex={-1}>发布依据预览</h4>
    <PublicationVersionDetails cloud packageDigest={workflow.package!.digest} revisionId={workflow.report.revisionId}
      runId={workflow.report.runId} verificationId={workflow.verification!.id} preflight={basis}/>
    <div role="group" aria-label="发布依据" className="agent-delivery-actions">
      {sections.map(([key,label])=><button type="button" className="button" key={key} aria-expanded={section===key}
        onClick={event=>{selectedButton.current=event.currentTarget;setSection(section===key?'':key);}}>{label}</button>)}
    </div>
    {section&&<InvitedPublicationBasis section={section} workflow={workflow} preflight={basis} preview
      onClose={()=>{setSection('');selectedButton.current?.focus();}}/>}
    <button type="button" className="button" onClick={onClose}>关闭预览</button>
  </section>;
}
