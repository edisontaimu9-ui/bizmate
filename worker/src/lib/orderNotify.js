import { query, selectOne, insertOne, updateOne } from "./db.js";
import { normalizeText } from "./keywordReply.js";
import { money } from "./chatFormat.js";
import { STATUS_LABEL } from "./orders.js";
import { windowState } from "./freeMessage.js";
import { getChannel, channelOf, recipientFor, needsWhatsAppNumber } from "./channels/index.js";
import { sendingNumberFor } from "./numberLookup.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendOne as sendTemplateOne } from "../routes/templateSend.js";
import { cleanNumberId } from "./numberLookup.js";
import { codQuestion, paymentLines } from "./paymentInfo.js";
import { insertReply } from "./events.js";

// F5: tell the customer about their order, and let them ask (TRACK).
// Off until the owner turns "Tell customers about their orders" on. Sent in the chat the order belongs
// to: free text while the 24 hour window is open (and always on web chat and Telegram); outside it on
// WhatsApp only through the owner's approved Utility template (commerce_settings.notify_template, body
// "...{{1}}...{{2}}", {{1}} the order number, {{2}} the message). Nothing here ever throws into the caller,
// and every attempt, sent or not, leaves a line in the order's history.

export const NOTIFY_KEYS = ["placed", "confirmed", "packed", "out_for_delivery", "delivered", "cancelled", "paid", "tracking"];
export const NOTIFY_LABEL = {
  placed: "Order received", confirmed: "Confirmed", packed: "Packed", out_for_delivery: "Out for delivery",
  delivered: "Delivered", cancelled: "Cancelled", paid: "Payment received", tracking: "Tracking note",
};
// F7: two more messages with their own switches (cod_confirm, remind_enabled), not part of the status list.
export const FEATURE_KEYS = ["cod_ask", "payment_reminder", "pay_link"];
NOTIFY_LABEL.cod_ask = "Cash on delivery question";
NOTIFY_LABEL.payment_reminder = "Payment reminder";
NOTIFY_LABEL.pay_link = "Payment link"; // G6c, sent by staff, no switch of its own
export const DEFAULT_NOTIFY = ["placed", "confirmed", "out_for_delivery", "delivered", "cancelled"];
const TEMPLATE_NAME_RE = /^[a-z0-9_]{1,100}$/;

export function cleanNotifyKeys(list) {
  const arr = Array.isArray(list) ? list.map((k) => String(k)) : null;
  if (!arr || arr.some((k) => !NOTIFY_KEYS.includes(k))) return null;
  return [...new Set(arr)];
}
export function cleanTemplateName(v) {
  const t = String(v ?? "").trim();
  return t === "" || TEMPLATE_NAME_RE.test(t) ? t : null;
}

