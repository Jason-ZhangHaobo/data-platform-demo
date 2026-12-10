import {useEffect,useRef,useState} from 'react';
import {reportEvidenceDigest} from '../../src/v2/report-provenance-client.mjs';
import {inspectInvitedPagesGrant,savedPagesFingerprint,type Api,type PagesGrantSelection,type Scope,type Source} from './invited-batch-services';

type Receipt=NonNullable<Awaited<ReturnType<typeof inspectInvitedPagesGrant>>>;
type Status={key:string;revision:number;api:Api} & ({receipt:Receipt}|{missing:true;fingerprint?:string}|{error:string});
export function InvitedPagesGrantRecovery({api,requestId,selection,scope,source,batchId,assertOpen,canAct,onRevoke,onRetry}:{
  api:Api;requestId:string;selection?:PagesGrantSelection;scope?:Scope;source:Source;batchId:string;assertOpen:()=>void;
  canAct:boolean;onRevoke:(id:string)=>void;onRetry:(fingerprint:string)=>void;
}){
  const [revision,setRevision]=useState(0),[result,setResult]=useState<Status>(),[consent,setConsent]=useState(false);
  const guard=useRef(assertOpen);guard.current=assertOpen;
  const key=selection?JSON.stringify(selection):'';
  useEffect(()=>{
    if(!key||!scope)return;
    const binding:PagesGrantSelection=JSON.parse(key);
    let active=true;
    async function read(){
      const receipt=await inspectInvitedPagesGrant(api,binding,scope!,source,batchId,()=>{
        if(!active)throw Error('已离开原签发请求');guard.current();
      });
      const fingerprint=!receipt?await reportEvidenceDigest(binding):undefined;
      const identity={key,revision,api};
      if(active)setResult(receipt?{...identity,receipt}:{...identity,missing:true,
        fingerprint:fingerprint===savedPagesFingerprint(requestId)?fingerprint:undefined});
    }
    void read().catch(cause=>{
      if(!active)return;
      const status=(cause as {status?:number})?.status;
      const error=status===401||status===403?'当前身份或窗口无法读取原签发回执。':'签发回执与本批范围暂时无法核对，请重新查询。';
      setResult({key,revision,api,error});
    });
    return()=>{active=false;};
  },[key,api,revision,scope,source,batchId,requestId]);
  const current=result?.key===key&&result.revision===revision&&result.api===api?result:undefined;
  const originalBatch=new URL(location.href);originalBatch.searchParams.delete('invited_pages_grant');
  return <section className="invited-revoke" aria-label="原分页签发回执">
    <h5>原分页签发请求</h5><p><code>{requestId}</code></p>
    {!key?<p>需要原账号、原批次及有效消费窗口才能核对。</p>:!current?<p role="status">正在核对原签发请求…</p>:
      'error' in current?<p role="alert">{current.error}</p>:'receipt' in current?<>
        <p>{current.receipt.status==='ACTIVE'?'原分页测试应用仍有效。':current.receipt.status==='REVOKED'?'原分页测试应用已撤销。':'原分页测试应用已到期。'}
          请从本批已保存的调用核对分页结果。</p>
        {current.receipt.status==='ACTIVE'&&canAct&&<button type="button" className="button" onClick={()=>onRevoke(current.receipt.applicationId)}>撤销原分页测试应用</button>}
      </>:<>
        <p>尚未找到此编号的签发回执，已核对本批没有测试应用。</p>
        {current.fingerprint&&canAct?<>
          <label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)}/>同意沿原签发编号完成本批分页核验并撤销授权</label>
          <button type="button" className="button" disabled={!consent} onClick={()=>{
            if(consent&&current.fingerprint){setConsent(false);onRetry(current.fingerprint);}
          }}>按原编号重新验证</button>
        </>:<p>本标签未保存可核对的原签发依据。</p>}
      </>}
    {current&&<button type="button" className="button" onClick={()=>{setConsent(false);setRevision(n=>n+1);}}>重新查询原签发回执</button>}
    {(!key||current&&'missing' in current&&!current.fingerprint)&&<a className="button" href={originalBatch.href}>返回原批次记录</a>}
  </section>;
}
