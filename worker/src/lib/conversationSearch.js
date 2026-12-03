import { HttpError } from "./http.js";

const STATUSES = ["assistant", "human", "closed"];
const INTENTS = ["sales", "support", "complaint", "booking", "other"];
const MAX_LIMIT = 500;

// Reads and checks ?q=&status=&intent=&tag=&limit= for the conversations list.
export function parseConversationFilters(params) {
  const q = String(params.get("q") || "").trim().slice(0, 100);
  const status = String(params.get("status") || "").trim();
  const intent = String(params.get("intent") || "").trim();
  const tag = String(params.get("tag") || "").trim().slice(0, 50);
  if (status && !STATUSES.includes(status)) throw new HttpError("status must be assistant, human or closed", 422);
  if (intent && !INTENTS.includes(intent)) throw new HttpError("intent must be sales, support, complaint, booking or other", 422);
  let limit = Number.parseInt(params.get("limit") || "", 10);
  if (!Number.isFinite(limit) || limit < 1) limit = MAX_LIMIT;
  limit = Math.min(limit, MAX_LIMIT);
  return { q, status, intent, tag, limit };
}

const likeEscape = (s) => s.replace(/[\\%_]/g, "\\$&");

// One query: conversations of this business joined to their customer.
// Search matches name, number, last message preview and any message text.
export function buildConversationQuery(businessId, f) {
  const values = [businessId];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const where = ["c.business_id = $1"];
  if (f.status) where.push(`c.status = ${add(f.status)}`);
  if (f.intent) where.push(`c.intent = ${add(f.intent)}`);
  if (f.tag) where.push(`exists (select 1 from unnest(cu.tags) t where lower(t) = lower(${add(f.tag)}))`);
  if (f.q) {
    const like = add(`%${likeEscape(f.q)}%`);
    const terms = [
      `cu.name ilike ${like}`,
      `cu.whatsapp_number ilike ${like}`,
      `c.last_message_preview ilike ${like}`,
      `exists (select 1 from messages m where m.conversation_id = c.id and m.business_id = c.business_id and m.text ilike ${like})`,
    ];
    // A typed number like 0998 706 971 should find +265998706971.
    const digits = f.q.replace(/[\s+()-]/g, "");
    if (/^\d{4,}$/.test(digits)) {
      const tail = digits.replace(/^0+/, "");
      if (tail.length >= 4) terms.push(`cu.whatsapp_number like ${add(`%${likeEscape(tail)}%`)}`);
    }
    where.push(`(${terms.join(" or ")})`);
  }
  const limit = Math.min(Math.max(Math.floor(Number(f.limit) || MAX_LIMIT), 1), MAX_LIMIT);
  const text =
    `select c.*, to_jsonb(cu) as customer from conversations c ` +
    `join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id ` +
    `where ${where.join(" and ")} order by c.last_message_at desc nulls last limit ${limit}`;
  return { text, values };
}
