import { query } from "./db.js";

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
    `SELECT s.status, s.trial_used, s.started_at, s.current_period_start, s.current_period_end, s.grace_period_end,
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
  };
}
