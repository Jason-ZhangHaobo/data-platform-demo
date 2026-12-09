import {useEffect,useRef,useState} from 'react';
import {readPrivateBatchCustomerAnalysis,type PrivateBatchCustomerAnalysis} from '../../src/v2/private-batch-customer-analysis-client.mjs';
import {readPrivateBatchSummary,type PrivateBatchSummary} from '../../src/v2/private-batch-report-client.mjs';
import type {PublishedReportBinding} from '../../src/v2/published-report-request.mjs';
import {CustomerAssetMetrics,CustomerPicker} from './CustomerAssetMetrics';

type Props={sequence:number;api:<T>(path:string)=>Promise<T>} & (
  {summary:PrivateBatchSummary;source?:never} | {summary?:never;source:PublishedReportBinding}
);
type State={status:'idle'|'loading'|'error'}|{status:'ready';analysis:PrivateBatchCustomerAnalysis};

function CustomerView({analysis,sequence}:{analysis:PrivateBatchCustomerAnalysis;sequence:number}){
  const [selected,setSelected]=useState(analysis.customers[0].customerKey);
  const customer=analysis.customers.find(item=>item.customerKey===selected);
  if(!customer)return null;
  return <>
    <header className="wealth-analysis-head">
      <div><h3>客户资产分析</h3><p>第 {sequence} 批 · 业务日期 {analysis.provenance.businessDate}</p></div>
      <CustomerPicker customers={analysis.customers} value={selected} onChange={setSelected}/>
    </header>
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
    {state.status==='ready'&&<CustomerView analysis={state.analysis} sequence={sequence}/>}
    {state.status==='error'&&<p role="alert">原批次的客户资产明细暂时无法核对，请重新读取。</p>}
    <button className="button" type="button" disabled={state.status==='loading'} onClick={()=>void load()}>
      {state.status==='idle'?'查看客户资产分析':state.status==='loading'?'正在核对客户明细…':'重新核对客户明细'}</button>
  </section>;
}
