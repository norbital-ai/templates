-- 0007_schema.sql: 18 step(s), from cfffd1aadb0c7074fee3805f4fa27c25610a15084909d115eaefd884ace2781c to dec0e3334fee300ffce3a13ba70e93be96a30c26233b66e507146a6910115373.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:trigger:appointments.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "appointments";

-- step replace:trigger:appointments.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "appointments";

-- step replace:history:schema:appointments (additive)
select fus_history_register('appointments','{"audit":true,"fields":{"address":{"kind":"text","max":500},"attention":{"default":"none","kind":"enum","values":["none","unassigned","eta_risk","provider_inactive","awaiting_approval"]},"booking":{"inverse":"appointments","kind":"ref","owned":true,"to":"bookings"},"completed_at":{"kind":"instant","optional":true},"completion_notes":{"kind":"text","max":2000,"optional":true},"eta_checked_at":{"kind":"instant","optional":true},"eta_minutes":{"kind":"int","optional":true},"late_cancellation":{"default":false,"kind":"bool"},"location":{"kind":"point","optional":true},"number":{"kind":"seq","pattern":"AP-{yyyy}-{00000}"},"proposed_provider":{"kind":"ref","on_delete":"set_null","optional":true,"to":"providers"},"proposed_slot":{"kind":"period","of":"instant","optional":true},"provider":{"inverse":"appointments","kind":"ref","on_delete":"set_null","optional":true,"to":"providers"},"rating":{"kind":"int","max":5,"min":1,"optional":true},"shift_asked_at":{"kind":"instant","optional":true},"shift_check":{"default":"not_due","kind":"enum","values":["not_due","asked","confirmed","no_response","declined"]},"skill":{"kind":"text","max":80},"slot":{"kind":"period","of":"instant"},"started_at":{"kind":"instant","optional":true},"status":{"initial":"scheduled","kind":"state","states":{"cancelled":{},"completed":{"stamp":"completed_at"},"in_progress":{"stamp":"started_at","to":["completed"]},"scheduled":{"to":["in_progress","cancelled"]}}},"unavailable_provider":{"kind":"ref","on_delete":"set_null","optional":true,"to":"providers"}},"indexes":[{"on":["attention","shift_check"]}],"locks":{"finished":{"except":["rating"],"where":{"status":{"in":["completed","cancelled"]}}},"under_way":{"except":["status","completion_notes","completed_at","attention"],"where":{"status":{"eq":"in_progress"}}}},"no_overlap":[{"key":["provider"],"name":"one_appointment_at_a_time","period":"slot","where":{"provider":{"is_null":false},"status":{"ne":"cancelled"}}}],"record_label":"record.number","search":{"text":["number","address","provider","booking"]}}'::jsonb);

-- step replace:history:schema:scheduling_settings (additive)
select fus_history_register('scheduling_settings','{"audit":true,"check":{"reply_inside_lead":{"shift_reply_minutes":{"lt":{"field":"shift_check_lead_minutes"}}}},"fields":{"booking_horizon_days":{"default":14,"kind":"int","max":60,"min":7},"buffer_minutes":{"default":15,"kind":"int","max":120,"min":0},"eta_check_lead_minutes":{"default":60,"kind":"int","max":240,"min":15},"eta_limit_minutes":{"default":30,"kind":"int","max":240,"min":5},"free_change_hours":{"default":24,"kind":"int","max":168,"min":0},"google_review_url":{"kind":"text","max":500,"optional":true},"name":{"default":"Scheduling","kind":"text"},"rating_delay_hours":{"default":0,"kind":"int","max":720,"min":0},"rating_prompt":{"default":"off","kind":"enum","values":["off","top","history"]},"share_location":{"default":true,"kind":"bool"},"shift_check_lead_minutes":{"default":120,"kind":"int","max":720,"min":30},"shift_reply_minutes":{"default":60,"kind":"int","max":240,"min":10},"slot_interval_minutes":{"default":30,"kind":"int","max":60,"min":15}},"record_label":"record.name","unique":[{"fields":["name"],"name":"name"}]}'::jsonb);

-- step create:column:appointments.rating (additive)
-- operational risk: access-exclusive-lock
alter table "appointments" add column "rating" int;

-- step create:column:scheduling_settings.share_location (additive)
-- operational risk: access-exclusive-lock
alter table "scheduling_settings" add column "share_location" boolean default true;

-- step create:column:scheduling_settings.rating_prompt (additive)
-- operational risk: access-exclusive-lock
alter table "scheduling_settings" add column "rating_prompt" text default 'off'::text;

-- step create:column:scheduling_settings.rating_delay_hours (additive)
-- operational risk: access-exclusive-lock
alter table "scheduling_settings" add column "rating_delay_hours" int default '0'::int;

-- step create:column:scheduling_settings.google_review_url (additive)
-- operational risk: access-exclusive-lock
alter table "scheduling_settings" add column "google_review_url" text;

