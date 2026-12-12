import { assertFeature } from "./planFeatures.js";
import { query, selectOne, insertOne, deleteOne } from "./db.js";
import { HttpError } from "./http.js";
import { agentCoverage, coverageClause } from "./numberAccess.js";
import { assertCanAdd } from "./planLimits.js";

export const INVITE_DAYS = 7;
export const MAX_OPEN_INVITES = 20;
export const MAX_MEMBERS = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// No 0, 1, I, L, O so a code read out loud or typed from a screenshot survives.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LEN = 12;

// Who may invite whom. The owner invites managers and agents, a manager only
// agents. Nobody is invited as owner: there is one owner, the creator.
export function canInvite(actorRole, targetRole) {
  if (actorRole === "owner") return targetRole === "manager" || targetRole === "agent";
  if (actorRole === "manager") return targetRole === "agent";
  return false;
}

// Who may remove whom. The owner can never be removed. A manager removes agents only.
export function canRemove(actorRole, targetRole) {
  if (targetRole === "owner") return false;
  if (actorRole === "owner") return true;
  return actorRole === "manager" && targetRole === "agent";
}

export function generateCode() {
  // 256 is not a multiple of 31, so bytes at or above 248 are skipped to keep every letter equally likely.
  const limit = 256 - (256 % ALPHABET.length);
  let out = "";
  while (out.length < CODE_LEN) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LEN * 2))) {
      if (b < limit && out.length < CODE_LEN) out += ALPHABET[b % ALPHABET.length];
    }
  }
  return out;
}

