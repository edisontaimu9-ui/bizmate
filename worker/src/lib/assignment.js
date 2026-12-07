import { query, selectOne } from "./db.js";
import { HttpError } from "./http.js";
import { agentCoverage, coversChat, coverageClause } from "./numberAccess.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Who may see which chat.
// Owner and manager: every chat. Agent: chats assigned to them, plus chats
// nobody has picked up yet (so they can claim them). A chat assigned to
// someone else does not exist for an agent (404, not 403, so it does not even
// confirm the chat is there).
// D3 and E10: an agent limited to some WhatsApp numbers and/or some channels (cov, see
// numberAccess.js and channelAccess.js) only gets the unassigned chats they cover. A chat
// assigned to them is always theirs.
export function canSeeConversation(role, uid, conversation, cov = null) {
  if (role !== "agent") return true;
  if (conversation.assigned_to) return conversation.assigned_to === uid;
  return coversChat(cov, conversation);
}

// A readable name for a person: display name, else the part of the email before @.
export function personName(displayName, email) {
  const d = String(displayName ?? "").trim();
  if (d) return d;
  const e = String(email ?? "").trim();
  if (!e) return "Team member";
  return e.split("@")[0] || "Team member";
}

// Loads a chat for this person or throws 404. Use this in every route that
// opens a chat by id, so the role rule lives in one place.
export async function loadVisibleConversation(env, actor, conversationId) {
  if (!UUID_RE.test(String(conversationId || ""))) throw new HttpError("Conversation not found", 404);
  const c = await selectOne(env, "conversations", { id: conversationId, business_id: actor.businessId });
  if (!c) throw new HttpError("Conversation not found", 404);
  // One extra read, agents only.
  const cov = actor.role === "agent" && !c.assigned_to ? await agentCoverage(env, actor.businessId, actor.uid) : null;
  if (!canSeeConversation(actor.role, actor.uid, c, cov)) throw new HttpError("Conversation not found", 404);
  return c;
}

// SQL fragment for list queries: the rows this person may see.
// `alias` is the conversations alias, `add` pushes a value and returns its $n.
// cov (D3, E10) is the agent's number and channel coverage, null for everything.
export function scopeClause(role, uid, alias, add, cov = null) {
  if (role !== "agent") return null;
  const p = add(uid);
  if (!cov) return `(${alias}.assigned_to is null or ${alias}.assigned_to = ${p})`;
  return `(${alias}.assigned_to = ${p} or (${alias}.assigned_to is null and ${coverageClause(cov, alias, add)}))`;
}

// Is this uid a member of this business? Used before assigning a chat to them.
export async function isMember(env, businessId, uid) {
  const rows = await query(env, "select 1 from business_members where business_id = $1 and uid = $2 limit 1", [businessId, String(uid)]);
  return rows.length > 0;
}

