-- 0017_schema.sql: 12 step(s), from f2405d326159f20f99a069a11848f430d135dbf613470194270a38d14efccaa9 to 554f4091f2b5e9d51952b9d434fc7485d7b5fee836cb277c6ad4bf059ecd0b3d.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:sys_notification.sys_notification__ix__846c656b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "sys_notification__ix__846c656b";

-- step drop:index:portfolio_settings.portfolio_settings__ix__9d44179d (additive)
-- operational risk: access-exclusive-lock
drop index if exists "portfolio_settings__ix__9d44179d";

-- step drop:fk:portfolio_settings.portfolio_settings__fk__fa56ab36 (additive)
-- operational risk: access-exclusive-lock
alter table "portfolio_settings" drop constraint if exists "portfolio_settings__fk__fa56ab36";

-- step drop:column:portfolio_settings.report_channel (destructive)
-- accept: drop:column:portfolio_settings.report_channel
-- operational risk: access-exclusive-lock
alter table "portfolio_settings" drop column if exists "report_channel" cascade;

-- step replace:history:schema:sys_integration (additive)
select fus_history_register('sys_integration','{"computed":{"state":{"expr":{"when":[{"field":"active"},{"coalesce":[{"json_text":[{"field":"status"},"state"]},"unpaired"]},"paused"]},"kind":"enum","values":["connected","error","unpaired","paused"]}},"fields":{"active":{"default":true,"kind":"bool"},"classifier":{"kind":"json","optional":true},"configuration":{"default":{},"kind":"json"},"epoch":{"kind":"text","optional":true},"import_start":{"kind":"json","optional":true},"integration":{"kind":"text"},"listen":{"kind":"json","optional":true},"name":{"kind":"text"},"notifies":{"default":false,"kind":"bool"},"owner":{"kind":"ref","optional":true,"to":"sys_user"},"revision":{"default":1,"kind":"int"},"status":{"kind":"json","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.name","unique":[{"fields":["owner","integration"],"name":"one_per_member","where":{"integration":{"ne":"personal_mcp"},"owner":{"is_null":false}}}]}'::jsonb);

-- step replace:history:schema:portfolio_settings (additive)
select fus_history_register('portfolio_settings','{"audit":true,"fields":{"base_currency":{"kind":"currency"},"benchmarks":{"fields":{"name":{"kind":"text","optional":true},"symbol":{"kind":"text"}},"key":"symbol","kind":"object","many":true,"optional":true},"report_focus":{"kind":"text","optional":true}},"record_label":"''Portfolio settings''"}'::jsonb);

-- step create:column:sys_integration.notifies (additive)
-- operational risk: access-exclusive-lock
alter table "sys_integration" add column "notifies" boolean default false;

-- step create:backfill:sys_integration.notifies (backfill)
with carried as (delete from "sys_notification" where "member" is null returning "recipient" ->> 'channel' as channel) update "sys_integration" set "notifies" = true where "id" in (select channel from carried);

-- step create:notNull:sys_integration.notifies (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_integration" where "notifies" is null' into n;
	if n > 0 then raise exception 'notNull:sys_integration.notifies refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_integration" alter column "notifies" set not null;

-- step create:notNull:sys_notification.member (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_notification" where "member" is null' into n;
	if n > 0 then raise exception 'notNull:sys_notification.member refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_notification" alter column "member" set not null;

-- step replace:engine:audit:portfolio_settings (additive)
drop trigger if exists fus_audit on "portfolio_settings";
create trigger fus_audit after insert or update or delete on "portfolio_settings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');

-- step create:index:sys_notification.sys_notification__ix__38b34476 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_notification__ix__38b34476" on "sys_notification" ("member", "at");
