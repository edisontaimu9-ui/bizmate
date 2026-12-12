import { query } from "./db.js";
import { toCsv } from "./csv.js";

// I5a: every contact of one business as CSV (profiles merged into another are part of that one).
const MAX_ROWS = 5000;
const at = (col) => `to_char(c.${col} at time zone 'Africa/Blantyre', 'YYYY-MM-DD HH24:MI')`;

export const CONTACT_HEADERS = [
  "Phone", "Name", "Tags", "Opt in status", "Opted in at", "Opt in source", "Opted out at",
  "First channel", "First source", "Source details", "Other channels", "First seen", "Last message",
];

export async function contactsCsv(env, businessId) {
  const found = await query(env,
    "select c.whatsapp_number, c.name, c.tags, c.custom_fields, c.opt_in_status, c.opt_in_source, c.first_channel, c.first_source, c.first_source_details, " +
    `${at("opt_in_at")} as opt_in_at, ${at("opted_out_at")} as opted_out_at, ${at("first_seen_at")} as first_seen, ${at("last_message_at")} as last_message, ` +
    "(select string_agg(distinct i.channel, '; ') from customer_identities i where i.business_id = c.business_id and i.customer_id = c.id and i.channel <> 'whatsapp') as other_channels " +
    `from customers c where c.business_id = $1::uuid and c.merged_into is null order by c.first_seen_at desc, c.id limit ${MAX_ROWS + 1}`,
    [businessId]);
  const rows = found.slice(0, MAX_ROWS);

  // One column per custom field name used by anyone.
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.custom_fields || {})))].sort();
  const names = keys.map((k) => (CONTACT_HEADERS.some((h) => h.toLowerCase() === k.toLowerCase()) ? `${k} (custom)` : k));
  const details = (d) => (d && typeof d === "object" && Object.keys(d).length ? JSON.stringify(d) : "");

  const csv = toCsv([...CONTACT_HEADERS, ...names], rows.map((r) => [
    r.whatsapp_number, r.name, (r.tags || []).join("; "), r.opt_in_status, r.opt_in_at, r.opt_in_source, r.opted_out_at,
    r.first_channel, r.first_source, details(r.first_source_details), r.other_channels, r.first_seen, r.last_message,
    ...keys.map((k) => (Object.hasOwn(r.custom_fields || {}, k) ? r.custom_fields[k] : "")),
  ]));
  return { csv, count: rows.length, truncated: found.length > MAX_ROWS };
}
