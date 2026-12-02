import { createHash } from "node:crypto";

export function contractFieldImpact(focus, downstream, edges, fields) {
  const changedFields = [...new Set(fields)].sort();
  const targets = new Map(downstream.filter(asset => asset.id !== focus.id).map(asset => [asset.id, asset]));
  const sourceIds = new Set([focus.id, ...targets.keys()]);
  const relevant = changedFields.length ? edges.filter(edge => sourceIds.has(edge.from) && targets.has(edge.to)) : [];
  const outgoing = new Map();
  for (const edge of relevant) {
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, []);
    outgoing.get(edge.from).push(edge);
  }

  const hits = new Map();
  const record = (edge, sourceField, kind, value) => {
    if (!hits.has(edge.to)) hits.set(edge.to, new Map());
    const ref = { sourceField, kind, value };
    hits.get(edge.to).set(JSON.stringify(ref), ref);
  };
  for (const sourceField of changedFields) {
    const queue = [{ assetId: focus.id, field: sourceField }], visited = new Set();
    for (let index = 0; index < queue.length; index++) {
      const { assetId, field } = queue[index];
      const key = JSON.stringify([assetId, field]);
      if (visited.has(key)) continue;
      visited.add(key);
      for (const edge of outgoing.get(assetId) ?? []) {
        const evidence = edge.fieldEvidence;
        if (!evidence) continue;
        for (const condition of evidence.conditions ?? []) {
          if (condition.source === field) record(edge, sourceField, "CONDITION", condition.kind);
        }
        for (const mapping of evidence.mappings) {
          if (mapping.source !== field) continue;
          record(edge, sourceField, "OUTPUT", mapping.target);
          queue.push({ assetId: edge.to, field: mapping.target });
        }
      }
    }
  }

  const references = [...hits.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([assetId, values]) => {
    const asset = targets.get(assetId);
    return { assetId, assetName: asset.businessName, assetKind: asset.kind, versionId: asset.versionId,
      fields: [...values.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value) };
  });
  const partialAssets = [...new Set(relevant.filter(edge => edge.fieldEvidence?.coverage !== "RECORDED").map(edge => edge.to))].sort();
  const bindings = relevant.map(edge => JSON.stringify([edge.id, edge.from, edge.to, edge.fieldEvidence])).sort();
  const bindingDigest = createHash("sha256").update(JSON.stringify([focus.id, focus.evidenceHash, changedFields, bindings])).digest("hex");
  return { scope: "RECORDED_FIELD_REFERENCES", bindingDigest, changedFields, references,
    partialAssets: partialAssets.map(id => ({ assetId: id, assetName: targets.get(id).businessName })) };
}
