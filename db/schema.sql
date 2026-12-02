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
  role text not null default 'owner' check (role in ('owner', 'staff')),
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