function itemsSummary(items) {
  const parts = (items || []).slice(0, 3).map((i) => `${i.qty} x ${String(i.name).slice(0, 40)}`);
  const more = (items || []).length - 3;
  return parts.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

const isPickup = (o) => !String(o.delivery_address || "").trim();

// The sentence for one update. One line, no line breaks (a template variable cannot hold any).
export function notifyText(key, order, { business = "", items = [], pay = [], url = "" } = {}) {
  const no = order.order_no;
  const name = String(order.customer_name || "").split(" ")[0];
  const track = String(order.tracking_note || "").replace(/\s+/g, " ").trim();
  switch (key) {
    case "placed":
      return `Hi${name ? " " + name : ""}, we received your order #${no}${items.length ? ": " + itemsSummary(items) : ""}. Total ${money(order.total, order.currency)}. We will keep you updated.`;
    case "confirmed": return `Your order #${no} is confirmed. We are getting it ready.`;
    case "packed": return `Your order #${no} is packed and ready.`;
    case "out_for_delivery":
      return isPickup(order) ? `Your order #${no} is ready for you to collect.` : `Your order #${no} is on its way.${track ? " " + track : ""}`;
    case "delivered":
      return `Your order #${no} ${isPickup(order) ? "was collected" : "was delivered"}. Thank you${business ? " for ordering with " + business : ""}!`;
    case "cancelled": return `Your order #${no} was cancelled. If you did not expect this, reply here and we will help.`;
    case "paid": return `We received your payment for order #${no}. Thank you.`;
    case "tracking": return `Update on your order #${no}: ${track}`;
    case "cod_ask": return codQuestion(order);
    case "pay_link": return url ? `Hi${name ? " " + name : ""}, here is the link to pay for order #${no} (${money(order.total, order.currency)}): ${url}` : "";
    case "payment_reminder":
      return `Hi${name ? " " + name : ""}, a friendly reminder: order #${no} (${money(order.total, order.currency)}) is not paid yet.${pay.length ? " You can pay by: " + pay.join(", ") + "." : ""} Reply here once you have paid, or if you need help.`;
    default: return "";
  }
}

export async function loadNotify(env, businessId, given, key) {
  const row = given === undefined ? await selectOne(env, "commerce_settings", { business_id: businessId }) : given;
  if (!row || !row.enabled) return null;
  // F7: the cash on delivery question and payment reminders have their own switches.
  if (FEATURE_KEYS.includes(key)) {
    if (key !== "pay_link" && !(key === "cod_ask" ? row.cod_confirm : row.remind_enabled)) return null;
    return { keys: new Set([key]), template: String(row.notify_template || "").trim() };
  }
  if (!row.notify_customers) return null;
  const keys = Array.isArray(row.notify_statuses) ? row.notify_statuses : DEFAULT_NOTIFY;
  return { keys: new Set(keys), template: String(row.notify_template || "").trim() };
}

async function logNotify(env, businessId, order, key, told, detail) {
  try {
    await insertOne(env, "order_events", { order_id: order.id, business_id: businessId, kind: "notify", from_value: null, to_value: key, detail: `${told ? "Told the customer" : "Customer not told"}: ${detail}`.slice(0, 300), actor_uid: null });
  } catch (err) {
    console.error("order notice not recorded", err instanceof Error ? err.message : String(err));
  }
}

// Sends one update about an order. Returns { told, detail } or null when notifying is off for this update.
export async function notifyOrder(env, businessId, order, key, given, extra = {}) {
  try {
    const cfg = await loadNotify(env, businessId, given, key);
    if (!cfg || !cfg.keys.has(key)) return null;
    if (key !== "tracking" && key !== "payment_reminder" && key !== "pay_link") {
      const dup = await query(env, "select 1 from order_events where order_id = $1::uuid and kind = 'notify' and to_value = $2::text and detail like 'Told the customer%' limit 1", [order.id, key]);
      if (dup[0]) return null; // this update was already sent
    }
    const conv = order.conversation_id
      ? await selectOne(env, "conversations", { id: order.conversation_id, business_id: businessId })
      : (await query(env, "select * from conversations where business_id = $1::uuid and customer_id = $2::uuid order by last_message_at desc nulls last limit 1", [businessId, order.customer_id || "00000000-0000-0000-0000-000000000000"]))[0];
    const customer = conv ? await selectOne(env, "customers", { id: conv.customer_id, business_id: businessId }) : null;
    if (!conv || !customer) { const d = "no chat with this customer to send it in"; await logNotify(env, businessId, order, key, false, d); return { told: false, detail: d }; }

    let items = [];
    if (key === "placed") items = await query(env, "select name, qty from order_items where order_id = $1::uuid order by line_no limit 4", [order.id]);
    let business = "";
    if (key === "delivered") business = String(((await selectOne(env, "businesses", { id: businessId })) || {}).name || "");
    const pay = key === "payment_reminder" ? await paymentLines(env, businessId) : [];
    const text = notifyText(key, order, { business, items, pay, url: extra.url || "" });
    if (!text) return null;

    const channel = channelOf(conv);
    let via = channel === "web" ? "web chat" : channel === "telegram" ? "Telegram" : "WhatsApp";
    if (needsWhatsAppNumber(channel)) {
      const account = await sendingNumberFor(env, businessId, conv);
      if (!account || account.status !== "connected") { const d = "your WhatsApp number is not connected"; await logNotify(env, businessId, order, key, false, d); return { told: false, detail: d }; }
      const win = windowState(customer.last_message_at);
      if (win.open) {
        await getChannel(channel).sendText(env, { businessId, to: recipientFor(conv, customer), text, from: account.phone_number_id });
      } else {
        const sent = await sendByTemplate(env, businessId, account, customer, cfg.template, order, text);
        if (!sent.ok) { await logNotify(env, businessId, order, key, false, sent.detail); return { told: false, detail: sent.detail }; }
        via = "WhatsApp template";
      }
    } else {
      await getChannel(channel).sendText(env, { businessId, to: recipientFor(conv, customer), text, from: null });
    }
    // Kept in the chat so staff can see what the customer was told. The chat's own "last message" is left alone
    // so an automatic update never makes a quiet chat look like it is waiting.
    await insertReply(env, "order", { business_id: businessId, conversation_id: conv.id, sender: "assistant", text });
    if (key === "cod_ask") await query(env, "update orders set cod_asked_at = now() where id = $1::uuid and business_id = $2::uuid", [order.id, businessId]);
    await logNotify(env, businessId, order, key, true, `${NOTIFY_LABEL[key]} (${via})`);
    return { told: true, detail: `${NOTIFY_LABEL[key]} sent on ${via}` };
  } catch (err) {
    console.error("order notice failed", err instanceof Error ? err.message : String(err));
    try { await logNotify(env, businessId, order, key, false, "something went wrong sending it"); } catch { /* nothing more to do */ }
    return { told: false, detail: "something went wrong sending it" };
  }
}

// Outside the 24 hour window: only the owner's approved template can go out.
async function sendByTemplate(env, businessId, account, customer, templateName, order, text) {
  if (!templateName) return { ok: false, detail: "the 24 hour window is closed and no template is set in Order settings" };
  if (customer.opt_in_status === "opted_out") return { ok: false, detail: "the 24 hour window is closed and this customer asked to stop messages" };
  let loaded;
  try {
    loaded = await loadVerifiedTemplates(env, businessId, cleanNumberId(account.id));
  } catch (err) {
    return { ok: false, detail: `the 24 hour window is closed and templates could not be loaded (${err instanceof Error ? err.message : "error"})` };
  }
  const tpl = loaded.templates.find((t) => t.name === templateName && t.status === "APPROVED" && t.manualSendable && Number(t.totalVars) === 2);
  if (!tpl) return { ok: false, detail: `the 24 hour window is closed and template ${templateName} is not approved, or does not have exactly two variables` };
  const params = [`#${order.order_no}`, text.replace(/\s+/g, " ").slice(0, 900)];
  let row;
  try {
    row = await insertOne(env, "template_sends", { business_id: businessId, customer_id: customer.id, template_name: tpl.name, language: tpl.language, status: "pending" });
  } catch {
    return { ok: false, detail: "could not record the template send, so nothing was sent" };
  }
  const sent = await sendTemplateOne(loaded.accessToken, loaded.phoneNumberId, customer.whatsapp_number, tpl, params, null);
  try {
    await updateOne(env, "template_sends", { id: row.id, business_id: businessId }, sent.ok ? { status: "accepted", wamid: sent.wamid } : { status: "failed", error: String(sent.error || "").slice(0, 500) });
  } catch { /* the send itself is what matters */ }
  return sent.ok ? { ok: true } : { ok: false, detail: `Meta refused the template message (${String(sent.error || "").slice(0, 120)})` };
}

// ---- TRACK: the customer asks where their order is ----

const TRACK_WORDS = new Set(["track", "track order", "track my order", "order status", "my orders", "where is my order", "where is my order"]);
export const isTrackWord = (text) => TRACK_WORDS.has(normalizeText(text));

export function trackReply(orders, items) {
  if (!orders.length) return "We could not find an order for you yet.";
  const [o, ...rest] = orders;
  const lines = [`Order #${o.order_no}: ${STATUS_LABEL[o.status] || o.status}`];
  for (const i of items || []) lines.push(`- ${i.qty} x ${String(i.name).slice(0, 40)}`);
  lines.push(`Total: ${money(o.total, o.currency)}`);
  lines.push(isPickup(o) ? "Pickup: you will collect it" : `Delivery to: ${String(o.delivery_address).replace(/\s+/g, " ").slice(0, 150)}`);
  const track = String(o.tracking_note || "").replace(/\s+/g, " ").trim();
  if (track) lines.push(`Tracking: ${track}`);
  for (const r of rest.slice(0, 2)) lines.push("", `Order #${r.order_no}: ${STATUS_LABEL[r.status] || r.status} (${money(r.total, r.currency)})`);
  return lines.join("\n");
}

// Returns { reply } or null. Only when orders and customer updates are on.
export async function handleTrack(env, businessId, conversation, text, given) {
  if (!isTrackWord(text)) return null;
  const cfg = await loadNotify(env, businessId, given);
  if (!cfg) return null;
  const orders = await query(
    env,
    "select o.id, o.order_no, o.status, o.total, o.currency, o.delivery_address, o.tracking_note from orders o " +
      "where o.business_id = $1::uuid and o.status <> 'draft' and o.customer_id in (select id from customers where business_id = $1::uuid and (id = $2::uuid or merged_into = $2::uuid)) " +
      "order by o.created_at desc limit 3",
    [businessId, conversation.customer_id]
  );
  const items = orders[0] ? await query(env, "select name, qty from order_items where order_id = $1::uuid order by line_no limit 6", [orders[0].id]) : [];
  return { reply: trackReply(orders, items), interactive: null };
}
