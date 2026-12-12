import { assertFeature } from "../lib/planFeatures.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireBusiness } from "../middleware/requireBusiness.js";
import { query } from "../lib/db.js";
import { json, HttpError } from "../lib/http.js";
import { parseRules, matchesRules, parseJson } from "../lib/segmentMatch.js";
import { purchaseStatsMap } from "../lib/purchases.js";

const RANGES = [7, 30, 90];
const TZ = "Africa/Blantyre";
const MAX_CONTACTS = 5000;
const MAX_SENDS = 10000;

function daysOf(request) {
  const raw = new URL(request.url).searchParams.get("days");
  const days = raw === null || raw === "" ? 30 : Number(raw);
  if (!RANGES.includes(days)) throw new HttpError("days must be 7, 30 or 90", 422);
  return days;
}

function pct(n, d) {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

function tagsOf(v) {
  const t = parseJson(v, []);
  return Array.isArray(t) ? t.map(String) : [];
}

function iso(v) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function blank() {
  return { contacts: 0, contactsReplied: 0, contactsRead: 0, sends: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0 };
}

function add(acc, c) {
  acc.contacts += 1;
  if (c.replied > 0) acc.contactsReplied += 1;
  if (c.read > 0) acc.contactsRead += 1;
  acc.sends += c.total;
  acc.sent += c.sent;
  acc.delivered += c.delivered;
  acc.read += c.read;
  acc.replied += c.replied;
  acc.failed += c.failed;
}

function rates(a) {
  return {
    ...a,
    deliveredRate: pct(a.delivered, a.sent),
    readRate: pct(a.read, a.delivered),
    replyRate: pct(a.replied, a.sent),
    // Share of messaged contacts who replied at least once.
    responseRate: pct(a.contactsReplied, a.contacts),
  };
}

// GET /api/reports/engagement?days=7|30|90   (read-only)
// One row per contact who was sent something in the range (templates and
// free-form messages), plus roll-ups per saved segment and per tag. Counts use
// the same definitions as Analytics. business_id comes from the auth user only.
export async function engagementReport(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  await assertFeature(env, businessId, "advanced");
  const days = daysOf(request);

  const [rows, everyone, segRows] = await Promise.all([
    query(
      env,
      `select c.id::text as id, c.name, c.whatsapp_number, c.tags, c.custom_fields, c.opt_in_status,
        count(s.id) as total,
        count(s.id) filter (where s.wamid is not null) as sent,
        count(s.id) filter (where s.delivered_at is not null or s.read_at is not null) as delivered,
        count(s.id) filter (where s.read_at is not null) as read_n,
        count(s.id) filter (where s.replied_at is not null) as replied,
        count(s.id) filter (where s.status = 'failed') as failed,
        max(s.created_at) as last_sent_at, max(s.read_at) as last_read_at, max(s.replied_at) as last_replied_at
       from customers c
       join template_sends s on s.customer_id::text = c.id::text and s.business_id::text = c.business_id::text
       where c.business_id::text = $1 and s.created_at >= now() - ($2::int * interval '1 day')
       group by c.id order by max(s.created_at) desc limit ${MAX_CONTACTS}`,
      [businessId, days]
    ),
    query(env, `select id::text as id, tags, custom_fields, opt_in_status from customers where business_id::text = $1 and whatsapp_number is not null limit ${MAX_CONTACTS}`, [businessId]),
    query(env, "select id, name, rules from segments where business_id = $1 order by created_at desc limit 50", [businessId]),
  ]);

  const contacts = rows.map((r) => ({
    id: r.id,
    name: r.name || null,
    number: r.whatsapp_number,
    tags: tagsOf(r.tags),
    customFields: parseJson(r.custom_fields, {}),
    optIn: r.opt_in_status || "unknown",
    total: Number(r.total) || 0,
    sent: Number(r.sent) || 0,
    delivered: Number(r.delivered) || 0,
    read: Number(r.read_n) || 0,
    replied: Number(r.replied) || 0,
    failed: Number(r.failed) || 0,
    lastSentAt: iso(r.last_sent_at),
    lastReadAt: iso(r.last_read_at),
    lastRepliedAt: iso(r.last_replied_at),
  }));

  const totals = blank();
  for (const c of contacts) add(totals, c);

  // F6: purchase numbers, only read when a saved segment uses a purchase rule. Without them (orders off
  // or not set up) everyone counts as having no orders.
  const parsed = segRows.map((s) => ({ s, rules: parseRules(s.rules) }));
  const stats = parsed.some((x) => x.rules.purchase) ? await purchaseStatsMap(env, businessId).catch(() => new Map()) : new Map();
  const segments = parsed.map(({ s, rules }) => {
    const acc = blank();
    for (const c of contacts) if (matchesRules(c.tags, c.customFields, rules, stats.get(String(c.id)))) add(acc, c);
    const members = everyone.filter((p) => p.opt_in_status === "opted_in" && matchesRules(tagsOf(p.tags), p.custom_fields, rules, stats.get(String(p.id)))).length;
    return { id: s.id, name: s.name, members, ...rates(acc) };
  });

  const tagMap = new Map();
  for (const c of contacts) {
    for (const t of c.tags) {
      if (!tagMap.has(t)) tagMap.set(t, blank());
      add(tagMap.get(t), c);
    }
  }
  const tags = [...tagMap.entries()]
    .map(([tag, acc]) => ({ tag, ...rates(acc) }))
    .sort((a, b) => b.sends - a.sends || a.tag.localeCompare(b.tag))
    .slice(0, 100);

  return json({ days, timezone: TZ, totals: rates(totals), contacts, segments, tags, truncated: rows.length >= MAX_CONTACTS });
}

// GET /api/reports/sends?days=7|30|90   (read-only)
// Every send in the range, one row each, for the delivery report export.
export async function sendsReport(request, env) {
  const { uid } = await requireAuth(request, env);
  const businessId = await requireBusiness(env, uid);
  const days = daysOf(request);
  const rows = await query(
    env,
    `select s.template_name, s.status, s.delivery_status, s.error, s.created_at, s.sent_at, s.delivered_at, s.read_at, s.replied_at,
            s.billable, s.pricing_category, c.name, c.whatsapp_number
     from template_sends s
     left join customers c on c.id::text = s.customer_id::text and c.business_id::text = s.business_id::text
     where s.business_id::text = $1 and s.created_at >= now() - ($2::int * interval '1 day')
     order by s.created_at desc limit ${MAX_SENDS}`,
    [businessId, days]
  );
  return json({
    days,
    timezone: TZ,
    truncated: rows.length >= MAX_SENDS,
    sends: rows.map((r) => ({
      template: r.template_name,
      name: r.name || null,
      number: r.whatsapp_number || null,
      status: r.status || null,
      deliveryStatus: r.delivery_status || null,
      error: r.error || null,
      createdAt: iso(r.created_at),
      sentAt: iso(r.sent_at),
      deliveredAt: iso(r.delivered_at),
      readAt: iso(r.read_at),
      repliedAt: iso(r.replied_at),
      billable: typeof r.billable === "boolean" ? r.billable : null,
      pricing: r.pricing_category || null,
    })),
  });
}
