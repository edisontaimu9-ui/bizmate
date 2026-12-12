import { usedOf, limitOf } from "./planLimits.js";
import { monthStart } from "./aiUsage.js";
import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { createCheckout, verifyPayment, paychanguConfigured, paychanguTestMode } from "./paychangu.js";
import { pushToBusiness } from "./webpush.js";
import { aiLimitBellAlert } from "./aiUsage.js";

// G1: BizMate's own plans and each business's subscription (BizMate is the merchant here).
// Read only in G1: nothing is charged and no limit is enforced yet (G2 to G4b).
// Prices always come from subscription_plans, never from the browser.

export const TRIAL_PLAN = "business";
export const TRIAL_DAYS = 30;

// One row per business. A business that has none (signed up after db/g1.sql ran)
// gets its one 30 day Business trial here. The unique business_id makes this run
// at most once, so a second trial can never happen.
export async function ensureSubscription(env, businessId) {
  await query(
    env,
    `INSERT INTO subscriptions (business_id, plan_id, status, trial_used, started_at, current_period_start, current_period_end)
     SELECT $1, p.id, 'trial', true, now(), now(), now() + make_interval(days => $2::int)
     FROM subscription_plans p WHERE p.code = $3
     ON CONFLICT (business_id) DO NOTHING`,
    [businessId, TRIAL_DAYS, TRIAL_PLAN]
  );
  const rows = await query(
    env,
    `SELECT s.id AS subscription_id, s.status, s.trial_used, s.started_at, s.current_period_start, s.current_period_end, s.grace_period_end,
            p.id AS plan_id, p.code AS plan_code, p.name AS plan_name, p.price, p.currency, p.limits, p.features
     FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
     WHERE s.business_id = $1`,
    [businessId]
  );
  return rows[0] || null;
}

export async function listPlans(env) {
  return query(
    env,
    `SELECT id, code, name, description, price, currency, billing_interval, limits, features, highlights
     FROM subscription_plans WHERE active ORDER BY sort, price`
  );
}

export async function listPayments(env, businessId, limit = 24) {
  return query(
    env,
    `SELECT sp.tx_ref, sp.amount, sp.currency, sp.status, sp.reason, sp.paid_at, sp.created_at, p.name AS plan_name
     FROM subscription_payments sp JOIN subscription_plans p ON p.id = sp.plan_id
     WHERE sp.business_id = $1 ORDER BY sp.created_at DESC LIMIT ${Math.max(1, Math.min(100, Number(limit) || 24))}`,
    [businessId]
  );
}

// G4b-5: what the business has used against its plan. A missing limit is null. Never breaks the page.
async function usageSummary(env, businessId, sub) {
  if (!sub) return null;
  try {
    const plan = { limits: sub.limits || {} };
    const [numbers, staff, products, ai] = await Promise.all([
      usedOf(env, businessId, "numbers"),
      usedOf(env, businessId, "staff"),
      usedOf(env, businessId, "products"),
      query(env, "SELECT replies FROM ai_usage WHERE business_id = $1 AND month = $2", [businessId, monthStart()]),
    ]);
    const item = (kind, used) => ({ used, limit: limitOf(plan, kind) });
    return {
      ai_replies: item("ai_replies", Number((ai[0] && ai[0].replies) || 0)),
      products: item("products", products),
      staff: item("staff", staff),
      numbers: item("numbers", numbers),
    };
  } catch (err) {
    console.error("usage summary failed", err instanceof Error ? err.message : String(err));
    return null;
  }
}

export async function billingSummary(env, businessId) {
  const sub = await ensureSubscription(env, businessId);
  const [plans, payments] = await Promise.all([listPlans(env), listPayments(env, businessId)]);
  return {
    subscription: sub && {
      status: sub.status,
      plan: { id: sub.plan_id, code: sub.plan_code, name: sub.plan_name, price: sub.price, currency: sub.currency, limits: sub.limits, features: sub.features },
      trial_used: sub.trial_used,
      started_at: sub.started_at,
      current_period_start: sub.current_period_start,
      current_period_end: sub.current_period_end,
      grace_period_end: sub.grace_period_end,
    },
    plans,
    payments,
    usage: await usageSummary(env, businessId, sub),
    checkout: { enabled: paychanguConfigured(env), test_mode: paychanguTestMode(env) },
  };
}

// G2: start a plan payment (BizMate is the merchant, BizMate's own PayChangu key).
// Nothing is activated here. A payment row is created as pending and the owner is
// sent to PayChangu. Only a verified payment may change the plan (G3).
export const PENDING_MINUTES = 30;
const MAX_STARTS_PER_HOUR = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,200}\.[^@\s]{2,}$/;

