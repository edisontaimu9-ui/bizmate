import { query } from "./db.js";
import { channelNames, isKnownChannel } from "./channels/index.js";

// E6: per channel switch for the automatic replies. One row per business and channel in
// channel_settings; NO row means the assistant is on, so nothing changes until an owner or
// manager turns a channel off. When a channel is off, the keyword rules, flows, booking and the
// assistant stay silent on it: the chat goes to a person (status human, auto routed, alerts)
// exactly like a handoff. Every read fails OPEN (assistant on) so a missing table or a Neon
// error can never silence a customer by accident.

// Which channels have the assistant switched off. Never throws.
export async function assistantOffChannels(env, businessId) {
  try {
    const rows = await query(
      env,
      "select channel from channel_settings where business_id = $1 and assistant_enabled = false",
      [businessId]
    );
    return new Set(rows.map((r) => r.channel));
  } catch (err) {
    console.error("channel_settings read failed (assistant stays on):", err instanceof Error ? err.message : String(err));
    return new Set();
  }
}

export async function assistantEnabled(env, businessId, channel) {
  return !(await assistantOffChannels(env, businessId)).has(channel);
}

// { whatsapp: true, web: false, telegram: true } for the Channels page.
export async function assistantMap(env, businessId) {
  const off = await assistantOffChannels(env, businessId);
  const out = {};
  for (const name of channelNames()) out[name] = !off.has(name);
  return out;
}

// Saves one channel. Throws on a database error (the route turns it into a clear message).
export async function setAssistantEnabled(env, businessId, channel, enabled, uid) {
  if (!isKnownChannel(channel)) throw new Error(`Unknown channel: ${channel}`);
  await query(
    env,
    "insert into channel_settings (business_id, channel, assistant_enabled, updated_by) values ($1, $2, $3, $4) " +
      "on conflict (business_id, channel) do update set assistant_enabled = excluded.assistant_enabled, " +
      "updated_by = excluded.updated_by, updated_at = now()",
    [businessId, channel, enabled ? "true" : "false", uid ? String(uid) : null]
  );
}
