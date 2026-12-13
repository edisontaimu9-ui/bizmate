import { numberByPhoneId, numberByWebhookKey } from "../lib/numberLookup.js";
import { numberActive } from "../lib/planLimits.js";
import { summarize } from "../lib/flowEngine.js";
import { processInboundMessage } from "../lib/inboundMessage.js";
import { getChannel } from "../lib/channels/index.js";
import { whatsappSource } from "../lib/source.js";
import { verifyWhatsAppSignature } from "../lib/whatsappSignature.js";
import { decryptSecret, secretContext, getSharedConfig } from "../lib/credentials.js";
import { isOwnerNumber, handleOwnerMessage, forwardToOwner, markOwnerActive } from "../lib/ownerRelay.js";
import { handleInboundMedia } from "../lib/inboundMedia.js";
import { recordTemplateStatus, markTemplateReply } from "../lib/templateStatus.js";
import { pushToBusiness } from "../lib/webpush.js";
import { customerLabel } from "../lib/phoneMask.js";
import { inboundText } from "../lib/inboundText.js";
import { metaInteractive } from "../lib/browse.js";
import { isUuid } from "../lib/orders.js";
import { money } from "../lib/chatFormat.js";
import { cartText, productNames, CART_REPLY } from "../lib/cartText.js";
import { isAllowedPhoneNumberId } from "../lib/credentials.js";
import { handleCoexistenceChange } from "../lib/coexistenceWebhook.js";

// GET /webhooks/whatsapp — Meta's verification handshake, called once when
// you configure the webhook in Meta's dashboard. Public endpoint, no bearer
// token: Meta calls this directly and expects the raw challenge string
// echoed back as plain text.
const KEY_RE = /^[a-f0-9]{48}$/;

