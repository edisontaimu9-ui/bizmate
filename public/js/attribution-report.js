import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// K1: Campaigns by source card on the Team page (owner and manager). Text goes in with textContent.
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
const money = (list) => (list.length ? list.map((r) => `${r.currency} ${Number(r.total).toLocaleString("en-GB")} (${r.orders})`).join(", ") : "-");

function campaignBlock(c) {
  const box = el("div");
  box.append(el("div", c.label, "tm-name"), el("div", c.type_label, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  const rows = [
    ["New customers", String(c.customers)],
    ["Chats", String(c.chats)],
    ["Leads", `${c.leads} (${pc(c.lead_rate)})${c.hot ? `, ${c.hot} hot` : ""}`],
    ["First orders", `${c.ordered} (${pc(c.order_rate)})`],
    ["First order money", money(c.first_order_money)],
  ];
  if (c.top_page) rows.push(["Top page", `${c.top_page} (${c.top_page_customers})`]);
  for (const [a, b] of rows) g.append(el("span", a), el("span", b));
  box.append(g);
  return box;
}

function render() {
  const t = data.totals;
  $("kc-tiles").replaceChildren(
    tile(t.customers, "New customers"),
    tile(t.chats, "Chats"),
    tile(t.leads, "Leads"),
    tile(t.ordered, "First orders"),
    tile(pc(t.order_rate), "Ordered")
  );
  const parts = [];
  if (!data.campaigns.length) {
    parts.push(el("div", "No new customers in this range.", "tm-sub"));
  } else {
    parts.push(el("div", `First order money, all campaigns: ${money(t.first_order_money)}`, "tm-sub"));
    for (const c of data.campaigns) parts.push(campaignBlock(c));
    if (data.more_campaigns) parts.push(el("div", `Only the ${data.max_campaigns} largest are listed. The tiles above count everyone.`, "tm-sub"));
  }
  $("kc-detail").replaceChildren(...parts);
  $("kc-note").textContent =
    `${data.from} to ${data.to}, Malawi days. A new customer is a profile first seen in the range, grouped by where they FIRST came from (never overwritten). ` +
    `An ad is told apart by the ad id Meta sends, else its headline. A website visit by its utm_campaign with utm_source and utm_medium. A Telegram link by its code. ` +
    `Customers who wrote by themselves are Direct; customers from before source tracking are Not known. Contacts you import or add are first seen the day you add them. ` +
    `Chats are chats those customers started in the range. Leads are customers a flow has labelled hot, warm or cold. ` +
    `A first order is the first purchase the customer has made so far (placed, not cancelled or refunded, a cart is not); the number in brackets is how many. ` +
    `Money is per currency, never added across currencies. Counts and money only, no names, numbers or message text.`;
  $("kc-csv").disabled = false;
}

async function load() {
  $("kc-error").textContent = "";
  $("kc-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/attribution?days=${encodeURIComponent($("kc-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("kc-csv").disabled = true;
    $("kc-tiles").replaceChildren();
    $("kc-detail").replaceChildren();
    $("kc-error").textContent = err && err.message ? err.message : String(err);
    $("kc-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("kc-csv").addEventListener("click", () => {
  if (!data) return;
  const rows = [[
    "Source", "Campaign", "Ad id", "Ad headline", "UTM campaign", "UTM source", "UTM medium", "Link code",
    "New customers", "Chats", "Leads", "Hot leads", "Lead %", "First orders", "Ordered %", "Currency", "First orders in currency", "First order money", "Top page",
  ]];
  for (const c of data.campaigns) {
    const head = [c.type_label, c.label, c.ad_id, c.ad_headline, c.campaign, c.utm_source, c.utm_medium, c.link_code, c.customers, c.chats, c.leads, c.hot, c.lead_rate, c.ordered, c.order_rate];
    if (!c.first_order_money.length) rows.push([...head, "", "", "", c.top_page]);
    else c.first_order_money.forEach((m, i) => rows.push(i ? [...head.slice(0, 8), "", "", "", "", "", "", "", m.currency, m.orders, m.total, ""] : [...head, m.currency, m.orders, m.total, c.top_page]));
  }
  const t = data.totals;
  rows.push([], ["Everyone in the range", "", "", "", "", "", "", "", t.customers, t.chats, t.leads, t.hot, t.lead_rate, t.ordered, t.order_rate]);
  for (const m of t.first_order_money) rows.push(["", "", "", "", "", "", "", "", "", "", "", "", "", "", "", m.currency, m.orders, m.total]);
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-campaigns-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("kc-range").addEventListener("change", load);
$("kc-refresh").addEventListener("click", load);
load();
