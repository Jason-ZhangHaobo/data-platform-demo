export type ServicePreparation={pilotId:string;startsAt:string;expiresAt:string;sourceReleaseRunId:string;versionId:string;configHash:string};
export const servicePreparationSchema:Record<string,unknown>;
export function checkedServicePreparation(value:unknown):ServicePreparation;
type TestReceipt={id:string;serviceId:string;versionId:string;configHash:string;status:'PASSED';rowCount:number;resultHash:string;durationMs:number;parameters:{page:1;pageSize:20}};
type TestInput={serviceId:string;preparation:ServicePreparation};
type PublicationInput=TestInput & {type:'dapi'|'xapi';testId:string};
export function checkedPreparedServiceTest(value:unknown,input:TestInput):{test:TestReceipt;replayed:boolean};
export function checkedPreparedServicePublication(value:unknown,input:PublicationInput):{
  service:{id:string;serviceType:'DAPI'|'XAPI';status:'PUBLISHED';slug:string;endpoint:string;currentVersionId:string;publishedVersionId:string};
  version:{id:string;serviceId:string;serviceType:'DAPI'|'XAPI';status:'PUBLISHED';configHash:string;testId:string;publishedAt:string};
  test:TestReceipt;replayed:boolean;
};
type Client={request:(path:string,options:{method:'POST';body:unknown})=>Promise<unknown>};
export function submitPreparedServiceAction(client:Client,action:'test',input:TestInput & {type:'dapi'|'xapi'}):Promise<ReturnType<typeof checkedPreparedServiceTest>>;
export function submitPreparedServiceAction(client:Client,action:'publish',input:PublicationInput & {configHash:string}):Promise<ReturnType<typeof checkedPreparedServicePublication>>;
