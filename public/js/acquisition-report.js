import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J9: acquisition and retention card on the Team page (owner and manager). Text goes in with textContent.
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
const money = (list) => (list.length ? list.map((r) => `${r.currency} ${Number(r.revenue).toLocaleString("en-GB")}`).join(", ") : "-");

function block(title, sub, rows) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (sub) box.append(el("div", sub, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

const newLine = (g) => `${g.customers} new, ${g.bought} bought (${pc(g.bought_rate)})`;
const cohortCell = (c) => (c ? `${c.customers} (${pc(c.rate)})` : "not yet");

function render() {
  const nw = data.new_customers;
  const b = data.buyers;
  $("aq-tiles").replaceChildren(
    tile(nw.customers, "New customers"),
    tile(pc(nw.bought_rate), "Of them bought"),
    tile(b.new.buyers, "New buyers"),
    tile(b.returning.buyers, "Returning buyers"),
    tile(pc(b.returning_share), "Returning share")
  );
  const parts = [];
  parts.push(block("New customers by period", nw.customers ? null : "No new customers in this range.", nw.by_period.map((p) => [p.label, newLine(p)])));
  parts.push(block("New customers by where they first came from", null, nw.by_source.map((g) => [g.label, newLine(g)])));
  parts.push(block("New customers by channel", null, nw.by_channel.map((g) => [g.label, newLine(g)])));
  parts.push(block("Buyers in this range", "A new buyer made their first ever purchase in the range. A returning buyer had bought before.", [
    ["New buyers", `${b.new.buyers}, ${b.new.orders} orders (${b.new.repeat_in_range} bought more than once), ${money(b.new.revenue)}`],
    ["Returning buyers", `${b.returning.buyers}, ${b.returning.orders} orders (${b.returning.repeat_in_range} bought more than once), ${money(b.returning.revenue)}`],
  ]));
  parts.push(block("Customers by time since their last purchase", `${data.lapsed.total} customers who have bought, right now.`,
    data.lapsed.buckets.map((x) => [x.label, `${x.customers} (${pc(x.share)}), ${x.repeat} repeat buyers`])));
  parts.push(block("Monthly cohorts", data.cohorts.length ? "Customers by the month of their first purchase, and how many bought again 1, 2 and 3 months later." : "No purchases yet.",
    data.cohorts.map((c) => [c.cohort, `${c.size} customers; month +1: ${cohortCell(c.m1)}, +2: ${cohortCell(c.m2)}, +3: ${cohortCell(c.m3)}`])));
  $("aq-detail").replaceChildren(...parts);
  $("aq-note").textContent =
    `${data.from} to ${data.to} for new customers and buyers. Time since last purchase and cohorts are for right now, not the range. ` +
    `A new customer is a profile first seen in the range; contacts you import or add are first seen the day you add them, so a big import counts as new customers. ` +
    `A purchase is a placed order that is not cancelled or refunded (a cart is not). A cohort month is shown only once that month has fully passed. ` +
    `Money is per currency, never added across currencies. Counts and money only, no names or numbers.`;
  $("aq-csv").disabled = false;
}

async function load() {
  $("aq-error").textContent = "";
  $("aq-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/acquisition?days=${encodeURIComponent($("aq-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("aq-csv").disabled = true;
    $("aq-tiles").replaceChildren();
    $("aq-detail").replaceChildren();
    $("aq-error").textContent = err && err.message ? err.message : String(err);
    $("aq-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("aq-csv").addEventListener("click", () => {
  if (!data) return;
  const nw = data.new_customers;
  const rows = [["New customers", "Group", "New customers", "Bought so far", "Bought %"]];
  const add = (name, list) => list.forEach((g) => rows.push([name, g.label, g.customers, g.bought, g.bought_rate]));
  add("Period", nw.by_period); add("First source", nw.by_source); add("Channel", nw.by_channel);
  rows.push([], ["Buyers in range", "Buyers", "Orders", "Bought more than once", "Currency", "Orders in currency", "Revenue"]);
  for (const [name, g] of [["New", data.buyers.new], ["Returning", data.buyers.returning]]) {
    if (!g.revenue.length) rows.push([name, g.buyers, g.orders, g.repeat_in_range]);
    g.revenue.forEach((r, i) => rows.push([name, i ? "" : g.buyers, i ? "" : g.orders, i ? "" : g.repeat_in_range, r.currency, r.orders, r.revenue]));
  }
  rows.push([], ["Time since last purchase", "Customers", "Share %", "Repeat buyers"]);
  for (const x of data.lapsed.buckets) rows.push([x.label, x.customers, x.share, x.repeat]);
  rows.push([], ["Cohort (month of first purchase)", "Customers", "Bought again +1", "+1 %", "Bought again +2", "+2 %", "Bought again +3", "+3 %"]);
  for (const c of data.cohorts) rows.push([c.cohort, c.size, ...[c.m1, c.m2, c.m3].flatMap((m) => (m ? [m.customers, m.rate] : ["", ""]))]);
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-acquisition-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("aq-range").addEventListener("change", load);
$("aq-refresh").addEventListener("click", load);
load();
