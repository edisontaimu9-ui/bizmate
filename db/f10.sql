-- F10 inventory and availability. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f10.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table products add column if not exists auto_unavailable boolean not null default false, add column if not exists stock_alert smallint not null default 0, add column if not exists meta_synced_at timestamptz;
alter table commerce_settings add column if not exists stock_auto boolean not null default false, add column if not exists low_stock_threshold integer not null default 0, add column if not exists stock_notify boolean not null default false;
create table if not exists stock_subscriptions (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, product_id uuid not null references products(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, conversation_id uuid references conversations(id) on delete set null, created_at timestamptz not null default now(), notified_at timestamptz, result text not null default '');
create unique index if not exists stock_subscriptions_open_idx on stock_subscriptions (product_id, customer_id) where notified_at is null;
create index if not exists stock_subscriptions_wait_idx on stock_subscriptions (created_at) where notified_at is null;
alter table stock_subscriptions enable row level security;
create table if not exists catalog_removals (business_id uuid not null references businesses(id) on delete cascade, product_id uuid not null, created_at timestamptz not null default now(), primary key (business_id, product_id));
alter table catalog_removals enable row level security;
alter table catalog_settings add column if not exists auto_sync boolean not null default false, add column if not exists auto_sync_error text not null default '', add column if not exists auto_sync_retry_at timestamptz;
