import type {ServicePlanSource} from './service-plan-request.mjs';
type Channel={type:'DAPI'|'XAPI';versionId:string};
export type FundPlanConsumptionReceipt={
  protocol:'shuduo-fund-plan-consumption/v1';planId:string;sourceBinding:ServicePlanSource;
  dapiVersionId:string;xapiVersionId:string;status:'READ'|'NO_APPLICATION'|'UNVERIFIED';
  applications:{applicationId:string;name:string;status:'ACTIVE'|'EXPIRED'|'REVOKED';
    signed:(Channel&{rowCount:number;rowsDigest:string;callIdDigest:string})[];
    external:(Channel&{verifiedCallCount:number;paginationComplete:boolean})[]}[];
};
export function checkedFundPlanConsumption(value:unknown,plan:{id:string;appliedVersionId?:string;sourceBinding:ServicePlanSource;
  selectedVersions?:{versionId:string;fields:string[]}[]}):FundPlanConsumptionReceipt;
