import { selectOne, insertOne, updateOne } from "./db.js";
import { findOrCreateCustomerByIdentity, findOrCreateActiveConversation } from "./conversationHelpers.js";
import { createSignedUploadUrl, buildPublicUrl } from "./storage.js";
import { getChannel } from "./channels/index.js";
import { withinLimit } from "./rateLimit.js";
import { pushToBusiness } from "./webpush.js";
import { forwardChannelToOwner } from "./ownerRelay.js";
import { autoRoute } from "./routing.js";
import { customerLabel, handleLabel } from "./phoneMask.js";
import { inboundSpec, KIND_WORDS, cleanFileName } from "./chatMedia.js";
import { tgCall } from "./telegram.js";
import { recordSource } from "./source.js";
import { insertReply, noteEvent } from "./events.js";

// E3: a photo, voice note, video or document sent to the bot. Same rules as WhatsApp media
// (lib/inboundMedia.js): the assistant cannot understand files, so the message is saved, the chat
// goes to a person, the customer gets one short acknowledgement and staff get a push.

const errMsg = (err) => (err instanceof Error ? err.message : String(err));

// What the message carries: { kind, fileId, mime, size, filename, caption } or null.
export function mediaOf(msg) {
  const caption = String(msg.caption || "").trim().slice(0, 1000);
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    return { kind: "image", fileId: p.file_id, mime: "image/jpeg", size: p.file_size, filename: null, caption };
  }
  if (msg.voice) return { kind: "audio", fileId: msg.voice.file_id, mime: msg.voice.mime_type || "audio/ogg", size: msg.voice.file_size, filename: null, caption: "" };
  if (msg.audio) return { kind: "audio", fileId: msg.audio.file_id, mime: msg.audio.mime_type || "audio/mpeg", size: msg.audio.file_size, filename: null, caption: "" };
  if (msg.video) return { kind: "video", fileId: msg.video.file_id, mime: msg.video.mime_type || "video/mp4", size: msg.video.file_size, filename: null, caption };
  if (msg.document) return { kind: "document", fileId: msg.document.file_id, mime: msg.document.mime_type || "", size: msg.document.file_size, filename: cleanFileName(msg.document.file_name), caption };
  return null;
}

// Download from Telegram, upload to storage. Throws on any problem.
async function downloadAndStore(env, bot, m) {
  const mime = String(m.mime).split(";")[0].trim().toLowerCase();
  const spec = inboundSpec(mime);
  if (!spec || spec.kind !== m.kind) throw new Error(`unsupported media type: ${mime || "unknown"}`);
  if (Number(m.size) > spec.max) throw new Error("media too large");
  const info = await tgCall(bot.token, "getFile", { file_id: m.fileId });
  if (!info.file_path) throw new Error("file path missing");
  const res = await fetch(`https://api.telegram.org/file/bot${bot.token}/${info.file_path}`);
  if (!res.ok) throw new Error(`media download failed: ${res.status}`);
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > spec.max) throw new Error("media too large");
  const path = `telegram-media/${bot.business_id}/${crypto.randomUUID()}.${spec.ext}`;
  const put = await fetch(await createSignedUploadUrl(env, path, mime), { method: "PUT", headers: { "Content-Type": mime }, body: bytes });
  if (!put.ok) throw new Error(`storage upload failed: ${put.status}`);
  return { url: buildPublicUrl(env, path), mime };
}

export async function handleTelegramMedia(env, bot, msg, { chatId, name, messageId }) {
  const businessId = bot.business_id;
  const m = mediaOf(msg);
  if (!m) return;

  const seen = await selectOne(env, "messages", { business_id: businessId, whatsapp_message_id: messageId });
  if (seen) return;
  if (!(await withinLimit(env, "RL_CUSTOMER", `${businessId}:telegram:${chatId}`))) {
    console.error(`rate limited (telegram media): business ${businessId}`);
    return;
  }

  const words = KIND_WORDS[m.kind];
  let media = null;
  try {
    media = await downloadAndStore(env, bot, m);
  } catch (err) {
    console.error("Telegram media failed:", errMsg(err));
  }
  const text = m.caption || (media ? `[${words.label}]` : `[${words.label} could not be saved]`);

  const customer = await findOrCreateCustomerByIdentity(env, businessId, "telegram", chatId, name);
  const conversation = await findOrCreateActiveConversation(env, businessId, customer.id, null, { channel: "telegram", externalId: chatId });
  await recordSource(env, businessId, { customer, conversation, channel: "telegram", source: null }); // E4

  try {
    await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: conversation.id,
      sender: "customer",
      text,
      whatsapp_message_id: messageId,
      media_type: media ? m.kind : null,
      media_url: media ? media.url : null,
      media_mime: media ? media.mime : null,
      media_filename: media ? m.filename : null,
    });
  } catch (err) {
    if (await selectOne(env, "messages", { business_id: businessId, whatsapp_message_id: messageId })) return;
    throw err;
  }

  const now = new Date().toISOString();
  await updateOne(env, "customers", { id: customer.id }, { last_message_at: now });
  const wasHuman = conversation.status === "human";
  const updates = { last_message_preview: text.slice(0, 200), last_message_at: now, status: "human" };
  await updateOne(env, "conversations", { id: conversation.id }, updates);
  if (!wasHuman) await noteEvent(env, businessId, conversation.id, "handoff", { reason: "media" });
  if (!wasHuman || conversation.awaiting_route) await autoRoute(env, businessId, { ...conversation, ...updates }); // never throws

  if (!wasHuman) {
    const ack = `Thanks, I received your ${words.ack}. The owner will get back to you shortly.`;
    try {
      await getChannel("telegram").sendText(env, { businessId, to: chatId, text: ack });
      await insertReply(env, "system", { business_id: businessId, conversation_id: conversation.id, sender: "assistant", text: ack });
    } catch (err) {
      console.error("Telegram acknowledgement failed:", errMsg(err));
    }
  }

  await pushToBusiness(env, businessId, {
    body: `${customerLabel(name, null, handleLabel("Telegram contact", chatId))} sent ${words.push}.`,
    conversationId: conversation.id,
  }); // never throws

  // Also to the owner's WhatsApp, like a WhatsApp customer's file (note first, then the file).
  const what = m.kind === "image" ? "an image" : words.push;
  const note = media
    ? `Sent ${what}${m.filename ? ` (${m.filename})` : ""}${m.caption ? `: ${m.caption}` : ""}. Open the dashboard to view it.`
    : `Sent ${what} that could not be saved (too large or unsupported).`;
  await forwardChannelToOwner(env, businessId, {
    conversation: { ...conversation, ...updates },
    channelLabel: "Telegram",
    name,
    handle: handleLabel("Telegram contact", chatId),
    text: note,
    media: media ? { kind: m.kind, url: media.url, caption: m.caption, filename: m.filename } : null,
  }); // never throws
}
