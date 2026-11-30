// WhatsApp Cloud API send wrapper. Uses a single Worker-wide access token
// (WHATSAPP_ACCESS_TOKEN secret) but sends FROM each business's own
// phone_number_id, which must be approved (see isAllowedPhoneNumberId).
// A fully self-service multi-tenant version (each business with its own
// WABA and token) would look up a per-business token instead of this global
// secret; whatsapp_accounts already has a comment noting that future step.

// Which phone number IDs may be linked to a business. The shared token can
// send from EVERY number in the Meta account, so owners must not be able to
// claim arbitrary IDs: only the shared number plus those approved in the
// ALLOWED_PHONE_NUMBER_IDS secret (comma-separated).
export function isAllowedPhoneNumberId(env, phoneNumberId) {
  if (typeof phoneNumberId !== "string") return false;
  const allowed = new Set(
    String(env.ALLOWED_PHONE_NUMBER_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (env.WHATSAPP_PHONE_NUMBER_ID) allowed.add(String(env.WHATSAPP_PHONE_NUMBER_ID).trim());
  return allowed.has(phoneNumberId.trim());
}

export async function sendWhatsAppMessage(env, { to, text, phoneNumberId }) {
  // Always send from an explicit, approved number — never silently fall back
  // to the shared one. Checked here (not only when saving) so removing an ID
  // from ALLOWED_PHONE_NUMBER_IDS stops sends from it immediately.
  const from = typeof phoneNumberId === "string" ? phoneNumberId.trim() : "";
  if (!/^\d{5,32}$/.test(from)) throw new Error("WhatsApp phone number id is required to send");
  if (!isAllowedPhoneNumberId(env, from)) {
    console.error(`WhatsApp send blocked: phone_number_id ${from} is not approved`);
    throw new Error("WhatsApp phone number id is not approved");
  }

  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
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
export async function sendWhatsAppMedia(env, { to, kind, url, caption, phoneNumberId }) {
  const from = typeof phoneNumberId === "string" ? phoneNumberId.trim() : "";
  if (!/^\d{5,32}$/.test(from)) throw new Error("WhatsApp phone number id is required to send");
  if (!isAllowedPhoneNumberId(env, from)) throw new Error("WhatsApp phone number id is not approved");
  if (kind !== "image" && kind !== "audio") throw new Error("Unsupported media kind");
  const media = { link: url };
  if (kind === "image" && caption) media.caption = String(caption).slice(0, 1000);
  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ messaging_product: "whatsapp", to, type: kind, [kind]: media }),
  });
  if (!res.ok) throw new Error(`WhatsApp media send failed: ${res.status} ${await res.text()}`);
  return res.json();
}
