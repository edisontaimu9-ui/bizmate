import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";
import { COUNTED } from "./purchases.js";
import { SOURCE_LABELS } from "./channelReport.js";

// K1: campaign attribution. Counts and money only, no names, numbers or message text.
// - NEW CUSTOMER: a customer profile first seen (first_seen_at) in the range, Malawi days. Merged-away profiles are
//   never counted. Contacts you import or add by hand are first seen the day you add them, so a big import shows up
//   under Not known or Direct. Same definition as J9.
// - CAMPAIGN KEY: taken from where the customer FIRST came from (E4, never overwritten), nothing new is stored:
//     ad       the ad id Meta sent (source_id). With no ad id, the ad headline. With neither, "Ad with no id or headline".
//     website  utm_campaign together with utm_source and utm_medium (lower case, so Spring and spring are one).
//              Only a source or medium: "No campaign" with that source and medium. No tags at all: "Website, no campaign tag".
//     Telegram the start link code (t.me/<bot>?start=<code>).
//     direct   the customer wrote by themselves (one line). Customers from before E4 are Not known (one line).
// - CHATS: chats these new customers started in the range (their own profile).
// - LEADS: new customers a scored flow has labelled hot, warm or cold (J7, latest label only). Hot is shown apart.
// - FIRST ORDER: the first sale the customer ever made, up to now (J9). SALE = placed, not cancelled, not refunded,
//   carts never (F6, F9); a sale on a profile merged into the customer counts for the one that survived. Money is
//   listed per currency and never added across currencies. A customer who has not ordered yet adds nothing.
// - TOP PAGE: the most common landing page of the group (website: landing page, else the page; ad: the ad link), without
//   the query string or fragment.
// - At most 50 campaigns are listed, largest first; the totals always cover everyone in the range.

export const MAX_CAMPAIGNS = 50;
const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(n(v) * 100) / 100;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

// Parameters: $1 business, $2 counted statuses, $3 from, $4 to.
const SALES =
  "s as (select o.id, coalesce(c.merged_into, c.id) as cid, o.created_at, o.total, o.currency from orders o " +
  "join customers c on c.id = o.customer_id and c.business_id = o.business_id where o.business_id = $1::uuid " +
  "and o.status = any($2::text[]) and o.payment_status <> 'refunded')";

const UTM = (f) => "nullif(lower(trim(c.d#>>'{utm," + f + "}')), '')";

const NEW_CUSTOMERS =
  "c as (select cu.id, coalesce(nullif(cu.first_source, ''), 'unknown') as src, cu.first_source_details as d, cu.lead_status " +
  "from customers cu where cu.business_id = $1::uuid and cu.merged_into is null " +
  "and cu.first_seen_at >= $3::timestamptz and cu.first_seen_at < $4::timestamptz)";

const KEYED =
  "k as (select c.id, c.src, c.d, c.lead_status, " +
  "case c.src " +
  "when 'whatsapp_ad' then case when nullif(c.d->>'source_id', '') is not null then 'id' when nullif(c.d->>'headline', '') is not null then 'headline' else 'unnamed' end " +
  "when 'website' then case when " + UTM("campaign") + " is not null then 'campaign' when " + UTM("source") + " is not null or " + UTM("medium") + " is not null then 'tag' else 'none' end " +
  "when 'telegram_link' then case when nullif(c.d->>'payload', '') is not null then 'code' else 'none' end " +
  "else 'none' end as kind, " +
  "case c.src when 'whatsapp_ad' then left(coalesce(nullif(c.d->>'source_id', ''), nullif(c.d->>'headline', ''), ''), 100) " +
  "when 'website' then coalesce(" + UTM("campaign") + ", '') when 'telegram_link' then coalesce(nullif(c.d->>'payload', ''), '') else '' end as name, " +
  "case c.src when 'website' then coalesce(" + UTM("source") + ", '') else '' end as us, " +
  "case c.src when 'website' then coalesce(" + UTM("medium") + ", '') else '' end as um from c)";

