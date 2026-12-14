import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J10: automation performance card on the Team page (owner and manager). Text goes in with textContent.
const $ = (id) => document.getElementById(id);
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function tile(value, label) {
  const t = el("div", undefined, "ar-tile");
  t.append(el("b", String(value)), el("span", label));
  return t;
}

const pc = (v) => (v === null || v === undefined ? "-" : `${v}%`);
const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { timeZone: "Africa/Blantyre", day: "numeric", month: "short", year: "numeric" }) : "never");
const mins = (m) => (m === null || m === undefined ? "-" : m < 120 ? `${m} min` : `${Math.round((m / 60) * 10) / 10} hours`);

function block(title, sub, rows) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (sub) box.append(el("div", sub, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

function render() {
  const r = data.rules;
  const kwHits = data.keywords.reduce((s, k) => s + k.hits_in_range, 0);
  const flowDone = data.flows.reduce((s, f) => s + f.completed, 0);
  $("au-tiles").replaceChildren(
    tile(r.runs, "Rule runs"),
    tile(pc(r.done_rate), "Done"),
    tile(r.skipped + r.failed, "Skipped or failed"),
    tile(kwHits, "Keyword answers"),
    tile(flowDone, "Flows completed")
  );
  const parts = [];
  parts.push(el("div", "Automation rules", "tm-name"));
  if (!data.rules.list.length) parts.push(el("div", "No automation rules yet.", "tm-sub"));
  for (const x of data.rules.list) {
    const rows = [
      ["Runs in range", `${x.runs}: ${x.done} done, ${x.no_change} no change, ${x.skipped} skipped, ${x.failed} failed (${pc(x.done_rate)} done)`],
      ["All time", `${x.lifetime_runs} done, last ${day(x.last_run_at)}`],
      ...x.top_reasons.map((t) => [t.outcome === "failed" ? "Failed because" : "Skipped because", `${t.reason} (${t.n})`]),
    ];
    parts.push(block(`${x.event}: ${x.what}${x.enabled ? "" : " (switched off)"}`, null, rows));
  }
  parts.push(el("div", "Keyword rules", "tm-name"));
  if (!data.keywords.length) parts.push(el("div", "No keyword rules yet.", "tm-sub"));
  const kg = el("div", undefined, "ar-grid");
  for (const k of data.keywords) kg.append(el("span", `${k.keywords.join(", ")} (${k.match}${k.handoff ? ", hands over to a person" : ""}${k.enabled ? "" : ", switched off"})`), el("span", `${k.hits_in_range} in range, ${k.hits_total} all time`));
  parts.push(kg);
  parts.push(el("div", "Flows", "tm-name"));
  if (!data.flows.length) parts.push(el("div", "No flows yet.", "tm-sub"));
  for (const f of data.flows) {
    parts.push(block(f.name + (f.enabled ? "" : " (switched off)"), null, [
      ["Started in range", String(f.started)],
      ["Completed", `${f.completed} (${pc(f.completion_rate)} of those that finished or stopped)`],
      ["Cancelled", String(f.cancelled)],
      ["In progress (under 24 hours)", String(f.in_progress)],
      ["Stalled (over 24 hours)", String(f.stalled)],
      ["Median time to complete", mins(f.median_minutes)],
      ["Completed all time", String(f.completions_total)],
    ]));
  }
  $("au-detail").replaceChildren(...parts);
  const off = [];
  if (!data.counting.automation) off.push("Daily counts for automation rules are not on yet (run db/j10.sql), so rule runs show 0.");
  if (!data.counting.keyword) off.push("Daily counts for keyword rules are not on yet (run db/j10.sql), so only all time hits show.");
  const since = [];
  if (data.counting_since.automation) since.push(`Rule counts start ${data.counting_since.automation}.`);
  if (data.counting_since.keyword) since.push(`Keyword counts start ${data.counting_since.keyword}.`);
  $("au-note").textContent =
    `${data.from} to ${data.to}. ${off.join(" ")} ${since.join(" ")} Done for a rule that sends means a message was handed to WhatsApp, not that it arrived. No change means there was nothing to change. ` +
    `Skipped means a safety rule said no (for example the person was already messaged in the last 24 hours). Flow numbers are for chats that started the flow in the range, as of now. ` +
    `Rules deleted take their counts with them. Counts only, no customer names or message text.`;
  $("au-csv").disabled = false;
}

async function load() {
  $("au-error").textContent = "";
  $("au-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/automation?days=${encodeURIComponent($("au-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("au-csv").disabled = true;
    $("au-tiles").replaceChildren();
    $("au-detail").replaceChildren();
    $("au-error").textContent = err && err.message ? err.message : String(err);
    $("au-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("au-csv").addEventListener("click", () => {
  if (!data) return;
  const rows = [["Automation rule", "Does", "Switched on", "Runs", "Done", "No change", "Skipped", "Failed", "Done %", "All time runs", "Top reason"]];
  for (const x of data.rules.list) rows.push([x.event, x.what, x.enabled ? "yes" : "no", x.runs, x.done, x.no_change, x.skipped, x.failed, x.done_rate, x.lifetime_runs, x.top_reasons[0] ? `${x.top_reasons[0].reason} (${x.top_reasons[0].n})` : ""]);
  rows.push([], ["Keyword rule", "Match", "Hands over to a person", "Switched on", "Hits in range", "Hits all time"]);
  for (const k of data.keywords) rows.push([k.keywords.join(" | "), k.match, k.handoff ? "yes" : "no", k.enabled ? "yes" : "no", k.hits_in_range, k.hits_total]);
  rows.push([], ["Flow", "Switched on", "Started", "Completed", "Cancelled", "In progress", "Stalled", "Completion %", "Median minutes", "Completed all time"]);
  for (const f of data.flows) rows.push([f.name, f.enabled ? "yes" : "no", f.started, f.completed, f.cancelled, f.in_progress, f.stalled, f.completion_rate, f.median_minutes, f.completions_total]);
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-automation-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("au-range").addEventListener("change", load);
$("au-refresh").addEventListener("click", load);
load();
