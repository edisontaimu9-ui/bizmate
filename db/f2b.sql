-- F2b WhatsApp catalogue messages for the product menu. One statement. Run as its own call:
-- grep -v '^--' ~/bizmate/db/f2b.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table commerce_settings add column if not exists browse_meta boolean not null default false;
