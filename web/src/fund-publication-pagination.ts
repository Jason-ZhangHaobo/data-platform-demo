import {publicationHistoryDownloadPath} from '../../src/v2/publication-request.mjs';
import {fundPublicationPairStatus} from '../../src/v2/publication-consumption-check.mjs';
import {checkedAgentPublication} from './agent-delivery-evidence-read.ts';
import {invitedPublicationMonitor} from './invited-publication-monitor.ts';
import type {Api} from './invited-batch-services.ts';

export type FundPublicationPaginationTarget={taskId:string;releaseId:string;revisionId:string;revisionHash:string;sourceRunId:string;packageId:string;packageDigest:string;verificationId:string;
  reviewDigest:string;businessDate:string;batchIds:readonly [string,string]};

export async function readFundPublicationPagination(api:Api,target:FundPublicationPaginationTarget) {
  const {taskId,releaseId,revisionId,revisionHash,sourceRunId,packageId,packageDigest,verificationId,reviewDigest,businessDate,batchIds}=target;
  const selector={sourceKind:'AGENT' as const,sourceRunId,packageDigest,verificationId};
  const raw=await api<unknown>(publicationHistoryDownloadPath(taskId,{...selector,releaseId}));
  const history=checkedAgentPublication(raw,{taskId,scope:'PRIVATE_CLOUD_TEST',selector,releaseId,requireRelease:true});
  const {pair,complete}=invitedPublicationMonitor(history);
  if(history.readMode!=='SAVED_HISTORY'||!complete||history.release?.sourceRevisionId!==revisionId||
     history.release.sourceCodeHash!==revisionHash||history.release.packageId!==packageId||
     history.release.reviewDigest!==reviewDigest||history.release.fundBusinessDate!==businessDate||
     pair?.firstBatchId!==batchIds[0]||pair.secondBatchId!==batchIds[1]||
     !history.runs.every(run=>run.finishedAt))
    throw Error('基金分页回执与原发布版本或两批监控记录未能对应。');
  const {consumption,agentConsumption}=raw as {consumption?:unknown;agentConsumption?:unknown};
  return fundPublicationPairStatus(consumption,agentConsumption,[...history.runs].sort((a,b)=>a.sequence-b.sequence));
}
