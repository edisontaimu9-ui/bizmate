-- F3 ordering in chat. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f3.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table commerce_settings add column if not exists chat_orders boolean not null default false;
create table if not exists order_sessions (conversation_id uuid primary key references conversations(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, cart jsonb not null default '[]'::jsonb, step jsonb not null default '{}'::jsonb, cart_updated_at timestamptz not null default now(), updated_at timestamptz not null default now());
alter table order_sessions enable row level security;
