import { query } from "./db.js";
import { toCsv } from "./csv.js";

// I5b: every order of one business as CSV, or every order line as CSV (one row per item). Carts
// (drafts) are left out, cancelled orders are in. Times are Malawi time. The newest orders are kept
// when there are more than the cap.
const MAX_ORDERS = 5000;
const MAX_LINES = 10000;
const CREATED = "to_char(o.created_at at time zone 'Africa/Blantyre', 'YYYY-MM-DD HH24:MI') as created";
const NEWEST = "where o.business_id = $1::uuid and o.status <> 'draft'";

export async function ordersCsvFile(env, businessId) {
  const found = await query(env,
    `select o.order_no, ${CREATED}, o.status, o.payment_status, o.payment_method, o.payment_reference, o.customer_name, o.customer_phone, ` +
    "o.delivery_address, o.channel, o.source, o.subtotal, o.total, o.currency, o.note, o.tracking_note " +
    `from orders o ${NEWEST} order by o.created_at desc, o.order_no desc limit ${MAX_ORDERS + 1}`, [businessId]);
  const rows = found.slice(0, MAX_ORDERS);
  const csv = toCsv(
    ["Order", "Created (Malawi time)", "Status", "Payment status", "Payment method", "Payment reference", "Customer", "Phone", "Delivery address", "Channel", "Source", "Subtotal", "Total", "Currency", "Note", "Tracking note"],
    rows.map((o) => [o.order_no, o.created, o.status, o.payment_status, o.payment_method, o.payment_reference, o.customer_name, o.customer_phone, o.delivery_address, o.channel, o.source, o.subtotal, o.total, o.currency, o.note, o.tracking_note]));
  return { csv, count: rows.length, truncated: found.length > MAX_ORDERS };
}

export async function orderLinesCsvFile(env, businessId) {
  const found = await query(env,
    `select o.order_no, ${CREATED}, o.status, o.payment_status, o.customer_name, o.customer_phone, o.currency, i.line_no, i.name, i.sku, i.unit_price, i.qty, i.line_total ` +
    `from orders o join order_items i on i.order_id = o.id and i.business_id = o.business_id ${NEWEST} ` +
    `order by o.created_at desc, o.order_no desc, i.line_no limit ${MAX_LINES + 1}`, [businessId]);
  const rows = found.slice(0, MAX_LINES);
  const csv = toCsv(
    ["Order", "Created (Malawi time)", "Status", "Payment status", "Customer", "Phone", "Line", "Product", "SKU", "Unit price", "Quantity", "Line total", "Currency"],
    rows.map((r) => [r.order_no, r.created, r.status, r.payment_status, r.customer_name, r.customer_phone, r.line_no, r.name, r.sku, r.unit_price, r.qty, r.line_total, r.currency]));
  return { csv, count: rows.length, truncated: found.length > MAX_LINES };
}
