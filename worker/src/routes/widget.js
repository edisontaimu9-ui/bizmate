import { query, insertOne, selectMany } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { enforceRateLimit, withinLimit } from "../lib/rateLimit.js";
import { processInboundMessage } from "../lib/inboundMessage.js";
import { findOrCreateCustomerByIdentity, findOrCreateActiveConversation } from "../lib/conversationHelpers.js";
import { autoRoute } from "../lib/routing.js";
import { pushToBusiness } from "../lib/webpush.js";
import { customerLabel, handleLabel } from "../lib/phoneMask.js";
import { alertAfterInbound } from "../lib/channelAlerts.js";
import { webSource, recordSource } from "../lib/source.js";
import { forwardChannelToOwner } from "../lib/ownerRelay.js";
import { LOADER_JS } from "../lib/widgetLoader.js";
import { loadStartChips } from "../lib/startChips.js";
import { chatPageHtml, chatPageHeaders } from "../lib/widgetPage.js";
import {
  KEY_RE, VISITOR_RE, MID_RE, loadWidget, publicConfig, visitorExternalId, widgetMessage,
  parseContact, cleanName, cleanText, MAX_TEXT,
} from "../lib/widget.js";
import { noteEvent } from "../lib/events.js";

// E2: the public side of the website chat widget. No sign-in: the public key says which business,
// the visitor secret says which chat. Replies reach the visitor by polling (see widgetPage.js).
// Same-origin only (the chat page is served from this Worker), so no CORS headers are needed.

