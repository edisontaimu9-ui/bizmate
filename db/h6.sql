-- H6 knowledge gap log: questions the assistant could not answer, one open row per business and question (times = how often).
-- 4 statements, each one line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/h6.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
create table if not exists knowledge_gaps (id uuid primary key default gen_random_uuid(), business_id uuid not null references businesses(id) on delete cascade, question text not null, question_key text not null, times integer not null default 1, status text not null default 'open' check (status in ('open', 'answered', 'dismissed')), conversation_id uuid references conversations(id) on delete set null, knowledge_item_id uuid references knowledge_items(id) on delete set null, first_asked_at timestamptz not null default now(), last_asked_at timestamptz not null default now());
create unique index if not exists knowledge_gaps_open_key_idx on knowledge_gaps (business_id, question_key) where status = 'open';
create index if not exists knowledge_gaps_list_idx on knowledge_gaps (business_id, status, last_asked_at desc);
alter table knowledge_gaps enable row level security;
