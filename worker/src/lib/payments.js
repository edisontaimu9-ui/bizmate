import { planAllowsSql } from "./planFeatures.js";
import { query, selectOne, updateOne } from "./db.js";
import { HttpError } from "./http.js";
import { normalizeText } from "./keywordReply.js";
import { logOrderEvent, moveOrder, loadOrder } from "./orderStore.js";
import { notifyOrder } from "./orderNotify.js";
import { pushToBusiness } from "./webpush.js";
import { isCodMethod, COD_LABEL, codQuestion, paymentLines, cleanReference, cleanRemindHours, DEFAULT_REMIND_HOURS } from "./paymentInfo.js";

export { isCodMethod, COD_LABEL, codQuestion, paymentLines, cleanReference, cleanRemindHours, DEFAULT_REMIND_HOURS };

// F7: payments without a gateway. BizMate never touches money. It records how the customer will pay,
// who marked it paid and with which reference, asks cash on delivery customers to say YES, and reminds
// customers about unpaid orders. Payment details a customer sees (the list of ways to pay) come only
// from the owner's settings, never from the AI.

// ---- cash on delivery ----
const YES_WORDS = new Set(["yes", "yes confirm", "yes please", "confirm", "i confirm", "confirmed", "yes i confirm"]);
const NO_WORDS = new Set(["no", "no cancel", "no thanks", "no cancel it"]);
export const codAnswer = (text) => {
  const t = normalizeText(text);
  return YES_WORDS.has(t) ? "yes" : NO_WORDS.has(t) ? "no" : null;
};

// ---- the customer answers YES or NO to the cash on delivery question ----
// Only when the last thing said in the chat was that question for this very order, so a stray "no" or
// "yes" in another conversation never touches an order.
export async function handleCodReply(env, businessId, conversation, text, row) {
  if (!row || !row.enabled || !row.cod_confirm) return null;
  const answer = codAnswer(text);
  if (!answer) return null;
  const last = await query(
    env,
    "select text from messages where conversation_id = $1::uuid and sender <> 'customer' and media_type is null order by created_at desc limit 1",
    [conversation.id]
  );
  const m = last[0] && /Order #(\d+) is cash on delivery .*Reply YES to confirm/.exec(String(last[0].text || ""));
  if (!m) return null;
  const orders = await query(
    env,
    "select * from orders where business_id = $1::uuid and order_no = $2::int and customer_id in (select id from customers where business_id = $1::uuid and (id = $3::uuid or merged_into = $3::uuid)) limit 1",
    [businessId, Number(m[1]), conversation.customer_id]
  );
  const o = orders[0];
  if (!o) return null;
  if (o.cod_confirmed_at || o.status !== "placed") return { reply: `Order #${o.order_no} is already ${o.cod_confirmed_at ? "confirmed" : o.status.replace(/_/g, " ")}.`, interactive: null };
  if (answer === "yes") {
    const done = await query(env, "update orders set cod_confirmed_at = now(), updated_at = now() where id = $1::uuid and business_id = $2::uuid and cod_confirmed_at is null and status = 'placed' returning id", [o.id, businessId]);
    if (!done[0]) return null;
    await logOrderEvent(env, businessId, o.id, "cod", { detail: "The customer confirmed cash on delivery (replied YES)" });
    await pushToBusiness(env, businessId, { body: `Order #${o.order_no}: the customer confirmed cash on delivery.`, url: "/pages/orders.html", tag: "new-order", ...(o.assigned_to ? { toUid: o.assigned_to } : {}) });
    return { reply: `Thank you. Order #${o.order_no} is confirmed for cash on delivery. We will be in touch to arrange delivery.`, interactive: null };
  }
  try {
    await moveOrder(env, businessId, o, "cancelled", null);
  } catch {
    return null;
  }
  await logOrderEvent(env, businessId, o.id, "cod", { detail: "The customer replied NO and the order was cancelled" });
  await pushToBusiness(env, businessId, { body: `Order #${o.order_no} was cancelled: the customer replied NO to cash on delivery.`, url: "/pages/orders.html", tag: "new-order", ...(o.assigned_to ? { toUid: o.assigned_to } : {}) });
  return { reply: `Order #${o.order_no} is cancelled. Reply MENU if you would like to order something else.`, interactive: null };
}

// ---- payment reminders ----
export const REMINDERS_PER_TICK = 2; // each one costs several subrequests (Workers Free plan: 50 per request)

// Claims due reminders (at most once each: the counter moves before the send) and sends them.
// Due: unpaid (not cash on delivery), placed and not cancelled, reminder N+1 is at least remind_hours[N]
// hours after the order, at least 6 hours since the last one, and the order is under 30 days old.
// Never throws.
export async function runPaymentReminders(env, limit = REMINDERS_PER_TICK) {
  let rows;
  try {
    rows = await query(
      env,
      "update orders set reminders_sent = reminders_sent + 1, last_reminder_at = now() where id in (" +
        "select o.id from orders o join commerce_settings c on c.business_id = o.business_id and c.enabled and c.remind_enabled and " + planAllowsSql("o.business_id", "payment_reminders") + " " +
        "where o.payment_status = 'unpaid' and o.status in ('placed', 'confirmed', 'packed', 'out_for_delivery', 'delivered') " +
        "and o.reminders_sent < coalesce(array_length(c.remind_hours, 1), 0) " +
        "and o.created_at <= now() - (c.remind_hours[o.reminders_sent + 1] * interval '1 hour') " +
        "and o.created_at > now() - interval '30 days' " +
        "and (o.last_reminder_at is null or o.last_reminder_at <= now() - interval '6 hours') " +
        "order by o.last_reminder_at nulls first, o.created_at limit $1::int for update of o skip locked) returning id, business_id",
      [Math.max(1, Math.floor(limit))]
    );
  } catch (err) {
    console.error("payment reminders claim failed", err instanceof Error ? err.message : String(err));
    return 0;
  }
  for (const r of rows) {
    try {
      const order = await loadOrder(env, r.business_id, r.id);
      const cust = order.customer_id ? await selectOne(env, "customers", { id: order.customer_id, business_id: r.business_id }) : null;
      if (cust && cust.opt_in_status === "opted_out") {
        // Asked to stop: no more reminders for this order.
        await query(env, "update orders set reminders_sent = 100 where id = $1::uuid", [order.id]);
        await logOrderEvent(env, r.business_id, order.id, "notify", { to: "payment_reminder", detail: "Customer not told: the customer asked to stop messages, so payment reminders stopped" });
        continue;
      }
      await notifyOrder(env, r.business_id, order, "payment_reminder");
    } catch (err) {
      console.error("payment reminder failed", err instanceof Error ? err.message : String(err));
    }
  }
  return rows.length;
}
