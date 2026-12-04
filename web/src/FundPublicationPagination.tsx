import {useEffect,useRef,useState} from 'react';
import {RefreshCw} from 'lucide-react';
import {publicationHistoryDownloadPath} from '../../src/v2/publication-request.mjs';
import {fundPublicationPairStatus} from '../../src/v2/publication-consumption-check.mjs';
import {checkedAgentPublication} from './agent-delivery-evidence-read';
import {invitedPublicationMonitor} from './invited-publication-monitor';
import type {Api} from './invited-batch-services';
import './invited-task-chat.css';

type Target={taskId:string;releaseId:string;revisionId:string;revisionHash:string;sourceRunId:string;packageId:string;packageDigest:string;verificationId:string;
  reviewDigest:string;businessDate:string;batchIds:readonly [string,string]};
type Status=ReturnType<typeof fundPublicationPairStatus>[number];
const labels:Record<Status,string>={
  COMPLETE:'分页通过 · 应用已撤销',
  PENDING:'待核对同一应用的签名调用、分页或撤销',
  UNCONFIRMED:'分页记录暂未确认',
};

export async function readFundPublicationPagination(api:Api,target:Target) {
  const {taskId,releaseId,revisionId,revisionHash,sourceRunId,packageId,packageDigest,verificationId,reviewDigest,businessDate,batchIds}=target;
  const selector={sourceKind:'AGENT' as const,sourceRunId,packageDigest,verificationId};
  const raw=await api<unknown>(publicationHistoryDownloadPath(taskId,{...selector,releaseId}));
  const history=checkedAgentPublication(raw,{taskId,scope:'PRIVATE_CLOUD_TEST',selector,releaseId,requireRelease:true});
  const {pair,complete}=invitedPublicationMonitor(history);
  if(history.readMode!=='SAVED_HISTORY'||!complete||history.release?.sourceRevisionId!==revisionId||
     history.release.sourceCodeHash!==revisionHash||history.release.packageId!==packageId||
     history.release.reviewDigest!==reviewDigest||history.release.fundBusinessDate!==businessDate||
     pair?.firstBatchId!==batchIds[0]||pair.secondBatchId!==batchIds[1]||
     !history.runs.every(run=>run.finishedAt))
    throw Error('基金分页回执与原发布版本或两批监控记录未能对应。');
  const {consumption,agentConsumption}=raw as {consumption?:unknown;agentConsumption?:unknown};
  return fundPublicationPairStatus(consumption,agentConsumption,[...history.runs].sort((a,b)=>a.sequence-b.sequence));
}

export function FundPublicationPagination({api,target,disabled}:{api:Api;target:Target;disabled:boolean}) {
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
