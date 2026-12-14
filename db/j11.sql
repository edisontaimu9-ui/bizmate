-- J11 custom dashboard: one saved layout per person per business (which tiles, in what order, which range).
-- 2 statements, one per line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/j11.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists dashboard_layouts (business_id uuid not null references businesses(id) on delete cascade, uid text not null references users(id) on delete cascade, tiles jsonb not null default '[]'::jsonb, days integer not null default 30, updated_at timestamptz not null default now(), primary key (business_id, uid))
alter table dashboard_layouts enable row level security
