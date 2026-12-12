import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { decryptSecret } from "./credentials.js";
import { paychanguRequest, toAmount } from "./paychangu.js";
import { connectMode, connectAvailable } from "./paychanguConnect.js";
import { logOrderEvent, loadOrder } from "./orderStore.js";
import { notifyOrder } from "./orderNotify.js";
import { pushToBusiness } from "./webpush.js";
import { emitEvent, orderData } from "./webhooks.js";

// G6b: customers pay orders into the tenant's own PayChangu. Tenant token only, never BizMate's key.
export const ONLINE_LABEL = "Pay online now";
const REF = /^bz-ord-[0-9a-f]{24}$/;
const apiUrl = (env) => String(env.PUBLIC_API_URL || "https://api.trybizmate.online").replace(/\/$/, "");

async function account(env, businessId) {
  if (!connectAvailable(env)) return null;
  const a = await selectOne(env, "payment_accounts", { business_id: businessId });
  const live = a && a.status === "connected" && a.mode === connectMode(env) && !(a.expires_at && new Date(a.expires_at) < new Date());
  return live ? a : null;
}
const token = (env, a) => decryptSecret(env, a.access_token_enc, `${a.business_id}:paychangu_token`);

// G6c: the owner's on/off switch. On when never set, and on before db/g6c.sql has run (so nothing changes until then).
export async function onlineSwitch(env, businessId) {
  try {
    const [r] = await query(env, "select paychangu_enabled from commerce_settings where business_id = $1::uuid", [businessId]);
    return !r || r.paychangu_enabled !== false;
  } catch { return true; }
}
export async function setOnlineSwitch(env, businessId, on) {
  try {
    await query(env, "insert into commerce_settings (business_id, paychangu_enabled) values ($1::uuid, $2::boolean) on conflict (business_id) do update set paychangu_enabled = $2::boolean, updated_at = now()", [businessId, !!on]);
  } catch (err) {
    console.error("online switch failed", err instanceof Error ? err.message : String(err));
    throw new HttpError("The online payment switch is not set up yet", 503);
  }
}

// False before db/g6.sql has run, when not connected, or when the owner turned online payment off.
export async function onlineAvailable(env, businessId) {
  try {
    await query(env, "select 1 from payment_transactions limit 1");
    if (!(await account(env, businessId))) return false;
    return await onlineSwitch(env, businessId);
  } catch { return false; }
}

// Returns the checkout URL, or null. Amount comes from the orders table. Never throws.
export async function orderPayLink(env, businessId, orderId) {
  try {
    const a = await account(env, businessId);
    const o = a && (await loadOrder(env, businessId, orderId));
    if (!o || o.currency !== "MWK" || o.payment_status !== "unpaid") return null;
    const [owner] = await query(env, "select u.email from business_members m join users u on u.id = m.uid where m.business_id = $1::uuid and m.role = 'owner' limit 1", [businessId]);
    const ref = "bz-ord-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    await query(env, "insert into payment_transactions (tx_ref, business_id, order_id, amount, currency) values ($1, $2::uuid, $3::uuid, $4::numeric, $5)", [ref, businessId, o.id, o.total, o.currency]);
    const back = `${apiUrl(env)}/pay/return`;
    const r = await paychanguRequest(await token(env, a), "POST", "/payment", {
      amount: String(o.total), currency: o.currency, tx_ref: ref, email: owner?.email,
      first_name: String(o.customer_name || "Customer").slice(0, 40), last_name: "Customer",
      callback_url: back, return_url: back,
      customization: { title: `Order ${o.order_no}`, description: `Payment for order ${o.order_no}` },
    });
    const u = new URL(String(r?.data?.checkout_url));
    if (u.protocol !== "https:" || !(u.hostname === "paychangu.com" || u.hostname.endsWith(".paychangu.com"))) return null;
    return u.toString();
  } catch (err) {
    console.error("order pay link failed", err instanceof Error ? err.message : String(err));
    return null;
  }
}

