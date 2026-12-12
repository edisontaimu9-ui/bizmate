create table if not exists automation_rules (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, event text not null, action text not null check (action in ('add_tag','remove_tag','set_field')), value text not null, field_key text not null default '', match_text text not null default '', enabled boolean not null default true, runs integer not null default 0, last_run_at timestamptz, created_at timestamptz not null default now())
create index if not exists automation_rules_event_idx on automation_rules (business_id, event)
alter table automation_rules enable row level security
update subscription_plans set features = features || '{"automation_rules": true}'::jsonb where code = 'business'
