import { planAllowsSql } from "./planFeatures.js";
import { query, selectOne, insertOne, updateOne } from "./db.js";
import { normalizeText } from "./keywordReply.js";
import { windowState } from "./freeMessage.js";
import { getChannel, channelOf, recipientFor, needsWhatsAppNumber } from "./channels/index.js";
import { sendingNumberFor, cleanNumberId } from "./numberLookup.js";
import { loadVerifiedTemplates } from "../routes/templates.js";
import { sendOne as sendTemplateOne } from "../routes/templateSend.js";
import { loadOrder, logOrderEvent } from "./orderStore.js";
import { loadOrdering, startReorder } from "./orderEngine.js";
import { reorderPlan } from "./purchases.js";
import { COUNTED } from "./purchases.js";
import { itemsSummary, cartNudgeText, reviewText, reorderText, isReorderWord } from "./followupText.js";
import { insertReply } from "./events.js";

// F8: a nudge for a cart left behind (F8a) and follow-ups after an order was delivered (F8b).
// Everything here is off until the owner turns it on, runs from the 5 minute tick a couple at a time,
// and is claimed before it is sent (at most once; a failed send is not retried).
//
// Who gets what:
//  - cart nudges: only customers who opted in to messages (opt_in_status = opted_in), never a chat a
//    person is handling, and only while the cart is not older than 3 days.
//  - follow-ups: never to someone who asked to stop. Inside the 24 hour window they go as plain text;
//    outside it only to a customer who opted in, through the owner's approved template (two variables:
//    {{1}} the customer's first name, {{2}} the message).

export const FOLLOWUPS_PER_TICK = 2; // each one costs several subrequests (Workers Free plan: 50 per request)

const firstName = (n) => String(n || "").trim().split(/\s+/)[0] || "there";

// Sends one message into the customer's chat. Returns { told, detail }. Never throws.
// optIn "always": the customer must have opted in. optIn "template": opted out never, and a
// template (outside the window) needs an opt in. optIn "requested" (F10 back in stock: the customer
// asked for this message): opted out never, and no opt in needed.
export async function deliverText(env, businessId, conv, customer, text, { template = "", optIn = "template" } = {}) {
  try {
    if (!conv || !customer) return { told: false, detail: "no chat with this customer to send it in" };
    if (customer.opt_in_status === "opted_out") return { told: false, detail: "the customer asked to stop messages" };
    if (optIn === "always" && customer.opt_in_status !== "opted_in") return { told: false, detail: "the customer has not opted in to messages" };
    const channel = channelOf(conv);
    let via = channel === "web" ? "web chat" : channel === "telegram" ? "Telegram" : "WhatsApp";
    if (needsWhatsAppNumber(channel)) {
      const account = await sendingNumberFor(env, businessId, conv);
      if (!account || account.status !== "connected") return { told: false, detail: "your WhatsApp number is not connected" };
      if (windowState(customer.last_message_at).open) {
        await getChannel(channel).sendText(env, { businessId, to: recipientFor(conv, customer), text, from: account.phone_number_id });
      } else {
        if (customer.opt_in_status !== "opted_in" && optIn !== "requested") return { told: false, detail: "the 24 hour window is closed and the customer has not opted in" };
        if (!template) return { told: false, detail: "the 24 hour window is closed and no follow-up template is set in Order settings" };
        let loaded;
        try {
          loaded = await loadVerifiedTemplates(env, businessId, cleanNumberId(account.id));
        } catch (err) {
          return { told: false, detail: `the 24 hour window is closed and templates could not be loaded (${err instanceof Error ? err.message : "error"})` };
        }
        const tpl = loaded.templates.find((t) => t.name === template && t.status === "APPROVED" && t.manualSendable && Number(t.totalVars) === 2);
        if (!tpl) return { told: false, detail: `the 24 hour window is closed and template ${template} is not approved, or does not have exactly two variables` };
        const row = await insertOne(env, "template_sends", { business_id: businessId, customer_id: customer.id, template_name: tpl.name, language: tpl.language, status: "pending" }).catch(() => null);
        if (!row) return { told: false, detail: "could not record the template send, so nothing was sent" };
        const sent = await sendTemplateOne(loaded.accessToken, loaded.phoneNumberId, customer.whatsapp_number, tpl, [firstName(customer.name), text.slice(0, 900)], null);
        await updateOne(env, "template_sends", { id: row.id, business_id: businessId }, sent.ok ? { status: "accepted", wamid: sent.wamid } : { status: "failed", error: String(sent.error || "").slice(0, 500) }).catch(() => {});
        if (!sent.ok) return { told: false, detail: `Meta refused the template message (${String(sent.error || "").slice(0, 120)})` };
        via = "WhatsApp template";
      }
    } else {
      await getChannel(channel).sendText(env, { businessId, to: recipientFor(conv, customer), text, from: null });
    }
    // Kept in the chat so staff can see what the customer was told. The chat's own "last message" is left alone.
    await insertReply(env, "automation", { business_id: businessId, conversation_id: conv.id, sender: "assistant", text });
    return { told: true, detail: via };
  } catch (err) {
    console.error("follow-up send failed", err instanceof Error ? err.message : String(err));
    return { told: false, detail: "something went wrong sending it" };
  }
}

