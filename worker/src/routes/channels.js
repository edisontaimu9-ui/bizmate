import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, OWNER, MANAGER_UP } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { TOKEN_RE, tgCall, botByBusiness, botByWebhookKey, sealBot, randomHex, newWebhookSecret, ALLOWED_UPDATES } from "../lib/telegram.js";
import { isKnownChannel } from "../lib/channels/index.js";
import { assistantMap, setAssistantEnabled } from "../lib/channelSettings.js";
import { recordActivity } from "../lib/activity.js";
import { loadStartChips, cleanChips, saveStartChips, MAX_CHIPS, LABEL_MAX, TEXT_MAX } from "../lib/startChips.js";

// E3: the Channels page. GET lists every channel's state (owner and manager). Connecting or
// disconnecting Telegram is owner only, because it handles the bot token.

async function whatsappConnected(env, businessId) {
  try {
    const r = await query(env, "select count(*)::int as n from whatsapp_numbers where business_id = $1 and status = 'connected'", [businessId]);
    if (r[0].n > 0) return true;
  } catch { /* table may not exist yet */ }
  try {
    const r = await query(env, "select count(*)::int as n from whatsapp_accounts where business_id = $1 and status = 'connected'", [businessId]);
    return r[0].n > 0;
  } catch {
    return false;
  }
}

function telegramShape(row) {
  return row ? { connected: true, username: row.username, bot_name: row.bot_name, connected_at: row.connected_at } : { connected: false };
}

// GET /api/channels
export async function getChannels(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, MANAGER_UP);
  const [wa, web, tg, assistant, chips] = await Promise.all([
    whatsappConnected(env, businessId),
    query(env, "select enabled, public_key from widget_settings where business_id = $1", [businessId]).catch(() => []),
    query(env, "select username, bot_name, connected_at from telegram_bots where business_id = $1", [businessId]).catch(() => []),
    assistantMap(env, businessId), // E6: { whatsapp, web, telegram } true = automatic replies on
    loadStartChips(env, businessId), // E9b: never throws
  ]);
  return json({
    role,
    whatsapp: { connected: wa },
    web: { enabled: Boolean(web[0] && web[0].enabled) },
    telegram: telegramShape(tg[0]),
    assistant,
    start_chips: { chips, max: MAX_CHIPS, label_max: LABEL_MAX, text_max: TEXT_MAX },
  });
}

// PATCH /api/channels/start-chips   { chips: [{ id?, label, text }] }   (owner, manager)
// E9b: replaces the whole list of start chips (an empty list clears it). At most 4.
export async function setStartChips(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, MANAGER_UP);
  const body = await request.json().catch(() => ({}));
  const existing = await loadStartChips(env, businessId);
  const chips = cleanChips(body && body.chips, existing);
  try {
    await saveStartChips(env, businessId, chips, uid);
  } catch (err) {
    console.error("start chips save failed:", err instanceof Error ? err.message : String(err));
    throw new HttpError("Could not save this. If it keeps failing, the start_chips table may not exist yet (run the E9b SQL).", 500);
  }
  return json({ chips });
}

// PATCH /api/channels/assistant   { channel: "whatsapp" | "web" | "telegram", enabled: boolean }   (owner, manager)
// E6: turns the automatic replies (assistant, keyword rules, flows, booking) on or off for one channel.
// Off means new customer messages on that channel go straight to a person.
export async function setChannelAssistant(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, MANAGER_UP);
  const body = await request.json().catch(() => ({}));
  const channel = body && typeof body.channel === "string" ? body.channel : "";
  if (!isKnownChannel(channel)) throw new HttpError("Unknown channel.", 422);
  if (typeof body.enabled !== "boolean") throw new HttpError("enabled must be true or false.", 422);

  const before = await assistantMap(env, businessId);
  try {
    await setAssistantEnabled(env, businessId, channel, body.enabled, uid);
  } catch (err) {
    console.error("channel assistant save failed:", err instanceof Error ? err.message : String(err));
    throw new HttpError("Could not save this. If it keeps failing, the channel_settings table may not exist yet (run the E6 SQL).", 500);
  }
  if (before[channel] !== body.enabled) {
    await recordActivity(env, businessId, uid, "assistant_set", { detail: { channel, enabled: body.enabled } }); // never throws
  }
  return json({ assistant: { ...before, [channel]: body.enabled } });
}

