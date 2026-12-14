import { query } from "./db.js";
import { toCsv } from "./csv.js";

// J12: the questions the assistant could not answer (H6) as CSV, every status, same safety rules as F9.
// The page only lists the open ones; the file also shows what was answered or dismissed.
const MAX_ROWS = 5000;
const at = (col) => `to_char(${col} at time zone 'Africa/Blantyre', 'YYYY-MM-DD HH24:MI')`;

export const GAP_HEADERS = ["Question", "Times asked", "Status", "First asked", "Last asked"];

export async function gapsCsv(env, businessId) {
  const found = await query(env,
    `select question, times, status, ${at("first_asked_at")} as first_asked, ${at("last_asked_at")} as last_asked from knowledge_gaps ` +
    "where business_id = $1::uuid order by (status = 'open') desc, times desc, last_asked_at desc, id " +
    `limit ${MAX_ROWS + 1}`,
    [businessId]);
  const rows = found.slice(0, MAX_ROWS);
  const csv = toCsv(GAP_HEADERS, rows.map((r) => [r.question, r.times, r.status, r.first_asked, r.last_asked]));
  return { csv, count: rows.length, truncated: found.length > MAX_ROWS };
}
