import { syncStockStates } from "./stockSync.js";
import { emitEvent, orderData } from "./webhooks.js";
import { query, selectOne, insertOne, updateOne } from "./db.js";
import { HttpError } from "./http.js";
import { OPEN_STATUSES, canMove } from "./orders.js";

// F1: order database work. The Neon HTTP endpoint runs ONE statement per call, so
// everything that must happen together (the order, its items, the stock, the
// first history line) is a single statement with CTEs. Never split these.

export const COMMERCE_DEFAULTS = { enabled: false, require_address: false, min_order: 0, browse_enabled: false, browse_meta: false, chat_orders: false, notify_customers: false, notify_statuses: ["placed", "confirmed", "out_for_delivery", "delivered", "cancelled"], notify_template: "", stock_auto: false, low_stock_threshold: 0, stock_notify: false, history_recs: false, cod_confirm: false, remind_enabled: false, remind_hours: [24, 72], cart_nudge_enabled: false, cart_nudge_hours: 2, cart_nudge_text: "", followup_enabled: false, review_days: 3, reorder_days: 14, review_text: "", reorder_text: "", followup_template: "", browse_keywords: ["menu", "catalogue", "catalog", "products", "shop", "price list"] };

export async function loadCommerce(env, businessId) {
  const row = await selectOne(env, "commerce_settings", { business_id: businessId });
  return row ? { ...COMMERCE_DEFAULTS, ...row } : { business_id: businessId, ...COMMERCE_DEFAULTS };
}

// The next order number for this business (1001, 1002, ...). A number is never reused, a failed order leaves a gap.
export async function takeOrderNo(env, businessId) {
  const rows = await query(
    env,
    "update commerce_settings set next_order_no = next_order_no + 1 where business_id = $1::uuid returning next_order_no - 1 as n",
    [businessId]
  );
  if (!rows[0]) throw new HttpError("Turn orders on first", 409);
  return Number(rows[0].n);
}

export async function productsForOrder(env, businessId, ids) {
  if (!ids.length) return [];
  return query(
    env,
    "select id, name, sku, price, currency, enabled, availability, stock_qty, type from products where business_id = $1::uuid and id = any($2::uuid[])",
    [businessId, ids]
  );
}

const CREATE_SQL = `
with items_in as (
  select t.product_id, t.name, t.sku, t.unit_price, t.qty
  from jsonb_to_recordset($14::jsonb) as t(product_id uuid, name text, sku text, unit_price numeric, qty int)
),
dec_stock as (
  update products p set stock_qty = p.stock_qty - i.qty, updated_at = now()
  from items_in i
  where p.id = i.product_id and p.business_id = $1::uuid and p.stock_qty is not null and p.stock_qty >= i.qty
    and not exists (
      select 1 from items_in i2 join products p2 on p2.id = i2.product_id and p2.business_id = $1::uuid
      where p2.stock_qty is not null and p2.stock_qty < i2.qty
    )
  returning p.id as id, i.qty as qty
),
need as (
  select count(*)::int as c from items_in i
  join products p on p.id = i.product_id and p.business_id = $1::uuid
  where p.stock_qty is not null
),
ord as (
  insert into orders (business_id, order_no, customer_id, conversation_id, channel, source, status, payment_method, payment_status,
                      subtotal, total, currency, customer_name, customer_phone, delivery_address, note, created_by, assigned_to, assigned_at)
  select $1::uuid, $2::int, $3::uuid, $4::uuid, $5::text, $15::text, 'placed', $6::text, $18::text,
         $7::numeric, $7::numeric, $8::text, $9::text, $10::text, $11::text, $12::text, $13::text, $17::text, case when $17::text is null then null else now() end
  where (select count(*) from dec_stock) = (select c from need)
  returning id, order_no
),
oi as (
  insert into order_items (order_id, line_no, business_id, product_id, name, sku, unit_price, qty, line_total, stock_applied)
  select (select id from ord), (row_number() over (order by i.name, i.product_id))::smallint, $1::uuid, i.product_id, i.name, i.sku,
         i.unit_price, i.qty, round(i.unit_price * i.qty, 2), i.product_id in (select id from dec_stock)
  from items_in i
  where exists (select 1 from ord)
  returning 1
),
ev as (
  insert into order_events (order_id, business_id, kind, to_value, detail, actor_uid)
  select id, $1::uuid, 'created', 'placed', $16::text, $13::text from ord
  returning 1
)
select (select id from ord) as id, (select order_no from ord) as order_no,
       (select jsonb_agg(jsonb_build_object('id', id, 'qty', qty)) from dec_stock) as decremented
`;

