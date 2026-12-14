import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";
import { COUNTED } from "./purchases.js";

// J8: payment report for the TENANT's own customer payments. Counts and money only, no names, numbers
// or message text. It reads orders and payment_transactions (PayChangu Connect links the customer was sent
// or chose). BizMate's own subscription payments (subscription_payments, Billing) are never read here.
// - ONLINE (PayChangu): every payment link made for an order in the range (by the day the link was made, Malawi
//   days). Paid = verified paid. Failed = marked failed. Waiting = still pending and under 24 hours old (the
//   check runs for one day). Not completed = still pending after 24 hours, so the customer never finished.
//   Paid rate = paid / (paid + failed + not completed): links that are still open are left out. Time to pay =
//   median hours from the link to the payment. "Paid, order cancelled" = money received for an order that was
//   cancelled afterwards (refund it by hand). One order can have several links.
// - UNPAID AGE: right now, every sale still unpaid, and every cash on delivery order not yet marked paid, by
//   how long ago the order was made. Not limited to the range. A sale = placed and not cancelled and not
//   refunded, carts never (same as F6 and F9).
// - BY PAYMENT METHOD: sales made in the range, grouped by the payment method written on the order (same
//   words in different case are one). Paid, cash on delivery (not paid yet), not paid yet, and refunded
//   orders, with the money per currency (never added across currencies). Time to pay = median hours from the
//   order to the day it was marked paid (orders paid before the paid date existed are left out).
// - HOW PAID: of the sales in the range that are paid, how many were paid online through PayChangu and how
//   many were marked paid by staff, with the median hours to pay for each.
// - Days are Malawi days.

const MAX_METHODS = 40;
const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;
const r1 = (v) => Math.round(n(v) * 10) / 10;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const med = (v) => (v === null || v === undefined ? null : r1(v));
const SALE = "o.status = any($4::text[]) and o.payment_status <> 'refunded'";
const HOURS = "extract(epoch from (%1 - %2)) / 3600.0";
const median = (a, b, where) => `(percentile_cont(0.5) within group (order by ${HOURS.replace("%1", a).replace("%2", b)}) filter (where ${where}))::float8`;

// Each query is given its own parameters, in order: TX queries (business, from, to, now), UNPAID (business, counted
// statuses, now), METHOD and HOW (business, from, to, counted statuses).
export const TX_TOTAL_SQL =
  "select count(*)::int as links, count(distinct t.order_id)::int as orders, " +
  "count(*) filter (where t.status = 'paid')::int as paid, count(*) filter (where t.status = 'failed')::int as failed, " +
  "count(*) filter (where t.status = 'pending' and t.created_at > $4::timestamptz - interval '1 day')::int as waiting, " +
  "count(*) filter (where t.status = 'pending' and t.created_at <= $4::timestamptz - interval '1 day')::int as not_completed, " +
  "count(*) filter (where t.status = 'paid' and o.status = 'cancelled')::int as paid_cancelled, " +
  median("t.paid_at", "t.created_at", "t.status = 'paid' and t.paid_at is not null") + " as median_hours " +
  "from payment_transactions t join orders o on o.id = t.order_id and o.business_id = t.business_id " +
  "where t.business_id = $1::uuid and t.created_at >= $2::timestamptz and t.created_at < $3::timestamptz";

export const TX_CUR_SQL =
  "select t.currency, count(*)::int as links, count(*) filter (where t.status = 'paid')::int as paid, " +
  "coalesce(sum(t.amount) filter (where t.status = 'paid'), 0)::float8 as paid_value, " +
  "count(*) filter (where t.status = 'failed')::int as failed, " +
  "count(*) filter (where t.status = 'pending' and t.created_at <= $4::timestamptz - interval '1 day')::int as not_completed, " +
  "coalesce(sum(t.amount) filter (where t.status = 'pending' and t.created_at <= $4::timestamptz - interval '1 day'), 0)::float8 as not_completed_value " +
  "from payment_transactions t where t.business_id = $1::uuid and t.created_at >= $2::timestamptz and t.created_at < $3::timestamptz " +
  "group by 1 order by 2 desc, 1";

export const UNPAID_SQL =
  "select o.payment_status as kind, o.currency, case when $3::timestamptz - o.created_at < interval '1 day' then 0 " +
  "when $3::timestamptz - o.created_at < interval '3 days' then 1 when $3::timestamptz - o.created_at < interval '7 days' then 2 " +
  "when $3::timestamptz - o.created_at < interval '14 days' then 3 else 4 end as bucket, count(*)::int as orders, " +
  "coalesce(sum(o.total), 0)::float8 as value from orders o where o.business_id = $1::uuid and o.status = any($2::text[]) " +
  "and o.payment_status in ('unpaid', 'cod') group by 1, 2, 3 order by 1, 3, 2";

