import { selectOne, insertOne, updateOne } from "./db.js";
import { findOrCreateCustomer, findOrCreateActiveConversation } from "./conversationHelpers.js";
import { createSignedUploadUrl, buildPublicUrl } from "./storage.js";
import { sendWhatsAppMessage } from "./whatsapp.js";
import { getAccessTokenForBusiness } from "./credentials.js";
import { forwardToOwner, forwardMediaToOwner } from "./ownerRelay.js";
import { withinLimit } from "./rateLimit.js";
import { pushToBusiness } from "./webpush.js";

// Inbound images and voice notes (v1). The bot cannot understand media, so
// the message is saved, the chat is switched to human handoff, the customer
// gets a short acknowledgement and the owner is notified. No AI on media.

const GRAPH = "https://graph.facebook.com/v21.0";
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

const TYPES = {
  "image/jpeg": { kind: "image", ext: "jpg" },
  "image/png": { kind: "image", ext: "png" },
  "image/webp": { kind: "image", ext: "webp" },
  "audio/ogg": { kind: "audio", ext: "ogg" },
  "audio/mpeg": { kind: "audio", ext: "mp3" },
  "audio/mp4": { kind: "audio", ext: "m4a" },
  "audio/aac": { kind: "audio", ext: "aac" },
  "audio/amr": { kind: "audio", ext: "amr" },
};

const errMsg = (err) => (err instanceof Error ? err.message : String(err));

// Download from WhatsApp, upload to Neon Object Storage. Throws on any problem.
export async function downloadAndStore(env, businessId, mediaId, kind) {
  const auth = { Authorization: `Bearer ${await getAccessTokenForBusiness(env, businessId)}` };

  const metaRes = await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: auth });
  if (!metaRes.ok) throw new Error(`media lookup failed: ${metaRes.status}`);
  const meta = await metaRes.json();

  // "audio/ogg; codecs=opus" -> "audio/ogg"
  const mime = String(meta.mime_type || "").split(";")[0].trim().toLowerCase();
  const spec = TYPES[mime];
  if (!spec || spec.kind !== kind) throw new Error(`unsupported media type: ${mime || "unknown"}`);

  const max = kind === "image" ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
  if (Number(meta.file_size) > max) throw new Error("media too large");
  if (!/^https:\/\//i.test(String(meta.url || ""))) throw new Error("media url missing");

  const fileRes = await fetch(meta.url, { headers: auth });
  if (!fileRes.ok) throw new Error(`media download failed: ${fileRes.status}`);
  const bytes = await fileRes.arrayBuffer();
  if (bytes.byteLength > max) throw new Error("media too large");

  const path = `whatsapp-media/${businessId}/${crypto.randomUUID()}.${spec.ext}`;
  const uploadUrl = await createSignedUploadUrl(env, path, mime);
  const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": mime }, body: bytes });
  if (!put.ok) throw new Error(`storage upload failed: ${put.status}`);

  return { url: buildPublicUrl(env, path), mime };
}

export async function handleInboundMedia(env, account, message, contacts) {
  const businessId = account.business_id;
  const kind = message.type === "image" ? "image" : message.type === "audio" ? "audio" : null;
  if (!kind || !message.id) return;

  // Meta retries deliveries: already stored means done.
  const seen = await selectOne(env, "messages", {
    business_id: businessId,
    whatsapp_message_id: message.id,
  });
  if (seen) return;

  const whatsappNumber = message.from;
  const allowed = await withinLimit(env, "RL_CUSTOMER", `${businessId}:${whatsappNumber}`);
  if (!allowed) {
    console.error(`rate limited (media): business ${businessId}`);
    return;
  }

  const contactName = contacts?.find((c) => c.wa_id === whatsappNumber)?.profile?.name || null;
  const label = kind === "image" ? "Image" : "Voice note";
  const caption = kind === "image" ? String(message.image?.caption || "").trim() : "";

  let media = null;
  try {
    const mediaId = message[message.type]?.id;
    if (!mediaId) throw new Error("no media id");
    media = await downloadAndStore(env, businessId, mediaId, kind);
  } catch (err) {
    console.error("Inbound media failed:", errMsg(err));
  }

  const text = caption || (media ? `[${label}]` : `[${label} could not be saved]`);

  const customer = await findOrCreateCustomer(env, businessId, whatsappNumber, contactName);
  const conversation = await findOrCreateActiveConversation(env, businessId, customer.id);

  try {
    await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: conversation.id,
      sender: "customer",
      text,
      whatsapp_message_id: message.id,
      media_type: media ? kind : null,
      media_url: media ? media.url : null,
      media_mime: media ? media.mime : null,
    });
  } catch (err) {
    const raced = await selectOne(env, "messages", {
      business_id: businessId,
      whatsapp_message_id: message.id,
    });
    if (raced) return;
    throw err;
  }

  const now = new Date().toISOString();
  await updateOne(env, "customers", { id: customer.id }, { last_message_at: now });

  const wasHuman = conversation.status === "human";
  const convUpdates = {
    last_message_preview: text.slice(0, 200),
    last_message_at: now,
    status: "human",
  };
  await updateOne(env, "conversations", { id: conversation.id }, convUpdates);

  // First handoff only: tell the customer the owner will reply.
  if (!wasHuman) {
    const ack = `Thanks, I received your ${label.toLowerCase()}. The owner will get back to you shortly.`;
    try {
      await sendWhatsAppMessage(env, {
        to: whatsappNumber,
        text: ack,
        phoneNumberId: account.phone_number_id,
      });
      await insertOne(env, "messages", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: ack,
      });
    } catch (err) {
      console.error("Media acknowledgement failed:", errMsg(err));
    }
  }

  const note = media
    ? `Sent ${kind === "image" ? "an image" : "a voice note"}${caption ? `: ${caption}` : ""}. Open the dashboard to view it.`
    : `Sent ${kind === "image" ? "an image" : "a voice note"} that could not be saved (too large or unsupported).`;
  await pushToBusiness(env, businessId, {
    body: `${contactName || whatsappNumber} sent ${kind === "image" ? "a photo" : "a voice note"}.`,
    conversationId: conversation.id,
  }); // never throws
  await forwardToOwner(env, account, {
    conversation: { ...conversation, ...convUpdates },
    whatsappNumber,
    customerName: contactName,
    text: note,
  });
  if (media) {
    await forwardMediaToOwner(env, account, { conversation, kind, url: media.url, caption });
  }
}
