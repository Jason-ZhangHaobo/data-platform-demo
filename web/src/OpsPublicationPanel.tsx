import {lazy, Suspense, useEffect, useRef, useState} from "react";
import {Download} from "lucide-react";
import {opsPublicationTarget, publicationBatchReportHref, publicationHistoryExportHref, publicationMonitorHref, readOpsBatchLineage, readOpsPublication, shouldObserveOpsPublication} from "./ops-publication";
import {createPublicationReader, observePublication} from "./publication-read";
const OpsBatchReportPanel = lazy(async () => ({default:(await import("./OpsBatchReportPanel")).OpsBatchReportPanel}));
const SqlColumnLineagePanel = lazy(async () => ({default:(await import("./SqlColumnLineagePanel")).SqlColumnLineagePanel}));

type Api = <T>(path: string) => Promise<T>;
type Evidence = Awaited<ReturnType<typeof readOpsPublication>>;
const statuses: Record<string,string> = {
  WAITING_SCHEDULER:"等待调度", RUNNING_CLOUD_TEST:"运行中", ACTIVE_CLOUD_TEST:"已开始执行",
  COMPLETED_CLOUD_TEST:"已结算", SCHEDULED:"等待调度", RUNNING:"运行中", SUCCEEDED:"成功",
  FAILED:"失败", VALIDATION_FAILED:"校验失败", CANCELLED:"已停止", PENDING:"等待运行",
  OBSERVING:"观察中", HEALTHY:"健康", CRITICAL:"有告警", RECOVERED_WITH_FAILURE:"有失败记录", STOPPED:"已停止",
};
const label = (value?: string) => (value && statuses[value]) || "状态待确认";

