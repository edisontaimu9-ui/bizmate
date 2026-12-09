-- H2 human states: when a chat went to a person (human_since), when staff last replied (last_staff_reply_at),
-- and whether the customer already got the "I've alerted the team" line (human_alerted). Two triggers keep them
-- right on every code path. Statements 1 to 6, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/h2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table conversations add column if not exists human_since timestamptz, add column if not exists last_staff_reply_at timestamptz, add column if not exists human_alerted boolean not null default false;
create or replace function conversations_human_stamp() returns trigger language plpgsql as $$ begin if tg_op = 'INSERT' then if new.status = 'human' then new.human_since := now(); end if; elsif new.status = 'human' and old.status is distinct from 'human' then new.human_since := now(); elsif new.status <> 'human' and old.status = 'human' then new.human_since := null; new.human_alerted := false; end if; return new; end $$;
create or replace trigger conversations_human_stamp_trg before insert or update of status on conversations for each row execute function conversations_human_stamp();
create or replace function messages_staff_reply_stamp() returns trigger language plpgsql as $$ begin if new.sender = 'owner' and coalesce(to_jsonb(new)->>'source', '') <> 'history' then update conversations set last_staff_reply_at = now() where id = new.conversation_id; end if; return new; end $$;
create or replace trigger messages_staff_reply_stamp_trg after insert on messages for each row execute function messages_staff_reply_stamp();
update conversations set human_since = coalesce(last_message_at, created_at) where status = 'human' and human_since is null;
