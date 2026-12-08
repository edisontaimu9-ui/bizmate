-- F5 order messages to customers. One statement. Run as its own call:
-- grep -v '^--' ~/bizmate/db/f5.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table commerce_settings add column if not exists notify_customers boolean not null default false, add column if not exists notify_statuses text[] not null default '{placed,confirmed,out_for_delivery,delivered,cancelled}', add column if not exists notify_template text not null default '';
