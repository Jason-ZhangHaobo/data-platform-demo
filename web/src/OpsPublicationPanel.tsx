import {lazy, Suspense, useEffect, useRef, useState} from "react";
import {Download} from "lucide-react";
import {opsPublicationTarget, originalTaskFromIncompletePublicationHref, publicationBatchReportHref, publicationHistoryExportHref, publicationMonitorHref, readOpsBatchLineage, readOpsPublication, shouldObserveOpsPublication, type PublicationReadAccess} from "./ops-publication";
import {createPublicationReader, observePublication} from "./publication-read";
const OpsBatchReportPanel = lazy(async () => ({default:(await import("./OpsBatchReportPanel")).OpsBatchReportPanel}));
const SqlColumnLineagePanel = lazy(async () => ({default:(await import("./SqlColumnLineagePanel")).SqlColumnLineagePanel}));
const PublicationReceiptReview = lazy(() => import("./PublicationReceiptReview"));

type Api = <T>(path: string) => Promise<T>;
type Evidence = Awaited<ReturnType<typeof readOpsPublication>>;
const statuses: Record<string,string> = {
  WAITING_SCHEDULER:"等待调度", RUNNING_CLOUD_TEST:"运行中", ACTIVE_CLOUD_TEST:"已开始执行",
  COMPLETED_CLOUD_TEST:"已结算", SCHEDULED:"等待调度", RUNNING:"运行中", SUCCEEDED:"成功",
  FAILED:"失败", VALIDATION_FAILED:"校验失败", CANCELLED:"已停止", PENDING:"等待运行",
  OBSERVING:"观察中", HEALTHY:"健康", CRITICAL:"有告警", RECOVERED_WITH_FAILURE:"有失败记录", STOPPED:"已停止",
};
const label = (value?: string) => (value && statuses[value]) || "状态待确认";

