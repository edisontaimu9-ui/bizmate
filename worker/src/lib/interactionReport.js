import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";

// J5: customer engagement and interaction. Counts only, never message text.
// - A customer is ACTIVE when they sent at least one message in the range. Imported history chats and
//   history messages are left out. Merged-away profiles are not counted (their chats sit on the kept one).
// - NEW = their first message in BizMate is inside the range; RETURNING = they wrote before the range too.
// - QUIET = wrote before, but nothing from them for 30, 60 or 90 days (as of now, not the range). The
//   opted in number says how many of them BizMate may message with a template.
// - Chats started: per channel; "first chat" = the customer had no earlier chat.
// - Consent: now (all contacts) and in the range. Only a person's latest opt in and latest opt out are
//   stored, so a person who opted in, out and in again shows once.
// - Taps vs typed: messages.input_kind (tap, typed) is stored from the J5 update on WhatsApp and Telegram.
//   Older messages and website chat have none and are counted as "not recorded". Pictures, voice notes,
//   videos and documents are counted apart.
// - Days are Malawi days.

const DAY_MS = 86400000;
const ENDED = "not c.imported and m.sender = 'customer' and coalesce(to_jsonb(m)->>'source', '') <> 'history'";

export const PEOPLE_SQL =
  "with p as (select c.customer_id, min(m.created_at) as first_in, max(m.created_at) as last_in, " +
  "count(*) filter (where m.created_at >= $2::timestamptz)::int as in_range from messages m " +
  "join conversations c on c.id = m.conversation_id where c.business_id = $1::uuid and " + ENDED + " group by c.customer_id) " +
  "select count(*)::int as ever, " +
  "count(*) filter (where p.in_range > 0)::int as active, " +
  "count(*) filter (where p.in_range > 0 and p.first_in >= $2::timestamptz)::int as new_customers, " +
  "count(*) filter (where p.in_range = 1)::int as one_message, " +
  "count(*) filter (where p.in_range between 2 and 4)::int as few_messages, " +
  "count(*) filter (where p.in_range >= 5)::int as many_messages, " +
  "coalesce(sum(p.in_range) filter (where p.in_range > 0), 0)::int as messages, " +
  "count(*) filter (where p.last_in < $3::timestamptz)::int as quiet_30, " +
  "count(*) filter (where p.last_in < $3::timestamptz and cu.opt_in_status = 'opted_in')::int as quiet_30_in, " +
  "count(*) filter (where p.last_in < $4::timestamptz)::int as quiet_60, " +
  "count(*) filter (where p.last_in < $4::timestamptz and cu.opt_in_status = 'opted_in')::int as quiet_60_in, " +
  "count(*) filter (where p.last_in < $5::timestamptz)::int as quiet_90, " +
  "count(*) filter (where p.last_in < $5::timestamptz and cu.opt_in_status = 'opted_in')::int as quiet_90_in " +
  "from p join customers cu on cu.id = p.customer_id where cu.merged_into is null";

export const CONSENT_SQL =
  "select count(*)::int as total, " +
  "count(*) filter (where opt_in_status = 'opted_in')::int as opted_in, " +
  "count(*) filter (where opt_in_status = 'opted_out')::int as opted_out, " +
  "count(*) filter (where opt_in_status not in ('opted_in', 'opted_out'))::int as unknown, " +
  "count(*) filter (where opt_in_at >= $2::timestamptz)::int as ins_range, " +
  "count(*) filter (where opted_out_at >= $2::timestamptz)::int as outs_range " +
  "from customers where business_id = $1::uuid and merged_into is null";

export const SOURCES_SQL =
  "select left(coalesce(nullif(trim(opt_in_source), ''), 'not recorded'), 40) as source, count(*)::int as n " +
  "from customers where business_id = $1::uuid and merged_into is null and opt_in_at >= $2::timestamptz " +
  "group by 1 order by 2 desc, 1 limit 8";

export const CHATS_SQL =
  "select coalesce(c.channel, 'whatsapp') as channel, count(*)::int as chats, " +
  "count(*) filter (where not exists (select 1 from conversations o where o.customer_id = c.customer_id and o.id <> c.id " +
  "and not o.imported and o.created_at < c.created_at))::int as first_chat " +
  "from conversations c where c.business_id = $1::uuid and not c.imported and c.created_at >= $2::timestamptz group by 1";