// Creates a placed order and takes the stock, or throws. Returns { id, order_no }.
export async function insertOrder(env, o) {
  const rows = await query(env, CREATE_SQL, [
    o.businessId, o.orderNo, o.customerId, o.conversationId, o.channel, o.paymentMethod, o.subtotal, o.currency,
    o.customerName, o.customerPhone, o.deliveryAddress, o.note, o.actorUid, JSON.stringify(o.items),
    o.source || "staff", o.eventDetail || "Created by staff", o.assignedTo || null, o.paymentStatus === "cod" ? "cod" : "unpaid",
  ]);
  const r = rows[0] || {};
  if (r.id) {
    await emitEvent(env, o.businessId, "order.created", async () => orderData(await loadOrder(env, o.businessId, r.id))); // never throws
    await syncStockStates(env, o.businessId); // F10: a product that just hit 0 becomes unavailable now, not on the next tick
    return { id: r.id, order_no: Number(r.order_no) };
  }
  // Stock changed between the check and the write: put back whatever was taken, then say so.
  let taken = r.decremented;
  if (typeof taken === "string") { try { taken = JSON.parse(taken); } catch { taken = null; } }
  if (Array.isArray(taken) && taken.length) {
    await query(
      env,
      "update products p set stock_qty = p.stock_qty + (x->>'qty')::int, updated_at = now() from jsonb_array_elements($2::jsonb) x where p.id = (x->>'id')::uuid and p.business_id = $1::uuid and p.stock_qty is not null",
      [o.businessId, JSON.stringify(taken)]
    );
  }
  throw new HttpError("Stock changed while saving. Check the quantities and try again.", 409);
}

const MOVE_SQL = `
with cur as (
  select id, status from orders where id = $1::uuid and business_id = $2::uuid for update
),
upd as (
  update orders o set status = $3::text, updated_at = now()
  from cur where o.id = cur.id and cur.status = $4::text
  returning o.id
),
back as (
  update products p set stock_qty = p.stock_qty + oi.qty, updated_at = now()
  from order_items oi
  where $3::text = 'cancelled' and oi.order_id in (select id from upd) and oi.stock_applied
    and p.id = oi.product_id and p.business_id = $2::uuid and p.stock_qty is not null
  returning p.id
),
flag as (
  update order_items set stock_applied = false
  where $3::text = 'cancelled' and order_id in (select id from upd) and stock_applied
  returning 1
),
ev as (
  insert into order_events (order_id, business_id, kind, from_value, to_value, actor_uid)
  select id, $2::uuid, 'status', $4::text, $3::text, $5::text from upd
  returning 1
)
select (select id from upd) as id
`;

// Moves an order to a new status. The status it was read with is part of the statement,
// so two people pressing buttons at once cannot both win.
export async function moveOrder(env, businessId, order, to, actorUid) {
  if (!canMove(order.status, to)) throw new HttpError(`An order that is ${order.status.replace(/_/g, " ")} cannot become ${to.replace(/_/g, " ")}`, 409);
  const rows = await query(env, MOVE_SQL, [order.id, businessId, to, order.status, actorUid]);
  if (!rows[0] || !rows[0].id) throw new HttpError("Someone else just changed this order. Reload and try again.", 409);
  await emitEvent(env, businessId, "order.status_changed", () => ({ ...orderData({ ...order, status: to }), previous_status: order.status })); // never throws
  if (to === "cancelled") await syncStockStates(env, businessId); // F10: the stock came back, so a sold out product may be sellable again
}

export async function logOrderEvent(env, businessId, orderId, kind, { from = null, to = null, detail = "", actorUid = null } = {}) {
  try {
    await insertOne(env, "order_events", { order_id: orderId, business_id: businessId, kind, from_value: from, to_value: to, detail: String(detail).slice(0, 300), actor_uid: actorUid });
  } catch (err) {
    console.error("order event not recorded", err instanceof Error ? err.message : String(err));
  }
}

export async function loadOrder(env, businessId, id) {
  const rows = await query(
    env,
    "select o.*, coalesce(nullif(u.display_name, ''), split_part(u.email, '@', 1)) as assigned_name " +
      "from orders o left join users u on u.id = o.assigned_to where o.id = $1::uuid and o.business_id = $2::uuid",
    [id, businessId]
  );
  if (!rows[0]) throw new HttpError("Order not found", 404);
  return rows[0];
}

