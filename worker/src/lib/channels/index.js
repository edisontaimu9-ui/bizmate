// E1: one place that knows which channels exist. Every customer-facing send goes through
// getChannel(...), so a new channel (web chat, Telegram, ...) is one new adapter file here.
//
// Adapter shape:
//   name, label, maxLength, phoneBased
//   sendText(env, { to, text, from })
//   sendMedia(env, { to, kind, url, caption, filename, from })
//   canReplyNow(lastInboundAt, now)
// "from" is the sending identity of the channel (WhatsApp: the phone_number_id).
import { whatsappChannel } from "./whatsapp.js";
import { webChannel } from "./web.js";
import { telegramChannel } from "./telegram.js";

export const DEFAULT_CHANNEL = "whatsapp";

const CHANNELS = {
  [whatsappChannel.name]: whatsappChannel,
  [webChannel.name]: webChannel,
  [telegramChannel.name]: telegramChannel,
};

export function channelNames() {
  return Object.keys(CHANNELS);
}

export function isKnownChannel(name) {
  return Object.prototype.hasOwnProperty.call(CHANNELS, name);
}

export function getChannel(name = DEFAULT_CHANNEL) {
  const ch = CHANNELS[name];
  if (!ch) throw new Error(`Unknown channel: ${name}`);
  return ch;
}

// The channel of a conversation row. Rows from before E1, or before the SQL is run, have no
// channel and are WhatsApp. A channel name nobody has an adapter for is returned as it is, so
// getChannel() fails loudly instead of sending the chat over the wrong channel.
export function channelOf(conversation) {
  const name = conversation && conversation.channel;
  return typeof name === "string" && name ? name : DEFAULT_CHANNEL;
}

// What to tell staff when a reply could not be delivered, per channel.
export function sendFailMessage(name) {
  const ch = CHANNELS[name];
  if (ch && ch.failMessage) return ch.failMessage;
  return `Could not send via ${ch ? ch.label : "this channel"}.`;
}

// Only WhatsApp needs one of the business's WhatsApp numbers to send. Web chat delivers by polling
// and Telegram uses the business's own bot, so they work with no WhatsApp connected.
export function needsWhatsAppNumber(name) {
  return name === DEFAULT_CHANNEL;
}

// Who a chat's messages go to. A WhatsApp chat has no external_id (the customer's number is
// the address); other channels store the address on the chat.
export function recipientFor(conversation, customer) {
  const ext = conversation && conversation.external_id;
  if (ext) return ext;
  return customer ? customer.whatsapp_number : null;
}
