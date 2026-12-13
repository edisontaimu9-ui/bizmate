import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J4: volume and workload card on the Team page (owner and manager). Text goes in with textContent.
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

const CHANNELS = { whatsapp: "WhatsApp", web: "Website chat", telegram: "Telegram" };

function section(title, rows, empty) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (!rows.length) box.append(el("div", empty, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

const inOut = (x) => `${x.in} in, ${x.out} out`;

function render() {
  const b = data.backlog;
  $("wr-tiles").replaceChildren(
    tile(data.totals.in, "Messages in"),
    tile(data.totals.out, "Messages out"),
    tile(b.open, "Open chats now"),
    tile(b.waiting, "Waiting for staff"),
    tile(b.unassigned, "Unassigned")
  );
  const busiest = data.hours.filter((h) => h.in).sort((x, y) => y.in - x.in).slice(0, 5);
  $("wr-detail").replaceChildren(
    section("By channel", data.channels.map((c) => [CHANNELS[c.channel] || c.channel, inOut(c)]), "No messages in this range."),
    section("Busiest hours", busiest.map((h) => [`${String(h.hour).padStart(2, "0")}:00`, inOut(h)]), "No customer messages in this range."),
    section("Team activity", data.people.map((p) => [p.name, `${p.replies} replies, ${p.claims} claimed, ${p.closes} closed, ${p.notes} notes, ${p.orders} orders`]), "No staff activity in this range.")
  );
  $("wr-note").textContent = `${data.from} to ${data.to}. Backlog is as of now. Claimed and closed counts start from the J1 update.`;
  $("wr-csv").disabled = false;
}

async function load() {
  $("wr-error").textContent = "";
  $("wr-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/workload?days=${encodeURIComponent($("wr-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("wr-csv").disabled = true;
    $("wr-tiles").replaceChildren();
    $("wr-detail").replaceChildren();
    $("wr-error").textContent = err && err.message ? err.message : String(err);
    $("wr-error").classList.add("visible");
  }
}

// A name starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("wr-csv").addEventListener("click", () => {
  if (!data) return;
  const rows = [["Day", "Messages in", "Messages out"], ...data.days.map((d) => [d.day, d.in, d.out])];
  rows.push([], ["Hour", "Messages in", "Messages out"], ...data.hours.map((h) => [h.hour, h.in, h.out]));
  rows.push([], ["Channel", "Messages in", "Messages out"], ...data.channels.map((c) => [CHANNELS[c.channel] || c.channel, c.in, c.out]));
  rows.push([], ["Person", "Replies", "Claimed", "Closed", "Notes", "Orders"], ...data.people.map((p) => [p.name, p.replies, p.claims, p.closes, p.notes, p.orders]));
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-workload-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("wr-range").addEventListener("change", load);
$("wr-refresh").addEventListener("click", load);
load();
