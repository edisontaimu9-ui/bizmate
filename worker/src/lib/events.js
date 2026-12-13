import { query, insertOne } from "./db.js";

// J1: what the analytics reports (build plan J) are counted from. Conversation events are written by a
// database trigger (db/j1.sql); this file only adds the reason and who did it, and tags automatic replies.
// Nothing here may break a customer reply, also before db/j1.sql has been run.

// reply_kind of an automatic chat message: ai, fallback (the model failed), keyword, flow, booking,
// order, system, automation, external. Staff messages have none.
export async function insertReply(env, kind, row) {
  try {
    return await insertOne(env, "messages", { ...row, reply_kind: kind });
  } catch (err) {
    if (!/reply_kind/.test(err instanceof Error ? err.message : String(err))) throw err;
    return await insertOne(env, "messages", row);
  }
}

// Call right after the update that changed the chat. Only an event written in the last minute is labelled,
// so a chat that did not actually change leaves old events alone. Never throws.
export async function noteEvent(env, businessId, conversationId, type, { reason = null, actor = null } = {}) {
  try {
    await query(
      env,
      "update conversation_events set reason = coalesce(reason, $4::text), actor = coalesce(actor, $5::text) " +
        "where id = (select id from conversation_events where business_id = $1::uuid and conversation_id = $2::uuid and type = $3 " +
        "and created_at > now() - interval '1 minute' order by id desc limit 1)",
      [businessId, conversationId, type, reason, actor]
    );
  } catch (err) {
    console.error("event note failed", err instanceof Error ? err.message : String(err));
  }
}
