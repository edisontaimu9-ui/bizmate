import { HttpError } from "./http.js";
import { planFor } from "./planLimits.js";

// G4b-4: features a plan does or does not include (subscription_plans.features).
// Blocks turning on and using a feature. Nothing is deleted, and turning things off or
// deleting is always allowed. Fails open: no plan, a missing flag or a failed lookup
// never blocks.

const LABEL = {
  orders: "orders",
  stock: "stock management",
  followups: "automated follow-ups",
  payment_reminders: "payment reminders",
  campaigns: "campaigns",
  automations: "automated responses (keyword rules and flows)",
  catalogue_import: "catalogue import",
  manager_role: "the manager role",
  sales: "sales analytics",
  advanced: "advanced analytics",
  api: "the developer API",
};
const LEVELS = ["none", "basic", "sales", "advanced"];

// name is a feature flag, or an analytics level ("sales" or "advanced").
export function planHas(plan, name) {
  const f = (plan && plan.features) || {};
  if (name === "sales" || name === "advanced") {
    const have = LEVELS.indexOf(f.analytics);
    return have < 0 || have >= LEVELS.indexOf(name);
  }
  return f[name] !== false;
}

export function featureMessage(plan, name) {
  return `Your ${plan.name} plan does not include ${LABEL[name] || name}. Your existing data is kept. Open Plan and billing to choose a bigger plan.`;
}

export async function hasFeature(env, businessId, name) {
  return planHas(await planFor(env, businessId), name);
}

export async function assertFeature(env, businessId, name) {
  const plan = await planFor(env, businessId);
  if (!planHas(plan, name)) throw new HttpError(featureMessage(plan, name), 409);
}

// Commerce settings as the plan allows them. The stored row is not changed, so everything
// comes back when the plan grows.
export async function gateCommerce(env, businessId, row) {
  if (!row || !row.enabled) return row;
  const plan = await planFor(env, businessId);
  if (!planHas(plan, "orders")) return { ...row, enabled: false, chat_orders: false, browse_enabled: false, browse_meta: false };
  return row;
}

// Settings that need a feature. Only a change from off to on is refused, so saving a form
// that still holds an old "on" value works after a downgrade.
const SETTING_NEEDS = {
  enabled: "orders",
  stock_auto: "stock",
  stock_notify: "stock",
  low_stock_threshold: "stock",
  cart_nudge_enabled: "followups",
  followup_enabled: "followups",
  remind_enabled: "payment_reminders",
  history_recs: "advanced",
};

export async function assertSettingsAllowed(env, businessId, patch, existing) {
  const turningOn = Object.keys(SETTING_NEEDS).filter((k) => patch[k] && !(existing && existing[k]));
  if (!turningOn.length) return;
  const plan = await planFor(env, businessId);
  const blocked = turningOn.find((k) => !planHas(plan, SETTING_NEEDS[k]));
  if (blocked) throw new HttpError(featureMessage(plan, SETTING_NEEDS[blocked]), 409);
}

// For the tick's claim statements: false only when the business's plan says the flag is off.
// column and flag are constants from our own code, never user input.
export function planAllowsSql(column, flag) {
  return `not exists (select 1 from subscriptions gs join subscription_plans gp on gp.id = gs.plan_id where gs.business_id = ${column} and gp.features->>'${flag}' = 'false')`;
}