export function normalizeCode(raw) {
  return String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatCode(code) {
  return code.match(/.{1,4}/g).join("-");
}

export async function hashCode(code) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function checkUid(uid) {
  const s = String(uid ?? "");
  if (!s || s.length > 128) throw new HttpError("Bad member id", 400);
  return s;
}

export async function listTeam(env, businessId) {
  const members = await query(
    env,
    `SELECT m.uid, m.role, m.created_at, m.available, u.email, u.display_name,
            (SELECT count(*)::int FROM conversations c
              WHERE c.business_id = m.business_id AND c.assigned_to = m.uid AND c.status <> 'closed') AS open_chats
       FROM business_members m LEFT JOIN users u ON u.id = m.uid
      WHERE m.business_id = $1
      ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, m.created_at`,
    [businessId]
  );
  const invites = await query(
    env,
    `SELECT id, role, created_at, expires_at FROM team_invites
      WHERE business_id = $1 AND used_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC`,
    [businessId]
  );
  return { members, invites };
}

// The code is shown once. Only its SHA-256 is stored, so a database leak does
// not hand out working invites.
export async function createInvite(env, businessId, actor, role) {
  if (!canInvite(actor.role, role)) throw new HttpError("Your role cannot invite this role", 403);
  const [{ n: open }] = await query(
    env,
    `SELECT count(*)::int AS n FROM team_invites WHERE business_id = $1 AND used_at IS NULL AND expires_at > now()`,
    [businessId]
  );
  const [{ n: members }] = await query(env, `SELECT count(*)::int AS n FROM business_members WHERE business_id = $1`, [businessId]);
  if (open >= MAX_OPEN_INVITES) throw new HttpError(`At most ${MAX_OPEN_INVITES} open invites. Cancel one first.`, 409);
  if (members + open >= MAX_MEMBERS) throw new HttpError(`A team can have at most ${MAX_MEMBERS} people.`, 409);
  if (role === "manager") await assertFeature(env, businessId, "manager_role"); // G4b-4
  await assertCanAdd(env, businessId, "staff"); // G4b-1: plan limit (owner, team and open invites)
  const code = generateCode();
  const row = await insertOne(env, "team_invites", {
    business_id: businessId,
    code_hash: await hashCode(code),
    role,
    created_by: actor.uid,
    expires_at: new Date(Date.now() + INVITE_DAYS * 86400000).toISOString(),
  });
  return { id: row.id, role, code: formatCode(code), expires_at: row.expires_at };
}

export async function revokeInvite(env, businessId, actor, inviteId) {
  if (!UUID_RE.test(String(inviteId))) throw new HttpError("Bad invite id", 400);
  const invite = await selectOne(env, "team_invites", { id: inviteId, business_id: businessId });
  if (!invite || invite.used_at) throw new HttpError("Invite not found", 404);
  if (!canInvite(actor.role, invite.role)) throw new HttpError("Your role cannot cancel this invite", 403);
  await deleteOne(env, "team_invites", { id: inviteId, business_id: businessId });
  return { ok: true };
}

// A signed-in account with no business joins one with a code. The claim is one
// atomic UPDATE, so two people cannot use the same code, and a failed insert
// puts the code back.
export async function joinWithCode(env, uid, rawCode) {
  const bad = () => new HttpError("This invite code is not valid, has expired or was already used", 404);
  const already = await selectOne(env, "business_members", { uid });
  if (already) throw new HttpError("This account already belongs to a business", 409);
  if (!(await selectOne(env, "users", { id: uid }))) throw new HttpError("Finish signing up first, then use the code", 409);

  const code = normalizeCode(rawCode);
  if (code.length !== CODE_LEN) throw bad();
  const hash = await hashCode(code);

  const claimed = await query(
    env,
    `UPDATE team_invites SET used_at = now(), used_by = $2
      WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now()
      RETURNING business_id, role`,
    [hash, uid]
  );
  if (!claimed.length) throw bad();
  const { business_id, role } = claimed[0];
  try {
    await assertCanAdd(env, business_id, "staff", { countInvites: false }); // G4b-1: plan changed since the invite was made
  } catch (err) {
    await query(env, `UPDATE team_invites SET used_at = NULL, used_by = NULL WHERE code_hash = $1`, [hash]);
    throw err;
  }
  try {
    await insertOne(env, "business_members", { business_id, uid, role });
  } catch (err) {
    await query(env, `UPDATE team_invites SET used_at = NULL, used_by = NULL WHERE code_hash = $1`, [hash]);
    throw new HttpError("Could not join the team. Try again.", 409);
  }
  return { business_id, role };
}

async function targetMember(env, businessId, uid) {
  const m = await selectOne(env, "business_members", { business_id: businessId, uid: checkUid(uid) });
  if (!m) throw new HttpError("That person is not on this team", 404);
  return m;
}

// Owner only (the route enforces it). Switches a manager and an agent.
export async function changeRole(env, businessId, actor, targetUid, newRole) {
  if (actor.role !== "owner") throw new HttpError("Only the owner can change roles", 403);
  if (newRole !== "manager" && newRole !== "agent") throw new HttpError("Role must be manager or agent", 422);
  if (newRole === "manager") await assertFeature(env, businessId, "manager_role"); // G4b-4
  const m = await targetMember(env, businessId, targetUid);
  if (m.role === "owner") throw new HttpError("The owner's role cannot be changed", 403);
  const rows = await query(
    env,
    `UPDATE business_members SET role = $3 WHERE business_id = $1 AND uid = $2 AND role <> 'owner' RETURNING uid, role`,
    [businessId, m.uid, newRole]
  );
  return { ...rows[0], from: m.role };
}

// Moves every OPEN chat held by one person to another person, or back to nobody.
// Owner and manager only (the route enforces it). Like a manual assignment it ignores
// availability and the cap. With automatic routing on, chats going back to nobody that
// wait for a person are queued for the next free agent. Closed chats keep their holder as history.
export async function moveChats(env, businessId, actor, fromUid, to) {
  const from = await targetMember(env, businessId, fromUid);
  const dest = to === null || to === undefined || to === "" ? null : checkUid(to);
  if (dest !== null) {
    const d = await selectOne(env, "business_members", { business_id: businessId, uid: dest });
    if (!d) throw new HttpError("That person is not on this team", 422);
    if (d.uid === from.uid) throw new HttpError("Pick a different person", 422);
  }
  // D3 and E10: a limited agent only gets the chats of numbers and channels they cover. The others stay where they are.
  const destCov = dest === null ? null : await agentCoverage(env, businessId, dest);
  const values = [businessId, from.uid, dest, actor.uid];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const covSql = destCov ? ` AND ${coverageClause(destCov, "conversations", add)}` : "";
  const rows = await query(
    env,
    `UPDATE conversations
        SET assigned_to = $3,
            assigned_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,
            assigned_by = $4,
            awaiting_route = CASE WHEN $3::text IS NULL AND status = 'human'
                                   AND EXISTS (SELECT 1 FROM routing_settings r WHERE r.business_id = $1 AND r.mode <> 'off')
                              THEN true ELSE false END
      WHERE business_id = $1 AND assigned_to = $2 AND status <> 'closed'${covSql}
      RETURNING id`,
    values
  );
  let skipped = 0;
  if (destCov) {
    const left = await query(
      env,
      `SELECT count(*)::int AS n FROM conversations WHERE business_id = $1 AND assigned_to = $2 AND status <> 'closed'`,
      [businessId, from.uid]
    );
    skipped = Number(left[0]?.n) || 0;
  }
  return { moved: rows.length, skipped, from: from.uid, to: dest };
}

export async function removeMember(env, businessId, actor, targetUid) {
  const m = await targetMember(env, businessId, targetUid);
  if (m.uid === actor.uid) throw new HttpError("You cannot remove yourself", 403);
  if (!canRemove(actor.role, m.role)) throw new HttpError("Your role cannot remove this person", 403);
  // With automatic routing on, their open chats that wait for a person go back into the
  // queue (the foreign key frees them) instead of sitting unassigned.
  await query(
    env,
    `UPDATE conversations SET awaiting_route = true
      WHERE business_id = $1 AND assigned_to = $2 AND status = 'human'
        AND EXISTS (SELECT 1 FROM routing_settings r WHERE r.business_id = $1 AND r.mode <> 'off')`,
    [businessId, m.uid]
  );
  // Their phone must stop getting this business's pushes at once.
  await query(env, `DELETE FROM push_subscriptions WHERE business_id = $1 AND user_uid = $2`, [businessId, m.uid]);
  await query(env, `DELETE FROM business_members WHERE business_id = $1 AND uid = $2 AND role <> 'owner'`, [businessId, m.uid]);
  return { ok: true, role: m.role };
}
