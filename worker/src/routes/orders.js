import { assertFeature, assertSettingsAllowed } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, ANY_ROLE } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { recordActivity } from "../lib/activity.js";
import { ordersCsvFile, orderLinesCsvFile } from "../lib/orderExport.js";
import { notifyOrder } from "../lib/orderNotify.js";
import { pushToBusiness } from "../lib/webpush.js";
import { emitEvent, orderData } from "../lib/webhooks.js";
import { profileLabel, searchProfiles } from "../lib/customerProfile.js";
import { reorderPlan } from "../lib/purchases.js";
import { isCodMethod } from "../lib/paymentInfo.js";
import { onlineAvailable, sendPayLink } from "../lib/orderPay.js";
import {
  ORDER_STATUSES, STAFF_PAYMENT_STATUSES, isUuid, cleanLines, priceLines, cleanDetails, checkMinimum, cleanSettingsPatch, nextStatuses,
} from "../lib/orders.js";
import {
  COMMERCE_DEFAULTS, loadCommerce, takeOrderNo, productsForOrder, insertOrder, moveOrder, logOrderEvent, loadOrder, orderDetail, listOrders, latestConversation,
  waitingOrders, assignOrder,
} from "../lib/orderStore.js";

// F1: orders. Owner and manager only (the default of requireMember). Agents get access in F4.

// Owner and manager by default. F4: working on orders (list, open, move along, notes) is also open to
// agents, but only for orders assigned to them (see staff() and seen()).
async function actor(request, env, roles) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid, roles);
  return { uid, businessId, role };
}
const staff = (request, env) => actor(request, env, ANY_ROLE);

// An agent only ever sees an order assigned to them. Anything else is "not found", like chats.
function seen(a, order) {
  if (a.role === "agent" && order.assigned_to !== a.uid) throw new HttpError("Order not found", 404);
  return order;
}
// What this person may do next with an order. An agent cannot cancel.
function nextFor(a, status) {
  const all = nextStatuses(status);
  return a.role === "agent" ? all.filter((x) => x !== "cancelled") : all;
}

// The settings plus whether a catalogue ID is saved (the Browsing card warns when it is not).
async function settingsWithCatalogue(env, businessId, row) {
  const cat = await selectOne(env, "catalog_settings", { business_id: businessId }).catch(() => null);
  return { ...settingsView(row), catalog_ready: Boolean(cat && String(cat.catalog_id || "").trim()) };
}

function settingsView(s) {
  const kw = Array.isArray(s.browse_keywords) && s.browse_keywords.length ? s.browse_keywords : COMMERCE_DEFAULTS.browse_keywords;
  return { enabled: !!s.enabled, require_address: !!s.require_address, min_order: Number(s.min_order) || 0, browse_enabled: !!s.browse_enabled, browse_meta: !!s.browse_meta, chat_orders: !!s.chat_orders, browse_keywords: kw,
    cart_nudge_enabled: !!s.cart_nudge_enabled, cart_nudge_hours: Number(s.cart_nudge_hours) || 2, cart_nudge_text: s.cart_nudge_text || "",
    followup_enabled: !!s.followup_enabled, review_days: s.review_days == null ? 3 : Number(s.review_days), reorder_days: s.reorder_days == null ? 14 : Number(s.reorder_days),
    review_text: s.review_text || "", reorder_text: s.reorder_text || "", followup_template: s.followup_template || "",
    stock_auto: !!s.stock_auto, low_stock_threshold: Number(s.low_stock_threshold) || 0, stock_notify: !!s.stock_notify, history_recs: !!s.history_recs,
    cod_confirm: !!s.cod_confirm, remind_enabled: !!s.remind_enabled, remind_hours: Array.isArray(s.remind_hours) && s.remind_hours.length ? s.remind_hours.map(Number) : COMMERCE_DEFAULTS.remind_hours,
    notify_customers: !!s.notify_customers, notify_statuses: Array.isArray(s.notify_statuses) ? s.notify_statuses : COMMERCE_DEFAULTS.notify_statuses, notify_template: String(s.notify_template || "") };
}

// GET /api/commerce-settings
export async function getCommerceSettings(request, env) {
  const a = await staff(request, env);
  const row = await loadCommerce(env, a.businessId);
  // An agent only learns whether orders are on and who they are (the Orders page uses it to show the right screen).
  if (a.role === "agent") return json({ enabled: !!row.enabled, role: a.role });
  return json({ ...(await settingsWithCatalogue(env, a.businessId, row)), role: a.role });
}

