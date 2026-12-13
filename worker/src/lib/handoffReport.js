import { query } from "./db.js";
import { rangeOf, dayOf } from "./agentReport.js";

// J2: handoffs and escalations, read from conversation_events (J1). Counts and times only, no message text.
// - A handoff is a chat moving to a person. "Step in" = staff took it themselves (reason staff or
//   replied_in_app); everything else is a chat that asked for, or needed, a person.
// - Pickup = the first staff message after the handoff and before the chat was returned or closed.
//   Step ins are left out of pickup times. "Never picked up" = returned or closed with no staff message.
// - Waiting now comes from the chats themselves, so it also covers chats older than J1.
// - Days are Malawi days. History starts when db/j1.sql was run.

export const MAX_HANDOFFS = 5000;
const STEP_IN = new Set(["staff", "replied_in_app"]);
export const REASONS = {
  assistant: "Assistant asked for a person",
  complaint: "Complaint",
  ai_failed: "Assistant could not answer",
  ai_limit: "AI reply limit reached",
  assistant_off: "Assistant switched off",
  keyword_rule: "Keyword rule",
  cart: "Catalogue cart",
  media: "Photo, voice note or file",
  offline_form: "Website offline form",
  staff: "Staff took over",
  replied_in_app: "Staff replied in WhatsApp",
  none: "Not recorded",
};

export const HANDOFF_SQL =
  "select h.reason, h.created_at, e.created_at as ended_at, s.created_at as replied_at from " +
  "(select id, conversation_id, reason, created_at from conversation_events where business_id = $1::uuid and type = 'handoff' " +
  "and created_at >= $2::timestamptz order by id desc limit " + MAX_HANDOFFS + ") h " +
  "left join lateral (select x.created_at from conversation_events x where x.conversation_id = h.conversation_id " +
  "and x.type in ('returned','closed') and x.id > h.id order by x.id limit 1) e on true " +
  "left join lateral (select m.created_at from messages m where m.conversation_id = h.conversation_id and m.sender = 'owner' " +
  "and m.created_at > h.created_at and (e.created_at is null or m.created_at <= e.created_at) order by m.created_at limit 1) s on true";

export const AUTO_SQL =
  "select count(*)::int as n from conversation_events where business_id = $1::uuid and type = 'returned' " +
  "and reason = 'auto_return' and created_at >= $2::timestamptz";

export const WAITING_SQL =
  "select count(*)::int as n, min(c.human_since) as oldest from conversations c where c.business_id = $1::uuid and c.status = 'human' " +
  "and not exists (select 1 from messages m where m.conversation_id = c.id and m.sender = 'owner' and m.created_at >= coalesce(c.human_since, c.created_at))";

function median(list) {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

export function computeHandoffs(rows, dayList) {
  const days = new Map(dayList.map((d) => [d, { day: d, handoffs: 0, stepIns: 0, pickedUp: 0, neverPickedUp: 0 }]));
  const reasons = new Map();
  const waits = [];
  const t = { handoffs: 0, stepIns: 0, pickedUp: 0, neverPickedUp: 0, stillOpen: 0 };
  for (const r of rows) {
    const at = new Date(r.created_at).getTime();
    const day = days.get(dayOf(at));
    if (!day) continue;
    const key = REASONS[r.reason] ? r.reason : "none";
    reasons.set(key, (reasons.get(key) || 0) + 1);
    if (STEP_IN.has(key)) {
      t.stepIns += 1;
      day.stepIns += 1;
      continue;
    }
    t.handoffs += 1;
    day.handoffs += 1;
    if (r.replied_at) {
      t.pickedUp += 1;
      day.pickedUp += 1;
      waits.push(Math.max(0, new Date(r.replied_at).getTime() - at) / 1000);
    } else if (r.ended_at) {
      t.neverPickedUp += 1;
      day.neverPickedUp += 1;
    } else t.stillOpen += 1;
  }
  return {
    totals: {
      ...t,
      medianPickupSeconds: median(waits),
      within5minPct: waits.length ? Math.round((waits.filter((s) => s <= 300).length / waits.length) * 1000) / 10 : null,
    },
    reasons: [...reasons].map(([reason, count]) => ({ reason, label: REASONS[reason], count })).sort((a, b) => b.count - a.count),
    days: [...days.values()],
  };
}

export async function buildHandoffReport(env, businessId, range) {
  const { fromMs, days } = rangeOf(range);
  const from = new Date(fromMs).toISOString();
  const [rows, auto, waiting] = await Promise.all([
    query(env, HANDOFF_SQL, [businessId, from]),
    query(env, AUTO_SQL, [businessId, from]),
    query(env, WAITING_SQL, [businessId]),
  ]);
  const report = computeHandoffs(rows, days);
  report.totals.autoReturned = Number(auto[0]?.n || 0);
  return {
    from: days[0],
    to: days[days.length - 1],
    truncated: rows.length >= MAX_HANDOFFS,
    waiting: { count: Number(waiting[0]?.n || 0), oldest: waiting[0]?.oldest || null },
    ...report,
  };
}
