import { requireAuth } from "../middleware/requireAuth.js";
import { requireMember, MANAGER_UP, OWNER } from "../middleware/requireBusiness.js";
import { json, HttpError } from "../lib/http.js";
import { listTeam, createInvite, revokeInvite, joinWithCode, changeRole, removeMember, moveChats } from "../lib/team.js";
import { getRouting } from "../lib/routing.js";
import { permissionTable } from "../lib/permissions.js";
import { recordActivity, listActivity } from "../lib/activity.js";
import { pushToBusiness } from "../lib/webpush.js";
import { listCoverage, setCoverage } from "../lib/numberAccess.js";
import { listChannelCoverage, setChannelCoverage } from "../lib/channelAccess.js";

async function actor(request, env, roles = MANAGER_UP) {
  const { uid } = await requireAuth(request, env);
  const m = await requireMember(env, uid, roles);
  return { uid, role: m.role, businessId: m.businessId };
}

// GET /api/team -> { you: {uid, role}, members (with available, open_chats), invites, routing, permissions }  (owner and manager)
export async function getTeam(request, env) {
  const a = await actor(request, env);
  return json({ you: { uid: a.uid, role: a.role }, ...(await listTeam(env, a.businessId)), routing: await getRouting(env, a.businessId), permissions: permissionTable() });
}

// GET /api/team/activity?limit=50 -> recent team changes, newest first (owner and manager)
export async function getActivity(request, env) {
  const a = await actor(request, env);
  const limit = new URL(request.url).searchParams.get("limit");
  return json(await listActivity(env, a.businessId, limit));
}

// POST /api/team/invites { role: "manager" | "agent" } -> { id, role, code, expires_at }
export async function postInvite(request, env) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  const invite = await createInvite(env, a.businessId, a, String(body.role || ""));
  await recordActivity(env, a.businessId, a.uid, "invite_created", { detail: { role: invite.role } });
  return json(invite, 201);
}

// DELETE /api/team/invites/:id
export async function deleteInvite(request, env, params) {
  const a = await actor(request, env);
  const out = await revokeInvite(env, a.businessId, a, params.id);
  await recordActivity(env, a.businessId, a.uid, "invite_revoked");
  return json(out);
}

// POST /api/team/join { code }. Any signed-in account that has no business yet.
export async function joinTeam(request, env) {
  const { uid } = await requireAuth(request, env);
  const body = await request.json().catch(() => ({}));
  if (!body.code) throw new HttpError("Enter the invite code", 422);
  const joined = await joinWithCode(env, uid, body.code);
  await recordActivity(env, joined.business_id, uid, "member_joined", { target: uid, detail: { role: joined.role } });
  return json(joined);
}

// PATCH /api/team/members/:uid { role }  (owner only)
export async function patchMember(request, env, params) {
  const a = await actor(request, env, OWNER);
  const body = await request.json().catch(() => ({}));
  const out = await changeRole(env, a.businessId, a, params.uid, String(body.role || ""));
  if (out.from !== out.role) await recordActivity(env, a.businessId, a.uid, "role_changed", { target: out.uid, detail: { from: out.from, to: out.role } });
  return json({ uid: out.uid, role: out.role });
}

// DELETE /api/team/members/:uid  (owner removes anyone but the owner, manager removes agents)
export async function deleteMember(request, env, params) {
  const a = await actor(request, env);
  const out = await removeMember(env, a.businessId, a, params.uid);
  await recordActivity(env, a.businessId, a.uid, "member_removed", { target: params.uid, detail: { role: out.role } });
  return json({ ok: true });
}

// POST /api/team/members/:uid/reassign { to: <member uid> | null }  (owner and manager)
// Moves all of that person's open chats to another person, or back to nobody.
export async function postMoveChats(request, env, params) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  if (!Object.prototype.hasOwnProperty.call(body, "to") || (body.to !== null && typeof body.to !== "string")) {
    throw new HttpError("to is required (a team member id, or null for nobody)", 422);
  }
  const out = await moveChats(env, a.businessId, a, params.uid, body.to);
  if (out.moved > 0) {
    await recordActivity(env, a.businessId, a.uid, "chats_moved", { target: out.from, detail: { to: out.to, count: out.moved } });
    if (out.to) {
      await pushToBusiness(env, a.businessId, {
        toUid: out.to,
        body: out.moved === 1 ? "A chat was assigned to you." : `${out.moved} chats were assigned to you.`,
        url: "/pages/conversations.html",
      }); // never throws
    }
  }
  return json(out);
}

// GET /api/team/numbers -> { numbers: [{id, label, is_default}], members: [{uid, limited, numberIds}] }  (owner and manager)
// D3: which WhatsApp numbers each agent covers. limited false = every number.
export async function getTeamNumbers(request, env) {
  const a = await actor(request, env);
  return json(await listCoverage(env, a.businessId));
}

// PATCH /api/team/members/:uid/numbers { numberIds: [id, ...] | null }  (owner and manager, agents only)
// null = every number. A list = only those numbers (at least one).
export async function putMemberNumbers(request, env, params) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  if (!Object.prototype.hasOwnProperty.call(body, "numberIds")) throw new HttpError("numberIds is required (a list of number ids, or null for every number)", 422);
  if (body.numberIds !== null && !Array.isArray(body.numberIds)) throw new HttpError("numberIds must be a list or null", 422);
  const out = await setCoverage(env, a.businessId, params.uid, body.numberIds);
  await recordActivity(env, a.businessId, a.uid, "numbers_set", { target: params.uid, detail: { all: !out.limited, count: out.numberIds.length } });
  return json(out);
}

// GET /api/team/channels -> { channels: [{id, label}], members: [{uid, limited, channels}] }  (owner and manager)
// E10: which channels each agent covers. limited false = every channel. channels lists only the
// channels the business uses (chats or a connection), so fewer than 2 means no controls.
export async function getTeamChannels(request, env) {
  const a = await actor(request, env);
  return json(await listChannelCoverage(env, a.businessId));
}

// PATCH /api/team/members/:uid/channels { channels: ["whatsapp", "web", "telegram"] | null }  (owner and manager, agents only)
// null = every channel. A list = only those channels (at least one).
export async function putMemberChannels(request, env, params) {
  const a = await actor(request, env);
  const body = await request.json().catch(() => ({}));
  if (!Object.prototype.hasOwnProperty.call(body, "channels")) throw new HttpError("channels is required (a list of channel names, or null for every channel)", 422);
  if (body.channels !== null && !Array.isArray(body.channels)) throw new HttpError("channels must be a list or null", 422);
  const out = await setChannelCoverage(env, a.businessId, params.uid, body.channels);
  await recordActivity(env, a.businessId, a.uid, "channels_set", { target: params.uid, detail: { all: !out.limited, count: out.channels.length } });
  return json(out);
}
