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