function ipOf(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

async function readBody(request) {
  try {
    const b = await request.json();
    return b && typeof b === "object" ? b : {};
  } catch {
    throw new HttpError("Send a JSON body", 400);
  }
}

function visitorOf(body) {
  const v = body.visitor;
  if (typeof v !== "string" || !VISITOR_RE.test(v)) throw new HttpError("Missing visitor id", 422);
  return v;
}

function midOf(body) {
  if (typeof body.mid !== "string" || !MID_RE.test(body.mid)) throw new HttpError("Missing message id", 422);
  return body.mid;
}

// GET /widget.js
export async function widgetLoader() {
  return new Response(LOADER_JS, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// GET /widget/:key  (the iframe page)
export async function widgetPage(request, env, params) {
  if (!KEY_RE.test(params.key)) return new Response("Not found", { status: 404 });
  let w;
  try {
    w = await loadWidget(env, params.key);
  } catch {
    return new Response("Chat is not available", { status: 404, headers: { "Content-Type": "text/plain" } });
  }
  return new Response(chatPageHtml(params.key), { headers: chatPageHeaders(w.allowed_origins, env) });
}

// GET /api/widget/:key/config
export async function widgetConfig(request, env, params) {
  await enforceRateLimit(env, "RL_API", `widget:${ipOf(request)}`);
  const w = await loadWidget(env, params.key);
  // E9b: the owner's start chips for a new chat (label and text only; never throws, empty means none).
  const chips = (await loadStartChips(env, w.business_id)).map((c) => ({ label: c.label, text: c.text }));
  return json({ ...publicConfig(w), chips });
}

// The visitor's latest web chat (conversation id and status), or null.
async function visitorChat(env, businessId, externalId) {
  const rows = await query(
    env,
    "select c.id, c.status from customer_identities i " +
      "join conversations c on c.customer_id = i.customer_id and c.business_id = i.business_id and c.channel = 'web' " +
      "where i.business_id = $1 and i.channel = 'web' and i.external_id = $2 and c.external_id = i.external_id order by c.created_at desc limit 1",
    [businessId, externalId]
  );
  return rows[0] || null;
}

const MSG_COLS = "id, sender, text, media_type, media_url, created_at";

// POST /api/widget/:key/poll   { visitor, since? }  -> { messages, status }
// since (an ISO time) returns messages from that moment on, including the one at that moment
// (the page ignores ids it has already shown). Without since: the last 50 messages.
export async function widgetPoll(request, env, params) {
  await enforceRateLimit(env, "RL_API", `widget:${ipOf(request)}`);
  const w = await loadWidget(env, params.key);
  const body = await readBody(request);
  const visitor = visitorOf(body);
  const chat = await visitorChat(env, w.business_id, await visitorExternalId(w.business_id, visitor));
  if (!chat) return json({ messages: [], status: null });

  let rows;
  if (typeof body.since === "string" && !Number.isNaN(Date.parse(body.since))) {
    rows = await query(
      env,
      `select ${MSG_COLS} from messages where conversation_id = $1 and business_id = $2 and created_at >= $3 order by created_at asc limit 100`,
      [chat.id, w.business_id, body.since]
    );
  } else {
    rows = (await query(
      env,
      `select ${MSG_COLS} from messages where conversation_id = $1 and business_id = $2 order by created_at desc limit 50`,
      [chat.id, w.business_id]
    )).reverse();
  }
  return json({ messages: rows.map(widgetMessage), status: chat.status });
}

async function saveContact(env, businessId, customerId, contact) {
  if (!contact) return;
  // The visitor's own details never replace what the business already knows.
  await query(
    env,
    "update customers set custom_fields = $1::jsonb || coalesce(custom_fields, '{}'::jsonb) where id = $2 and business_id = $3",
    [JSON.stringify({ [contact.key]: contact.value }), customerId, businessId]
  ).catch((err) => console.error("widget contact save failed:", err instanceof Error ? err.message : String(err)));
}

// POST /api/widget/:key/messages   { visitor, mid, text, name?, contact? }
export async function widgetSend(request, env, params) {
  await enforceRateLimit(env, "RL_API", `widget:${ipOf(request)}`);
  const w = await loadWidget(env, params.key);
  const businessId = w.business_id;
  const body = await readBody(request);
  const visitor = visitorOf(body);
  const mid = midOf(body);
  const text = cleanText(body.text);
  const name = cleanName(body.name);
  const contact = parseContact(body.contact);
  const externalId = await visitorExternalId(businessId, visitor);

  const result = await processInboundMessage(env, businessId, {
    channel: "web",
    externalId,
    customerName: name,
    text,
    whatsappMessageId: `web:${mid}`,
    source: webSource(body.source), // E4: page, landing page, referrer and UTM from the widget script
  });

  const conv = result.conversation;
  const convId = (conv && conv.id) || (result.customerMessage && result.customerMessage.conversation_id);
  if (conv && conv.customer_id) await saveContact(env, businessId, conv.customer_id, contact);

  await alertAfterInbound(env, businessId, { channelLabel: "Web chat", handleName: "Web visitor", name, externalId, text, result });

  // Everything from the visitor's message on: their message, the reply, product photos.
  let messages = [];
  let status = conv ? conv.status : null;
  if (convId && result.customerMessage) {
    const rows = await query(
      env,
      `select ${MSG_COLS} from messages where conversation_id = $1 and business_id = $2 and created_at >= $3 order by created_at asc limit 20`,
      [convId, businessId, result.customerMessage.created_at]
    );
    messages = rows.map(widgetMessage);
    if (!conv) status = (await query(env, "select status from conversations where id = $1 and business_id = $2", [convId, businessId]))[0]?.status || null;
  }
  return json({ ok: true, messages, status });
}

// POST /api/widget/:key/offline   { visitor, mid, text, contact, name? }
// A message left while the business is closed. It goes straight to people: the assistant stays out.
export async function widgetOffline(request, env, params) {
  await enforceRateLimit(env, "RL_API", `widget:${ipOf(request)}`);
  const w = await loadWidget(env, params.key);
  const businessId = w.business_id;
  const body = await readBody(request);
  const visitor = visitorOf(body);
  const mid = midOf(body);
  const text = cleanText(body.text);
  const name = cleanName(body.name);
  const contact = parseContact(body.contact);
  if (!contact) throw new HttpError("Add a phone number or email so we can reach you.", 422);
  const externalId = await visitorExternalId(businessId, visitor);
  if (!(await withinLimit(env, "RL_CUSTOMER", `${businessId}:web:${externalId}`))) {
    throw new HttpError("You are sending messages too fast. Please wait a moment.", 429);
  }

  const customer = await findOrCreateCustomerByIdentity(env, businessId, "web", externalId, name);
  const conv = await findOrCreateActiveConversation(env, businessId, customer.id, null, { channel: "web", externalId });
  await saveContact(env, businessId, customer.id, contact);
  await recordSource(env, businessId, { customer, conversation: conv, channel: "web", source: webSource(body.source) }); // E4

  const stored = `${text}\n\n(Left while you were offline. Reply to: ${contact.value})`.slice(0, MAX_TEXT + 120);
  let message;
  let isNew = true;
  try {
    message = await insertOne(env, "messages", {
      business_id: businessId,
      conversation_id: conv.id,
      sender: "customer",
      text: stored,
      whatsapp_message_id: `web:${mid}`,
    });
  } catch (err) {
    // A retry of the same message: it is already saved, so nothing else to do.
    const again = await selectMany(env, "messages", { business_id: businessId, whatsapp_message_id: `web:${mid}` }, { limit: 1 });
    if (!again[0]) throw err;
    message = again[0];
    isNew = false;
  }
  if (isNew) {
    await query(
      env,
      "update conversations set status = 'human', last_message_preview = $3, last_message_at = now() where id = $1 and business_id = $2",
      [conv.id, businessId, text.slice(0, 120)]
    ).catch((err) => console.error("widget offline preview failed:", err instanceof Error ? err.message : String(err)));
    await query(env, "update customers set last_message_at = now() where id = $1 and business_id = $2", [customer.id, businessId]).catch(() => {});
    await noteEvent(env, businessId, conv.id, "handoff", { reason: "offline_form" });
    await autoRoute(env, businessId, { ...conv, status: "human" }); // never throws
    await pushToBusiness(env, businessId, {
      body: `${customerLabel(name, null, handleLabel("Web visitor", externalId))} left a message while you were offline.`,
      conversationId: conv.id,
    });
    await forwardChannelToOwner(env, businessId, {
      conversation: { ...conv, status: "human" },
      channelLabel: "Web chat",
      name,
      handle: handleLabel("Web visitor", externalId),
      text: `Left while you were offline: ${text}\nReply to: ${contact.value}`,
    });
  }
  return json({ ok: true, messages: [widgetMessage(message)], status: "human" });
}
