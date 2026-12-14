import { query } from "./db.js";
import { HttpError } from "./http.js";
import { RANGES } from "./agentReport.js";
import { planFor } from "./planLimits.js";
import { planHas, featureMessage } from "./planFeatures.js";
import { buildSalesReport } from "./salesReport.js";
import { loadCommerce } from "./orderStore.js";
import { buildChannelReport } from "./channelReport.js";
import { buildAgentReport } from "./agentReport.js";
import { buildHandoffReport } from "./handoffReport.js";
import { buildBotReport } from "./botReport.js";
import { buildWorkloadReport } from "./workloadReport.js";
import { buildInteractionReport } from "./interactionReport.js";
import { buildCampaignReport } from "./campaignReport.js";
import { buildLeadReport } from "./leadReport.js";
import { buildPaymentReport } from "./paymentReport.js";
import { buildAcquisitionReport } from "./acquisitionReport.js";
import { buildAutomationReport } from "./automationReport.js";

// J11: the custom dashboard. Each person (owner or manager) saves which tiles they want, in what order, and one
// date range (7, 30 or 90 Malawi days). A tile is a short summary of a report that already exists: the same
// builder and the same definitions, only 3 to 5 headline numbers. Nothing new is counted here.
// - Layout is per person and per business (dashboard_layouts). No saved layout = the standard dashboard, as before.
// - Counts and money only, no names, phone numbers or message text (the reports hold none of that).
// - One tile = one request, so each report keeps its own subrequest budget on the Workers Free plan.
// - The plan decides which tiles can be added (sales level or advanced level, same as the full reports). A saved
//   tile that the plan later loses stays saved and shows the plan message; nothing is deleted.
// - Money is never added across currencies: the sales tile shows one currency and says when others exist.

export const MAX_TILES = 12;
const n = (v) => Number(v) || 0;
const num = (v) => n(v).toLocaleString("en-GB", { maximumFractionDigits: 2 });
const pc = (v) => (v === null || v === undefined ? "n/a" : `${v}%`);
const orNa = (v, f) => (v === null || v === undefined ? "n/a" : f(v));
const sum = (list, k) => (list || []).reduce((s, x) => s + n(x[k]), 0);

export function dur(sec) {
  if (sec === null || sec === undefined) return "n/a";
  if (sec < 60) return `${Math.round(sec)} s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${String(m % 60).padStart(2, "0")} min` : `${Math.floor(h / 24)} d ${h % 24} h`;
}

const S = (label, value) => ({ label, value: String(value) });

