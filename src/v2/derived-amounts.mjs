export const amountFields = Object.freeze(['holding_market_value', 'available_cash', 'total_assets']);

export function formatCents(cents) {
  const absolute = cents < 0n ? -cents : cents;
  return (cents < 0n ? '-' : '') + (absolute / 100n) + '.' + String(absolute % 100n).padStart(2,'0');
}

export function amountInCents(value) {
  if (typeof value !== "number" && typeof value !== "string") return;
  const match = /^(-?)(\d{1,38})(?:\.(\d{1,38}))?$/.exec(String(value));
  if (!match || /[1-9]/.test((match[3] ?? "").slice(2))) return;
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] ?? "").slice(0, 2).padEnd(2, "0"));
  if (typeof value === "number" && magnitude > BigInt(Number.MAX_SAFE_INTEGER)) return;
  return match[1] ? -magnitude : magnitude;
}

const rowFields = ["client_id", ...amountFields, "security_count"];
function count(value) {
  if (typeof value !== "number" && typeof value !== "string") return;
  const match = /^(\d{1,16})(?:\.0{1,38})?$/.exec(String(value));
  if (match && BigInt(match[1]) <= BigInt(Number.MAX_SAFE_INTEGER)) return BigInt(match[1]);
}

export function observedAssetRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 1000) return;
  const mapped = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== rowFields.length ||
        !rowFields.every(key => Object.hasOwn(row, key)) || typeof row.client_id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(row.client_id) || mapped.has(row.client_id)) return;
    const amounts = Object.fromEntries(amountFields.map(field => [field, amountInCents(row[field])]));
    const securities = count(row.security_count);
    if (Object.values(amounts).some(v => v === undefined) || securities === undefined ||
        amounts.holding_market_value + amounts.available_cash !== amounts.total_assets) return;
    mapped.set(row.client_id, { ...amounts, security_count: securities });
  }
  return mapped;
}

export function sumAssetRows(rows) {
  const result = { holding_market_value: 0n, available_cash: 0n, total_assets: 0n, security_count: 0n };
  for (const values of rows.values()) for (const field of Object.keys(result)) result[field] += values[field];
  return result;
}