export function OpsPublicationBatches({target,evidence,selectedBatchId,lineagePanelId,onViewLineage}: {
  target: Parameters<typeof publicationMonitorHref>[0]; evidence: Evidence; selectedBatchId?: string;
  lineagePanelId: string; onViewLineage: (id:string)=>void;
}) {
  return <div className="ops-live-table-v2 ops-publication-batches">
    <table role="table" aria-label="确切发布批次">
      <caption><span>发布编号 <code>{target.releaseId}</code></span><span>代码版本 <code>{target.revisionId}</code></span></caption>
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col">原批次编号</th><th role="columnheader" scope="col">保存状态</th>
        <th role="columnheader" scope="col">调度状态</th>
        {evidence.failureSettlement && <th role="columnheader" scope="col">Worker 回执</th>}
        <th role="columnheader" scope="col">批次操作</th>
      </tr></thead>
      <tbody role="rowgroup">{evidence.batches.map(batch => {
        const {id,sequence,status,schedulerTriggered}=batch;
        const reportHref=evidence.source && batch.reportSource && publicationBatchReportHref(target,batch.reportSource.batchId);
        const lineageId=evidence.source && status==="SUCCEEDED" ? id : undefined;
        const selectedBatch=Boolean(id && selectedBatchId===id);
        return <tr role="row" key={id}>
          <th scope="row" role="rowheader" className="ops-publication-batch-id">第 {sequence} 批 <code>{id}</code></th>
          <td role="cell"><span className="ops-publication-cell-label" aria-hidden="true">保存状态</span>
            <span className={`status-pill ${status?.toLowerCase()??""}`}>{batch.pendingLabel ?? label(status)}</span>
          </td>
          <td role="cell"><span className="ops-publication-cell-label" aria-hidden="true">调度状态</span>
            {schedulerTriggered===true?"已触发":schedulerTriggered===false?"未触发":"待核对"}
          </td>
          {evidence.failureSettlement && <td role="cell"><span className="ops-publication-cell-label" aria-hidden="true">Worker 回执</span>
            {batch.workerResult==="CONFIRMED"?"原回执已确认":batch.workerResult==="PENDING"?"待核对":"—"}
          </td>}
          <td role="cell" className="ops-publication-batch-actions">
            {batch.serviceHref || reportHref || lineageId ? <div className="ops-publication-batch-controls">
              {batch.serviceHref && <a className="button" href={batch.serviceHref} aria-label={`第 ${sequence} 批 · 接口记录`}>接口记录</a>}
              {reportHref && <a className="button" href={reportHref} aria-label={`第 ${sequence} 批 · 批次报表`}>批次报表</a>}
              {lineageId && <button type="button" className="button" aria-label={`第 ${sequence} 批 · 字段来源`} aria-pressed={selectedBatch}
                aria-controls={selectedBatch?lineagePanelId:undefined} onClick={()=>onViewLineage(lineageId)}>字段来源</button>}
            </div> : "暂无可用操作"}
          </td>
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function OpsPublicationPanel({api, access, onLogin, agent = false}: {
  api: Api; access: PublicationReadAccess; onLogin:()=>void; agent?:boolean;
}) {
  const location = window.location.href;
  const target = opsPublicationTarget(location,agent);
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([location, revision]);
  const [response, setResponse] = useState<{key:string; evidence?:Evidence}>();
  const [selected,setSelected]=useState<{key:string;id:string}>();
  const [lineage,setLineage]=useState<{selection:NonNullable<typeof selected>;value?:Awaited<ReturnType<typeof readOpsBatchLineage>>;failed?:true}>();
  const lineageRequest=useRef<NonNullable<typeof selected>|undefined>(undefined);
  const current = access === "ready" && response?.key === key ? response : undefined;
  const request = useRef(api);
  request.current = api;
  const reader = useRef<ReturnType<typeof createPublicationReader<Evidence>> | undefined>(undefined);
  useEffect(() => {
    if (!target || access !== "ready") {
      setResponse(undefined);
      setSelected(undefined);
      setLineage(undefined);
      lineageRequest.current = undefined;
      return;
    }
    const publicationReader = createPublicationReader({
      read: () => readOpsPublication(request.current, target),
      onValue: evidence => setResponse({key, evidence}),
      onError: () => setResponse({key}),
    });
    reader.current = publicationReader;
    void publicationReader.refresh();
    return () => { publicationReader.close(); reader.current = undefined; };
  }, [key, access]);
  const evidence = current?.evidence;
  const observe = shouldObserveOpsPublication(evidence);
  useEffect(() => {
    if (observe) return observePublication(() => reader.current?.refresh());
  }, [key, observe]);
  if (target === undefined) return null;
  const originalTask = target === null && agent ? originalTaskFromIncompletePublicationHref(location) : undefined;
  const publication = target && evidence?.source ? {...target,source:evidence.source} : undefined;
  const downloadHref = publication && publicationHistoryExportHref(publication);
  const receiptTarget = downloadHref && publication && evidence?.attachmentIdentity
    ? {...publication, attachmentIdentity:evidence.attachmentIdentity} : undefined;
  const activeSelection=selected?.key===key?selected:undefined;
  const activeLineage=lineage?.selection===activeSelection?lineage:undefined;
  const lineagePanelId=agent?"agent-publication-batch-lineage":"ops-publication-batch-lineage";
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
      {target && access === "ready" && <button className="button" disabled={!current} onClick={() => setRevision(value => value + 1)}>重新读取批次</button>}
    </header>
    {target === null ? <div>
      <p role="alert">链接缺少确切发布或批次信息。请从原任务的发布记录打开。</p>
      {originalTask && <a className="button" href={originalTask}>返回原任务的核验与交付</a>}
    </div>
      : access === "sign-in" ? <div>
        <p>请使用该任务的受邀账号登录。登录后会继续读取当前链接指定的发布和两个原批次。</p>
        <button type="button" className="button" onClick={onLogin}>登录查看原两批回执</button>
      </div>
      : access === "checking" ? <p role="status">正在核对当前会话权限…</p>
      : !current ? <p role="status">正在核对原发布与两个批次…</p>
      : !evidence ? <p role="alert">原发布记录暂未确认，请核对当前账号和发布来源后重新读取。</p>
      : <>
        <OpsPublicationBatches target={publication??target} evidence={evidence} selectedBatchId={activeSelection?.id}
          lineagePanelId={lineagePanelId} onViewLineage={viewLineage}/>
        {activeSelection&&<section id={lineagePanelId} className="ops-batch-lineage-v2" aria-label="所选批次字段来源">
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
        {receiptTarget && <Suspense fallback={null}><PublicationReceiptReview
          key={JSON.stringify([key, evidence.status, evidence.monitoringVerified, evidence.batches])}
          api={api} target={receiptTarget}/></Suspense>}
        {report?.reportSource && report.sequence !== undefined &&
          <Suspense fallback={<p role="status">正在加载批次报表…</p>}><OpsBatchReportPanel key={report.id} api={api} source={report.reportSource} sequence={report.sequence} serviceHref={report.serviceHref} /></Suspense>}
        {report && !report.reportSource && <p role="status">整次发布及两个批次通过核验后可读取此报表。</p>}
      </>}
  </section>;
}