// Assign, claim, release or reassign a chat. One UPDATE decides, so two people
// tapping Claim at the same moment have exactly one winner.
//
//   owner, manager: assign to any member, or unassign, on any open chat
//   agent: claim an unassigned chat for themselves, or release their own
//
// target = a member uid, or null to unassign.
export async function assignConversation(env, actor, conversationId, target) {
  const to = target === null || target === undefined || target === "" ? null : String(target);
  let conv;
  try {
    conv = await loadVisibleConversation(env, actor, conversationId);
  } catch (err) {
    // An agent whose Claim lost the race finds the chat already taken. Say so
    // plainly instead of "not found". Anything else stays hidden as a 404.
    if (err instanceof HttpError && err.status === 404 && actor.role === "agent" && to === actor.uid && UUID_RE.test(String(conversationId))) {
      const taken = await selectOne(env, "conversations", { id: conversationId, business_id: actor.businessId });
      if (taken && taken.assigned_to && taken.assigned_to !== actor.uid) {
        throw new HttpError("Someone else got this chat first. Reload to see who has it.", 409);
      }
    }
    throw err;
  }

  if (conv.status === "closed") throw new HttpError("This conversation is closed. Reopen it first.", 409);
  if (to === (conv.assigned_to ?? null)) return conv; // nothing to change

  const isManager = actor.role === "owner" || actor.role === "manager";
  if (!isManager) {
    if (to !== null && to !== actor.uid) throw new HttpError("You can only assign a chat to yourself", 403);
    if (to === null && conv.assigned_to !== actor.uid) throw new HttpError("You can only release your own chats", 403);
  }
  if (to !== null && !(await isMember(env, actor.businessId, to))) {
    throw new HttpError("That person is not on your team", 422);
  }
  // D3 and E10: a limited agent cannot be given a chat of a number or channel they do not cover.
  if (to !== null && to !== (conv.assigned_to ?? null)) {
    const targetCov = await agentCoverage(env, actor.businessId, to);
    if (!coversChat(targetCov, conv)) throw new HttpError("That agent does not cover this chat's channel or WhatsApp number", 422);
  }

  // Guard in SQL: an agent claim only wins on a still-unassigned chat, an agent
  // release only on their own. Managers are not guarded (they may reassign).
  let guard = "";
  const values = [conversationId, actor.businessId, to, actor.uid];
  if (!isManager) guard = to === null ? " and assigned_to = $4" : " and assigned_to is null";
  const rows = await query(
    env,
    `update conversations set assigned_to = $3, assigned_at = case when $3::text is null then null else now() end, assigned_by = $4, awaiting_route = false
      where id = $1 and business_id = $2 and status <> 'closed'${guard} returning *`,
    values
  );
  if (rows.length) return rows[0];

  const now = await selectOne(env, "conversations", { id: conversationId, business_id: actor.businessId });
  if (!now) throw new HttpError("Conversation not found", 404);
  if (now.status === "closed") throw new HttpError("This conversation is closed. Reopen it first.", 409);
  throw new HttpError("Someone else got this chat first. Reload to see who has it.", 409);
}

// Used when an agent replies or takes over a chat nobody owns: it becomes
// theirs. Returns true if the chat is now (or already was) theirs. Never
// touches a chat someone else holds. Owner and manager replies do not assign.
export async function claimIfUnassigned(env, actor, conversation) {
  if (actor.role !== "agent") return true;
  if (conversation.assigned_to === actor.uid) return true;
  if (conversation.assigned_to) return false;
  const cov = await agentCoverage(env, actor.businessId, actor.uid);
  if (!coversChat(cov, conversation)) return false;
  const rows = await query(
    env,
    `update conversations set assigned_to = $3, assigned_at = now(), assigned_by = $3, awaiting_route = false
      where id = $1 and business_id = $2 and assigned_to is null and status <> 'closed' returning id`,
    [conversation.id, actor.businessId, actor.uid]
  );
  if (rows.length) return true;
  const now = await selectOne(env, "conversations", { id: conversation.id, business_id: actor.businessId });
  return !!now && now.assigned_to === actor.uid;
}

// Counts for the inbox tabs. Open chats only (assistant or human).
// D3 and E10: a limited agent's Unassigned and All only count the chats they cover.
export async function inboxCounts(env, businessId, role, uid) {
  const cov = role === "agent" ? await agentCoverage(env, businessId, uid) : null;
  const values = [businessId, uid];
  const add = (v) => { values.push(v); return `$${values.length}`; };
  const free = cov ? `assigned_to is null and ${coverageClause(cov, "conversations", add)}` : "assigned_to is null";
  const rows = await query(
    env,
    `select
       count(*) filter (where assigned_to = $2)::int as mine,
       count(*) filter (where ${free})::int as unassigned,
       count(*)::int as total
     from conversations where business_id = $1 and status <> 'closed'`,
    values
  );
  const r = rows[0] || { mine: 0, unassigned: 0, total: 0 };
  // An agent's "all" is only what they may see.
  const all = role === "agent" ? Number(r.mine) + Number(r.unassigned) : Number(r.total);
  return { mine: Number(r.mine), unassigned: Number(r.unassigned), all };
}