export const INPUT_SQL =
  "select count(*) filter (where m.input_kind = 'tap')::int as tap, count(*) filter (where m.input_kind = 'typed')::int as typed, " +
  "count(*) filter (where m.input_kind is null and m.media_type is not null)::int as media, " +
  "count(*) filter (where m.input_kind is null and m.media_type is null)::int as other, " +
  "(select to_char(min(x.created_at) at time zone 'Africa/Blantyre', 'YYYY-MM-DD') from messages x where x.business_id = $1::uuid and x.input_kind is not null) as since " +
  "from messages m join conversations c on c.id = m.conversation_id where c.business_id = $1::uuid and " + ENDED + " and m.created_at >= $2::timestamptz";

export const DAYS_SQL =
  "select to_char(m.created_at at time zone 'Africa/Blantyre', 'YYYY-MM-DD') as day, count(distinct c.customer_id)::int as active " +
  "from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id " +
  "where c.business_id = $1::uuid and cu.merged_into is null and " + ENDED + " and m.created_at >= $2::timestamptz group by 1";

const n = (v) => Number(v) || 0;

export function computePeople(row) {
  const r = row || {};
  const active = n(r.active);
  return {
    ever_messaged: n(r.ever),
    active,
    new: n(r.new_customers),
    returning: Math.max(0, active - n(r.new_customers)),
    one_message: n(r.one_message),
    few_messages: n(r.few_messages),
    many_messages: n(r.many_messages),
    avg_messages: active ? Math.round((n(r.messages) / active) * 10) / 10 : null,
    quiet: [
      { days: 30, total: n(r.quiet_30), opted_in: n(r.quiet_30_in) },
      { days: 60, total: n(r.quiet_60), opted_in: n(r.quiet_60_in) },
      { days: 90, total: n(r.quiet_90), opted_in: n(r.quiet_90_in) },
    ],
  };
}

export function computeChats(rows) {
  const by = (rows || []).map((r) => ({ channel: r.channel, chats: n(r.chats), first: n(r.first_chat), returning: Math.max(0, n(r.chats) - n(r.first_chat)) }));
  const chats = by.reduce((s, r) => s + r.chats, 0);
  const first = by.reduce((s, r) => s + r.first, 0);
  return { total: chats, first, returning: chats - first, by_channel: by.sort((a, b) => b.chats - a.chats) };
}

export function computeInput(row) {
  const r = row || {};
  const tap = n(r.tap);
  const typed = n(r.typed);
  return { tap, typed, media: n(r.media), other: n(r.other), tap_share: tap + typed ? Math.round((tap / (tap + typed)) * 1000) / 10 : null, since: r.since || null };
}

export async function buildInteractionReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, days } = rangeOf(range, nowMs);
  const from = new Date(fromMs).toISOString();
  const ago = (d) => new Date(nowMs - d * DAY_MS).toISOString();
  const [people, consent, sources, chats, input, perDay] = await Promise.all([
    query(env, PEOPLE_SQL, [businessId, from, ago(30), ago(60), ago(90)]),
    query(env, CONSENT_SQL, [businessId, from]),
    query(env, SOURCES_SQL, [businessId, from]),
    query(env, CHATS_SQL, [businessId, from]),
    query(env, INPUT_SQL, [businessId, from]),
    query(env, DAYS_SQL, [businessId, from]),
  ]);
  const c = consent[0] || {};
  const peopleOut = computePeople(people[0]);
  const byDay = new Map(perDay.map((r) => [r.day, n(r.active)]));
  const contacts = n(c.total);
  return {
    from: days[0],
    to: days[days.length - 1],
    customers: { ...peopleOut, contacts, never_messaged: Math.max(0, contacts - peopleOut.ever_messaged) },
    chats: computeChats(chats),
    consent: {
      opted_in: n(c.opted_in),
      opted_out: n(c.opted_out),
      unknown: n(c.unknown),
      opt_ins: n(c.ins_range),
      opt_outs: n(c.outs_range),
      sources: sources.map((s) => ({ source: s.source, n: n(s.n) })),
    },
    input: computeInput(input[0]),
    days: days.map((d) => ({ day: d, active: byDay.get(d) || 0 })),
  };
}