-- step create:notNull:scheduling_settings.share_location (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where "share_location" is null' into n;
	if n > 0 then raise exception 'notNull:scheduling_settings.share_location refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" alter column "share_location" set not null;

-- step create:notNull:scheduling_settings.rating_prompt (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where "rating_prompt" is null' into n;
	if n > 0 then raise exception 'notNull:scheduling_settings.rating_prompt refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" alter column "rating_prompt" set not null;

-- step create:notNull:scheduling_settings.rating_delay_hours (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where "rating_delay_hours" is null' into n;
	if n > 0 then raise exception 'notNull:scheduling_settings.rating_delay_hours refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" alter column "rating_delay_hours" set not null;

-- step create:constraint:appointments.appointments__ck__efe3a2ea (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "appointments" where ("rating" >= 1 and "rating" <= 5) is false' into n;
	if n > 0 then raise exception 'appointments__ck__efe3a2ea refuses % existing row(s)', n; end if;
end $store$;
alter table "appointments" add constraint "appointments__ck__efe3a2ea" check ("rating" >= 1 and "rating" <= 5);

-- step create:constraint:scheduling_settings.scheduling_settings__ck__e72f5e92 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where ("rating_prompt" in (''off'', ''top'', ''history'')) is false' into n;
	if n > 0 then raise exception 'scheduling_settings__ck__e72f5e92 refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" add constraint "scheduling_settings__ck__e72f5e92" check ("rating_prompt" in ('off', 'top', 'history'));

-- step create:constraint:scheduling_settings.scheduling_settings__ck__de33a5db (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where ("rating_delay_hours" >= 0 and "rating_delay_hours" <= 720) is false' into n;
	if n > 0 then raise exception 'scheduling_settings__ck__de33a5db refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" add constraint "scheduling_settings__ck__de33a5db" check ("rating_delay_hours" >= 0 and "rating_delay_hours" <= 720);

-- step create:constraint:scheduling_settings.scheduling_settings__ck__132b097f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "scheduling_settings" where (char_length("google_review_url") <= 500) is false' into n;
	if n > 0 then raise exception 'scheduling_settings__ck__132b097f refuses % existing row(s)', n; end if;
end $store$;
alter table "scheduling_settings" add constraint "scheduling_settings__ck__132b097f" check (char_length("google_review_url") <= 500);

-- step replace:trigger:appointments.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "appointments" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"address":["address"],"attention":["attention"],"booking":["booking"],"completed_at":["completed_at"],"completion_notes":["completion_notes"],"eta_checked_at":["eta_checked_at"],"eta_minutes":["eta_minutes"],"late_cancellation":["late_cancellation"],"location":["location"],"proposed_provider":["proposed_provider"],"proposed_slot":["proposed_slot"],"provider":["provider"],"rating":["rating"],"shift_asked_at":["shift_asked_at"],"shift_check":["shift_check"],"skill":["skill"],"slot":["slot"],"started_at":["started_at"],"status":["status"],"unavailable_provider":["unavailable_provider"]},"key":["id"],"locks":[{"constraint":"appointments__lock__05343e98","except":["rating"],"name":"finished","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"},{"constraint":"appointments__lock__14b6f299","except":["status","completion_notes","completed_at","attention"],"name":"under_way","sql":"(coalesce(t.\"status\" = ''in_progress''::text, false))"}],"parents":[],"states":{"status":{"initial":"scheduled","states":{"cancelled":{},"completed":{"stamp":"completed_at"},"in_progress":{"stamp":"started_at","to":["completed"]},"scheduled":{"to":["in_progress","cancelled"]}}}}}');

-- step replace:trigger:appointments.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "appointments" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"address":["address"],"attention":["attention"],"booking":["booking"],"completed_at":["completed_at"],"completion_notes":["completion_notes"],"eta_checked_at":["eta_checked_at"],"eta_minutes":["eta_minutes"],"late_cancellation":["late_cancellation"],"location":["location"],"proposed_provider":["proposed_provider"],"proposed_slot":["proposed_slot"],"provider":["provider"],"rating":["rating"],"shift_asked_at":["shift_asked_at"],"shift_check":["shift_check"],"skill":["skill"],"slot":["slot"],"started_at":["started_at"],"status":["status"],"unavailable_provider":["unavailable_provider"]},"key":["id"],"locks":[{"constraint":"appointments__lock__05343e98","except":["rating"],"name":"finished","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"},{"constraint":"appointments__lock__14b6f299","except":["status","completion_notes","completed_at","attention"],"name":"under_way","sql":"(coalesce(t.\"status\" = ''in_progress''::text, false))"}],"parents":[],"states":{"status":{"initial":"scheduled","states":{"cancelled":{},"completed":{"stamp":"completed_at"},"in_progress":{"stamp":"started_at","to":["completed"]},"scheduled":{"to":["in_progress","cancelled"]}}}}}');
