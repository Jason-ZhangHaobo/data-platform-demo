export const publicationConsumptionProtocol = "shuduo-publication-consumption-observation/v1";
export const publicationAgentConsumptionProtocol = "shuduo-publication-agent-consumption-observation/v1";
const id = value => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function validPublicationObservedCall(call) {
  const keys = ["type","versionId","applicationId","applicationStatus","callIdDigest","sourceDigest","rowsDigest","rowCount","finishedAt","paginationComplete"];
  return call && Object.keys(call).length === keys.length && keys.every(key => Object.hasOwn(call,key)) &&
    ["DAPI","XAPI"].includes(call.type) && [call.versionId,call.applicationId].every(id) &&
    ["ACTIVE","REVOKED","EXPIRED"].includes(call.applicationStatus) &&
    [call.callIdDigest,call.sourceDigest,call.rowsDigest].every(digest) &&
    Number.isInteger(call.rowCount) && call.rowCount > 0 && call.rowCount <= 100 &&
    typeof call.finishedAt === "string" && Number.isFinite(Date.parse(call.finishedAt)) &&
    typeof call.paginationComplete === "boolean";
}

const time = value => typeof value === "string" ? Date.parse(value) : NaN;
const instant = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) && Number.isFinite(time(value));

export function checkedPublicationConsumptionBatches(consumption, runs, invalid) {
  if (consumption?.protocol !== publicationConsumptionProtocol || Object.keys(consumption).length !== 2 ||
      !Array.isArray(consumption.batches) || consumption.batches.length !== 2) invalid();
  const seen = new Set();
  return consumption.batches.map((batch,index) => {
    const run = runs[index];
    if (batch?.batchId !== run.id || batch.sequence !== run.sequence || Object.keys(batch).length !== 4 ||
        !["READ","UNAVAILABLE","TRUNCATED"].includes(batch.status) || !Array.isArray(batch.calls) || batch.calls.length > 20 ||
        (batch.status === "UNAVAILABLE" && batch.calls.length)) invalid();
    for (const call of batch.calls) {
      if (!validPublicationObservedCall(call) || !(time(run.finishedAt) <= time(call.finishedAt)) || seen.has(call.callIdDigest)) invalid();
      seen.add(call.callIdDigest);
    }
    return batch;
  });
}

export function compareFundAgentConsumption(value,runs,external,invalid) {
  const exact=(obj,keys)=>obj&&typeof obj==="object"&&Object.keys(obj).length===keys.length&&keys.every(key=>Object.hasOwn(obj,key));
  if(!exact(value,["protocol","batches"])||value.protocol!==publicationAgentConsumptionProtocol||
    !Array.isArray(value.batches)||value.batches.length!==2||!external) invalid();
  const seen=new Set(external.batches.flatMap(batch=>batch.calls.map(call=>call.callIdDigest)));
  const requests=new Set();
  return value.batches.map((batch,index)=>{
    const run=runs[index];
    if(!exact(batch,["batchId","sequence","status","delegations"])||batch.batchId!==run.id||batch.sequence!==run.sequence||
      !["READ","UNAVAILABLE","TRUNCATED"].includes(batch.status)||!Array.isArray(batch.delegations)||batch.delegations.length>20||
      (batch.status==="UNAVAILABLE"&&batch.delegations.length)) invalid();
    let matchedExternal=0;
    for (const delegation of batch.delegations) {
      if(!exact(delegation,["requestDigest","applicationId","calls"])||!digest(delegation.requestDigest)||
        requests.has(delegation.requestDigest)||!id(delegation.applicationId)||!Array.isArray(delegation.calls)||delegation.calls.length!==2)invalid();
      requests.add(delegation.requestDigest);
      const [dapi,xapi]=delegation.calls;
      for (const [i,call] of delegation.calls.entries()) {
        if(!exact(call,["type","versionId","applicationStatus","callIdDigest","sourceDigest","rowsDigest","rowCount","paginationUnit","paginationDigest","finishedAt"])||
          call.type!==(i===0?"DAPI":"XAPI")||call.paginationUnit!==(i===0?"FUND_EXPOSURE_ROWS":"PORTFOLIO_DATE_GROUPS")||
          !id(call.versionId)||![call.callIdDigest,call.sourceDigest,call.rowsDigest,call.paginationDigest].every(digest)||
          !["ACTIVE","REVOKED","EXPIRED"].includes(call.applicationStatus)||!Number.isInteger(call.rowCount)||
          call.rowCount<1||call.rowCount>100||!instant(call.finishedAt)||!(time(run.finishedAt)<=time(call.finishedAt))||seen.has(call.callIdDigest))invalid();
        seen.add(call.callIdDigest);
      }
      if(dapi.versionId===xapi.versionId||dapi.sourceDigest!==xapi.sourceDigest||dapi.applicationStatus!==xapi.applicationStatus||
        !(time(dapi.finishedAt)<=time(xapi.finishedAt)))invalid();
      if(batch.status==="READ"&&external.batches[index].status==="READ"&&dapi.applicationStatus==="REVOKED"&&
        delegation.calls.every(call=>external.batches[index].calls.some(observed=>observed.type===call.type&&
          observed.applicationId===delegation.applicationId&&observed.versionId===call.versionId&&
          observed.sourceDigest===call.sourceDigest&&observed.applicationStatus==="REVOKED"&&observed.paginationComplete))) matchedExternal++;
    }
    return {sequence:run.sequence,status:batch.status,completedDelegations:batch.delegations.length,
      sameApplicationAndVersionsWithCompleteExternalPagination:matchedExternal};
  });
}

// The interactive read uses the same fixed application, versions and page
// evidence as the CLI attachment. Missing or partial scans cannot clear a batch.
export function fundPublicationPairStatus(external, agent, runs) {
  const invalid = () => { throw Error("原基金批次的分页或签名委托未确认。"); };
  if (external === undefined) return runs.map(() => "UNCONFIRMED");
  const batches = checkedPublicationConsumptionBatches(external, runs, invalid);
  const delegated = agent === undefined ? undefined : compareFundAgentConsumption(agent, runs, external, invalid);
  return batches.map((batch, index) => {
    const proof = delegated?.[index];
    if (batch.status !== "READ" || proof && proof.status !== "READ") return "UNCONFIRMED";
    return proof?.sameApplicationAndVersionsWithCompleteExternalPagination ? "COMPLETE" : "PENDING";
  });
}
