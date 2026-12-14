import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

const rangeEl = document.getElementById("an-range");
const refreshBtn = document.getElementById("an-refresh");
const summaryEl = document.getElementById("an-summary");
const errEl = document.getElementById("an-error");
const tilesEl = document.getElementById("an-tiles");
const tplEl = document.getElementById("an-templates");
const chartEl = document.getElementById("an-chart");
const axisEl = document.getElementById("an-axis");
const detailEl = document.getElementById("an-day-detail");
const dayEl = document.getElementById("an-days");

const csvTplBtn = document.getElementById("an-csv-templates");
const csvDayBtn = document.getElementById("an-csv-days");
let last = null;

// J12: same CSV safety rules as F9 (a cell starting with = + - @ gets a leading '), BOM and CRLF.
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (headers, rows) => [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
const HEAD = ["Sent", "Delivered", "Delivered %", "Read", "Read %", "Replied", "Reply %", "Failed", "Failed %", "Attempts"];
const nums = (x) => [x.sent, x.delivered, x.deliveredRate, x.read, x.readRate, x.replied, x.replyRate, x.failed, x.failedRate, x.total];
export function templatesCsv(d) {
  return csv(["Template", ...HEAD], d.byTemplate.map((x) => [x.templateName, ...nums(x)]));
}
export function daysCsv(d) {
  return csv(["Day (Malawi time)", ...HEAD], d.byDay.map((x) => [x.day, ...nums(x)]));
}
function download(name, text) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const csvName = (what) => `bizmate-template-${what}-${last.days}d-${new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Blantyre" })}.csv`;
csvTplBtn.addEventListener("click", () => last && download(csvName("by-template"), templatesCsv(last)));
csvDayBtn.addEventListener("click", () => last && download(csvName("by-day"), daysCsv(last)));

const DETAIL_HINT = "Tap a bar to see that day.";
let dayMap = new Map();

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function pctText(r) {
  return r === null || r === undefined ? "n/a" : `${r}%`;
}

function rate(r) {
  return r === null || r === undefined ? "" : ` (${r}%)`;
}

function line(s) {
  return (
    `sent ${s.sent} | delivered ${s.delivered}${rate(s.deliveredRate)} | read ${s.read}${rate(s.readRate)}` +
    ` | replied ${s.replied}${rate(s.replyRate)} | failed ${s.failed}`
  );
}

function tile(label, value, sub, bad) {
  return (
    `<div class="an-tile${bad ? " an-bad" : ""}"><div class="an-num">${escapeHtml(value)}</div>` +
    `<div class="an-lbl">${escapeHtml(label)}</div><div class="an-sub">${escapeHtml(sub)}</div></div>`
  );
}

function renderTiles(t) {
  tilesEl.innerHTML =
    tile("Sent", t.sent, `of ${t.total} attempts`, false) +
    tile("Delivered", t.delivered, `${pctText(t.deliveredRate)} of sent`, false) +
    tile("Read", t.read, `${pctText(t.readRate)} of delivered`, false) +
    tile("Replied", t.replied, `${pctText(t.replyRate)} of sent`, false) +
    (t.failed > 0 ? tile("Failed", t.failed, `${pctText(t.failedRate)} of attempts`, true) : "");
}

// One bar. Width is a share of `base`, never above 100, and at least a sliver
// when the count is above zero so it stays visible.
function stage(label, n, base, cls, text) {
  let w = base > 0 ? Math.round((n / base) * 100) : 0;
  if (n > 0 && w < 2) w = 2;
  if (w > 100) w = 100;
  return (
    `<div class="an-stage"><span class="an-st-l">${label}</span>` +
    `<span class="an-track"><span class="an-fill ${cls}" style="width:${w}%"></span></span>` +
    `<span class="an-st-v">${escapeHtml(text)}</span></div>`
  );
}

function renderTemplates(rows) {
  tplEl.innerHTML = "";
  if (!rows.length) {
    tplEl.innerHTML = '<div class="page-subtitle">No sends in this range.</div>';
    return;
  }
  for (const r of rows) {
    const div = document.createElement("div");
    div.className = "res-row";
    div.innerHTML =
      `<strong>${escapeHtml(r.templateName)}</strong> <span class="tpl-meta">${r.total} attempts</span>` +
      stage("Sent", r.sent, r.sent, "f-sent", String(r.sent)) +
      stage("Delivered", r.delivered, r.sent, "f-delivered", `${r.delivered} ${pctText(r.deliveredRate)}`) +
      stage("Read", r.read, r.sent, "f-read", `${r.read} ${pctText(r.readRate)}`) +
      stage("Replied", r.replied, r.sent, "f-replied", `${r.replied} ${pctText(r.replyRate)}`) +
      (r.failed > 0 ? stage("Failed", r.failed, r.total, "f-failed", `${r.failed} ${pctText(r.failedRate)}`) : "");
    tplEl.appendChild(div);
  }
}

// Every calendar day in the range, oldest first, in the Worker's time zone, so
// days without sends show as empty gaps instead of being skipped.
function dayKeys(days, tz) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    fmt = null;
  }
  const keys = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    keys.push(fmt ? fmt.format(d) : d.toISOString().slice(0, 10));
  }
  return keys;
}

