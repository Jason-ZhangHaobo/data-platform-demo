export type ServiceDraftType = "dapi" | "xapi";
export type ServiceDraftStep = { alias: string; dapiId: string; dapiVersionId: string };
export type ServiceDraft = {
  serviceId: string; slug: string; versionId: string; configHash: string;
  sourceReleaseRunId?: string; steps?: ServiceDraftStep[];
};
export type ServiceDraftReceipt = { protocol: "shuduo-service-draft-request/v1"; type: ServiceDraftType; requestId: string } &
  ({ state:"NOT_FOUND" } | { state:"SAVED"; draft:ServiceDraft });
export function serviceDraftRequestPath(type: unknown, requestId: unknown): string;
export function readServiceDraftRequest(client: { request(path:string): Promise<unknown> },
  request: { type:ServiceDraftType; requestId:string }): Promise<ServiceDraftReceipt>;
