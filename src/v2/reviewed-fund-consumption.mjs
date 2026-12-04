import {isDeepStrictEqual as same} from 'node:util';
import {fundPublicationPagination} from './fund-agent-task-consumption.mjs';
import {observedFundAgentCalls} from './publication-history-export.mjs';
import {readReviewedFundServiceDraft} from './reviewed-fund-service-draft.mjs';
import {storedServiceCallAttribution} from './service-consumption-attribution.mjs';
import {fundPlanConsumptionProtocol} from './service-plan-request.mjs';

export async function reviewedFundConsumption({store,project,plan,owner,loadReport}) {
  const {sourceBinding,delivery}=plan;
  const selected={planId:plan.id,proposalHash:plan.proposalHash,serviceId:plan.serviceId,
    versionId:plan.appliedVersionId,configHash:plan.appliedConfigHash};
  const draft=['PUBLISHED','RETIRED'].includes(delivery?.status)&&
    readReviewedFundServiceDraft({store,project,owner,selection:selected,sourceBinding});
  const amount=draft&&draft.children.find(child=>child.fields.includes('exposure_amount'));
  if(!amount)throw Object.assign(Error('原基金 XAPI 的发布与固定金额版本尚未核对'),{status:409,code:'FUND_PLAN_CONSUMPTION_NOT_READY'});

  const targets={DAPI:amount,XAPI:draft.version};
  const grants=Object.fromEntries(Object.values(targets).map(version=>[version.serviceId,version.id]));
  const base={protocol:fundPlanConsumptionProtocol,planId:plan.id,sourceBinding,
    dapiVersionId:amount.id,xapiVersionId:draft.version.id};
  const applications=store.list('service_app',project).filter(app=>app.createdBy===owner&&app.reviewedFundDraft?.planId===plan.id);
  if(!applications.length)return {...base,status:'NO_APPLICATION',applications:[]};
  const unverified={...base,status:'UNVERIFIED',applications:[]};
  if(applications.length>20||applications.some(app=>!same(app.reviewedFundDraft,selected)||!same(app.versionGrants,grants)))return unverified;

  const report=await loadReport({versions:new Map(Object.entries(grants)),applications:new Set(applications.map(app=>app.id))});
  if(report.truncated||report.applicationsTruncated||report.agentConsumptionRequestsTruncated||report.applications.length!==applications.length||
    report.services.length!==2||report.services.some(entry=>entry.status==='NEEDS_ATTENTION'))return unverified;
  const release=store.get('release',sourceBinding.releaseId,project),batch=store.get('release_run',sourceBinding.sourceReleaseRunId,project);
  const delegated=observedFundAgentCalls(report,release,batch);
  const authorizedSource={...sourceBinding,sourceKind:'AGENT',scope:'PRIVATE_CLOUD_TEST'};
  const summaries=report.applications.map(app=>{
    const signed=delegated.filter(record=>record.applicationId===app.applicationId);
    if(signed.length>1)return;
    const external=Object.entries(targets).map(([type,version])=>{
      const entry=report.services.find(value=>value.versionId===version.id);
      const calls=(entry.checkedCalls??[]).filter(call=>call.applicationId===app.applicationId);
      for(const row of calls){
        const call=store.get('service_call',row.callId,project);
        const evidence=storedServiceCallAttribution({store,project,call,version,source:authorizedSource});
        if(evidence?.channel!==row.invocationChannel||
          (type==='XAPI'&&(evidence?.serviceDesign.kind!=='REVIEWED_AGENT_PLAN'||evidence.serviceDesign.proposalDigest!==plan.proposalHash)))return;
      }
      const independentlyChecked=calls.filter(call=>call.invocationChannel==='BEARER_HTTP');
      return {type,versionId:version.id,verifiedCallCount:independentlyChecked.length,
        paginationComplete:fundPublicationPagination(independentlyChecked)?.paginationCoverage.status==='COMPLETE'};
    });
    if(external.some(entry=>!entry))return;
    return {applicationId:app.applicationId,name:app.name,status:app.status,
      signed:(signed[0]?.calls??[]).map(({type,versionId,rowCount,rowsDigest,callIdDigest})=>({type,versionId,rowCount,rowsDigest,callIdDigest})),external};
  });
  return summaries.every(Boolean)?{...base,status:'READ',applications:summaries}:unverified;
}
