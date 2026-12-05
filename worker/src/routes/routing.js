import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP, ANY_ROLE } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { getRouting, saveRouting, availabilityFor, setAvailability, routeWaitingNow } from "../lib/routing.js";
import { recordActivity } from "../lib/activity.js";

// Who is calling and what they may do. business_id and role come from the
// membership row, never from the client.
async function actor(request, env, roles) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, roles);
  return { uid, role: m.role, businessId: m.businessId };
}

// GET /api/availability -> { you: { uid, role, available, open_chats }, routing: { mode, max_open, sticky } }
// Any role. The Conversations page uses it for the agent's Available switch.
export async function getAvailability(request, env) {
  const a = await actor(request, env, ANY_ROLE);
  const [you, routing] = await Promise.all([availabilityFor(env, a.businessId, a.uid), getRouting(env, a.businessId)]);
  return json({ you, routing });
}

async function readAvailable(request) {
  const body = await request.json().catch(() => ({}));
  if (typeof body.available !== "boolean") throw new HttpError("available must be true or false", 422);
  return body.available;
}

// PATCH /api/availability { available }  Your own switch (agents only).
export async function patchMyAvailability(request, env) {
  const a = await actor(request, env, ANY_ROLE);
  const available = await readAvailable(request);
  const you = await setAvailability(env, a.businessId, a.uid, available);
  // Turning Available on hands over chats that were waiting for someone.
  const routed = available ? await routeWaitingNow(env, a.businessId) : 0;
  return json({ you: routed ? await availabilityFor(env, a.businessId, a.uid) : you, routed });
}

// PATCH /api/team/members/:uid/availability { available }  Owner and manager set an agent's switch.
export async function patchMemberAvailability(request, env, params) {
  const a = await actor(request, env, MANAGER_UP);
  const available = await readAvailable(request);
  const target = await setAvailability(env, a.businessId, String(params.uid || ""), available);
  await recordActivity(env, a.businessId, a.uid, "availability_set", { target: target.uid, detail: { available } });
  const routed = available ? await routeWaitingNow(env, a.businessId) : 0;
  return json({ member: target, routed });
}

// PATCH /api/routing { mode?, max_open?, sticky? }  Owner and manager.
export async function patchRouting(request, env) {
  const a = await actor(request, env, MANAGER_UP);
  const body = await request.json().catch(() => ({}));
  const before = await getRouting(env, a.businessId);
  const routing = await saveRouting(env, a.businessId, a.uid, body);
  if (JSON.stringify(before) !== JSON.stringify(routing)) await recordActivity(env, a.businessId, a.uid, "routing_changed", { detail: routing });
  // Switching routing on picks up chats that are already waiting.
  const routed = routing.mode !== "off" ? await routeWaitingNow(env, a.businessId) : 0;
  return json({ routing, routed });
}
