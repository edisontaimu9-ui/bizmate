// E1: the WhatsApp channel adapter. A thin wrapper over lib/whatsapp.js, so behaviour is
// exactly what it was before; the adapter only gives every channel the same shape.
import { sendWhatsAppMessage, sendWhatsAppMedia, sendWhatsAppInteractive } from "../whatsapp.js";

// Free-form replies only work within 24 hours of the customer's last message.
const WINDOW_MS = 24 * 60 * 60 * 1000;

export const whatsappChannel = {
  name: "whatsapp",
  label: "WhatsApp",
  maxLength: 4096,
  phoneBased: true,
  failMessage: "Could not send via WhatsApp. Free-form replies only work within 24 hours of the customer's last message.",
  // from = the sending number's phone_number_id.
  sendText(env, { to, text, from }) {
    return sendWhatsAppMessage(env, { to, text, phoneNumberId: from });
  },
  sendMedia(env, { to, kind, url, caption, filename, from }) {
    return sendWhatsAppMedia(env, { to, kind, url, caption, filename, phoneNumberId: from });
  },
  // F2: a list or reply buttons (WhatsApp only).
  sendInteractive(env, { to, interactive, from }) {
    return sendWhatsAppInteractive(env, { to, interactive, phoneNumberId: from });
  },
  // lastInboundAt: when the customer last wrote (Date, ISO string or ms). Unknown means try.
  canReplyNow(lastInboundAt, now = Date.now()) {
    if (lastInboundAt === null || lastInboundAt === undefined) return true;
    const t = new Date(lastInboundAt).getTime();
    return Number.isFinite(t) ? now - t < WINDOW_MS : true;
  },
};
