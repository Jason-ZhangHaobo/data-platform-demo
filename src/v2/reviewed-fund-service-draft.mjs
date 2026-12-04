import { isDeepStrictEqual as same } from "node:util";
import { serviceHash, serviceVersionConfigValid } from "./data-services.mjs";
import { fundDapiContract } from "./fund-dapi-contract.mjs";
import { privateServiceAgentMode } from "./private-service-agent-policy.mjs";
import { servicePlanDraftMatches } from "./service-plan-proposal.mjs";

export function readReviewedFundServiceDraft({ store, project, selection, sourceBinding, owner }) {
  if(!owner)return;
  const get = (kind,id) => typeof id==="string" && store.get(kind,id,project);
  const plan=get("service_agent_plan",selection?.planId),service=get("data_service",selection?.serviceId),
    version=get("data_service_version",selection?.versionId);
  if(plan?.executionMode!==privateServiceAgentMode||plan.scope!=="PRIVATE_CLOUD_TEST"||plan.status!=="APPLIED"||
    plan.submittedBy!==owner||!same(plan.sourceBinding,sourceBinding)||plan.sourceContext?.validationContractId!==fundDapiContract.id||
    plan.proposal?.serviceType!=="XAPI"||plan.proposalHash!==selection.proposalHash||serviceHash(plan.proposal)!==selection.proposalHash||
    plan.serviceId!==selection.serviceId||plan.appliedVersionId!==selection.versionId||plan.appliedConfigHash!==selection.configHash||
    service?.createdBy!==owner||service.scope!=="PRIVATE_CLOUD_TEST"||version?.serviceId!==service.id||version.scope!=="PRIVATE_CLOUD_TEST"||
    version.configHash!==selection.configHash||version.outputContractId!==fundDapiContract.id||
    !servicePlanDraftMatches({...service,currentVersion:version},plan.proposal,sourceBinding)||
    store.deduplicatedId(`${project}:private-service-agent-apply:${plan.id}`,serviceHash({actorId:owner,sourceBinding,proposalHash:plan.proposalHash}))!==service.id)
    return;

  const children=version.steps.map(step=>get("data_service_version",step.dapiVersionId));
  if(children.length!==2||!Array.isArray(plan.selectedVersions)||plan.selectedVersions.length!==2||
    children.some((child,index)=>!child||child.serviceId!==version.steps[index].dapiId||child.scope!=="PRIVATE_CLOUD_TEST"||
      child.outputContractId!==fundDapiContract.id||child.sourceReleaseRunId!==sourceBinding.sourceReleaseRunId||
      child.sourceReleaseId!==sourceBinding.releaseId||child.sourcePackageDigest!==sourceBinding.packageDigest||!serviceVersionConfigValid(child)||
      !plan.selectedVersions.some(saved=>saved.versionId===child.id&&saved.serviceId===child.serviceId&&
        saved.configHash===child.configHash&&same(saved.fields,child.fields))))return;
  return {service,version,children};
}
