-- H5 handoff settings per business: when the assistant steps in and when a quiet chat goes back to it.
-- No row = the Worker variables HUMAN_STEP_IN_MINUTES and HUMAN_AUTO_RETURN_MINUTES (or 5 and 30).
-- 2 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/h5.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists handoff_settings (business_id uuid primary key references businesses(id) on delete cascade, step_in_enabled boolean not null default true, step_in_minutes integer not null default 5 check (step_in_minutes between 1 and 120), auto_return_enabled boolean not null default true, auto_return_minutes integer not null default 30 check (auto_return_minutes between 5 and 1440), updated_by text, updated_at timestamptz not null default now());
alter table handoff_settings enable row level security;
