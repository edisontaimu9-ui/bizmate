import { query } from "./db.js";
import { HttpError } from "./http.js";
import { channelNames, isKnownChannel, getChannel } from "./channels/index.js";

// E10: which channels (whatsapp, web, telegram) an agent covers. Same idea as numberAccess.js (D3).
//
// Rules, in one place:
//  - Only agents are limited. Owner and manager cover every channel.
//  - business_members.channels_limited = false (the default) means "all channels", so nothing
//    changes for anyone until a manager limits an agent.
//  - channels_limited = true: the agent covers only the channels in channel_members. A limited
//    agent with no rows covers nothing (a channel that goes away never widens access).
//  - Combined with D3 (numbers): the number limit only judges WhatsApp chats. A web or Telegram
//    chat has no WhatsApp number, so it is never hidden by a number limit. Both limits must pass.
//  - Same visibility rule as D3: a chat assigned to the agent is always theirs; a free chat is
//    seen, claimed, routed and pushed only when its channel is covered.
//  - Safe without the SQL: a failed read means "all channels" (logged), exactly as before.

export const MAX_CHANNELS = 10;

function msg(err) {
  return err instanceof Error ? err.message : String(err);
}

const truthy = (v) => v === true || v === "t" || v === "true";
const split = (s) => String(s || "").split(",").filter(Boolean);

// null = covers every channel. Otherwise the list of channel names. Never throws.
export async function readChannelCoverage(env, businessId, uid) {
  try {
    const rows = await query(
      env,
      `select m.channels_limited as limited,
              (select coalesce(string_agg(cm.channel, ','), '') from channel_members cm
                where cm.business_id = m.business_id and cm.uid = m.uid) as chans
         from business_members m where m.business_id = $1 and m.uid = $2`,
      [businessId, String(uid)]
    );
    if (!rows.length || !truthy(rows[0].limited)) return null;
    return split(rows[0].chans);
  } catch (err) {
    console.error("channel coverage read failed:", msg(err));
    return null;
  }
}

// Every limited agent of the business at once, for routing. Map uid -> channel names (only limited agents). Never throws.
export async function readChannelMap(env, businessId) {
  const map = new Map();
  try {
    const rows = await query(
      env,
      `select m.uid,
              (select coalesce(string_agg(cm.channel, ','), '') from channel_members cm
                where cm.business_id = m.business_id and cm.uid = m.uid) as chans
         from business_members m where m.business_id = $1 and m.role = 'agent' and m.channels_limited`,
      [businessId]
    );
    for (const r of rows) map.set(r.uid, split(r.chans));
  } catch (err) {
    console.error("channel coverage map read failed:", msg(err));
  }
  return map;
}

// Checks a list of channels for "set which channels this agent covers" and returns clean names.
export function cleanChannelNames(input) {
  if (!Array.isArray(input)) throw new HttpError("channels must be a list of channel names", 422);
  const out = [];
  for (const raw of input) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!isKnownChannel(s)) throw new HttpError("channels must be channel names (whatsapp, web or telegram)", 422);
    if (!out.includes(s)) out.push(s);
  }
  if (!out.length) throw new HttpError("Pick at least one channel, or choose all channels", 422);
  if (out.length > MAX_CHANNELS) throw new HttpError(`At most ${MAX_CHANNELS} channels`, 422);
  return out;
}

// The channels this business really uses: it has chats on them or has them connected.
// Never throws. Fewer than 2 means the Team page shows no channel controls.
export async function channelsInUse(env, businessId) {
  const found = new Set();
  const tryRead = async (sql, fn) => {
    try {
      const rows = await query(env, sql, [businessId]);
      fn(rows);
    } catch (err) {
      console.error("channels in use read failed:", msg(err));
    }
  };
  await Promise.all([
    tryRead("select distinct channel from conversations where business_id = $1", (rows) => rows.forEach((r) => found.add(r.channel))),
    tryRead("select 1 from widget_settings where business_id = $1 and enabled limit 1", (rows) => { if (rows.length) found.add("web"); }),
    tryRead("select 1 from telegram_bots where business_id = $1 limit 1", (rows) => { if (rows.length) found.add("telegram"); }),
    tryRead(
      "select 1 where exists (select 1 from whatsapp_numbers where business_id = $1 and status = 'connected') or exists (select 1 from whatsapp_accounts where business_id = $1 and status = 'connected')",
      (rows) => { if (rows.length) found.add("whatsapp"); }
    ),
  ]);
  return channelNames().filter((n) => found.has(n)).map((n) => ({ id: n, label: getChannel(n).label }));
}

// What the Team page shows: the channels in use and, per agent, whether they are limited and to which.
// Owner and manager only (the route checks).
export async function listChannelCoverage(env, businessId) {
  const channels = await channelsInUse(env, businessId);
  const members = await query(
    env,
    `select m.uid, m.channels_limited as limited,
            (select coalesce(string_agg(cm.channel, ','), '') from channel_members cm
              where cm.business_id = m.business_id and cm.uid = m.uid) as chans
       from business_members m where m.business_id = $1 and m.role = 'agent'`,
    [businessId]
  );
  return {
    channels,
    members: members.map((r) => ({ uid: r.uid, limited: truthy(r.limited), channels: split(r.chans) })),
  };
}

// Sets one agent's channels. channels = null means all channels (back to the default).
// The flag is written last when limiting and first when unlimiting, so a half-finished try
// never leaves an agent wider than intended.
export async function setChannelCoverage(env, businessId, uid, channels) {
  const target = await query(env, "select role from business_members where business_id = $1 and uid = $2", [businessId, String(uid)]);
  if (!target.length) throw new HttpError("That person is not on this team", 404);
  if (target[0].role !== "agent") throw new HttpError("Only agents can be limited to channels", 422);

  if (channels === null) {
    await query(env, "update business_members set channels_limited = false where business_id = $1 and uid = $2", [businessId, String(uid)]);
    await query(env, "delete from channel_members where business_id = $1 and uid = $2", [businessId, String(uid)]);
    return { limited: false, channels: [] };
  }
  const names = cleanChannelNames(channels);
  const list = names.join(",");
  await query(
    env,
    "delete from channel_members where business_id = $1 and uid = $2 and not (channel = any(string_to_array($3, ',')))",
    [businessId, String(uid), list]
  );
  await query(
    env,
    `insert into channel_members (business_id, uid, channel)
       select $1, $2, c from unnest(string_to_array($3, ',')) as c
     on conflict (business_id, uid, channel) do nothing`,
    [businessId, String(uid), list]
  );
  await query(env, "update business_members set channels_limited = true where business_id = $1 and uid = $2", [businessId, String(uid)]);
  return { limited: true, channels: names };
}
