import { query } from "./db.js";
import { computeAgentActivity, rangeOf, TZ, MAX_MESSAGES } from "./agentReport.js";

// E11a: performance per channel and per source. Read only, no new table, never reads message text.
//
// Definitions (also written in MEMORY.md):
// - A chat belongs to the range when it was CREATED in the range (Malawi days, like C10).
//   Chats imported from the WhatsApp Business app history are left out.
// - Chat outcome: "assistant only" = nobody on staff replied in it; "with a person" = a staff
//   reply exists in it, or it is waiting for a person right now (status human). "Closed" = status
//   closed. There is no resolved flag, so closed is what resolution means here.
// - Response times reuse the C10 rules (computeAgentActivity): staff replies sent inside the
//   range, by the channel of the chat they were sent in. Waits over 24 hours are counted as
//   "over 24h" and left out of the median and average.
// - Leads: distinct customers with a lead_status who had a chat created in the range. Hot = hot.
// - Appointments: booked in the range. The channel is the chat's channel, else the customer's
//   first channel, else whatsapp.
// - Source: conversations.source.type (whatsapp_ad, website, telegram_link, direct) or "unknown".

export const CHANNEL_ORDER = ["whatsapp", "web", "telegram"];
export const CHANNEL_LABELS = { whatsapp: "WhatsApp", web: "Website chat", telegram: "Telegram" };
export const SOURCE_LABELS = {
  whatsapp_ad: "WhatsApp ad",
  website: "Website",
  telegram_link: "Telegram link",
  direct: "Direct",
  unknown: "Not known",
};
export const MAX_CHATS = 20000;

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

