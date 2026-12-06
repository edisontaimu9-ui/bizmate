import { json, HttpError } from "../lib/http.js";
import { botByWebhookKey, timingSafeEqual } from "../lib/telegram.js";
import { processInboundMessage } from "../lib/inboundMessage.js";
import { handleTelegramMedia, mediaOf } from "../lib/telegramInbound.js";
import { getChannel } from "../lib/channels/index.js";
import { pushToBusiness } from "../lib/webpush.js";
import { customerLabel, handleLabel } from "../lib/phoneMask.js";

// E3: POST /webhooks/telegram/:key. Telegram calls this for every message to the business's bot.
// Auth: the key in the URL picks the business; X-Telegram-Bot-Api-Secret-Token (set with
// setWebhook) must match the stored secret. Always answers 200 once it is a real Telegram
// call, so a message that fails inside is logged instead of being redelivered for hours.

const errMsg = (err) => (err instanceof Error ? err.message : String(err));

export async function receiveTelegram(request, env, params) {
  const bot = await botByWebhookKey(env, params.key);
  if (!bot) throw new HttpError("Not found", 404);
  if (!timingSafeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), bot.secret)) {
    throw new HttpError("Unauthorized", 401);
  }
  let update;
  try {
    update = await request.json();
  } catch {
    return json({ ok: true });
  }
  try {
    await handleUpdate(env, bot, update);
  } catch (err) {
    console.error("Telegram update failed:", errMsg(err));
  }
  return json({ ok: true });
}

async function handleUpdate(env, bot, update) {
  const msg = update && update.message;
  if (!msg || !msg.chat || msg.chat.type !== "private" || !msg.from || msg.from.is_bot) return;

  const businessId = bot.business_id;
  const chatId = String(msg.chat.id);
  const name = [msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || (msg.from.username ? `@${msg.from.username}` : null);
  const messageId = `tg:${chatId}:${msg.message_id}`;

  if (typeof msg.text !== "string" && !mediaOf(msg)) return; // stickers, locations, contacts: ignored

  if (typeof msg.text !== "string") {
    await handleTelegramMedia(env, bot, msg, { chatId, name, messageId });
    return;
  }

  // "/start" (or "/start something") is how a person first opens a bot. It becomes a plain hello.
  const text = /^\/start(\s|$)/.test(msg.text) ? "Hello" : msg.text.slice(0, 4000);

  const result = await processInboundMessage(env, businessId, {
    channel: "telegram",
    externalId: chatId,
    customerName: name,
    text,
    whatsappMessageId: messageId,
  });
  const channel = getChannel("telegram");

  if (result.assistantMessage) {
    try {
      await channel.sendText(env, { businessId, to: chatId, text: result.assistantMessage.text });
    } catch (err) {
      console.error("Failed to send Telegram reply:", errMsg(err));
    }
  }
  for (const m of result.recommendedMedia || []) {
    try {
      await channel.sendMedia(env, { businessId, to: chatId, kind: "image", url: m.url, caption: m.caption });
    } catch (err) {
      console.error("Failed to send Telegram product photo:", errMsg(err));
    }
  }

  // Staff alerts, the same moments as on WhatsApp (push only; no owner WhatsApp relay for Telegram).
  const label = customerLabel(name, null, handleLabel("Telegram contact", chatId));
  const conv = result.conversation;
  const conversationId = conv && conv.id;
  if (result.bookingRequested) await pushToBusiness(env, businessId, { body: `${label} wants to book ${result.bookingRequested.when}.`, conversationId });
  if (result.flowCompleted) {
    const hot = result.flowCompleted.lead && result.flowCompleted.lead.status === "hot";
    await pushToBusiness(env, businessId, { body: `${hot ? "HOT LEAD: " : ""}${label} completed "${result.flowCompleted.flowName}".`, conversationId });
  }
  if (result.complaintNew && !result.duplicate) await pushToBusiness(env, businessId, { body: `Complaint from ${label}.`, conversationId });
  if (conv && conv.status === "human" && !result.duplicate) await pushToBusiness(env, businessId, { body: `${label} is waiting for you.`, conversationId });
}