// ---- F8a: the cart left behind ----
// Nudge 1: the cart has had no activity (no cart change, no message from the customer) for cart_nudge_hours.
// Nudge 2: a day after nudge 1, and only if the customer has said nothing and not touched the cart since.
// No more after that. Placing the order removes the cart (F3), so it stops by itself; so does a staff
// order made for the customer after the cart was last touched.
const CART_CLAIM =
  "update order_sessions s set nudges_sent = s.nudges_sent + 1, last_nudge_at = now() where s.conversation_id in (" +
  "select s2.conversation_id from order_sessions s2 " +
  "join commerce_settings c on c.business_id = s2.business_id and c.enabled and c.cart_nudge_enabled and " + planAllowsSql("s2.business_id", "followups") + " " +
  "join conversations v on v.id = s2.conversation_id " +
  "join customers u on u.id = v.customer_id " +
  "left join lateral (select max(m.created_at) as at from messages m where m.conversation_id = s2.conversation_id and m.sender = 'customer') lm on true " +
  "where jsonb_array_length(s2.cart) > 0 and s2.nudges_sent < 2 " +
  "and s2.cart_updated_at > now() - interval '3 days' " +
  "and u.opt_in_status = 'opted_in' and u.merged_into is null and v.status <> 'human' " +
  "and ((s2.nudges_sent = 0 and greatest(s2.cart_updated_at, coalesce(lm.at, s2.cart_updated_at)) <= now() - (c.cart_nudge_hours * interval '1 hour')) " +
  "or (s2.nudges_sent = 1 and s2.last_nudge_at <= now() - interval '24 hours' and s2.cart_updated_at <= s2.last_nudge_at and (lm.at is null or lm.at <= s2.last_nudge_at))) " +
  "and not exists (select 1 from orders o where o.business_id = s2.business_id and o.customer_id = v.customer_id and o.status <> 'draft' and o.created_at > s2.cart_updated_at) " +
  "order by s2.cart_updated_at limit $1::int for update of s2 skip locked) " +
  "returning s.conversation_id, s.business_id, s.cart, s.nudges_sent";

async function sendCartNudge(env, row, cache) {
  let cfg = cache.get(row.business_id);
  if (!cfg) { cfg = (await selectOne(env, "commerce_settings", { business_id: row.business_id })) || {}; cache.set(row.business_id, cfg); }
  const conv = await selectOne(env, "conversations", { id: row.conversation_id, business_id: row.business_id });
  const customer = conv ? await selectOne(env, "customers", { id: conv.customer_id, business_id: row.business_id }) : null;
  let cart = row.cart;
  if (typeof cart === "string") { try { cart = JSON.parse(cart); } catch { cart = []; } }
  const ids = (Array.isArray(cart) ? cart : []).map((l) => l.product_id).filter(Boolean);
  if (!ids.length || !conv || !customer) return false;
  const prods = await query(
    env,
    "select id, name, price, stock_qty from products where business_id = $1::uuid and id = any($2::uuid[]) and enabled and availability = 'available' and price > 0 and (stock_qty is null or stock_qty > 0)",
    [row.business_id, ids]
  );
  const byId = new Map(prods.map((p) => [p.id, p]));
  const lines = cart.filter((l) => byId.has(l.product_id)).map((l) => ({ name: byId.get(l.product_id).name, qty: Number(l.qty) || 1 }));
  if (!lines.length) return false; // nothing in it can be sold any more
  const text = cartNudgeText(Number(row.nudges_sent), cfg.cart_nudge_text, { name: customer.name, items: itemsSummary(lines) });
  const r = await deliverText(env, row.business_id, conv, customer, text, { template: String(cfg.followup_template || ""), optIn: "always" });
  if (!r.told) console.error("cart nudge not sent:", r.detail);
  return r.told;
}

// ---- F8b: after an order was delivered ----
// The thank you is the F5 "delivered" message. Then: a feedback question review_days later and a reorder
// suggestion reorder_days later (0 turns either off). Only for the customer's most recent delivered order,
// and the reorder suggestion not if they have ordered again since.
const POST_CLAIM = (col, daysCol, newer) =>
  `update orders o set ${col} = now() where o.id in (` +
  "select o2.id from orders o2 " +
  `join commerce_settings c on c.business_id = o2.business_id and c.enabled and c.followup_enabled and c.${daysCol} > 0 and ${planAllowsSql("o2.business_id", "followups")} ` +
  "join lateral (select max(e.created_at) as at from order_events e where e.order_id = o2.id and e.kind = 'status' and e.to_value = 'delivered') d on d.at is not null " +
  `where o2.status = 'delivered' and o2.${col} is null and o2.customer_id is not null ` +
  `and d.at <= now() - (c.${daysCol} * interval '1 day') and d.at > now() - interval '60 days' ` +
  "and not exists (select 1 from orders n where n.business_id = o2.business_id and n.customer_id = o2.customer_id and n.id <> o2.id and n.created_at > o2.created_at and " + newer + ") " +
  "order by d.at limit $1::int for update of o2 skip locked) returning id, business_id";
