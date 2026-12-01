type EvidenceBase={scope:'LOCAL_SAVED_INPUT_EVIDENCE';readOnly:true;
 binding:{packageId:string;packageDigest:string;sourceInputHash:string};projectId:string;actorId:string;
 sourceCsvIncluded:false;immutableAuditVerified:false;fullLifecycleE2E:false;evidenceHash:string};
type Run={id:string;finalCount:number;readCount:number};
type Task={id:string;targetTable:string;mode:string};
export type InputEvidence=EvidenceBase & (
 {protocol:'shuduo-sync-input-evidence/v1';records:{offline_sync_run:Run;offline_sync_task:Task};snapshot:unknown} |
 {protocol:'shuduo-mysql-sync-input-evidence/v1';sourceType:'SERVER_MYSQL';
  records:{offline_sync_run:(Run&{taskId:string})[];offline_sync_task:Task[]};snapshots:unknown[];receipts:unknown[]}
);
export function inputEvidencePath(input:{packageId:string;packageDigest:string}):string;
export function readInputEvidence(client:{request:(path:string)=>Promise<unknown>},input:{packageId:string;packageDigest:string}):Promise<InputEvidence>;
