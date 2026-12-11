-- G2 one open payment per business. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/g2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create unique index if not exists subscription_payments_one_pending on subscription_payments (business_id) where status = 'pending';
