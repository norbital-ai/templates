-- 0003_schema.sql: 12 step(s), from af5ce104608c24d3caa02e54319c09a50102c4604e59acc4f05fce0484118a93 to 5d3dca153730197cd62068b3640b786c4305a7dc9f7469ea26ab3d0b5a4dc79d.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:sys_run.sys_run__ix__4309c70d (additive)
-- operational risk: access-exclusive-lock
drop index if exists "sys_run__ix__4309c70d";

-- step drop:constraint:sys_run.sys_run__ck__1b530e90 (additive)
-- operational risk: access-exclusive-lock
alter table "sys_run" drop constraint if exists "sys_run__ck__1b530e90";

-- step drop:constraint:sys_run.sys_run__ck__49750d0d (additive)
-- operational risk: access-exclusive-lock
alter table "sys_run" drop constraint if exists "sys_run__ck__49750d0d";

-- step drop:constraint:sys_run.sys_run__ck__f6780d31 (additive)
-- operational risk: access-exclusive-lock
alter table "sys_run" drop constraint if exists "sys_run__ck__f6780d31";

-- step drop:column:sys_run.wait (destructive)
-- accept: drop:column:sys_run.wait
-- operational risk: access-exclusive-lock
alter table "sys_run" drop column if exists "wait" cascade;

-- step replace:history:schema:sys_user (additive)
select fus_history_register('sys_user','{"check":{"admin_staff":{"or":[{"admin":{"eq":false}},{"kind":{"eq":"staff"}}]}},"computed":{"party_id":{"expr":{"json_text":[{"field":"party"},"id"]},"kind":"text"},"phone_key":{"expr":{"regex_replace":[{"field":"phone"},"\\D",""]},"kind":"text"}},"fields":{"active":{"default":true,"kind":"bool"},"admin":{"default":false,"kind":"bool"},"created_at":{"default":{"var":"now"},"kind":"instant"},"discord":{"kind":"text","optional":true},"email":{"format":"email","kind":"text","optional":true},"kind":{"default":"staff","kind":"enum","values":["staff","external","anonymous"]},"last_seen":{"kind":"instant","optional":true},"name":{"kind":"text"},"party":{"kind":"json","optional":true},"phone":{"kind":"text","optional":true},"preferences":{"default":{},"kind":"json","shape":{"fields":{"appearance":{"kind":"enum","optional":true,"values":["light","dark","system"]},"locale":{"kind":"text","max":35,"optional":true},"sounds":{"kind":"bool","optional":true}},"kind":"object"}},"revision":{"default":1,"kind":"int"},"signup":{"default":false,"kind":"bool"},"slack":{"kind":"text","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"},"telegram":{"kind":"text","optional":true},"time_zone":{"format":"zone","kind":"text","optional":true}},"indexes":[{"on":[{"lower":"email"}],"unique":true},{"on":["phone_key"],"unique":true}],"key":"text","record_label":"record.name","search":{"text":["name","email"]}}'::jsonb);

-- step replace:history:schema:entity (additive)
select fus_history_register('entity','{"audit":true,"fields":{"bank":{"kind":"custom","of":"bank","optional":true},"code":{"kind":"text","optional":true},"confidential":{"default":false,"kind":"bool"},"late_notice_minutes":{"kind":"int","min":1,"optional":true},"late_notice_policies":{"kind":"enum","many":true,"optional":true,"values":["supervisor","manager","hr_controller","hr_manager","senior_management"]},"name":{"kind":"text"},"registered_address":{"kind":"text","optional":true},"representative_name":{"kind":"text","optional":true},"settings_code":{"kind":"text"},"source_reference":{"kind":"text","optional":true},"time_zone":{"format":"zone","kind":"text","optional":true}},"record_label":"record.name","search":{"text":["code","name"]},"unique":[{"fields":["code"],"name":"code"}]}'::jsonb);

-- step create:column:sys_user.time_zone (additive)
-- operational risk: access-exclusive-lock
alter table "sys_user" add column "time_zone" text;

-- step backfill:sys_run (backfill)
update "sys_run" set "cause" = 'write' where "cause" = 'event';
update "sys_run" set "cause" = 'schedule' where "cause" = 'wake';
update "sys_run" set "state" = 'stopped' where "state" = 'waiting';

-- step create:constraint:sys_run.sys_run__ck__18e6b6a1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("cause" in (''cron'', ''effect'', ''write'', ''time'', ''schedule'', ''start'', ''retry'', ''handoff'', ''continue'', ''provider'', ''platform'', ''manual'', ''direct'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__18e6b6a1 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__18e6b6a1" check ("cause" in ('cron', 'effect', 'write', 'time', 'schedule', 'start', 'retry', 'handoff', 'continue', 'provider', 'platform', 'manual', 'direct'));

-- step create:constraint:sys_run.sys_run__ck__4dd1aaab (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("state" in (''queued'', ''running'', ''succeeded'', ''failed'', ''stopped'', ''skipped'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__4dd1aaab refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__4dd1aaab" check ("state" in ('queued', 'running', 'succeeded', 'failed', 'stopped', 'skipped'));

-- step create:constraint:sys_user.sys_user__ck__7c0a1d23 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_user" where ("time_zone" ~ ''^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$'') is false' into n;
	if n > 0 then raise exception 'sys_user__ck__7c0a1d23 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_user" add constraint "sys_user__ck__7c0a1d23" check ("time_zone" ~ '^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$');

-- step create:constraint:entity.entity__ck__7c0a1d23 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "entity" where ("time_zone" ~ ''^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$'') is false' into n;
	if n > 0 then raise exception 'entity__ck__7c0a1d23 refuses % existing row(s)', n; end if;
end $store$;
alter table "entity" add constraint "entity__ck__7c0a1d23" check ("time_zone" ~ '^[A-Za-z_]+(/[A-Za-z0-9_+\-]+)*$');