export function newTxRef() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "bz-sub-" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function splitName(name) {
  const parts = String(name || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  return { first: parts[0] || "BizMate", last: parts.slice(1).join(" ") || "Business" };
}

export async function startCheckout(env, { businessId, email, planId, apiOrigin, appOrigin }) {
  if (!paychanguConfigured(env)) throw new HttpError("Online payment is not set up yet", 503);
  if (typeof planId !== "string" || !UUID_RE.test(planId)) throw new HttpError("Choose a plan", 422);
  if (typeof email !== "string" || !EMAIL_RE.test(email)) throw new HttpError("Your account has no email address. Add one, then try again.", 422);

  const sub = await ensureSubscription(env, businessId);
  if (!sub) throw new HttpError("Billing is not set up yet", 503);
  if (sub.status === "suspended") throw new HttpError("This business is suspended. Contact BizMate support.", 403);

  const plans = await query(env, `SELECT id, name, price, currency FROM subscription_plans WHERE id = $1 AND active`, [planId]);
  const plan = plans[0];
  if (!plan) throw new HttpError("That plan is not available", 404);
  if (!(Number(plan.price) > 0)) throw new HttpError("The Free plan does not need a payment", 422);

  const recent = await query(env, `SELECT count(*) AS n FROM subscription_payments WHERE business_id = $1 AND created_at > now() - interval '1 hour'`, [businessId]);
  if (Number(recent[0] && recent[0].n) >= MAX_STARTS_PER_HOUR) throw new HttpError("Too many payment attempts. Try again in an hour.", 429);

  // A stale or different-plan pending payment is closed first. If it was paid after all,
  // G3 still claims it from "expired" when PayChangu confirms it.
  await query(
    env,
    `UPDATE subscription_payments SET status = 'expired', reason = 'replaced or timed out', updated_at = now()
     WHERE business_id = $1 AND status = 'pending' AND (plan_id <> $2 OR created_at < now() - make_interval(mins => $3::int))`,
    [businessId, planId, PENDING_MINUTES]
  );

  // Double tap: reuse the open checkout for the same plan.
  const open = await query(
    env,
    `SELECT tx_ref, checkout_url FROM subscription_payments
     WHERE business_id = $1 AND plan_id = $2 AND status = 'pending' AND checkout_url IS NOT NULL
       AND created_at > now() - make_interval(mins => $3::int) ORDER BY created_at DESC LIMIT 1`,
    [businessId, planId, PENDING_MINUTES]
  );
  if (open[0]) return { checkout_url: open[0].checkout_url, tx_ref: open[0].tx_ref, reused: true };

  const txRef = newTxRef();
  try {
    await query(
      env,
      `INSERT INTO subscription_payments (business_id, subscription_id, plan_id, tx_ref, amount, currency, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')`,
      [businessId, sub.subscription_id, plan.id, txRef, plan.price, plan.currency]
    );
  } catch (err) {
    if (/subscription_payments_one_pending/.test(String(err && err.message))) {
      throw new HttpError("A payment is being set up. Wait a moment and try again.", 409);
    }
    throw err;
  }

  const biz = await selectOne(env, "businesses", { id: businessId });
  const name = splitName(biz && biz.name);
  let url;
  try {
    url = await createCheckout(env, {
      amount: plan.price,
      currency: plan.currency,
      tx_ref: txRef,
      email,
      first_name: name.first,
      last_name: name.last,
      callback_url: `${apiOrigin}/billing/callback`,
      return_url: `${apiOrigin}/billing/return`,
      title: `BizMate ${plan.name} plan`,
      description: `One month of the BizMate ${plan.name} plan`,
      meta: { app: "bizmate", kind: "plan" },
    });
  } catch (err) {
    await query(env, `UPDATE subscription_payments SET status = 'failed', reason = 'could not start checkout', updated_at = now() WHERE tx_ref = $1 AND status = 'pending'`, [txRef]);
    throw err;
  }
  await query(env, `UPDATE subscription_payments SET checkout_url = $2, updated_at = now() WHERE tx_ref = $1 AND status = 'pending'`, [txRef, url]);
  return { checkout_url: url, tx_ref: txRef, reused: false };
}

// ---------------------------------------------------------------------------------------------
// G3: confirming a payment and activating the plan.
// The ONLY way a plan changes from a payment: PayChangu says (verify-payment, BizMate's own key)
// that this tx_ref succeeded with the right currency and at least the expected amount. A redirect,
// a webhook body or a button click is never enough on its own. Safe to run any number of times:
// one conditional statement claims the payment and extends the subscription together.

const day = (d) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Blantyre" }) : "");

// The period starts where the current one ends when the SAME plan is paid before it runs out
// (no days are lost, for a paid month or a trial); any other case starts now with a fresh month
// (an upgrade, a downgrade, a lapsed or free business: no proration in this version).
const BASE = `CASE WHEN s.plan_id = c.plan_id AND s.status IN ('trial', 'active', 'grace') AND s.current_period_end > now() THEN s.current_period_end ELSE now() END`;

export const ACTIVATE_SQL = `WITH claimed AS (
  UPDATE subscription_payments
     SET status = 'paid', reason = NULL, paychangu_reference = $2, verified_at = now(), paid_at = now(), updated_at = now()
   WHERE tx_ref = $1 AND status IN ('pending', 'expired', 'failed')
  RETURNING business_id, plan_id
), ext AS (
  UPDATE subscriptions s
     SET plan_id = c.plan_id, status = 'active', trial_used = true,
         current_period_start = ${BASE},
         current_period_end = ${BASE} + interval '1 month',
         grace_period_end = NULL, updated_at = now()
    FROM claimed c
   WHERE s.business_id = c.business_id AND s.status <> 'suspended'
  RETURNING s.business_id
)
SELECT (SELECT count(*) FROM claimed) AS claimed, (SELECT count(*) FROM ext) AS extended`;

export async function ownerNote(env, businessId, body, tag) {
  try {
    const b = await selectOne(env, "businesses", { id: businessId });
    if (!b || !b.owner_uid) return;
    await pushToBusiness(env, businessId, { body, url: "/pages/billing.html", tag, toUid: b.owner_uid }); // never throws
  } catch (err) {
    console.error("billing push failed", err instanceof Error ? err.message : String(err));
  }
}

// Marks a payment failed (only while it is still open) and tells the owner once.
async function failPayment(env, txRef, businessId, reason, message) {
  const rows = await query(
    env,
    `UPDATE subscription_payments SET status = 'failed', reason = $2, updated_at = now()
     WHERE tx_ref = $1 AND status IN ('pending', 'expired') RETURNING id`,
    [txRef, reason]
  );
  if (rows[0]) await ownerNote(env, businessId, message, "billing-failed");
  return !!rows[0];
}

// Returns { result }: unknown | already_paid | pending | paid | failed | mismatch.
// Throws HttpError(502) when PayChangu cannot be reached (nothing is changed then).
export async function settlePayment(env, txRef) {
  const pay = (await query(env, `SELECT business_id, plan_id, amount, currency, status FROM subscription_payments WHERE tx_ref = $1`, [txRef]))[0];
  if (!pay) return { result: "unknown" };
  if (pay.status === "paid") return { result: "already_paid" };

  const v = await verifyPayment(env, txRef);
  const touch = () => query(env, `UPDATE subscription_payments SET updated_at = now() WHERE tx_ref = $1 AND status = 'pending'`, [txRef]);
  if (v.state === "not_found" || v.state === "pending") {
    await touch();
    return { result: "pending" };
  }
  if (v.tx_ref !== txRef) {
    await failPayment(env, txRef, pay.business_id, "reference mismatch", "A plan payment could not be matched. Contact BizMate support.");
    return { result: "mismatch" };
  }
  if (v.state === "failed") {
    const changed = await failPayment(env, txRef, pay.business_id, "payment failed at PayChangu", "Your plan payment did not go through. Open Plan and billing to try again.");
    return { result: changed || pay.status === "failed" ? "failed" : "pending" };
  }
  // v.state === "paid": check it is the right money before anything is activated.
  if (String(env.PAYCHANGU_MODE || "").toLowerCase() === "live" && v.mode === "test") {
    await failPayment(env, txRef, pay.business_id, "test payment on the live account", "A test payment cannot activate a plan. Contact BizMate support.");
    return { result: "mismatch" };
  }
  if (v.currency !== String(pay.currency).toUpperCase() || v.amount === null || !(v.amount >= Number(pay.amount))) {
    await failPayment(env, txRef, pay.business_id, "amount or currency did not match", "A plan payment could not be matched. Contact BizMate support.");
    return { result: "mismatch" };
  }
  const row = (await query(env, ACTIVATE_SQL, [txRef, v.reference || null]))[0] || {};
  if (!Number(row.claimed)) return { result: "already_paid" }; // another call claimed it first
  if (Number(row.extended)) {
    const sub = await ensureSubscription(env, pay.business_id);
    await ownerNote(env, pay.business_id, `Payment received. Your ${sub ? sub.plan_name : "BizMate"} plan is active until ${day(sub && sub.current_period_end)}.`, "billing-paid");
  } else {
    console.error("billing: payment claimed but the subscription was not extended (suspended?)");
    await ownerNote(env, pay.business_id, "Payment received, but your plan could not be changed. Contact BizMate support.", "billing-paid");
  }
  return { result: "paid" };
}

// The owner's Check payment button (and the Billing page after PayChangu sends the customer back):
// verify this business's own open payments from the last day, newest first, at most 2.
export async function checkMyPayments(env, businessId) {
  if (!paychanguConfigured(env)) throw new HttpError("Online payment is not set up yet", 503);
  const rows = await query(
    env,
    `SELECT tx_ref FROM subscription_payments
     WHERE business_id = $1 AND status IN ('pending', 'expired') AND checkout_url IS NOT NULL
       AND created_at > now() - interval '1 day' AND updated_at < now() - interval '3 seconds'
     ORDER BY created_at DESC LIMIT 2`,
    [businessId]
  );
  const results = [];
  for (const r of rows) {
    try {
      results.push((await settlePayment(env, r.tx_ref)).result);
    } catch (err) {
      console.error("billing check failed", err instanceof Error ? err.message : String(err));
      results.push("unavailable");
    }
  }
  return results;
}

// The scheduler tick: open payments older than 10 minutes whose webhook may have been lost or delayed.
// At most 2 per tick, each checked again no sooner than 10 minutes later, for 3 hours.
export async function sweepSubscriptionPayments(env, limit = 2) {
  if (!paychanguConfigured(env)) return 0;
  const n = Math.max(1, Math.min(5, Number(limit) || 2));
  const rows = await query(
    env,
    `SELECT tx_ref FROM subscription_payments
     WHERE status = 'pending' AND checkout_url IS NOT NULL
       AND created_at < now() - interval '10 minutes' AND created_at > now() - interval '3 hours'
       AND updated_at < now() - interval '10 minutes'
     ORDER BY updated_at ASC LIMIT ${n}`
  );
  for (const r of rows) {
    try {
      await settlePayment(env, r.tx_ref);
    } catch (err) {
      console.error("billing sweep failed", err instanceof Error ? err.message : String(err));
    }
  }
  return rows.length;
}

// Owner only (the alerts route decides): the plan is about to end, is in grace, or just dropped to Free (derived from the
// subscription row, nothing stored; "at" is a fixed date so clearing the bell keeps it cleared), then failed plan payments.
export async function billingAlerts(env, businessId) {
  const out = [];
  try {
    const sub = (await query(
      env,
      `SELECT s.status, s.current_period_end AS period_end, s.grace_period_end, p.name AS plan_name,
         to_char((s.current_period_end - interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS soon_at,
         to_char(s.current_period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS end_at,
         to_char(coalesce(s.grace_period_end, s.current_period_end) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS dropped_at
       FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id WHERE s.business_id = $1`,
      [businessId]
    ))[0];
    if (sub && sub.period_end) {
      const end = new Date(sub.period_end).getTime();
      const now = Date.now();
      if ((sub.status === "trial" || sub.status === "active") && end > now && end - now <= 7 * 86400000) {
        out.push({ kind: "billing", title: `${sub.plan_name} ${sub.status === "trial" ? "free trial" : "plan"} ends ${day(sub.period_end)}`, detail: "Open Plan and billing to " + (sub.status === "trial" ? "choose a plan." : "renew."), at: sub.soon_at, href: "billing.html" });
      } else if (sub.status === "grace") {
        out.push({ kind: "billing", title: "Plan payment overdue", detail: `Pay by ${day(sub.grace_period_end)} to keep ${sub.plan_name}. After that the business moves to Free.`, at: sub.end_at, href: "billing.html" });
      } else if (sub.status === "free" && now - end < 14 * 86400000) {
        out.push({ kind: "billing", title: "Your business moved to the Free plan", detail: "Your data is kept. Choose a plan to switch features back on.", at: sub.dropped_at, href: "billing.html" });
      }
    }
  } catch (err) {
    console.error("billing alert failed", err instanceof Error ? err.message : String(err));
  }
  const failed = await billingFailedAlerts(env, businessId);
  return out.concat(await aiLimitBellAlert(env, businessId), failed); // G4b-3
}

async function billingFailedAlerts(env, businessId) {
  const rows = await query(
    env,
    `SELECT sp.reason, p.name AS plan_name, to_char(sp.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
     FROM subscription_payments sp JOIN subscription_plans p ON p.id = sp.plan_id
     WHERE sp.business_id = $1 AND sp.status = 'failed' AND sp.reason IN ('payment failed at PayChangu', 'amount or currency did not match', 'reference mismatch', 'test payment on the live account')
       AND sp.updated_at > now() - interval '7 days' ORDER BY sp.updated_at DESC LIMIT 3`,
    [businessId]
  );
  return rows.map((r) => ({
    kind: "billing",
    title: `${r.plan_name} plan payment did not complete`,
    detail: r.reason === "payment failed at PayChangu" ? "PayChangu reported the payment as failed. Try again from Plan and billing." : "The payment could not be matched. Contact BizMate support.",
    at: r.at,
    href: "billing.html",
  }));
}