function dayText(key, s) {
  if (!s) return `${key}: no sends.`;
  return `${key}: ${s.total} attempts, ${s.sent} sent, ${s.delivered} delivered, ${s.read} read, ${s.replied} replied, ${s.failed} failed.`;
}

function renderChart(days, tz, byDay) {
  dayMap = new Map(byDay.map((r) => [r.day, r]));
  const keys = dayKeys(days, tz);
  const max = Math.max(1, ...keys.map((k) => (dayMap.get(k) ? dayMap.get(k).total : 0)));
  chartEl.innerHTML = keys
    .map((k) => {
      const s = dayMap.get(k);
      const h = s ? Math.max(3, Math.round((s.total / max) * 100)) : 0;
      const f = s && s.total > 0 ? Math.round((s.failed / s.total) * 100) : 0;
      return (
        `<div class="an-col" data-day="${k}"><div class="an-bar" style="height:${h}%">` +
        (f > 0 ? `<span class="an-bar-f" style="height:${f}%"></span>` : "") +
        `</div></div>`
      );
    })
    .join("");
  axisEl.innerHTML = `<span>${keys[0].slice(5)}</span><span>busiest day: ${max === 1 && !byDay.length ? 0 : max}</span><span>${keys[keys.length - 1].slice(5)}</span>`;
  detailEl.textContent = DETAIL_HINT;
}

chartEl.addEventListener("click", (e) => {
  const col = e.target.closest ? e.target.closest(".an-col") : null;
  if (!col) return;
  for (const c of chartEl.querySelectorAll(".an-col.sel")) c.classList.remove("sel");
  col.classList.add("sel");
  const key = col.getAttribute("data-day");
  detailEl.textContent = dayText(key, dayMap.get(key));
});

function renderDayList(rows) {
  dayEl.innerHTML = "";
  if (!rows.length) {
    dayEl.innerHTML = '<div class="page-subtitle">No sends in this range.</div>';
    return;
  }
  for (const r of rows) {
    const div = document.createElement("div");
    div.className = "res-row";
    div.innerHTML = `<strong>${escapeHtml(r.day)}</strong><br><span class="tpl-meta">${escapeHtml(line(r))}</span>`;
    dayEl.appendChild(div);
  }
}

function clearViews() {
  last = null;
  csvTplBtn.disabled = true;
  csvDayBtn.disabled = true;
  tilesEl.innerHTML = "";
  tplEl.innerHTML = "";
  chartEl.innerHTML = "";
  axisEl.innerHTML = "";
  detailEl.textContent = "";
  dayEl.innerHTML = "";
}

async function loadAnalytics() {
  errEl.textContent = "";
  refreshBtn.disabled = true;
  try {
    const data = await apiFetch(`/api/templates/analytics?days=${encodeURIComponent(rangeEl.value)}`);
    const t = data.totals || {};
    const byTemplate = Array.isArray(data.byTemplate) ? data.byTemplate : [];
    const byDay = Array.isArray(data.byDay) ? data.byDay : [];
    if (!t.total) {
      clearViews();
      summaryEl.textContent = `No sends in the last ${data.days} days.`;
      return;
    }
    last = { days: data.days, byTemplate, byDay };
    csvTplBtn.disabled = false;
    csvDayBtn.disabled = false;
    renderTiles(t);
    summaryEl.textContent =
      `Last ${data.days} days, ${t.total} send attempts. Template bars are scaled to that template's sent count. ` +
      `Delivered and replied rates are out of sent, read is out of delivered. Contacts with read receipts off never show as read. ` +
      `A reply means the contact messaged within 3 days of the send. Days use Malawi time.`;
    renderTemplates(byTemplate);
    renderChart(data.days, data.timezone, byDay);
    renderDayList(byDay);
  } catch (err) {
    clearViews();
    summaryEl.textContent = "";
    errEl.textContent = err && err.message ? err.message : String(err);
  } finally {
    refreshBtn.disabled = false;
  }
}

refreshBtn.addEventListener("click", loadAnalytics);
rangeEl.addEventListener("change", loadAnalytics);
loadAnalytics();