function median(list) {
  if (!list.length) return null;
  const a = [...list].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function blank() {
  return { chats: 0, assistantOnly: 0, withPerson: 0, closed: 0, customers: new Set(), leads: new Set(), hot: new Set() };
}

function addChat(acc, c, staffChats) {
  acc.chats += 1;
  if (staffChats.has(c.id) || c.status === "human") acc.withPerson += 1;
  else acc.assistantOnly += 1;
  if (c.status === "closed") acc.closed += 1;
  if (c.customer_id) {
    acc.customers.add(c.customer_id);
    if (c.lead_status) acc.leads.add(c.customer_id);
    if (c.lead_status === "hot") acc.hot.add(c.customer_id);
  }
}

function shape(acc) {
  return {
    chats: acc.chats,
    customers: acc.customers.size,
    assistantOnly: acc.assistantOnly,
    withPerson: acc.withPerson,
    withPersonPct: pct(acc.withPerson, acc.chats),
    closed: acc.closed,
    closedPct: pct(acc.closed, acc.chats),
    leads: acc.leads.size,
    hotLeads: acc.hot.size,
  };
}

// Pure.
// chats: [{ id, channel, status, customer_id, lead_status, source_type }]
// messageRows: [{ conversation_id, channel, sender, sent_by, created_at }] (staff chats, with lead-in history)
// priorStaff: Set of conversation ids that had a staff reply before fromMs
// appointments: [{ channel, n, cancelled }]
export function computeChannelReport({ chats, messageRows, priorStaff = new Set(), appointments = [], fromMs, toMs }) {
  // Response times per channel, by running the C10 engine on each channel's rows.
  const byChannelRows = new Map();
  for (const r of messageRows) {
    const ch = r.channel || "whatsapp";
    if (!byChannelRows.has(ch)) byChannelRows.set(ch, []);
    byChannelRows.get(ch).push(r);
  }
  const timing = new Map();
  for (const [ch, rows] of byChannelRows) {
    const act = computeAgentActivity(rows, { fromMs, toMs, priorStaff });
    timing.set(ch, act);
  }

  // Chats that have a staff reply anywhere in the loaded history (before or inside the range).
  const staffChats = new Set(priorStaff);
  for (const r of messageRows) if (r.sender === "owner") staffChats.add(String(r.conversation_id));

  const chans = new Map();
  const sources = new Map();
  const total = blank();
  for (const c of chats) {
    const ch = c.channel || "whatsapp";
    if (!chans.has(ch)) chans.set(ch, blank());
    addChat(chans.get(ch), c, staffChats);
    const src = c.source_type || "unknown";
    const key = `${ch}|${src}`;
    if (!sources.has(key)) sources.set(key, { channel: ch, source: src, acc: blank() });
    addChat(sources.get(key).acc, c, staffChats);
    addChat(total, c, staffChats);
  }

  const apptBy = new Map();
  let apptTotal = 0;
  let apptCancelled = 0;
  for (const a of appointments) {
    const ch = a.channel || "whatsapp";
    const n = Number(a.n) || 0;
    const x = Number(a.cancelled) || 0;
    const cur = apptBy.get(ch) || { n: 0, cancelled: 0 };
    cur.n += n;
    cur.cancelled += x;
    apptBy.set(ch, cur);
    apptTotal += n;
    apptCancelled += x;
  }

  const names = new Set([...chans.keys(), ...timing.keys(), ...apptBy.keys()]);
  const ordered = [...CHANNEL_ORDER.filter((c) => names.has(c)), ...[...names].filter((c) => !CHANNEL_ORDER.includes(c)).sort()];

  const channels = ordered.map((ch) => {
    const acc = chans.get(ch) || blank();
    const act = timing.get(ch);
    const first = act ? finish(act.first) : emptyTiming();
    const later = act ? finish(act.later) : emptyTiming();
    const ap = apptBy.get(ch) || { n: 0, cancelled: 0 };
    return {
      channel: ch,
      label: CHANNEL_LABELS[ch] || ch,
      ...shape(acc),
      staffReplies: act ? act.replies : 0,
      chatsAnswered: act ? act.chatsHandled : 0,
      first,
      later,
      appointments: ap.n,
      appointmentsCancelled: ap.cancelled,
    };
  });

  const sourceRows = [...sources.values()]
    .map((s) => ({ channel: s.channel, channelLabel: CHANNEL_LABELS[s.channel] || s.channel, source: s.source, label: SOURCE_LABELS[s.source] || s.source, ...shape(s.acc) }))
    .sort((a, b) => b.chats - a.chats || a.channelLabel.localeCompare(b.channelLabel) || a.label.localeCompare(b.label));

  return {
    totals: { ...shape(total), appointments: apptTotal, appointmentsCancelled: apptCancelled },
    channels,
    sources: sourceRows,
  };
}

function emptyTiming() {
  return { count: 0, over24h: 0, medianSeconds: null, avgSeconds: null, within5minPct: null, within1hPct: null };
}

function finish(s) {
  return {
    count: s.count,
    over24h: s.over24h,
    medianSeconds: s.counted ? Math.round(median(s.list) / 1000) : null,
    avgSeconds: s.counted ? Math.round(s.sumMs / s.counted / 1000) : null,
    within5minPct: pct(s.within5min, s.count),
    within1hPct: pct(s.within1h, s.count),
  };
}

const LEAD_MS = 2 * 86400000;

async function hasMessageSource(env) {
  try {
    const col = await query(env, "select 1 as ok from information_schema.columns where table_name = 'messages' and column_name = 'source' limit 1");
    return col.length > 0;
  } catch {
    return false;
  }
}

// Builds the whole report for one business. business_id comes from the caller (requireMember).
export async function buildChannelReport(env, businessId, days, nowMs = Date.now()) {
  const { fromMs, toMs, days: dayList } = rangeOf(days, nowMs);
  const fromIso = new Date(fromMs).toISOString();
  const toIso = new Date(toMs).toISOString();
  const leadIso = new Date(fromMs - LEAD_MS).toISOString();
  const notApp = (await hasMessageSource(env)) ? " and m.source is null" : "";

  const staffChats = `select distinct m.conversation_id from messages m
                       where m.business_id = $1::uuid and m.sender = 'owner'${notApp}
                         and m.created_at >= $2::timestamptz and m.created_at < $3::timestamptz`;

  const [chats, rows, prior, appts] = await Promise.all([
    query(
      env,
      `select c.id::text as id, c.channel, c.status, c.customer_id::text as customer_id, cu.lead_status,
              c.source->>'type' as source_type
         from conversations c
         left join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id
        where c.business_id = $1::uuid and c.created_at >= $2::timestamptz and c.created_at < $3::timestamptz
          and c.imported = false
        order by c.created_at
        limit ${MAX_CHATS}`,
      [businessId, fromIso, toIso]
    ),
    query(
      env,
      `select m.conversation_id::text as conversation_id, c.channel, m.sender, m.sent_by, m.created_at
         from messages m join conversations c on c.id = m.conversation_id and c.business_id = m.business_id
        where m.business_id = $1::uuid and m.created_at >= $4::timestamptz and m.created_at < $3::timestamptz
          and m.conversation_id in (${staffChats})
        order by m.conversation_id, m.created_at, m.id
        limit ${MAX_MESSAGES}`,
      [businessId, fromIso, toIso, leadIso]
    ),
    query(
      env,
      `select distinct m.conversation_id::text as conversation_id from messages m
        where m.business_id = $1::uuid and m.sender = 'owner'${notApp} and m.created_at < $2::timestamptz
          and m.conversation_id in (${staffChats})`,
      [businessId, fromIso, toIso]
    ),
    query(
      env,
      `select coalesce(c.channel, cu.first_channel, 'whatsapp') as channel, count(*) as n,
              count(*) filter (where a.status = 'cancelled') as cancelled
         from appointments a
         left join conversations c on c.id = a.conversation_id and c.business_id = a.business_id
         left join customers cu on cu.id = a.customer_id and cu.business_id = a.business_id
        where a.business_id = $1::uuid and a.created_at >= $2::timestamptz and a.created_at < $3::timestamptz
        group by 1`,
      [businessId, fromIso, toIso]
    ),
  ]);

  const report = computeChannelReport({
    chats,
    messageRows: rows,
    priorStaff: new Set(prior.map((r) => r.conversation_id)),
    appointments: appts,
    fromMs,
    toMs,
  });

  return {
    days,
    timezone: TZ,
    from: dayList[0],
    to: dayList[dayList.length - 1],
    ...report,
    truncated: chats.length >= MAX_CHATS || rows.length >= MAX_MESSAGES,
  };
}
