alter table automation_rules drop constraint if exists automation_rules_action_check
alter table automation_rules add constraint automation_rules_action_check check (action in ('add_tag','remove_tag','set_field','assign','send_text','send_template'))
create table if not exists automation_sends (rule_id uuid not null references automation_rules(id) on delete cascade, customer_id uuid not null references customers(id) on delete cascade, sent_at timestamptz not null default now(), primary key (rule_id, customer_id))
alter table automation_sends enable row level security