// id, label, group, one line about, the plan level it needs, where the full report is, the builder, and pick(),
// which turns the report into the headline stats. Order here = order in the picker.
export const TILES = [
  { id: "sales", label: "Sales", group: "Sales and money", about: "Orders, revenue, average order and what is still to be paid.", needs: "sales", link: "sales.html",
    // same rule as the Sales report route: with orders switched off the answer is { enabled: false }
    build: async (env, b, d) => {
      const on = await loadCommerce(env, b).catch(() => null);
      return on && on.enabled ? buildSalesReport(env, b, d, "") : { enabled: false };
    },
    pick: (r) => {
      if (!r.enabled) return { stats: [], note: "Orders are switched off for this business." };
      const t = r.totals, money = (v) => `${r.currency} ${num(v)}`;
      return {
        stats: [S("Orders", t.orders), S("Revenue", money(t.revenue)), S("Average order", orNa(t.avgOrder, money)), S("Cancelled", pc(t.cancelledRate)), S("Still to be paid", money(n(t.unpaid.amount) + n(t.cod.amount)))],
        note: (r.currencies || []).length > 1 ? `Money is shown in ${r.currency}. Other currencies are on the Sales page.` : "",
      };
    } },
  { id: "payments", label: "Payments", group: "Sales and money", about: "Online payment links paid and waiting, and orders not paid yet.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildPaymentReport(env, b, d),
    pick: (r) => ({ stats: [S("Paid online", r.online.paid), S("Paid rate", pc(r.online.paid_rate)), S("Waiting", r.online.waiting), S("Unpaid orders now", r.unpaid.unpaid_orders), S("Cash on delivery to collect", r.unpaid.cod_orders)] }) },
  { id: "leads", label: "Lead funnel", group: "Sales and money", about: "Leads and how many placed a first order.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildLeadReport(env, b, d),
    pick: (r) => ({ stats: [S("Leads", r.totals.leads), S("Ordered", r.totals.ordered), S("Order rate", pc(r.totals.order_rate)), S("Median days to first order", orNa(r.totals.median_days, (v) => v))] }) },
  { id: "acquisition", label: "New and returning customers", group: "Customers", about: "New customers, returning buyers and customers who went quiet.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildAcquisitionReport(env, b, d),
    pick: (r) => {
      const b = r.lapsed.buckets || [];
      return { stats: [S("New customers", r.new_customers.customers), S("Of them bought", r.new_customers.bought), S("Buyers", r.buyers.buyers), S("Returning share", pc(r.buyers.returning_share)), S("Lapsed 90 days or more", b.length ? n(b[b.length - 1].customers) : 0)] };
    } },
  { id: "interaction", label: "Customer engagement", group: "Customers", about: "Active customers, new and returning, and opt ins.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildInteractionReport(env, b, d),
    pick: (r) => ({ stats: [S("Active customers", r.customers.active), S("New", r.customers.new), S("Returning", r.customers.returning), S("Opt ins", r.consent.opt_ins), S("Opt outs", r.consent.opt_outs)] }) },
  { id: "channels", label: "Chats by channel", group: "Chats and team", about: "Chats, how many needed a person, leads and appointments.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildChannelReport(env, b, d),
    pick: (r) => ({ stats: [S("Chats", r.totals.chats), S("With a person", pc(r.totals.withPersonPct)), S("Leads", r.totals.leads), S("Appointments", r.totals.appointments)] }) },
  { id: "workload", label: "Workload", group: "Chats and team", about: "Open chats now, chats nobody holds, and messages in and out.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildWorkloadReport(env, b, d),
    pick: (r) => ({ stats: [S("Open chats now", r.backlog.open), S("Not assigned", r.backlog.unassigned), S("Waiting for a person", r.backlog.waiting), S("Messages in", r.totals.in), S("Messages out", r.totals.out)] }) },
  { id: "handoffs", label: "Handoffs to a person", group: "Chats and team", about: "How often the assistant handed over and how fast someone picked up.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildHandoffReport(env, b, d),
    pick: (r) => ({ stats: [S("Handoffs", r.totals.handoffs), S("Waiting now", r.waiting.count), S("Median pickup", dur(r.totals.medianPickupSeconds)), S("Picked up in 5 min", pc(r.totals.within5minPct)), S("Never picked up", r.totals.neverPickedUp)] }) },
  { id: "agents", label: "Team replies", group: "Chats and team", about: "Chats handled, replies sent and the median first reply time.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildAgentReport(env, b, d),
    pick: (r) => ({ stats: [S("Chats handled", r.totals.chatsHandled), S("Replies", r.totals.replies), S("Median first reply", dur(r.totals.first.medianSeconds)), S("First reply in 5 min", pc(r.totals.first.within5minPct))] }) },
  { id: "bot", label: "Assistant", group: "Chats and team", about: "Chats the assistant answered alone, knowledge gaps and AI replies used.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildBotReport(env, b, d),
    pick: (r) => ({ stats: [S("Chats answered", r.chats.answered), S("Answered alone", pc(r.chats.alonePct)), S("Handed over after AI", r.handoffsAfterAi), S("Open knowledge gaps", r.openGaps), S("AI replies this month", r.ai.limit ? `${num(r.ai.used)} of ${num(r.ai.limit)}` : num(r.ai.used))] }) },
  { id: "campaigns", label: "Campaigns", group: "Campaigns and automation", about: "Template messages sent, delivered, read and replied to.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildCampaignReport(env, b, d),
    pick: (r) => ({ stats: [S("Template messages", r.totals.total), S("Delivered", pc(r.totals.delivered_rate)), S("Read", pc(r.totals.read_rate)), S("Replied", pc(r.totals.reply_rate)), S("Failed", r.totals.failed)] }) },
  { id: "automation", label: "Automation", group: "Campaigns and automation", about: "Rule runs, keyword answers and flows completed.", needs: "advanced", link: "team.html",
    build: (env, b, d) => buildAutomationReport(env, b, d),
    pick: (r) => ({ stats: [S("Rule runs", r.rules.runs), S("Done", pc(r.rules.done_rate)), S("Skipped or failed", n(r.rules.skipped) + n(r.rules.failed)), S("Keyword answers", sum(r.keywords, "hits_in_range")), S("Flows completed", sum(r.flows, "completed"))],
      note: r.counting && r.counting.automation === false ? "Daily counts are not switched on yet." : "" }) },
];

