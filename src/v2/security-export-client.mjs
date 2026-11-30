export const secureCsvSchema = 'shuduo-secure-query-csv/v1';
export const secureCsvByteLimit = 1024 * 1024;
export const validSecurityPreviewId = value =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

export function exportSecureQueryCsv(client, selection) {
  return exportSecurityCsv(client, selection, false);
}

export function exportMemberSecurityCsv(client, selection) {
  return exportSecurityCsv(client, selection, true);
}

async function exportSecurityCsv(client, {actorId, assetId, previewAuditId}, member) {
  if (typeof actorId !== 'string' || !/^[a-z0-9-]{3,80}$/.test(actorId) ||
      typeof assetId !== 'string' || !assetId || assetId.length > 160 || !validSecurityPreviewId(previewAuditId))
    throw Error('请先核对原身份、资产及安全查询预览');
  const path=member ? '/security/member/export' : '/security/query/'+encodeURIComponent(assetId)+'/export';
  const value = await client.request(path, {
    method:'POST', ...(!member?{actorId}:{}), body:{previewAuditId},
  });
  const invalid = () => Error('CSV 回执与原资产、身份或预览不一致，请重新查询');
  if (value?.schema !== secureCsvSchema || value.actorId !== actorId || value.assetId !== assetId ||
      value.previewAuditId !== previewAuditId || !validSecurityPreviewId(value.auditId) || value.auditId === previewAuditId ||
      value.fileName !== 'secure-query-'+value.auditId.slice(0,8)+'.csv' || !Number.isSafeInteger(value.rowCount) ||
      value.rowCount < 0 || !Number.isSafeInteger(value.byteCount) || value.byteCount < 1 ||
      value.byteCount > secureCsvByteLimit || typeof value.csv !== 'string' || value.csv.length > value.byteCount ||
      typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) throw invalid();
  const bytes = new TextEncoder().encode(value.csv);
  if (bytes.length !== value.byteCount) throw invalid();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if ([...digest].map(byte => byte.toString(16).padStart(2,'0')).join('') !== value.sha256) throw invalid();
  return {schema:secureCsvSchema,actorId,assetId,previewAuditId,auditId:value.auditId,fileName:value.fileName,
    rowCount:value.rowCount,byteCount:value.byteCount,sha256:value.sha256,csv:value.csv};
}
