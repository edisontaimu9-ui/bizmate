import { sendTelegramText, sendTelegramMedia } from "../telegram.js";

// E3: the Telegram channel adapter. "to" is the Telegram chat id. There is no reply window, and
// the bot is looked up by businessId (so a business without WhatsApp can use it).
export const telegramChannel = {
  name: "telegram",
  label: "Telegram",
  maxLength: 4096,
  phoneBased: false,
  failMessage: "Could not send via Telegram. The customer may have blocked your bot, or Telegram needs to be connected again on the Channels page.",
  // choices (E6b): optional tap buttons for a numbered question, see lib/quickChoices.js.
  sendText(env, { businessId, to, text, choices }) {
    return sendTelegramText(env, businessId, to, text, choices || null);
  },
  sendMedia(env, { businessId, to, kind, url, caption }) {
    return sendTelegramMedia(env, businessId, to, { kind, url, caption });
  },
  canReplyNow() {
    return true;
  },
};
