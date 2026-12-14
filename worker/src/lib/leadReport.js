import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";
import { COUNTED } from "./purchases.js";
import { CHANNEL_LABELS, SOURCE_LABELS } from "./channelReport.js";

// J7: lead funnel, from lead to first order. Counts only, no names, numbers or message text.
// - A LEAD is a customer a scored flow has labelled (hot, warm or cold). It is in the range when it was
//   labelled (lead_at) in the range, Malawi days. Only the latest label of a person is kept, so a person
//   scored again moves to the new date and score. Merged-away profiles are not counted.
// - ORDERED = the customer has a sale created at or after the label. A sale is an order that was placed and not
//   cancelled and not refunded (same as F6 and F9); carts never count. Orders of profiles merged into the lead
//   count too. The FIRST such order is the lead's first order.
// - PAID = that first order has payment status paid (cash on delivery is not paid yet).
// - HAD ORDERED BEFORE = a sale existed before the label. They still count, but are shown apart, because the
//   label did not bring their first purchase.
// - Rates are as of now (a recent lead may still order). "Within 7 or 30 days" only counts leads old enough
//   to have had that long, so a lead from yesterday cannot lower the 30 day rate.
// - Time to first order: median days from the label to the first order (leads that ordered only).
// - First order value is listed per currency and never added across currencies.
// - Score numbers differ between flows (each flow has its own hot threshold), so leads are grouped by the
//   label (hot, warm, cold) and by flow, with the average score shown.
// - Channel and source are where the customer FIRST came from (E4); older customers can be Not known.

const MAX_FLOWS = 20;
const n = (v) => Number(v) || 0;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const round1 = (v) => Math.round(v * 10) / 10;

// $1 business, $2 from, $3 to, $4 counted order statuses, $5 now.
const LEADS =
  "with l as (select cu.id, cu.lead_status as status, cu.lead_score as score, " +
  "coalesce(nullif(trim(cu.lead_flow), ''), 'Not known') as flow, " +
  "coalesce(nullif(cu.first_channel, ''), 'unknown') as channel, coalesce(nullif(cu.first_source, ''), 'unknown') as source, " +
  "cu.lead_at, fo.created_at as first_at, fo.payment_status as first_pay, fo.currency as first_currency, fo.total as first_total, " +
  "exists (select 1 from orders p where p.business_id = cu.business_id and p.status = any($4::text[]) and p.payment_status <> 'refunded' " +
  "and p.created_at < cu.lead_at and (p.customer_id = cu.id or p.customer_id in (select m.id from customers m where m.merged_into = cu.id))) as had_before " +
  "from customers cu left join lateral (select o.created_at, o.payment_status, o.currency, o.total from orders o " +
  "where o.business_id = cu.business_id and o.status = any($4::text[]) and o.payment_status <> 'refunded' and o.created_at >= cu.lead_at " +
  "and (o.customer_id = cu.id or o.customer_id in (select m.id from customers m where m.merged_into = cu.id)) " +
  "order by o.created_at, o.order_no limit 1) fo on true " +
  "where cu.business_id = $1::uuid and cu.merged_into is null and cu.lead_status is not null and cu.lead_at >= $2::timestamptz and cu.lead_at < $3::timestamptz) ";

const AGG =
  "count(*)::int as leads, count(*) filter (where first_at is not null)::int as ordered, " +
  "count(*) filter (where first_pay = 'paid')::int as paid, count(*) filter (where had_before)::int as had_before, " +
  "coalesce(avg(score), 0)::float8 as avg_score, count(score)::int as scored, " +
  "count(*) filter (where lead_at <= $5::timestamptz - interval '7 days')::int as mature_7, " +
  "count(*) filter (where first_at is not null and first_at <= lead_at + interval '7 days' and lead_at <= $5::timestamptz - interval '7 days')::int as within_7, " +
  "count(*) filter (where lead_at <= $5::timestamptz - interval '30 days')::int as mature_30, " +
  "count(*) filter (where first_at is not null and first_at <= lead_at + interval '30 days' and lead_at <= $5::timestamptz - interval '30 days')::int as within_30, " +
  "(percentile_cont(0.5) within group (order by extract(epoch from (first_at - lead_at)) / 86400.0) filter (where first_at is not null))::float8 as median_days";

export const TOTAL_SQL = LEADS + "select " + AGG + " from l";
export const dimSql = (col, order) => LEADS + "select " + col + " as k, " + AGG + " from l group by 1 order by " + order + " limit " + MAX_FLOWS;
export const STATUS_SQL = dimSql("status", "case status when 'hot' then 0 when 'warm' then 1 else 2 end, 1");
export const CHANNEL_SQL = dimSql("channel", "2 desc, 1");
export const SOURCE_SQL = dimSql("source", "2 desc, 1");
export const FLOW_SQL = dimSql("flow", "2 desc, 1");
export const VALUE_SQL = LEADS + "select first_currency as currency, count(*)::int as orders, coalesce(sum(first_total), 0)::float8 as total from l where first_at is not null group by 1 order by 2 desc, 1";

export function shapeLeads(r) {
  const x = r || {};
  const leads = n(x.leads);
  const ordered = n(x.ordered);
  return {
    leads,
    ordered,
    paid: n(x.paid),
    had_before: n(x.had_before),
    order_rate: pct(ordered, leads),
    paid_rate: pct(n(x.paid), leads),
    avg_score: n(x.scored) ? round1(n(x.avg_score)) : null,
    within_7: { ordered: n(x.within_7), of: n(x.mature_7), rate: pct(n(x.within_7), n(x.mature_7)) },
    within_30: { ordered: n(x.within_30), of: n(x.mature_30), rate: pct(n(x.within_30), n(x.mature_30)) },
    median_days: x.median_days === null || x.median_days === undefined ? null : round1(n(x.median_days)),
  };
}

const keyed = (rows, label) => (rows || []).map((r) => ({ key: r.k, label: label(r.k), ...shapeLeads(r) }));
const channelLabel = (k) => (k === "unknown" ? "Not known" : CHANNEL_LABELS[k] || String(k));
const sourceLabel = (k) => SOURCE_LABELS[k] || (k === "unknown" ? "Not known" : String(k));
const statusLabel = (k) => ({ hot: "Hot", warm: "Warm", cold: "Cold" }[k] || String(k));

export async function buildLeadReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, toMs, days } = rangeOf(range, nowMs);
  const p = [businessId, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), COUNTED, new Date(nowMs).toISOString()];
  const [total, status, channel, source, flow, value] = await Promise.all([
    query(env, TOTAL_SQL, p),
    query(env, STATUS_SQL, p),
    query(env, CHANNEL_SQL, p),
    query(env, SOURCE_SQL, p),
    query(env, FLOW_SQL, p),
    query(env, VALUE_SQL, p.slice(0, 4)),
  ]);
  return {
    from: days[0],
    to: days[days.length - 1],
    totals: shapeLeads(total[0]),
    by_status: keyed(status, statusLabel),
    by_channel: keyed(channel, channelLabel),
    by_source: keyed(source, sourceLabel),
    by_flow: keyed(flow, (k) => k),
    first_order_value: (value || []).map((r) => ({ currency: r.currency, orders: n(r.orders), total: Math.round(n(r.total) * 100) / 100 })),
  };
}
