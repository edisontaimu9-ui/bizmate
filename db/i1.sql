-- I1 API keys. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i1.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists api_keys (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, name text not null, key_prefix text not null, key_hash text not null unique, scopes text[] not null default '{read}', created_by text, last_used_at timestamptz, revoked_at timestamptz, created_at timestamptz not null default now());
alter table api_keys enable row level security;
create index if not exists api_keys_business_idx on api_keys (business_id, created_at desc);
update subscription_plans set features = features || '{"api": true}'::jsonb where code in ('growth', 'business');
