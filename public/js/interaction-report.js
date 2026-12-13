import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J5: customer engagement card on the Team page (owner and manager). Text goes in with textContent.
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
const SOURCES = { whatsapp_keyword: "Customer replied START", manual: "Added by staff", import: "Imported", api: "API", "not recorded": "Not recorded" };
const chan = (c) => CHANNELS[c] || c;
const src = (s) => SOURCES[s] || s;
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "-");

function section(title, rows, empty) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (!rows.length) box.append(el("div", empty, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

function render() {
  const c = data.customers;
  const i = data.input;
  $("ir-tiles").replaceChildren(
    tile(c.active, "Active customers"),
    tile(c.new, "New"),
    tile(c.returning, "Returning"),
    tile(c.avg_messages === null ? "-" : c.avg_messages, "Messages each"),
    tile(data.chats.total, "Chats started"),
    tile(i.tap_share === null ? "-" : `${i.tap_share}%`, "Replies by tap")
  );
  const k = data.consent;
  $("ir-detail").replaceChildren(
    section("Active customers by messages sent", [
      ["1 message", String(c.one_message)],
      ["2 to 4 messages", String(c.few_messages)],
      ["5 or more", String(c.many_messages)],
    ], "No active customers."),
    section("Chats started", [
      ["Customer's first chat", String(data.chats.first)],
      ["Customer chatted before", String(data.chats.returning)],
      ...data.chats.by_channel.map((x) => [chan(x.channel), `${x.chats} (${x.first} first)`]),
    ], "No chats started in this range."),
    section("Quiet customers (wrote before, silent for)", c.quiet.map((q) => [`${q.days}+ days`, `${q.total}, ${q.opted_in} opted in`]), "None."),
    section("Consent now", [
      ["Opted in", String(k.opted_in)],
      ["Opted out", String(k.opted_out)],
      ["Not asked yet", String(k.unknown)],
      ["Opt ins in range", String(k.opt_ins)],
      ["Opt outs in range", String(k.opt_outs)],
      ...k.sources.map((s) => [`Opt in: ${src(s.source)}`, String(s.n)]),
    ], "No contacts."),
    section("How customers replied", [
      ["Tapped a button or list", String(i.tap)],
      ["Typed", String(i.typed)],
      ["Pictures, voice, files", String(i.media)],
      ["Not recorded", String(i.other)],
    ], "No customer messages in this range.")
  );
  $("ir-note").textContent =
    `${data.from} to ${data.to}. Active means the customer sent a message in the range. Quiet counts are as of now. ` +
    `${c.never_messaged} of ${c.contacts} contacts never wrote in BizMate. ` +
    (i.since ? `Tap tracking started ${i.since}; older messages are "Not recorded". ` : "Tap tracking has not recorded anything yet. ") +
    `Only the latest opt in and opt out of each person is kept. Share of tap replies among recorded replies: ${pct(i.tap, i.tap + i.typed)}.`;
  $("ir-csv").disabled = false;
}

async function load() {
  $("ir-error").textContent = "";
  $("ir-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/interaction?days=${encodeURIComponent($("ir-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("ir-csv").disabled = true;
    $("ir-tiles").replaceChildren();
    $("ir-detail").replaceChildren();
    $("ir-error").textContent = err && err.message ? err.message : String(err);
    $("ir-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("ir-csv").addEventListener("click", () => {
  if (!data) return;
  const c = data.customers;
  const k = data.consent;
  const i = data.input;
  const rows = [["Measure", "Value"],
    ["Contacts", c.contacts], ["Have written in BizMate", c.ever_messaged], ["Never wrote", c.never_messaged],
    ["Active customers", c.active], ["New", c.new], ["Returning", c.returning], ["Messages per active customer", c.avg_messages === null ? "" : c.avg_messages],
    ["Active with 1 message", c.one_message], ["Active with 2 to 4", c.few_messages], ["Active with 5 or more", c.many_messages],
    ["Chats started", data.chats.total], ["Customer's first chat", data.chats.first], ["Customer chatted before", data.chats.returning],
    ["Opted in now", k.opted_in], ["Opted out now", k.opted_out], ["Not asked yet", k.unknown], ["Opt ins in range", k.opt_ins], ["Opt outs in range", k.opt_outs],
    ["Replies by tap", i.tap], ["Replies typed", i.typed], ["Pictures, voice, files", i.media], ["Not recorded", i.other]];
  rows.push([], ["Quiet for (days)", "Customers", "Opted in"], ...c.quiet.map((q) => [`${q.days}+`, q.total, q.opted_in]));
  rows.push([], ["Channel", "Chats started", "First chats"], ...data.chats.by_channel.map((x) => [chan(x.channel), x.chats, x.first]));
  rows.push([], ["Opt in source (in range)", "Customers"], ...k.sources.map((s) => [src(s.source), s.n]));
  rows.push([], ["Day", "Active customers"], ...data.days.map((d) => [d.day, d.active]));
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-engagement-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("ir-range").addEventListener("change", load);
$("ir-refresh").addEventListener("click", load);
load();
