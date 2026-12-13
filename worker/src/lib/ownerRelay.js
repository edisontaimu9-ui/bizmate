import { selectOne, insertOne, updateOne } from "./db.js";
import { sendingNumberFor, defaultNumberForBusiness } from "./numberLookup.js";
import { getChannel, channelOf, recipientFor } from "./channels/index.js";
import { getAccessToken } from "./credentials.js";
import { downloadAndStore } from "./inboundMedia.js";
import { INBOUND_KINDS, KIND_WORDS, cleanFileName } from "./chatMedia.js";
import { noteEvent } from "./events.js";

// Owner relay: lets the owner answer human-handoff chats from their own
// WhatsApp instead of the dashboard.
//
//  - When a conversation is in "human" status, each customer message is
//    forwarded to the owner's WhatsApp number.
//  - The owner swipe-replies to a forwarded message; the reply is sent to
//    that customer and stored as an "owner" message.
//
// The owner's number is stored per business in
// businesses.owner_whatsapp_number (country code, digits only, e.g.
// 265881234567). If a business has none, the OWNER_WHATSAPP_NUMBER secret is
// used as a fallback. If neither is set, everything here is a no-op and the
// app behaves exactly as before.
//
// 24-hour rule: Meta only allows free-form messages to the owner within 24
// hours of the owner's last message to the business number. If the free-form
// forward fails, we fall back to the approved utility template
// (customer_message_alert, English, two variables: who, message). The owner
// can still swipe-reply to the template message.

const MAX_FORWARD_TEXT_CHARS = 3500;
const MAX_NAME_CHARS = 60;
const ALERT_TEMPLATE_DEFAULT = "customer_message_alert";
const ALERT_TEMPLATE_LANGUAGE = "en";
const MAX_TEMPLATE_PARAM_CHARS = 500;
// A forwarded message older than this is not a valid swipe-reply target.
// WhatsApp's own customer window is 24 hours, so replies would fail anyway.
const RELAY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function digits(value) {
  return String(value || "").replace(/\D/g, "");
}

// Owner number for one business (its own column first, then the global
// secret) plus when the owner last messaged the business number. number is
// digits only, or "" if none is configured.
async function getOwnerInfo(env, businessId) {
  let own = "";
  let lastAt = null;
  try {
    const business = await selectOne(env, "businesses", { id: businessId });
    own = digits(business?.owner_whatsapp_number);
    lastAt = business?.owner_last_message_at || null;
  } catch (err) {
    console.error("Owner relay: owner lookup failed:", err instanceof Error ? err.message : String(err));
    return { number: "", lastAt: null }; // on a lookup error do not guess another owner
  }
  return { number: own || digits(env.OWNER_WHATSAPP_NUMBER), lastAt };
}

async function getOwnerNumber(env, businessId) {
  return (await getOwnerInfo(env, businessId)).number;
}

// Meta accepts a free-form message to a number outside its 24 hour window
// (HTTP 200) and only fails it later (error 131047), so the send call never
// throws and the template fallback never runs. We track the window ourselves:
// free-form only if the owner messaged the business number within the last
// 23 hours, otherwise send the approved template straight away.
const OWNER_WINDOW_MS = 23 * 60 * 60 * 1000;

export function ownerWindowOpen(lastAt, now = Date.now()) {
  if (!lastAt) return false;
  const t = new Date(lastAt).getTime();
  return Number.isFinite(t) && t <= now + 60 * 1000 && now - t < OWNER_WINDOW_MS;
}

// Call for every inbound message from the owner's number. Never throws.
export async function markOwnerActive(env, businessId) {
  try {
    await updateOne(env, "businesses", { id: businessId }, { owner_last_message_at: new Date().toISOString() });
  } catch (err) {
    console.error("Owner relay: could not record owner activity:", err instanceof Error ? err.message : String(err));
  }
}

export async function isOwnerNumber(env, businessId, from) {
  const owner = await getOwnerNumber(env, businessId);
  return owner.length > 0 && digits(from) === owner;
}

async function sendToOwner(env, account, ownerNumber, text) {
  // The owner is always reached on WhatsApp (the relay), whatever channel the customer is on.
  const data = await getChannel("whatsapp").sendText(env, {
    to: ownerNumber,
    text,
    from: account.phone_number_id,
  });
  return data?.messages?.[0]?.id || null;
}

