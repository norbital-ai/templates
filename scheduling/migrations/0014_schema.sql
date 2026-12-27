-- 0014_schema.sql: 2 step(s), from c40c236243cc42a411992dd42d49965db82ddba502683e97f056d374f5932cb5 to 40448ce8a59317d5f9cd1422a12dc79d1918514f6006e2b3471ccb85fd672e96.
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
