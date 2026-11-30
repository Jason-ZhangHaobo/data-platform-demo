type Selection = {actorId:string; assetId:string; previewAuditId:string};

export function exportSecureQueryCsv(client: {
  request(path:string, options:{method:'POST'; actorId:string; body:{previewAuditId:string}}):Promise<unknown>;
}, selection:Selection):Promise<Selection & {
  schema:'shuduo-secure-query-csv/v1';
  auditId:string;
  fileName:string;
  rowCount:number;
  byteCount:number;
  sha256:string;
  csv:string;
}>;