// Template parameters may not contain newlines, tabs or runs of 4+ spaces.
function templateParam(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max) || "-";
}

async function sendTemplateToOwner(env, account, ownerNumber, who, text) {
  const from = String(account.phone_number_id || "").trim();
  const token = await getAccessToken(env, from); // throws if no credentials
  const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: ownerNumber,
      type: "template",
      template: {
        name: env.OWNER_ALERT_TEMPLATE || ALERT_TEMPLATE_DEFAULT,
        language: { code: ALERT_TEMPLATE_LANGUAGE },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: templateParam(who, 100) },
              { type: "text", text: templateParam(text, MAX_TEMPLATE_PARAM_CHARS) },
            ],
          },
        ],
      },
    }),
  });
  if (!res.ok) {
    throw new Error(`WhatsApp template send failed: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  return data?.messages?.[0]?.id || null;
}

async function hintOwner(env, account, ownerNumber, text) {
  try {
    await sendToOwner(env, account, ownerNumber, text);
  } catch (err) {
    console.error("Owner relay hint failed:", err instanceof Error ? err.message : String(err));
  }
}

// Forward a customer message to the owner and remember the id of the
// forwarded message, so the owner's swipe-reply can be mapped back to the
// conversation. Never throws: a failed forward must not break the webhook.
// who (optional) is the whole label for a customer who has no phone number, e.g.
// "Tadala (Telegram)"; without it the label is built from the name and number as before.
export async function forwardToOwner(env, account, { conversation, whatsappNumber, customerName, text, who: whoLabel }) {
  try {
    const { number: ownerNumber, lastAt } = await getOwnerInfo(env, account.business_id);
    if (!ownerNumber) return;
    const name = customerName
      ? String(customerName).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, MAX_NAME_CHARS)
      : "";
    const who = whoLabel
      ? String(whoLabel).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 100)
      : name ? `${name} (+${whatsappNumber})` : `+${whatsappNumber}`;
    const body = `${who}:\n${text.slice(0, MAX_FORWARD_TEXT_CHARS)}\n\nSwipe-reply to this message to answer.`;
    let wamid;
    if (ownerWindowOpen(lastAt)) {
      try {
        wamid = await sendToOwner(env, account, ownerNumber, body);
      } catch (err) {
        console.error(
          "Owner relay free-form forward failed, trying template:",
          err instanceof Error ? err.message : String(err)
        );
        wamid = await sendTemplateToOwner(env, account, ownerNumber, who, text);
      }
    } else {
      wamid = await sendTemplateToOwner(env, account, ownerNumber, who, text);
    }
    if (wamid) {
      await insertOne(env, "owner_relay_messages", {
        wamid,
        business_id: String(account.business_id),
        conversation_id: String(conversation.id),
      });
    }
  } catch (err) {
    console.error("Owner relay forward failed:", err instanceof Error ? err.message : String(err));
  }
}

// G4: a plain notice (a billing reminder) to the owner's WhatsApp. There is no chat behind it, so nothing is
// stored for swipe-reply. Same window rule as the relay: free-form inside the owner's 23 hour window,
// otherwise the approved utility template (who, message). Returns true when a send was accepted. Never throws.
export async function sendOwnerNotice(env, businessId, who, text) {
  try {
    const account = await defaultNumberForBusiness(env, businessId);
    if (!account || account.status !== "connected") return false;
    const { number: ownerNumber, lastAt } = await getOwnerInfo(env, businessId);
    if (!ownerNumber) return false;
    const clean = (v, max) => String(v || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    if (ownerWindowOpen(lastAt)) {
      try {
        await sendToOwner(env, account, ownerNumber, `${clean(who, 100)}:\n${clean(text, 1000)}`);
        return true;
      } catch (err) {
        console.error("Owner notice free-form failed, trying template:", err instanceof Error ? err.message : String(err));
      }
    }
    // the approved template adds its own full stop after the text, so drop ours (no "kept..")
    await sendTemplateToOwner(env, account, ownerNumber, clean(who, 100), clean(text, MAX_TEMPLATE_PARAM_CHARS).replace(/[.\s]+$/, ""));
    return true;
  } catch (err) {
    console.error("Owner notice failed:", err instanceof Error ? err.message : String(err));
    return false;
  }
}

// A customer on a channel with no phone number (Telegram, web chat) written to the owner's
// WhatsApp the same way. Needs a connected WhatsApp number to send from; without one it does
// nothing (the push alert still goes out). The owner's swipe-reply then works as for WhatsApp
// chats: relayOwnerReply sends the answer through the chat's own channel. Never throws.
export async function forwardChannelToOwner(env, businessId, { conversation, channelLabel, name, handle, text, media }) {
  try {
    const account = await defaultNumberForBusiness(env, businessId);
    if (!account || account.status !== "connected") return;
    const shown = String(name || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, MAX_NAME_CHARS) || handle;
    const who = `${shown} (${channelLabel})`;
    await forwardToOwner(env, account, { conversation, who, text });
    if (media) await forwardMediaToOwner(env, account, { conversation, ...media });
  } catch (err) {
    console.error("Owner relay channel forward failed:", err instanceof Error ? err.message : String(err));
  }
}

// Handle an inbound message that came from the owner's own number.
// Never throws.
export async function handleOwnerMessage(env, account, message) {
  try {
    await relayOwnerReply(env, account, message);
  } catch (err) {
    console.error("Owner relay error:", err instanceof Error ? err.message : String(err));
  }
}

async function relayOwnerReply(env, account, message) {
  const ownerNumber = digits(message.from);
  const mediaKind = INBOUND_KINDS.includes(message.type) ? message.type : null;
  const text = message.type === "text" ? message.text?.body?.trim() : "";
  if (!text && !mediaKind) {
    if (message.type !== "text") {
      await hintOwner(env, account, ownerNumber, "You can reply with text, a photo, a voice note, a video or a document. Other kinds of message are not supported.");
    }
    return;
  }

  const businessId = account.business_id;
  const quotedId = message.context?.id;
  if (!quotedId) {
    await hintOwner(env, account, ownerNumber, "To answer a customer, swipe-reply to the message I forwarded from them. Reply /bot to hand a chat back to the assistant.");
    return;
  }

  // Meta retries deliveries: an owner reply we already stored is done.
  const seen = await selectOne(env, "messages", {
    business_id: businessId,
    whatsapp_message_id: message.id,
  });
  if (seen) return;

  const relay = await selectOne(env, "owner_relay_messages", {
    wamid: quotedId,
    business_id: String(businessId),
  });
  if (!relay) {
    await hintOwner(env, account, ownerNumber, "I could not tell which customer that was for. Swipe-reply to a message I forwarded from a customer.");
    return;
  }

  const forwardedAt = new Date(relay.created_at).getTime();
  if (Number.isFinite(forwardedAt) && Date.now() - forwardedAt > RELAY_MAX_AGE_MS) {
    await hintOwner(env, account, ownerNumber, "That message is too old to reply to. Reply to a newer forwarded message.");
    return;
  }

  const conversation = await selectOne(env, "conversations", {
    id: relay.conversation_id,
    business_id: businessId,
  });
  if (!conversation) return;
  // H4: "/bot" as the swipe-reply hands the chat back to the assistant (nothing is sent to the customer).
  if (text && /^\/bot$/i.test(text)) {
    if (conversation.status === "human") {
      await updateOne(env, "conversations", { id: conversation.id, business_id: businessId }, { status: "assistant", awaiting_route: false });
      await noteEvent(env, businessId, conversation.id, "returned", { reason: "staff", actor: "owner-phone" });
      await hintOwner(env, account, ownerNumber, "Done. This chat is back with the assistant.");
    } else {
      await hintOwner(env, account, ownerNumber, "That chat is already with the assistant.");
    }
    return;
  }
  if (conversation.status !== "human") {
    await hintOwner(env, account, ownerNumber, "That chat is not in human mode. Tap Take over in the dashboard, then reply again.");
    return;
  }

  const customer = await selectOne(env, "customers", {
    id: conversation.customer_id,
    business_id: businessId,
  });
  if (!customer) return;

  if (mediaKind) {
    await relayOwnerMedia(env, account, { message, kind: mediaKind, ownerNumber, businessId, conversation, customer });
    return;
  }

  // D1c: the customer is answered from the number the chat came in on (the owner's hints
  // and forwards still use the number the owner wrote to).
  const chatNumber = await sendingNumberFor(env, businessId, conversation);
  try {
    await getChannel(channelOf(conversation)).sendText(env, {
      businessId,
      to: recipientFor(conversation, customer),
      text,
      from: (chatNumber && chatNumber.phone_number_id) || account.phone_number_id,
    });
  } catch (err) {
    console.error("Owner relay send to customer failed:", err instanceof Error ? err.message : String(err));
    await hintOwner(env, account, ownerNumber, "Could not send. Free-form replies only work within 24 hours of the customer's last message.");
    return;
  }

  try {
    await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: conversation.id,
      sender: "owner",
      text,
      whatsapp_message_id: message.id,
    });
  } catch (err) {
    console.error("Owner relay: sent to customer but not saved:", err instanceof Error ? err.message : String(err));
    return;
  }

  try {
    await updateOne(env, "conversations", { id: conversation.id, business_id: businessId }, {
      last_message_preview: text.slice(0, 200),
      last_message_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Owner relay: preview update failed:", err instanceof Error ? err.message : String(err));
  }
}

// Forward an inbound image or voice note to the owner's WhatsApp by link.
// The wamid is stored too, so swipe-replying to the media also works.
// Never throws.
export async function forwardMediaToOwner(env, account, { conversation, kind, url, caption, filename }) {
  try {
    const { number: ownerNumber, lastAt } = await getOwnerInfo(env, account.business_id);
    if (!ownerNumber) return;
    // Media cannot use a template. Outside the owner's 24 hour window skip it;
    // the text alert already tells the owner to open the dashboard.
    if (!ownerWindowOpen(lastAt)) return;
    const from = String(account.phone_number_id || "").trim();
    const token = await getAccessToken(env, from);
    const media = { link: url };
    if (kind !== "audio" && caption) media.caption = String(caption).slice(0, 1000);
    if (kind === "document" && filename) media.filename = String(filename).slice(0, 100);
    const res = await fetch(`https://graph.facebook.com/v21.0/${from}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: ownerNumber,
        type: kind,
        [kind]: media,
      }),
    });
    if (!res.ok) throw new Error(`WhatsApp media forward failed: ${res.status} ${await res.text()}`);
    const data = await res.json();
    const wamid = data?.messages?.[0]?.id || null;
    if (wamid) {
      await insertOne(env, "owner_relay_messages", {
        wamid,
        business_id: String(account.business_id),
        conversation_id: String(conversation.id),
      });
    }
  } catch (err) {
    console.error("Owner relay media forward failed:", err instanceof Error ? err.message : String(err));
  }
}

