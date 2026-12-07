import { query } from "./db.js";
import { HttpError } from "./http.js";
import { pushToBusiness } from "./webpush.js";
import { customerLabel } from "./phoneMask.js";
import { coverageMap, agentCoversChat } from "./numberAccess.js";

// Availability, workload and automatic routing (C7).
//
// Rules, in one place:
//  - Only agents are routed to. Owner and manager see every chat anyway.
//  - A chat is routed when it is handed to a person (the assistant could not
//    answer, a keyword rule hands off, or the customer sent a photo, voice note,
//    video or document). Owner and manager taking a chat over by hand never routes it.
//  - Who gets it: agents who are available and have fewer open chats than the cap.
//    round_robin: the one routed to longest ago. least_busy: the one with the
//    fewest open chats, ties broken by who was routed to longest ago.
//  - "Open chats" means assigned to the agent and not closed, the same number
//    as the Mine tab.
//  - sticky: a customer whose earlier chat was held by an agent goes back to that
//    agent first, if that agent is available and under the cap.
//  - Nobody can take it: the chat stays unassigned and is marked awaiting_route.
//    The scheduler tick (and an agent turning Available) assigns it later.
//  - Manual assignment (C6) ignores availability and the cap on purpose.
//  - D3: an agent limited to some WhatsApp numbers is only a candidate for WhatsApp chats of
//    those numbers (a chat with no number counts for the default number).
//  - E10: an agent limited to some channels is only a candidate for chats of those channels.
//    A chat nobody covers stays waiting and does not hold up the chats behind it.

export const ROUTING_MODES = ["off", "round_robin", "least_busy"];
export const DEFAULT_ROUTING = { mode: "off", max_open: 10, sticky: true };
export const MAX_OPEN_LIMIT = 100;
export const AUTO = "auto"; // value of conversations.assigned_by for automatic routing
const TRIES = 3; // candidates tried for one chat before it is left waiting
const SWEEP_CHATS = 2; // chats the scheduler tick routes per call (keeps the tick inside the subrequest limit)
const TOGGLE_CHATS = 3; // chats routed when an agent turns Available

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

// ---------- settings ----------

export async function getRouting(env, businessId) {
  const rows = await query(env, "select mode, max_open, sticky from routing_settings where business_id = $1", [businessId]);
  if (!rows.length) return { ...DEFAULT_ROUTING };
  const r = rows[0];
  return { mode: r.mode, max_open: Number(r.max_open), sticky: r.sticky === true || r.sticky === "true" || r.sticky === "t" };
}

// Merges the change into the current settings and checks the result.
export function cleanRoutingSettings(input, current = DEFAULT_ROUTING) {
  const body = input && typeof input === "object" ? input : {};
  const out = { ...current };
  if (Object.prototype.hasOwnProperty.call(body, "mode")) {
    if (!ROUTING_MODES.includes(body.mode)) throw new HttpError("mode must be off, round_robin or least_busy", 422);
    out.mode = body.mode;
  }
  if (Object.prototype.hasOwnProperty.call(body, "max_open")) {
    const raw = body.max_open;
    const n = typeof raw === "number" ? raw : /^\d{1,4}$/.test(String(raw ?? "").trim()) ? Number(String(raw).trim()) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > MAX_OPEN_LIMIT) {
      throw new HttpError(`Open chats per agent must be a whole number from 1 to ${MAX_OPEN_LIMIT}`, 422);
    }
    out.max_open = n;
  }
  if (Object.prototype.hasOwnProperty.call(body, "sticky")) {
    if (typeof body.sticky !== "boolean") throw new HttpError("sticky must be true or false", 422);
    out.sticky = body.sticky;
  }
  return out;
}

export async function saveRouting(env, businessId, actorUid, input) {
  const current = await getRouting(env, businessId);
  const next = cleanRoutingSettings(input, current);
  const rows = await query(
    env,
    `insert into routing_settings (business_id, mode, max_open, sticky, updated_by, updated_at)
     values ($1, $2, $3, $4, $5, now())
     on conflict (business_id) do update
       set mode = excluded.mode, max_open = excluded.max_open, sticky = excluded.sticky,
           updated_by = excluded.updated_by, updated_at = now()
     returning mode, max_open, sticky`,
    [businessId, next.mode, next.max_open, next.sticky, String(actorUid)]
  );
  const r = rows[0];
  return { mode: r.mode, max_open: Number(r.max_open), sticky: r.sticky === true || r.sticky === "true" || r.sticky === "t" };
}

