-- I4 inbound hooks. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i4.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists inbound_hooks (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, name text not null, key_prefix text not null, key_hash text not null unique, created_by text, last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now());
alter table inbound_hooks enable row level security;
create index if not exists inbound_hooks_business_idx on inbound_hooks (business_id, created_at desc);
create table if not exists hook_idempotency (hook_id uuid not null references inbound_hooks(id) on delete cascade, idem_key text not null, business_id uuid not null references businesses(id) on delete cascade, request_hash text not null, status integer, response jsonb, created_at timestamptz not null default now(), primary key (hook_id, idem_key));
alter table hook_idempotency enable row level security;
create index if not exists hook_idempotency_created_idx on hook_idempotency (created_at);
create table if not exists hook_counts (hook_id uuid not null references inbound_hooks(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, sent integer not null default 0, refused integer not null default 0, primary key (hook_id, day));
alter table hook_counts enable row level security;
