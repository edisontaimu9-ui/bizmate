import { query } from "./db.js";
import { rangeOf, TZ } from "./agentReport.js";
import { COUNTED } from "./purchases.js";
import { CHANNEL_LABELS, SOURCE_LABELS } from "./channelReport.js";

// F9: sales reporting. Read only, no new table, never reads message text.
//
// Definitions (also written in MEMORY.md):
// - An order belongs to the range by the day it was CREATED (Malawi days, like C10 and E11a).
// - A SALE is an order that was placed and not cancelled (placed, confirmed, packed, out for delivery,
//   delivered, same as F6) AND not refunded. Carts (draft) are never counted anywhere.
// - Orders and revenue count sales only. Revenue is the order total.
// - Cancelled: status cancelled. Refunded: a placed and not cancelled order whose payment status is
//   refunded (the money went back), shown on its own and left out of sales and revenue.
// - Cancelled rate = cancelled / (sales + refunded + cancelled). Average order = revenue / sales.
// - Paid, cash on delivery and not paid yet are the sales split by payment status (unpaid = still owed).
// - One currency at a time: every money figure is for ONE currency, the one asked for, else the one with
//   the most sales. Other currencies are listed so they can be picked. Currencies are never added together.
// - By product and by category: the order lines of the sales (units, revenue = line totals). A product
//   deleted since keeps the name the order saved; its category is "No category". Top 50 products.
// - By channel and source: the channel the order came in on (whatsapp, web, telegram, or staff when it was
//   made by hand with no chat) and the E4 source of that chat (whatsapp_ad, website, telegram_link, direct,
//   or "Not known").
// - Days are all listed, with zero for a day without sales.

export const MAX_ORDER_ROWS = 5000;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const SALE = "o.status = any($4::text[]) and o.payment_status <> 'refunded'";

function bounds(days) {
  const r = rangeOf(days);
  return { r, from: new Date(r.fromMs).toISOString(), to: new Date(r.toMs).toISOString() };
}

export const channelLabel = (c) => (c === "manual" ? "Staff (no chat)" : CHANNEL_LABELS[c] || String(c || "Other"));
export const sourceLabel = (s) => SOURCE_LABELS[s] || (s ? String(s) : "Not known");

