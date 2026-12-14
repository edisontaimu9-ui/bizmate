import { query } from "./db.js";
import { rangeOf, TZ } from "./agentReport.js";
import { COUNTED } from "./purchases.js";
import { CHANNEL_LABELS, SOURCE_LABELS } from "./channelReport.js";

// J9: acquisition and retention. Counts and money only, no names, numbers or message text.
// - NEW CUSTOMER: a customer profile first seen (first_seen_at) in the range, Malawi days. Contacts you imported
//   or added by hand are first seen the day you added them, so a big import shows as a spike of new customers.
//   Merged-away profiles are never counted. By period: each day for 7 days, blocks of 7 days for 30 and 90
//   (the last block can be shorter). By first channel and first source (E4; older customers can be Not known).
//   "Bought so far" = the new customer has at least one sale (any time up to now).
// - SALE: an order placed, not cancelled, not refunded, carts never (same as F6, F9). A sale belongs to the
//   customer it was made for; a sale on a profile that was merged into another counts for the one that survived.
//   Orders with no customer are left out of everything on this page.
// - BUYERS in the range: customers with a sale in the range. NEW buyer = the first sale they ever made is in the
//   range. RETURNING buyer = they had a sale before the range. Orders and revenue per group, money per
//   currency, never added across currencies.
// - LAPSED (right now, not the range): customers with at least one sale, by days since their last sale: under 30
//   days = active, 30 to 59 = cooling, 60 to 89 = lapsing, 90 or more = lapsed. "Repeat" = 2 or more sales ever.
// - COHORTS (not the range): the last 6 calendar months (Malawi). A cohort is the customers whose FIRST sale was
//   in that month. M+1, M+2, M+3 = customers of the cohort with a sale in the 1st, 2nd, 3rd month after, shown
//   only when that month has fully passed, so the current month is never counted as lost.

const MAX_LABELS = 20;
const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

// Sales per customer. Parameters: $1 business, $2 counted statuses.
const S =
  "with s as (select coalesce(c.merged_into, c.id) as cid, o.created_at, o.total, o.currency from orders o " +
  "join customers c on c.id = o.customer_id and c.business_id = o.business_id where o.business_id = $1::uuid " +
  "and o.status = any($2::text[]) and o.payment_status <> 'refunded') ";

// $1 business, $2 counted, $3 from, $4 to
export const NEW_SQL =
  S + ", n as (select cu.id, to_char(cu.first_seen_at at time zone '" + TZ + "', 'YYYY-MM-DD') as d, " +
  "coalesce(nullif(cu.first_channel, ''), 'unknown') as ch, coalesce(nullif(cu.first_source, ''), 'unknown') as src, " +
  "exists (select 1 from s where s.cid = cu.id) as bought from customers cu where cu.business_id = $1::uuid and cu.merged_into is null " +
  "and cu.first_seen_at >= $3::timestamptz and cu.first_seen_at < $4::timestamptz) " +
  "select v.kind, v.k, count(*)::int as customers, count(*) filter (where n.bought)::int as bought " +
  "from n cross join lateral (values ('day', n.d), ('channel', n.ch), ('source', n.src)) as v(kind, k) group by 1, 2 order by 1, 3 desc, 2";

export const BUYERS_SQL =
  S + ", per as (select cid, min(created_at) as first_at, count(*) filter (where created_at >= $3::timestamptz and created_at < $4::timestamptz)::int as n_in from s group by cid) " +
  "select (first_at >= $3::timestamptz) as is_new, count(*)::int as buyers, coalesce(sum(n_in), 0)::int as orders, " +
  "count(*) filter (where n_in >= 2)::int as repeat_in from per where n_in > 0 group by 1";

export const REVENUE_SQL =
  S + ", per as (select cid, min(created_at) as first_at from s group by cid) " +
  "select (per.first_at >= $3::timestamptz) as is_new, s.currency, count(*)::int as orders, coalesce(sum(s.total), 0)::float8 as revenue " +
  "from s join per on per.cid = s.cid where s.created_at >= $3::timestamptz and s.created_at < $4::timestamptz group by 1, 2 order by 1, 3 desc, 2";

// $1 business, $2 counted, $3 now
export const LAPSED_SQL =
  S + ", per as (select cid, max(created_at) as last_at, count(*)::int as total from s group by cid) " +
  "select case when $3::timestamptz - last_at < interval '30 days' then 0 when $3::timestamptz - last_at < interval '60 days' then 1 " +
  "when $3::timestamptz - last_at < interval '90 days' then 2 else 3 end as bucket, count(*)::int as customers, " +
  "count(*) filter (where total >= 2)::int as repeat from per group by 1 order by 1";

export const COHORT_SQL =
  S + ", p as (select cid, date_trunc('month', created_at at time zone '" + TZ + "') as m from s), f as (select cid, min(m) as fm from p group by cid) " +
  "select to_char(f.fm, 'YYYY-MM') as cohort, count(distinct f.cid)::int as size, " +
  "count(distinct p.cid) filter (where p.m = f.fm + interval '1 month')::int as m1, " +
  "count(distinct p.cid) filter (where p.m = f.fm + interval '2 months')::int as m2, " +
  "count(distinct p.cid) filter (where p.m = f.fm + interval '3 months')::int as m3 " +
  "from f join p on p.cid = f.cid where f.fm >= date_trunc('month', $3::timestamptz at time zone '" + TZ + "') - interval '5 months' " +
  "group by f.fm order by f.fm";

