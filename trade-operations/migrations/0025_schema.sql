-- 0025_schema.sql: 2 step(s), from 0ffcb31620af2123b49bd8b66eae0288a9d826bcad168e12323adc10e6785f4e to ea322d9dfe3356d27d511b3600b16b79feb51a57b693b90502a0656043a1ce91.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step replace:history:schema:warehouses (additive)
select fus_history_register('warehouses','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"external_code":{"kind":"text"},"group_code":{"kind":"text","optional":true},"group_name":{"kind":"text","optional":true},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","external_code","group_code","group_name"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:column:warehouses.address (additive)
-- operational risk: access-exclusive-lock
alter table "warehouses" add column "address" text;
