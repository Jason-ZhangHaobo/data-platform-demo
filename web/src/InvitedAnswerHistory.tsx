import type {ReactNode} from 'react';
import type {SqlClarification} from '../../src/v2/sql-clarification-client.mjs';

export function InvitedAnswerHistory({history,parentId,children}:{history?:SqlClarification;parentId?:string|null;children?:ReactNode}){
  if(parentId&&parentId!==history?.turns.at(-1)?.taskId)
    return <p role="alert">链接的原问题与当前任务的已保存问答不一致，请核对后续任务链接。</p>;
  return <>{history&&<section aria-label="已确认的问答"><h3>已确认的问答</h3><p>原需求：{history.originalRequest}</p>
    <dl>{history.turns.map(turn=><div key={turn.taskId}><dt>{turn.question}</dt><dd>{turn.answer}</dd></div>)}</dl>
    <small>此任务保留人工澄清记录。</small></section>}{children}</>;
}
