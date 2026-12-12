import { hasFeature } from "../lib/planFeatures.js";
import { selectMany } from "../lib/db.js";
import { HttpError } from "../lib/http.js";
import { staffOverLimit, staffBlockedMessage, planFor } from "../lib/planLimits.js";

// Roles, from most to least access. Owner: everything. Manager: everything
// except owner-only routes (WhatsApp connection, business profile, changing
// roles). Agent: the chat tools only.
export const OWNER = ["owner"];
export const MANAGER_UP = ["owner", "manager"];
export const ANY_ROLE = ["owner", "manager", "agent"];

// Core of BizMate's tenant isolation: business_id is NEVER taken from the
// client. It's always derived from the caller's membership row in Postgres.
// The role is read from the same row, so a role check costs no extra query.
//
// `roles` lists who may call the route. The default is owner and manager, so
// a route that was never reviewed for agents stays closed to them. Agent-safe
// routes pass ANY_ROLE on purpose. An unknown role (for example a leftover
// "staff" row) gets no access.
export async function requireMember(env, uid, roles = MANAGER_UP, { allowPaused = false } = {}) {
  const memberships = await selectMany(env, "business_members", { uid }, { order: "created_at.asc" });
  if (memberships.length === 0) {
    throw new HttpError("No business found for this account", 404);
  }
  const m = memberships[0];
  // G4b-4: without the manager role in the plan, a manager works as an agent until the plan grows
  const role = m.role === "manager" && !(await hasFeature(env, m.business_id, "manager_role")) ? "agent" : m.role;
  if (!roles.includes(role)) {
    throw new HttpError("Your role does not allow this", 403);
  }
  // G4b-2: staff beyond the plan's staff limit are paused (owner and earliest added keep working)
  if (!allowPaused && m.role !== "owner" && (await staffOverLimit(env, m.business_id, uid, role))) {
    const plan = await planFor(env, m.business_id);
    throw new HttpError(staffBlockedMessage(plan ? plan.name : "current"), 403);
  }
  return { businessId: m.business_id, role };
}

export async function requireBusiness(env, uid, { roles = MANAGER_UP } = {}) {
  return (await requireMember(env, uid, roles)).businessId;
}