export async function buildSalesReport(env, businessId, days, wantCurrency) {
  const { r, from, to } = bounds(days);
  const cur = await query(
    env,
    "select o.currency, count(*) filter (where " + SALE + ")::int as orders, coalesce(sum(o.total) filter (where " + SALE + "), 0)::float8 as revenue " +
      "from orders o where o.business_id = $1::uuid and o.created_at >= $2::timestamptz and o.created_at < $3::timestamptz and o.status <> 'draft' " +
      "group by o.currency order by 2 desc, o.currency",
    [businessId, from, to, COUNTED]
  );
  const currencies = cur.map((c) => ({ currency: c.currency, orders: Number(c.orders) || 0, revenue: round2(c.revenue) }));
  const want = String(wantCurrency || "").toUpperCase();
  const currency = currencies.find((c) => c.currency === want) ? want : currencies[0] ? currencies[0].currency : want || "MWK";
  const P = [businessId, from, to, COUNTED, currency];
  const WHERE = "o.business_id = $1::uuid and o.created_at >= $2::timestamptz and o.created_at < $3::timestamptz and o.currency = $5::text";

  const [tot, byDay, byProduct, byCategory, byChannel, byPlaced] = await Promise.all([
    query(
      env,
      "select count(*) filter (where " + SALE + ")::int as orders, coalesce(sum(o.total) filter (where " + SALE + "), 0)::float8 as revenue, " +
        "count(*) filter (where o.status = 'cancelled')::int as cancelled, coalesce(sum(o.total) filter (where o.status = 'cancelled'), 0)::float8 as cancelled_value, " +
        "count(*) filter (where o.status = any($4::text[]) and o.payment_status = 'refunded')::int as refunded, coalesce(sum(o.total) filter (where o.status = any($4::text[]) and o.payment_status = 'refunded'), 0)::float8 as refunded_value, " +
        "count(*) filter (where " + SALE + " and o.payment_status = 'paid')::int as paid_n, coalesce(sum(o.total) filter (where " + SALE + " and o.payment_status = 'paid'), 0)::float8 as paid_v, " +
        "count(*) filter (where " + SALE + " and o.payment_status = 'cod')::int as cod_n, coalesce(sum(o.total) filter (where " + SALE + " and o.payment_status = 'cod'), 0)::float8 as cod_v, " +
        "count(*) filter (where " + SALE + " and o.payment_status = 'unpaid')::int as unpaid_n, coalesce(sum(o.total) filter (where " + SALE + " and o.payment_status = 'unpaid'), 0)::float8 as unpaid_v " +
        "from orders o where " + WHERE + " and o.status <> 'draft'",
      P
    ),
    query(
      env,
      "select to_char(o.created_at at time zone '" + TZ + "', 'YYYY-MM-DD') as day, count(*)::int as orders, coalesce(sum(o.total), 0)::float8 as revenue " +
        "from orders o where " + WHERE + " and " + SALE + " group by 1",
      P
    ),
    query(
      env,
      "select coalesce(i.product_id::text, 'n:' || i.name) as k, max(i.name) as name, max(coalesce(p.category, '')) as category, sum(i.qty)::int as units, " +
        "coalesce(sum(i.line_total), 0)::float8 as revenue, count(distinct i.order_id)::int as orders " +
        "from order_items i join orders o on o.id = i.order_id left join products p on p.id = i.product_id and p.business_id = o.business_id " +
        "where " + WHERE + " and " + SALE + " group by 1 order by 5 desc, 4 desc, 2 limit 50",
      P
    ),
    query(
      env,
      "select coalesce(nullif(p.category, ''), '') as category, sum(i.qty)::int as units, coalesce(sum(i.line_total), 0)::float8 as revenue, count(distinct i.order_id)::int as orders " +
        "from order_items i join orders o on o.id = i.order_id left join products p on p.id = i.product_id and p.business_id = o.business_id " +
        "where " + WHERE + " and " + SALE + " group by 1 order by 3 desc, 2 desc",
      P
    ),
    query(
      env,
      "select o.channel, coalesce(v.source->>'type', 'unknown') as source, count(*)::int as orders, coalesce(sum(o.total), 0)::float8 as revenue " +
        "from orders o left join conversations v on v.id = o.conversation_id and v.business_id = o.business_id " +
        "where " + WHERE + " and " + SALE + " group by 1, 2 order by 4 desc, 3 desc",
      P
    ),
    query(
      env,
      "select o.source, count(*)::int as orders, coalesce(sum(o.total), 0)::float8 as revenue from orders o where " + WHERE + " and " + SALE + " group by 1 order by 3 desc",
      P
    ),
  ]);

  const t = tot[0] || {};
  const orders = Number(t.orders) || 0;
  const revenue = round2(t.revenue);
  const cancelled = Number(t.cancelled) || 0;
  const refunded = Number(t.refunded) || 0;
  const split = (n, v) => ({ orders: Number(n) || 0, amount: round2(v), pct: pct(round2(v), revenue) });
  const dayMap = new Map(byDay.map((d) => [d.day, d]));
  return {
    enabled: true,
    from: r.days[0],
    to: r.days[r.days.length - 1],
    range: days,
    currency,
    currencies,
    totals: {
      orders,
      revenue,
      avgOrder: orders ? round2(revenue / orders) : null,
      cancelled,
      cancelledValue: round2(t.cancelled_value),
      cancelledRate: pct(cancelled, orders + refunded + cancelled),
      refunded,
      refundedValue: round2(t.refunded_value),
      paid: split(t.paid_n, t.paid_v),
      cod: split(t.cod_n, t.cod_v),
      unpaid: split(t.unpaid_n, t.unpaid_v),
    },
    byDay: r.days.map((day) => ({ day, orders: dayMap.has(day) ? Number(dayMap.get(day).orders) : 0, revenue: dayMap.has(day) ? round2(dayMap.get(day).revenue) : 0 })),
    byProduct: byProduct.map((p) => ({ name: p.name, category: p.category || "", units: Number(p.units) || 0, orders: Number(p.orders) || 0, revenue: round2(p.revenue) })),
    byCategory: byCategory.map((c) => ({ category: c.category || "", label: c.category || "No category", units: Number(c.units) || 0, orders: Number(c.orders) || 0, revenue: round2(c.revenue) })),
    byChannel: byChannel.map((c) => ({ channel: c.channel, channelLabel: channelLabel(c.channel), source: c.source, sourceLabel: sourceLabel(c.source), orders: Number(c.orders) || 0, revenue: round2(c.revenue) })),
    byPlaced: byPlaced.map((c) => ({ source: c.source, label: c.source === "chat" ? "Placed by the customer in chat" : c.source === "catalogue" ? "From the WhatsApp catalogue cart" : "Created by staff", orders: Number(c.orders) || 0, revenue: round2(c.revenue) })),
  };
}

// Every order of the range (not carts) in one currency, for the orders CSV. Customer names, no phone numbers.
export async function salesOrderRows(env, businessId, days, currency) {
  const { r, from, to } = bounds(days);
  const rows = await query(
    env,
    "select o.order_no, to_char(o.created_at at time zone '" + TZ + "', 'YYYY-MM-DD HH24:MI') as placed_at, o.customer_name, o.channel, coalesce(v.source->>'type', 'unknown') as source, " +
      "o.source as placed_by, o.status, o.payment_status, o.payment_method, o.payment_reference, o.total::float8 as total, o.currency, " +
      "(select string_agg(i.qty || ' x ' || i.name, '; ' order by i.line_no) from order_items i where i.order_id = o.id) as items " +
      "from orders o left join conversations v on v.id = o.conversation_id and v.business_id = o.business_id " +
      "where o.business_id = $1::uuid and o.created_at >= $2::timestamptz and o.created_at < $3::timestamptz and o.status <> 'draft' and o.currency = $4::text " +
      "order by o.created_at desc, o.order_no desc limit " + (MAX_ORDER_ROWS + 1),
    [businessId, from, to, String(currency || "MWK").toUpperCase()]
  );
  const truncated = rows.length > MAX_ORDER_ROWS;
  return {
    from: r.days[0],
    to: r.days[r.days.length - 1],
    currency: String(currency || "MWK").toUpperCase(),
    truncated,
    rows: rows.slice(0, MAX_ORDER_ROWS).map((o) => ({
      order_no: Number(o.order_no), placed_at: o.placed_at, customer_name: o.customer_name || "", channel: channelLabel(o.channel), source: sourceLabel(o.source),
      placed_by: o.placed_by, status: o.status, payment_status: o.payment_status, payment_method: o.payment_method || "", payment_reference: o.payment_reference || "",
      total: round2(o.total), currency: o.currency, items: String(o.items || "").slice(0, 300),
    })),
  };
}