// PATCH /api/commerce-settings { enabled?, require_address?, min_order? }
export async function patchCommerceSettings(request, env) {
  const a = await actor(request, env);
  const data = cleanSettingsPatch(await request.json().catch(() => ({})));
  const existing = await selectOne(env, "commerce_settings", { business_id: a.businessId });
  await assertSettingsAllowed(env, a.businessId, data, existing);
  const row = existing
    ? await updateOne(env, "commerce_settings", { business_id: a.businessId }, { ...data, updated_at: new Date().toISOString() })
    : await insertOne(env, "commerce_settings", { business_id: a.businessId, ...data });
  // The team log: which settings changed (the values are only on/off or a number, never customer data).
  await recordActivity(env, a.businessId, a.uid, "commerce_set", { detail: { changes: data } });
  return json({ ...(await settingsWithCatalogue(env, a.businessId, row)), role: a.role });
}

async function requireOn(env, businessId) {
  const s = await loadCommerce(env, businessId);
  if (!s.enabled) throw new HttpError("Orders are turned off. Turn them on first.", 409);
  return s;
}

// GET /api/orders?status=open|<status>&q=
export async function listOrdersRoute(request, env) {
  const a = await staff(request, env);
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "";
  if (status && status !== "open" && !ORDER_STATUSES.includes(status)) throw new HttpError("Unknown status", 422);
  const assigned = url.searchParams.get("assigned") || "";
  if (assigned && assigned !== "mine" && assigned !== "none") throw new HttpError("Unknown filter", 422);
  return json(await listOrders(env, a.businessId, {
    status, q: url.searchParams.get("q") || "", assigned, uid: a.uid, scopeUid: a.role === "agent" ? a.uid : null,
  }));
}

// GET /api/orders/waiting -> { count, orders } the New orders for the bell (an agent: only theirs)
export async function waitingOrdersRoute(request, env) {
  const a = await staff(request, env);
  const s = await loadCommerce(env, a.businessId);
  if (!s.enabled) return json({ count: 0, orders: [] });
  return json(await waitingOrders(env, a.businessId, a.role === "agent" ? a.uid : null));
}

// GET /api/orders/:id
export async function getOrderRoute(request, env, params) {
  const a = await staff(request, env);
  if (!isUuid(params.id)) throw new HttpError("Order not found", 404);
  const o = seen(a, await orderDetail(env, a.businessId, params.id));
  // G6c: show "Send payment link" only when it can work (online payment on, unpaid, MWK, not cancelled, has a chat).
  const can_pay_link = o.payment_status === "unpaid" && o.status !== "cancelled" && o.currency === "MWK" && !!o.conversation_id && (await onlineAvailable(env, a.businessId));
  return json({ ...o, next_statuses: nextFor(a, o.status), can_pay_link });
}

// POST /api/orders/:id/payment-link (G6c). Owner, manager, or the agent the order is assigned to.
export async function sendPayLinkRoute(request, env, params) {
  const a = await staff(request, env);
  if (!isUuid(params.id)) throw new HttpError("Order not found", 404);
  seen(a, await loadOrder(env, a.businessId, params.id));
  await assertFeature(env, a.businessId, "orders");
  const settings = await requireOn(env, a.businessId);
  const r = await sendPayLink(env, a.businessId, params.id, settings);
  await recordActivity(env, a.businessId, a.uid, "order_pay_link", { detail: { sent: r.told } });
  const o = await orderDetail(env, a.businessId, params.id);
  return json({ ...o, next_statuses: nextFor(a, o.status), can_pay_link: true, url: r.url, told: r.told, notice: r.told ? "Payment link sent to the customer." : `Link made but not sent: ${r.detail}.` });
}

// GET /api/order-customers?q=  (who the order is for)
export async function searchOrderCustomers(request, env) {
  const a = await actor(request, env);
  const q = new URL(request.url).searchParams.get("q") || "";
  return json(await searchProfiles(env, a.businessId, "00000000-0000-0000-0000-000000000000", q));
}

// GET /api/orders/reorder?from=<order id>  (F6, owner and manager)
// An earlier order rebuilt as a draft for the same customer, at today's prices and stock. Saves nothing.
export async function reorderRoute(request, env) {
  const a = await actor(request, env);
  await requireOn(env, a.businessId);
  return json(await reorderPlan(env, a.businessId, new URL(request.url).searchParams.get("from") || ""));
}

