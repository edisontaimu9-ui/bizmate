import { query } from "./db.js";
import { personName } from "./assignment.js";

// C10: response time and agent reports, worked out from message timestamps.
// Read-only. Needs messages.sent_by (C6). No new table.
//
// Definitions (also written in MEMORY.md):
// - A staff reply is a message with sender 'owner' (dashboard replies carry sent_by,
//   replies typed on the owner's own phone and replies from before C6 do not).
// - The assistant's own messages are ignored. They never count as a response.
// - A customer "run" is a block of customer messages in a row, with nothing from the
//   assistant or staff between them. A staff reply that follows a run is a RESPONSE;
//   its wait is the staff reply time minus the START of the latest run before it.
//   (If the assistant answered in between, the clock starts at the customer's latest
//   message after that, or at the message that triggered the handover when there is none.)
// - FIRST response = the first staff reply ever in that chat. LATER reply = a response
//   in a chat that already had a staff reply. A staff reply with no customer message
//   before it (a follow-up) is counted as a reply but is not a response sample.
// - Waits over 24 hours are counted as "over 24h" and left out of the average and
//   median (a person who chimed in a day later is not a slow reply). Share within 5
//   minutes and within 1 hour use all responses.
// - Days are Malawi days (Africa/Blantyre, UTC+2 all year).

export const TZ = "Africa/Blantyre";
export const RANGES = [7, 30, 90];
export const MAX_MESSAGES = 60000;
export const OWNER_PHONE_KEY = "owner-phone"; // staff replies with no sent_by
const LEAD_MS = 2 * 86400000; // history before the range, so a wait that began the day before is seen
const OVER_MS = 24 * 3600000;
const FIVE_MIN = 5 * 60000;
const ONE_HOUR = 3600000;

const dayFmt = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ });
export function dayOf(ms) {
  return dayFmt.format(new Date(ms));
}

// The first instant of the Malawi day `days - 1` days before today, and the list of days.
export function rangeOf(days, nowMs = Date.now()) {
  const today = dayOf(nowMs);
  const [y, m, d] = today.split("-").map(Number);
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) dayList.push(new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10));
  const fromMs = new Date(`${dayList[0]}T00:00:00+02:00`).getTime();
  // toMs: the end of today (Malawi), so nothing after the last listed day is read.
  const toMs = new Date(`${dayList[dayList.length - 1]}T00:00:00+02:00`).getTime() + 86400000;
  return { fromMs, toMs, days: dayList };
}

function blankStats() {
  return { count: 0, counted: 0, over24h: 0, within5min: 0, within1h: 0, sumMs: 0, list: [] };
}

function addWait(s, ms) {
  s.count += 1;
  if (ms <= FIVE_MIN) s.within5min += 1;
  if (ms <= ONE_HOUR) s.within1h += 1;
  if (ms > OVER_MS) {
    s.over24h += 1;
    return;
  }
  s.counted += 1;
  s.sumMs += ms;
  s.list.push(ms);
}

