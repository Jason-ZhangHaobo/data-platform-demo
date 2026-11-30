function csvCell(value) {
  const input = String(value ?? "");
  return /[",\r\n]/.test(input) ? `"${input.replaceAll('"', '""')}"` : input;
}

export function encodeReportCsv(rows) {
  return rows.map(row => row.map(csvCell).join(",")).join("\n") + "\n";
}

export function encodeSpreadsheetSafeCsv(rows) {
  return encodeReportCsv(rows.map(row => row.map(value => {
    if (typeof value !== "string" || /^-\d+(?:\.\d+)?$/.test(value)) return value;
    return /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  })));
}
