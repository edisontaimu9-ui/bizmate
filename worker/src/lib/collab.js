import { query } from "./db.js";
import { personName } from "./assignment.js";
import { coverageMap, agentCoversChat } from "./numberAccess.js";

// E12: team collaboration extras.
//  1. @mentions in internal notes: who can be mentioned, and which mentions are valid.
//  2. "Ali is replying": a tiny presence table. A chat page sends a heartbeat every ~10 s while it is
//     open and visible. Someone counts as "in the chat" for 30 s after their last beat and as
//     "replying" for 12 s after the last beat that said they were typing. No beat means gone, so a
//     closed tab or a lost connection clears itself.
// Neither feature changes who can see what: a mention only reaches people who can open the chat,
// and presence is only readable by people who can open the chat (the routes use loadVisibleConversation).

export const MAX_MENTIONS = 3;
export const IN_CHAT_SECONDS = 30;
export const TYPING_SECONDS = 12;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// Can this member open this chat? Same rule as canSeeConversation (assignment.js), but for another
// person and with the coverage map read once for everybody (no query per agent).
function canOpen(member, chat, pool) {
  if (member.role === "owner" || member.role === "manager") return true;
  if (member.role !== "agent") return false;
  if (chat.assigned_to) return chat.assigned_to === member.uid;
  return agentCoversChat(pool, member.uid, chat);
}

// Members who can be mentioned on this chat: everyone who can open it, except the caller.
// Returns [{ uid, name, role }]. Names are display name, else the part of the email before @.
export async function mentionableMembers(env, businessId, chat, actorUid) {
  const rows = await query(
    env,
    `select m.uid, m.role, u.display_name, u.email
       from business_members m left join users u on u.id = m.uid
      where m.business_id = $1
      order by case m.role when 'owner' then 0 when 'manager' then 1 else 2 end, m.created_at`,
    [businessId]
  );
  const needPool = !chat.assigned_to && rows.some((r) => r.role === "agent" && r.uid !== actorUid);
  const pool = needPool ? await coverageMap(env, businessId) : null; // never throws
  return rows
    .filter((r) => r.uid !== String(actorUid) && canOpen(r, chat, pool))
    .map((r) => ({ uid: r.uid, name: personName(r.display_name, r.email), role: r.role }));
}

// The client sends the uids it believes it mentioned. Keep only real, mentionable ones, once each,
// at most MAX_MENTIONS. Anything else is dropped quietly (a member removed a moment ago must not break the note).
export function cleanMentions(input, allowed) {
  if (!Array.isArray(input)) return [];
  const ok = new Set(allowed.map((m) => m.uid));
  const out = [];
  for (const raw of input) {
    const uid = String(raw ?? "");
    if (ok.has(uid) && !out.includes(uid)) out.push(uid);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
}

// Attach { mentioned: [{ uid, name }] } and author_name to notes. One users read for all of them.
export async function decorateNotes(env, notes) {
  const ids = new Set();
  for (const n of notes) {
    if (n.author_uid) ids.add(String(n.author_uid));
    for (const u of Array.isArray(n.mentions) ? n.mentions : []) ids.add(String(u));
  }
  const names = new Map();
  if (ids.size) {
    try {
      const rows = await query(env, "select id, display_name, email from users where id = any(string_to_array($1, ','))", [[...ids].join(",")]);
      for (const r of rows) names.set(r.id, personName(r.display_name, r.email));
    } catch (err) {
      console.error("note names read failed:", msg(err));
    }
  }
  return notes.map((n) => ({
    ...n,
    mentions: Array.isArray(n.mentions) ? n.mentions : [],
    author_name: names.get(String(n.author_uid)) || "Team member",
    mentioned: (Array.isArray(n.mentions) ? n.mentions : []).map((u) => ({ uid: u, name: names.get(String(u)) || "Team member" })),
  }));
}

// One heartbeat: record "this person has this chat open" (and whether they are typing), return who else does.
// typing true stamps typing_at, false clears it. Returns [{ uid, name, typing }], newest first.
export async function touchPresence(env, businessId, conversationId, uid, typing) {
  const rows = await query(
    env,
    `with up as (
       insert into conversation_presence (business_id, conversation_id, uid, seen_at, typing_at)
       values ($1, $2, $3, now(), case when $4::boolean then now() else null end)
       on conflict (conversation_id, uid) do update
         set seen_at = now(), typing_at = case when $4::boolean then now() else null end
       returning 1)
     select p.uid, u.display_name, u.email,
            (p.typing_at is not null and p.typing_at > now() - interval '${TYPING_SECONDS} seconds') as typing
       from conversation_presence p left join users u on u.id = p.uid
      where p.business_id = $1 and p.conversation_id = $2 and p.uid <> $3
        and p.seen_at > now() - interval '${IN_CHAT_SECONDS} seconds'
      order by p.seen_at desc
      limit 10`,
    [businessId, conversationId, String(uid), typing ? "true" : "false"]
  );
  // Housekeeping now and then (about one beat in twenty): drop rows nobody has touched for a day.
  if (Math.random() < 0.05) {
    try {
      await query(env, "delete from conversation_presence where business_id = $1 and seen_at < now() - interval '1 day'", [businessId]);
    } catch (err) {
      console.error("presence cleanup failed:", msg(err));
    }
  }
  return rows.map((r) => ({ uid: r.uid, name: personName(r.display_name, r.email), typing: r.typing === true || r.typing === "t" || r.typing === "true" }));
}
