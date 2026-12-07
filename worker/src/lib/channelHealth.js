import { query } from "./db.js";
import { queryWithNumbers } from "./numberLookup.js";
import { tgCall, botByBusiness } from "./telegram.js";

// E11b: one health row per connected channel. Read only, no new table, no alerts, nothing stored.
// A request does at most 2 Telegram calls (getMe, getWebhookInfo) and no Meta call: WhatsApp rows
// come from the checks D4 already stores (checked_at tells how old they are).
//
// Levels: green (fine), yellow (look at it), red (act now), unknown (never checked), off (set up
// but switched off). "credential valid" is token_ok for WhatsApp and getMe for Telegram; the
// website chat has no credential.
//
// Failed sends: only WhatsApp template sends are recorded when they fail (template_sends). A failed
// Telegram or website chat send leaves nothing stored (E3), so those rows say so instead of
// pretending there were none (failed_send_tracked false).

const LEVEL_RANK = { red: 3, yellow: 2, unknown: 1, green: 0, off: -1 };
const ISO = (col) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

function cut(v, n) {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim() : "";
  return s ? s.slice(0, n) : null;
}

export function worstLevel(levels) {
  let best = "off";
  for (const l of levels) if ((LEVEL_RANK[l] ?? 1) > (LEVEL_RANK[best] ?? 1)) best = l;
  return levels.length ? best : "off";
}

// Pure. info = getWebhookInfo result, expectedUrl = the URL this Worker registered.
// me = "ok" | "token" (Telegram rejected the token) | "unreachable".
export function judgeTelegram({ me, info, expectedUrl, nowMs = Date.now() }) {
  const reasons = [];
  let level = "green";
  const bump = (to, why) => {
    reasons.push(why);
    if (to === "red" || (to === "yellow" && level === "green")) level = to;
  };
  if (me === "token") {
    bump("red", "Telegram rejected the bot token. Reconnect the bot.");
    return { level, reasons };
  }
  if (me === "unreachable" || !info) {
    return { level: "unknown", reasons: ["Could not reach Telegram just now."] };
  }
  if (!info.url) bump("red", "The Telegram webhook is not set. Press Update connection.");
  else if (expectedUrl && info.url !== expectedUrl) bump("red", "The Telegram webhook points somewhere else. Press Update connection.");
  const errAt = Number(info.last_error_date) * 1000;
  if (info.last_error_message && errAt && nowMs - errAt < 3600000) {
    bump("yellow", `Telegram could not deliver a message to BizMate in the last hour: ${cut(info.last_error_message, 120)}`);
  }
  const pending = Number(info.pending_update_count) || 0;
  if (pending > 20) bump("yellow", `${pending} messages are waiting to be delivered to BizMate.`);
  return { level, reasons };
}

// Pure. row = widget_settings row or undefined.
export function judgeWeb(row) {
  if (!row) return null;
  if (!row.enabled) return { level: "off", reasons: ["The chat is switched off."] };
  const n = Array.isArray(row.allowed_origins) ? row.allowed_origins.length : 0;
  if (n === 0) return { level: "yellow", reasons: ["No website address is listed, so the chat cannot show on any site."] };
  return { level: "green", reasons: [] };
}

async function lastMessages(env, businessId) {
  try {
    const rows = await query(
      env,
      `select c.channel,
              ${ISO("max(m.created_at) filter (where m.sender = 'customer')")} as last_inbound_at,
              ${ISO("max(m.created_at) filter (where m.sender in ('assistant', 'owner'))")} as last_reply_at
         from messages m join conversations c on c.id = m.conversation_id and c.business_id = m.business_id
        where m.business_id = $1::uuid and m.created_at > now() - interval '90 days'
        group by c.channel`,
      [businessId]
    );
    return new Map(rows.map((r) => [r.channel, r]));
  } catch (err) {
    console.error("channel health: last messages failed", msg(err));
    return new Map();
  }
}

