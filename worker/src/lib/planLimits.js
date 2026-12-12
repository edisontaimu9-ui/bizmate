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

// ---------- G4b-2: extras stop working when a business is over a limit ----------
// Rule (owner, 2026-12-11): the default number, the owner and the earliest added staff keep
// working, the rest stop. Nothing is deleted. All of these fail open: an error never blocks.

// A person beyond the staff limit. The owner is always active. Order: owner first, then by
// when they joined (created_at, uid breaks a tie). Returns true when this person must stop.
export async function staffOverLimit(env, businessId, uid, role) {
  if (role === "owner") return false;
  try {
    const rows = await query(
      env,
      `SELECT (p.limits->>'staff') AS lim,
              (SELECT count(*) FROM business_members x, business_members me
                WHERE x.business_id = s.business_id AND me.business_id = s.business_id AND me.uid = $2
                  AND x.uid <> me.uid
                  AND (x.role = 'owner' OR x.created_at < me.created_at OR (x.created_at = me.created_at AND x.uid < me.uid)))::int AS ahead
         FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
        WHERE s.business_id = $1`,
      [businessId, uid]
    );
    if (!rows.length || rows[0].lim === null || rows[0].lim === undefined) return false;
    return Number(rows[0].ahead) >= Number(rows[0].lim);
  } catch (err) {
    console.error("Staff limit check failed, not blocking:", err instanceof Error ? err.message : String(err));
    return false;
  }
}

export function staffBlockedMessage(planName) {
  return `Your business is on the ${planName} plan, which has fewer staff accounts than are set up. This account is paused. Ask the business owner to choose a bigger plan in Plan and billing.`;
}

// A number beyond the number limit. Order: the default number first, then the earliest added.
// Takes a row from whatsapp_numbers; a row from the old whatsapp_accounts table (no id) is the
// business's first number and is never paused. True means the number is usable.
export async function numberActive(env, row) {
  if (!row || !row.id || !row.business_id) return true;
  try {
    const rows = await query(
      env,
      `SELECT (p.limits->>'numbers') AS lim,
              (SELECT count(*) FROM whatsapp_numbers x, whatsapp_numbers me
                WHERE me.id = $2 AND x.business_id = s.business_id AND me.business_id = s.business_id AND x.id <> me.id
                  AND ((x.is_default AND NOT me.is_default)
                    OR (x.is_default = me.is_default AND (x.created_at < me.created_at OR (x.created_at = me.created_at AND x.id < me.id)))))::int AS ahead
         FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
        WHERE s.business_id = $1`,
      [row.business_id, row.id]
    );
    if (!rows.length || rows[0].lim === null || rows[0].lim === undefined) return true;
    return Number(rows[0].ahead) < Number(rows[0].lim);
  } catch (err) {
    console.error("Number limit check failed, not blocking:", err instanceof Error ? err.message : String(err));
    return true;
  }
}

// Tick: agents beyond the staff limit are set to not available, so chat routing skips them
// (they cannot sign in either, see requireMember). One statement for all businesses.
// When the plan is bigger again they switch Available on themselves.
export async function pauseStaffOverLimit(env) {
  const rows = await query(
    env,
    `UPDATE business_members m SET available = false
       FROM subscriptions s JOIN subscription_plans p ON p.id = s.plan_id
      WHERE s.business_id = m.business_id AND m.available AND m.role <> 'owner'
        AND (p.limits->>'staff') IS NOT NULL
        AND (SELECT count(*) FROM business_members x
              WHERE x.business_id = m.business_id AND x.uid <> m.uid
                AND (x.role = 'owner' OR x.created_at < m.created_at OR (x.created_at = m.created_at AND x.uid < m.uid))) >= (p.limits->>'staff')::int
      RETURNING m.uid`
  );
  return rows.length;
}
