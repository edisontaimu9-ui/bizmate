import { query } from "./db.js";
import { toCsv } from "./csv.js";

// I5c: one row per chat as CSV: who, where, status and message counts. No message text.
// Times are Malawi time. The most recently active chats are kept when there are more than the cap.
const MAX_ROWS = 5000;
const at = (expr) => `to_char(${expr} at time zone 'Africa/Blantyre', 'YYYY-MM-DD HH24:MI')`;

export async function conversationsCsvFile(env, businessId) {
  const found = await query(env,
    "select cu.name, cu.whatsapp_number, c.channel, c.status, coalesce(nullif(u.display_name, ''), split_part(u.email, '@', 1)) as assigned, " +
    "coalesce(m.total, 0)::int as total, coalesce(m.from_customer, 0)::int as from_customer, coalesce(m.from_assistant, 0)::int as from_assistant, coalesce(m.from_team, 0)::int as from_team, " +
    `${at("m.first_at")} as first_message, ${at("m.last_at")} as last_message ` +
    "from conversations c join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id " +
    "left join users u on u.id = c.assigned_to " +
    "left join (select conversation_id, count(*) as total, count(*) filter (where sender = 'customer') as from_customer, " +
    "count(*) filter (where sender = 'assistant') as from_assistant, count(*) filter (where sender = 'owner') as from_team, " +
    "min(created_at) as first_at, max(created_at) as last_at from messages where business_id = $1::uuid group by conversation_id) m on m.conversation_id = c.id " +
    `where c.business_id = $1::uuid order by m.last_at desc nulls last, c.id limit ${MAX_ROWS + 1}`, [businessId]);
  const rows = found.slice(0, MAX_ROWS);
  const csv = toCsv(
    ["Customer", "Phone", "Channel", "Status", "Assigned to", "Messages", "From customer", "Automatic", "From team", "First message (Malawi time)", "Last message (Malawi time)"],
    rows.map((r) => [r.name, r.whatsapp_number, r.channel, r.status, r.assigned, r.total, r.from_customer, r.from_assistant, r.from_team, r.first_message, r.last_message]));
  return { csv, count: rows.length, truncated: found.length > MAX_ROWS };
}