async function whatsappRow(env, businessId, last) {
  let numbers = [];
  try {
    numbers = await queryWithNumbers(
      env,
      (src) =>
        `SELECT h.level, h.reasons, h.token_ok, h.error, h.display_phone_number, ${ISO("h.checked_at")} AS checked_at ` +
        `FROM ${src} a LEFT JOIN number_health h ON h.phone_number_id = a.phone_number_id ` +
        "WHERE a.business_id = $1 AND a.status = 'connected' AND a.phone_number_id IS NOT NULL " +
        "ORDER BY h.checked_at NULLS FIRST LIMIT 10",
      [businessId]
    );
  } catch (err) {
    console.error("channel health: whatsapp numbers failed", msg(err));
    return { channel: "whatsapp", label: "WhatsApp", connected: false, level: "unknown", reasons: ["Could not read the WhatsApp numbers."] };
  }
  if (!numbers.length) return { channel: "whatsapp", label: "WhatsApp", connected: false, level: "off", reasons: [] };

  let failed = null;
  try {
    const f = await query(
      env,
      `select ${ISO("max(created_at)")} as last_failed_at, count(*)::int as failed_7d,
              (array_agg(error order by created_at desc))[1] as last_error
         from template_sends
        where business_id = $1::uuid and (status = 'failed' or delivery_status = 'failed')
          and created_at > now() - interval '7 days'`,
      [businessId]
    );
    failed = f[0] || null;
  } catch (err) {
    console.error("channel health: failed sends read failed", msg(err));
  }

  const rows = numbers.map((n) => ({
    number: n.display_phone_number || null,
    level: n.level || "unknown",
    reasons: Array.isArray(n.reasons) ? n.reasons : [],
    credential_valid: n.token_ok === undefined || n.token_ok === null ? null : n.token_ok === true || n.token_ok === "true",
    checked_at: n.checked_at || null,
  }));
  const l = last.get("whatsapp") || {};
  return {
    channel: "whatsapp",
    label: "WhatsApp",
    connected: true,
    level: worstLevel(rows.map((r) => r.level)),
    reasons: rows.flatMap((r) => r.reasons).slice(0, 5),
    credential_valid: rows.every((r) => r.credential_valid === true) ? true : rows.some((r) => r.credential_valid === false) ? false : null,
    numbers: rows,
    last_inbound_at: l.last_inbound_at || null,
    last_reply_at: l.last_reply_at || null,
    failed_send_tracked: true,
    failed_sends_7d: failed ? Number(failed.failed_7d) || 0 : 0,
    last_failed_send_at: failed && failed.last_failed_at ? failed.last_failed_at : null,
    last_failed_send_error: failed ? cut(failed.last_error, 200) : null,
  };
}

async function telegramRow(env, businessId, origin, last) {
  let bot = null;
  try {
    bot = await botByBusiness(env, businessId);
  } catch (err) {
    console.error("channel health: bot read failed", msg(err));
    return { channel: "telegram", label: "Telegram", connected: false, level: "unknown", reasons: ["Could not read the Telegram connection."] };
  }
  if (!bot) return { channel: "telegram", label: "Telegram", connected: false, level: "off", reasons: [] };

  let me = "ok";
  let info = null;
  try {
    await tgCall(bot.token, "getMe");
    info = await tgCall(bot.token, "getWebhookInfo");
  } catch (err) {
    me = err && (err.telegramCode === 401 || err.telegramCode === 404) ? "token" : "unreachable";
    if (me === "unreachable") console.error("channel health: telegram call failed", msg(err));
  }
  const verdict = judgeTelegram({ me, info, expectedUrl: `${origin}/webhooks/telegram/${bot.webhook_key}` });
  const l = last.get("telegram") || {};
  const errAt = info && Number(info.last_error_date) ? new Date(Number(info.last_error_date) * 1000).toISOString() : null;
  return {
    channel: "telegram",
    label: "Telegram",
    connected: true,
    username: bot.username || null,
    ...verdict,
    credential_valid: me === "ok" ? true : me === "token" ? false : null,
    pending_updates: info ? Number(info.pending_update_count) || 0 : null,
    last_delivery_error_at: errAt,
    last_delivery_error: info ? cut(info.last_error_message, 200) : null,
    last_inbound_at: l.last_inbound_at || null,
    last_reply_at: l.last_reply_at || null,
    failed_send_tracked: false,
  };
}

async function webRow(env, businessId, last) {
  let row;
  try {
    const r = await query(env, "select enabled, allowed_origins from widget_settings where business_id = $1", [businessId]);
    row = r[0];
  } catch (err) {
    console.error("channel health: widget read failed", msg(err));
    return { channel: "web", label: "Website chat", connected: false, level: "unknown", reasons: ["Could not read the website chat settings."] };
  }
  const verdict = judgeWeb(row);
  if (!verdict) return { channel: "web", label: "Website chat", connected: false, level: "off", reasons: [] };
  const l = last.get("web") || {};
  return {
    channel: "web",
    label: "Website chat",
    connected: Boolean(row.enabled),
    enabled: Boolean(row.enabled),
    ...verdict,
    credential_valid: null, // the website chat has no credential
    last_inbound_at: l.last_inbound_at || null,
    last_reply_at: l.last_reply_at || null,
    failed_send_tracked: false,
  };
}

export async function buildChannelHealth(env, businessId, origin) {
  const last = await lastMessages(env, businessId);
  const [whatsapp, telegram, web] = await Promise.all([whatsappRow(env, businessId, last), telegramRow(env, businessId, origin, last), webRow(env, businessId, last)]);
  const channels = [whatsapp, web, telegram];
  return { checked_at: new Date().toISOString(), window_days: 90, level: worstLevel(channels.filter((c) => c.connected).map((c) => c.level)), channels };
}

