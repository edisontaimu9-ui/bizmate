-- F6 customer purchase history. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f6.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create index if not exists orders_customer_idx on orders (business_id, customer_id, created_at desc);