const CHATS =
  "v as (select customer_id, count(*)::int as n from conversations where business_id = $1::uuid " +
  "and created_at >= $3::timestamptz and created_at < $4::timestamptz group by 1)";

const GROUPS =
  "g as (select k.src, k.kind, k.name, k.us, k.um, count(*)::int as customers, " +
  "count(*) filter (where k.lead_status is not null)::int as leads, count(*) filter (where k.lead_status = 'hot')::int as hot, " +
  "count(*) filter (where exists (select 1 from s where s.cid = k.id))::int as ordered, coalesce(sum(v.n), 0)::int as chats, " +
  "left(max(k.d->>'headline'), 100) as headline " +
  "from k left join v on v.customer_id = k.id group by 1, 2, 3, 4, 5 order by 6 desc, 1, 2, 3, 4, 5 limit " + (MAX_CAMPAIGNS + 1) + ")";

const FIRST_SALE = "f as (select distinct on (s.cid) s.cid, s.currency, s.total from s order by s.cid, s.created_at, s.id)";
const SAME_GROUP = "(g.src, g.kind, g.name, g.us, g.um) = (k.src, k.kind, k.name, k.us, k.um)";
const WITH = (...parts) => "with " + parts.join(", ") + " ";

export const GROUPS_SQL = WITH(SALES, NEW_CUSTOMERS, KEYED, CHATS, GROUPS) + "select * from g order by customers desc, src, kind, name, us, um";

export const MONEY_SQL =
  WITH(SALES, NEW_CUSTOMERS, KEYED, CHATS, GROUPS, FIRST_SALE) +
  "select k.src, k.kind, k.name, k.us, k.um, f.currency, count(*)::int as orders, coalesce(sum(f.total), 0)::float8 as total " +
  "from k join f on f.cid = k.id join g on " + SAME_GROUP + " group by 1, 2, 3, 4, 5, 6 order by 1, 2, 3, 4, 5, 7 desc, 6";

const PAGE_RAW =
  "case k.src when 'website' then coalesce(nullif(k.d->>'landing', ''), nullif(k.d->>'page', '')) when 'whatsapp_ad' then nullif(k.d->>'source_url', '') end";
export const PAGE_SQL =
  WITH(SALES, NEW_CUSTOMERS, KEYED, CHATS, GROUPS) +
  ", lp as (select k.src, k.kind, k.name, k.us, k.um, left(regexp_replace(split_part(split_part(" + PAGE_RAW + ", '#', 1), '?', 1), '^https?://', ''), 80) as p " +
  "from k join g on " + SAME_GROUP + " where " + PAGE_RAW + " is not null), " +
  "l as (select src, kind, name, us, um, p, count(*)::int as n from lp where p <> '' group by 1, 2, 3, 4, 5, 6) " +
  "select distinct on (src, kind, name, us, um) src, kind, name, us, um, p, n from l order by src, kind, name, us, um, n desc, p";

export const TOTAL_SQL =
  WITH(SALES, NEW_CUSTOMERS, KEYED, CHATS) +
  "select count(*)::int as customers, count(*) filter (where k.lead_status is not null)::int as leads, " +
  "count(*) filter (where k.lead_status = 'hot')::int as hot, count(*) filter (where exists (select 1 from s where s.cid = k.id))::int as ordered, " +
  "coalesce(sum(v.n), 0)::int as chats from k left join v on v.customer_id = k.id";

export const TOTAL_MONEY_SQL =
  WITH(SALES, NEW_CUSTOMERS, KEYED, FIRST_SALE) +
  "select f.currency, count(*)::int as orders, coalesce(sum(f.total), 0)::float8 as total from k join f on f.cid = k.id group by 1 order by 2 desc, 1";

const keyOf = (r) => [r.src, r.kind, r.name, r.us, r.um].join("\u0001");
const tags = (us, um) => [us, um].filter(Boolean).join(" / ");

