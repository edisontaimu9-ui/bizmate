-- BizMate schema (Postgres on Neon)
-- Run this in the Neon SQL editor, or with: python ~/sql.py "<SQL>"

create extension if not exists pgcrypto; -- for gen_random_uuid()

-- Users are Firebase Auth users — id is the Firebase uid (text), not a
-- Postgres-generated UUID. Auth itself stays on Firebase; this table is
-- just our profile record, created by the Worker right after signup.
create table users (
  id text primary key,
  email text not null,
  display_name text,
  created_at timestamptz not null default now()
);

create table businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text not null default '',
  location text not null default '',
  phone text not null default '',
  owner_uid text not null references users(id),
  owner_whatsapp_number text,
  owner_last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table business_members (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  uid text not null references users(id),
  role text not null default 'agent' check (role in ('owner', 'manager', 'agent')),
  created_at timestamptz not null default now(),
  unique (business_id, uid)
);
create index idx_business_members_uid on business_members(uid);
create index idx_business_members_business on business_members(business_id);

create table business_settings (
  business_id uuid primary key references businesses(id) on delete cascade,
  opening_hours jsonb not null default '{}'::jsonb,
  delivery text not null default '',
  payment_methods text[] not null default '{}',
  policies text not null default '',
  updated_at timestamptz not null default now()
);

-- Products and services share a table (type column) — a service is just a
-- product without physical stock; same fields, same CRUD, no behavioral
-- difference at MVP stage. Splitting them would duplicate the whole surface
-- for no benefit.
create table products (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  type text not null default 'product' check (type in ('product', 'service')),
  name text not null,
  description text not null default '',
  price numeric(12, 2),
  currency text not null default 'MWK',
  category text not null default '',
  availability text not null default 'available' check (availability in ('available', 'unavailable')),
  enabled boolean not null default true,
  image_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_products_business on products(business_id);

create table knowledge_items (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  type text not null check (type in ('faq', 'instruction')),
  question text,
  answer text,
  content text,
  enabled boolean not null default true,
  file_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index idx_knowledge_business on knowledge_items(business_id);

create table customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  whatsapp_number text not null,
  name text,
  first_seen_at timestamptz not null default now(),
  last_message_at timestamptz,
  unique (business_id, whatsapp_number)
);
create index idx_customers_business on customers(business_id);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  status text not null default 'assistant' check (status in ('assistant', 'human', 'closed')),
  last_message_preview text not null default '',
  last_message_at timestamptz,
  created_at timestamptz not null default now()
);
create index idx_conversations_business on conversations(business_id);
create index idx_conversations_customer on conversations(customer_id);

create table messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  sender text not null check (sender in ('customer', 'assistant', 'owner')),
  text text not null,
  whatsapp_message_id text,
  created_at timestamptz not null default now()
);
create index idx_messages_conversation on messages(conversation_id);
create index idx_messages_business on messages(business_id);

create table whatsapp_accounts (
  business_id uuid primary key references businesses(id) on delete cascade,
  phone_number_id text,
  waba_id text,
  status text not null default 'disconnected' check (status in ('connected', 'disconnected')),
  connected_at timestamptz
);

create table webhook_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references businesses(id) on delete set null,
  source text not null default 'whatsapp',
  raw_payload jsonb not null,
  processed boolean not null default false,
  created_at timestamptz not null default now()
);

create table owner_relay_messages (
  wamid text primary key,
  business_id text,
  conversation_id text,
  created_at timestamptz not null default now()
);

-- Row Level Security: enabled on every tenant table, with NO policies
-- defined. That means the anon/authenticated Supabase keys get zero access
-- by default. This matters because auth in this app is Firebase, not
-- Supabase Auth — so Postgres has no reliable way to check "is this row
-- mine" from a client-supplied JWT. The real trust boundary is the Worker,
-- which uses the service_role key (bypasses RLS entirely) and always
-- resolves business_id from the caller's verified Firebase uid before
-- querying — see worker/src/middleware/requireBusiness.js. RLS here is
-- defense-in-depth: even if the service_role key ever leaked into a client
-- bundle by mistake, these policies are what you'd tighten next, not what
-- you're relying on today.
alter table businesses enable row level security;
alter table business_members enable row level security;
alter table business_settings enable row level security;
alter table products enable row level security;
alter table knowledge_items enable row level security;
alter table customers enable row level security;
alter table conversations enable row level security;
alter table messages enable row level security;
alter table whatsapp_accounts enable row level security;
alter table webhook_events enable row level security;

-- Webhook idempotency: Meta retries deliveries, so one WhatsApp message id
-- may be stored only once per business.
create unique index if not exists messages_business_wamid_uniq
  on messages (business_id, whatsapp_message_id)
  where whatsapp_message_id is not null;

-- A Meta phone_number_id may belong to only one business; the webhook routes
-- inbound messages by it, so duplicates would misroute customer messages.
create unique index if not exists whatsapp_accounts_phone_number_id_uniq
  on whatsapp_accounts (phone_number_id)
  where phone_number_id is not null;

-- One open (non-closed) conversation per customer; concurrent first messages
-- can otherwise create duplicates and split a customer's chat.
create unique index if not exists conversations_one_open_per_customer
  on conversations (customer_id)
  where status <> 'closed';

-- Per-business WhatsApp credentials (each business uses its OWN Meta app).
-- access_token_enc / app_secret_enc are AES-GCM ciphertext (see
-- worker/src/lib/credentials.js), never plaintext. webhook_key is the random
-- part of that business's webhook URL; verify_token is its Meta handshake value.
alter table whatsapp_accounts
  add column if not exists access_token_enc text,
  add column if not exists app_secret_enc text,
  add column if not exists verify_token text,
  add column if not exists webhook_key text;

create unique index if not exists whatsapp_accounts_webhook_key_uniq
  on whatsapp_accounts (webhook_key)
  where webhook_key is not null;

-- template_sends: one row per template message attempt (manual, scheduled and
-- drip sends). Documented from the live database after the fact; the column
-- names and types were checked live, constraints and defaults below are not.
-- status: pending, accepted, failed. delivery_status: sent, delivered, read,
-- failed (set from Meta status webhooks, see worker/src/lib/templateStatus.js).
create table if not exists template_sends (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  customer_id uuid,
  template_name text not null,
  language text,
  status text,
  wamid text,
  error text,
  created_at timestamptz not null default now(),
  delivery_status text,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  replied_at timestamptz,
  billable boolean,
  pricing_category text
);

-- push_subscriptions: one row per browser/device that turned on notifications
-- (Settings page). endpoint is unique. p256dh and auth are stored for a later
-- encrypted payload version; the first version sends empty pushes.
create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  user_uid text not null,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  last_error text
);
create index if not exists push_subscriptions_business_idx on push_subscriptions (business_id);
alter table push_subscriptions enable row level security;

-- ---------------------------------------------------------------------------
-- WhatsApp marketing and campaigns (contacts, consent, segments, scheduling,
-- drip sequences). These were added to the live database by hand, one SQL
-- command at a time, and never written back here, so a database built from the
-- top of this file alone had no contact tags, custom fields or consent columns.
-- Everything below is idempotent: safe on a new database (creates it) and on
-- the live one (changes nothing). Reconstructed from the Worker code; where it
-- ever differs from the live database, the live database is right.
-- ---------------------------------------------------------------------------

-- Contacts: tags, custom fields and opt-in / opt-out consent.
alter table customers
  add column if not exists tags text[] not null default '{}',
  add column if not exists custom_fields jsonb not null default '{}'::jsonb,
  add column if not exists opt_in_status text not null default 'unknown'
    check (opt_in_status in ('unknown', 'opted_in', 'opted_out')),
  add column if not exists opt_in_at timestamptz,
  add column if not exists opt_in_source text,
  add column if not exists opted_out_at timestamptz;

