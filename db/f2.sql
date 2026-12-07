-- F2 product browsing in chat. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table commerce_settings add column if not exists browse_enabled boolean not null default false, add column if not exists browse_keywords text[] not null default '{menu,catalogue,catalog,products,shop,"price list"}';
create table if not exists browse_sessions (conversation_id uuid primary key references conversations(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, state jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
alter table browse_sessions enable row level security;