// POST /api/orders { customer_id, items: [{ product_id, qty }], payment_method?, delivery_address?, note? }
export async function createOrderRoute(request, env) {
  const a = await actor(request, env);
  await assertFeature(env, a.businessId, "orders");
  const settings = await requireOn(env, a.businessId);
  const body = await request.json().catch(() => ({}));

  if (!isUuid(body.customer_id)) throw new HttpError("Pick the customer this order is for", 422);
  const customer = await selectOne(env, "customers", { id: body.customer_id, business_id: a.businessId });
  if (!customer) throw new HttpError("Customer not found", 404);
  if (customer.merged_into) throw new HttpError("That profile was merged into another one. Pick the merged profile.", 409);

  const lines = cleanLines(body.items);
  const products = await productsForOrder(env, a.businessId, lines.map((l) => l.product_id));
  const priced = priceLines(lines, products);
  checkMinimum(priced.subtotal, settings);
  const details = cleanDetails(body, settings);

  const chat = await latestConversation(env, a.businessId, customer.id);
  const orderNo = await takeOrderNo(env, a.businessId);
  const made = await insertOrder(env, {
    businessId: a.businessId,
    orderNo,
    customerId: customer.id,
    conversationId: chat ? chat.id : null,
    channel: chat ? chat.channel || "whatsapp" : "manual",
    paymentMethod: details.payment_method,
    subtotal: priced.subtotal,
    currency: priced.currency,
    customerName: profileLabel(customer),
    customerPhone: customer.whatsapp_number || "",
    deliveryAddress: details.delivery_address,
    note: details.note,
    actorUid: a.uid,
    assignedTo: chat ? chat.assigned_to || null : null, // the person holding the chat gets the order
    items: priced.items,
    paymentStatus: isCodMethod(details.payment_method) ? "cod" : "unpaid", // F7
  });
  // F5: the customer is told their order was received (an order the customer placed in chat already got its reply there).
  const first = await orderDetail(env, a.businessId, made.id);
  const notice = await notifyOrder(env, a.businessId, first, "placed", settings);
  // F7: a cash on delivery order asks the customer to reply YES (when the owner turned that on).
  const cod = first.payment_status === "cod" ? await notifyOrder(env, a.businessId, first, "cod_ask", settings) : null;
  const o = notice || cod ? await orderDetail(env, a.businessId, made.id) : first;
  const said = [notice && notice.detail, cod && cod.detail].filter(Boolean).join(". ");
  return json({ ...o, next_statuses: nextStatuses(o.status), notice: said || null }, 201);
}

