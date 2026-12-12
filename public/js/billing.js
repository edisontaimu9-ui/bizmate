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
  return s.current_period_end ? `Free plan. Your last plan ended on ${day(s.current_period_end)}.` : "Free plan.";
}

// A short line under the current plan: act soon (7 days or less left), or how to come back from Free.
export function renewHint(s, now = Date.now()) {
  if (!s || !s.current_period_end) return "";
  const end = new Date(s.current_period_end).getTime();
  if ((s.status === "trial" || s.status === "active") && end > now && end - now <= 7 * 86400000) {
    return s.status === "trial" ? `Choose a plan before ${day(s.current_period_end)} so your features stay on.` : `Renew before ${day(s.current_period_end)} so your features stay on.`;
  }
  if (s.status === "free") return "Choose a plan below to switch your features back on.";
  return "";
}

// A paid plan can be bought only when online payment is switched on and the business is not suspended.
export function canPay(d, p) {
  return !!(d && d.checkout && d.checkout.enabled && Number(p.price) > 0 && !(d.subscription && d.subscription.status === "suspended"));
}

export function hasPending(d) {
  return !!(d && Array.isArray(d.payments) && d.payments.some((p) => p.status === "pending"));
}

export function checkText(results) {
  const r = Array.isArray(results) ? results : [];
  if (r.includes("paid")) return "Payment confirmed. Your plan is updated.";
  if (r.includes("failed")) return "PayChangu says the payment did not go through. You can choose a plan and try again.";
  if (r.includes("mismatch")) return "The payment could not be matched. Contact BizMate support.";
  if (r.includes("unavailable")) return "PayChangu could not be reached. Try again in a minute.";
  if (!r.length) return "Nothing to check right now. Try again in a few seconds.";
  return "PayChangu has not confirmed the payment yet. If you paid, wait a minute and check again.";
}

// Nothing left to check usually means the webhook already confirmed the payment: say so.
export function resultText(results, billing) {
  const latest = billing && Array.isArray(billing.payments) ? billing.payments[0] : null;
  if (!(results && results.length) && latest && latest.status === "paid") return checkText(["paid"]);
  return checkText(results);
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

// G4b-5: "12 of 300" lines for the current plan.
const USAGE = [["ai_replies", "AI replies this month"], ["products", "Catalogue items"], ["staff", "Staff accounts and open invites"], ["numbers", "WhatsApp numbers"]];

export function usageLines(usage) {
  if (!usage) return [];
  const n = (x) => Number(x).toLocaleString("en-GB");
  return USAGE.filter(([k]) => usage[k]).map(([k, label]) => {
    const { used, limit } = usage[k];
    const none = limit === null || limit === undefined;
    const note = none ? "" : used > limit ? "Over the limit" : used >= limit ? "Limit reached" : "";
    return { label, text: none ? n(used) : `${n(used)} of ${n(limit)}`, note, percent: none ? 0 : limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100 };
  });
}

function renderUsage(usage) {
  const lines = usageLines(usage);
  $("bl-usage-card").style.display = lines.length ? "" : "none";
  $("bl-usage").replaceChildren(...lines.map((u) => {
    const row = el("div", null, "bl-use");
    const bar = el("div", null, "bl-bar");
    const fill = el("span", null, u.note ? "full" : "");
    fill.style.width = u.percent + "%";
    bar.append(fill);
    row.append(el("div", `${u.label}: ${u.text}${u.note ? ". " + u.note : ""}`, "bl-sub"), bar);
    return row;
  }));
}

export function render(d) {
  renderUsage(d.usage);
  const s = d.subscription;
  $("bl-intro").textContent = introText(d);
  $("bl-status").textContent = s ? STATUS[s.status] || s.status : "";
  $("bl-current").replaceChildren(el("div", currentText(s), "bl-sub"));
  const hint = renewHint(s);
  if (hint) $("bl-current").append(el("div", hint, "bl-sub"));
  if (hasPending(d)) {
    const cb = el("button", "Check payment", "bl-pay bl-check");
    cb.type = "button";
    cb.addEventListener("click", () => checkNow(cb));
    $("bl-current").append(cb, el("div", "", "bl-sub bl-checkmsg"));
  }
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

// Asks the Worker to verify this business's open payments with PayChangu. The Worker, not this page,
// decides whether a plan changes. Returns the results list.
async function runCheck() {
  const r = await apiFetch("/api/billing/check", { method: "POST", body: {} });
  if (r && r.billing) render(r.billing);
  return { results: (r && r.results) || [], billing: r && r.billing };
}

async function checkNow(btn) {
  btn.disabled = true;
  btn.textContent = "Checking...";
  $("bl-error").textContent = "";
  try {
    const { results, billing } = await runCheck();
    const text = resultText(results, billing);
    const msg = $("bl-current").querySelector(".bl-checkmsg");
    if (msg) msg.textContent = text;
    else $("bl-back").textContent = text;
  } catch (err) {
    $("bl-error").textContent = err.message;
    btn.disabled = false;
    btn.textContent = "Check payment";
  }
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Right after PayChangu sends the customer back: show the page, then ask the Worker to verify, up to 3 times 5 s apart.
async function loadAfterReturn() {
  await load();
  for (let i = 0; i < 3; i++) {
    await sleep(i === 0 ? 1500 : 5000);
    try {
      const { results, billing } = await runCheck();
      if (!results.length || !results.includes("pending")) {
        $("bl-back").textContent = resultText(results, billing);
        return;
      }
    } catch {
      return;
    }
  }
  $("bl-back").textContent = checkText(["pending"]);
}

if (typeof window !== "undefined" && !window.__BILLING_TEST__) {
  const returning = new URLSearchParams(location.search).get("back") === "checking";
  showBackNote();
  if (returning) loadAfterReturn();
  else load();
}
