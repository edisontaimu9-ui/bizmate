// CSV safety, same rules as the sales report (F9): a cell starting with = + - @ would run as a formula
// in Excel or Sheets, so it gets a leading '. Quotes are doubled, lines end with CRLF. The page adds the BOM.
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (headers, rows) => [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
