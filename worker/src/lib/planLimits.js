import { query } from "./db.js";
import { HttpError } from "./http.js";
import { ensureSubscription } from "./billing.js";

// G4b-1: plan limits for ADDING things (numbers, staff, catalogue items).
// Limits come from subscription_plans.limits through the business's own subscription row.
// Nothing is ever deleted: a business over a limit keeps its data and is only stopped
// from adding more. A missing limit means no limit. If billing is not set up yet (SQL
// not run) or the lookup fails, nothing is blocked: billing must never break the app.

const NOUN = {
  numbers: ["WhatsApp number", "WhatsApp numbers"],
  staff: ["staff account", "staff accounts"],
  products: ["catalogue item", "catalogue items"],
};

export async function planFor(env, businessId) {
  try {
    let rows = await query(
      env,
      `SELECT s.status, p.code, p.name, p.limits, p.features
         FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
        WHERE s.business_id = $1`,
      [businessId]
    );
    if (!rows.length) {
      const sub = await ensureSubscription(env, businessId);
      if (!sub) return null;
      rows = [{ status: sub.status, code: sub.plan_code, name: sub.plan_name, limits: sub.limits, features: sub.features }];
    }
    const r = rows[0];
    return { status: r.status, code: r.code, name: r.name, limits: r.limits || {}, features: r.features || {} };
  } catch (err) {
    console.error("Plan lookup failed, limits not applied:", err instanceof Error ? err.message : String(err));
    return null;
  }
}

export function limitOf(plan, kind) {
  if (!plan) return null;
  const n = Number(plan.limits && plan.limits[kind]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// What the business has now. Staff counts the owner, the team and open invites (an open
// invite is a seat that is about to be used).
export async function usedOf(env, businessId, kind) {
  if (kind === "numbers") {
    const [r] = await query(env, "SELECT count(*)::int AS n FROM whatsapp_numbers WHERE business_id = $1", [businessId]);
    return Number(r?.n || 0);
  }
  if (kind === "products") {
    const [r] = await query(env, "SELECT count(*)::int AS n FROM products WHERE business_id = $1", [businessId]);
    return Number(r?.n || 0);
  }
  if (kind === "staff") {
    const [r] = await query(
      env,
      `SELECT (SELECT count(*) FROM business_members WHERE business_id = $1)::int
            + (SELECT count(*) FROM team_invites WHERE business_id = $1 AND used_at IS NULL AND expires_at > now())::int AS n`,
      [businessId]
    );
    return Number(r?.n || 0);
  }
  throw new Error(`Unknown limit kind: ${kind}`);
}

export function limitMessage(plan, kind, limit) {
  const [one, many] = NOUN[kind];
  return `Your ${plan.name} plan allows ${limit} ${limit === 1 ? one : many}. Your existing data is kept. Open Plan and billing to choose a bigger plan.`;
}

// How many more can be added (Infinity when there is no limit).
export async function roomFor(env, businessId, kind, { countInvites = true } = {}) {
  const plan = await planFor(env, businessId);
  const limit = limitOf(plan, kind);
  if (limit === null) return { plan, limit: null, room: Infinity };
  let used = await usedOf(env, businessId, kind);
  if (kind === "staff" && !countInvites) {
    const [r] = await query(env, "SELECT count(*)::int AS n FROM business_members WHERE business_id = $1", [businessId]);
    used = Number(r?.n || 0);
  }
  return { plan, limit, room: Math.max(0, limit - used) };
}

// Throws a 409 with a plain upgrade message when one more would pass the plan limit.
export async function assertCanAdd(env, businessId, kind, opts) {
  const { plan, limit, room } = await roomFor(env, businessId, kind, opts);
  if (limit !== null && room < 1) throw new HttpError(limitMessage(plan, kind, limit), 409);
}
