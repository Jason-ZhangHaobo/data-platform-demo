import {useEffect,useRef,useState} from 'react';
import {RefreshCw} from 'lucide-react';
import {readFundPublicationPagination,type FundPublicationPaginationTarget} from './fund-publication-pagination';
import type {Api} from './invited-batch-services';
import './invited-task-chat.css';

type Status=Awaited<ReturnType<typeof readFundPublicationPagination>>[number];
const labels:Record<Status,string>={
  COMPLETE:'分页通过 · 应用已撤销',
  PENDING:'待核对同一应用的签名调用、分页或撤销',
  UNCONFIRMED:'分页记录暂未确认',
};

export function FundPublicationPagination({api,target,disabled}:{api:Api;target:FundPublicationPaginationTarget;disabled:boolean}) {
  const [results,setResults]=useState<Status[]>();
  const [error,setError]=useState(''),[reading,setReading]=useState(false);
  const active=useRef(false),flight=useRef(false);
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  async function check(){
    if(disabled||flight.current)return;
    flight.current=true;setReading(true);setError('');setResults(undefined);
    try{
      const verified=await readFundPublicationPagination(api,target);
      if(active.current)setResults(verified);
    }catch(cause){if(active.current)setError((cause as Error).message);}
    finally{flight.current=false;if(active.current)setReading(false);}
  }
  return <div>
    <button className="button" type="button" disabled={disabled||reading} onClick={()=>void check()}>
      <RefreshCw size={14}/>{reading?'正在核对两批…':'核对两批分页'}</button>
    {error&&<p role="alert">{error}</p>}
    {results&&<ol className="invited-consumption-overview" aria-label="两批基金消费核对结果" aria-live="polite">
      {results.map((status,index)=><li data-status={status} key={target.batchIds[index]}>
        <span>第 {index+1} 批</span><strong>{labels[status]}</strong>
      </li>)}
    </ol>}
  </div>;
}