// Owner swipe-replied with a photo, voice note, video or document: store it, send it to the
// customer by link, and record it as an owner message.
async function relayOwnerMedia(env, account, { message, kind, ownerNumber, businessId, conversation, customer }) {
  // Photos, video and documents can carry a caption. Voice notes cannot.
  const caption = kind === "audio" ? "" : String(message[kind]?.caption || "").trim().slice(0, 1000);
  const fileName = kind === "document" ? cleanFileName(message.document?.filename) : null;
  let media;
  try {
    media = await downloadAndStore(env, businessId, message[message.type]?.id, kind);
  } catch (err) {
    console.error("Owner media download failed:", err instanceof Error ? err.message : String(err));
    await hintOwner(env, account, ownerNumber, "Could not read that file. Photos up to 5 MB, voice notes up to 10 MB, video up to 16 MB and documents (PDF, Word, Excel, PowerPoint, TXT, CSV) up to 10 MB are supported.");
    return;
  }

  const chatNumber = await sendingNumberFor(env, businessId, conversation); // D1c
  try {
    await getChannel(channelOf(conversation)).sendMedia(env, {
      businessId,
      to: recipientFor(conversation, customer),
      kind,
      url: media.url,
      caption,
      filename: fileName,
      from: (chatNumber && chatNumber.phone_number_id) || account.phone_number_id,
    });
  } catch (err) {
    console.error("Owner media send to customer failed:", err instanceof Error ? err.message : String(err));
    await hintOwner(env, account, ownerNumber, "Could not send. Free-form replies only work within 24 hours of the customer's last message.");
    return;
  }

  const text = caption || `[${KIND_WORDS[kind].label}]`;
  try {
    await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: conversation.id,
      sender: "owner",
      text,
      whatsapp_message_id: message.id,
      media_type: kind,
      media_url: media.url,
      media_mime: media.mime,
      media_filename: fileName,
    });
    await updateOne(env, "conversations", { id: conversation.id, business_id: businessId }, {
      last_message_preview: text.slice(0, 200),
      last_message_at: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Owner media: sent but not saved:", err instanceof Error ? err.message : String(err));
  }
}
