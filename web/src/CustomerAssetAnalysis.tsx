import {useEffect,useRef,useState} from 'react';
import {customerAnalysisCsv,customerAnalysisSourceLabel} from './customer-analysis-csv';
import {requestTextDownload} from './EvidenceDownload';
import {readCustomerAssetAnalysis, type CustomerAssetAnalysis as Analysis} from '../../src/v2/customer-asset-analysis-client.mjs';
import type {PublishedReportBinding} from '../../src/v2/published-report-request.mjs';
import {CustomerAssetMetrics,CustomerPicker} from './CustomerAssetMetrics';

type Input={requestId:string;source?:PublishedReportBinding;reportId:string;reportRunId:string;versionId:string;resultHash:string;reportSnapshotId?:string};
type Api=<T>(path:string)=>Promise<T>;

function AnalysisView({analysis,title,refresh,verify,fail}:{analysis:Analysis;title:string;refresh:()=>void;verify:()=>Promise<Analysis>;fail:(message:string)=>void}){
  const attempt=useRef(0);
  useEffect(()=>()=>{attempt.current++;},[]);
  const [saving,setSaving]=useState(false),[notice,setNotice]=useState('');
  const [customerKey,setCustomerKey]=useState(analysis.customers[0]?.customerKey??'');
  const customer=analysis.customers.find(item=>item.customerKey===customerKey);
  if(!customer)return <p role="status">当前顾问范围内没有可展示的客户。</p>;
  async function download(){
    const ticket=++attempt.current;
    setSaving(true);setNotice('');
    try{
      const verified=await verify();
      if(ticket!==attempt.current)return;
      const file=customerAnalysisCsv(verified,customerKey,analysis.digest);
      requestTextDownload(file.name,file.content,'text/csv; charset=utf-8');
      setNotice('已请求保存所选客户的 CSV，可在浏览器下载中查看。');
    }catch(error){if(ticket===attempt.current)fail((error as Error).message);}
    finally{if(ticket===attempt.current)setSaving(false);}
  }
  return <>
    <header className="wealth-analysis-head">
      <div><h3>{title}</h3><p>{analysis.source.businessDate} · 第 {analysis.source.sequence} 批 · {customerAnalysisSourceLabel(analysis.source)}</p></div>
      <CustomerPicker customers={analysis.customers} value={customerKey} onChange={key=>{
        attempt.current++;setSaving(false);setNotice('');setCustomerKey(key);
      }}/>
      <button type="button" className="button" disabled={saving} onClick={()=>void download()}>{saving?'正在核对原报表…':'导出所选客户 CSV'}</button>
    </header>
    {notice&&<p role="status">{notice}</p>}
    <CustomerAssetMetrics customer={customer}/>
    <details className="wealth-origins"><summary>查看原批次与计算口径</summary><dl>
      <div><dt>顾问</dt><dd>{analysis.source.advisorId}</dd></div>
      <div><dt>数据源</dt><dd>{customerAnalysisSourceLabel(analysis.source)}</dd></div>
      <div><dt>原同步运行</dt><dd><code>{analysis.source.syncRunId}</code></dd></div>
      {'targetTable' in analysis.source&&<div><dt>原目标表</dt><dd><code>{analysis.source.targetTable}</code></dd></div>}
      <div><dt>持仓快照摘要</dt><dd><code>{analysis.source.landingSnapshotHash}</code></dd></div>
      <div><dt>发布批次</dt><dd><code>{analysis.source.batchId}</code></dd></div>
      <div><dt>报表运行</dt><dd><code>{analysis.report.runId}</code></dd></div>
    </dl><button className="button" type="button" onClick={refresh}>重新核对原报表</button></details>
  </>;
}

export default function CustomerAssetAnalysis({api,selection,title="客户资产分析"}:{api:Api;selection:Input;title?:string}){
  const [read,setRead]=useState<{key:string;value?:Analysis;error?:string}>(),[refresh,setRefresh]=useState(0);
  const key=JSON.stringify(selection);
  useEffect(()=>{
    let active=true;
    setRead(undefined);
    readCustomerAssetAnalysis({request:path=>api(path)},JSON.parse(key) as Input).then(
      value=>{if(active)setRead({key,value});},
      cause=>{if(active)setRead({key,error:(cause as Error).message});}
    );
    return()=>{active=false;};
  },[key,api,refresh]);
  const value=read?.key===key?read:undefined;
  return <section className="wealth-customer-analysis" aria-label="客户持仓与分布">
    {value?.value?<AnalysisView key={value.value.digest} analysis={value.value} title={title}
      verify={()=>readCustomerAssetAnalysis({request:path=>api(path)},selection)}
      fail={error=>setRead({key,error})} refresh={()=>{setRead(undefined);setRefresh(n=>n+1);}}/>:
      value?.error?<div role="alert"><p>{value.error}</p><button type="button" className="button" onClick={()=>{setRead(undefined);setRefresh(n=>n+1);}}>重新核对原报表</button></div>:
      <p role="status">正在核对客户资产与原持仓快照…</p>}
  </section>;
}
