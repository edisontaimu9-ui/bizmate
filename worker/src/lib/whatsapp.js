// WhatsApp Cloud API send wrapper. Uses a single Worker-wide access token
// (WHATSAPP_ACCESS_TOKEN secret) but sends FROM each business's own
// phone_number_id (falls back to the shared WHATSAPP_PHONE_NUMBER_ID).
// A fully self-service multi-tenant version (each business with its own
// WABA and token) would look up a per-business token instead of this global
// secret; whatsapp_accounts already has a comment noting that future step.

// Which phone number IDs may be linked to a business. The shared token can
// send from EVERY number in the Meta account, so owners must not be able to
// claim arbitrary IDs: only the shared number plus those approved in the
// ALLOWED_PHONE_NUMBER_IDS secret (comma-separated).
export function isAllowedPhoneNumberId(env, phoneNumberId) {
  const allowed = new Set(
    String(env.ALLOWED_PHONE_NUMBER_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
  if (env.WHATSAPP_PHONE_NUMBER_ID) allowed.add(String(env.WHATSAPP_PHONE_NUMBER_ID).trim());
  return allowed.has(String(phoneNumberId));
}

export async function sendWhatsAppMessage(env, { to, text, phoneNumberId }) {
  const from = String(phoneNumberId || env.WHATSAPP_PHONE_NUMBER_ID || "").trim();
  if (!/^\d{5,32}$/.test(from)) throw new Error("No valid WhatsApp phone number id to send from");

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
