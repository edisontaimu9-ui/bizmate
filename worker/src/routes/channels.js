import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, OWNER, MANAGER_UP } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { TOKEN_RE, tgCall, botByBusiness, sealBot, randomHex, newWebhookSecret } from "../lib/telegram.js";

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
  const [wa, web, tg] = await Promise.all([
    whatsappConnected(env, businessId),
    query(env, "select enabled, public_key from widget_settings where business_id = $1", [businessId]).catch(() => []),
    query(env, "select username, bot_name, connected_at from telegram_bots where business_id = $1", [businessId]).catch(() => []),
  ]);
  return json({
    role,
    whatsapp: { connected: wa },
    web: { enabled: Boolean(web[0] && web[0].enabled) },
    telegram: telegramShape(tg[0]),
  });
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
    await tgCall(token, "setWebhook", { url, secret_token: secret, allowed_updates: ["message"], max_connections: 20 });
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

// DELETE /api/channels/telegram   (owner)
export async function disconnectTelegram(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId } = await requireMember(env, uid, OWNER);
  const bot = await botByBusiness(env, businessId).catch(() => null);
  if (bot) await tgCall(bot.token, "deleteWebhook", {}).catch(() => {});
  await query(env, "delete from telegram_bots where business_id = $1", [businessId]);
  return json({ connected: false });
}