-- Saved segments: a saved filter (rules = {"tags": [...], "fields": [{"key","value"}]}).
create table if not exists segments (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  name text not null,
  rules jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists segments_business_idx on segments (business_id);

-- Scheduled template sends: one row per contact, claimed by the cron tick.
-- status: scheduled, sending, sent, failed, skipped, cancelled.
-- attempts counts claims (a stuck "sending" row is requeued up to 3 times).
create table if not exists scheduled_sends (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  batch_id text not null,
  customer_id text not null,
  template_name text not null,
  language text not null,
  variables jsonb,
  header_media jsonb,
  run_at timestamptz not null,
  status text not null default 'scheduled',
  detail text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists scheduled_sends_due_idx on scheduled_sends (status, run_at);
create index if not exists scheduled_sends_business_batch_idx on scheduled_sends (business_id, batch_id);

-- Drip sequences: a sequence has ordered steps, a contact is enrolled in it.
create table if not exists drip_sequences (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  name text not null,
  stop_on_reply boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists drip_sequences_business_idx on drip_sequences (business_id);

create table if not exists drip_steps (
  id uuid primary key default gen_random_uuid(),
  sequence_id uuid not null references drip_sequences(id) on delete cascade,
  business_id text not null,
  position integer not null,
  template_name text not null,
  language text not null,
  variables jsonb,
  header_media jsonb,
  delay_minutes integer not null default 0,
  unique (sequence_id, position)
);

-- status: active, sending, completed, stopped, failed.
create table if not exists drip_enrollments (
  id uuid primary key default gen_random_uuid(),
  business_id text not null,
  sequence_id uuid not null references drip_sequences(id) on delete cascade,
  customer_id text not null,
  next_position integer not null default 1,
  next_run_at timestamptz not null default now(),
  status text not null default 'active',
  detail text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (sequence_id, customer_id)
);
create index if not exists drip_enrollments_due_idx on drip_enrollments (status, next_run_at);
create index if not exists drip_enrollments_sequence_idx on drip_enrollments (sequence_id, status);

alter table segments enable row level security;
alter table scheduled_sends enable row level security;
alter table drip_sequences enable row level security;
alter table drip_steps enable row level security;
alter table drip_enrollments enable row level security;
alter table template_sends enable row level security;

-- Delivery, read and reply tracking (template_sends) is queried by business and
-- date for Analytics and the engagement report.
create index if not exists template_sends_business_created_idx on template_sends (business_id, created_at desc);
create index if not exists template_sends_wamid_idx on template_sends (wamid) where wamid is not null;

-- Keyword auto-replies. A customer message that matches a rule gets the fixed
-- reply with no LLM call. match_type: 'exact' (whole message equals a keyword)
-- or 'contains' (keyword appears as whole words). handoff: switch the chat to
-- human after replying.
create table if not exists keyword_rules (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  keywords text[] not null,
  match_type text not null default 'contains' check (match_type in ('exact', 'contains')),
  reply text not null,
  handoff boolean not null default false,
  enabled boolean not null default true,
  hits integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_keyword_rules_business on keyword_rules(business_id);
alter table keyword_rules enable row level security;

-- Conversation flows (info collection with branching). steps is a jsonb array:
-- { question, label, type: 'text'|'number'|'choice', choices: [..],
--   next: { "<choiceIndex>": <stepIndex or -1 for end> }, goto: <stepIndex or -1> }
-- A keyword in trigger_keywords starts the flow. Answers are saved to
-- customers.collected and the owner is notified on completion.
create table if not exists flows (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  name text not null,
  trigger_keywords text[] not null,
  steps jsonb not null,
  completion_message text not null default 'Thanks, we have your details. Someone will be in touch soon.',
  enabled boolean not null default true,
  completions integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flows_business on flows(business_id);
alter table flows enable row level security;

-- status: active, completed, cancelled.
create table if not exists flow_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  flow_id uuid not null references flows(id) on delete cascade,
  step_index integer not null default 0,
  taken integer not null default 0,
  answers jsonb not null default '{}',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_flow_sessions_conv on flow_sessions(conversation_id, status);
alter table flow_sessions enable row level security;

alter table customers add column if not exists collected jsonb not null default '{}';

-- Appointment booking. One settings row per business; customers book in chat
-- (booking_sessions holds the conversation state), the owner confirms or
-- declines on the Appointments page. status: pending, confirmed, declined,
-- cancelled. Times are stored in UTC and shown in booking_settings.tz.
create table if not exists booking_settings (
  business_id uuid primary key references businesses(id) on delete cascade,
  enabled boolean not null default false,
  trigger_keywords text[] not null default '{appointment,book,booking}',
  work_days integer[] not null default '{1,2,3,4,5,6}',
  open_time text not null default '08:00',
  close_time text not null default '17:00',
  slot_minutes integer not null default 60,
  days_ahead integer not null default 7,
  capacity integer not null default 1,
  tz text not null default 'Africa/Blantyre',
  updated_at timestamptz not null default now()
);
create table if not exists appointments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  service text not null default '',
  starts_at timestamptz not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_appointments_business on appointments(business_id, starts_at);
create table if not exists booking_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  state text not null default 'service',
  data jsonb not null default '{}',
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_booking_sessions_conv on booking_sessions(conversation_id, status);
alter table booking_settings enable row level security;
alter table appointments enable row level security;
alter table booking_sessions enable row level security;

-- Lead qualification. Choice steps can carry points (step.scores) and number
-- steps can add points above a minimum (step.score_min, step.score_points).
-- A finished flow with hot_threshold > 0 labels the customer hot (score >=
-- threshold), warm (score >= half) or cold, stored on customers.
alter table flows add column if not exists hot_threshold integer not null default 0;
alter table flow_sessions add column if not exists score integer not null default 0;
alter table customers add column if not exists lead_score integer;
alter table customers add column if not exists lead_status text;
alter table customers add column if not exists lead_flow text;
alter table customers add column if not exists lead_at timestamptz;

-- Knowledge imported from a web page remembers where it came from.
alter table knowledge_items add column if not exists source_url text;

-- What the customer wants, set by the assistant on each reply:
-- sales, support, complaint, booking or other.
alter table conversations add column if not exists intent text;

-- WhatsApp catalogue sync. catalog_id is the Meta Commerce Manager catalogue
-- connected to the business's WhatsApp account; website_url is used as each
-- product's required link.
create table if not exists catalog_settings (
  business_id uuid primary key references businesses(id) on delete cascade,
  catalog_id text not null default '',
  website_url text not null default '',
  brand text not null default '',
  visible boolean not null default false,
  last_synced_at timestamptz,
  last_sync_summary text not null default '',
  updated_at timestamptz not null default now()
);
alter table catalog_settings enable row level security;

-- Saved replies: short canned answers the owner picks in a chat (C2).
-- {{name}} and {{field:key}} are filled in the browser from the customer.
create table if not exists saved_replies (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  title text not null,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists saved_replies_business_idx on saved_replies (business_id, title);
alter table saved_replies enable row level security;
-- E9: limit a reply to one channel. null means every channel.
alter table saved_replies add column if not exists channel text check (channel is null or channel in ('whatsapp','web','telegram'));

-- Internal notes on a conversation (C3). Staff only, never sent to the customer.
create table if not exists conversation_notes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  author_uid text not null,
  body text not null,
  created_at timestamptz not null default now()
);
create index if not exists conversation_notes_conv_idx on conversation_notes (conversation_id, created_at);
alter table conversation_notes enable row level security;
-- E12: who a note mentions (user ids). Each mentioned member gets a push.
alter table conversation_notes add column if not exists mentions text[] not null default '{}';

-- E12: who has a chat open right now ("Ali is replying"). One row per person and chat, refreshed by a
-- heartbeat every ~10 s while the chat page is open. Short lived: rows older than a day are deleted.
create table if not exists conversation_presence (
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  uid text not null,
  seen_at timestamptz not null default now(),
  typing_at timestamptz,
  primary key (conversation_id, uid)
);
alter table conversation_presence enable row level security;

-- Follow-up reminders on a conversation (C4). The scheduler tick pushes them once
-- when due (pending -> fired); the owner marks them done.
create table if not exists conversation_reminders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  created_by text not null,
  due_at timestamptz not null,
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'fired', 'done')),
  fired_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists conversation_reminders_due_idx on conversation_reminders (status, due_at);
create index if not exists conversation_reminders_conv_idx on conversation_reminders (conversation_id);
alter table conversation_reminders enable row level security;

-- Media on chat messages: image, audio (voice note), video and document (C11).
-- media_type, media_url and media_mime already exist on the live database;
-- these statements are safe to run again.
alter table messages add column if not exists media_type text;
alter table messages add column if not exists media_url text;
alter table messages add column if not exists media_mime text;
alter table messages add column if not exists media_filename text;
alter table messages drop constraint if exists messages_media_type_check;
alter table messages add constraint messages_media_type_check check (media_type is null or media_type in ('image', 'audio', 'video', 'document'));

-- ---------------------------------------------------------------------------
-- Team accounts and roles (C5). Roles are owner, manager, agent. "staff" was an
-- unused early role and becomes agent. One account belongs to one business.
-- Run on the live database one statement at a time (see MEMORY.md).
-- ---------------------------------------------------------------------------
alter table business_members drop constraint if exists business_members_role_check;
update business_members set role = 'agent' where role = 'staff';
alter table business_members add constraint business_members_role_check check (role in ('owner', 'manager', 'agent'));
alter table business_members alter column role set default 'agent';
create unique index if not exists uq_business_members_uid on business_members (uid);

-- Invites: the code is shown once, only its SHA-256 is stored. Single use,
-- expires after 7 days, the role is fixed when the invite is made.
create table if not exists team_invites (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  code_hash text not null unique,
  role text not null check (role in ('manager', 'agent')),
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by text
);
create index if not exists team_invites_business_idx on team_invites (business_id);
alter table team_invites enable row level security;

-- ---------------------------------------------------------------------------
-- Manual assignment and the shared inbox (C6).
-- assigned_to is a team member's uid. If that person is removed from the team
-- the chat goes back to unassigned by itself (on delete set null).
-- messages.sent_by is the uid of the staff member who sent a reply (no foreign
-- key: the history stays when someone leaves). Run on the live database one
-- statement at a time (see MEMORY.md).
-- ---------------------------------------------------------------------------
alter table conversations
  add column if not exists assigned_to text references business_members(uid) on delete set null,
  add column if not exists assigned_at timestamptz,
  add column if not exists assigned_by text;
create index if not exists conversations_assigned_idx on conversations (business_id, assigned_to);
alter table messages add column if not exists sent_by text;

-- Shared WhatsApp setup (your own numbers), managed on /pages/admin-whatsapp.html
-- instead of Worker secrets. Run this block once in the Neon SQL editor.
create table if not exists platform_whatsapp (
  id int primary key default 1 check (id = 1),
  access_token_enc text,
  app_secret_enc text,
  verify_token text,
  updated_at timestamptz not null default now()
);

create table if not exists shared_numbers (
  phone_number_id text primary key,
  label text,
  created_at timestamptz not null default now()
);

create table if not exists platform_admins (
  email text primary key
);

alter table platform_whatsapp enable row level security;
alter table shared_numbers enable row level security;
alter table platform_admins enable row level security;

-- Make yourself the admin (use the email you sign in with, already verified):
-- insert into platform_admins (email) values ('your-email@example.com') on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Availability, workload and automatic routing (C7).
-- business_members.available: an agent who is away gets no automatic chats and no
-- push for unassigned chats. last_routed_at drives round robin.
-- conversations.awaiting_route: a chat that was handed to a person while nobody
-- could take it; the scheduler tick assigns it when an agent frees up.
-- routing_settings: one row per business (no row = routing off).
-- Run on the live database one statement at a time (see MEMORY.md).
-- ---------------------------------------------------------------------------
alter table business_members
  add column if not exists available boolean not null default true,
  add column if not exists available_changed_at timestamptz,
  add column if not exists last_routed_at timestamptz;
alter table conversations add column if not exists awaiting_route boolean not null default false;
create index if not exists conversations_awaiting_route_idx on conversations (business_id) where awaiting_route;
create table if not exists routing_settings (
  business_id uuid primary key references businesses(id) on delete cascade,
  mode text not null default 'off' check (mode in ('off', 'round_robin', 'least_busy')),
  max_open integer not null default 10 check (max_open between 1 and 100),
  sticky boolean not null default true,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table routing_settings enable row level security;

-- ---------------------------------------------------------------------------
-- Team activity (C9): who changed roles, removed people, moved chats, changed routing.
-- Run on the live database one statement at a time (see MEMORY.md).
-- ---------------------------------------------------------------------------
create table if not exists team_activity (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  actor_uid text not null,
  action text not null,
  target_uid text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists team_activity_business_idx on team_activity (business_id, created_at desc);
alter table team_activity enable row level security;

-- ---------------------------------------------------------------------------
-- Agent reports (C10): speeds up the staff reply lookups. Optional, nothing breaks without it.
-- Run on the live database (see MEMORY.md).
-- ---------------------------------------------------------------------------
create index if not exists messages_staff_idx on messages (business_id, created_at) where sender = 'owner';


-- D4: connection status and messaging health of a WhatsApp number. One row per
-- phone_number_id, written by worker/src/lib/numberHealth.js (page load, scheduler
-- tick, operator Check now). level: green, yellow, red, unknown. level_since is when
-- the level last changed (the bell shows a red number from that time). alerted_level
-- is the level the owner was last told about, so a push goes out once per turn to red.
create table if not exists number_health (
  phone_number_id text primary key,
  business_id uuid not null references businesses(id) on delete cascade,
  level text not null default 'unknown' check (level in ('green', 'yellow', 'red', 'unknown')),
  reasons jsonb not null default '[]'::jsonb,
  quality_rating text,
  messaging_limit_tier text,
  name_status text,
  number_status text,
  display_phone_number text,
  verified_name text,
  token_ok boolean,
  error text,
  checked_at timestamptz not null default now(),
  level_since timestamptz not null default now(),
  alerted_level text
);
create index if not exists number_health_business_idx on number_health (business_id);
alter table number_health enable row level security;

-- D1a: whatsapp_numbers, the table that will hold SEVERAL numbers per business.
-- For now it only MIRRORS whatsapp_accounts (one default row per business, kept in
-- step by worker/src/lib/numbersMirror.js on connect and disconnect). Nothing reads
-- it yet: whatsapp_accounts stays the source of truth until D1b. Credentials are the
-- same AES-GCM ciphertext, bound to the business id, so rows copy over as they are.
create table if not exists whatsapp_numbers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  label text,
  phone_number_id text not null,
  waba_id text,
  status text not null default 'connected' check (status in ('connected', 'disconnected')),
  is_default boolean not null default false,
  access_token_enc text,
  app_secret_enc text,
  verify_token text,
  webhook_key text,
  connected_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists whatsapp_numbers_phone_number_id_uniq on whatsapp_numbers (phone_number_id);
create unique index if not exists whatsapp_numbers_webhook_key_uniq on whatsapp_numbers (webhook_key) where webhook_key is not null;
create unique index if not exists whatsapp_numbers_one_default on whatsapp_numbers (business_id) where is_default;
create index if not exists whatsapp_numbers_business_idx on whatsapp_numbers (business_id);
alter table whatsapp_numbers enable row level security;

-- One-time backfill from the existing single row per business. Safe to run again.
insert into whatsapp_numbers (business_id, phone_number_id, waba_id, status, is_default, access_token_enc, app_secret_enc, verify_token, webhook_key, connected_at)
select business_id, phone_number_id, waba_id, status, true, access_token_enc, app_secret_enc, verify_token, webhook_key, connected_at
from whatsapp_accounts
where phone_number_id is not null
on conflict (phone_number_id) do nothing;

-- D1c: conversations remember the number the customer last wrote to, so replies leave from
-- that number. Nullable: empty means the business default number. If the number row is
-- removed the column goes back to null. Run each statement as its own call.
alter table conversations add column if not exists number_id uuid references whatsapp_numbers(id) on delete set null;
create index if not exists conversations_number_idx on conversations (number_id);
update conversations c set number_id = n.id from whatsapp_numbers n where n.business_id = c.business_id and n.is_default and c.number_id is null;
-- end D1c

-- D5: which WhatsApp number a scheduled send batch and a drip sequence sends from.
-- Null means the business default number. No foreign key on purpose: if the number is
-- removed later the rows fail with a clear message instead of silently sending from another number.
alter table scheduled_sends add column if not exists number_id uuid;
alter table drip_sequences add column if not exists number_id uuid;

-- D3: which WhatsApp numbers an agent covers. business_members.numbers_limited = false (the
-- default) means every number, so nothing changes until a manager limits an agent. When it is
-- true the agent covers only the numbers in number_members (a limited agent with no rows
-- covers none, so removing a number never widens access). Run each statement as its own call.
create table if not exists number_members (
  number_id uuid not null references whatsapp_numbers(id) on delete cascade,
  business_id uuid not null references businesses(id) on delete cascade,
  uid text not null references business_members(uid) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (number_id, uid)
);
create index if not exists number_members_business_uid_idx on number_members (business_id, uid);
alter table number_members enable row level security;
alter table business_members add column if not exists numbers_limited boolean not null default false;

-- E10: which channels (whatsapp, web, telegram) an agent covers. business_members.channels_limited
-- = false (the default) means every channel, so nothing changes until a manager limits an agent.
-- When it is true the agent covers only the channels in channel_members (a limited agent with no
-- rows covers none). The number limit above only judges WhatsApp chats. Run each statement as its own call.
create table if not exists channel_members (
  business_id uuid not null references businesses(id) on delete cascade,
  uid text not null references business_members(uid) on delete cascade,
  channel text not null,
  created_at timestamptz not null default now(),
  primary key (business_id, uid, channel)
);
alter table channel_members enable row level security;
alter table business_members add column if not exists channels_limited boolean not null default false;

-- D2b: one open chat per customer AND number (a null number counts as one "no number" slot).
-- Run in this order, each as its own call. The new index is created first so a customer is
-- never unprotected; the old per-customer index is dropped last. Until the drop is run, the
-- Worker keeps the old behaviour (one chat that follows the last number used).
create unique index if not exists conversations_one_open_per_customer_number
  on conversations (customer_id, coalesce(number_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'closed';
drop index if exists conversations_one_open_per_customer;
-- end D2b

-- D6 to D8: Embedded Signup, WhatsApp Business app coexistence, history import.
-- Nothing here changes behaviour until META_APP_ID and META_ES_CONFIG_ID are set in
-- worker/wrangler.toml (Meta must approve BizMate as a Tech Provider first). Run each
-- statement as its own call.
alter table whatsapp_numbers add column if not exists connection text not null default 'manual';
alter table whatsapp_numbers add column if not exists coexistence boolean not null default false;
alter table whatsapp_numbers add column if not exists register_pin_enc text;
alter table whatsapp_numbers add column if not exists history_status text;
alter table whatsapp_numbers add column if not exists history_progress integer;
alter table whatsapp_numbers add column if not exists history_threads integer not null default 0;
alter table whatsapp_numbers add column if not exists history_messages integer not null default 0;
alter table whatsapp_numbers add column if not exists history_updated_at timestamptz;
-- source: null = a normal message; business_app = typed in the WhatsApp Business app and
-- mirrored (D7); history = imported from the Business app history (D8). Reports and the
-- "last customer message" times ignore these so imports never look like new activity.
alter table messages add column if not exists source text;
-- imported: a closed chat made by the history import. Always closed, one per customer and number.
alter table conversations add column if not exists imported boolean not null default false;
create unique index if not exists conversations_one_imported_per_customer_number
  on conversations (customer_id, coalesce(number_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where imported;
-- end D6 to D8

-- E1: channel foundation. WhatsApp stays the only channel; nothing visible changes.
-- conversations.channel / external_id: which channel a chat is on and the customer's address there
-- (null external_id on a WhatsApp chat: the customer's number is the address).
alter table conversations add column if not exists channel text not null default 'whatsapp', add column if not exists external_id text;
-- customer_identities: one row per customer and channel address. Backfilled from customers.whatsapp_number.
-- Only non-WhatsApp channels read it in E1; E5 re-runs the (idempotent) backfill before it relies on it.
create table if not exists customer_identities (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete cascade,
  channel text not null,
  external_id text not null,
  display_name text,
  created_at timestamptz not null default now(),
  unique (business_id, channel, external_id)
);
alter table customer_identities enable row level security;
insert into customer_identities (business_id, customer_id, channel, external_id) select business_id, id, 'whatsapp', whatsapp_number from customers where whatsapp_number is not null on conflict do nothing;
-- A visitor on a non-phone channel has no phone number. The unique (business_id, whatsapp_number) stays; Postgres allows many nulls in it.
alter table customers alter column whatsapp_number drop not null;

-- E2: website live chat widget. One settings row per business. public_key goes in the
-- embed snippet (it is public). allowed_origins = the sites that may embed the widget
-- (becomes the frame-ancestors of the chat page). hours null = always open.
create table if not exists widget_settings (
  business_id uuid primary key references businesses(id) on delete cascade,
  public_key text not null unique,
  enabled boolean not null default false,
  allowed_origins text[] not null default '{}',
  color text not null default '#0f7a6e',
  title text not null default 'Chat with us',
  greeting text not null default 'Hi! How can we help you today?',
  offline_message text not null default 'We are offline right now. Leave your message and how to reach you, and we will get back to you.',
  hours jsonb,
  tz text not null default 'Africa/Blantyre',
  ask_contact boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table widget_settings enable row level security;

-- E3: Telegram. One bot per business. The token and the webhook secret are stored encrypted
-- (CREDENTIALS_ENCRYPTION_KEY). webhook_key is the per-business URL part. bot_id is unique so one
-- bot cannot be connected to two businesses.
create table if not exists telegram_bots (
  business_id uuid primary key references businesses(id) on delete cascade,
  bot_id bigint not null unique,
  username text not null,
  bot_name text,
  token_enc text not null,
  secret_enc text not null,
  webhook_key text not null unique,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table telegram_bots enable row level security;

-- E4: where a customer first came from. customers.first_channel / first_source /
-- first_source_details are written once, on the first message, and never overwritten.
-- first_source is one of: whatsapp_ad, website, telegram_link, direct (null = not known).
-- conversations.source is the same for each chat (details jsonb: ad headline, page, utm, start payload).
alter table customers add column if not exists first_channel text, add column if not exists first_source text, add column if not exists first_source_details jsonb;
alter table conversations add column if not exists source jsonb;
-- Customers that already exist: the channel is known, the source is not.
update customers set first_channel = 'whatsapp' where first_channel is null and whatsapp_number is not null;
update customers u set first_channel = i.channel from (select distinct on (customer_id) customer_id, channel from customer_identities where channel <> 'whatsapp' order by customer_id, created_at) i where u.id = i.customer_id and u.first_channel is null;

-- E5: one customer, several channels. Run each statement as its own call, in this order.
-- customer_merges is the undo log: what moved when two profiles were merged. The merged-away
-- profile stays as an empty shell (merged_into points to the one that survived).
create table if not exists customer_merges (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references businesses(id) on delete cascade,
  kept_id uuid not null references customers(id) on delete cascade,
  merged_id uuid not null references customers(id) on delete cascade,
  actor text not null,
  method text not null,
  snapshot jsonb not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by text
);
alter table customer_merges enable row level security;
alter table customers add column if not exists merged_into uuid;
-- One open chat per customer, number AND channel address (a merged person has a WhatsApp chat and a Telegram chat open at once).
create unique index if not exists conversations_one_open_per_customer_identity on conversations (customer_id, coalesce(number_id, '00000000-0000-0000-0000-000000000000'::uuid), channel, coalesce(external_id, '')) where status <> 'closed';
drop index if exists conversations_one_open_per_customer_number;

-- E6: per channel switch for the automatic replies (assistant, keyword rules, flows, booking).
-- One row per business and channel; no row means on. Run each statement as its own call.
create table if not exists channel_settings (
  business_id uuid not null references businesses(id) on delete cascade,
  channel text not null check (channel in ('whatsapp', 'web', 'telegram')),
  assistant_enabled boolean not null default true,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (business_id, channel)
);
alter table channel_settings enable row level security;

-- E9b: owner-set start chips (quick reply buttons) for the website chat and Telegram.
-- One row per business. chips is a jsonb list of { id, label, text }, at most 4. No row means no chips.
-- Run each statement as its own call.
create table if not exists start_chips (
  business_id uuid primary key references businesses(id) on delete cascade,
  chips jsonb not null default '[]'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table start_chips enable row level security;

-- F1: commerce foundation (orders, order items, order events, commerce settings, product stock and sku).
-- Same statements as db/f1.sql. Run each as its own call.
alter table products add column if not exists stock_qty integer check (stock_qty is null or stock_qty >= 0), add column if not exists sku text not null default '';
create table if not exists commerce_settings (business_id uuid primary key references businesses(id) on delete cascade, enabled boolean not null default false, require_address boolean not null default false, min_order numeric(12,2) not null default 0, next_order_no integer not null default 1001, updated_at timestamptz not null default now());
alter table commerce_settings enable row level security;
create table if not exists orders (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, order_no integer not null, customer_id uuid references customers(id) on delete set null, conversation_id uuid references conversations(id) on delete set null, channel text not null default 'manual', source text not null default 'staff' check (source in ('staff', 'chat', 'catalogue')), status text not null default 'placed' check (status in ('draft', 'placed', 'confirmed', 'packed', 'out_for_delivery', 'delivered', 'cancelled')), payment_method text not null default '', payment_status text not null default 'unpaid' check (payment_status in ('unpaid', 'paid', 'cod', 'refunded')), subtotal numeric(12,2) not null default 0, total numeric(12,2) not null default 0, currency text not null default 'MWK', customer_name text not null default '', customer_phone text not null default '', delivery_address text not null default '', note text not null default '', tracking_note text not null default '', created_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (business_id, order_no));
alter table orders enable row level security;
create table if not exists order_items (order_id uuid not null references orders(id) on delete cascade, line_no smallint not null, business_id uuid not null references businesses(id) on delete cascade, product_id uuid references products(id) on delete set null, name text not null, sku text not null default '', unit_price numeric(12,2) not null, qty integer not null check (qty > 0), line_total numeric(12,2) not null, stock_applied boolean not null default false, primary key (order_id, line_no));
alter table order_items enable row level security;
create table if not exists order_events (id uuid primary key default gen_random_uuid(), seq bigint generated always as identity, order_id uuid not null references orders(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, kind text not null, from_value text, to_value text, detail text not null default '', actor_uid text, created_at timestamptz not null default now());
create index if not exists order_events_order_idx on order_events (order_id, created_at);
alter table order_events enable row level security;

-- F2: product browsing in chat (switch and trigger words on commerce_settings, one session row per chat).
-- Same statements as db/f2.sql. Run each as its own call.
alter table commerce_settings add column if not exists browse_enabled boolean not null default false, add column if not exists browse_keywords text[] not null default '{menu,catalogue,catalog,products,shop,"price list"}';
create table if not exists browse_sessions (conversation_id uuid primary key references conversations(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, state jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
alter table browse_sessions enable row level security;

-- F2b: send the product menu as WhatsApp catalogue messages (own Meta app numbers with a linked catalogue).
alter table commerce_settings add column if not exists browse_meta boolean not null default false;

-- F3: ordering in chat (switch on commerce_settings, one cart and checkout row per chat).
alter table commerce_settings add column if not exists chat_orders boolean not null default false;
create table if not exists order_sessions (conversation_id uuid primary key references conversations(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, cart jsonb not null default '[]'::jsonb, step jsonb not null default '{}'::jsonb, cart_updated_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table order_sessions enable row level security;

-- F4: orders can be assigned to a team member.
alter table orders add column if not exists assigned_to text references business_members(uid) on delete set null, add column if not exists assigned_at timestamptz;

-- F5: tell customers about their orders (switch, which updates, optional template for outside 24 hours).
alter table commerce_settings add column if not exists notify_customers boolean not null default false, add column if not exists notify_statuses text[] not null default '{placed,confirmed,out_for_delivery,delivered,cancelled}', add column if not exists notify_template text not null default '';

-- F6 customer purchase history (db/f6.sql): one index for reading a customer's orders.
create index if not exists orders_customer_idx on orders (business_id, customer_id, created_at desc);

-- F7 payments, cash on delivery, payment reminders (db/f7.sql).
alter table orders add column if not exists payment_reference text not null default '', add column if not exists paid_at timestamptz, add column if not exists cod_asked_at timestamptz, add column if not exists cod_confirmed_at timestamptz, add column if not exists reminders_sent smallint not null default 0, add column if not exists last_reminder_at timestamptz;
alter table commerce_settings add column if not exists cod_confirm boolean not null default false, add column if not exists remind_enabled boolean not null default false, add column if not exists remind_hours integer[] not null default '{24,72}';
create index if not exists orders_unpaid_idx on orders (created_at) where payment_status = 'unpaid' and status in ('placed', 'confirmed', 'packed', 'out_for_delivery', 'delivered');

-- H2 human states: when a chat went to a person (human_since), when staff last replied (last_staff_reply_at),
-- and whether the customer already got the "I've alerted the team" line (human_alerted). Two triggers keep them
-- right on every code path. Statements 1 to 6, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- (run with '^--' ~/bizmate/db/h2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done)
alter table conversations add column if not exists human_since timestamptz, add column if not exists last_staff_reply_at timestamptz, add column if not exists human_alerted boolean not null default false;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; end if; return new; end $$;
create or replace trigger conversations_human_stamp_trg before insert or update of status on conversations for each row execute function conversations_human_stamp();
create or replace function messages_staff_reply_stamp() returns trigger language plpgsql as $$ begin if new.sender = 'owner' and coalesce(to_jsonb(new)->>'source', '') <> 'history' then update conversations set last_staff_reply_at = now() where id = new.conversation_id; end if; return new; end $$;
create or replace trigger messages_staff_reply_stamp_trg after insert on messages for each row execute function messages_staff_reply_stamp();
update conversations set human_since = coalesce(last_message_at, created_at) where status = 'human' and human_since is null;

-- H3 the assistant steps in when the team is slow: bot_assist_at (when it stepped in) and step_in_checked_at (the
-- sweep has looked at this handoff). Statement 2 replaces the H2 trigger function so both are cleared when a chat
-- leaves human. Statement 4 marks chats already with a person as checked, so none of them gets a surprise message.
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- (run with '^--' ~/bizmate/db/h3.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done)
alter table conversations add column if not exists bot_assist_at timestamptz, add column if not exists step_in_checked_at timestamptz;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; new.bot_assist_at := null; new.step_in_checked_at := null; end if; return new; end $$;
create index if not exists conversations_step_in_idx on conversations (human_since) where status = 'human' and step_in_checked_at is null;
update conversations set step_in_checked_at = now() where status = 'human' and step_in_checked_at is null;

-- H4 auto return and keep with human: keep_human = the assistant stays out of this chat (no step-in, no auto return).
-- Statement 2 replaces the H3 trigger function so keep_human clears when a chat leaves human. Statement 4 sets it on the
-- chats that are with a person right now, so old chats are never handed back by surprise (tap Return to assistant to free one).
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- (run with '^--' ~/bizmate/db/h4.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done)
alter table conversations add column if not exists keep_human boolean not null default false;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; new.bot_assist_at := null; new.step_in_checked_at := null; new.keep_human := false; end if; return new; end $$;
create index if not exists conversations_auto_return_idx on conversations (human_since) where status = 'human' and keep_human = false;
update conversations set keep_human = true where status = 'human' and keep_human = false;

-- H5 handoff settings per business: when the assistant steps in and when a quiet chat goes back to it.
-- No row = the Worker variables HUMAN_STEP_IN_MINUTES and HUMAN_AUTO_RETURN_MINUTES (or 5 and 30).
-- 2 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- (run with '^--' ~/bizmate/db/h5.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done)
create table if not exists handoff_settings (business_id uuid primary key references businesses(id) on delete cascade, step_in_enabled boolean not null default true, step_in_minutes integer not null default 5 check (step_in_minutes between 1 and 120), auto_return_enabled boolean not null default true, auto_return_minutes integer not null default 30 check (auto_return_minutes between 5 and 1440), updated_by text, updated_at timestamptz not null default now());
alter table handoff_settings enable row level security;

-- H6 knowledge gap log: questions the assistant could not answer, one open row per business and question (times = how often).
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- (run with '^--' ~/bizmate/db/h6.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done)
create table if not exists knowledge_gaps (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, question text not null, question_key text not null, times integer not null default 1, status text not null default 'open' check (status in ('open', 'answered', 'dismissed')), conversation_id uuid references conversations(id) on delete set null, knowledge_item_id uuid references knowledge_items(id) on delete set null, first_asked_at timestamptz not null default now(), last_asked_at timestamptz not null default now());
create unique index if not exists knowledge_gaps_open_key_idx on knowledge_gaps (business_id, question_key) where status = 'open';
create index if not exists knowledge_gaps_list_idx on knowledge_gaps (business_id, status, last_asked_at desc);
alter table knowledge_gaps enable row level security;

-- F8 abandoned cart nudges and post-purchase follow-ups (db/f8.sql).
alter table order_sessions add column if not exists nudges_sent smallint not null default 0, add column if not exists last_nudge_at timestamptz;
alter table orders add column if not exists review_asked_at timestamptz, add column if not exists reorder_asked_at timestamptz;
alter table commerce_settings add column if not exists cart_nudge_enabled boolean not null default false, add column if not exists cart_nudge_hours integer not null default 2, add column if not exists cart_nudge_text text not null default '', add column if not exists followup_enabled boolean not null default false, add column if not exists review_days integer not null default 3, add column if not exists reorder_days integer not null default 14, add column if not exists review_text text not null default '', add column if not exists reorder_text text not null default '', add column if not exists followup_template text not null default '';
create index if not exists order_sessions_nudge_idx on order_sessions (cart_updated_at) where nudges_sent < 2;

-- F10 inventory and availability (db/f10.sql).
alter table products add column if not exists auto_unavailable boolean not null default false, add column if not exists stock_alert smallint not null default 0, add column if not exists meta_synced_at timestamptz;
alter table commerce_settings add column if not exists stock_auto boolean not null default false, add column if not exists low_stock_threshold integer not null default 0, add column if not exists stock_notify boolean not null default false;
create table if not exists stock_subscriptions (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, product_id uuid not null references products(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, conversation_id uuid references conversations(id) on delete set null, created_at timestamptz not null default now(), notified_at timestamptz, result text not null default '');
create unique index if not exists stock_subscriptions_open_idx on stock_subscriptions (product_id, customer_id) where notified_at is null;
create index if not exists stock_subscriptions_wait_idx on stock_subscriptions (created_at) where notified_at is null;
alter table stock_subscriptions enable row level security;
create table if not exists catalog_removals (business_id uuid not null references businesses(id) on delete cascade, product_id uuid not null, created_at timestamptz not null default now(), primary key (business_id, product_id));
alter table catalog_removals enable row level security;
alter table catalog_settings add column if not exists auto_sync boolean not null default false, add column if not exists auto_sync_error text not null default '', add column if not exists auto_sync_retry_at timestamptz;

-- F11 buying behaviour insights (db/f11.sql).
alter table commerce_settings add column if not exists history_recs boolean not null default false;

-- F12 Shopify product import (db/f12.sql).
alter table products add column if not exists import_source text, add column if not exists import_ref text;
create unique index if not exists products_import_ref_idx on products (business_id, import_source, import_ref) where import_ref is not null;
create table if not exists shopify_connections (business_id uuid primary key references businesses(id) on delete cascade, shop_domain text not null, shop_name text not null default '', shop_currency text not null default '', token_enc text not null, connected_at timestamptz not null default now(), last_import_at timestamptz);
alter table shopify_connections enable row level security;

-- F13 WooCommerce product import (db/f13.sql).
create table if not exists woo_connections (business_id uuid primary key references businesses(id) on delete cascade, store_url text not null, currency text not null default '', keys_enc text not null, connected_at timestamptz not null default now(), last_import_at timestamptz);
alter table woo_connections enable row level security;

-- G1 plans and subscriptions (db/g1.sql).
create table if not exists subscription_plans (id uuid primary key default gen_random_uuid(), code text not null unique, name text not null, description text not null default '', price numeric(12,2) not null default 0 check (price >= 0), currency text not null default 'MWK', billing_interval text not null default 'month' check (billing_interval in ('month')), features jsonb not null default '{}'::jsonb, limits jsonb not null default '{}'::jsonb, highlights jsonb not null default '[]'::jsonb, active boolean not null default true, sort smallint not null default 0, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table subscription_plans enable row level security;
insert into subscription_plans (code, name, description, price, sort, limits, features, highlights) values ('free', 'Free', 'Get started with basic enquiries.', 0, 1, '{"numbers":1,"staff":1,"ai_replies":30,"products":20}', '{"orders":false,"stock":false,"followups":false,"payment_reminders":false,"campaigns":false,"automations":false,"catalogue_import":false,"manager_role":false,"analytics":"none","priority_support":false}', '["1 WhatsApp number","1 staff account","Up to 30 AI-assisted replies per month","Catalogue of up to 20 items","Basic customer enquiries","Manual handover to a person"]'), ('starter', 'Starter', 'Take orders in chat with a small team.', 5000, 2, '{"numbers":1,"staff":2,"ai_replies":300,"products":100}', '{"orders":true,"stock":false,"followups":false,"payment_reminders":false,"campaigns":false,"automations":false,"catalogue_import":false,"manager_role":false,"analytics":"basic","priority_support":false}', '["1 WhatsApp number","2 staff accounts","Up to 300 AI-assisted replies per month","Catalogue of up to 100 items","Enquiries and order capture","Shared inbox","Basic order management","Basic business dashboard"]'), ('growth', 'Growth', 'Full orders, campaigns and sales reports.', 15000, 3, '{"numbers":1,"staff":5,"ai_replies":1000,"products":500}', '{"orders":true,"stock":true,"followups":false,"payment_reminders":true,"campaigns":true,"automations":true,"catalogue_import":true,"manager_role":false,"analytics":"sales","priority_support":false}', '["1 WhatsApp number","5 staff accounts","Up to 1,000 AI-assisted replies per month","Up to 500 catalogue items","Full order management","Shared inbox and staff assignment","Automated customer responses","WhatsApp campaigns (Meta charges apply)","Sales and customer analytics","CSV/PDF catalogue import"]'), ('business', 'Business', 'Everything, for bigger teams and more numbers.', 30000, 4, '{"numbers":3,"staff":10,"ai_replies":3000,"products":2000}', '{"orders":true,"stock":true,"followups":true,"payment_reminders":true,"campaigns":true,"automations":true,"catalogue_import":true,"manager_role":true,"analytics":"advanced","priority_support":true}', '["Up to 3 WhatsApp numbers","10 staff accounts","Up to 3,000 AI-assisted replies per month","Up to 2,000 catalogue items","Full order and stock management","Advanced shared inbox and staff assignment","Automated customer follow-ups","WhatsApp campaigns (Meta charges apply)","Advanced sales and customer analytics","CSV/PDF catalogue import","Priority support","Staff roles and permissions"]') on conflict (code) do nothing;
create table if not exists subscriptions (id uuid primary key default gen_random_uuid(), business_id uuid not null unique references businesses(id) on delete cascade, plan_id uuid not null references subscription_plans(id), status text not null check (status in ('trial','active','grace','free','suspended')), trial_used boolean not null default false, renewal_mode text not null default 'manual' check (renewal_mode in ('manual')), started_at timestamptz not null default now(), current_period_start timestamptz, current_period_end timestamptz, grace_period_end timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table subscriptions enable row level security;
create table if not exists subscription_payments (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, subscription_id uuid references subscriptions(id) on delete set null, plan_id uuid not null references subscription_plans(id), tx_ref text not null unique, paychangu_reference text, amount numeric(12,2) not null check (amount >= 0), currency text not null default 'MWK', status text not null default 'pending' check (status in ('pending','paid','failed','expired')), reason text, checkout_url text, verified_at timestamptz, paid_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists subscription_payments_business_idx on subscription_payments (business_id, created_at desc);
alter table subscription_payments enable row level security;
insert into subscriptions (business_id, plan_id, status, trial_used, started_at, current_period_start, current_period_end) select b.id, p.id, 'trial', true, now(), now(), now() + interval '30 days' from businesses b cross join subscription_plans p where p.code = 'business' on conflict (business_id) do nothing;
create unique index if not exists subscription_payments_one_pending on subscription_payments (business_id) where status = 'pending';
create table if not exists subscription_notices (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, kind text not null check (kind in ('r7','r3','r1','grace','dropped')), period_end timestamptz not null, created_at timestamptz not null default now(), unique (business_id, kind, period_end));
alter table subscription_notices enable row level security;

-- G4b-3 AI replies counted per business per month (also in db/g4b3.sql)
create table if not exists ai_usage (business_id uuid not null references businesses(id) on delete cascade, month date not null, replies integer not null default 0 check (replies >= 0), limit_alerted_at timestamptz, updated_at timestamptz not null default now(), primary key (business_id, month));
alter table ai_usage enable row level security;

-- G5 PayChangu Connect. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/g5.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists payment_accounts (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, provider text not null default 'paychangu', access_token_enc text not null, wh_key text not null, wh_secret_enc text not null, mode text not null check (mode in ('test','live')), status text not null default 'connected' check (status in ('connected','revoked')), business_ref text, expires_at timestamptz, connected_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (business_id, provider), unique (wh_key));
create table if not exists payment_connect_states (state_hash text primary key, business_id uuid not null references businesses(id) on delete cascade, uid text not null, wh_key text not null, wh_secret_enc text not null, mode text not null, expires_at timestamptz not null, used_at timestamptz, confirm_hash text unique, access_token_enc text, business_ref text, token_expires_at timestamptz, created_at timestamptz not null default now());
alter table payment_accounts enable row level security;
alter table payment_connect_states enable row level security;
-- G6b online order payments. One statement per line.
create table if not exists payment_transactions (tx_ref text primary key, business_id uuid not null references businesses(id) on delete cascade, order_id uuid not null references orders(id) on delete cascade, amount numeric not null, currency text not null, status text not null default 'pending' check (status in ('pending','paid','failed')), reference text, checked_at timestamptz, paid_at timestamptz, created_at timestamptz not null default now());
alter table payment_transactions enable row level security;
-- G6c owner switch for online payment. One statement per line. Default on, so existing connections keep working.
alter table commerce_settings add column if not exists paychangu_enabled boolean not null default true;
-- I1 API keys. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i1.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists api_keys (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, name text not null, key_prefix text not null, key_hash text not null unique, scopes text[] not null default '{read}', created_by text, last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now());
alter table api_keys enable row level security;
create index if not exists api_keys_business_idx on api_keys (business_id, created_at desc);
update subscription_plans set features = features || '{"api": true}'::jsonb where code in ('growth', 'business');

-- I2 public API v1: stored answers for Idempotency-Key (same as db/i2.sql).
create table if not exists api_idempotency (key_id uuid not null references api_keys(id) on delete cascade, idem_key text not null, business_id uuid not null references businesses(id) on delete cascade, request_hash text not null, status integer, response jsonb, created_at timestamptz not null default now(), primary key (key_id, idem_key));
alter table api_idempotency enable row level security;
create index if not exists api_idempotency_created_idx on api_idempotency (created_at);

-- I3 outgoing webhooks (same as db/i3.sql).
create table if not exists webhook_endpoints (id uuid primary key, business_id uuid not null references businesses(id) on delete cascade, url text not null, description text not null default '', secret_enc text not null, events text[] not null, enabled boolean not null default true, failures integer not null default 0, disabled_reason text, created_by text, created_at timestamptz not null default now());
alter table webhook_endpoints enable row level security;
create index if not exists webhook_endpoints_business_idx on webhook_endpoints (business_id, created_at);
create table if not exists webhook_deliveries (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, endpoint_id uuid not null references webhook_endpoints(id) on delete cascade, event_id uuid not null, event_type text not null, payload jsonb not null, status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')), attempts integer not null default 0, next_attempt_at timestamptz not null default now(), last_status integer, last_error text, created_at timestamptz not null default now(), delivered_at timestamptz);
alter table webhook_deliveries enable row level security;
create index if not exists webhook_deliveries_due_idx on webhook_deliveries (next_attempt_at) where status = 'pending';
create index if not exists webhook_deliveries_endpoint_idx on webhook_deliveries (endpoint_id, created_at desc);

-- I4 inbound hooks (db/i4.sql)
create table if not exists inbound_hooks (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, name text not null, key_prefix text not null, key_hash text not null unique, created_by text, last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now());
alter table inbound_hooks enable row level security;
create index if not exists inbound_hooks_business_idx on inbound_hooks (business_id, created_at desc);
create table if not exists hook_idempotency (hook_id uuid not null references inbound_hooks(id) on delete cascade, idem_key text not null, business_id uuid not null references businesses(id) on delete cascade, request_hash text not null, status integer, response jsonb, created_at timestamptz not null default now(), primary key (hook_id, idem_key));
alter table hook_idempotency enable row level security;
create index if not exists hook_idempotency_created_idx on hook_idempotency (created_at);
create table if not exists hook_counts (hook_id uuid not null references inbound_hooks(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, sent integer not null default 0, refused integer not null default 0, primary key (hook_id, day));
alter table hook_counts enable row level security;

-- I4b daily cap (db/i4b.sql)
update subscription_plans set limits = limits || '{"external_messages_per_day": 200}'::jsonb where code = 'growth';
update subscription_plans set limits = limits || '{"external_messages_per_day": 1000}'::jsonb where code = 'business';
create index if not exists messages_external_idx on messages (business_id, created_at) where source in ('api', 'hook');

-- I4c (same statements as db/i4c.sql).
create table if not exists external_events (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, hook_id uuid references inbound_hooks(id) on delete set null, kind text not null check (kind in ('order', 'payment')), reference text not null, amount numeric(14,2), currency text not null default 'MWK', status text not null default '', note text not null default '', tag text not null default '', created_at timestamptz not null default now());
create index if not exists external_events_customer_idx on external_events (business_id, customer_id, created_at);
alter table external_events enable row level security;
alter table hook_counts add column if not exists recorded integer not null default 0;

-- I10: ids of a customer in other systems (CRM, Sheets, shop). One id per system per customer, one customer per id.
create table if not exists customer_external_ids (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, system text not null, external_id text not null, synced_at timestamptz not null default now(), unique (business_id, system, external_id), unique (customer_id, system));
alter table customer_external_ids enable row level security;

-- I11a: last 100 API calls per key (method, path, status, time; never bodies).
create table if not exists api_request_log (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, key_id uuid not null references api_keys(id) on delete cascade, method text not null, path text not null, status integer not null, ms integer not null, created_at timestamptz not null default now());
create index if not exists api_request_log_key_idx on api_request_log (key_id, id desc);
alter table api_request_log enable row level security;

-- I11b: a test (sandbox) key reads real data but its writes are accepted and dropped.
alter table api_keys add column if not exists sandbox boolean not null default false;

-- I10d: HubSpot (one way, BizMate to HubSpot).
create table if not exists hubspot_connections (business_id uuid primary key references businesses(id) on delete cascade, token_enc text not null, connected_at timestamptz not null default now(), last_sync_at timestamptz, last_error text);
alter table hubspot_connections enable row level security;
create table if not exists hubspot_queue (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, kind text not null check (kind in ('contact','order_paid')), customer_id uuid, order_id uuid, status text not null default 'pending' check (status in ('pending','done','failed')), attempts integer not null default 0, next_attempt_at timestamptz not null default now(), last_error text, created_at timestamptz not null default now());
alter table hubspot_queue enable row level security;
create index if not exists hubspot_queue_due_idx on hubspot_queue (status, next_attempt_at);
create unique index if not exists hubspot_queue_one_contact on hubspot_queue (business_id, customer_id) where kind = 'contact' and status = 'pending';
create unique index if not exists hubspot_queue_one_note on hubspot_queue (business_id, order_id) where kind = 'order_paid';

-- J1 event foundation: conversation_events (handoff, returned, closed, reopened, assigned, unassigned) and messages.reply_kind.
-- The trigger writes the events, so every code path is counted. History starts when this runs. 7 statements, each one line, safe to run twice.
-- Run BEFORE the Worker deploy: grep -v '^--' ~/bizmate/db/j1.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists conversation_events (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, conversation_id uuid not null references conversations(id) on delete cascade, type text not null check (type in ('handoff','returned','closed','reopened','assigned','unassigned')), reason text, actor text, from_user text, to_user text, created_at timestamptz not null default now());
create index if not exists conversation_events_business_idx on conversation_events (business_id, created_at);
create index if not exists conversation_events_conversation_idx on conversation_events (conversation_id, type, id);
alter table conversation_events enable row level security;
alter table messages add column if not exists reply_kind text;
create or replace function conversations_log_events() returns trigger language plpgsql as $$ begin if coalesce(to_jsonb(new)->>'imported', 'false') = 'true' then return null; end if; begin if tg_op = 'INSERT' then if new.status = 'human' then insert into conversation_events (business_id, conversation_id, type) values (new.business_id, new.id, 'handoff'); end if; if new.assigned_to is not null then insert into conversation_events (business_id, conversation_id, type, actor, to_user) values (new.business_id, new.id, 'assigned', new.assigned_by, new.assigned_to); end if; else if new.status is distinct from old.status then if old.status = 'closed' then insert into conversation_events (business_id, conversation_id, type) values (new.business_id, new.id, 'reopened'); end if; if new.status = 'human' then insert into conversation_events (business_id, conversation_id, type) values (new.business_id, new.id, 'handoff'); elsif new.status = 'assistant' and old.status = 'human' then insert into conversation_events (business_id, conversation_id, type) values (new.business_id, new.id, 'returned'); elsif new.status = 'closed' then insert into conversation_events (business_id, conversation_id, type) values (new.business_id, new.id, 'closed'); end if; end if; if new.assigned_to is distinct from old.assigned_to then insert into conversation_events (business_id, conversation_id, type, actor, from_user, to_user) values (new.business_id, new.id, case when new.assigned_to is null then 'unassigned' else 'assigned' end, new.assigned_by, old.assigned_to, new.assigned_to); end if; end if; exception when others then raise warning 'conversation event not written: %', sqlerrm; end; return null; end $$;
create or replace trigger conversations_log_events_trg after insert or update of status, assigned_to on conversations for each row execute function conversations_log_events();

-- J5: how a customer message arrived (tap on a button or list row, or typed). Null = not recorded.
alter table messages add column if not exists input_kind text;

-- J6: which scheduled batch or drip sequence step a template send belongs to. Empty = not assigned (manual sends,
-- order messages, follow-ups, automation sends, and everything sent before J6).
alter table template_sends add column if not exists batch_id text;
alter table template_sends add column if not exists sequence_id text;
alter table template_sends add column if not exists sequence_step integer;
create index if not exists template_sends_batch_idx on template_sends (business_id, batch_id) where batch_id is not null;
create index if not exists template_sends_sequence_idx on template_sends (business_id, sequence_id) where sequence_id is not null;

-- J10: kept daily counts for automation rules (outcome: done, no_change, skipped, failed; reason only for skipped
-- and failed) and for keyword rule hits. Day = Malawi day. The run log keeps only the newest 200, these do not.
create table if not exists automation_daily (rule_id uuid not null references automation_rules(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, outcome text not null, reason text not null default '', n integer not null default 0, primary key (rule_id, day, outcome, reason));
create index if not exists automation_daily_business_idx on automation_daily (business_id, day);
alter table automation_daily enable row level security;
create table if not exists keyword_hits_daily (rule_id uuid not null references keyword_rules(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, n integer not null default 0, primary key (rule_id, day));
create index if not exists keyword_hits_daily_business_idx on keyword_hits_daily (business_id, day);
alter table keyword_hits_daily enable row level security;

-- J11 custom dashboard layouts (db/j11.sql)
create table if not exists dashboard_layouts (business_id uuid not null references businesses(id) on delete cascade, uid text not null references users(id) on delete cascade, tiles jsonb not null default '[]'::jsonb, days integer not null default 30, updated_at timestamptz not null default now(), primary key (business_id, uid));
alter table dashboard_layouts enable row level security;

-- K2 replies and flows for new ad leads (db/k2.sql)
alter table automation_rules add column if not exists source_type text not null default '';
alter table automation_rules drop constraint if exists automation_rules_action_check;
alter table automation_rules add constraint automation_rules_action_check check (action in ('add_tag','remove_tag','set_field','assign','send_text','send_template','call_webhook','start_flow'));
