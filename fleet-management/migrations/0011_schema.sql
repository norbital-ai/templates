-- 0011_schema.sql: 3 step(s), from 88ee24e194e8990ca089c0d3d6a53e3d6844432d1073dadd736f6b792eb1cb73 to a073f260dc07a280b0d0bbabd3f0ba49a5633d31ddf1925b860d56f531ec21db.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_turn":{"kind":"text","optional":true},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"indexes":[{"on":["owner","updated_at","id"],"where":{"archived_at":{"is_null":true},"envoy":{"is_null":true},"integration":{"is_null":true},"parent":{"is_null":true},"run":{"is_null":true}}}],"key":"text","record_label":"record.title"}'::jsonb);

-- step create:index:sys_conversation.sys_conversation__ix__1c82aeaf (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_conversation__ix__1c82aeaf" on "sys_conversation" ("owner", "updated_at", "id") where ("archived_at" is null and "envoy" is null and "integration" is null and "parent" is null and "run" is null);

-- step create:index:sys_message.sys_message__ix__dcdc4a31 (additive)
-- operational risk: writes-blocked, table-scan
create index "sys_message__ix__dcdc4a31" on "sys_message" ("created_at") where ("meta" @> '{"learned":{},"tag":"reply"}'::jsonb and "role" = 'assistant'::text);
