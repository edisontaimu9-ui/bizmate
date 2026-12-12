alter table automation_rules drop constraint if exists automation_rules_action_check
alter table automation_rules add constraint automation_rules_action_check check (action in ('add_tag','remove_tag','set_field','assign','send_text','send_template','call_webhook'))
