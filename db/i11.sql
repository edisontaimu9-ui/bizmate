create table if not exists api_request_log (id bigint generated always as identity primary key, business_id uuid not null references businesses(id) on delete cascade, key_id uuid not null references api_keys(id) on delete cascade, method text not null, path text not null, status integer not null, ms integer not null, created_at timestamptz not null default now())
create index if not exists api_request_log_key_idx on api_request_log (key_id, id desc)
alter table api_request_log enable row level security
