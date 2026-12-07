// WhatsApp Cloud API send wrapper. The access token is resolved per phone
// number (see credentials.js): your own numbers use the Worker-wide
// WHATSAPP_ACCESS_TOKEN, every other business uses its own stored token.

import { getAccessToken, isAllowedPhoneNumberId } from "./credentials.js";

export { isAllowedPhoneNumberId };

function fromId(phoneNumberId) {
  const from = typeof phoneNumberId === "string" ? phoneNumberId.trim() : "";
  if (!/^\d{5,32}$/.test(from)) throw new Error("WhatsApp phone number id is required to send");
  return from;
}

export async function sendWhatsAppMessage(env, { to, text, phoneNumberId }) {
  // Always send from an explicit number — never silently fall back to a
  // shared one. getAccessToken throws if the number has no credentials, so
  // removing a business's connection stops sends from it immediately.
  const from = fromId(phoneNumberId);
  const token = await getAccessToken(env, from);

  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    }),
  });
  if (!res.ok) {
    throw new Error(`WhatsApp send failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

// Send an image or audio file to a customer by public link.
export async function sendWhatsAppMedia(env, { to, kind, url, caption, filename, phoneNumberId }) {
  const from = fromId(phoneNumberId);
  if (!["image", "audio", "video", "document"].includes(kind)) throw new Error("Unsupported media kind");
  const token = await getAccessToken(env, from);
  const media = { link: url };
  // Voice notes take no caption. Images, video and documents do.
  if (kind !== "audio" && caption) media.caption = String(caption).slice(0, 1000);
  if (kind === "document" && filename) media.filename = String(filename).slice(0, 100);
  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: kind, [kind]: media }),
  });
  if (!res.ok) throw new Error(`WhatsApp media send failed: ${res.status} ${await res.text()}`);
  return res.json();
}

// F2: an interactive message (a list or reply buttons) in the Meta format, built by lib/browse.js.
export async function sendWhatsAppInteractive(env, { to, interactive, phoneNumberId }) {
  const from = fromId(phoneNumberId);
  const token = await getAccessToken(env, from);
  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive", interactive }),
  });
  if (!res.ok) throw new Error(`WhatsApp interactive send failed: ${res.status} ${await res.text()}`);
  return res.json();
}