// ---------- availability ----------

const OPEN_COUNT_SQL =
  "(select count(*)::int from conversations c where c.business_id = m.business_id and c.assigned_to = m.uid and c.status <> 'closed')";

// One person's own availability and workload.
export async function availabilityFor(env, businessId, uid) {
  const rows = await query(
    env,
    `select m.uid, m.role, m.available, ${OPEN_COUNT_SQL} as open_chats
       from business_members m where m.business_id = $1 and m.uid = $2`,
    [businessId, String(uid)]
  );
  if (!rows.length) throw new HttpError("That person is not on this team", 404);
  const r = rows[0];
  return { uid: r.uid, role: r.role, available: r.available === true || r.available === "t" || r.available === "true", open_chats: Number(r.open_chats) };
}

// Only agents take part in routing, so only an agent's flag means anything.
export async function setAvailability(env, businessId, uid, available) {
  if (typeof available !== "boolean") throw new HttpError("available must be true or false", 422);
  const target = await availabilityFor(env, businessId, uid);
  if (target.role !== "agent") throw new HttpError("Only agents take part in automatic assignment", 422);
  await query(
    env,
    `update business_members set available = $3, available_changed_at = now() where business_id = $1 and uid = $2`,
    [businessId, String(uid), available]
  );
  return { ...target, available };
}

// ---------- ranking (pure) ----------

