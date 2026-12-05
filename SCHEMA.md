# BizMate Database Schema

The schema lives at **`db/schema.sql`**, the source of truth (Postgres on Neon).
Run it in the Neon SQL editor, or with `python ~/sql.py "<SQL>"`,
to create all tables.

## Tables
`users`, `businesses`, `business_members`, `business_settings`, `products`
(products and services share one table via a `type` column — see comment in
`db/schema.sql` for why), `knowledge_items`, `customers`, `conversations`,
`messages`, `whatsapp_accounts`, `webhook_events`, `owner_relay_messages`
(dedupe of relayed owner messages: wamid, business_id, conversation_id,
created_at; no pruning yet).

`businesses.owner_whatsapp_number` (text, optional) is the per-business owner
relay number. If empty, the Worker falls back to the `OWNER_WHATSAPP_NUMBER`
secret.

## Isolation
Every tenant table has a `business_id` column. The Worker resolves
`business_id` server-side from the authenticated Firebase uid's
`business_members` row on every request — it never trusts a `business_id`
sent by the client (see `worker/src/middleware/requireBusiness.js`). Row
Level Security is enabled on every tenant table with no policies defined,
as a second layer — see the comment block at the bottom of `db/schema.sql`
for why RLS policies aren't the primary boundary here (auth is Firebase, not a
Postgres-native auth, so Postgres can't natively check "is this row mine" from the
client's JWT).

## Assignment (C6)
`conversations.assigned_to` (text, a `business_members.uid`, set null if that
member is removed), `assigned_at`, `assigned_by`; `messages.sent_by` (uid of the
staff member who sent a reply, no foreign key). Agents only see chats where
`assigned_to` is their uid or null; owner and manager see all.

## Availability and routing (C7)
`business_members.available` (boolean, default true; only agents are routed to),
`available_changed_at`, `last_routed_at` (set when an agent is chosen by routing,
drives round robin). `conversations.awaiting_route` (boolean, default false): a
chat handed to a person while no agent could take it; cleared when assigned or when
a person changes it. `conversations.assigned_by` is the text `auto` when routing
chose the holder. `routing_settings` (one row per business, no row means off):
`mode` (`off`, `round_robin`, `least_busy`), `max_open` (1 to 100, default 10),
`sticky` (default true), `updated_by`, `updated_at`. Open chats for an agent means
assigned to them and not closed.

## Team activity (C9)
`team_activity` (`business_id`, `actor_uid`, `action`, `target_uid`, `detail` jsonb,
`created_at`): who changed roles, removed people, moved chats, joined, invited or
changed routing. Actions: `invite_created`, `invite_revoked`, `member_joined`,
`role_changed`, `member_removed`, `chats_moved`, `routing_changed`,
`availability_set`. The newest 500 rows per business are kept. `actor_uid` and
`target_uid` are plain text (no foreign key) so the history survives a removal.

## Agent reports (C10)
No new table. The reports read `messages` (`sender`, `sent_by`, `created_at`, `conversation_id`)
and never the message text. Optional index `messages_staff_idx` on `messages (business_id,
created_at)` for rows where `sender = 'owner'`, so the staff reply lookup stays fast.
