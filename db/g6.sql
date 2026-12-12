-- G6b online order payments. One statement per line.
create table if not exists payment_transactions (tx_ref text primary key, business_id uuid not null references businesses(id) on delete cascade, order_id uuid not null references orders(id) on delete cascade, amount numeric not null, currency text not null, status text not null default 'pending' check (status in ('pending','paid','failed')), reference text, checked_at timestamptz, paid_at timestamptz, created_at timestamptz not null default now());
alter table payment_transactions enable row level security;
