import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { createCheckout, paychanguConfigured, paychanguTestMode } from "./paychangu.js";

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