// PATCH /api/orders/:id { status?, payment_status?, payment_method?, delivery_address?, note?, tracking_note? }
// Items cannot be edited in F1: cancel the order (stock goes back) and make a new one.
export async function patchOrderRoute(request, env, params) {
  const a = await staff(request, env);
  if (!isUuid(params.id)) throw new HttpError("Order not found", 404);
  const body = await request.json().catch(() => ({}));
  const order = seen(a, await loadOrder(env, a.businessId, params.id));
  const final = order.status === "delivered" || order.status === "cancelled";
  if (a.role === "agent") {
    if (body.status === "cancelled") throw new HttpError("Only an owner or manager can cancel an order", 403);
    if ("assigned_to" in body) throw new HttpError("Only an owner or manager can assign an order", 403);
  }

  if ("status" in body && !ORDER_STATUSES.includes(body.status)) throw new HttpError("Unknown status", 422);
  if ("payment_status" in body) {
    // F7: refunds (money going back) are for the owner and manager, and only for an order that was paid.
    if (body.payment_status === "refunded") {
      if (a.role === "agent") throw new HttpError("Only an owner or manager can mark an order refunded", 403);
      if (order.payment_status !== "paid") throw new HttpError("Only a paid order can be marked refunded", 409);
    } else if (!STAFF_PAYMENT_STATUSES.includes(body.payment_status)) throw new HttpError("Payment status must be unpaid, paid, cash on delivery or refunded", 422);
    if (order.status === "cancelled") throw new HttpError("A cancelled order cannot change payment status", 409);
  }
  if (final && ("payment_method" in body || "delivery_address" in body)) {
    throw new HttpError("A delivered or cancelled order can only get notes", 409);
  }

  const details = cleanDetails(body, null, { partial: true });
  const fields = {};
  for (const k of ["payment_method", "delivery_address", "note", "tracking_note", "payment_reference"]) if (k in details) fields[k] = details[k];
  if ("payment_status" in body && body.payment_status !== order.payment_status) {
    fields.payment_status = body.payment_status;
    if (body.payment_status === "paid") fields.paid_at = new Date().toISOString(); // F7: when it was marked paid
  }
  // F7: a cash on delivery order waits for the customer's YES. Staff cannot move it forward until then,
  // unless they record that the customer confirmed another way (a call, in person).
  const codWaiting = order.cod_asked_at && !order.cod_confirmed_at && order.payment_status === "cod";
  if (body.cod_confirmed === true && codWaiting) {
    fields.cod_confirmed_at = new Date().toISOString();
  } else if (codWaiting && "status" in body && body.status !== "cancelled" && body.status !== order.status) {
    throw new HttpError("This cash on delivery order is waiting for the customer to reply YES. If they confirmed another way, use \"Customer confirmed\" first.", 409);
  }

  // Fields first, then the status move: the move is the part that can lose a race.
  if (Object.keys(fields).length) {
    await updateOne(env, "orders", { id: order.id, business_id: a.businessId }, { ...fields, updated_at: new Date().toISOString() });
    if (fields.payment_status) await logOrderEvent(env, a.businessId, order.id, "payment", { from: order.payment_status, to: fields.payment_status, detail: fields.payment_reference ? `Reference: ${fields.payment_reference}` : "", actorUid: a.uid });
    else if ("payment_reference" in fields && fields.payment_reference !== order.payment_reference) await logOrderEvent(env, a.businessId, order.id, "payment", { from: order.payment_status, to: order.payment_status, detail: fields.payment_reference ? `Reference: ${fields.payment_reference}` : "Reference cleared", actorUid: a.uid });
    if (fields.payment_status === "paid") await emitEvent(env, a.businessId, "order.paid", () => ({ ...orderData({ ...order, ...fields, payment_status: "paid" }), paid_via: "staff", reference: fields.payment_reference || null })); // never throws
    if (fields.cod_confirmed_at) await logOrderEvent(env, a.businessId, order.id, "cod", { detail: "Staff recorded that the customer confirmed cash on delivery", actorUid: a.uid });
    if ("tracking_note" in fields && fields.tracking_note !== order.tracking_note) await logOrderEvent(env, a.businessId, order.id, "tracking", { detail: fields.tracking_note || "Cleared", actorUid: a.uid });
  }
  if ("status" in body && body.status !== order.status) await moveOrder(env, a.businessId, order, body.status, a.uid);

  // F4: assign (owner and manager). An unknown person is refused before anything is written.
  if ("assigned_to" in body) {
    const to = body.assigned_to === null || body.assigned_to === "" ? null : String(body.assigned_to);
    if ((order.assigned_to || null) !== to) {
      await assignOrder(env, a.businessId, order, to, a.uid);
      await recordActivity(env, a.businessId, a.uid, "order_assigned", { target: to || order.assigned_to, detail: { order_no: order.order_no, to: !!to } });
      if (to && to !== a.uid) {
        await pushToBusiness(env, a.businessId, { body: `Order #${order.order_no} was assigned to you.`, url: "/pages/orders.html", tag: "new-order", toUid: to }); // never throws
      }
    }
  }

  // F5: tell the customer what changed (status, payment received, a new tracking note). Skipped when the
  // owner has not turned it on; the order is already saved either way.
  let notice = null;
  const fresh = await loadOrder(env, a.businessId, order.id);
  if ("status" in body && body.status !== order.status) notice = await notifyOrder(env, a.businessId, fresh, body.status);
  if (fields.payment_status === "paid") notice = (await notifyOrder(env, a.businessId, fresh, "paid")) || notice;
  if ("tracking_note" in fields && fields.tracking_note && fields.tracking_note !== order.tracking_note && !("status" in body && body.status !== order.status)) {
    notice = (await notifyOrder(env, a.businessId, fresh, "tracking")) || notice;
  }

  const o = await orderDetail(env, a.businessId, order.id);
  return json({ ...o, next_statuses: nextFor(a, o.status), notice: notice ? notice.detail : null });
}

// GET /api/orders/export?what=orders|lines  (I5b): owner and manager only, written to the activity log.
export async function exportOrdersRoute(request, env) {
  const a = await actor(request, env);
  const what = new URL(request.url).searchParams.get("what") === "lines" ? "lines" : "orders";
  const out = await (what === "lines" ? orderLinesCsvFile : ordersCsvFile)(env, a.businessId);
  await recordActivity(env, a.businessId, a.uid, "orders_exported", { detail: { what, count: out.count } });
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" });
  return json({ ...out, filename: `bizmate-${what === "lines" ? "order-lines" : "orders"}-${day}.csv` }, 200, { "Cache-Control": "no-store" });
}
