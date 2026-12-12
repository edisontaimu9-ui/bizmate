alter table automation_rules drop constraint if exists automation_rules_action_check
alter table automation_rules add constraint automation_rules_action_check check (action in ('add_tag','remove_tag','set_field','assign'))
create table if not exists automation_runs (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, rule_id uuid not null references automation_rules(id) on delete cascade, customer_id uuid, result text not null, created_at timestamptz not null default now())
alter table automation_runs enable row level security
