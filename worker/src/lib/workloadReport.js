import { query } from "./db.js";
import { rangeOf, memberNames } from "./agentReport.js";

// J4: message volume, backlog and what each person did. Counts only, never message or note text.
// - In = from the customer. Out = from the assistant or staff. Imported history is left out.
// - Days and hours are Malawi time.
// - Backlog is now, not the range: open = not closed; waiting = with a person and the last message
//   is the customer's; unassigned = with a person and nobody assigned.
// - Per person: replies sent in BizMate, chats claimed (assigned to themself), chats closed, notes
//   written and orders they changed. Claims and closes start from J1.

const PHONE = "owner-phone";

export const VOLUME_SQL =
  "select to_char(m.created_at at time zone 'Africa/Blantyre', 'YYYY-MM-DD') as day, " +
  "extract(hour from m.created_at at time zone 'Africa/Blantyre')::int as hour, c.channel, " +
  "(m.sender = 'customer') as inbound, count(*)::int as n from messages m join conversations c on c.id = m.conversation_id " +
  "where c.business_id = $1::uuid and not c.imported and m.created_at >= $2::timestamptz " +
  "and coalesce(to_jsonb(m)->>'source', '') <> 'history' group by 1, 2, 3, 4";

export const BACKLOG_SQL =
  "select count(*)::int as open, count(*) filter (where c.status = 'human' and c.assigned_to is null)::int as unassigned, " +
  "count(*) filter (where c.status = 'human' and (select m.sender from messages m where m.conversation_id = c.id " +
  "order by m.created_at desc limit 1) = 'customer')::int as waiting " +
  "from conversations c where c.business_id = $1::uuid and c.status <> 'closed' and not c.imported";

export const ACTIVITY_SQL =
  "select uid, what, count(*)::int as n from (" +
  "select m.sent_by as uid, 'replies' as what from messages m join conversations c on c.id = m.conversation_id " +
  "where c.business_id = $1::uuid and m.sender = 'owner' and m.sent_by is not null and m.created_at >= $2::timestamptz " +
  "union all select actor, case when type = 'closed' then 'closes' else 'claims' end from conversation_events " +
  "where business_id = $1::uuid and created_at >= $2::timestamptz and (type = 'closed' or (type = 'assigned' and actor = to_user)) " +
  "union all select n.author_uid, 'notes' from conversation_notes n join conversations c on c.id = n.conversation_id " +
  "where c.business_id = $1::uuid and n.created_at >= $2::timestamptz " +
  "union all select actor_uid, 'orders' from (select distinct actor_uid, order_id from order_events " +
  "where business_id = $1::uuid and created_at >= $2::timestamptz) o" +
  ") x where uid is not null and uid not in ('system', 'auto') group by uid, what";

export function computeVolume(rows, dayList) {
  const days = new Map(dayList.map((d) => [d, { day: d, in: 0, out: 0 }]));
  const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, in: 0, out: 0 }));
  const channels = new Map();
  const totals = { in: 0, out: 0 };
  for (const r of rows) {
    const d = days.get(r.day);
    if (!d) continue;
    const k = r.inbound ? "in" : "out";
    const n = Number(r.n);
    if (!channels.has(r.channel)) channels.set(r.channel, { channel: r.channel, in: 0, out: 0 });
    totals[k] += n;
    d[k] += n;
    hours[Number(r.hour)][k] += n;
    channels.get(r.channel)[k] += n;
  }
  return { totals, days: [...days.values()], hours, channels: [...channels.values()] };
}

export function computePeople(rows) {
  const people = new Map();
  for (const r of rows) {
    if (!people.has(r.uid)) people.set(r.uid, { uid: r.uid, replies: 0, claims: 0, closes: 0, notes: 0, orders: 0 });
    people.get(r.uid)[r.what] = Number(r.n);
  }
  return [...people.values()];
}

export async function buildWorkloadReport(env, businessId, range) {
  const { fromMs, days } = rangeOf(range);
  const args = [businessId, new Date(fromMs).toISOString()];
  const [volume, backlog, activity] = await Promise.all([
    query(env, VOLUME_SQL, args),
    query(env, BACKLOG_SQL, [businessId]),
    query(env, ACTIVITY_SQL, args),
  ]);
  const people = computePeople(activity);
  const names = await memberNames(env, businessId, people.map((p) => p.uid));
  return {
    from: days[0],
    to: days[days.length - 1],
    backlog: backlog[0] || { open: 0, unassigned: 0, waiting: 0 },
    people: people
      .map((p) => ({ ...p, name: p.uid === PHONE ? "Owner (own phone)" : names.get(p.uid)?.name || "Former team member" }))
      .sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name)),
    ...computeVolume(volume, days),
  };
}
