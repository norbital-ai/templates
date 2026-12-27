-- step runtime:functions (backfill)
create or replace function "job_assignments__i18n__28158d9d"() returns trigger language plpgsql as $store_i18n$ begin if new."description" is distinct from old."description" then new."fus_i18n" := new."fus_i18n" - 'description'; end if; if new."nature" is distinct from old."nature" then new."fus_i18n" := new."fus_i18n" - 'nature'; end if; if new."summary" is distinct from old."summary" then new."fus_i18n" := new."fus_i18n" - 'summary'; end if; if new."title" is distinct from old."title" then new."fus_i18n" := new."fus_i18n" - 'title'; end if; return new; end $store_i18n$;

-- 0015_schema.sql: 2 step(s), from b72cc5978aee57e3c0e1bbbcd79753066af3a700c80dc4ce9386fd12a822a1fb to ad4cbd1edf549ca08f883fe2c2d7b740c78489663c5f196c37e4ab3300bea502.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step replace:history:schema:sys_integration (additive)
select fus_history_register('sys_integration','{"computed":{"state":{"expr":{"when":[{"field":"active"},{"coalesce":[{"json_text":[{"field":"status"},"state"]},"unpaired"]},"paused"]},"kind":"enum","values":["connected","error","unpaired","paused"]}},"fields":{"active":{"default":true,"kind":"bool"},"classifier":{"kind":"json","optional":true},"configuration":{"default":{},"kind":"json"},"epoch":{"kind":"text","optional":true},"import_start":{"kind":"json","optional":true},"integration":{"kind":"text"},"listen":{"kind":"json","optional":true},"name":{"kind":"text"},"owner":{"kind":"ref","optional":true,"to":"sys_user"},"revision":{"default":1,"kind":"int"},"status":{"kind":"json","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.name","unique":[{"fields":["owner","integration"],"name":"one_per_member","where":{"owner":{"is_null":false}}}]}'::jsonb);

-- step create:column:sys_integration.state (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "sys_integration" add column "state" text generated always as (((case when "active" then coalesce(("status" ->> 'state'), 'unpaired'::text) else 'paused'::text end))::text) stored;
