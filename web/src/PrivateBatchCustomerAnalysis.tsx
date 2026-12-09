import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {privateBatchCustomerCsv} from '../../src/v2/customer-analysis-csv.mjs';
import {readPrivateBatchCustomerAnalysis,readPrivateBatchCustomerCsv,type PrivateBatchCustomerAnalysis} from '../../src/v2/private-batch-customer-analysis-client.mjs';
import {readPrivateBatchSummary,type PrivateBatchSummary} from '../../src/v2/private-batch-report-client.mjs';
import type {PublishedReportBinding} from '../../src/v2/published-report-request.mjs';
import {CustomerAssetMetrics,CustomerPicker} from './CustomerAssetMetrics';
import {requestTextDownload} from './EvidenceDownload';

type Api=<T>(path:string)=>Promise<T>;
type Props={sequence:number;api:Api} & (
  {summary:PrivateBatchSummary;source?:never} | {summary?:never;source:PublishedReportBinding}
);
type Ready={status:'ready';analysis:PrivateBatchCustomerAnalysis};
type State={status:'idle'|'loading'|'error'}|Ready;

function CustomerView({report,sequence,api,onUnconfirmed}:{report:Ready;sequence:number;api:Api;onUnconfirmed:()=>void}){
  const {analysis}=report;
  const [selected,setSelected]=useState(analysis.customers[0].customerKey);
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState('');
  const pending=useRef<symbol|null>(null);
  useLayoutEffect(()=>()=>{pending.current=null;},[api,report]);
  const customer=analysis.customers.find(item=>item.customerKey===selected);
  if(!customer)return null;

  async function download(){
    if(pending.current)return;
    const ticket=Symbol();
    pending.current=ticket;
    setSaving(true);setNotice('');
    try {
      const file=await readPrivateBatchCustomerCsv({request:api},{source:analysis.source,customerKey:selected,analysisDigest:analysis.digest});
      if(pending.current!==ticket)return;
      const expected=privateBatchCustomerCsv(analysis,selected,analysis.digest);
      if(file.name!==expected.name || file.content!==expected.content)throw Error('导出文件与当前客户明细不一致');
      requestTextDownload(file.name,file.content,'text/csv; charset=utf-8');
      setNotice('已请求保存所选客户的 CSV，可在浏览器下载中查看。');
    } catch {
      if(pending.current===ticket)onUnconfirmed();
    } finally {
      if(pending.current===ticket){pending.current=null;setSaving(false);}
    }
  }
  return <>
    <header className="wealth-analysis-head">
      <div><h3>客户资产分析</h3><p>第 {sequence} 批 · 业务日期 {analysis.provenance.businessDate}</p></div>
      <CustomerPicker customers={analysis.customers} value={selected} onChange={key=>{
        pending.current=null;setSaving(false);setNotice('');setSelected(key);
      }}/>
      <button className="button" type="button" disabled={saving} onClick={()=>void download()}>
        {saving?'正在核对所选客户…':'导出所选客户 CSV'}</button>
    </header>
    {notice&&<p role="status">{notice}</p>}
    <CustomerAssetMetrics customer={customer} stockOnly={analysis.context.id.startsWith('stock-cash-')}/>
  </>;
}

export default function PrivateBatchCustomerAnalysis({api,source,summary,sequence}:Props){
  const [state,setState]=useState<State>({status:'idle'});
  const mounted=useRef(false),reading=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);
  async function load(){
    if(reading.current)return;
    reading.current=true;
    setState({status:'loading'});
    try {
      const client={request:api};
      const original=summary??await readPrivateBatchSummary(client,{source:source!});
      if(!mounted.current)return;
      const analysis=await readPrivateBatchCustomerAnalysis(client,original);
      if(mounted.current)setState({status:'ready',analysis});
    }catch{
      if(mounted.current)setState({status:'error'});
    }finally{
      reading.current=false;
    }
  }
  return <section className={state.status==='ready'?'wealth-customer-analysis':'ops-customer-analysis-action'}
    aria-label="原批次客户资产分析" aria-busy={state.status==='loading'}>
    {state.status==='ready'&&<CustomerView key={state.analysis.digest} report={state} sequence={sequence} api={api}
      onUnconfirmed={()=>setState({status:'error'})}/>}
    {state.status==='error'&&<p role="alert">原批次的客户资产明细暂时无法核对，请重新读取。</p>}
    <button className="button" type="button" disabled={state.status==='loading'} onClick={()=>void load()}>
      {state.status==='idle'?'查看客户资产分析':state.status==='loading'?'正在核对客户明细…':'重新核对客户明细'}</button>
  </section>;
}
