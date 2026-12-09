import { query } from "./db.js";
import { HttpError } from "./http.js";
import { profileLabel } from "./customerProfile.js";
import { productsForOrder } from "./orderStore.js";
import { OPEN_STATUSES, isUuid } from "./orders.js";

// F6: what a customer has bought. Read only: nothing here writes.
//
// What counts as a purchase: an order that was placed and not cancelled (placed, confirmed, packed,
// out for delivery, delivered). A cart (draft) and a cancelled order never count. Money is the order
// total, in the currency of the order.
//
// Merged profiles (E5): a profile merged into another keeps its orders (the merge code does not move
// orders), so every read goes through the whole family: the profile and every profile merged into it,
// also through a chain (A into B, then B into C). The recursive query uses UNION so a damaged loop
// can never run forever.

export const COUNTED = [...OPEN_STATUSES, "delivered"];

// One live profile id for every profile of the business, merged ones pointing at the survivor.
const ROOTS =
  "with recursive roots as (" +
  "select id, id as root from customers where business_id = $1::uuid and merged_into is null " +
  "union select c.id, r.root from customers c join roots r on c.merged_into = r.id where c.business_id = $1::uuid)";

// Purchase numbers for every live profile that has at least one counted order, as a Map keyed by the
// profile id. Throws when the orders table or the E5 column is missing: the caller decides what to do.
export async function purchaseStatsMap(env, businessId) {
  const rows = await query(
    env,
    ROOTS +
      " select r.root::text as customer_id, count(*)::int as order_count, coalesce(sum(o.total), 0)::float8 as total_spent, max(o.created_at) as last_order_at " +
      "from orders o join roots r on r.id = o.customer_id where o.business_id = $1::uuid and o.status = any($2::text[]) group by r.root",
    [businessId, COUNTED]
  );
  const map = new Map();
  for (const r of rows) map.set(r.customer_id, { order_count: Number(r.order_count) || 0, total_spent: Number(r.total_spent) || 0, last_order_at: r.last_order_at || null });
  return map;
}

// The live profile an id belongs to (itself, or the survivor it was merged into).
export async function rootOf(env, businessId, customerId) {
  const rows = await query(
    env,
    "with recursive up as (select id, merged_into from customers where id = $1::uuid and business_id = $2::uuid " +
      "union select c.id, c.merged_into from customers c join up u on c.id = u.merged_into where c.business_id = $2::uuid) " +
      "select id from up where merged_into is null limit 1",
    [customerId, businessId]
  );
  return rows[0] ? rows[0].id : null;
}

const FAMILY =
  "with recursive fam as (select id from customers where id = $2::uuid and business_id = $1::uuid " +
  "union select c.id from customers c join fam f on c.merged_into = f.id where c.business_id = $1::uuid)";

const trim = (s, n) => (String(s || "").length > n ? String(s).slice(0, n - 1) + "…" : String(s || ""));

// The purchase card of one profile: totals, last order, and the latest orders with what was in them.
export async function purchaseSummary(env, businessId, customerId) {
  const own = await query(env, "select id, merged_into from customers where id = $1::uuid and business_id = $2::uuid", [customerId, businessId]);
  if (!own[0]) throw new HttpError("Profile not found", 404);
  if (own[0].merged_into) return { merged_into: own[0].merged_into };

  const [totals, byCurrency, recent] = await Promise.all([
    query(
      env,
      FAMILY +
        " select count(*) filter (where o.status = any($3::text[]))::int as orders, count(*) filter (where o.status = 'cancelled')::int as cancelled, " +
        "count(*) filter (where o.status = any($4::text[]))::int as open, " +
        "min(o.created_at) filter (where o.status = any($3::text[])) as first_order_at, max(o.created_at) filter (where o.status = any($3::text[])) as last_order_at " +
        "from orders o where o.business_id = $1::uuid and o.customer_id in (select id from fam) and o.status <> 'draft'",
      [businessId, customerId, COUNTED, OPEN_STATUSES]
    ),
    query(
      env,
      FAMILY +
        " select o.currency, count(*)::int as orders, coalesce(sum(o.total), 0)::float8 as spent from orders o " +
        "where o.business_id = $1::uuid and o.customer_id in (select id from fam) and o.status = any($3::text[]) group by o.currency order by count(*) desc, o.currency",
      [businessId, customerId, COUNTED]
    ),
    query(
      env,
      FAMILY +
        " select o.id, o.order_no, o.status, o.payment_status, o.total::float8 as total, o.currency, o.created_at, " +
        "(select string_agg(i.qty || ' x ' || i.name, ', ' order by i.line_no) from order_items i where i.order_id = o.id) as items_text, " +
        "(select coalesce(sum(i.qty), 0)::int from order_items i where i.order_id = o.id) as item_count " +
        "from orders o where o.business_id = $1::uuid and o.customer_id in (select id from fam) and o.status <> 'draft' order by o.created_at desc limit 10",
      [businessId, customerId]
    ),
  ]);
  const t = totals[0] || {};
  return {
    enabled: true,
    orders: Number(t.orders) || 0,
    cancelled: Number(t.cancelled) || 0,
    open: Number(t.open) || 0,
    first_order_at: t.first_order_at || null,
    last_order_at: t.last_order_at || null,
    // One line per currency, so MWK and USD are never added together.
    spent: byCurrency.map((c) => ({ currency: c.currency, orders: Number(c.orders) || 0, amount: Number(c.spent) || 0 })),
    recent: recent.map((o) => ({
      id: o.id,
      order_no: o.order_no,
      status: o.status,
      payment_status: o.payment_status,
      total: Number(o.total) || 0,
      currency: o.currency,
      created_at: o.created_at,
      item_count: Number(o.item_count) || 0,
      items: trim(o.items_text, 140),
    })),
  };
}

