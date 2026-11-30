import { useEffect, useRef, useState } from 'react';
import { Download, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import { AuthDialog } from './AuthDialog';
import type { AuthSession } from './AuthDialog';
import { exportMemberSecurityCsv } from '../../src/v2/security-export-client.mjs';
import { requestTextDownload } from './EvidenceDownload';
import './member-security.css';

type Api = <T>(path: string, body?: unknown) => Promise<T>;
type Scope = {actorId:string; assetId:string; expiresAt:string};
type Preview = {actor:{id:string}; assetId:string; auditId:string; columns:string[]; maskedFields:string[];
  rows:Record<string,string|number|null>[]; rowCount:number};
const labels:Record<string,string>={position_id:'持仓编号',client_id:'客户编号',security_code:'证券代码',
  asset_class:'资产类别',market_value:'持仓市值',trade_date:'交易日'};

export function MemberSecurityWorkbench({api}:{api:Api}) {
  const [session,setSession]=useState<AuthSession>();
  const [scope,setScope]=useState<Scope>();
  const [preview,setPreview]=useState<Preview>();
  const [login,setLogin]=useState(false);
  const [busy,setBusy]=useState('loading');
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const epoch=useRef(0);
  const refresh=async()=>{
    const ticket=++epoch.current;
    setError('');setNotice('');setBusy('loading');setScope(undefined);setPreview(undefined);
    try{
      const identity=await api<AuthSession>('/auth/session');
      if(ticket!==epoch.current)return;
      setSession(identity);
      if (!identity.authenticated) return;
      const current=await api<Scope>('/security/member/scope');
      if(ticket===epoch.current&&current.actorId===identity.user?.id)setScope(current);
    }catch(cause){
      if(ticket===epoch.current)setError((cause as Error).message);
    }finally{
      if(ticket===epoch.current)setBusy('');
    }
  };
  useEffect(()=>{void refresh();return()=>{epoch.current++;};},[]);

  const run=async(mode:'query'|'export')=>{
    if(!scope||busy)return;
    if(mode==='export'&&!preview)return;
    const ticket=++epoch.current;
    setError('');setNotice('');setBusy(mode);
    if(mode==='query')setPreview(undefined);
    try {
      if(mode==='query'){
        const result=await api<Preview>('/security/member/query',{});
        if(result.actor.id!==scope.actorId||result.assetId!==scope.assetId)
          throw Error('查询回执与受邀会话不一致。');
        if(ticket===epoch.current)setPreview(result);
      }else if(preview){
        const result=await exportMemberSecurityCsv({request:(path,options)=>api(path,options.body)},
          {...scope,previewAuditId:preview.auditId});
        if(ticket!==epoch.current)return;
        requestTextDownload(result.fileName,result.csv,'text/csv;charset=utf-8');
        setNotice('已请求浏览器保存 CSV，导出审计 '+result.auditId.slice(0,8)+'。');
      }
    } catch(cause){
      if(ticket!==epoch.current)return;
      setError((cause as Error).message);setPreview(undefined);
      if((cause as {status?:number})?.status===401){setSession({authenticated:false});setScope(undefined);}
    } finally {if(ticket===epoch.current)setBusy('');}
  };
  const logout=async()=>{
    const ticket=++epoch.current;
    setScope(undefined);setPreview(undefined);setNotice('');setError('');setBusy('logout');
    try { await api('/auth/logout',{}); if(ticket===epoch.current)setSession({authenticated:false}); }
    catch(cause){if(ticket===epoch.current)setError((cause as Error).message);}
    finally {if(ticket===epoch.current)setBusy('');}
  };

  return <main className="member-security-page">
    <header><div><ShieldCheck size={22}/><strong>数舵 · 受邀数据</strong></div>
      {session?.authenticated
        ? <button className="button" type="button" onClick={()=>void logout()}><LogOut size={15}/>退出 {session.user?.displayName}</button>
        : <button className="button" type="button" disabled={busy==='loading'} onClick={()=>setLogin(true)}><LogIn size={15}/>受邀用户登录</button>}
    </header>
    <section className="member-security-card" aria-label="受邀数据查询">
      <h1>客户持仓</h1>
      {busy==='loading' ? <p role="status">正在核对会话…</p> : scope ? <>
        <p>当前账号可查看分配的虚构客户持仓。登录会话和授权范围均须有效。</p>
        <div className="member-security-controls">
          <button className="button primary" type="button" disabled={!!busy} onClick={()=>void run('query')}>查询可见持仓</button>
          {preview&&<button className="button" type="button" disabled={!!busy} onClick={()=>void run('export')}><Download size={15}/>导出可见 CSV</button>}
        </div>
        {preview&&<>
          <p>{preview.rowCount} 行 · {preview.maskedFields.length} 个脱敏字段 · 查询审计 {preview.auditId.slice(0,8)}</p>
          <div className="security-table-v2"><table>
            <thead><tr>{preview.columns.map(column=><th key={column}>{labels[column]??column}</th>)}</tr></thead>
            <tbody>{preview.rows.map((row,i)=><tr key={i}>{preview.columns.map(column=>
              <td key={column} data-label={labels[column]??column}>{row[column]??'—'}</td>)}</tr>)}</tbody>
          </table></div>
        </>}
      </> : !session?.authenticated ? <p>登录后查看分配的持仓。</p> : !error ? <p>此账号暂无可用的数据范围。</p> : null}
      {error&&<p role="alert">{error}</p>}
      {notice&&<p role="status">{notice}</p>}
    </section>
    {login&&<AuthDialog api={api} readOnly allowRedeem={false} onClose={()=>setLogin(false)}
      onAuthenticated={()=>{setLogin(false);void refresh();}}/>}
  </main>;
}