export const LAPSED_LABELS = ["Active (under 30 days)", "Cooling (30 to 59 days)", "Lapsing (60 to 89 days)", "Lapsed (90 days or more)"];
const channelLabel = (k) => (k === "unknown" ? "Not known" : CHANNEL_LABELS[k] || String(k));
const sourceLabel = (k) => SOURCE_LABELS[k] || (k === "unknown" ? "Not known" : String(k));

// Days of the range -> periods: one per day for 7 days, blocks of 7 days otherwise.
export function periodsOf(dayList, byDay) {
  const size = dayList.length <= 7 ? 1 : 7;
  const out = [];
  for (let i = 0; i < dayList.length; i += size) {
    const part = dayList.slice(i, i + size);
    let customers = 0, bought = 0;
    for (const d of part) {
      const r = byDay.get(d);
      if (r) { customers += r.customers; bought += r.bought; }
    }
    out.push({ label: part.length === 1 ? part[0] : `${part[0]} to ${part[part.length - 1]}`, customers, bought });
  }
  return out;
}

export function shapeNew(rows, dayList) {
  const pick = (kind) => (rows || []).filter((r) => r.kind === kind);
  const byDay = new Map(pick("day").map((r) => [r.k, { customers: n(r.customers), bought: n(r.bought) }]));
  const group = (kind, label) =>
    pick(kind).slice(0, MAX_LABELS).map((r) => ({ key: r.k, label: label(r.k), customers: n(r.customers), bought: n(r.bought), bought_rate: pct(n(r.bought), n(r.customers)) }));
  const total = [...byDay.values()].reduce((a, r) => ({ customers: a.customers + r.customers, bought: a.bought + r.bought }), { customers: 0, bought: 0 });
  return { ...total, bought_rate: pct(total.bought, total.customers), by_period: periodsOf(dayList, byDay), by_channel: group("channel", channelLabel), by_source: group("source", sourceLabel) };
}

export function shapeBuyers(buyers, revenue) {
  const side = (isNew) => {
    const b = (buyers || []).find((r) => (r.is_new === true || r.is_new === "t") === isNew) || {};
    return {
      buyers: n(b.buyers), orders: n(b.orders), repeat_in_range: n(b.repeat_in),
      revenue: (revenue || []).filter((r) => (r.is_new === true || r.is_new === "t") === isNew).map((r) => ({ currency: r.currency, orders: n(r.orders), revenue: r2(r.revenue) })),
    };
  };
  const nw = side(true), rt = side(false);
  const all = nw.buyers + rt.buyers;
  return { new: nw, returning: rt, buyers: all, returning_share: pct(rt.buyers, all) };
}

export function shapeLapsed(rows) {
  const list = LAPSED_LABELS.map((label, i) => {
    const r = (rows || []).find((x) => n(x.bucket) === i) || {};
    return { label, customers: n(r.customers), repeat: n(r.repeat) };
  });
  const total = list.reduce((s, b) => s + b.customers, 0);
  return { total, buckets: list.map((b) => ({ ...b, share: pct(b.customers, total) })) };
}

// nowMs -> the current Malawi month as a number of months, so "has month X fully passed" is a plain comparison.
const monthIndex = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
export function shapeCohorts(rows, nowMs) {
  const cur = monthIndex(new Date(nowMs + 2 * 3600000).toISOString().slice(0, 7));
  return (rows || []).map((r) => {
    const base = monthIndex(r.cohort);
    const size = n(r.size);
    const cell = (k, v) => (base + k < cur ? { customers: n(v), rate: pct(n(v), size) } : null);
    return { cohort: r.cohort, size, m1: cell(1, r.m1), m2: cell(2, r.m2), m3: cell(3, r.m3) };
  });
}

export async function buildAcquisitionReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, toMs, days } = rangeOf(range, nowMs);
  const from = new Date(fromMs).toISOString(), to = new Date(toMs).toISOString(), now = new Date(nowMs).toISOString();
  const [fresh, buyers, revenue, lapsed, cohorts] = await Promise.all([
    query(env, NEW_SQL, [businessId, COUNTED, from, to]),
    query(env, BUYERS_SQL, [businessId, COUNTED, from, to]),
    query(env, REVENUE_SQL, [businessId, COUNTED, from, to]),
    query(env, LAPSED_SQL, [businessId, COUNTED, now]),
    query(env, COHORT_SQL, [businessId, COUNTED, now]),
  ]);
  return {
    from: days[0],
    to: days[days.length - 1],
    new_customers: shapeNew(fresh, days),
    buyers: shapeBuyers(buyers, revenue),
    lapsed: shapeLapsed(lapsed),
    cohorts: shapeCohorts(cohorts, nowMs),
  };
}
