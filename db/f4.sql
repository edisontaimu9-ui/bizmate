-- F4 staff order processing: who an order is assigned to. One statement. Run as its own call:
-- grep -v '^--' ~/bizmate/db/f4.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table orders add column if not exists assigned_to text references business_members(uid) on delete set null, add column if not exists assigned_at timestamptz;
