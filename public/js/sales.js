import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// F9: sales report, owner and manager only (the API answers 403 to agents). All text goes in with textContent.

const $ = (id) => document.getElementById(id);
let data = null;

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
const num = (n, max = 2) => Number(n || 0).toLocaleString("en-GB", { maximumFractionDigits: max });
const money = (n, cur) => `${cur} ${num(n)}`;
const dash = (v, f) => (v === null || v === undefined ? "n/a" : f(v));

// A cell starting with = + - @ would run as a formula in Excel or Sheets, so it gets a leading '.
function cell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (headers, rows) => [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";

export function daysCsv(d) {
  return csv(["Day", "Orders", `Revenue (${d.currency})`], d.byDay.map((x) => [x.day, x.orders, x.revenue]));
}
export function productsCsv(d) {
  return csv(["Product", "Category", "Units", "Orders", `Revenue (${d.currency})`], d.byProduct.map((p) => [p.name, p.category || "No category", p.units, p.orders, p.revenue]));
}
export function ordersCsv(d) {
  return csv(
    ["Order", "Placed (Malawi time)", "Customer", "Channel", "Source", "Placed by", "Status", "Payment status", "Payment method", "Payment reference", "Total", "Currency", "Items"],
    d.rows.map((o) => [o.order_no, o.placed_at, o.customer_name, o.channel, o.source, o.placed_by, o.status, o.payment_status, o.payment_method, o.payment_reference, o.total, o.currency, o.items])
  );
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

function table(id, headers, rows, numericFrom = 1) {
  const t = $(id);
  t.replaceChildren();
  const thead = el("thead");
  const hr = el("tr");
  headers.forEach((h, i) => hr.append(el("th", h, i >= numericFrom ? "n" : "")));
  thead.append(hr);
  const tb = el("tbody");
  if (!rows.length) {
    const tr = el("tr");
    const td = el("td", "Nothing in this range.");
    td.colSpan = headers.length;
    tr.append(td);
    tb.append(tr);
  }
  for (const r of rows) {
    const tr = el("tr");
    r.forEach((v, i) => tr.append(el("td", v, i >= numericFrom ? "n" : "")));
    tb.append(tr);
  }
  t.append(thead, tb);
}

export function render(d) {
  const cur = d.currency;
  const t = d.totals;
  $("sl-sub").textContent = `${d.from} to ${d.to}, ${cur}`;
  const sel = $("sl-currency");
  sel.replaceChildren();
  for (const c of d.currencies) {
    const o = el("option", `${c.currency} (${c.orders} order${c.orders === 1 ? "" : "s"})`);
    o.value = c.currency;
    sel.append(o);
  }
  if (!d.currencies.some((c) => c.currency === cur)) {
    const o = el("option", cur);
    o.value = cur;
    sel.append(o);
  }
  sel.value = cur;
  sel.style.display = d.currencies.length > 1 ? "" : "none";

  const tiles = $("sl-tiles");
  tiles.replaceChildren();
  for (const [v, l] of [
    [num(t.orders, 0), "orders"],
    [money(t.revenue, cur), "revenue"],
    [dash(t.avgOrder, (x) => money(x, cur)), "average order"],
    [dash(t.cancelledRate, (x) => x + "%"), `cancelled (${t.cancelled})`],
    [money(t.unpaid.amount + t.cod.amount, cur), "still to be paid"],
    [num(t.refunded, 0), `refunded (${money(t.refundedValue, cur)})`],
  ]) {
    const tile = el("div", null, "sl-tile");
    tile.append(el("b", v), el("span", l));
    tiles.append(tile);
  }

  const share = (p) => dash(p.pct, (x) => x + "%");
  table("sl-pay", ["", "Orders", "Amount", "Share"], [
    ["Paid", t.paid.orders, money(t.paid.amount, cur), share(t.paid)],
    ["Cash on delivery (not yet collected)", t.cod.orders, money(t.cod.amount, cur), share(t.cod)],
    ["Not paid yet", t.unpaid.orders, money(t.unpaid.amount, cur), share(t.unpaid)],
  ]);

  const days = $("sl-days");
  days.replaceChildren();
  const best = Math.max(0, ...d.byDay.map((x) => x.revenue));
  for (const x of d.byDay) {
    const row = el("div", null, "sl-day");
    const bar = el("div", null, "bar");
    const fill = document.createElement("i");
    fill.style.width = best > 0 ? Math.max(x.revenue > 0 ? 2 : 0, Math.round((x.revenue / best) * 100)) + "%" : "0";
    bar.append(fill);
    row.append(el("span", x.day.slice(5), "d"), bar, el("span", x.orders ? `${money(x.revenue, cur)} (${x.orders})` : "–", "v"));
    days.append(row);
  }

  table("sl-products", ["Product", "Units", "Orders", "Revenue"], d.byProduct.slice(0, 20).map((p) => [p.category ? `${p.name} (${p.category})` : p.name, p.units, p.orders, money(p.revenue, cur)]));
  table("sl-cats", ["Category", "Units", "Orders", "Revenue"], d.byCategory.map((c) => [c.label, c.units, c.orders, money(c.revenue, cur)]));
  table("sl-channels", ["Channel", "Source", "Orders", "Revenue"], d.byChannel.map((c) => [c.channelLabel, c.sourceLabel, c.orders, money(c.revenue, cur)]), 2);
  table("sl-placed", ["How", "Orders", "Revenue"], d.byPlaced.map((c) => [c.label, c.orders, money(c.revenue, cur)]));
}

async function load(currency) {
  $("sl-error").textContent = "";
  $("sl-error").classList.remove("visible");
  try {
    const qs = new URLSearchParams({ days: $("sl-range").value });
    if (currency) qs.set("currency", currency);
    const d = await apiFetch(`/api/reports/sales?${qs}`);
    if (!d.enabled) {
      $("sl-off").style.display = "";
      $("sl-main").style.display = "none";
      return;
    }
    $("sl-off").style.display = "none";
    $("sl-main").style.display = "";
    data = d;
    render(d);
    loadBuying();
  } catch (err) {
    $("sl-error").textContent = err.message;
    $("sl-error").classList.add("visible");
  }
}


// F11: buying habits (owner and manager). A failure here never hides the sales report above it.
let buying = null;
export function buyingBestCsv(d) {
  return csv(["Customer", "Orders", `Spent (${d.currency})`, "Last order"], d.bestCustomers.map((c) => [c.label, c.orders, c.spent, c.lastOrderAt ? String(c.lastOrderAt).slice(0, 10) : ""]));
}
export function buyingProductsCsv(d) {
  return csv(["Product", "Units", "Customers", "Bought again"], d.topProducts.map((p) => [p.name, p.units, p.buyers, p.repeatBuyers]));
}
export function buyingPairsCsv(d) {
  return csv(["Product A", "Product B", "Orders"], d.boughtTogether.map((p) => [p.a, p.b, p.orders]));
}
export function renderBuying(d) {
  buying = d;
  for (const id of ["by-csv-best", "by-csv-products", "by-csv-pairs"]) $(id).disabled = false;
  const cur = d.currency;
  const t = d.totals;
  const tiles = $("by-tiles");
  tiles.replaceChildren();
  for (const [v, l] of [
    [num(t.buyers, 0), "customers who bought"],
    [dash(t.repeatRate, (x) => x + "%"), `came back (${t.repeatBuyers})`],
    [dash(t.ordersPerBuyer, (x) => num(x, 1)), "orders per customer"],
    [dash(t.avgDaysBetween, (x) => num(x, 1) + " days"), "between two orders"],
  ]) {
    const tile = el("div", null, "sl-tile");
    tile.append(el("b", v), el("span", l));
    tiles.append(tile);
  }
  table("by-best", ["Customer", "Orders", "Spent", "Last order"], d.bestCustomers.map((c) => [c.label, c.orders, money(c.spent, cur), c.lastOrderAt ? String(c.lastOrderAt).slice(0, 10) : "n/a"]));
  table("by-top", ["Product", "Units", "Customers", "Bought again"], d.topProducts.map((p) => [p.name, p.units, p.buyers, p.repeatBuyers]));
  table("by-pairs", ["Together", "Orders"], d.boughtTogether.map((p) => [`${p.a} + ${p.b}`, p.orders]));
  $("by-recs").checked = !!d.history_recs;
  $("by-sub").textContent = `${d.from} to ${d.to}, ${cur}. Only placed orders that were not cancelled or refunded count.`;
}

async function loadBuying() {
  try {
    const qs = new URLSearchParams({ days: $("by-range").value });
    if (data && data.currency) qs.set("currency", data.currency);
    const d = await apiFetch(`/api/reports/buying?${qs}`);
    if (d.enabled) renderBuying(d);
  } catch (err) {
    $("by-sub").textContent = "Buying habits could not load: " + err.message;
  }
}
$("by-range").addEventListener("change", loadBuying);
const buyingFile = (what) => `bizmate-buying-${what}-${buying.from}-to-${buying.to}-${buying.currency}.csv`;
$("by-csv-best").addEventListener("click", () => buying && download(buyingFile("best-customers"), buyingBestCsv(buying)));
$("by-csv-products").addEventListener("click", () => buying && download(buyingFile("products"), buyingProductsCsv(buying)));
$("by-csv-pairs").addEventListener("click", () => buying && download(buyingFile("bought-together"), buyingPairsCsv(buying)));
$("by-recs").addEventListener("change", async () => {
  const box = $("by-recs");
  const want = box.checked;
  box.disabled = true;
  try {
    await apiFetch("/api/commerce-settings", { method: "PATCH", body: { history_recs: want } });
  } catch (err) {
    box.checked = !want;
    $("sl-error").textContent = err.message;
    $("sl-error").classList.add("visible");
  }
  box.disabled = false;
});

const file = (what) => `bizmate-sales-${what}-${data.from}-to-${data.to}-${data.currency}.csv`;
$("sl-range").addEventListener("change", () => load(""));
$("sl-currency").addEventListener("change", () => load($("sl-currency").value));
$("sl-refresh").addEventListener("click", () => load($("sl-currency").value));
$("sl-csv-days").addEventListener("click", () => data && download(file("days"), daysCsv(data)));
$("sl-csv-products").addEventListener("click", () => data && download(file("products"), productsCsv(data)));
$("sl-csv-orders").addEventListener("click", async () => {
  if (!data) return;
  try {
    const qs = new URLSearchParams({ days: $("sl-range").value, currency: data.currency });
    const d = await apiFetch(`/api/reports/sales/orders?${qs}`);
    download(file("orders"), ordersCsv(d));
    if (d.truncated) {
      $("sl-error").textContent = "The file has the newest 5000 orders. Pick a shorter range to get the rest.";
      $("sl-error").classList.add("visible");
    }
  } catch (err) {
    $("sl-error").textContent = err.message;
    $("sl-error").classList.add("visible");
  }
});

onAuthStateChanged(getAuth(), (user) => {
  if (!user) return (window.location.href = "../login.html");
  load("");
});