// POST /api/channels/telegram   { token }   (owner)
export async function connectTelegram(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, OWNER);
  const body = await request.json().catch(() => ({}));
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!TOKEN_RE.test(token)) throw new HttpError("That does not look like a bot token. It looks like 123456789:ABC... and BotFather gives it to you.", 422);

  let me;
  try {
    me = await tgCall(token, "getMe");
  } catch {
    throw new HttpError("Telegram did not accept that token. Copy it again from BotFather.", 422);
  }
  if (!me || !me.is_bot || !me.id || !me.username) throw new HttpError("Telegram did not accept that token. Copy it again from BotFather.", 422);

  const other = await query(env, "select business_id from telegram_bots where bot_id = $1 and business_id <> $2", [me.id, businessId]);
  if (other.length) throw new HttpError("This bot is already connected to another business.", 409);

  const key = "tk_" + randomHex(16);
  const secret = newWebhookSecret();
  const url = `${new URL(request.url).origin}/webhooks/telegram/${key}`;
  try {
    await tgCall(token, "setWebhook", { url, secret_token: secret, allowed_updates: ALLOWED_UPDATES, max_connections: 20 });
  } catch (err) {
    console.error("setWebhook failed:", err instanceof Error ? err.message : String(err));
    throw new HttpError("Telegram could not set up the connection. Try again in a minute.", 502);
  }

  // Replacing a bot: switch the old one's webhook off first.
  const old = await botByBusiness(env, businessId).catch(() => null);
  if (old && String(old.bot_id) !== String(me.id)) await tgCall(old.token, "deleteWebhook", {}).catch(() => {});

  const sealed = await sealBot(env, businessId, token, secret);
  await query(
    env,
    "insert into telegram_bots (business_id, bot_id, username, bot_name, token_enc, secret_enc, webhook_key) values ($1,$2,$3,$4,$5,$6,$7) " +
      "on conflict (business_id) do update set bot_id = excluded.bot_id, username = excluded.username, bot_name = excluded.bot_name, " +
      "token_enc = excluded.token_enc, secret_enc = excluded.secret_enc, webhook_key = excluded.webhook_key, connected_at = now(), updated_at = now()",
    [businessId, me.id, me.username, me.first_name || null, sealed.token_enc, sealed.secret_enc, key]
  );
  return json({ connected: true, username: me.username, bot_name: me.first_name || null });
}

// POST /api/channels/telegram/refresh   (owner)
// E6b: bots connected before the tap buttons only receive "message" updates, so a tap would never
// reach us. This runs setWebhook again with the same url and secret (no token needed) and
// allowed_updates now including callback_query. Safe to press any number of times; queued
// updates are kept.
export async function refreshTelegram(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, OWNER);
  const found = await botByBusiness(env, businessId).catch(() => null);
  if (!found) throw new HttpError("Telegram is not connected", 409);
  const bot = await botByWebhookKey(env, found.webhook_key);
  if (!bot) throw new HttpError("Telegram is not connected", 409);
  const url = `${new URL(request.url).origin}/webhooks/telegram/${bot.webhook_key}`;
  try {
    await tgCall(bot.token, "setWebhook", { url, secret_token: bot.secret, allowed_updates: ALLOWED_UPDATES, max_connections: 20 });
  } catch (err) {
    console.error("refresh setWebhook failed:", err instanceof Error ? err.message : String(err));
    throw new HttpError("Telegram could not update the connection. Try again in a minute, or disconnect and connect again.", 502);
  }
  return json({ refreshed: true });
}

// DELETE /api/channels/telegram   (owner)
export async function disconnectTelegram(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, OWNER);
  const bot = await botByBusiness(env, businessId).catch(() => null);
  if (bot) await tgCall(bot.token, "deleteWebhook", {}).catch(() => {});
  await query(env, "delete from telegram_bots where business_id = $1", [businessId]);
  return json({ connected: false });
}
