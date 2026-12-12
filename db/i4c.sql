-- I4c record only events from inbound hooks (external.order, external.payment). One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i4c.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists external_events (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, hook_id uuid references inbound_hooks(id) on delete set null, kind text not null check (kind in ('order', 'payment')), reference text not null, amount numeric(14,2), currency text not null default 'MWK', status text not null default '', note text not null default '', tag text not null default '', created_at timestamptz not null default now());
create index if not exists external_events_customer_idx on external_events (business_id, customer_id, created_at);
alter table external_events enable row level security;
alter table hook_counts add column if not exists recorded integer not null default 0;
