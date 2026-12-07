import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// C10: response time and chats handled, per person and per day, with CSV export.
// Owner and manager only (the Team page is theirs, and the API answers 403 to agents).
// All text goes in with textContent, so a display name can never inject HTML.

const TZ = "Africa/Blantyre";
const $ = (id) => document.getElementById(id);
const rangeEl = $("ar-range");
const chanEl = $("ar-channel");
const errEl = $("ar-error");
const noteEl = $("ar-note");
const csvPeopleBtn = $("ar-csv-people");
const csvDaysBtn = $("ar-csv-days");
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

// 45 s, 12 min, 3 h 05 min, 1 d 4 h. Empty when there is nothing to measure.
export function duration(sec) {
  if (sec === null || sec === undefined) return "n/a";
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ${String(m % 60).padStart(2, "0")} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

function pct(v) {
  return v === null || v === undefined ? "n/a" : `${v}%`;
}

function tile(value, label) {
  const t = el("div", undefined, "ar-tile");
  t.append(el("b", value), el("span", label));
  return t;
}

function row(grid, label, value) {
  grid.append(el("span", label), el("span", value));
}

function statLines(grid, prefix, s) {
  row(grid, `${prefix} replies timed`, String(s.count));
  row(grid, `${prefix} median`, duration(s.medianSeconds));
  row(grid, `${prefix} average`, duration(s.avgSeconds));
  row(grid, `${prefix} within 5 min`, pct(s.within5minPct));
  row(grid, `${prefix} within 1 hour`, pct(s.within1hPct));
  if (s.over24h) row(grid, `${prefix} over 24 h`, String(s.over24h));
}

function render() {
  const t = data.totals;
  const tiles = $("ar-tiles");
  tiles.replaceChildren(
    tile(String(t.chatsHandled), "Chats handled"),
    tile(String(t.replies), "Staff replies"),
    tile(duration(t.first.medianSeconds), "First response, median"),
    tile(pct(t.first.within5minPct), "First response within 5 min"),
    tile(duration(t.later.medianSeconds), "Later replies, median")
  );

  const people = $("ar-people");
  people.replaceChildren();
  if (!data.agents.length) people.append(el("div", "No team members yet.", "tm-sub"));
  for (const a of data.agents) {
    const box = el("div", undefined, "ar-person");
    const head = el("div", a.name, "tm-name");
    if (a.role) head.append(el("span", a.role, "tm-pill"));
    else if (!a.current) head.append(el("span", "left the team", "tm-pill off"));
    box.append(head);
    const grid = el("div", undefined, "ar-grid");
    row(grid, "Chats handled", String(a.chatsHandled));
    row(grid, "Replies sent", String(a.replies));
    statLines(grid, "First response:", a.first);
    statLines(grid, "Later replies:", a.later);
    box.append(grid);
    people.append(box);
  }

  const days = $("ar-days");
  const table = el("table");
  const head = el("tr");
  for (const h of ["Day", "Chats", "Replies"]) head.append(el("th", h));
  table.append(head);
  for (const d of [...data.perDay].reverse()) {
    const tr = el("tr");
    tr.append(el("td", d.date), el("td", String(d.chatsHandled)), el("td", String(d.replies)));
    table.append(tr);
  }
  days.replaceChildren(table);

  noteEl.textContent = `${data.channel ? `Only chats on ${(chanEl.selectedOptions[0] && chanEl.selectedOptions[0].textContent) || data.channel}. ` : ""}${data.from} to ${data.to}.${data.truncated ? " Very busy range: the data was cut, pick a shorter range for exact numbers." : ""}`;
  csvPeopleBtn.disabled = false;
  csvDaysBtn.disabled = false;
}

// E11c: the channel choice only shows when the business uses two or more channels.
function fillChannels(list) {
  const items = Array.isArray(list) ? list : [];
  if (items.length < 2) {
    chanEl.style.display = "none";
    chanEl.replaceChildren();
    return;
  }
  const keep = chanEl.value;
  const opts = [["", "All channels"], ...items.map((c) => [c.id, c.label])];
  chanEl.replaceChildren(...opts.map(([v, t]) => {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = t;
    return o;
  }));
  chanEl.value = opts.some(([v]) => v === keep) ? keep : "";
  chanEl.style.display = "";
}

async function load() {
  errEl.textContent = "";
  errEl.classList.remove("visible");
  try {
    const ch = chanEl.value ? `&channel=${encodeURIComponent(chanEl.value)}` : "";
    data = await apiFetch(`/api/reports/agents?days=${encodeURIComponent(rangeEl.value)}${ch}`);
    fillChannels(data.available_channels);
    render();
  } catch (err) {
    data = null;
    csvPeopleBtn.disabled = true;
    csvDaysBtn.disabled = true;
    $("ar-people").replaceChildren();
    errEl.textContent = err && err.message ? err.message : String(err);
    errEl.classList.add("visible");
  }
}

// ---- CSV ----

// A cell starting with = + - @ would run as a formula in Excel or Sheets (names are
// typed by other people), so it gets a leading '.
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers, rows) {
  return [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

function download(name, text) {
  const blob = new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function stamp() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());
}

const num = (v) => (v === null || v === undefined ? "" : v);

export function peopleCsv(d) {
  const headers = [
    "Person", "Role", "Chats handled", "Replies sent",
    "First responses", "First response median (s)", "First response average (s)", "First within 5 min %", "First within 1 hour %", "First over 24h",
    "Later replies", "Later median (s)", "Later average (s)", "Later within 5 min %", "Later within 1 hour %", "Later over 24h",
  ];
  const rows = d.agents.map((a) => [
    a.name, a.role || "former member", a.chatsHandled, a.replies,
    a.first.count, num(a.first.medianSeconds), num(a.first.avgSeconds), num(a.first.within5minPct), num(a.first.within1hPct), a.first.over24h,
    a.later.count, num(a.later.medianSeconds), num(a.later.avgSeconds), num(a.later.within5minPct), num(a.later.within1hPct), a.later.over24h,
  ]);
  return toCsv(headers, rows);
}

// One row per day and person, plus a "Everyone" row per day, so the file sorts and sums either way.
export function daysCsv(d) {
  const rows = [];
  for (const day of d.perDay) {
    rows.push([day.date, "Everyone", day.chatsHandled, day.replies]);
    for (const p of day.byPerson) rows.push([day.date, p.name, p.chatsHandled, p.replies]);
  }
  return toCsv(["Day", "Person", "Chats handled", "Replies sent"], rows);
}

csvPeopleBtn.addEventListener("click", () => {
  if (!data) return;
  download(`bizmate-agents-${data.days}d${data.channel ? `-${data.channel}` : ""}-${stamp()}.csv`, peopleCsv(data));
  noteEl.textContent = `Saved ${data.agents.length} person row(s). Times are in seconds, Malawi time.`;
});

csvDaysBtn.addEventListener("click", () => {
  if (!data) return;
  download(`bizmate-agents-per-day-${data.days}d${data.channel ? `-${data.channel}` : ""}-${stamp()}.csv`, daysCsv(data));
  noteEl.textContent = "Saved the per day file. Times are Malawi time.";
});

rangeEl.addEventListener("change", load);
chanEl.addEventListener("change", load);
$("ar-refresh").addEventListener("click", load);
onAuthStateChanged(getAuth(), (user) => {
  if (user) load();
});
