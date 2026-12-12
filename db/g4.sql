-- G4 owner reminders sent once each. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/g4.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists subscription_notices (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, kind text not null check (kind in ('r7','r3','r1','grace','dropped')), period_end timestamptz not null, created_at timestamptz not null default now(), unique (business_id, kind, period_end));
alter table subscription_notices enable row level security;