// Rebuild an earlier order as a new draft for the same customer: the items that can still be sold, at
// TODAY's prices and stock, plus the notes of what could not come along. Nothing is saved. The Orders
// page fills its New order form with this and the staff member checks it and presses Create.
export async function reorderPlan(env, businessId, orderId) {
  if (!isUuid(orderId)) throw new HttpError("Order not found", 404);
  const orders = await query(
    env,
    "select id, order_no, customer_id, status, currency, payment_method, delivery_address from orders where id = $1::uuid and business_id = $2::uuid",
    [orderId, businessId]
  );
  const old = orders[0];
  if (!old) throw new HttpError("Order not found", 404);
  if (old.status === "draft") throw new HttpError("A cart cannot be reordered", 409);
  if (!old.customer_id) throw new HttpError("That order has no customer any more", 409);

  const rootId = await rootOf(env, businessId, old.customer_id);
  if (!rootId) throw new HttpError("The customer of that order was removed", 409);
  const cust = await query(env, "select id, name, whatsapp_number, first_channel from customers where id = $1::uuid and business_id = $2::uuid", [rootId, businessId]);
  if (!cust[0]) throw new HttpError("Customer not found", 404);

  const lines = await query(
    env,
    "select product_id, name, qty from order_items where order_id = $1::uuid and business_id = $2::uuid order by line_no",
    [orderId, businessId]
  );
  const ids = lines.filter((l) => l.product_id).map((l) => l.product_id);
  const products = await productsForOrder(env, businessId, ids);
  const byId = new Map(products.map((p) => [p.id, p]));

  const items = [];
  const skipped = [];
  let currency = null;
  for (const l of lines) {
    const name = String(l.name || "").trim();
    const p = l.product_id ? byId.get(l.product_id) : null;
    if (!p) { skipped.push({ name, reason: "no longer sold" }); continue; }
    const price = Number(p.price);
    if (!p.enabled || p.availability !== "available") { skipped.push({ name, reason: "not available now" }); continue; }
    if (p.price == null || !Number.isFinite(price) || price <= 0) { skipped.push({ name, reason: "has no price now" }); continue; }
    const cur = String(p.currency || "MWK").toUpperCase();
    if (currency && cur !== currency) { skipped.push({ name, reason: "different currency" }); continue; }
    let qty = Number(l.qty);
    let note = "";
    if (p.stock_qty != null) {
      const have = Number(p.stock_qty);
      if (have <= 0) { skipped.push({ name, reason: "out of stock" }); continue; }
      if (have < qty) { qty = have; note = `only ${have} in stock`; }
    }
    currency = cur;
    items.push({ product_id: p.id, name: String(p.name || name), qty, price, currency: cur, note });
  }
  return {
    customer: { id: cust[0].id, label: profileLabel(cust[0]) },
    from_order_no: old.order_no,
    payment_method: old.payment_method || "",
    delivery_address: old.delivery_address || "",
    items,
    skipped,
  };
}
