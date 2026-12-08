import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember } from "../middleware/requireBusiness.js";
import { selectOne, insertOne, updateOne } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { profileLabel, searchProfiles } from "../lib/customerProfile.js";
import {
  ORDER_STATUSES, STAFF_PAYMENT_STATUSES, isUuid, cleanLines, priceLines, cleanDetails, checkMinimum, cleanSettingsPatch, nextStatuses,
} from "../lib/orders.js";
import {
  COMMERCE_DEFAULTS, loadCommerce, takeOrderNo, productsForOrder, insertOrder, moveOrder, logOrderEvent, loadOrder, orderDetail, listOrders, latestConversation,
} from "../lib/orderStore.js";

// F1: orders. Owner and manager only (the default of requireMember). Agents get access in F4.

async function actor(request, env) {
  const { uid } = await requireAuth(request, env);
  const { businessId, role } = await requireMember(env, uid);
  return { uid, businessId, role };
}

// The settings plus whether a catalogue ID is saved (the Browsing card warns when it is not).
async function settingsWithCatalogue(env, businessId, row) {
  const cat = await selectOne(env, "catalog_settings", { business_id: businessId }).catch(() => null);
  return { ...settingsView(row), catalog_ready: Boolean(cat && String(cat.catalog_id || "").trim()) };
}

function settingsView(s) {
  const kw = Array.isArray(s.browse_keywords) && s.browse_keywords.length ? s.browse_keywords : COMMERCE_DEFAULTS.browse_keywords;
  return { enabled: !!s.enabled, require_address: !!s.require_address, min_order: Number(s.min_order) || 0, browse_enabled: !!s.browse_enabled, browse_meta: !!s.browse_meta, chat_orders: !!s.chat_orders, browse_keywords: kw };
}

// GET /api/commerce-settings
export async function getCommerceSettings(request, env) {
  const a = await actor(request, env);
  return json(await settingsWithCatalogue(env, a.businessId, await loadCommerce(env, a.businessId)));
}

// PATCH /api/commerce-settings { enabled?, require_address?, min_order? }
export async function patchCommerceSettings(request, env) {
  const a = await actor(request, env);
  const data = cleanSettingsPatch(await request.json().catch(() => ({})));
  const existing = await selectOne(env, "commerce_settings", { business_id: a.businessId });
  const row = existing
    ? await updateOne(env, "commerce_settings", { business_id: a.businessId }, { ...data, updated_at: new Date().toISOString() })
    : await insertOne(env, "commerce_settings", { business_id: a.businessId, ...data });
  return json(await settingsWithCatalogue(env, a.businessId, row));
}

async function requireOn(env, businessId) {
  const s = await loadCommerce(env, businessId);
  if (!s.enabled) throw new HttpError("Orders are turned off. Turn them on first.", 409);
  return s;
}

// GET /api/orders?status=open|<status>&q=
export async function listOrdersRoute(request, env) {
  const a = await actor(request, env);
  const url = new URL(request.url);
  const status = url.searchParams.get("status") || "";
  if (status && status !== "open" && !ORDER_STATUSES.includes(status)) throw new HttpError("Unknown status", 422);
  return json(await listOrders(env, a.businessId, { status, q: url.searchParams.get("q") || "" }));
}

// GET /api/orders/:id
export async function getOrderRoute(request, env, params) {
  const a = await actor(request, env);
  if (!isUuid(params.id)) throw new HttpError("Order not found", 404);
  const o = await orderDetail(env, a.businessId, params.id);
  return json({ ...o, next_statuses: nextStatuses(o.status) });
}

// GET /api/order-customers?q=  (who the order is for)
export async function searchOrderCustomers(request, env) {
  const a = await actor(request, env);
  const q = new URL(request.url).searchParams.get("q") || "";
  return json(await searchProfiles(env, a.businessId, "00000000-0000-0000-0000-000000000000", q));
}

// POST /api/orders { customer_id, items: [{ product_id, qty }], payment_method?, delivery_address?, note? }
export async function createOrderRoute(request, env) {
  const a = await actor(request, env);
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
    items: priced.items,
  });
  const o = await orderDetail(env, a.businessId, made.id);
  return json({ ...o, next_statuses: nextStatuses(o.status) }, 201);
}

// PATCH /api/orders/:id { status?, payment_status?, payment_method?, delivery_address?, note?, tracking_note? }
// Items cannot be edited in F1: cancel the order (stock goes back) and make a new one.
export async function patchOrderRoute(request, env, params) {
  const a = await actor(request, env);
  if (!isUuid(params.id)) throw new HttpError("Order not found", 404);
  const body = await request.json().catch(() => ({}));
  const order = await loadOrder(env, a.businessId, params.id);
  const final = order.status === "delivered" || order.status === "cancelled";

  if ("status" in body && !ORDER_STATUSES.includes(body.status)) throw new HttpError("Unknown status", 422);
  if ("payment_status" in body) {
    if (!STAFF_PAYMENT_STATUSES.includes(body.payment_status)) throw new HttpError("Payment status must be unpaid, paid or cash on delivery", 422);
    if (order.status === "cancelled") throw new HttpError("A cancelled order cannot change payment status", 409);
  }
  if (final && ("payment_method" in body || "delivery_address" in body)) {
    throw new HttpError("A delivered or cancelled order can only get notes", 409);
  }

  const details = cleanDetails(body, null, { partial: true });
  const fields = {};
  for (const k of ["payment_method", "delivery_address", "note", "tracking_note"]) if (k in details) fields[k] = details[k];
  if ("payment_status" in body && body.payment_status !== order.payment_status) fields.payment_status = body.payment_status;

  // Fields first, then the status move: the move is the part that can lose a race.
  if (Object.keys(fields).length) {
    await updateOne(env, "orders", { id: order.id, business_id: a.businessId }, { ...fields, updated_at: new Date().toISOString() });
    if (fields.payment_status) await logOrderEvent(env, a.businessId, order.id, "payment", { from: order.payment_status, to: fields.payment_status, actorUid: a.uid });
    if ("tracking_note" in fields && fields.tracking_note !== order.tracking_note) await logOrderEvent(env, a.businessId, order.id, "tracking", { detail: fields.tracking_note || "Cleared", actorUid: a.uid });
  }
  if ("status" in body && body.status !== order.status) await moveOrder(env, a.businessId, order, body.status, a.uid);

  const o = await orderDetail(env, a.businessId, order.id);
  return json({ ...o, next_statuses: nextStatuses(o.status) });
}
