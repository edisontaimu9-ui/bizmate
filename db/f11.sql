-- F11 buying behaviour insights and history based recommendations. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f11.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table commerce_settings add column if not exists history_recs boolean not null default false;
