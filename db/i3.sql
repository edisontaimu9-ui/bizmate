-- I3 outgoing webhooks. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i3.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists webhook_endpoints (id uuid primary key, business_id uuid not null references businesses(id) on delete cascade, url text not null, description text not null default '', secret_enc text not null, events text[] not null, enabled boolean not null default true, failures integer not null default 0, disabled_reason text, created_by text, created_at timestamptz not null default now());
alter table webhook_endpoints enable row level security;
create index if not exists webhook_endpoints_business_idx on webhook_endpoints (business_id, created_at);
create table if not exists webhook_deliveries (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, endpoint_id uuid not null references webhook_endpoints(id) on delete cascade, event_id uuid not null, event_type text not null, payload jsonb not null, status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')), attempts integer not null default 0, next_attempt_at timestamptz not null default now(), last_status integer, last_error text, created_at timestamptz not null default now(), delivered_at timestamptz);
alter table webhook_deliveries enable row level security;
create index if not exists webhook_deliveries_due_idx on webhook_deliveries (next_attempt_at) where status = 'pending';
create index if not exists webhook_deliveries_endpoint_idx on webhook_deliveries (endpoint_id, created_at desc);
