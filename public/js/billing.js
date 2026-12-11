import { firebaseConfig } from "./firebase-config.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { apiFetch } from "./api.js";

if (getApps().length === 0) initializeApp(firebaseConfig);

// G1: plan and billing, owner only (the API answers 403 to everyone else). All text goes in with textContent.

const $ = (id) => document.getElementById(id);
const STATUS = { trial: "Free trial", active: "Active", grace: "Payment due", free: "Free", suspended: "Suspended" };

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined && text !== null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}
export const price = (p) => (Number(p.price) > 0 ? `${p.currency} ${Number(p.price).toLocaleString("en-GB")} a month` : "Free");
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }) : "");

export function currentText(s, now = Date.now()) {
  if (!s) return "No plan yet.";
  const end = s.current_period_end ? new Date(s.current_period_end).getTime() : null;
  if (s.status === "trial") return end && end < now ? `Your free trial of ${s.plan.name} ended on ${day(s.current_period_end)}.` : `Free trial of ${s.plan.name} until ${day(s.current_period_end)}.`;
  if (s.status === "active") return `${s.plan.name}, ${price(s.plan)}. Paid until ${day(s.current_period_end)}.`;
  if (s.status === "grace") return `${s.plan.name}. Payment was due on ${day(s.current_period_end)}. Pay by ${day(s.grace_period_end)} to keep it.`;
  if (s.status === "suspended") return "This business is suspended. Contact BizMate support.";
  return "Free plan.";
}

export function render(d) {
  const s = d.subscription;
  $("bl-status").textContent = s ? STATUS[s.status] || s.status : "";
  $("bl-current").replaceChildren(el("div", currentText(s), "bl-sub"));
  const plans = $("bl-plans");
  plans.replaceChildren();
  for (const p of d.plans || []) {
    const card = el("div", null, "bl-plan" + (s && s.plan.id === p.id ? " current" : ""));
    card.append(el("h4", p.name + (s && s.plan.id === p.id ? " (your plan)" : "")), el("div", price(p), "bl-price"), el("div", p.description, "bl-sub"));
    const ul = el("ul");
    for (const h of Array.isArray(p.highlights) ? p.highlights : []) ul.append(el("li", h));
    card.append(ul);
    plans.append(card);
  }
  const t = $("bl-payments");
  t.replaceChildren();
  if (!d.payments || !d.payments.length) {
    t.append(el("tr")).append(el("td", "No payments yet."));
  } else {
    const h = el("tr");
    for (const x of ["Date", "Plan", "Amount", "Status"]) h.append(el("th", x));
    t.append(h);
    for (const p of d.payments) {
      const r = el("tr");
      r.append(el("td", day(p.paid_at || p.created_at)), el("td", p.plan_name), el("td", `${p.currency} ${Number(p.amount).toLocaleString("en-GB")}`), el("td", p.status === "failed" && p.reason ? `failed: ${p.reason}` : p.status));
      t.append(r);
    }
  }
  $("bl-main").style.display = "";
}

async function load() {
  try {
    render(await apiFetch("/api/billing"));
  } catch (err) {
    $("bl-error").textContent = /role/i.test(err.message) ? "Only the business owner can see the plan and billing." : err.message;
  }
}

if (typeof window !== "undefined" && !window.__BILLING_TEST__) load();
