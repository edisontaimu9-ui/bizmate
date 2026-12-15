import { selectOne, insertOne, updateOne } from "./db.js";
import { findOrCreateCustomer, findOrCreateActiveConversation } from "./conversationHelpers.js";
import { createSignedUploadUrl, buildPublicUrl } from "./storage.js";
import { getChannel } from "./channels/index.js";
import { getAccessTokenForBusiness } from "./credentials.js";
import { forwardToOwner, forwardMediaToOwner } from "./ownerRelay.js";
import { withinLimit } from "./rateLimit.js";
import { pushToBusiness } from "./webpush.js";
import { autoRoute } from "./routing.js";
import { customerLabel } from "./phoneMask.js";
import { inboundSpec, INBOUND_KINDS, KIND_WORDS, cleanFileName } from "./chatMedia.js";
import { insertReply, noteEvent } from "./events.js";
import { recordSource, whatsappSource, runFirstMessageRules } from "./source.js";

// Inbound images, voice notes, video and documents. The bot cannot understand media, so
// the message is saved, the chat is switched to human handoff, the customer
// gets a short acknowledgement and the owner is notified. No AI on media.

const GRAPH = "https://graph.facebook.com/v21.0";
const errMsg = (err) => (err instanceof Error ? err.message : String(err));

// Download from WhatsApp, upload to Neon Object Storage. Throws on any problem.
export async function downloadAndStore(env, businessId, mediaId, kind) {
  const auth = { Authorization: `Bearer ${await getAccessTokenForBusiness(env, businessId)}` };

  const metaRes = await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: auth });
  if (!metaRes.ok) throw new Error(`media lookup failed: ${metaRes.status}`);
  const meta = await metaRes.json();

  // "audio/ogg; codecs=opus" -> "audio/ogg"
  const mime = String(meta.mime_type || "").split(";")[0].trim().toLowerCase();
  const spec = inboundSpec(mime);
  if (!spec || spec.kind !== kind) throw new Error(`unsupported media type: ${mime || "unknown"}`);

  const max = spec.max;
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
  const kind = INBOUND_KINDS.includes(message.type) ? message.type : null;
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
  const words = KIND_WORDS[kind];
  const label = words.label;
  // Images, video and documents can carry a caption. Voice notes cannot.
  const caption = kind === "audio" ? "" : String(message[kind]?.caption || "").trim().slice(0, 1000);
  const fileName = kind === "document" ? cleanFileName(message.document?.filename) : null;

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
  const conversation = await findOrCreateActiveConversation(env, businessId, customer.id, account.id || null); // D1c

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
      media_filename: media ? fileName : null,
    });
  } catch (err) {
    const raced = await selectOne(env, "messages", {
      business_id: businessId,
      whatsapp_message_id: message.id,
    });
    if (raced) return;
    throw err;
  }

  // E4 / K1: a first message that is a photo, voice note, video or file carries the ad referral too.
  // Never overwrites an earlier source and never throws.
  await recordSource(env, businessId, { customer, conversation, channel: "whatsapp", source: whatsappSource(message) });

  const now = new Date().toISOString();
  await updateOne(env, "customers", { id: customer.id }, { last_message_at: now });

  const wasHuman = conversation.status === "human";
  const convUpdates = {
    last_message_preview: text.slice(0, 200),
    last_message_at: now,
    status: "human",
  };
  await updateOne(env, "conversations", { id: conversation.id }, convUpdates);
  if (!wasHuman) await noteEvent(env, businessId, conversation.id, "handoff", { reason: "media" });
  // Route only a chat that has just been handed to a person, or one already waiting for an agent.
  // A chat the owner took over by hand stays where it is. Never throws.
  const handed = { ...conversation, ...convUpdates };
  const routed = !wasHuman || conversation.awaiting_route ? await autoRoute(env, businessId, handed) : handed;

  // First handoff only: tell the customer the owner will reply.
  if (!wasHuman) {
    const ack = `Thanks, I received your ${words.ack}. The owner will get back to you shortly.`;
    try {
      await getChannel("whatsapp").sendText(env, {
        to: whatsappNumber,
        text: ack,
        from: account.phone_number_id,
      });
      await insertReply(env, "system", {
        business_id: businessId,
        conversation_id: conversation.id,
        sender: "assistant",
        text: ack,
      });
    } catch (err) {
      console.error("Media acknowledgement failed:", errMsg(err));
    }
  }

  // K2: the chat is with a person now, so a rule that starts a flow is skipped; text, template, tag and assign rules still run. Never throws.
  await runFirstMessageRules(env, businessId, { customer, conversation: routed, source: whatsappSource(message), text });

  const what = kind === "image" ? "an image" : words.push;
  const note = media
    ? `Sent ${what}${fileName ? ` (${fileName})` : ""}${caption ? `: ${caption}` : ""}. Open the dashboard to view it.`
    : `Sent ${what} that could not be saved (too large or unsupported).`;
  await pushToBusiness(env, businessId, {
    body: `${customerLabel(contactName, whatsappNumber)} sent ${words.push}.`,
    conversationId: conversation.id,
  }); // never throws
  await forwardToOwner(env, account, {
    conversation: routed,
    whatsappNumber,
    customerName: contactName,
    text: note,
  });
  if (media) {
    await forwardMediaToOwner(env, account, { conversation, kind, url: media.url, caption, filename: fileName });
  }
}
