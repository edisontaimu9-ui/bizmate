-- G6c owner switch for online payment. One statement per line. Default on, so existing connections keep working.
alter table commerce_settings add column if not exists paychangu_enabled boolean not null default true;
