import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J8: payment report card on the Team page (owner and manager). Text goes in with textContent.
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
const money = (cur, v) => `${cur} ${Number(v).toLocaleString("en-GB")}`;
const time = (h) => (h === null || h === undefined ? "-" : h < 48 ? `${h} hours` : `${Math.round((h / 24) * 10) / 10} days`);

function block(title, sub, rows) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (sub) box.append(el("div", sub, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

function ageRows(list) {
  return list.map((b) => [b.label, b.orders ? `${b.orders} (${b.values.map((v) => money(v.currency, v.value)).join(", ")})` : "0"]);
}

function render() {
  const o = data.online;
  $("pm-tiles").replaceChildren(
    tile(o.links, "Payment links"),
    tile(o.paid, "Paid online"),
    tile(pc(o.paid_rate), "Paid rate"),
    tile(o.not_completed + o.failed, "Not completed or failed"),
    tile(time(o.median_hours), "Median time to pay")
  );
  const parts = [];
  parts.push(block("Online payments (PayChangu)", o.links ? null : "No payment links in this range.", [
    ["Links made", `${o.links} for ${o.orders} orders`],
    ["Paid", String(o.paid)],
    ["Failed", String(o.failed)],
    ["Waiting (under 24 hours)", String(o.waiting)],
    ["Not completed (over 24 hours)", String(o.not_completed)],
    ["Paid, then order cancelled", String(o.paid_cancelled)],
    ...o.by_currency.map((c) => [`Money, ${c.currency}`, `${money(c.currency, c.paid_value)} paid, ${money(c.currency, c.not_completed_value)} not completed`]),
  ]));
  parts.push(block("How the paid orders were paid", "Sales made in the range that are paid.", [
    ["Online (PayChangu)", `${data.how_paid.online.paid}, median ${time(data.how_paid.online.median_hours)}`],
    ["Marked paid by staff", `${data.how_paid.staff.paid}, median ${time(data.how_paid.staff.median_hours)}`],
  ]));
  const u = data.unpaid;
  parts.push(block("Not paid yet, by age", `${u.unpaid_orders} orders right now.`, ageRows(u.unpaid)));
  parts.push(block("Cash on delivery not marked paid, by age", `${u.cod_orders} orders right now.`, ageRows(u.cod)));
  const m = data.methods.map((x) => [
    `${x.method} (${x.currency})`,
    `${x.orders} orders, ${x.paid} paid (${pc(x.paid_rate)}), ${x.cod} cash on delivery, ${x.unpaid} not paid, ${x.refunded} refunded; ${money(x.currency, x.paid_value)} paid, ${money(x.currency, x.owed_value)} owed; median ${time(x.median_hours)}`,
  ]);
  parts.push(block("By payment method", m.length ? "Sales made in the range." : "No sales in this range.", m));
  $("pm-detail").replaceChildren(...parts);
  $("pm-note").textContent =
    `${data.from} to ${data.to}. Your own customers' payments only, never BizMate plan payments. A payment link counts by the day it was made. ` +
    `Waiting is a link under 24 hours old that is not paid yet; after 24 hours BizMate stops checking and it shows as Not completed. Paid rate leaves out waiting links. ` +
    `Not paid yet and cash on delivery by age are for right now, not the range, and count placed orders that are not cancelled or refunded. ` +
    `By payment method uses the method written on the order, money per currency, never added across currencies. Time to pay is from the order (or the link) to when it was marked paid. Counts and money only, no names or numbers.`;
  $("pm-csv").disabled = false;
}

async function load() {
  $("pm-error").textContent = "";
  $("pm-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/payments?days=${encodeURIComponent($("pm-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("pm-csv").disabled = true;
    $("pm-tiles").replaceChildren();
    $("pm-detail").replaceChildren();
    $("pm-error").textContent = err && err.message ? err.message : String(err);
    $("pm-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("pm-csv").addEventListener("click", () => {
  if (!data) return;
  const o = data.online;
  const rows = [["Online payments (PayChangu)", "Links", "Orders", "Paid", "Failed", "Waiting", "Not completed", "Paid, order cancelled", "Paid rate %", "Median hours to pay"],
    ["All", o.links, o.orders, o.paid, o.failed, o.waiting, o.not_completed, o.paid_cancelled, o.paid_rate, o.median_hours]];
  rows.push([], ["Currency", "Links", "Paid", "Paid value", "Failed", "Not completed", "Not completed value"]);
  for (const c of o.by_currency) rows.push([c.currency, c.links, c.paid, c.paid_value, c.failed, c.not_completed, c.not_completed_value]);
  rows.push([], ["How paid", "Paid orders", "Median hours to pay"], ["Online (PayChangu)", data.how_paid.online.paid, data.how_paid.online.median_hours], ["Marked paid by staff", data.how_paid.staff.paid, data.how_paid.staff.median_hours]);
  rows.push([], ["Not paid yet, age now", "Kind", "Orders", "Currency", "Value"]);
  for (const kind of ["unpaid", "cod"]) for (const b of data.unpaid[kind]) for (const v of b.values) rows.push([b.label, kind === "cod" ? "Cash on delivery" : "Not paid", v.orders, v.currency, v.value]);
  rows.push([], ["Payment method", "Currency", "Orders", "Paid", "Cash on delivery", "Not paid", "Refunded", "Paid rate %", "Paid value", "Owed value", "Median hours to pay"]);
  for (const x of data.methods) rows.push([x.method, x.currency, x.orders, x.paid, x.cod, x.unpaid, x.refunded, x.paid_rate, x.paid_value, x.owed_value, x.median_hours]);
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-payments-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("pm-range").addEventListener("change", load);
$("pm-refresh").addEventListener("click", load);
load();