// How a group is named on screen and in the CSV.
export function labelOf(r) {
  const src = r.src;
  if (src === "whatsapp_ad") {
    if (r.kind === "id") return r.headline ? `Ad ${r.name} \u00b7 ${r.headline}` : `Ad ${r.name}`;
    if (r.kind === "headline") return `Ad \u201c${r.name}\u201d`;
    return "Ad with no id or headline";
  }
  if (src === "website") {
    const t = tags(r.us, r.um);
    if (r.kind === "campaign") return t ? `${r.name} \u00b7 ${t}` : r.name;
    if (r.kind === "tag") return `No campaign \u00b7 ${t}`;
    return "Website, no campaign tag";
  }
  if (src === "telegram_link") return r.kind === "code" ? `Link code ${r.name}` : "Telegram, no link code";
  if (src === "direct") return "Direct (wrote by themselves)";
  return "Not known (before source tracking)";
}

export function shapeCampaigns(groups, money, pages) {
  const moneyBy = new Map();
  for (const m of money || []) {
    const k = keyOf(m);
    if (!moneyBy.has(k)) moneyBy.set(k, []);
    moneyBy.get(k).push({ currency: m.currency, orders: n(m.orders), total: r2(m.total) });
  }
  const pageBy = new Map((pages || []).map((p) => [keyOf(p), { page: p.p, customers: n(p.n) }]));
  const rows = (groups || []).slice(0, MAX_CAMPAIGNS).map((g) => {
    const customers = n(g.customers);
    const ordered = n(g.ordered);
    const top = pageBy.get(keyOf(g));
    return {
      type: g.src,
      type_label: SOURCE_LABELS[g.src] || String(g.src),
      label: labelOf(g),
      ad_id: g.src === "whatsapp_ad" && g.kind === "id" ? g.name : null,
      ad_headline: g.src === "whatsapp_ad" ? (g.kind === "id" ? g.headline || null : g.kind === "headline" ? g.name : null) : null,
      campaign: g.src === "website" && g.kind === "campaign" ? g.name : null,
      utm_source: g.src === "website" && g.us ? g.us : null,
      utm_medium: g.src === "website" && g.um ? g.um : null,
      link_code: g.src === "telegram_link" && g.kind === "code" ? g.name : null,
      customers,
      chats: n(g.chats),
      leads: n(g.leads),
      hot: n(g.hot),
      lead_rate: pct(n(g.leads), customers),
      ordered,
      order_rate: pct(ordered, customers),
      first_order_money: moneyBy.get(keyOf(g)) || [],
      top_page: top ? top.page : null,
      top_page_customers: top ? top.customers : 0,
    };
  });
  return { rows, more: (groups || []).length > MAX_CAMPAIGNS };
}

export function shapeTotals(t, money) {
  const x = t || {};
  const customers = n(x.customers);
  return {
    customers,
    chats: n(x.chats),
    leads: n(x.leads),
    hot: n(x.hot),
    lead_rate: pct(n(x.leads), customers),
    ordered: n(x.ordered),
    order_rate: pct(n(x.ordered), customers),
    first_order_money: (money || []).map((r) => ({ currency: r.currency, orders: n(r.orders), total: r2(r.total) })),
  };
}

export async function buildAttributionReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, toMs, days } = rangeOf(range, nowMs);
  const p = [businessId, COUNTED, new Date(fromMs).toISOString(), new Date(toMs).toISOString()];
  const [groups, money, pages, total, totalMoney] = await Promise.all([
    query(env, GROUPS_SQL, p),
    query(env, MONEY_SQL, p),
    query(env, PAGE_SQL, p),
    query(env, TOTAL_SQL, p),
    query(env, TOTAL_MONEY_SQL, p),
  ]);
  const list = shapeCampaigns(groups, money, pages);
  return {
    from: days[0],
    to: days[days.length - 1],
    totals: shapeTotals(total[0], totalMoney),
    campaigns: list.rows,
    more_campaigns: list.more,
    max_campaigns: MAX_CAMPAIGNS,
  };
}
