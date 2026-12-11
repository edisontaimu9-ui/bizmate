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

## Number health (D4)
`number_health` (one row per `phone_number_id`, primary key): `business_id`, `level`
(`green`, `yellow`, `red`, `unknown`), `reasons` jsonb (array of plain sentences),
`quality_rating`, `messaging_limit_tier`, `name_status`, `number_status`,
`display_phone_number`, `verified_name` (all as Meta reports them, upper case for the
ratings and statuses), `token_ok` (null when never checked), `error`, `checked_at`,
`level_since` (when the level last changed; the bell shows a red number from this time)
and `alerted_level` (the level the owner was last told about, so one push goes out per
turn to red). Written by `worker/src/lib/numberHealth.js`. A row whose `phone_number_id`
no longer matches the business's connected number is ignored by the bell. The last
customer message, last send and failed sends are never stored: they are read from
`messages` and `template_sends` on each check.

## WhatsApp numbers (D1a, read since D1b)
`whatsapp_numbers` (`id`, `business_id`, `label`, `phone_number_id` unique, `waba_id`,
`status`, `is_default`, `access_token_enc`, `app_secret_enc`, `verify_token`,
`webhook_key` unique, `connected_at`, `created_at`): several numbers per business, one
default per business (unique partial index). `whatsapp_accounts` is still written by
the connect and disconnect routes and mirrored into this table by
`worker/src/lib/numbersMirror.js` (tried twice, returns true when in step). Since D1b
this table is READ first by the inbound webhook (by `webhook_key` and `phone_number_id`),
`getAccessToken` and `getAccessTokenForBusiness`, and the number health check, through
`worker/src/lib/numberLookup.js`. If this table is missing, the query fails or it has no
row for the number, `whatsapp_accounts` is used (logged as "whatsapp_numbers read
failed"). Templates, catalog, the free-form card, schedules,
sequences and the admin shared numbers still read `whatsapp_accounts` (the default
number) until D5.

Several numbers per business (D1c-2, no new table or column): `whatsapp_accounts` keeps
describing the DEFAULT number (the rest of the app still reads it); every other number lives
only in `whatsapp_numbers` with `is_default = false`. Extra numbers always use the owner's
own Meta token and app secret (encrypted like the first number's) and get their own
`webhook_key` and `verify_token`. At most 5 numbers per business (`MAX_NUMBERS` in
`worker/src/lib/numbersAdmin.js`). Set as default copies that number's details into
`whatsapp_accounts` first, then moves the flag. Remove works only on an extra number
(its chats go back to the default through `conversations.number_id` set null, and its
`number_health` row is deleted). Disconnect (`DELETE /api/whatsapp`) removes every number.
The mirror (`numbersMirror.js`) deletes only the exact number the owner replaced on the main
card (`previous`) and only clears any other default flag. A signed payload on a business's
webhook URL may name any connected number of the same business.

`conversations.number_id` (D1c, `uuid` references `whatsapp_numbers(id)` on delete set
null, indexed): the number the customer last wrote to. Set when a chat is created and
moved when an open chat gets a message on another number
(`findOrCreateActiveConversation`). Null means the business default. Replies from the
dashboard (text and media), appointment notices and the owner relay answer from this
number through `sendingNumberFor` in `worker/src/lib/numberLookup.js`.
Credentials are the same AES-GCM ciphertext as in `whatsapp_accounts`, bound to the
business id.

D2a adds no columns. `GET /api/conversations?number=<whatsapp_numbers.id>` filters by
`conversations.number_id`; a chat with a null `number_id` counts for the business default
number. `GET /api/conversations/numbers` lists the business's connected numbers (id, label,
is_default) for the inbox.

D5: `scheduled_sends.number_id` and `drip_sequences.number_id` (`uuid`, no foreign key, null
means the business default number) hold the number a schedule or sequence sends from.
Template routes (`list`, `create`, `edit`, `delete`, `media-sample`, `send`, `schedule`,
`messages/send`) take an optional `numberId` (`number` in the query for GET and media), a
`whatsapp_numbers.id` of the same business; empty means the default. `templateAccountFor`
in `numberLookup.js` resolves it. Rows without `number_id` behave exactly as before.


D3: `business_members.numbers_limited` (boolean, default false) and the table
`number_members` (`number_id` references `whatsapp_numbers(id)` on delete cascade, `business_id`,
`uid` references `business_members(uid)` on delete cascade, primary key `(number_id, uid)`)
say which WhatsApp numbers an agent covers. `numbers_limited = false` means every number.
When true the agent covers only the numbers in `number_members`; with no rows they cover
none (a removed number never widens access). Only agents are limited. A chat with a null
`number_id` belongs to the default number. A limited agent sees a chat if it is assigned to
them, or if it is unassigned and its number is covered (`worker/src/lib/numberAccess.js`,
used by `assignment.js`, the inbox query, counts, reminders, routing and the push audience).
`GET /api/team/numbers` and `PATCH /api/team/members/:uid/numbers { numberIds }` (owner and
manager; `null` = every number) manage it; activity action `numbers_set`.

E10: `business_members.channels_limited` (boolean, default false) and the table `channel_members`
(`business_id`, `uid` references `business_members(uid)` on delete cascade, `channel` text,
primary key `(business_id, uid, channel)`) say which channels (whatsapp, web, telegram) an
agent covers. `channels_limited = false` means every channel; when true the agent covers only
the listed channels (no rows = none). The D3 number limit now only judges WhatsApp chats, so a
web or Telegram chat is never hidden by a number limit. Both limits must pass
(`worker/src/lib/channelAccess.js`, merged into the same coverage object by `numberAccess.js`).
`GET /api/team/channels` and `PATCH /api/team/members/:uid/channels { channels }` (owner and
manager; `null` = every channel) manage it; activity action `channels_set`.

E12: `conversation_notes.mentions` (text[], default empty) holds the user ids a note mentions; each
mentioned member gets a push (own tag `mention-<chat id>`, no customer data, no note text) that
opens the chat. New table `conversation_presence` (`business_id`, `conversation_id` references
`conversations(id)` on delete cascade, `uid`, `seen_at`, `typing_at`, primary key
`(conversation_id, uid)`, RLS on, no policies): one row per person and open chat, refreshed by a
heartbeat every 10 s from the chat page. In the chat for 30 s after `seen_at`, replying for 12 s
after `typing_at`; rows older than a day are deleted on about one beat in twenty. Nothing reads
it except `POST /api/conversations/:id/presence` (`worker/src/lib/collab.js`).

F13 WooCommerce product import: new table `woo_connections` (`business_id` primary key, `store_url`, `currency`, `keys_enc` = AES-GCM of key and secret with context `<business_id>:woo_keys`, `connected_at`, `last_import_at`, RLS on). Reuses `products.import_source` ('woocommerce') and `import_ref` (product or variation id). Same stock rule as F12.

F12 Shopify product import: `products.import_source` (text, 'shopify') and `products.import_ref` (text, the
Shopify variant id), unique per business through a partial index `products_import_ref_idx`; `import_ref` is null
for every hand made product. New table `shopify_connections` (`business_id` primary key references
`businesses(id)` on delete cascade, `shop_domain`, `shop_name`, `shop_currency`, `token_enc` AES-GCM with context
`<business_id>:shopify_token`, `connected_at`, `last_import_at`, RLS on, no policies). The token is never returned by any route.
Stock rule: `products.stock_qty` is written from Shopify only when the row is created; later imports never write it.
