export type ServiceSwitchRequest = {
  type: "dapi" | "xapi"; serviceId: string; requestId: string;
  versionId: string; expectedPublishedVersionId: string; configHash: string;
};
export type ServiceSwitchReadReceipt = {
  protocol: "shuduo-service-switch-request/v1"; request: ServiceSwitchRequest; publishedVersionId: string | null;
} & ({state:"NOT_FOUND"} | {state:"APPLIED";receipt:{id:string;appliedAt:string}});
export function validServiceSwitchRequest(value:unknown):value is ServiceSwitchRequest;
export function readServiceSwitchRequest(client:{request(path:string):Promise<unknown>}, request:ServiceSwitchRequest):Promise<ServiceSwitchReadReceipt>;