export const METHOD_SQL =
  "select coalesce(nullif(lower(trim(o.payment_method)), ''), '') as k, max(nullif(trim(o.payment_method), '')) as method, o.currency, " +
  "count(*) filter (where " + SALE + ")::int as orders, count(*) filter (where " + SALE + " and o.payment_status = 'paid')::int as paid, " +
  "count(*) filter (where " + SALE + " and o.payment_status = 'cod')::int as cod, count(*) filter (where " + SALE + " and o.payment_status = 'unpaid')::int as unpaid, " +
  "count(*) filter (where o.status = any($4::text[]) and o.payment_status = 'refunded')::int as refunded, " +
  "coalesce(sum(o.total) filter (where " + SALE + " and o.payment_status = 'paid'), 0)::float8 as paid_value, " +
  "coalesce(sum(o.total) filter (where " + SALE + " and o.payment_status in ('cod', 'unpaid')), 0)::float8 as owed_value, " +
  median("o.paid_at", "o.created_at", SALE + " and o.payment_status = 'paid' and o.paid_at is not null") + " as median_hours " +
  "from orders o where o.business_id = $1::uuid and o.created_at >= $2::timestamptz and o.created_at < $3::timestamptz and o.status <> 'draft' " +
  "group by 1, 3 having count(*) filter (where o.status = any($4::text[])) > 0 order by 4 desc, 1, 3 limit " + MAX_METHODS;

export const HOW_SQL =
  "select exists (select 1 from payment_transactions t where t.order_id = o.id and t.business_id = o.business_id and t.status = 'paid') as online, " +
  "count(*)::int as paid, " + median("o.paid_at", "o.created_at", "o.paid_at is not null") + " as median_hours " +
  "from orders o where o.business_id = $1::uuid and o.created_at >= $2::timestamptz and o.created_at < $3::timestamptz " +
  "and " + SALE + " and o.payment_status = 'paid' group by 1";

export const BUCKETS = ["Under 1 day", "1 to 3 days", "3 to 7 days", "7 to 14 days", "Over 14 days"];

export function shapeOnline(total, cur) {
  const t = total || {};
  const paid = n(t.paid), failed = n(t.failed), notCompleted = n(t.not_completed);
  return {
    links: n(t.links),
    orders: n(t.orders),
    paid,
    failed,
    waiting: n(t.waiting),
    not_completed: notCompleted,
    paid_rate: pct(paid, paid + failed + notCompleted),
    paid_cancelled: n(t.paid_cancelled),
    median_hours: med(t.median_hours),
    by_currency: (cur || []).map((c) => ({
      currency: c.currency, links: n(c.links), paid: n(c.paid), paid_value: r2(c.paid_value), failed: n(c.failed),
      not_completed: n(c.not_completed), not_completed_value: r2(c.not_completed_value),
    })),
  };
}

export function shapeUnpaid(rows) {
  const out = { unpaid: [], cod: [] };
  for (const kind of ["unpaid", "cod"]) {
    const mine = (rows || []).filter((r) => r.kind === kind);
    out[kind] = BUCKETS.map((label, i) => {
      const b = mine.filter((r) => n(r.bucket) === i);
      return { label, orders: b.reduce((s, r) => s + n(r.orders), 0), values: b.map((r) => ({ currency: r.currency, orders: n(r.orders), value: r2(r.value) })) };
    });
  }
  return {
    unpaid: out.unpaid, cod: out.cod,
    unpaid_orders: out.unpaid.reduce((s, b) => s + b.orders, 0),
    cod_orders: out.cod.reduce((s, b) => s + b.orders, 0),
  };
}

export function shapeMethods(rows) {
  return (rows || []).map((r) => ({
    method: r.method || "Not set", currency: r.currency, orders: n(r.orders), paid: n(r.paid), cod: n(r.cod), unpaid: n(r.unpaid),
    refunded: n(r.refunded), paid_rate: pct(n(r.paid), n(r.orders)), paid_value: r2(r.paid_value), owed_value: r2(r.owed_value), median_hours: med(r.median_hours),
  }));
}

export function shapeHow(rows) {
  const pick = (online) => {
    const r = (rows || []).find((x) => (x.online === true || x.online === "t") === online);
    return { paid: n(r && r.paid), median_hours: med(r && r.median_hours) };
  };
  return { online: pick(true), staff: pick(false) };
}

export async function buildPaymentReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, toMs, days } = rangeOf(range, nowMs);
  const p = [businessId, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), COUNTED, new Date(nowMs).toISOString()];
  const [tx, cur, unpaid, methods, how] = await Promise.all([
    query(env, TX_TOTAL_SQL, [p[0], p[1], p[2], p[4]]),
    query(env, TX_CUR_SQL, [p[0], p[1], p[2], p[4]]),
    query(env, UNPAID_SQL, [p[0], p[3], p[4]]),
    query(env, METHOD_SQL, p.slice(0, 4)),
    query(env, HOW_SQL, p.slice(0, 4)),
  ]);
  return { from: days[0], to: days[days.length - 1], online: shapeOnline(tx[0], cur), unpaid: shapeUnpaid(unpaid), methods: shapeMethods(methods), how_paid: shapeHow(how) };
}
