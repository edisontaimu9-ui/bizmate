import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP } from "../middleware/requireBusiness.js";
import { json } from "../lib/http.js";
import { getHandoffSettings, saveHandoffSettings } from "../lib/handoffSettings.js";
import { recordActivity } from "../lib/activity.js";

async function actor(request, env) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, MANAGER_UP);
  return { uid, businessId: m.businessId };
}

// GET /api/handoff -> { handoff: { step_in_enabled, step_in_minutes, auto_return_enabled, auto_return_minutes } }  Owner and manager.
export async function getHandoff(request, env) {
  const a = await actor(request, env);
  return json({ handoff: await getHandoffSettings(env, a.businessId) });
}

// PATCH /api/handoff { step_in_enabled?, step_in_minutes?, auto_return_enabled?, auto_return_minutes? }  Owner and manager.
export async function patchHandoff(request, env) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  const before = await getHandoffSettings(env, a.businessId);
  const handoff = await saveHandoffSettings(env, a.businessId, a.uid, body);
  if (JSON.stringify(before) !== JSON.stringify(handoff)) await recordActivity(env, a.businessId, a.uid, "handoff_set", { detail: handoff }); // never throws
  return json({ handoff });
}
