import {lazy,Suspense,useEffect,useState} from 'react';
import {readInvitedSqlDebug,type InvitedSqlDebugReceipt} from '../../src/v2/invited-sql-debug-client.mjs';
import type {InvitedSqlContextReceipt} from '../../src/v2/invited-sql-context-client.mjs';

const SqlEditor=lazy(()=>import('./SqlEditor'));
type Attempt=InvitedSqlDebugReceipt['attempts'][number];
type Context={id:string;name:string};
type Api=<T>(path:string)=>Promise<T>;
const issueLabels:Record<string,string>={
  VALUE_MISMATCH:'数值不一致',INVALID_NUMBER:'数值格式异常',CLIENT_COUNT:'客户数不一致',
  DUPLICATE_CLIENT:'客户重复',CLIENT_SCOPE:'客户范围不一致',OUTPUT_FIELDS:'输出字段不一致',
  ROW_COUNT:'行数不一致',DUPLICATE_KEY:'业务键重复',GROUP_SCOPE:'分组范围不一致',DECIMAL_RANGE:'金额或比例超出范围',
};
const runLabels:Record<string,string>={
  SUCCEEDED:'运行成功',FAILED:'运行失败',VALIDATION_FAILED:'断言未通过',CANCELLED:'已取消',
  INTERRUPTED:'运行中断',QUEUED:'已排队',RUNNING:'运行中',CANCELLING:'正在取消',
};
function outcome(attempt:Attempt) {
  if(attempt.state==='UNCONFIRMED')return '记录待核对';
  if(attempt.state==='NO_RUN')return '未提交 Spark';
  if(attempt.run)return runLabels[attempt.run.status]??'运行状态待核对';
  return '等待运行记录';
}

function AttemptCard({item,previous,contextNames}:{item:Attempt;previous?:Attempt;contextNames:Map<string,string>}) {
  const {revision,run}=item, before=previous?.revision;
  const [showDiff,setShowDiff]=useState(false);
  const validation=run?.validation;
  const failure=validation?.checks.filter(check=>!check.passed)??[];
  const priorValidation=previous?.run?.validation;
  const fixed=priorValidation?.state==='FAILED' && validation && validation.state!=='UNCONFIRMED' &&
    priorValidation.contractId===validation.contractId
    ? priorValidation.checks.filter(check=>!check.passed && validation.checks.some(c=>c.contextId===check.contextId && c.passed)) : [];
  const name=(contextId:string)=>contextNames.get(contextId)??contextId;
  return <li className="invited-debug-attempt">
    <header><h4>第 {item.attempt} 次尝试</h4><strong>{outcome(item)}</strong></header>
    <p className="invited-debug-source">{item.source==='STORED_METADATA'?'已存开发记录':item.source==='TEST_HARNESS'?'测试执行记录（替身）':'执行来源待核对'}
      {run?.engine&&<> · {run.engine} {run.engineVersion}</>}</p>
    {revision&&<p className="invited-debug-binding">代码版本 <code title={revision.id}>{revision.id.slice(0,8)}</code>
      {run&&<> · 运行批次 <code title={run.id}>{run.id.slice(0,8)}</code></>}</p>}
    {validation&&<p>{validation.state==='PASSED'?'独立断言通过':validation.state==='FAILED'?'独立断言未通过':'独立断言待核对'}
      {validation.checks.length>0&&<> · 已保存 {validation.checks.length} 项场景结果</>}</p>}
    {failure.length>0&&<ul className="invited-debug-checks" aria-label="未通过的场景">
      {failure.map(check=><li key={check.contextId}>
        <strong>{name(check.contextId)}</strong>
        {check.issueKinds.length>0&&<span>{check.issueKinds.map(kind=>issueLabels[kind]??kind).join('、')}</span>}
        {check.fields.length>0&&<span>涉及字段 {check.fields.map(field=><code key={field}>{field}</code>)}</span>}
      </li>)}
    </ul>}
    {fixed.length>0&&<p>本次已通过{fixed.map(check=>'「'+name(check.contextId)+'」').join('、')}，这些场景在上次尝试中未通过。</p>}
    {revision&&<details className="invited-debug-sql"><summary>查看第 {item.attempt} 次 SQL</summary>
      <pre tabIndex={0}><code>{revision.sql}</code></pre></details>}
    {previous&&before&&revision&&(before.hash===revision.hash?<p>与上次保存的 SQL 相同。</p>:
      <div className="invited-debug-comparison"><button type="button" className="button" aria-expanded={showDiff} onClick={()=>setShowDiff(v=>!v)}>
        {showDiff?'收起':'查看'}第 {previous.attempt} 次 → 第 {item.attempt} 次 SQL 差异</button>
        {showDiff&&<div className="run-comparison-sql-editor-v2" role="region" aria-label="两次尝试的 SQL 差异">
          <Suspense fallback={<p role="status">正在加载代码差异…</p>}>
            <SqlEditor value={revision.sql} original={before.sql} diff readOnly focusChanges onChange={()=>{}}/>
          </Suspense>
        </div>}
      </div>)}
  </li>;
}

export function InvitedDebugHistory({receipt,contexts=[]}:{receipt:InvitedSqlDebugReceipt;contexts?:Context[]}) {
  if(!receipt.attempts.length)return <p role="status">此任务尚无开发尝试。</p>;
  const names=new Map(contexts.map(c=>[c.id,c.name]));
  return <ol className="invited-debug-attempts" aria-label="调试尝试">{receipt.attempts.map((item,index)=>
    <AttemptCard key={item.attempt} item={item} previous={receipt.attempts[index-1]} contextNames={names}/>)}</ol>;
}

export default function InvitedTaskDebug({api,task,contexts,onReloadTask}:{api:Api;task:InvitedSqlContextReceipt;contexts?:Context[];onReloadTask:()=>void}) {
  const key=JSON.stringify({taskId:task.taskId,requestId:task.requestId,contextId:task.contextId,
    attemptCount:task.attemptCount,revisionId:task.revision?.id,revisionHash:task.revision?.hash,runId:task.run?.id});
  const [retry,setRetry]=useState(0);
  const [result,setResult]=useState<{key:string;retry:number;api:Api;receipt?:InvitedSqlDebugReceipt;error?:string}>();
  useEffect(()=>{
    let active=true;
    readInvitedSqlDebug({request:path=>api(path)},JSON.parse(key)).then(
      receipt=>{if(active)setResult({key,retry,api,receipt});},
      (error:unknown)=>{
        const status=(error as {status?:number}|null)?.status;
        if(active)setResult({key,retry,api,error:status===401||status===403?'当前会话无法读取原任务的调试记录。':'调试记录与原任务尚未核对，请重新读取原任务。'});
      }
    );
    return ()=>{active=false;};
  },[key,retry,api]);
  const current=result?.key===key&&result.retry===retry&&result.api===api?result:undefined;
  return <section className="invited-debug-panel" aria-label="SQL 调试过程">
    {!current?<p role="status">正在读取此任务的调试记录…</p>:<>
      {current.receipt?<InvitedDebugHistory receipt={current.receipt} contexts={contexts}/>:<p role="alert">{current.error??'调试记录暂时无法核对。'}</p>}
      {current.receipt?<button type="button" className="button" onClick={()=>setRetry(n=>n+1)}>重新读取调试记录</button>:
        <button type="button" className="button" onClick={onReloadTask}>重新读取原任务</button>}
    </>}
  </section>;
}
