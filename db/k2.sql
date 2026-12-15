-- K2 replies and flows for new ad leads: a source choice on automation rules, and the new rule action start_flow.
-- 3 statements, one per line, safe to run twice. Run BEFORE the Worker deploy:
-- grep -v '^--' ~/bizmate/db/k2.sql | while IFS= read -r l; do [ -n "$l" ] && python ~/sql.py "$l"; done
alter table automation_rules add column if not exists source_type text not null default ''
alter table automation_rules drop constraint if exists automation_rules_action_check
alter table automation_rules add constraint automation_rules_action_check check (action in ('add_tag','remove_tag','set_field','assign','send_text','send_template','call_webhook','start_flow'))
