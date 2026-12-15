import { query } from "./db.js";
import { rangeOf } from "./agentReport.js";

// J10: automation performance. Counts only, no customer names, numbers or message text.
// - AUTOMATION RULES (I9): per rule, in the range, how many runs ended Done, No change (nothing to change, for
//   example the tag was already there), Skipped (a rule of the rule said no: window, consent, daily limit, someone
//   else got the chat) or Failed (the send or the rule did not work), with the most common reasons. For rules that
//   send, Done = a message was handed to WhatsApp, not that it was delivered. Counts are kept per Malawi day from the
//   day J10 is deployed (the run log itself keeps only the newest 200 per business, so it cannot be used). Runs from
//   before that day only show in each rule's lifetime run count. A deleted rule takes its counts with it.
// - KEYWORD RULES: how often each keyword rule answered, in the range (kept per day from the day J10 is deployed)
//   and in total (the old lifetime counter).
// - FLOWS: of the chats that STARTED a flow in the range (as of now): completed, cancelled, in progress (last
//   answer under 24 hours ago) and stalled (open, last answer over 24 hours ago). Completion rate = completed /
//   (completed + cancelled + stalled), so a flow still in progress is left out. Median minutes from start to
//   the last answer for the completed ones.
// - Days are Malawi days.

const MAX_RULES = 20;
const MAX_KEYWORDS = 50;
const MAX_FLOWS = 30;
const n = (v) => Number(v) || 0;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const r1 = (v) => Math.round(n(v) * 10) / 10;

export const RULES_SQL =
  "select id, event, action, value, field_key, enabled, runs, last_run_at from automation_rules where business_id = $1::uuid order by created_at, id limit " + MAX_RULES;
export const DAILY_SQL =
  "select rule_id, outcome, reason, sum(n)::int as n from automation_daily where business_id = $1::uuid and day >= $2::date and day <= $3::date group by 1, 2, 3";
export const DAILY_SINCE_SQL = "select to_char(min(day), 'YYYY-MM-DD') as since from automation_daily where business_id = $1::uuid";
export const KEYWORD_SQL =
  "select r.id, r.keywords, r.match_type, r.handoff, r.enabled, r.hits, coalesce(sum(h.n) filter (where h.day >= $2::date and h.day <= $3::date), 0)::int as hits_in " +
  "from keyword_rules r left join keyword_hits_daily h on h.rule_id = r.id where r.business_id = $1::uuid group by r.id order by hits_in desc, r.hits desc, r.created_at, r.id limit " + MAX_KEYWORDS;
export const KEYWORD_SINCE_SQL = "select to_char(min(day), 'YYYY-MM-DD') as since from keyword_hits_daily where business_id = $1::uuid";
// $1 business, $2 from, $3 to, $4 now
export const FLOW_SQL =
  "select f.id, f.name, f.enabled, f.completions, " +
  "count(s.id) filter (where s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz)::int as started, " +
  "count(s.id) filter (where s.status = 'completed' and s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz)::int as completed, " +
  "count(s.id) filter (where s.status = 'cancelled' and s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz)::int as cancelled, " +
  "count(s.id) filter (where s.status = 'active' and s.updated_at > $4::timestamptz - interval '24 hours' and s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz)::int as in_progress, " +
  "count(s.id) filter (where s.status = 'active' and s.updated_at <= $4::timestamptz - interval '24 hours' and s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz)::int as stalled, " +
  "(percentile_cont(0.5) within group (order by extract(epoch from (s.updated_at - s.created_at)) / 60.0) filter (where s.status = 'completed' and s.created_at >= $2::timestamptz and s.created_at < $3::timestamptz))::float8 as median_minutes " +
  "from flows f left join flow_sessions s on s.flow_id = f.id and s.business_id = f.business_id where f.business_id = $1::uuid group by f.id order by started desc, f.created_at, f.id limit " + MAX_FLOWS;

const EVENT_LABELS = {
  "customer.created": "A new customer appears", "message.received": "A message arrives", "handoff.requested": "A chat goes to a person",
  "lead.captured": "A lead is captured", "order.created": "An order is placed", "order.status_changed": "An order changes status", "order.paid": "An order is paid",
};
const ACTION_LABELS = {
  add_tag: "Add tag", remove_tag: "Remove tag", set_field: "Set field", assign: "Assign the chat", send_text: "Send a text message",
  send_template: "Send a template", call_webhook: "Call a webhook", start_flow: "Start a flow",
};
export const eventLabel = (e) => EVENT_LABELS[e] || String(e || "");
export const actionLabel = (a) => ACTION_LABELS[a] || String(a || "");
// What the rule does, without ids or message text: tags, field names and template names only.
export function ruleWhat(r) {
  if (r.action === "add_tag" || r.action === "remove_tag") return `${actionLabel(r.action)}: ${String(r.value).slice(0, 40)}`;
  if (r.action === "set_field") return `${actionLabel(r.action)}: ${String(r.field_key).slice(0, 40)}`;
  if (r.action === "send_template") return `${actionLabel(r.action)}: ${String(r.value).slice(0, 40)}`;
  return actionLabel(r.action);
}

