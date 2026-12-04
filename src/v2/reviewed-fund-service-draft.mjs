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

export function reviewedFundDeliveryReceipt({store,project,plan,owner}) {
  if(plan.status!=="APPLIED"||plan.proposal?.serviceType!=="XAPI"||
    plan.sourceContext?.validationContractId!==fundDapiContract.id)return;
  const selection={planId:plan.id,proposalHash:plan.proposalHash,serviceId:plan.serviceId,
    versionId:plan.appliedVersionId,configHash:plan.appliedConfigHash};
  const binding={serviceId:selection.serviceId,versionId:selection.versionId,configHash:selection.configHash};
  const unresolved={...binding,status:"UNVERIFIED"};
  const draft=readReviewedFundServiceDraft({store,project,selection,owner,sourceBinding:plan.sourceBinding});
  if(!draft)return unresolved;

  const {service,version}=draft;
  const matchesTest=test=>test?.status==="PASSED"&&test.serviceId===service.id&&test.versionId===version.id&&
    test.configHash===version.configHash&&typeof test.resultHash==="string"&&/^[a-f0-9]{64}$/.test(test.resultHash)&&
    Number.isSafeInteger(test.rowCount)&&test.rowCount>=0&&Number.isFinite(Date.parse(test.createdAt));
  const projectTest=test=>({id:test.id,groupCount:test.rowCount,resultHash:test.resultHash,testedAt:test.createdAt});
  const live=service.publishedVersionId===version.id;
  if(version.status==="DRAFT"&&!live){
    if(service.currentVersionId!==version.id)return {...binding,status:"SUPERSEDED"};
    const test=store.list("data_service_test",project).find(matchesTest);
    return test?{...binding,status:"TESTED",test:projectTest(test)}:{...binding,status:"DRAFT"};
  }
  if(version.status!==(live?"PUBLISHED":"RETIRED")||typeof version.testId!=="string")return unresolved;
  const test=store.get("data_service_test",version.testId,project);
  if(!matchesTest(test)||!(Date.parse(version.publishedAt)>=Date.parse(test.createdAt)))return unresolved;
  return {...binding,status:live?"PUBLISHED":"RETIRED",test:projectTest(test),publishedAt:version.publishedAt};
}
