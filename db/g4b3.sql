-- G4b-3 AI replies counted per business per month (UTC calendar month). One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/g4b3.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists ai_usage (business_id uuid not null references businesses(id) on delete cascade, month date not null, replies integer not null default 0 check (replies >= 0), limit_alerted_at timestamptz, updated_at timestamptz not null default now(), primary key (business_id, month));
alter table ai_usage enable row level security;
