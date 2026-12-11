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

// A paid plan can be bought only when online payment is switched on and the business is not suspended.
export function canPay(d, p) {
  return !!(d && d.checkout && d.checkout.enabled && Number(p.price) > 0 && !(d.subscription && d.subscription.status === "suspended"));
}

export function introText(d) {
  const base = "Billed monthly in MWK. WhatsApp charges from Meta are not included. ";
  if (!d || !d.checkout || !d.checkout.enabled) return base + "Paying online is coming soon.";
  return base + (d.checkout.test_mode ? "Test mode: no real money is taken. " : "") + "Your plan changes only after PayChangu confirms the payment.";
}

export function backNote(code) {
  if (code === "checking") return "Back from PayChangu. Your plan changes only after PayChangu confirms the payment. Check the payment history below.";
  if (code === "cancelled") return "The payment was not completed. You have not been charged for a plan change.";
  return "";
}

export function render(d) {
  const s = d.subscription;
  $("bl-intro").textContent = introText(d);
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
    if (canPay(d, p)) {
      const b = el("button", s && s.plan.id === p.id && s.status !== "trial" ? `Renew ${p.name}` : `Choose ${p.name}`, "bl-pay");
      b.type = "button";
      b.addEventListener("click", () => pay(p.id, b));
      card.append(b);
    }
    plans.append(card);
  }
  const t = $("bl-payments");
  t.replaceChildren();
  if (!d.payments || !d.payments.length) {
    const r = el("tr");
    r.append(el("td", "No payments yet."));
    t.append(r);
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

let busy = false;
async function pay(planId, btn) {
  if (busy) return;
  busy = true;
  $("bl-error").textContent = "";
  btn.disabled = true;
  btn.textContent = "Opening PayChangu...";
  try {
    const r = await apiFetch("/api/billing/checkout", { method: "POST", body: { plan_id: planId } });
    if (r && typeof r.checkout_url === "string" && /^https:\/\//.test(r.checkout_url)) {
      window.location.href = r.checkout_url;
      return;
    }
    throw new Error("Could not start the payment");
  } catch (err) {
    $("bl-error").textContent = err.message;
    btn.disabled = false;
    btn.textContent = "Try again";
    busy = false;
  }
}

async function load() {
  try {
    render(await apiFetch("/api/billing"));
  } catch (err) {
    $("bl-error").textContent = /role/i.test(err.message) ? "Only the business owner can see the plan and billing." : err.message;
  }
}

function showBackNote() {
  const code = new URLSearchParams(location.search).get("back");
  const text = backNote(code);
  if (text) $("bl-back").textContent = text;
  if (code) history.replaceState(null, "", location.pathname);
}

if (typeof window !== "undefined" && !window.__BILLING_TEST__) {
  showBackNote();
  load();
}