export async function orderDetail(env, businessId, id) {
  const order = await loadOrder(env, businessId, id);
  const [items, events] = await Promise.all([
    query(env, "select line_no, product_id, name, sku, unit_price, qty, line_total from order_items where order_id = $1::uuid and business_id = $2::uuid order by line_no", [id, businessId]),
    query(
      env,
      "select e.id, e.kind, e.from_value, e.to_value, e.detail, e.created_at, coalesce(nullif(u.display_name, ''), split_part(u.email, '@', 1), '') as actor " +
        "from order_events e left join users u on u.id = e.actor_uid where e.order_id = $1::uuid and e.business_id = $2::uuid order by e.seq",
      [id, businessId]
    ),
  ]);
  return { ...order, items, events };
}

// scopeUid: an agent sees only the orders assigned to them. assigned: "mine" or "none" narrows the list for
// owner and manager. uid is the caller (for "mine").
export async function listOrders(env, businessId, { status = "", q = "", scopeUid = null, assigned = "", uid = null } = {}) {
  let statuses = null;
  if (status === "open") statuses = OPEN_STATUSES;
  else if (status) statuses = [status];
  const term = String(q || "").trim().replace(/^#/, "").slice(0, 60);
  const digits = term.replace(/\D/g, "");
  const like = term ? `%${term.replace(/[%_\\]/g, "")}%` : "";
  return query(
    env,
    "select o.id, o.order_no, o.status, o.payment_status, o.payment_method, o.total, o.currency, o.customer_id, o.conversation_id, " +
      "o.customer_name, o.customer_phone, o.channel, o.created_at, o.assigned_to, " +
      "coalesce(nullif(u.display_name, ''), split_part(u.email, '@', 1)) as assigned_name, " +
      "(select coalesce(sum(i.qty), 0)::int from order_items i where i.order_id = o.id) as item_count " +
      "from orders o left join users u on u.id = o.assigned_to where o.business_id = $1::uuid and (($2::text[] is null and o.status <> 'draft') or o.status = any($2::text[])) " +
      "and ($5::text is null or o.assigned_to = $5::text) " +
      "and ($6::text = '' or ($6::text = 'mine' and o.assigned_to = $7::text) or ($6::text = 'none' and o.assigned_to is null)) " +
      "and ($3::text = '' or o.customer_name ilike $3::text or ($4::text <> '' and o.customer_phone like '%' || $4::text || '%') or ($4::text <> '' and o.order_no::text = $4::text)) " +
      "order by o.created_at desc limit 200",
    [businessId, statuses, like, digits, scopeUid, assigned, uid]
  );
}

// F4: new orders (status placed) waiting for someone, newest first. scopeUid for an agent.
export async function waitingOrders(env, businessId, scopeUid = null) {
  const rows = await query(
    env,
    "select id, order_no, customer_name, total, currency, created_at, count(*) over ()::int as n from orders " +
      "where business_id = $1::uuid and status = 'placed' and ($2::text is null or assigned_to = $2::text) order by created_at desc limit 20",
    [businessId, scopeUid]
  );
  return { count: rows[0] ? rows[0].n : 0, orders: rows.map(({ n, ...r }) => r) };
}

// F4: give an order to a team member, or to nobody (toUid null). Records the change on the order.
export async function assignOrder(env, businessId, order, toUid, actorUid) {
  let name = "";
  if (toUid) {
    const m = await query(
      env,
      "select coalesce(nullif(u.display_name, ''), split_part(u.email, '@', 1), '') as name from business_members m left join users u on u.id = m.uid where m.business_id = $1::uuid and m.uid = $2::text",
      [businessId, toUid]
    );
    if (!m[0]) throw new HttpError("That person is not on your team", 422);
    name = m[0].name || "a team member";
  }
  await updateOne(env, "orders", { id: order.id, business_id: businessId }, { assigned_to: toUid || null, assigned_at: toUid ? new Date().toISOString() : null, updated_at: new Date().toISOString() });
  await logOrderEvent(env, businessId, order.id, "assigned", { to: toUid || null, detail: toUid ? `Assigned to ${name}` : "Taken off the assignee", actorUid });
  return name;
}

export async function latestConversation(env, businessId, customerId) {
  const rows = await query(
    env,
    "select id, channel, assigned_to from conversations where business_id = $1::uuid and customer_id = $2::uuid order by last_message_at desc nulls last, created_at desc limit 1",
    [businessId, customerId]
  );
  return rows[0] || null;
}
