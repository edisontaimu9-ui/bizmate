import { query } from "./db.js";
import { noteEvent } from "./events.js";
import { autoReturnMinutes, autoReturnDecision, HANDOFF_SLACK_MS } from "./humanState.js";

// H4: a chat with a person where nothing has happened for a while (no message from anyone, no staff
// reply) goes back to the assistant, silently: the customer is not messaged, the next thing they write
// is answered by the assistant. If it cannot answer, the normal handoff (and one team alert) happens again.
// Never handed back: keep_human chats, complaints, payment or order chats (those are marked keep_human
// so the sweep does not look at them again), channels with the assistant switched off.
// Runs on the scheduler tick; never throws.
const MAX_PER_TICK = 5;

// H5: each business can switch it off or choose its own minutes (handoff_settings); $1 is the default minutes for a business with no row.
// The same quiet test is used in the select and in the update, so a reply that lands in between wins.
const QUIET =
  "greatest(c.last_message_at, c.last_staff_reply_at, c.human_since) < now() - (coalesce((select h.auto_return_minutes from handoff_settings h where h.business_id = c.business_id), $1::int) * interval '1 minute')";

export async function runAutoReturn(env, { max = MAX_PER_TICK } = {}) {
  try {
    const envMinutes = autoReturnMinutes(env); // 0 = off for a business with no saved setting
    const minutes = envMinutes || 30;
    const rows = await query(
      env,
      "select c.id, c.business_id, c.intent, c.human_since from conversations c where c.status = 'human' and c.keep_human = false and c.human_since is not null " +
        "and coalesce((select h.auto_return_enabled from handoff_settings h where h.business_id = c.business_id), $3::boolean) " +
        `and ${QUIET} ` +
        "and not exists (select 1 from channel_settings s where s.business_id = c.business_id and s.channel = coalesce(c.channel, 'whatsapp') and s.assistant_enabled = false) " +
        "order by c.human_since asc limit $2::int",
      [minutes, max, envMinutes > 0]
    );
    for (const c of rows) {
      try {
        const since = Date.parse(c.human_since);
        const msgs = await query(
          env,
          "select text from messages where conversation_id = $1::uuid and sender = 'customer' and created_at >= $2::timestamptz order by created_at desc limit 8",
          [c.id, new Date(since - HANDOFF_SLACK_MS).toISOString()]
        );
        const d = autoReturnDecision({ intent: c.intent, texts: msgs.map((m) => m.text) });
        if (d.action === "keep") {
          await query(env, "update conversations set keep_human = true where id = $1::uuid and status = 'human'", [c.id]);
        } else {
          await query(
            env,
            "update conversations c set status = 'assistant', awaiting_route = false where c.id = $2::uuid and c.status = 'human' and c.keep_human = false and " + QUIET,
            [minutes, c.id]
          );
          await noteEvent(env, c.business_id, c.id, "returned", { reason: "auto_return", actor: "system" });
        }
      } catch (err) {
        console.error("auto return failed", err instanceof Error ? err.message : String(err));
      }
    }
  } catch (err) {
    console.error("auto return sweep failed", err instanceof Error ? err.message : String(err));
  }
}