const BY_ID = new Map(TILES.map((t) => [t.id, t]));
export const tileById = (id) => BY_ID.get(id) || null;

export function cleanDays(v, fallback = 30) {
  if (v === undefined || v === null || v === "") return fallback;
  const d = Number(v);
  if (!RANGES.includes(d)) throw new HttpError("days must be 7, 30 or 90", 422);
  return d;
}

// The tile ids a person may save: only known ids, each once, in the order given, 1 to MAX_TILES.
export function cleanTiles(input) {
  if (!Array.isArray(input)) throw new HttpError("tiles must be a list", 422);
  const out = [];
  for (const raw of input) {
    const id = String(raw);
    if (!BY_ID.has(id)) throw new HttpError(`Unknown tile: ${id.slice(0, 30)}`, 422);
    if (!out.includes(id)) out.push(id);
  }
  if (!out.length) throw new HttpError("Pick at least one tile", 422);
  if (out.length > MAX_TILES) throw new HttpError(`Pick at most ${MAX_TILES} tiles`, 422);
  return out;
}

export function catalogFor(plan) {
  return TILES.map((t) => ({ id: t.id, label: t.label, group: t.group, about: t.about, link: t.link, available: planHas(plan, t.needs), needs: t.needs }));
}

export async function loadLayout(env, businessId, uid) {
  const rows = await query(env, "select tiles, days, updated_at from dashboard_layouts where business_id = $1::uuid and uid = $2", [businessId, uid]);
  if (!rows.length) return null;
  const raw = rows[0].tiles;
  const list = Array.isArray(raw) ? raw : [];
  // an id that no longer exists in the catalog is skipped, never an error
  return { tiles: list.filter((id) => BY_ID.has(id)), days: RANGES.includes(Number(rows[0].days)) ? Number(rows[0].days) : 30, updatedAt: rows[0].updated_at };
}

export async function saveLayout(env, businessId, uid, tiles, days) {
  const plan = await planFor(env, businessId);
  const before = (await loadLayout(env, businessId, uid))?.tiles || [];
  // Only adding a tile the plan does not have is refused. A tile kept from before stays, so saving works after a downgrade.
  for (const id of tiles) {
    const t = BY_ID.get(id);
    if (!before.includes(id) && !planHas(plan, t.needs)) throw new HttpError(featureMessage(plan, t.needs), 409);
  }
  await query(
    env,
    "insert into dashboard_layouts (business_id, uid, tiles, days) values ($1::uuid, $2, $3::jsonb, $4::int) " +
      "on conflict (business_id, uid) do update set tiles = excluded.tiles, days = excluded.days, updated_at = now()",
    [businessId, uid, JSON.stringify(tiles), days]
  );
}

export async function resetLayout(env, businessId, uid) {
  await query(env, "delete from dashboard_layouts where business_id = $1::uuid and uid = $2", [businessId, uid]);
}

// One tile: { id, label, link, days, stats: [{label, value}], note }
export async function buildTile(env, businessId, id, days) {
  const t = BY_ID.get(id);
  if (!t) throw new HttpError("Unknown tile", 404);
  const out = t.pick(await t.build(env, businessId, days));
  return { id: t.id, label: t.label, link: t.link, days, stats: out.stats, note: out.note || "" };
}