export function OpsPublicationPanel({api, agent = false}: {api: Api; agent?:boolean}) {
  const location = window.location.href;
  const target = opsPublicationTarget(location,agent);
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([location, revision]);
  const [response, setResponse] = useState<{key:string; evidence?:Evidence}>();
  const [selected,setSelected]=useState<{key:string;id:string}>();
  const [lineage,setLineage]=useState<{selection:NonNullable<typeof selected>;value?:Awaited<ReturnType<typeof readOpsBatchLineage>>;failed?:true}>();
  const lineageRequest=useRef<NonNullable<typeof selected>|undefined>(undefined);
  const current = response?.key === key ? response : undefined;
  const request = useRef(api);
  request.current = api;
  const reader = useRef<ReturnType<typeof createPublicationReader<Evidence>> | undefined>(undefined);
  useEffect(() => {
    if (!target) return;
    const publicationReader = createPublicationReader({
      read: () => readOpsPublication(request.current, target),
      onValue: evidence => setResponse({key, evidence}),
      onError: () => setResponse({key}),
    });
    reader.current = publicationReader;
    void publicationReader.refresh();
    return () => { publicationReader.close(); reader.current = undefined; };
  }, [key]);
  const evidence = current?.evidence;
  const observe = shouldObserveOpsPublication(evidence);
  useEffect(() => {
    if (observe) return observePublication(() => reader.current?.refresh());
  }, [key, observe]);
  if (target === undefined) return null;
  const publication = target && evidence?.source ? {...target,source:evidence.source} : undefined;
  const downloadHref = publication && publicationHistoryExportHref(publication);
  const activeSelection=selected?.key===key?selected:undefined;
  const activeLineage=lineage?.selection===activeSelection?lineage:undefined;
  const report = evidence?.batches.find(batch => batch.id === target?.reportBatchId);
  const viewLineage=(id:string)=>{
    if(!publication)return;
    const selection={key,id};
    lineageRequest.current=selection;
    setSelected(selection);
    void readOpsBatchLineage(request.current,publication,id).then(
      value=>{if(lineageRequest.current===selection)setLineage({selection,value});},
      ()=>{if(lineageRequest.current===selection)setLineage({selection,failed:true});},
    );
  };
  return <section id={agent?"agent-publication-history":"ops-exact-publication"} className="ops-live-evaluation-v2" aria-labelledby="ops-exact-publication-title">
    <header>
      <div><h3 id="ops-exact-publication-title">{agent?"原任务的发布证据":"原发布批次"}</h3><p>私有测试记录 · 只读核对同一发布与代码版本</p></div>
      {target && <button className="button" disabled={!current} onClick={() => setRevision(value => value + 1)}>重新读取批次</button>}
    </header>
    {target === null ? <p role="alert">发布定位信息不完整，请从原任务的发布记录打开。</p>
      : !current ? <p role="status">正在核对原发布与两个批次…</p>
      : !evidence ? <p role="alert">原发布记录暂未确认，请核对当前账号和发布来源后重新读取。</p>
      : <>
        <div className="ops-live-table-v2">
          <table aria-label="确切发布批次">
            <caption>发布 {target.releaseId} · 代码版本 {target.revisionId}</caption>
            <thead><tr><th scope="col">原批次编号</th><th scope="col">保存状态</th><th scope="col">调度状态</th>{evidence.failureSettlement && <th scope="col">Worker 回执</th>}<th scope="col">接口</th><th scope="col">报表</th></tr></thead>
            <tbody>{evidence.batches.map(batch => <tr key={batch.id}>
              <th scope="row">第 {batch.sequence} 批 <small>{batch.id}</small></th>
              <td>{batch.pendingLabel ?? label(batch.status)}</td><td>{batch.schedulerTriggered ? "已触发" : "未触发"}</td>
              {evidence.failureSettlement && <td>{batch.workerResult==="CONFIRMED"?"原回执已确认":batch.workerResult==="PENDING"?"待核对":"—"}</td>}
              <td>{batch.serviceHref ? <a href={batch.serviceHref}>查看第 {batch.sequence} 批接口</a> : "—"}</td>
              <td>{batch.reportSource && publication ? <a href={publicationBatchReportHref(publication, batch.reportSource.batchId)}>查看第 {batch.sequence} 批报表</a> : "—"}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {publication&&<div className="agent-delivery-actions">
          {evidence.batches.map(({id,status,sequence})=>status==="SUCCEEDED"&&id&&
            <button type="button" className="button" key={id} aria-pressed={activeSelection?.id===id} onClick={()=>viewLineage(id)}>
              查看第 {sequence} 批字段来源
            </button>)}
        </div>}
        {activeSelection&&<section className="ops-batch-lineage-v2" aria-label="所选批次字段来源">
          {!activeLineage ?
            <p role="status">正在核对所选批次的字段来源…</p> :
           activeLineage.failed ? <p role="alert">原批次的字段来源暂未确认。可重新读取。</p> :
           activeLineage.value ? <Suspense fallback={<p role="status">正在加载字段来源…</p>}>
             <SqlColumnLineagePanel items={[activeLineage.value]}/>
           </Suspense> : <p role="status">此批尚未保存字段来源。</p>}
        </section>}
        <p>发布 {label(evidence.status)} · 监控 {evidence.monitoringVerified===false?"原记录待核对":label(evidence.health)}</p>
        {evidence.monitoringVerified&&<p role="status">两个原批次的调度与监控记录已核对。</p>}
        {evidence.failureSettlement && <p role="status">{evidence.failureSettlement==="CONFIRMED"
          ? "原发布失败已确认，两个批次的回执均已核对。" : "原发布失败仍待核对，原批次及预留保留。"}</p>}
        <div className="agent-delivery-actions">
          {downloadHref && <a className="button" href={downloadHref} download><Download size={14}/>下载原两批回执</a>}
          {evidence.source && <a className="button" href={publicationMonitorHref({...target,source:evidence.source},!agent)}>{agent?"返回运维查看原批次":"查看原任务的发布证据"}</a>}
          {agent && <a className="button" href={"/v2/?module=agent-center&task="+target.taskId}>打开当前任务</a>}
        </div>
        {report?.reportSource && report.sequence !== undefined &&
          <Suspense fallback={<p role="status">正在加载批次报表…</p>}><OpsBatchReportPanel key={report.id} api={api} source={report.reportSource} sequence={report.sequence} serviceHref={report.serviceHref} /></Suspense>}
        {report && !report.reportSource && <p role="status">整次发布及两个批次通过核验后可读取此报表。</p>}
      </>}
  </section>;
}
