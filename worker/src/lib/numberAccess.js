import { query } from "./db.js";
import { HttpError } from "./http.js";
import { readChannelCoverage, readChannelMap } from "./channelAccess.js";

// D3: which WhatsApp numbers an agent covers.
//
// Rules, in one place:
//  - Only agents are limited. Owner and manager cover every number.
//  - business_members.numbers_limited = false (the default) means "all numbers", so
//    nothing changes for anyone until a manager limits an agent.
//  - numbers_limited = true: the agent covers only the numbers in number_members. A
//    limited agent with no rows covers nothing (removing a number never widens access).
//  - A chat with no number_id belongs to the business default number.
//  - E10: the number limit only judges WhatsApp chats (a web or Telegram chat has no WhatsApp
//    number). The agent's channel limit (channelAccess.js) is merged into the same cov object,
//    so one read answers both and both must pass.
//  - A limited agent sees a chat only if it is assigned to them (always, so a chat a
//    manager gave them never disappears) or if nobody holds it and its number is one
//    they cover. Routing and the unassigned push only pick agents who cover the number.
//  - Safe without the SQL: a failed read means "all numbers" (logged), exactly as before.
//    A failed read cannot tell a limited agent from an unlimited one, so it errs towards
//    the old behaviour instead of locking agents out of every chat.

export const MAX_COVERED = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

const truthy = (v) => v === true || v === "t" || v === "true";

// D3 part: null = covers every number. Otherwise { ids: [whatsapp_numbers.id], defaultId }.
async function numberCoverage(env, businessId, uid) {
  try {
    const rows = await query(
      env,
      `select m.numbers_limited as limited,
              (select coalesce(string_agg(nm.number_id::text, ','), '') from number_members nm
                where nm.business_id = m.business_id and nm.uid = m.uid) as ids,
              (select d.id::text from whatsapp_numbers d where d.business_id = m.business_id and d.is_default limit 1) as default_id
         from business_members m where m.business_id = $1 and m.uid = $2`,
      [businessId, String(uid)]
    );
    if (!rows.length || !truthy(rows[0].limited)) return null;
    const ids = String(rows[0].ids || "").split(",").filter(Boolean);
    return { ids, defaultId: rows[0].default_id || null };
  } catch (err) {
    console.error("number coverage read failed:", msg(err));
    return null;
  }
}

// What one person covers. null = every number and every channel (nothing limited).
// Otherwise { ids: [number ids] | null, defaultId, channels: [names] | null } (null = no limit of that kind).
// Both reads fail open on their own, so a missing E10 table never undoes the D3 limit.
export async function agentCoverage(env, businessId, uid) {
  const [n, c] = await Promise.all([numberCoverage(env, businessId, uid), readChannelCoverage(env, businessId, uid)]);
  if (!n && !c) return null;
  return { ids: n ? n.ids : null, defaultId: n ? n.defaultId : null, channels: c };
}

// Every limited agent of the business at once, for routing.
// map: uid -> { ids: [number ids] | null, channels: [names] | null } (only limited agents are in it).
async function numberMap(env, businessId) {
  const map = new Map();
  let defaultId = null;
  try {
    const rows = await query(
      env,
      `select m.uid,
              (select coalesce(string_agg(nm.number_id::text, ','), '') from number_members nm
                where nm.business_id = m.business_id and nm.uid = m.uid) as ids
         from business_members m where m.business_id = $1 and m.role = 'agent' and m.numbers_limited`,
      [businessId]
    );
    const defRows = await query(env, "select id::text as id from whatsapp_numbers where business_id = $1 and is_default limit 1", [businessId]);
    for (const r of rows) map.set(r.uid, String(r.ids || "").split(",").filter(Boolean));
    defaultId = defRows.length ? defRows[0].id : null;
  } catch (err) {
    console.error("number coverage map read failed:", msg(err));
    map.clear();
  }
  return { map, defaultId };
}

export async function coverageMap(env, businessId) {
  const [n, c] = await Promise.all([numberMap(env, businessId), readChannelMap(env, businessId)]);
  const map = new Map();
  for (const uid of new Set([...n.map.keys(), ...c.keys()])) {
    map.set(uid, { ids: n.map.has(uid) ? n.map.get(uid) : null, channels: c.has(uid) ? c.get(uid) : null });
  }
  return { map, defaultId: n.defaultId };
}

const channelOfChat = (chat) => (chat && typeof chat.channel === "string" && chat.channel ? chat.channel : "whatsapp");

// Does this coverage include this chat (its channel and, for WhatsApp, its number)? cov null = everything.
// chat = { channel, number_id }. A missing channel counts as WhatsApp, like every older row.
export function coversChat(cov, chat) {
  if (!cov) return true;
  const channel = channelOfChat(chat);
  if (cov.channels && !cov.channels.includes(channel)) return false;
  if (cov.ids && channel === "whatsapp") {
    const effective = (chat && chat.number_id) || cov.defaultId;
    return !!effective && cov.ids.includes(String(effective));
  }
  return true;
}

