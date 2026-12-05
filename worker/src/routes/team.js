import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { listTeam, createInvite, revokeInvite, joinWithCode, changeRole, removeMember } from "../lib/team.js";
import { getRouting } from "../lib/routing.js";

async function actor(request, env, roles = MANAGER_UP) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, roles);
  return { uid, role: m.role, businessId: m.businessId };
}

// GET /api/team -> { you: {uid, role}, members (with available, open_chats), invites, routing }  (owner and manager)
export async function getTeam(request, env) {
  const a = await actor(request, env);
  return json({ you: { uid: a.uid, role: a.role }, ...(await listTeam(env, a.businessId)), routing: await getRouting(env, a.businessId) });
}

// POST /api/team/invites { role: "manager" | "agent" } -> { id, role, code, expires_at }
export async function postInvite(request, env) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  return json(await createInvite(env, a.businessId, a, String(body.role || "")), 201);
}

// DELETE /api/team/invites/:id
export async function deleteInvite(request, env, params) {
  const a = await actor(request, env);
  return json(await revokeInvite(env, a.businessId, a, params.id));
}

// POST /api/team/join { code }. Any signed-in account that has no business yet.
export async function joinTeam(request, env) {
  const { uid } = await requireAuth(request, env);
  const body = await request.json().catch(() => ({}));
  if (!body.code) throw new HttpError("Enter the invite code", 422);
  return json(await joinWithCode(env, uid, body.code));
}

// PATCH /api/team/members/:uid { role }  (owner only)
export async function patchMember(request, env, params) {
  const a = await actor(request, env, OWNER);
  const body = await request.json().catch(() => ({}));
  return json(await changeRole(env, a.businessId, a, params.uid, String(body.role || "")));
}

// DELETE /api/team/members/:uid  (owner removes anyone but the owner, manager removes agents)
export async function deleteMember(request, env, params) {
  const a = await actor(request, env);
  return json(await removeMember(env, a.businessId, a, params.uid));
}