function stamp(v) {
  if (!v) return null;
  const t = new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

// agents: [{ uid, open_chats, last_routed_at, created_at }] who are already available.
// Returns the ones under the cap, best first. stickyUid goes to the front if it is among them.
export function rankCandidates(settings, agents, stickyUid = null) {
  const cap = Number(settings.max_open);
  const eligible = agents.filter((a) => Number(a.open_chats) < cap);
  eligible.sort((a, b) => {
    if (settings.mode === "least_busy") {
      const d = Number(a.open_chats) - Number(b.open_chats);
      if (d !== 0) return d;
    }
    const ta = stamp(a.last_routed_at);
    const tb = stamp(b.last_routed_at);
    if (ta !== tb) {
      if (ta === null) return -1; // never routed to goes first
      if (tb === null) return 1;
      return ta - tb;
    }
    const ca = stamp(a.created_at) ?? 0;
    const cb = stamp(b.created_at) ?? 0;
    if (ca !== cb) return ca - cb;
    return String(a.uid) < String(b.uid) ? -1 : 1;
  });
  if (settings.sticky && stickyUid) {
    const i = eligible.findIndex((a) => a.uid === stickyUid);
    if (i > 0) eligible.unshift(...eligible.splice(i, 1));
  }
  return eligible;
}

// ---------- routing one chat ----------

// null = routing is off for this business. Otherwise the settings and the agents
// who are available now (possibly none).
async function loadPool(env, businessId) {
  const rows = await query(
    env,
    `select r.mode, r.max_open, r.sticky, m.uid, m.created_at, m.last_routed_at, ${OPEN_COUNT_SQL} as open_chats
       from routing_settings r
       left join business_members m on m.business_id = r.business_id and m.role = 'agent' and m.available
      where r.business_id = $1 and r.mode <> 'off'`,
    [businessId]
  );
  if (!rows.length) return null;
  const first = rows[0];
  const cover = await coverageMap(env, businessId); // never throws; empty = every agent covers everything
  return {
    cover,
    settings: { mode: first.mode, max_open: Number(first.max_open), sticky: first.sticky === true || first.sticky === "t" || first.sticky === "true" },
    agents: rows.filter((r) => r.uid).map((r) => ({
      uid: r.uid,
      created_at: r.created_at,
      last_routed_at: r.last_routed_at,
      open_chats: Number(r.open_chats),
    })),
  };
}

// Whoever held this customer's earlier chat, if anyone still does (the foreign key
// clears the holder when a person leaves the team).
async function previousHolder(env, businessId, conversation) {
  if (!conversation.customer_id) return null;
  const rows = await query(
    env,
    `select assigned_to from conversations
      where business_id = $1 and customer_id = $2 and id <> $3 and assigned_to is not null
      order by created_at desc limit 1`,
    [businessId, conversation.customer_id, conversation.id]
  );
  return rows.length ? rows[0].assigned_to : null;
}

// One statement decides: the chat must still be waiting, the agent must still be
// available and under the cap. Also stamps last_routed_at for round robin.
// Two chats at the very same instant can both pass the cap check, so the cap can
// be passed by one in that race. Nothing else is soft.
async function tryAssign(env, businessId, conversationId, uid, cap) {
  const rows = await query(
    env,
    `with upd as (
       update conversations
          set assigned_to = $3, assigned_at = now(), assigned_by = '${AUTO}', awaiting_route = false
        where id = $1 and business_id = $2 and assigned_to is null and status <> 'closed'
          and exists (select 1 from business_members m where m.business_id = $2 and m.uid = $3 and m.role = 'agent' and m.available)
          and (select count(*) from conversations x where x.business_id = $2 and x.assigned_to = $3 and x.status <> 'closed') < $4::int
        returning *
     ), touch as (
       update business_members set last_routed_at = now()
        where business_id = $2 and uid = $3 and exists (select 1 from upd)
        returning uid
     )
     select * from upd`,
    [conversationId, businessId, uid, cap]
  );
  return rows[0] || null;
}

async function markWaiting(env, businessId, conversationId) {
  await query(
    env,
    `update conversations set awaiting_route = true
      where id = $1 and business_id = $2 and assigned_to is null and status = 'human'`,
    [conversationId, businessId]
  );
}

// Tries the best candidates in order. Returns the updated row, or null.
async function routeWith(env, businessId, conversation, pool) {
  // Only agents who cover this chat's channel and number (checked before any query, so a chat nobody covers costs nothing).
  const agents = pool.agents.filter((a) => agentCoversChat(pool.cover, a.uid, conversation));
  if (!agents.length) return null;
  const prev = pool.settings.sticky ? await previousHolder(env, businessId, conversation) : null;
  const ranked = rankCandidates(pool.settings, agents, prev);
  for (const agent of ranked.slice(0, TRIES)) {
    const row = await tryAssign(env, businessId, conversation.id, agent.uid, pool.settings.max_open);
    if (row) {
      agent.open_chats += 1; // the pool stays right for the next chat of a sweep
      agent.last_routed_at = new Date().toISOString();
      return row;
    }
  }
  return null;
}

// Called when a chat has just been handed to a person. Returns the conversation
// with the new holder filled in, or the same conversation when nothing changed.
// Never throws: a routing problem must never lose or delay a customer message.
export async function autoRoute(env, businessId, conversation) {
  try {
    if (!conversation || !conversation.id || conversation.assigned_to || conversation.status !== "human") return conversation;
    const pool = await loadPool(env, businessId);
    if (!pool) return conversation; // routing is off
    const row = pool.agents.length ? await routeWith(env, businessId, conversation, pool) : null;
    if (row) return { ...conversation, ...row };
    await markWaiting(env, businessId, conversation.id);
    return { ...conversation, awaiting_route: true };
  } catch (err) {
    console.error("auto routing failed", msg(err));
    return conversation;
  }
}

// Routes chats that are waiting, oldest first. opts.notify sends a push to the
// agent who got a chat (the original handoff push could not reach them).
export async function routeWaiting(env, businessId, limit = TOGGLE_CHATS, opts = {}) {
  const pool = await loadPool(env, businessId);
  if (!pool || !pool.agents.length) return 0;
  const n = Math.max(1, Math.min(10, Math.floor(Number(limit)) || 1));
  // Look at more chats than we will route: with D3 and E10 the oldest ones may be on a number or channel nobody available covers.
  const waiting = await query(
    env,
    `select c.id, c.customer_id, c.status, c.assigned_to, c.number_id, c.channel, cu.name as customer_name
       from conversations c left join customers cu on cu.id = c.customer_id and cu.business_id = c.business_id
      where c.business_id = $1 and c.status = 'human' and c.assigned_to is null and c.awaiting_route
      order by coalesce(c.last_message_at, c.created_at) asc
      limit 20`,
    [businessId]
  );
  let done = 0;
  for (const chat of waiting) {
    if (done >= n) break;
    const row = await routeWith(env, businessId, chat, pool);
    if (!row) {
      // Nobody under the cap at all: the rest cannot be routed either. Otherwise this chat just has no taker, try the next.
      if (!pool.agents.some((a) => a.open_chats < pool.settings.max_open)) break;
      continue;
    }
    done++;
    if (opts.notify && row.assigned_to) {
      await pushToBusiness(env, businessId, {
        toUid: row.assigned_to,
        body: `${customerLabel(chat.customer_name, "")} was assigned to you.`,
        conversationId: chat.id,
      }); // never throws
    }
  }
  return done;
}

// The old sweep query (before D3). Used when the D3 tables are not there yet.
const SWEEP_SQL_PLAIN = `select r.business_id from routing_settings r
        where r.mode <> 'off'
          and exists (select 1 from conversations c
                       where c.business_id = r.business_id and c.status = 'human' and c.assigned_to is null and c.awaiting_route)
          and exists (select 1 from business_members m
                       where m.business_id = r.business_id and m.role = 'agent' and m.available
                         and (select count(*) from conversations x where x.business_id = m.business_id and x.assigned_to = m.uid and x.status <> 'closed') < r.max_open)
        order by (select min(coalesce(c.last_message_at, c.created_at)) from conversations c
                   where c.business_id = r.business_id and c.status = 'human' and c.assigned_to is null and c.awaiting_route) asc
        limit 1`;

// D3 (and E10 when withChannels): only businesses with a waiting chat that an available agent under the cap can really take.
// The number limit only judges WhatsApp chats. Each level needs its own columns, so a failed level falls back to the next.
const sweepSql = (withChannels) => `with cand as (
        select c.business_id, coalesce(c.last_message_at, c.created_at) as t
          from routing_settings r
          join conversations c on c.business_id = r.business_id and c.status = 'human' and c.assigned_to is null and c.awaiting_route
          join business_members m on m.business_id = c.business_id and m.role = 'agent' and m.available
         where r.mode <> 'off'
           and (select count(*) from conversations x where x.business_id = m.business_id and x.assigned_to = m.uid and x.status <> 'closed') < r.max_open
           and (not m.numbers_limited
                or coalesce(c.channel, 'whatsapp') <> 'whatsapp'
                or exists (select 1 from number_members nm
                            where nm.business_id = m.business_id and nm.uid = m.uid
                              and nm.number_id = coalesce(c.number_id, (select d.id from whatsapp_numbers d where d.business_id = c.business_id and d.is_default limit 1))))${withChannels ? `
           and (not m.channels_limited
                or exists (select 1 from channel_members cm
                            where cm.business_id = m.business_id and cm.uid = m.uid
                              and cm.channel = coalesce(c.channel, 'whatsapp')))` : ""}
      )
      select business_id from cand group by business_id order by min(t) asc limit 1`;

// Scheduler tick: finds one business that has a waiting chat AND an agent who
// can take it, and routes a few. One cheap query when there is nothing to do.
// Never throws.
export async function runRoutingSweep(env) {
  try {
    let rows;
    try {
      rows = await query(env, sweepSql(true));
    } catch (err) {
      console.error("routing sweep: channel coverage query failed, using the number one", msg(err));
      try {
        rows = await query(env, sweepSql(false));
      } catch (err2) {
        console.error("routing sweep: number coverage query failed, using the plain one", msg(err2));
        rows = await query(env, SWEEP_SQL_PLAIN);
      }
    }
    if (!rows.length) return 0;
    return await routeWaiting(env, rows[0].business_id, SWEEP_CHATS, { notify: true });
  } catch (err) {
    console.error("routing sweep failed", msg(err));
    return 0;
  }
}

// An agent turned Available: hand them waiting chats right away. Best effort.
export async function routeWaitingNow(env, businessId) {
  try {
    return await routeWaiting(env, businessId, TOGGLE_CHATS);
  } catch (err) {
    console.error("route waiting failed", msg(err));
    return 0;
  }
}

