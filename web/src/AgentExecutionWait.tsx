import { useEffect, useState } from "react";
import { agentWaitProgress, type ProgressTask } from "./agent-task-progress";

export function AgentExecutionWait({task,run}:{
  task:ProgressTask;
  run?:{id:string;status:string;startedAt?:string};
}) {
  const [now,setNow] = useState(Date.now);
  const waiting = task.stage === "MODEL_IN_FLIGHT" || task.stage === "WAITING_FOR_RUN";
  const leaseExpiresAt = task.stage === "MODEL_IN_FLIGHT" ? task.recovery?.modelLeaseExpiresAt : undefined;
  useEffect(() => {
    if (!waiting) return;
    const current = Date.now(), expires = Date.parse(leaseExpiresAt ?? "");
    setNow(current);
    if (expires <= current) return;
    const timer = setInterval(() => {
      const tick = Date.now();
      setNow(tick);
      if (expires <= tick) clearInterval(timer);
    },1000);
    return () => clearInterval(timer);
  },[task.id,task.stage,waiting,leaseExpiresAt]);
  const progress = agentWaitProgress(task,run,now);
  if (!progress) return null;
  return <div>
    <p role="status">{progress.description}</p>
    {progress.seconds !== undefined && <small>已等待 {progress.seconds} 秒</small>}
  </div>;
}
