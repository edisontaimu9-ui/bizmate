import { HttpError } from "./http.js";
import { scopeClause } from "./assignment.js";

const STATUSES = ["assistant", "human", "closed"];
const INTENTS = ["sales", "support", "complaint", "booking", "other"];
const VIEWS = ["all", "mine", "unassigned"];
const MAX_LIMIT = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Reads and checks ?q=&status=&intent=&tag=&view=&assignee=&number=&channel=&limit= for the conversations list.
// view: all (default), mine, unassigned. assignee: a team member's uid (owner and manager only, checked in the query builder).
export function parseConversationFilters(params) {
  const q = String(params.get("q") || "").trim().slice(0, 100);
  const status = String(params.get("status") || "").trim();
  const intent = String(params.get("intent") || "").trim();
  const tag = String(params.get("tag") || "").trim().slice(0, 50);
  if (status && !STATUSES.includes(status)) throw new HttpError("status must be assistant, human or closed", 422);
  if (intent && !INTENTS.includes(intent)) throw new HttpError("intent must be sales, support, complaint, booking or other", 422);
  const view = String(params.get("view") || "").trim();
  if (view && !VIEWS.includes(view)) throw new HttpError("view must be all, mine or unassigned", 422);
  const assignee = String(params.get("assignee") || "").trim().slice(0, 128);
  // D2: only the chats of one WhatsApp number (its whatsapp_numbers.id).
  const number = String(params.get("number") || "").trim();
  if (number && !UUID.test(number)) throw new HttpError("number must be a number id", 422);
  // E1: only the chats of one channel (conversations.channel), e.g. whatsapp.
  const channel = String(params.get("channel") || "").trim().toLowerCase();
  if (channel && !/^[a-z][a-z0-9_]{1,30}$/.test(channel)) throw new HttpError("channel must be a channel name", 422);
  let limit = Number.parseInt(params.get("limit") || "", 10);
  if (!Number.isFinite(limit) || limit < 1) limit = MAX_LIMIT;
  limit = Math.min(limit, MAX_LIMIT);
  return { q, status, intent, tag, view, assignee, number, channel, limit };
}

const likeEscape = (s) => s.replace(/[\\%_]/g, "\\$&");

// One query: conversations of this business joined to their customer.
// Search matches name, number, last message preview and any message text.
// viewer = { uid, role, cov } (cov = the agent's number coverage, D3, null for every number). An agent only ever gets chats assigned to them or to
// nobody, whatever the filters say. Without a viewer nothing is narrowed
// (kept so older callers still work).
export function buildConversationQuery(businessId, f, viewer = null) {
  const values = [businessId];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const where = ["c.business_id = $1"];
  if (viewer) {
    const scope = scopeClause(viewer.role, viewer.uid, "c", add, viewer.cov || null);
    if (scope) where.push(scope);
    if (f.view === "mine") where.push(`c.assigned_to = ${add(viewer.uid)}`);
    else if (f.view === "unassigned") where.push("c.assigned_to is null");
    // Filtering by person is for owner and manager. An agent's filter would only ever
    // narrow to themselves or nobody, so it is ignored for them.
    if (f.assignee && viewer.role !== "agent") where.push(`c.assigned_to = ${add(f.assignee)}`);
  }
  if (f.number) {
    // A chat with no number belongs to the business default, so the default number shows those too.
    const n = add(f.number);
    where.push(
      `(c.number_id = ${n} or (c.number_id is null and exists ` +
        `(select 1 from whatsapp_numbers wn where wn.id = ${n} and wn.business_id = c.business_id and wn.is_default)))`
    );
  }
  if (f.channel) where.push(`c.channel = ${add(f.channel)}`);
  if (f.status) where.push(`c.status = ${add(f.status)}`);
  if (f.intent) where.push(`c.intent = ${add(f.intent)}`);
  if (f.tag) where.push(`exists (select 1 from unnest(cu.tags) t where lower(t) = lower(${add(f.tag)}))`);
  if (f.q) {
    const like = add(`%${likeEscape(f.q)}%`);
    // An agent cannot search by number: matching on it would let them test guesses at a hidden number (C8).
    const byNumber = !viewer || viewer.role !== "agent";
    const terms = [
      // A name that is really a number is hidden from agents, so it cannot be searched either.
      byNumber ? `cu.name ilike ${like}` : `(cu.name ilike ${like} and length(regexp_replace(cu.name, '\\D', '', 'g')) < 7)`,
      ...(byNumber ? [`cu.whatsapp_number ilike ${like}`] : []),
      `c.last_message_preview ilike ${like}`,
      `exists (select 1 from messages m where m.conversation_id = c.id and m.business_id = c.business_id and m.text ilike ${like})`,
    ];
    // A typed number like 0998 706 971 should find +265998706971.
    const digits = f.q.replace(/[\s+()-]/g, "");
    if (byNumber && /^\d{4,}$/.test(digits)) {
      const tail = digits.replace(/^0+/, "");
      if (tail.length >= 4) terms.push(`cu.whatsapp_number like ${add(`%${likeEscape(tail)}%`)}`);
    }
    where.push(`(${terms.join(" or ")})`);
  }
  const limit = Math.min(Math.max(Math.floor(Number(f.limit) || MAX_LIMIT), 1), MAX_LIMIT);
  const text =
    `select c.*, to_jsonb(cu) as customer, ` +
    `case when c.assigned_to is null then null else coalesce(nullif(trim(au.display_name), ''), split_part(au.email, '@', 1), 'Team member') end as assigned_name ` +
    `from conversations c ` +
    `join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id ` +
    `left join users au on au.id = c.assigned_to ` +
    `where ${where.join(" and ")} order by c.last_message_at desc nulls last limit ${limit}`;
  return { text, values };
}
