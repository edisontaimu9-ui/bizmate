-- F12 Shopify product import (slice 1: products in, stock copied once). One statement per line. Run each as its own call:
-- grep -v '^--' ~/bizmate/db/f12.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table products add column if not exists import_source text, add column if not exists import_ref text;
create unique index if not exists products_import_ref_idx on products (business_id, import_source, import_ref) where import_ref is not null;
create table if not exists shopify_connections (business_id uuid primary key references businesses(id) on delete cascade, shop_domain text not null, shop_name text not null default '', shop_currency text not null default '', token_enc text not null, connected_at timestamptz not null default now(), last_import_at timestamptz);
alter table shopify_connections enable row level security;
