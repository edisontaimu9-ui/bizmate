-- H4 auto return and keep with human: keep_human = the assistant stays out of this chat (no step-in, no auto return).
-- Statement 2 replaces the H3 trigger function so keep_human clears when a chat leaves human. Statement 4 sets it on the
-- chats that are with a person right now, so old chats are never handed back by surprise (tap Return to assistant to free one).
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/h4.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table conversations add column if not exists keep_human boolean not null default false;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; new.bot_assist_at := null; new.step_in_checked_at := null; new.keep_human := false; end if; return new; end $$;
create index if not exists conversations_auto_return_idx on conversations (human_since) where status = 'human' and keep_human = false;
update conversations set keep_human = true where status = 'human' and keep_human = false;
