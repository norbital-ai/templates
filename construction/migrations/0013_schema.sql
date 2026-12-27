-- step runtime:functions (backfill)
create or replace function "activities__i18n__624c9554"() returns trigger language plpgsql as $store_i18n$ begin if new."description" is distinct from old."description" then new."fus_i18n" := new."fus_i18n" - 'description'; end if; if new."title" is distinct from old."title" then new."fus_i18n" := new."fus_i18n" - 'title'; end if; return new; end $store_i18n$;

-- 0013_schema.sql: 2 step(s), from 3eb095c4152212e00ad230404edf98eebc43ba78f71f768b55da4b72ff8e023d to 73c61e40159f62c1a5bfe465de9586d18a8324ee460b342fd45a5d0b51ef4949.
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
