import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// E11a: performance per channel and per source, with CSV. Owner and manager only (the Team
// page is theirs and the API answers 403 to agents). All text goes in with textContent.

const $ = (id) => document.getElementById(id);
const rangeEl = $("cr-range");
const errEl = $("cr-error");
const csvBtn = $("cr-csv");
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// 45 s, 12 min, 3 h 05 min, 1 d 4 h. "n/a" when there is nothing to measure (same as the agent report).
function duration(sec) {
  if (sec === null || sec === undefined) return "n/a";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

const pct = (v) => (v === null || v === undefined ? "n/a" : `${v}%`);

function tile(value, label) {
  const t = el("div", undefined, "ar-tile");
  t.append(el("b", value), el("span", label));
  return t;
}

function row(grid, label, value) {
  grid.append(el("span", label), el("span", value));
}

function render() {
  const t = data.totals;
  $("cr-tiles").replaceChildren(
    tile(String(t.chats), "Chats"),
    tile(pct(t.withPersonPct), "With a person"),
    tile(pct(t.closedPct), "Closed"),
    tile(String(t.leads), "Leads"),
    tile(String(t.appointments), "Appointments")
  );

  const box = $("cr-channels");
  box.replaceChildren();
  if (!data.channels.length) box.append(el("div", "No chats in this range.", "tm-sub"));
  for (const c of data.channels) {
    const p = el("div", undefined, "ar-person");
    p.append(el("div", c.label, "tm-name"));
    const g = el("div", undefined, "ar-grid");
    row(g, "Chats", String(c.chats));
    row(g, "Customers", String(c.customers));
    row(g, "Assistant only", String(c.assistantOnly));
    row(g, "With a person", `${c.withPerson} (${pct(c.withPersonPct)})`);
    row(g, "Closed", `${c.closed} (${pct(c.closedPct)})`);
    row(g, "Staff replies", String(c.staffReplies));
    row(g, "First response, median", duration(c.first.medianSeconds));
    row(g, "First response within 5 min", pct(c.first.within5minPct));
    row(g, "Later replies, median", duration(c.later.medianSeconds));
    row(g, "Leads (hot)", `${c.leads} (${c.hotLeads})`);
    row(g, "Appointments", c.appointmentsCancelled ? `${c.appointments} (${c.appointmentsCancelled} cancelled)` : String(c.appointments));
    p.append(g);
    box.append(p);
  }

  const table = el("table");
  const head = el("tr");
  for (const h of ["Channel", "Source", "Chats", "With person", "Closed", "Leads"]) head.append(el("th", h));
  table.append(head);
  for (const s of data.sources) {
    const tr = el("tr");
    tr.append(el("td", s.channelLabel), el("td", s.label), el("td", String(s.chats)), el("td", pct(s.withPersonPct)), el("td", pct(s.closedPct)), el("td", String(s.leads)));
    table.append(tr);
  }
  $("cr-sources").replaceChildren(table);
  $("cr-note").textContent = `${data.from} to ${data.to}.${data.truncated ? " Very busy range: the data was cut, pick a shorter range for exact numbers." : ""}`;
  csvBtn.disabled = false;
}

async function load() {
  errEl.textContent = "";
  errEl.classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/channels?days=${encodeURIComponent(rangeEl.value)}`);
    render();
  } catch (err) {
    data = null;
    csvBtn.disabled = true;
    $("cr-channels").replaceChildren();
    errEl.textContent = err && err.message ? err.message : String(err);
    errEl.classList.add("visible");
  }
}

// A cell starting with = + - @ would run as a formula in Excel or Sheets, so it gets a leading '.
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function channelsCsv(d) {
  const headers = [
    "Channel", "Source", "Chats", "Customers", "Assistant only", "With a person", "With a person %", "Closed", "Closed %", "Leads", "Hot leads",
    "Staff replies", "First response median (s)", "First within 5 min %", "First within 1 hour %", "Later median (s)", "Appointments", "Appointments cancelled",
  ];
  const n = (v) => (v === null || v === undefined ? "" : v);
  const rows = [];
  for (const c of d.channels) {
    rows.push([c.label, "All sources", c.chats, c.customers, c.assistantOnly, c.withPerson, n(c.withPersonPct), c.closed, n(c.closedPct), c.leads, c.hotLeads,
      c.staffReplies, n(c.first.medianSeconds), n(c.first.within5minPct), n(c.first.within1hPct), n(c.later.medianSeconds), c.appointments, c.appointmentsCancelled]);
    for (const s of d.sources.filter((x) => x.channel === c.channel)) {
      rows.push([c.label, s.label, s.chats, s.customers, s.assistantOnly, s.withPerson, n(s.withPersonPct), s.closed, n(s.closedPct), s.leads, s.hotLeads, "", "", "", "", "", "", ""]);
    }
  }
  return [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

csvBtn.addEventListener("click", () => {
  if (!data) return;
  const blob = new Blob(["\uFEFF", channelsCsv(data)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bizmate-channels-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

rangeEl.addEventListener("change", load);
$("cr-refresh").addEventListener("click", load);

// Only owner and manager see this card; the Team page hides it for others, and the API refuses agents anyway.
load();
