-- I2 public API v1: stored answers for Idempotency-Key. One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/i2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists api_idempotency (key_id uuid not null references api_keys(id) on delete cascade, idem_key text not null, business_id uuid not null references businesses(id) on delete cascade, request_hash text not null, status integer, response jsonb, created_at timestamptz not null default now(), primary key (key_id, idem_key));
alter table api_idempotency enable row level security;
create index if not exists api_idempotency_created_idx on api_idempotency (created_at);
