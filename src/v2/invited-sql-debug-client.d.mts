export type InvitedSqlDebugReceipt = {
  protocol:'shuduo-invited-sql-debug/v1';scope:'INVITED_TASK_READ_ONLY';readOnly:true;
  taskId:string;contextId:string;requestId?:string;
  attempts:{
    attempt:number;state:'RECORDED'|'NO_RUN'|'PENDING'|'UNCONFIRMED';source:'STORED_METADATA'|'TEST_HARNESS'|'UNCONFIRMED';
    revision?:{id:string;hash:string;sql:string};
    run?:{id:string;revisionId:string;revisionHash:string;status:string;engine?:string;engineVersion?:string;
      validation:{state:'PASSED'|'FAILED'|'UNCONFIRMED';contractId:string;
        checks:{contextId:string;passed:boolean;fields:string[];issueKinds:string[]}[]}};
  }[];
};
export function readInvitedSqlDebug(client:{request(path:string):Promise<unknown>},selection:{
  taskId:string;requestId?:string;contextId?:string;attemptCount?:number;revisionId?:string;revisionHash?:string;runId?:string;
}):Promise<InvitedSqlDebugReceipt>;
