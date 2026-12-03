export function displayReportDimension(field, value, {numberedCustomers = false} = {}) {
  if (field === "position_id") return "******";
  if (field !== "client_id") return value;
  const ordinal = numberedCustomers ? /（[1-9]\d{0,8}）$/.exec(value)?.[0] ?? "" : "";
  const original = ordinal ? value.slice(0, -ordinal.length) : value;
  const label = original.length <= 4 ? "****" : `${original.slice(0, 3)}***${original.slice(-3)}`;
  return label + ordinal;
}

export function groupReportRows(field, rows) {
  const dimension = row => String(row[field] ?? "NULL");
  if (field !== "client_id") {
    const groups = Map.groupBy(rows, row => displayReportDimension(field, dimension(row)));
    return [...groups].sort(([first], [second]) => first.localeCompare(second, "zh-CN"));
  }

  const customers = Map.groupBy(rows, row => row[field] == null ? null : dimension(row));
  const labels = Map.groupBy([...customers.keys()].sort(), id => displayReportDimension(field, id ?? "NULL"));
  // Use the source identifiers only in memory. An ordinal distinguishes
  // collisions within this result without exposing any additional ID digits.
  return [...labels].sort(([first], [second]) => first.localeCompare(second, "zh-CN"))
    .flatMap(([label, ids]) => ids.map((id, index) => [
      ids.length === 1 ? label : `${label}（${index + 1}）`, customers.get(id),
    ]));
}