// Look up the business behind /webhooks/whatsapp/:key. Null if the key is
// malformed, unknown, or the business is disconnected.
async function accountForKey(env, key) {
  if (!KEY_RE.test(String(key || ""))) return null;
  const account = await numberByWebhookKey(env, key); // D1b
  return account && account.status === "connected" ? account : null;
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export async function verifyWebhook(request, env, params = {}) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");

  // Per-business URL: the verify token is that business's own.
  if (params.key) {
    const account = await accountForKey(env, params.key);
    if (mode === "subscribe" && account && account.verify_token && safeEqual(token || "", account.verify_token)) {
      return new Response(challenge, { status: 200 });
    }
    return new Response("Forbidden", { status: 403 });
  }

  // Shared endpoint: the verify token comes from the database (env fallback).
  // Reject if it isn't configured (empty/undefined must never match).
  const shared = await getSharedConfig(env);
  if (mode === "subscribe" && shared.verifyToken && safeEqual(token || "", shared.verifyToken)) {
    return new Response(challenge, { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

// POST /webhooks/whatsapp — inbound message delivery. Public — authenticated
// via the X-Hub-Signature-256 HMAC instead of a bearer token, since Meta
// doesn't send one. ALWAYS returns 200 once the signature checks out, even
// if internal processing fails: Meta retries aggressively (and can
// eventually disable a webhook) on non-200 responses, so processing errors
// are logged and swallowed here rather than surfaced as a failed response.
export async function receiveWebhook(request, env, params = {}) {
  const rawBody = await request.text();

  // Per-business URL: verify with THAT business's app secret, and only ever
  // process messages for that business's own number.
  let scopedAccount = null;
  let appSecret = null;
  if (!params.key) appSecret = (await getSharedConfig(env)).appSecret;
  if (params.key) {
    scopedAccount = await accountForKey(env, params.key);
    if (!scopedAccount || !scopedAccount.app_secret_enc) {
      console.error("WhatsApp webhook: unknown or disconnected webhook key");
      return new Response("Forbidden", { status: 403 });
    }
    appSecret = await decryptSecret(env, scopedAccount.app_secret_enc, secretContext(scopedAccount.business_id));
  }

  const signatureOk = await verifyWhatsAppSignature(
    rawBody,
    request.headers.get("x-hub-signature-256"),
    appSecret
  );
  if (!signatureOk) {
    console.error("WhatsApp webhook: signature verification failed");
    return new Response("Forbidden", { status: 403 });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response("EVENT_RECEIVED", { status: 200 });
  }

  try {
    await processPayload(env, payload, scopedAccount);
  } catch (err) {
    console.error("WhatsApp webhook processing error:", err);
  }

  return new Response("EVENT_RECEIVED", { status: 200 });
}

async function processPayload(env, payload, scopedAccount = null) {
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      // D7/D8: echoes of Business app messages, history import, contacts, account changes.
      if (await handleCoexistenceChange(env, entry, change, scopedAccount)) continue;
      const value = change.value || {};
      const phoneNumberId = value.metadata?.phone_number_id;
      const messages = value.messages || [];
      // No messages here usually means a status update (sent/delivered/
      // read receipt) rather than an inbound message — nothing to do.
      for (const st of value.statuses || []) {
        if (st.status === "failed") console.error("WhatsApp delivery failed:", JSON.stringify(st.errors || st));
        await recordTemplateStatus(env, st);
      }
      if (!phoneNumberId || messages.length === 0) continue;

      let account;
      if (scopedAccount) {
        // A signed payload on a business's own URL may only name that business's own
        // numbers (D1c-2: several numbers can share one Meta app and one URL).
        if (String(phoneNumberId) === String(scopedAccount.phone_number_id)) {
          account = scopedAccount;
        } else {
          const other = await numberByPhoneId(env, phoneNumberId);
          if (!other || other.business_id !== scopedAccount.business_id || other.status !== "connected") {
            console.error("WhatsApp webhook: phone_number_id does not match this business's webhook key");
            continue;
          }
          account = other;
        }
      } else {
        account = await numberByPhoneId(env, phoneNumberId); // D1b
        if (!account) {
          console.error(`WhatsApp webhook: no business connected for phone_number_id ${phoneNumberId}`);
          continue;
        }
        // Businesses with their own credentials are signed with their own app
        // secret on their own URL, never through the shared endpoint.
        // D6: a number connected through Facebook (connection = embedded) has a token but is
        // signed by BizMate's own Meta app, so it belongs on this shared endpoint.
        if (account.access_token_enc && account.connection !== "embedded") {
          console.error(`WhatsApp webhook: ${phoneNumberId} uses its own webhook URL, ignoring shared endpoint`);
          continue;
        }
      }

      // G4b-2: a number beyond the plan's number limit is paused: its messages are not answered
      if (!(await numberActive(env, account))) {
        console.error("WhatsApp webhook: number is over the plan limit, message ignored");
        continue;
      }

      for (const message of messages) {
        await handleInboundMessage(env, account, message, value.contacts);
      }
    }
  }
}

async function handleInboundMessage(env, account, message, contacts) {
  const businessId = account.business_id;

  // Messages from the owner's own WhatsApp number are replies to forwarded
  // customer messages, not customer chats. No-op unless OWNER_WHATSAPP_NUMBER
  // is set.
  if (await isOwnerNumber(env, businessId, message.from)) {
    await markOwnerActive(env, businessId);
    await handleOwnerMessage(env, account, message);
    return;
  }

  await markTemplateReply(env, businessId, message.from, message.context && message.context.id);

  // Text is understood by the bot. Images, voice notes, video and documents are saved
  // and handed to the owner (handleInboundMedia). Other types (stickers, locations...)
  // are ignored rather than breaking the pipeline.
  if (message.type === "image" || message.type === "audio" || message.type === "video" || message.type === "document") {
    await handleInboundMedia(env, account, message, contacts);
    return;
  }
  // Typed text, or the text of a tapped template button / reply button / list row.
  let text = inboundText(message);
  // F2b: a cart sent from the catalogue becomes a text for a person to confirm.
  let handoff = null;
  let catalogCart = null;
  if (message.type === "order") {
    // F3: the cart's items, for ordering in chat (retailer id = our product id).
    catalogCart = (Array.isArray(message.order && message.order.product_items) ? message.order.product_items : [])
      .filter((i) => i && isUuid(String(i.product_retailer_id)))
      .slice(0, 40)
      .map((i) => ({ id: String(i.product_retailer_id), qty: Number(i.quantity) || 1 }));
    try {
      text = cartText(message.order, await productNames(env, businessId, message.order));
    } catch (err) {
      console.error("Failed to read catalogue cart:", err instanceof Error ? err.message : String(err));
      text = "";
    }
    if (text) handoff = { reply: CART_REPLY };
  }
  if (!text) return;

  const whatsappNumber = message.from;
  const contactName = contacts?.find((c) => c.wa_id === whatsappNumber)?.profile?.name || null;

  const result = await processInboundMessage(env, businessId, {
    whatsappNumber,
    customerName: contactName,
    text,
    whatsappMessageId: message.id,
    numberId: account.id || null, // D1c: the number this chat came in on
    source: whatsappSource(message), // E4: set when the customer came from a click-to-WhatsApp ad
    handoff,
    catalogCart,
    inputKind: message.type === "text" ? "typed" : message.type === "button" || message.type === "interactive" ? "tap" : null, // J5
  });

  // Photos of recommended products, right after the text reply. A product page from the menu (F2)
  // sends its photo first, so the buttons under it are the last thing on screen.
  const sendPhotos = async () => {
    for (const m of result.recommendedMedia || []) {
      try {
        await getChannel("whatsapp").sendMedia(env, { to: whatsappNumber, kind: "image", url: m.url, caption: m.caption, from: account.phone_number_id });
      } catch (err) {
        console.error("Failed to send product photo:", err instanceof Error ? err.message : String(err));
      }
    }
  };
  // F2b: with catalogue messages on, a product list or a single product goes out from the WhatsApp
  // catalogue. Own Meta app numbers only (a shared number's catalogue is the operator's). If Meta
  // refuses it, the normal menu below is sent instead.
  let metaSent = false;
  if (result.browsed && result.metaList) {
    try {
      if (!(await isAllowedPhoneNumberId(env, account.phone_number_id))) {
        await getChannel("whatsapp").sendInteractive(env, { to: whatsappNumber, interactive: metaInteractive(result.metaList), from: account.phone_number_id });
        metaSent = true;
      }
    } catch (err) {
      console.error("Failed to send catalogue message, sending the menu:", err instanceof Error ? err.message : String(err));
    }
  }

  if (result.browsed && !metaSent) await sendPhotos();

  if (result.assistantMessage && !metaSent) {
    let sent = false;
    // F2: the menu goes out as a WhatsApp list or buttons. If Meta refuses it, the numbered text still works.
    if (result.interactive) {
      try {
        await getChannel("whatsapp").sendInteractive(env, { to: whatsappNumber, interactive: result.interactive, from: account.phone_number_id });
        sent = true;
      } catch (err) {
        console.error("Failed to send WhatsApp menu, sending text:", err instanceof Error ? err.message : String(err));
      }
    }
    if (!sent) {
      try {
        await getChannel("whatsapp").sendText(env, {
          to: whatsappNumber,
          text: result.assistantMessage.text,
          from: account.phone_number_id,
        });
      } catch (err) {
        console.error("Failed to send WhatsApp reply:", err instanceof Error ? err.message : String(err));
      }
    }
  }

  if (!result.browsed) await sendPhotos();

  // New appointment request: tell the owner so they can confirm or decline.
  if (result.bookingRequested) {
    const b = result.bookingRequested;
    await pushToBusiness(env, businessId, {
      body: `${customerLabel(contactName, whatsappNumber)} wants to book ${b.when}.`,
      conversationId: result.conversation?.id,
    }); // never throws
    await forwardToOwner(env, account, {
      conversation: result.conversation,
      whatsappNumber,
      customerName: contactName,
      text: `Appointment request${b.service ? " for " + b.service : ""}: ${b.when}. Confirm or decline on the Appointments page.`,
    });
  }

  // Finished info-collection flow: tell the owner what the customer answered.
  if (result.flowCompleted) {
    await pushToBusiness(env, businessId, {
      body: result.flowCompleted.lead?.status === "hot"
        ? `HOT LEAD: ${customerLabel(contactName, whatsappNumber)} completed "${result.flowCompleted.flowName}".`
        : `${customerLabel(contactName, whatsappNumber)} completed "${result.flowCompleted.flowName}".`,
      conversationId: result.conversation?.id,
    }); // never throws
    await forwardToOwner(env, account, {
      conversation: result.conversation,
      whatsappNumber,
      customerName: contactName,
      text: summarize(result.flowCompleted.flowName, result.flowCompleted.answers, result.flowCompleted.lead),
    });
  }

  // F3: an order placed in chat. The team already got a push; the owner's own WhatsApp hears it too.
  if (result.orderPlaced && !result.duplicate) {
    await forwardToOwner(env, account, {
      conversation: result.conversation,
      whatsappNumber,
      customerName: contactName,
      text: `NEW ORDER #${result.orderPlaced.order_no}: ${result.orderPlaced.items} item${result.orderPlaced.items === 1 ? "" : "s"}, ${money(result.orderPlaced.total, result.orderPlaced.currency)}. Open the Orders page to confirm it`,
    }); // never throws
  }

  // A customer who just turned unhappy: alert the owner at once. When the chat
  // is also handed to a person, the handoff alert below already relays it.
  if (result.complaintNew && !result.duplicate) {
    await pushToBusiness(env, businessId, {
      body: `Complaint from ${customerLabel(contactName, whatsappNumber)}.`,
      conversationId: result.conversation?.id,
    }); // never throws
    if (result.conversation?.status !== "human") {
      await forwardToOwner(env, account, {
        conversation: result.conversation,
        whatsappNumber,
        customerName: contactName,
        text: `COMPLAINT: ${text}`,
      });
    }
  }

  // Human handoff: pass the customer's message on to the owner's WhatsApp.
  // Duplicates come back with no conversation, so they are not forwarded twice.
  if (result.conversation?.status === "human" && !result.duplicate) {
    await pushToBusiness(env, businessId, {
      body: `${customerLabel(contactName, whatsappNumber)} is waiting for you.`,
      conversationId: result.conversation.id,
    }); // never throws
    await forwardToOwner(env, account, {
      conversation: result.conversation,
      whatsappNumber,
      customerName: contactName,
      text,
    });
  }
}
