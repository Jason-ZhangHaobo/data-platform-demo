type Source={taskId:string;releaseId:string;sourceReleaseRunId:string;packageDigest:string};
type Binding={pilotId:string;startsAt:string;expiresAt:string;sourceBinding:Source;dapiServiceId:string;dapiVersionId:string;xapiServiceId:string;xapiVersionId:string};
export type InvitedPagesGrantReceipt=Binding & {protocol:'shuduo-invited-pages-grant/v1';requestId:string;applicationId:string;status:'ACTIVE'|'REVOKED'|'EXPIRED'};
export function readInvitedPagesGrant(client:{request(path:string):Promise<unknown>},input:{requestId:string}&Partial<Binding>):Promise<InvitedPagesGrantReceipt>;
