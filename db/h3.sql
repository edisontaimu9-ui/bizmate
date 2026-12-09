-- H3 the assistant steps in when the team is slow: bot_assist_at (when it stepped in) and step_in_checked_at (the
-- sweep has looked at this handoff). Statement 2 replaces the H2 trigger function so both are cleared when a chat
-- leaves human. Statement 4 marks chats already with a person as checked, so none of them gets a surprise message.
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/h3.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table conversations add column if not exists bot_assist_at timestamptz, add column if not exists step_in_checked_at timestamptz;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; new.bot_assist_at := null; new.step_in_checked_at := null; end if; return new; end $$;
create index if not exists conversations_step_in_idx on conversations (human_since) where status = 'human' and step_in_checked_at is null;
update conversations set step_in_checked_at = now() where status = 'human' and step_in_checked_at is null;