function median(list) {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

function finishStats(s) {
  return {
    count: s.count,
    over24h: s.over24h,
    avgSeconds: s.counted ? Math.round(s.sumMs / s.counted / 1000) : null,
    medianSeconds: s.counted ? Math.round(median(s.list) / 1000) : null,
    within5minPct: pct(s.within5min, s.count),
    within1hPct: pct(s.within1h, s.count),
  };
}

// Pure. rows: [{ conversation_id, sender, sent_by, created_at }] in any order.
// priorStaff: Set of conversation ids that had a staff reply before fromMs.
// Returns per person buckets keyed by sent_by (or OWNER_PHONE_KEY) and per day.
export function computeAgentActivity(rows, { fromMs, toMs = Infinity, priorStaff = new Set() }) {
  const byConv = new Map();
  for (const r of rows) {
    const t = new Date(r.created_at).getTime();
    if (Number.isNaN(t)) continue;
    const id = String(r.conversation_id);
    if (!byConv.has(id)) byConv.set(id, []);
    byConv.get(id).push({ t, sender: r.sender, by: r.sent_by ? String(r.sent_by) : null, seq: byConv.get(id).length });
  }

  const people = new Map(); // key -> { replies, chats:Set, first:stats, later:stats }
  const days = new Map(); // date -> { replies, chats:Set, byPerson: Map(key -> {replies, chats:Set}) }
  const allChats = new Set();
  const firstAll = blankStats();
  const laterAll = blankStats();
  let replies = 0;

  const person = (k) => {
    if (!people.has(k)) people.set(k, { replies: 0, chats: new Set(), first: blankStats(), later: blankStats() });
    return people.get(k);
  };
  const dayRec = (date) => {
    if (!days.has(date)) days.set(date, { replies: 0, chats: new Set(), by: new Map() });
    return days.get(date);
  };

  for (const [cid, list] of byConv) {
    list.sort((a, b) => a.t - b.t || a.seq - b.seq);
    let runStart = null; // start of the latest customer run nobody from staff has answered
    let prevSender = null;
    let staffSeen = priorStaff.has(cid);
    for (const m of list) {
      if (m.sender === "customer") {
        if (prevSender !== "customer") runStart = m.t;
      } else if (m.sender === "owner") {
        const inRange = m.t >= fromMs && m.t < toMs;
        const key = m.by || OWNER_PHONE_KEY;
        if (inRange) {
          const p = person(key);
          p.replies += 1;
          p.chats.add(cid);
          allChats.add(cid);
          replies += 1;
          const d = dayRec(dayOf(m.t));
          d.replies += 1;
          d.chats.add(cid);
          if (!d.by.has(key)) d.by.set(key, { replies: 0, chats: new Set() });
          const dp = d.by.get(key);
          dp.replies += 1;
          dp.chats.add(cid);
          if (runStart !== null) {
            const wait = Math.max(0, m.t - runStart);
            const isFirst = !staffSeen;
            addWait(isFirst ? p.first : p.later, wait);
            addWait(isFirst ? firstAll : laterAll, wait);
          }
        }
        runStart = null;
        staffSeen = true;
      }
      // assistant messages are ignored on purpose
      prevSender = m.sender;
    }
  }
  return { people, days, chatsHandled: allChats.size, replies, first: firstAll, later: laterAll };
}

export async function memberNames(env, businessId, keys) {
  const out = new Map();
  const members = await query(
    env,
    `select m.uid, m.role, u.display_name, u.email
       from business_members m left join users u on u.id = m.uid
      where m.business_id = $1::uuid`,
    [businessId]
  );
  for (const m of members) out.set(m.uid, { name: personName(m.display_name, m.email), role: m.role, current: true });
  const extra = keys.filter((k) => k !== OWNER_PHONE_KEY && !out.has(k));
  if (extra.length) {
    const rows = await query(env, `select id, display_name, email from users where id = any($1::text[])`, [extra]);
    for (const u of rows) out.set(u.id, { name: personName(u.display_name, u.email), role: null, current: false });
  }
  return out;
}

// Builds the whole report for one business. Never touches message text.
// E11c: channel (whatsapp, web, telegram) limits the report to staff replies in chats of that channel.
// null keeps the report exactly as before.
export async function buildAgentReport(env, businessId, days, nowMs = Date.now(), channel = null) {
  const { fromMs, toMs, days: dayList } = rangeOf(days, nowMs);
  const fromIso = new Date(fromMs).toISOString();
  const leadIso = new Date(fromMs - LEAD_MS).toISOString();
  const toIso = new Date(toMs).toISOString();

  // D7/D8: messages mirrored from the WhatsApp Business app or imported from its history are
  // not staff work done in BizMate, so they are left out (when the column exists yet).
  let notApp = "";
  try {
    const col = await query(env, "select 1 as ok from information_schema.columns where table_name = 'messages' and column_name = 'source' limit 1");
    if (col.length) notApp = " and source is null";
  } catch {
    notApp = "";
  }
  // n = the placeholder number of the channel value in the query that uses this text.
  const staffChats = (n) => `select distinct conversation_id from messages
                       where business_id = $1::uuid and sender = 'owner'${notApp} and created_at >= $2::timestamptz and created_at < $3::timestamptz${
                         channel ? ` and conversation_id in (select id from conversations where business_id = $1::uuid and channel = $${n})` : ""
                       }`;
  const [rows, prior] = await Promise.all([
    query(
      env,
      `select conversation_id::text as conversation_id, sender, sent_by, created_at
         from messages
        where business_id = $1::uuid and created_at >= $4::timestamptz and created_at < $3::timestamptz
          and conversation_id in (${staffChats(5)})
        order by conversation_id, created_at, id
        limit ${MAX_MESSAGES}`,
      channel ? [businessId, fromIso, toIso, leadIso, channel] : [businessId, fromIso, toIso, leadIso]
    ),
    query(
      env,
      `select distinct conversation_id::text as conversation_id from messages
        where business_id = $1::uuid and sender = 'owner'${notApp} and created_at < $2::timestamptz
          and conversation_id in (${staffChats(4)})`,
      channel ? [businessId, fromIso, toIso, channel] : [businessId, fromIso, toIso]
    ),
  ]);

  const act = computeAgentActivity(rows, { fromMs, toMs, priorStaff: new Set(prior.map((r) => r.conversation_id)) });
  const names = await memberNames(env, businessId, [...act.people.keys()]);

  const shape = (key) => {
    const p = act.people.get(key);
    const info = key === OWNER_PHONE_KEY ? { name: "Owner (own phone and older replies)", role: "owner", current: true } : names.get(key) || { name: "Former team member", role: null, current: false };
    return {
      uid: key === OWNER_PHONE_KEY ? null : key,
      key,
      name: info.name,
      role: info.role,
      current: info.current,
      chatsHandled: p ? p.chats.size : 0,
      replies: p ? p.replies : 0,
      first: finishStats(p ? p.first : blankStats()),
      later: finishStats(p ? p.later : blankStats()),
    };
  };

  // Everyone on the team today (even with no replies), then anyone who replied and has since left.
  const keys = [...names.entries()].filter(([, v]) => v.current).map(([k]) => k);
  for (const k of act.people.keys()) if (!keys.includes(k)) keys.push(k);
  const agents = keys.map(shape).sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name));

  const perDay = dayList.map((date) => {
    const d = act.days.get(date);
    return {
      date,
      chatsHandled: d ? d.chats.size : 0,
      replies: d ? d.replies : 0,
      byPerson: d
        ? [...d.by.entries()].map(([key, v]) => ({ key, name: shape(key).name, chatsHandled: v.chats.size, replies: v.replies })).sort((a, b) => b.replies - a.replies || a.name.localeCompare(b.name))
        : [],
    };
  });

  return {
    days,
    channel,
    timezone: TZ,
    from: dayList[0],
    to: dayList[dayList.length - 1],
    totals: { chatsHandled: act.chatsHandled, replies: act.replies, first: finishStats(act.first), later: finishStats(act.later) },
    agents,
    perDay,
    truncated: rows.length >= MAX_MESSAGES,
  };
}
