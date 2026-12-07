import { json, HttpError } from "../lib/http.js";
import { botByWebhookKey, timingSafeEqual, tgCall } from "../lib/telegram.js";
import { processInboundMessage } from "../lib/inboundMessage.js";
import { handleTelegramMedia, mediaOf } from "../lib/telegramInbound.js";
import { getChannel } from "../lib/channels/index.js";
import { telegramSource } from "../lib/source.js";
import { handleSharedContact } from "../lib/telegramLink.js";
import { alertAfterInbound } from "../lib/channelAlerts.js";
import { extractChoices } from "../lib/quickChoices.js";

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

const fullName = (from) =>
  [from.first_name, from.last_name].filter(Boolean).join(" ").trim().slice(0, 60) || (from.username ? `@${from.username}` : null);

async function handleUpdate(env, bot, update) {
  if (update && update.callback_query) {
    await handleTap(env, bot, update.callback_query);
    return;
  }
  const msg = update && update.message;
  if (!msg || !msg.chat || msg.chat.type !== "private" || !msg.from || msg.from.is_bot) return;

  const businessId = bot.business_id;
  const chatId = String(msg.chat.id);
  const name = fullName(msg.from);
  const messageId = `tg:${chatId}:${msg.message_id}`;

  // E5: a person sharing their own phone number (verified by Telegram).
  if (msg.contact) {
    await handleSharedContact(env, bot, msg, { chatId, name });
    return;
  }

  if (typeof msg.text !== "string" && !mediaOf(msg)) return; // stickers, locations: ignored

  if (typeof msg.text !== "string") {
    await handleTelegramMedia(env, bot, msg, { chatId, name, messageId });
    return;
  }

  // "/start" (or "/start something") is how a person first opens a bot. It becomes a plain hello.
  const text = /^\/start(\s|$)/.test(msg.text) ? "Hello" : msg.text.slice(0, 4000);

  await answerCustomer(env, bot, {
    chatId,
    name,
    text,
    messageId,
    source: telegramSource(msg.text), // E4: the /start code of a t.me link
  });
}

// E6b: a tap on a button under a numbered question. callback_data is "q:<number>" or "q:CANCEL".
// The tap is handled exactly like the customer typing that number, so flows and booking run
// unchanged. Anything else (an old or forged payload) is ignored.
async function handleTap(env, bot, cq) {
  const msg = cq.message;
  const stopSpinner = () => tgCall(bot.token, "answerCallbackQuery", { callback_query_id: cq.id }).catch(() => {});
  const m = /^q:(\d{1,2}|CANCEL)$/.exec(String(cq.data || ""));
  if (!m || !msg || !msg.chat || msg.chat.type !== "private" || !cq.from || cq.from.is_bot) {
    await stopSpinner();
    return;
  }
  const chatId = String(msg.chat.id);
  // Stop the spinner and take the buttons off the tapped message, so it cannot be tapped twice.
  await Promise.all([
    stopSpinner(),
    tgCall(bot.token, "editMessageReplyMarkup", { chat_id: msg.chat.id, message_id: msg.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {}),
  ]);
  await answerCustomer(env, bot, {
    chatId,
    name: fullName(cq.from),
    text: m[1],
    messageId: `tg:cb:${cq.id}`,
    source: null,
  });
}

// One customer text (typed or tapped) through the shared pipeline, then the reply back to them.
async function answerCustomer(env, bot, { chatId, name, text, messageId, source }) {
  const businessId = bot.business_id;
  const result = await processInboundMessage(env, businessId, {
    channel: "telegram",
    externalId: chatId,
    customerName: name,
    text,
    whatsappMessageId: messageId,
    source,
  });
  const channel = getChannel("telegram");

  if (result.assistantMessage) {
    try {
      // E6b: a numbered question also gets tap buttons; the numbered text stays as the fallback.
      const choices = extractChoices(result.assistantMessage.text);
      await channel.sendText(env, { businessId, to: chatId, text: result.assistantMessage.text, choices });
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

  await alertAfterInbound(env, businessId, { channelLabel: "Telegram", handleName: "Telegram contact", name, externalId: chatId, text, result });
}
