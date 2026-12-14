import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// J7: lead funnel card on the Team page (owner and manager). Text goes in with textContent.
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
const days = (v) => (v === null || v === undefined ? "-" : `${v} days`);

function line(g) {
  return `${g.ordered} of ${g.leads} ordered (${pc(g.order_rate)}), ${g.paid} paid` + (g.median_days === null ? "" : `, median ${days(g.median_days)}`);
}

function group(title, rows, empty) {
  const box = el("div");
  box.append(el("div", title, "tm-name"));
  if (!rows.length) box.append(el("div", empty, "tm-sub"));
  const g = el("div", undefined, "ar-grid");
  for (const r of rows) g.append(el("span", r.label + (r.avg_score === null ? "" : ` (avg score ${r.avg_score})`)), el("span", line(r)));
  box.append(g);
  return box;
}

function render() {
  const t = data.totals;
  $("lf-tiles").replaceChildren(
    tile(t.leads, "Leads"),
    tile(t.ordered, "Ordered"),
    tile(pc(t.order_rate), "Order rate"),
    tile(t.paid, "First order paid"),
    tile(t.median_days === null ? "-" : t.median_days, "Median days to order")
  );
  const money = data.first_order_value.map((v) => `${v.currency} ${v.total.toLocaleString("en-GB")} (${v.orders} orders)`).join(", ");
  $("lf-detail").replaceChildren(
    group("By label", data.by_status, "No leads in this range."),
    group("By where they first came from", data.by_source, "No leads in this range."),
    group("By channel", data.by_channel, "No leads in this range."),
    group("By flow", data.by_flow, "No leads in this range."),
    (() => {
      const box = el("div");
      box.append(el("div", "Speed and value", "tm-name"));
      const g = el("div", undefined, "ar-grid");
      g.append(
        el("span", "Ordered within 7 days"), el("span", `${t.within_7.ordered} of ${t.within_7.of} (${pc(t.within_7.rate)})`),
        el("span", "Ordered within 30 days"), el("span", `${t.within_30.ordered} of ${t.within_30.of} (${pc(t.within_30.rate)})`),
        el("span", "Had ordered before the label"), el("span", String(t.had_before)),
        el("span", "First order value"), el("span", money || "-")
      );
      box.append(g);
      return box;
    })()
  );
  $("lf-note").textContent =
    `${data.from} to ${data.to}. A lead is a customer a scored flow labelled in the range; only the latest label of a person is kept. ` +
    `Ordered means a placed order, not cancelled or refunded, made after the label (a cart is not an order). Paid means the first order is paid, cash on delivery is not. ` +
    `Rates are as of now, so recent leads may still order. The 7 and 30 day rates count only leads old enough to have had that long. ` +
    `Score numbers differ between flows, so use the label and the flow. Where they first came from is the first source the customer arrived by (older customers can be Not known). Counts only, no names or numbers.`;
  $("lf-csv").disabled = false;
}

async function load() {
  $("lf-error").textContent = "";
  $("lf-error").classList.remove("visible");
  try {
    data = await apiFetch(`/api/reports/leads?days=${encodeURIComponent($("lf-range").value)}`);
    render();
  } catch (err) {
    data = null;
    $("lf-csv").disabled = true;
    $("lf-tiles").replaceChildren();
    $("lf-detail").replaceChildren();
    $("lf-error").textContent = err && err.message ? err.message : String(err);
    $("lf-error").classList.add("visible");
  }
}

// A value starting with = + - @ would run as a formula in a spreadsheet, so it gets a leading '.
function cell(v) {
  let s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

$("lf-csv").addEventListener("click", () => {
  if (!data) return;
  const head = ["Leads", "Ordered", "Order rate %", "First order paid", "Paid rate %", "Had ordered before", "Average score", "Median days to order", "Ordered within 7 days", "Leads old enough for 7 days", "Ordered within 30 days", "Leads old enough for 30 days"];
  const row = (g) => [g.leads, g.ordered, g.order_rate, g.paid, g.paid_rate, g.had_before, g.avg_score, g.median_days, g.within_7.ordered, g.within_7.of, g.within_30.ordered, g.within_30.of];
  const rows = [["Group", "Value", ...head], ["All", "All leads", ...row(data.totals)]];
  const add = (name, list) => list.forEach((g) => rows.push([name, g.label, ...row(g)]));
  add("Label", data.by_status); add("First source", data.by_source); add("Channel", data.by_channel); add("Flow", data.by_flow);
  rows.push([], ["Currency", "First orders", "Total of first orders"], ...data.first_order_value.map((v) => [v.currency, v.orders, v.total]));
  const url = URL.createObjectURL(new Blob(["\uFEFF", rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }));
  const a = el("a");
  a.href = url;
  a.download = `bizmate-lead-funnel-${data.from}-to-${data.to}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

$("lf-range").addEventListener("change", load);
$("lf-refresh").addEventListener("click", load);
load();