export function shapeRules(rules, daily) {
  return (rules || []).map((r) => {
    const mine = (daily || []).filter((d) => d.rule_id === r.id);
    const sum = (o) => mine.filter((d) => d.outcome === o).reduce((s, d) => s + n(d.n), 0);
    const reasons = new Map();
    for (const d of mine) if (d.reason) reasons.set(`${d.outcome}|${d.reason}`, (reasons.get(`${d.outcome}|${d.reason}`) || 0) + n(d.n));
    const top = [...reasons.entries()].map(([k, c]) => ({ outcome: k.split("|")[0], reason: k.slice(k.indexOf("|") + 1), n: c })).sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason)).slice(0, 3);
    const done = sum("done"), noChange = sum("no_change"), skipped = sum("skipped"), failed = sum("failed");
    const runs = done + noChange + skipped + failed;
    return {
      id: r.id, event: eventLabel(r.event), what: ruleWhat(r), enabled: r.enabled !== false, lifetime_runs: n(r.runs),
      last_run_at: r.last_run_at ? new Date(r.last_run_at).toISOString() : null,
      runs, done, no_change: noChange, skipped, failed, done_rate: pct(done, runs), top_reasons: top,
    };
  });
}

export function shapeKeywords(rows) {
  return (rows || []).map((r) => ({
    keywords: (Array.isArray(r.keywords) ? r.keywords : String(r.keywords || "").replace(/^\{|\}$/g, "").split(",")).map((k) => String(k).replace(/^"|"$/g, "").slice(0, 30)).filter(Boolean).slice(0, 4),
    match: r.match_type === "exact" ? "Exact" : "Contains", handoff: !!r.handoff, enabled: r.enabled !== false, hits_in_range: n(r.hits_in), hits_total: n(r.hits),
  }));
}

export function shapeFlows(rows) {
  return (rows || []).map((r) => {
    const completed = n(r.completed), cancelled = n(r.cancelled), stalled = n(r.stalled);
    return {
      name: r.name, enabled: r.enabled !== false, started: n(r.started), completed, cancelled, in_progress: n(r.in_progress), stalled,
      completion_rate: pct(completed, completed + cancelled + stalled), median_minutes: r.median_minutes === null || r.median_minutes === undefined ? null : r1(r.median_minutes),
      completions_total: n(r.completions),
    };
  });
}

export async function buildAutomationReport(env, businessId, range, nowMs = Date.now()) {
  const { fromMs, toMs, days } = rangeOf(range, nowMs);
  const first = days[0], last = days[days.length - 1];
  const t = [businessId, new Date(fromMs).toISOString(), new Date(toMs).toISOString(), new Date(nowMs).toISOString()];
  const soft = (p) => p.then((rows) => rows, () => null); // a table that does not exist yet (db/j10.sql not run) shows as "not counting"
  const [rules, daily, dailySince, keywords, kwSince, flows] = await Promise.all([
    query(env, RULES_SQL, [businessId]),
    soft(query(env, DAILY_SQL, [businessId, first, last])),
    soft(query(env, DAILY_SINCE_SQL, [businessId])),
    soft(query(env, KEYWORD_SQL, [businessId, first, last])),
    soft(query(env, KEYWORD_SINCE_SQL, [businessId])),
    query(env, FLOW_SQL, t),
  ]);
  const shaped = shapeRules(rules, daily || []);
  const total = shaped.reduce((a, r) => ({ runs: a.runs + r.runs, done: a.done + r.done, no_change: a.no_change + r.no_change, skipped: a.skipped + r.skipped, failed: a.failed + r.failed }), { runs: 0, done: 0, no_change: 0, skipped: 0, failed: 0 });
  let kw = keywords;
  if (!kw) kw = await query(env, "select r.id, r.keywords, r.match_type, r.handoff, r.enabled, r.hits, 0 as hits_in from keyword_rules r where r.business_id = $1::uuid order by r.hits desc, r.created_at, r.id limit " + MAX_KEYWORDS, [businessId]);
  return {
    from: first,
    to: last,
    counting: { automation: daily !== null, keyword: keywords !== null },
    counting_since: { automation: (dailySince && dailySince[0] && dailySince[0].since) || null, keyword: (kwSince && kwSince[0] && kwSince[0].since) || null },
    rules: { ...total, done_rate: pct(total.done, total.runs), list: shaped },
    keywords: shapeKeywords(kw),
    flows: shapeFlows(flows),
  };
}
