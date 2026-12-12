-- I4b daily cap on messages sent by outside systems (API and hooks). One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i4b.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
update subscription_plans set limits = limits || '{"external_messages_per_day": 200}'::jsonb where code = 'growth';
update subscription_plans set limits = limits || '{"external_messages_per_day": 1000}'::jsonb where code = 'business';
create index if not exists messages_external_idx on messages (business_id, created_at) where source in ('api', 'hook');
