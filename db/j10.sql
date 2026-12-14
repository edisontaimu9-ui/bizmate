-- J10 automation performance: kept daily counts, because the run log keeps only the newest 200 per business.
-- Counts start the day the Worker deploys. 6 statements, one per line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/j10.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists automation_daily (rule_id uuid not null references automation_rules(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, outcome text not null, reason text not null default '', n integer not null default 0, primary key (rule_id, day, outcome, reason))
create index if not exists automation_daily_business_idx on automation_daily (business_id, day)
alter table automation_daily enable row level security
create table if not exists keyword_hits_daily (rule_id uuid not null references keyword_rules(id) on delete cascade, business_id uuid not null references businesses(id) on delete cascade, day date not null, n integer not null default 0, primary key (rule_id, day))
create index if not exists keyword_hits_daily_business_idx on keyword_hits_daily (business_id, day)
alter table keyword_hits_daily enable row level security