const REVIEW_CLAIM = POST_CLAIM("review_asked_at", "review_days", "n.status = 'delivered'");
const REORDER_CLAIM = POST_CLAIM("reorder_asked_at", "reorder_days", "n.status not in ('draft', 'cancelled')");

async function sendPostPurchase(env, row, kind, cache) {
  const order = await loadOrder(env, row.business_id, row.id);
  let cfg = cache.get(row.business_id);
  if (!cfg) { cfg = (await selectOne(env, "commerce_settings", { business_id: row.business_id })) || {}; cache.set(row.business_id, cfg); }
  const customer = order.customer_id ? await selectOne(env, "customers", { id: order.customer_id, business_id: row.business_id }) : null;
  const conv = order.conversation_id
    ? await selectOne(env, "conversations", { id: order.conversation_id, business_id: row.business_id })
    : customer ? (await query(env, "select * from conversations where business_id = $1::uuid and customer_id = $2::uuid order by last_message_at desc nulls last limit 1", [row.business_id, customer.id]))[0] : null;
  const vars = { name: (customer && customer.name) || order.customer_name, order: order.order_no };
  const canChat = !!(cfg.chat_orders && cfg.browse_enabled);
  const text = kind === "review" ? reviewText(cfg.review_text, vars) : reorderText(cfg.reorder_text, canChat, vars);
  const r = await deliverText(env, row.business_id, conv, customer, text, { template: String(cfg.followup_template || ""), optIn: "template" });
  await logOrderEvent(env, row.business_id, order.id, "notify", { to: kind, detail: `${r.told ? "Told the customer" : "Customer not told"}: ${kind === "review" ? "Feedback request" : "Reorder suggestion"} (${r.detail})` });
}

// Runs a few due items. Never throws. Returns how many were claimed.
export async function runFollowUps(env, limit = FOLLOWUPS_PER_TICK) {
  let used = 0;
  const cache = new Map();
  const claim = async (sql, n) => {
    try {
      return await query(env, sql, [n]);
    } catch (err) {
      console.error("follow-up claim failed", err instanceof Error ? err.message : String(err));
      return [];
    }
  };
  for (const row of await claim(CART_CLAIM, limit - used)) {
    used++;
    try { await sendCartNudge(env, row, cache); } catch (err) { console.error("cart nudge failed", err instanceof Error ? err.message : String(err)); }
  }
  for (const [sql, kind] of [[REVIEW_CLAIM, "review"], [REORDER_CLAIM, "reorder"]]) {
    if (used >= limit) break;
    for (const row of await claim(sql, limit - used)) {
      used++;
      try { await sendPostPurchase(env, row, kind, cache); } catch (err) { console.error("follow-up failed", err instanceof Error ? err.message : String(err)); }
    }
  }
  return used;
}

// ---- REORDER: the customer asks to repeat their last order ----
// Rebuilds the last counted order as the cart at today's prices and goes on to checkout. Only when ordering
// in chat is on; otherwise the word goes on to the assistant as before.
export async function handleReorderWord(env, businessId, conversation, text, row) {
  if (!isReorderWord(normalizeText(text))) return null;
  const ordering = await loadOrdering(env, businessId, row);
  if (!ordering) return null;
  const last = await query(
    env,
    "select o.id, o.order_no from orders o where o.business_id = $1::uuid and o.status = any($3::text[]) and o.customer_id in (select id from customers where business_id = $1::uuid and (id = $2::uuid or merged_into = $2::uuid)) order by o.created_at desc limit 1",
    [businessId, conversation.customer_id, COUNTED]
  );
  if (!last[0]) return { reply: "We could not find an earlier order to repeat. Reply MENU to see our products.", interactive: null };
  const plan = await reorderPlan(env, businessId, last[0].id);
  const left = plan.skipped.length ? `Left out of order #${plan.from_order_no}: ${plan.skipped.map((x) => `${x.name} (${x.reason})`).join(", ")}.` : "";
  if (!plan.items.length) return { reply: `Nothing from your last order #${plan.from_order_no} can be ordered right now. ${left}\n\nReply MENU to see our products.`.replace(/ \n/, "\n"), interactive: null };
  const out = await startReorder(env, businessId, conversation, plan.items.map((i) => ({ id: i.product_id, qty: i.qty })), row, [left, ...plan.items.filter((i) => i.note).map((i) => `${i.name}: ${i.note}.`)].filter(Boolean).join("\n"));
  return out || { reply: "Sorry, we could not rebuild that order. Reply MENU to see our products.", interactive: null };
}
