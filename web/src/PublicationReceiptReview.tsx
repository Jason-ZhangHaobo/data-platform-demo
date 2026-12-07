import {useEffect, useRef, useState} from "react";
import {readPublicationReceipt, type ReceiptTarget} from "./publication-receipt-review";
import type {PublicationHistoryEvidence} from "../../src/v2/publication-history-evidence.mjs";
import "./invited-task-chat.css";

const monitoring = {
  MATCHED:"原两批监控已核对",
  NEEDS_ATTENTION:"原发布有失败或未解除告警",
  UNCONFIRMED:"原两批监控尚未确认",
};
const batchStatuses: Record<string, string> = {
  SCHEDULED:"等待调度", QUEUED:"已排队", RUNNING:"运行中", SUCCEEDED:"成功", FAILED:"失败", CANCELLED:"已取消",
};
const consumptionStatuses = {
  READ:"已读取原接口调用",
  UNAVAILABLE:"接口调用待核对",
  TRUNCATED:"接口调用仅部分读取",
};

export default function PublicationReceiptReview({api,target}: {
  api:<T>(path:string)=>Promise<T>;
  target:ReceiptTarget;
}) {
  const [evidence,setEvidence] = useState<PublicationHistoryEvidence>();
  const [notice,setNotice] = useState("");
  const [reading,setReading] = useState(false);
  const active = useRef(false), inFlight = useRef(false);
  useEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;};
  },[]);
  async function review(){
    if(inFlight.current)return;
    inFlight.current=true;
    setReading(true);
    setEvidence(undefined);
    setNotice("");
    try {
      const result = await readPublicationReceipt(api,target);
      if(active.current)setEvidence(result);
    } catch {
      if(active.current)setNotice("原回执暂未确认。请重新读取同一发布。");
    } finally {
      inFlight.current=false;
      if(active.current)setReading(false);
    }
  }
  return <section className="invited-receipt-review" aria-label="原两批回执核对">
    <button type="button" className="button" disabled={reading} onClick={()=>void review()}>
      {reading?"正在核对原两批回执…":"在页面核对原两批回执"}
    </button>
    {notice&&<p role="alert">{notice}</p>}
    {evidence&&<>
      <p role="status">{monitoring[evidence.monitoring]}{evidence.openAlerts>0&&` · 未解除告警 ${evidence.openAlerts} 条`}</p>
      <ol className="invited-consumption-overview" aria-label="回执中的原批次">
        {evidence.batches.map(batch=>{
          const batchConsumption=evidence.consumption?.batches.find(item=>item.sequence===batch.sequence);
          return <li key={batch.sequence}>
            <span>第 {batch.sequence} 批</span>
            <strong>{batchStatuses[batch.status]} · {batch.schedulerTriggered?"调度已触发":"调度尚未触发"}</strong>
            {batchConsumption&&<span>{consumptionStatuses[batchConsumption.status]}{batchConsumption.status==="READ"&&
              batchConsumption.services.map(service=>` · ${service.type} ${service.observedCalls} 条`).join("")}</span>}
          </li>;
        })}
      </ol>
    </>}
  </section>;
}
