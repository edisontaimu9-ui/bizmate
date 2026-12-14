import { query } from "./db.js";
import { toCsv } from "./csv.js";

// J12: every scored lead of one business as CSV, same safety rules as F9 (formula prefix, quotes, CRLF;
// the page adds the BOM). Same people as the Leads page (lead_status is cleared on a merged-away profile),
// but all of them, not the newest 200. The answers column holds what the person told a flow.
const MAX_ROWS = 5000;
const at = (col) => `to_char(c.${col} at time zone 'Africa/Blantyre', 'YYYY-MM-DD HH24:MI')`;

export const LEAD_HEADERS = ["Name", "Phone", "Label", "Score", "Flow", "Labelled at", "First channel", "First source", "Source details", "Answers"];

const asText = (v) => (v && typeof v === "object" ? JSON.stringify(v) : v === null || v === undefined ? "" : String(v));

export async function leadsCsv(env, businessId) {
  const found = await query(env,
    "select c.name, c.whatsapp_number, c.lead_status, c.lead_score, c.lead_flow, c.collected, c.first_channel, c.first_source, c.first_source_details, " +
    `${at("lead_at")} as lead_at from customers c where c.business_id = $1::uuid and c.lead_status is not null ` +
    "order by (case c.lead_status when 'hot' then 0 when 'warm' then 1 else 2 end), c.lead_score desc nulls last, c.lead_at desc, c.id " +
    `limit ${MAX_ROWS + 1}`,
    [businessId]);
  const rows = found.slice(0, MAX_ROWS);
  const details = (d) => (d && typeof d === "object" && Object.keys(d).length ? JSON.stringify(d) : "");
  const answers = (c) => Object.entries(c && typeof c === "object" ? c : {}).map(([k, v]) => `${k}: ${asText(v)}`).join("; ");

  const csv = toCsv(LEAD_HEADERS, rows.map((r) => [
    r.name, r.whatsapp_number, r.lead_status, r.lead_score, r.lead_flow, r.lead_at,
    r.first_channel, r.first_source, details(r.first_source_details), answers(r.collected),
  ]));
  return { csv, count: rows.length, truncated: found.length > MAX_ROWS };
}
