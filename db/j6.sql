-- J6 campaign report: template_sends records which scheduled batch or drip sequence step a send belongs to.
-- Old rows stay empty (they show as "not assigned"). History starts when the Worker deploys. 5 statements, safe to run twice.
-- Run BEFORE the Worker deploy: python ~/sql.py "$(grep -v '^--' ~/bizmate/db/j6.sql)"
alter table template_sends add column if not exists batch_id text;
alter table template_sends add column if not exists sequence_id text;
alter table template_sends add column if not exists sequence_step integer;
create index if not exists template_sends_batch_idx on template_sends (business_id, batch_id) where batch_id is not null;
create index if not exists template_sends_sequence_idx on template_sends (business_id, sequence_id) where sequence_id is not null
