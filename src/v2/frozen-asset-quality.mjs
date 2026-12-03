import { isDeepStrictEqual as same } from "node:util";
import { frozenQualityProtocol, frozenQualityRuleSet, frozenQualityRules, checkedFrozenAssetQuality } from "./frozen-asset-quality-client.mjs";
import { publishedReportHash } from "./published-report-source.mjs";
import { qualityRowOutcome } from "./quality.mjs";

const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
const invalid=()=>fail(409,"FROZEN_ASSET_QUALITY_UNPROVEN","原发布资产或保存的质量回执待核对");
const chronologyChanged=()=>fail(409,"FROZEN_ASSET_QUALITY_CHRONOLOGY_CHANGED","质检时间与原批次完成时间不一致，请核对原回执");
const outcomeChanged=()=>fail(409,"FROZEN_ASSET_QUALITY_OUTCOME_CHANGED","保存的质检计数与原批次行值不一致，请核对原回执");
export const frozenQualityOutcomeFields = Object.freeze(["status","evaluatedCount","passedCount","failedCount","passRate"]);

export function frozenAssetQuality({store,project,quality,asset,batch,source,confirmation,now=Date.now}) {
  const rows=batch.rows, rules=frozenQualityRules();
  const finishedAt=Date.parse(batch.finishedAt);
  if (!Array.isArray(rows) || rows.length<1 || rows.length>1000 || rows.length!==asset.rowCount ||
      publishedReportHash(rows)!==asset.evidenceHash) throw invalid();
  const basis={protocol:frozenQualityProtocol,scope:"LOCAL_TEST_ONLY",publicDeployed:false,ruleSet:frozenQualityRuleSet,
    assetId:asset.id,batchId:batch.id,releaseId:batch.releaseId,snapshotHash:source.snapshotHash,evidenceHash:asset.evidenceHash,rowCount:asset.rowCount};
  const basisDigest=publishedReportHash({basis,rules}), key=`${project}:${frozenQualityRuleSet}:${asset.id}`, kind="quality_frozen_asset_check";
  if (confirmation!==undefined) {
    if (!same(confirmation,{confirm:true,basisDigest}))
      throw fail(409,"FROZEN_ASSET_QUALITY_CONFIRMATION_REQUIRED","请按已核对的原资产和规则确认检测");
    store.deduplicate(key,basisDigest,()=>{
      const checkedAt=now();
      if (!(finishedAt<=checkedAt)) throw chronologyChanged();
      const checks=rules.map(rule=>({id:rule.id,...quality.evaluateRows(rule,rows)}));
      const receipt={basisDigest,checks,actualExecution:true,checkedAt:new Date(checkedAt).toISOString(),
        status:checks.every(check=>check.status==="PASSED")?"PASSED":"FAILED"};
      return store.create(kind,project,{basis,receipt,receiptDigest:publishedReportHash(receipt)});
    });
  }
  const entry=store.db.prepare("SELECT signature,result_id FROM idempotency WHERE key=?").get(key);
  if (!entry) return {...basis,basisDigest,status:"PENDING",actualExecution:false};
  const record=store.get(kind,entry.result_id,project);
  if (!record?.receipt || entry.signature!==basisDigest || !same(record.basis,basis) ||
      record.receipt.basisDigest!==basisDigest || record.receiptDigest!==publishedReportHash(record.receipt)) throw invalid();
  let saved;
  try {
    saved=checkedFrozenAssetQuality({...basis,...record.receipt,checkId:record.id,receiptDigest:record.receiptDigest},
      {assetId:asset.id,evidenceHash:asset.evidenceHash,rowCount:asset.rowCount});
  } catch { throw invalid(); }
  if (!(finishedAt<=Date.parse(saved.checkedAt))) throw chronologyChanged();
  for (const [index,rule] of rules.entries()) {
    const outcome=qualityRowOutcome(rule,rows);
    if (!frozenQualityOutcomeFields.every(field=>outcome[field]===saved.checks[index][field])) throw outcomeChanged();
  }
  return saved;
}
