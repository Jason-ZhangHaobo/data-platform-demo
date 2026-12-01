import { layoutTokens } from "./sql-repair-progress.mjs";

export function checkedPositionProjection(value, fields) {
  if (typeof value !== "string" || value.length > 1200)
    throw new Error("Invalid authorized position projection");
  const sql = value.trim().replace(/;$/, "").trimEnd();
  const tokens = layoutTokens(sql);
  if (tokens?.[0]?.[0].toUpperCase() !== "SELECT")
    throw new Error("Invalid authorized position projection");
  const words = tokens.map(([token]) => token.toUpperCase());
  const from = words.indexOf("FROM");
  const tail = words.slice(from + 1);
  const alias = /^[A-Z_][A-Z0-9_]*$/;
  const selectedPositions = tail[0] === "AUTHORIZED_POSITIONS" || tail[0] === "`AUTHORIZED_POSITIONS`";
  if (from < 2 || words.lastIndexOf("FROM") !== from || words.lastIndexOf("SELECT") !== 0 || !selectedPositions ||
      !(tail.length === 1 || tail.length === 2 && alias.test(tail[1]) ||
        tail.length === 3 && tail[1] === "AS" && alias.test(tail[2])))
    throw new Error("Invalid authorized position source");
  const qualifier = tail.length === 1 ? "AUTHORIZED_POSITIONS" : tail.at(-1);
  const columns = words.slice(1, from).join(" ").split(",").map(part => {
    const projection = part.trim().split(" . ");
    if (projection.length > 2 || projection.length === 2 && projection[0] !== qualifier)
      throw new Error("Invalid authorized position column");
    return projection.at(-1).replace(/^`([A-Z0-9_]+)`$/, "$1");
  });
  if (columns.length !== fields.length || !fields.every(column => columns.includes(column.toUpperCase())))
    throw new Error("Invalid authorized position columns");
  if (tokens.some(([token]) => token === ";" || token.startsWith("--") || token.startsWith("/*")))
    throw new Error("Invalid authorized position delimiter");
  return sql;
}
