-- J5 customer engagement report: messages.input_kind records whether a customer message was typed or a tap on a button or list row (WhatsApp, Telegram).
-- History starts when the Worker deploys. 1 statement, safe to run twice.
-- Run BEFORE the Worker deploy: python ~/sql.py "$(grep -v '^--' ~/bizmate/db/j5.sql)"
alter table messages add column if not exists input_kind text
