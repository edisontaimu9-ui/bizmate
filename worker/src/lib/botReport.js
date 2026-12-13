import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";
import { planFor, limitOf } from "./planLimits.js";
import { monthStart } from "./aiUsage.js";

// J3: chatbot and AI report. Counts only, never message text. Malawi days.
// - Replies are chat messages tagged by J1 (messages.reply_kind), so history starts there. A reply
//   with pictures counts each message.
// - "Without a person": a chat with an automatic answer in the range (ai, keyword, flow, booking or
//   order) that is closed or quiet for 24 h, was never handed to a person and has no staff message.
//   It is not proof that the customer was helped.
// - Handoff after AI: a handoff (not a staff step in) whose last automatic reply before it was ai or fallback.

export const KINDS = {
  ai: "AI answers",
  fallback: "AI could not answer",
  keyword: "Keyword rules",
  flow: "Flows",
  booking: "Bookings",
  order: "Orders",
  system: "System messages",
  automation: "Follow-ups and reminders",
  external: "Sent by your own system",
};

export const REPLIES_SQL =
  "select to_char(m.created_at at time zone 'Africa/Blantyre', 'YYYY-MM-DD') as day, m.reply_kind as kind, count(*)::int as n " +
  "from messages m join conversations c on c.id = m.conversation_id " +
  "where c.business_id = $1::uuid and m.created_at >= $2::timestamptz and m.reply_kind is not null group by 1, 2";

export const CHATS_SQL =
  "with a as (select m.conversation_id as id from messages m join conversations c on c.id = m.conversation_id " +
  "where c.business_id = $1::uuid and not c.imported and m.created_at >= $2::timestamptz " +
  "and m.reply_kind in ('ai','keyword','flow','booking','order') group by 1) " +
  "select count(*)::int as answered, count(*) filter (where (c.status = 'closed' or c.last_message_at < now() - interval '24 hours') " +
  "and c.status <> 'human' " +
  "and not exists (select 1 from conversation_events e where e.conversation_id = c.id and e.type = 'handoff') " +
  "and not exists (select 1 from messages s where s.conversation_id = c.id and s.sender = 'owner'))::int as alone " +
  "from a join conversations c on c.id = a.id";

export const AFTER_AI_SQL =
  "select count(*)::int as n from conversation_events e where e.business_id = $1::uuid and e.type = 'handoff' " +
  "and e.created_at >= $2::timestamptz and coalesce(e.reason, '') not in ('staff','replied_in_app') " +
  "and (select m.reply_kind from messages m where m.conversation_id = e.conversation_id and m.reply_kind is not null " +
  "and m.created_at <= e.created_at order by m.created_at desc limit 1) in ('ai','fallback')";

export const GAPS_SQL =
  "select to_char(first_asked_at at time zone 'Africa/Blantyre', 'YYYY-MM-DD') as day, count(*)::int as n " +
  "from knowledge_gaps where business_id = $1::uuid and first_asked_at >= $2::timestamptz group by 1";

export function computeBot(replies, gaps, dayList) {
  const days = new Map(dayList.map((d) => [d, { day: d, ai: 0, fallback: 0, other: 0, gaps: 0 }]));
  const totals = new Map();
  for (const r of replies) {
    const d = days.get(r.day);
    if (!d || !KINDS[r.kind]) continue;
    totals.set(r.kind, (totals.get(r.kind) || 0) + Number(r.n));
    d[r.kind === "ai" || r.kind === "fallback" ? r.kind : "other"] += Number(r.n);
  }
  let newGaps = 0;
  for (const g of gaps) {
    const d = days.get(g.day);
    if (!d) continue;
    d.gaps = Number(g.n);
    newGaps += Number(g.n);
  }
  return {
    kinds: Object.keys(KINDS).filter((k) => totals.has(k)).map((k) => ({ kind: k, label: KINDS[k], count: totals.get(k) })),
    newGaps,
    days: [...days.values()],
  };
}

export async function buildBotReport(env, businessId, range) {
  const { fromMs, days } = rangeOf(range);
  const args = [businessId, new Date(fromMs).toISOString()];
  const [replies, chats, after, gaps, open, usage, plan] = await Promise.all([
    query(env, REPLIES_SQL, args),
    query(env, CHATS_SQL, args),
    query(env, AFTER_AI_SQL, args),
    query(env, GAPS_SQL, args),
    query(env, "select count(*)::int as n from knowledge_gaps where business_id = $1::uuid and status = 'open'", [businessId]),
    query(env, "select replies from ai_usage where business_id = $1::uuid and month = $2", [businessId, monthStart()]),
    planFor(env, businessId),
  ]);
  const answered = Number(chats[0]?.answered || 0);
  const alone = Number(chats[0]?.alone || 0);
  return {
    from: days[0],
    to: days[days.length - 1],
    chats: { answered, alone, alonePct: answered ? Math.round((alone / answered) * 1000) / 10 : null },
    handoffsAfterAi: Number(after[0]?.n || 0),
    openGaps: Number(open[0]?.n || 0),
    ai: { used: Number(usage[0]?.replies || 0), limit: limitOf(plan, "ai_replies") },
    ...computeBot(replies, gaps, days),
  };
}