// The only way an order becomes paid online: verify with the tenant token, then claim once.
export async function settleOrderPayment(env, txRef, businessId = null) {
  if (!REF.test(String(txRef || ""))) return "unknown";
  const t = await selectOne(env, "payment_transactions", { tx_ref: txRef });
  if (!t || (businessId && t.business_id !== businessId)) return "unknown";
  if (t.status === "paid") return "paid";
  await query(env, "update payment_transactions set checked_at = now() where tx_ref = $1", [txRef]);
  const a = await account(env, t.business_id);
  if (!a) return "pending";
  const r = await paychanguRequest(await token(env, a), "GET", `/verify-payment/${txRef}`, undefined, { raw: true });
  const d = (r.ok && r.data?.data) || {};
  const ok = String(d.status).toLowerCase() === "success" && d.tx_ref === txRef && String(d.currency).toUpperCase() === t.currency && toAmount(d.amount) >= Number(t.amount);
  if (!ok) return "pending";
  const ref = String(d.reference || txRef).slice(0, 64);
  const [done] = await query(env, `with t as (update payment_transactions set status = 'paid', paid_at = now(), reference = $2 where tx_ref = $1 and status <> 'paid' returning order_id, business_id),
    o as (update orders set payment_status = 'paid', paid_at = now(), payment_reference = $2, updated_at = now() from t where orders.id = t.order_id and orders.business_id = t.business_id and orders.payment_status <> 'paid' returning orders.id)
    select (select count(*)::int from t) as claimed, (select id from o) as order_id`, [txRef, ref]);
  if (!done?.claimed) return "paid";
  const o = await loadOrder(env, t.business_id, t.order_id);
  await logOrderEvent(env, t.business_id, o.id, "payment", { to: "paid", detail: `Paid online (PayChangu). Reference: ${ref}` });
  if (done.order_id) await emitEvent(env, t.business_id, "order.paid", () => ({ ...orderData(o), payment_status: "paid", paid_via: "online", reference: ref })); // never throws
  const note = !done.order_id ? "was paid online but already marked paid. Check for a double payment."
    : o.status === "cancelled" ? "was cancelled but has been paid online. Refund the customer." : "was paid online.";
  if (done.order_id && o.status !== "cancelled") {
    // An online payment is always confirmed to the customer, whatever the status message switches say.
    const c = await selectOne(env, "commerce_settings", { business_id: t.business_id });
    await notifyOrder(env, t.business_id, o, "paid", { enabled: true, notify_customers: true, notify_statuses: ["paid"], notify_template: c?.notify_template });
  }
  await pushToBusiness(env, t.business_id, { body: `Order #${o.order_no} ${note}`, url: "/pages/orders.html", tag: "new-order" });
  return "paid";
}

// Lost webhook and closed browser: at most 2 per tick, for one day.
export async function sweepOrderPayments(env) {
  const rows = await query(env, "select tx_ref from payment_transactions where status = 'pending' and created_at > now() - interval '1 day' and created_at < now() - interval '5 minutes' and (checked_at is null or checked_at < now() - interval '10 minutes') order by checked_at nulls first limit 2");
  for (const r of rows) await settleOrderPayment(env, r.tx_ref);
}

// G6c: staff send a payment link for an unpaid order, in the chat the order belongs to (free text inside
// 24 hours, the owner's Utility template outside, both handled by notifyOrder). Amount only from the orders table.
export async function sendPayLink(env, businessId, orderId, settings) {
  if (!(await onlineAvailable(env, businessId))) throw new HttpError("Online payment is off or PayChangu is not connected", 409);
  const o = await loadOrder(env, businessId, orderId);
  if (!o) throw new HttpError("Order not found", 404);
  if (o.status === "cancelled") throw new HttpError("This order is cancelled", 409);
  if (o.payment_status !== "unpaid") throw new HttpError("Only an unpaid order can get a payment link", 409);
  if (o.currency !== "MWK") throw new HttpError("Online payment is for MWK orders only", 409);
  const [n] = await query(env, "select count(*)::int as c from payment_transactions where order_id = $1::uuid and business_id = $2::uuid and created_at > now() - interval '1 hour'", [o.id, businessId]);
  if (n.c >= 5) throw new HttpError("Too many payment links for this order. Try again in an hour.", 429);
  const url = await orderPayLink(env, businessId, o.id);
  if (!url) throw new HttpError("The payment link could not be made. Check Settings, Payments.", 502);
  const told = await notifyOrder(env, businessId, o, "pay_link", settings, { url });
  return { url, told: !!(told && told.told), detail: told ? told.detail : "Customer updates are off for this business" };
}