// For the routing pool: uid -> does this agent cover this chat?
export function agentCoversChat(pool, uid, chat) {
  if (!pool || !pool.map || !pool.map.has(uid)) return true;
  const e = pool.map.get(uid);
  return coversChat({ ids: e.ids, defaultId: pool.defaultId, channels: e.channels }, chat);
}

// SQL for "this chat is covered". alias = the conversations alias,
// add pushes a value and returns its $n. Pass a non-null cov.
export function coverageClause(cov, alias, add) {
  const parts = [];
  const ch = `coalesce(${alias}.channel, 'whatsapp')`;
  if (cov.channels) parts.push(`${ch} = any(string_to_array(${add(cov.channels.join(","))}, ','))`);
  if (cov.ids) {
    const ids = add(cov.ids.join(","));
    const def = add(cov.defaultId);
    parts.push(`(${ch} <> 'whatsapp' or coalesce(${alias}.number_id, ${def}::uuid) = any(string_to_array(${ids}, ',')::uuid[]))`);
  }
  return parts.length ? `(${parts.join(" and ")})` : "true";
}

// Checks a list of numbers for "set which numbers this agent covers" and returns clean ids.
export function cleanNumberIds(input) {
  if (!Array.isArray(input)) throw new HttpError("numberIds must be a list of number ids", 422);
  const out = [];
  for (const raw of input) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!UUID_RE.test(s)) throw new HttpError("numberIds must be number ids", 422);
    if (!out.includes(s)) out.push(s);
  }
  if (!out.length) throw new HttpError("Pick at least one number, or choose all numbers", 422);
  if (out.length > MAX_COVERED) throw new HttpError(`At most ${MAX_COVERED} numbers`, 422);
  return out;
}

// What the Team page shows: the business's connected numbers and, per agent, whether they are
// limited and to which numbers. Owner and manager only (the route checks).
export async function listCoverage(env, businessId) {
  const numbers = await query(
    env,
    `select n.id, n.label, n.phone_number_id, n.is_default, h.display_phone_number
       from whatsapp_numbers n left join number_health h on h.phone_number_id = n.phone_number_id
      where n.business_id = $1 and n.status = 'connected' order by n.is_default desc, n.created_at`,
    [businessId]
  );
  const members = await query(
    env,
    `select m.uid, m.numbers_limited as limited,
            (select coalesce(string_agg(nm.number_id::text, ','), '') from number_members nm
              where nm.business_id = m.business_id and nm.uid = m.uid) as ids
       from business_members m where m.business_id = $1 and m.role = 'agent'`,
    [businessId]
  );
  return {
    numbers: numbers.map((r) => ({ id: r.id, label: r.label || r.display_phone_number || r.phone_number_id, is_default: truthy(r.is_default) })),
    members: members.map((r) => ({ uid: r.uid, limited: truthy(r.limited), numberIds: String(r.ids || "").split(",").filter(Boolean) })),
  };
}

// Sets one agent's coverage. numberIds = null means all numbers (back to the default).
// One statement per step; the flag is written last when limiting and first when unlimiting,
// so a half-finished try never leaves an agent wider than intended.
export async function setCoverage(env, businessId, uid, numberIds) {
  const target = await query(env, "select role from business_members where business_id = $1 and uid = $2", [businessId, String(uid)]);
  if (!target.length) throw new HttpError("That person is not on this team", 404);
  if (target[0].role !== "agent") throw new HttpError("Only agents can be limited to numbers", 422);

  if (numberIds === null) {
    await query(env, "update business_members set numbers_limited = false where business_id = $1 and uid = $2", [businessId, String(uid)]);
    await query(env, "delete from number_members where business_id = $1 and uid = $2", [businessId, String(uid)]);
    return { limited: false, numberIds: [] };
  }
  const ids = cleanNumberIds(numberIds);
  const list = ids.join(",");
  const valid = await query(
    env,
    "select id::text as id from whatsapp_numbers where business_id = $1 and status = 'connected' and id = any(string_to_array($2, ',')::uuid[])",
    [businessId, list]
  );
  if (valid.length !== ids.length) throw new HttpError("One of those numbers is not a connected number of your business", 422);
  // Remove the ones no longer wanted, add the new ones, then limit. Never delete and insert the same row in one statement.
  await query(
    env,
    "delete from number_members where business_id = $1 and uid = $2 and not (number_id = any(string_to_array($3, ',')::uuid[]))",
    [businessId, String(uid), list]
  );
  await query(
    env,
    `insert into number_members (number_id, business_id, uid)
       select n.id, $1, $2 from whatsapp_numbers n where n.business_id = $1 and n.id = any(string_to_array($3, ',')::uuid[])
     on conflict (number_id, uid) do nothing`,
    [businessId, String(uid), list]
  );
  await query(env, "update business_members set numbers_limited = true where business_id = $1 and uid = $2", [businessId, String(uid)]);
  return { limited: true, numberIds: ids };
}
