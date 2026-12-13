create table if not exists hubspot_connections (business_id uuid primary key references businesses(id) on delete cascade, token_enc text not null, connected_at timestamptz not null default now(), last_sync_at timestamptz, last_error text)
alter table hubspot_connections enable row level security
create table if not exists hubspot_queue (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, kind text not null check (kind in ('contact','order_paid')), customer_id uuid, order_id uuid, status text not null default 'pending' check (status in ('pending','done','failed')), attempts integer not null default 0, next_attempt_at timestamptz not null default now(), last_error text, created_at timestamptz not null default now())
alter table hubspot_queue enable row level security
create index if not exists hubspot_queue_due_idx on hubspot_queue (status, next_attempt_at)
create unique index if not exists hubspot_queue_one_contact on hubspot_queue (business_id, customer_id) where kind = 'contact' and status = 'pending'
create unique index if not exists hubspot_queue_one_note on hubspot_queue (business_id, order_id) where kind = 'order_paid'
