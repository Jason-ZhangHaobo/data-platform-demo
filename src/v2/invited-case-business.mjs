import {isAbsolute} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {allContextIds, contextIds, getContext, validationFamilyForContext} from "./context.mjs";
import {consumerCanonical, consumerDigest} from "./consumer-source.mjs";
import {verifySavedConsumerReport} from "./external-consumption-binding.mjs";
import {readCheckpoint} from "./live-lifecycle-checkpoint.mjs";

const hash = value => consumerDigest(consumerCanonical(value));
const exact = (obj,keys) => obj && typeof obj==="object" && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(key=>Object.hasOwn(obj,key));
const check = ok => {if (!ok) throw Error("BUSINESS_RECEIPT_UNCONFIRMED");};
const privateDoc = path => readCheckpoint(path,{privateFile:true,maxBytes:128*1024}).state;
function total(rows,field) {
  const cents=rows.reduce((sum,row)=>sum+BigInt(row[field].replace(".","")),0n);
  const digits=String(cents<0n?-cents:cents).padStart(3,"0");
  return (cents<0n?"-":"")+digits.slice(0,-2)+"."+digits.slice(-2);
}

function batchOutcome(files, entry, context, batchId, sequence) {
  check(exact(files,["planPath","reportPath"]) && [files.planPath,files.reportPath].every(p=>typeof p==="string"&&isAbsolute(p)));
  const plan=privateDoc(files.planPath), report=privateDoc(files.reportPath);
  const {item,checkpoint}=entry, publication=item.actions.publication, proof=item.consumption?.[batchId];
  check(proof?.status==="MATCHED" && proof.batchId===batchId &&
    hash(plan)===proof.planDigest && hash(report)===proof.reportDigest &&
    plan.testOnly===false && plan.origin===checkpoint.state.origin && report.evidence==="HTTP_CONSUMER_ONLY");
  // Rebuild every expected page/filter and validate the response digest,
  // version and actual HTTP status, including the final denial after revocation.
  const {metadata}=verifySavedConsumerReport(plan,report);
  const {source}=metadata;
  check(source.scope==="PRIVATE_CLOUD_TEST" && source.sourceKind==="AGENT" && source.taskId===item.taskId &&
    source.contextId===context.id && source.validationContractId===validationFamilyForContext(context.id).id &&
    source.revisionId===item.code.revisionId && source.revisionHash===item.code.revisionHash &&
    source.developmentRunId===item.code.runId && source.packageDigest===publication.packageDigest &&
    source.releaseId===publication.id && source.sourceReleaseRunId===batchId && metadata.sourceDigest===proof.sourceDigest);
  for (const [type,callIdDigest,rowsDigest] of [["DAPI",proof.dapiCallIdDigest,proof.dapiRowsDigest],
      ["XAPI",proof.xapiCallIdDigest,proof.xapiRowsDigest]]) {
    check(report.requests.some(r=>r.phase==="consume" && r.type===type && r.statusCode===200 &&
      r.callIdDigest===callIdDigest && r.rowsDigest===rowsDigest));
  }
  const byClient=(a,b)=>a.client_id.localeCompare(b.client_id);
  check(isDeepStrictEqual([...plan.expectedRows].sort(byClient),[...context.expected].sort(byClient)));
  return {sequence, customers:plan.expectedRows.length, totalAssets:total(plan.expectedRows,"total_assets"),
    holdingMarketValue:total(plan.expectedRows,"holding_market_value"),availableCash:total(plan.expectedRows,"available_cash"),
    requestCount:report.requestCount,consume:"PASSED",revoked:"PASSED"};
}

export function readInvitedCaseBusiness(index, records, cases) {
  const catalog=new Map(cases.map(item=>[item.caseId,item]));
  if (!Array.isArray(index)||index.length>catalog.size||index.some(row=>!catalog.has(row?.caseId))||
      new Set(index.map(row=>row.caseId)).size!==index.length) return {invalidIndex:true};
  const outcomes=new Map();
  for(const selection of index) {
    try {
      const entry=records.entries.find(e=>e.item.caseId===selection.caseId);
      check(catalog.get(selection.caseId).status==="CLOUD_CHAIN_VERIFIED" && entry?.completion?.scope==="INVITED_CLOUD_MATCHED" &&
        exact(selection,["caseId","batches"]) && Array.isArray(selection.batches) && selection.batches.length===2);
      const contextId=records.fullPlan.selectedCases.find(definition=>definition.id===selection.caseId)?.contextId;
      check(allContextIds.includes(contextId) && entry.item.code.contextId===contextId);
      const context=getContext(contextId), batchIds=entry.item.actions.publication.batchIds;
      const batches=batchIds.map((id,i)=>batchOutcome(selection.batches[i],entry,context,id,i+1));
      outcomes.set(selection.caseId,{status:"VERIFIED",basis:"EXPECTED_ROWS_MATCHED_TO_SAVED_RESPONSES",currency:"CNY",
        assetScope:contextIds.includes(contextId)?"ALL_HOLDINGS_AND_AVAILABLE_CASH":"STOCK_HOLDINGS_AND_AVAILABLE_CASH",batches});
    } catch {outcomes.set(selection.caseId,{status:"UNCONFIRMED"});}
  }
  return {outcomes};
}
