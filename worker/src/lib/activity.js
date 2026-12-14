import { query } from "./db.js";
import { personName } from "./assignment.js";

// C9: a short list of who changed what on the team (roles, removals, chat moves,
// invites, routing). Not a message log. The newest 500 per business are kept.

const KEEP = 500;
export const ACTIONS = [
  "invite_created", "invite_revoked", "member_joined", "role_changed", "member_removed",
  "chats_moved", "routing_changed", "availability_set", "numbers_set", "channels_set",
  "customers_merged", "customers_unmerged", "customers_auto_linked", "assistant_set", "commerce_set", "order_assigned", "handoff_set", "order_pay_link", "online_pay_set", "api_key_created", "api_key_revoked", "hook_created", "hook_revoked", "contacts_exported", "orders_exported", "chats_exported", "business_exported", "leads_exported", "gaps_exported",
];

// Never throws: a logging problem must not undo or block the change itself.
export async function recordActivity(env, businessId, actorUid, action, { target = null, detail = {} } = {}) {
  try {
    if (!ACTIONS.includes(action)) throw new Error("unknown action " + action);
    await query(
      env,
      `insert into team_activity (business_id, actor_uid, action, target_uid, detail) values ($1, $2, $3, $4, $5::jsonb)`,
      [businessId, String(actorUid), action, target === null ? null : String(target), JSON.stringify(detail || {})]
    );
    await query(
      env,
      `delete from team_activity where business_id = $1
         and id in (select id from team_activity where business_id = $1 order by created_at desc, id desc offset ${KEEP})`,
      [businessId]
    );
  } catch (err) {
    console.error("team activity not recorded", err instanceof Error ? err.message : String(err));
  }
}

export async function listActivity(env, businessId, limit = 50) {
  const n = Math.max(1, Math.min(200, Math.floor(Number(limit)) || 50));
  const rows = await query(
    env,
    `select a.id, a.action, a.actor_uid, a.target_uid, a.detail, a.created_at,
            au.display_name as actor_display, au.email as actor_email,
            tu.display_name as target_display, tu.email as target_email,
            du.display_name as dest_display, du.email as dest_email
       from team_activity a
       left join users au on au.id = a.actor_uid
       left join users tu on tu.id = a.target_uid
       left join users du on du.id = a.detail->>'to'
      where a.business_id = $1
      order by a.created_at desc, a.id desc
      limit ${n}`,
    [businessId]
  );
  return rows.map(({ actor_display, actor_email, target_display, target_email, dest_display, dest_email, ...r }) => ({
    ...r,
    actor_name: personName(actor_display, actor_email),
    target_name: r.target_uid ? personName(target_display, target_email) : null,
    // Where moved chats went (names come from users, so they survive a removal).
    to_name: r.detail && r.detail.to ? personName(dest_display, dest_email) : null,
  }));
}
