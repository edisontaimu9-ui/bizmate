import { query } from "./db.js";
import { HttpError } from "./http.js";
import { encryptSecret, decryptSecret } from "./credentials.js";

// E3: Telegram Bot API access. The bot token is only ever in memory here and encrypted in the
// database; it is never logged or returned to a browser.

const API = "https://api.telegram.org";
export const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
export const WEBHOOK_KEY_RE = /^tk_[a-f0-9]{32}$/;
const TEXT_MAX = 4096;
const CAPTION_MAX = 1024;
// E6b: callback_query carries taps on the inline keyboard. Bots connected before E6b only have
// "message" until the connection is refreshed (POST /api/channels/telegram/refresh).
export const ALLOWED_UPDATES = ["message", "callback_query"];

export const tokenCtx = (businessId) => `${businessId}:telegram_token`;
export const secretCtx = (businessId) => `${businessId}:telegram_secret`;

export function randomHex(bytes) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Telegram's secret_token allows A-Z a-z 0-9 _ - (1 to 256 characters).
export function newWebhookSecret() {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
  const b = new Uint8Array(40);
  crypto.getRandomValues(b);
  return [...b].map((x) => abc[x % 64]).join("");
}

export function timingSafeEqual(a, b) {
  const x = new TextEncoder().encode(String(a ?? ""));
  const y = new TextEncoder().encode(String(b ?? ""));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

// One Bot API call. Throws an Error whose message is Telegram's own description (safe to show).
export async function tgCall(token, method, body) {
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    const err = new Error(data.description || `Telegram ${method} failed (${res.status})`);
    err.telegramCode = data.error_code || res.status;
    throw err;
  }
  return data.result;
}

// The business's bot row with its token decrypted, or null.
export async function botByBusiness(env, businessId) {
  const rows = await query(env, "select * from telegram_bots where business_id = $1", [businessId]);
  if (!rows[0]) return null;
  return { ...rows[0], token: await decryptSecret(env, rows[0].token_enc, tokenCtx(businessId)) };
}

export async function botByWebhookKey(env, key) {
  if (!WEBHOOK_KEY_RE.test(String(key || ""))) return null;
  const rows = await query(env, "select * from telegram_bots where webhook_key = $1", [key]);
  if (!rows[0]) return null;
  const b = rows[0];
  return {
    ...b,
    token: await decryptSecret(env, b.token_enc, tokenCtx(b.business_id)),
    secret: await decryptSecret(env, b.secret_enc, secretCtx(b.business_id)),
  };
}

export async function sealBot(env, businessId, token, secret) {
  return {
    token_enc: await encryptSecret(env, token, tokenCtx(businessId)),
    secret_enc: await encryptSecret(env, secret, secretCtx(businessId)),
  };
}

// Plain text in pieces of at most 4096 characters, cut at a line or space when possible.
export function splitText(text, max = TEXT_MAX) {
  const out = [];
  let rest = String(text ?? "");
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

async function needBot(env, businessId) {
  const bot = await botByBusiness(env, businessId);
  if (!bot) throw new HttpError("Telegram is not connected", 409);
  return bot;
}

// choices (E6b, optional): [{ label, value }] shown as an inline keyboard under the LAST part of
// the text, one button per row. The numbered text stays in the message, so if Telegram refuses
// the keyboard the same text is sent without it and the customer can still type the number.
// E9b: a button may carry its own callback data ({ label, data }), used by the start chips.
export function inlineKeyboard(choices) {
  return {
    inline_keyboard: choices.map((c) => [{ text: String(c.label).slice(0, 60), callback_data: c.data || `q:${c.value}` }]),
  };
}

export async function sendTelegramText(env, businessId, chatId, text, choices = null) {
  const bot = await needBot(env, businessId);
  const parts = splitText(text);
  let last = null;
  for (let i = 0; i < parts.length; i++) {
    const body = { chat_id: chatId, text: parts[i], disable_web_page_preview: true };
    if (choices && choices.length && i === parts.length - 1) {
      try {
        last = await tgCall(bot.token, "sendMessage", { ...body, reply_markup: inlineKeyboard(choices) });
        continue;
      } catch (err) {
        console.error("Telegram keyboard refused, sending plain text:", err instanceof Error ? err.message : String(err));
      }
    }
    last = await tgCall(bot.token, "sendMessage", body);
  }
  return last;
}

// kind: image | audio | video | document. Telegram fetches the file from its public url.
export async function sendTelegramMedia(env, businessId, chatId, { kind, url, caption }) {
  const bot = await needBot(env, businessId);
  const cap = caption ? String(caption).slice(0, CAPTION_MAX) : undefined;
  const path = String(url).split("?")[0].toLowerCase();
  let method, field;
  if (kind === "image") [method, field] = ["sendPhoto", "photo"];
  else if (kind === "video") [method, field] = ["sendVideo", "video"];
  else if (kind === "audio") [method, field] = path.endsWith(".ogg") || path.endsWith(".oga") ? ["sendVoice", "voice"] : ["sendAudio", "audio"];
  else [method, field] = ["sendDocument", "document"];
  return tgCall(bot.token, method, { chat_id: chatId, [field]: url, ...(cap && kind !== "audio" ? { caption: cap } : {}) });
}
