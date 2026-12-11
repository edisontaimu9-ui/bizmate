-- F13 WooCommerce product import. Needs db/f12.sql first. One statement per line:
-- grep -v '^--' ~/bizmate/db/f13.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists woo_connections (business_id uuid primary key references businesses(id) on delete cascade, store_url text not null, currency text not null default '', keys_enc text not null, connected_at timestamptz not null default now(), last_import_at timestamptz);
alter table woo_connections enable row level security;
