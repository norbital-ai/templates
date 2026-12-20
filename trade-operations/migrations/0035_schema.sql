-- 0035_schema.sql: 2 step(s), from 9eeaaa86f555c885b4c4f870053892eb342922e23bbe9b7211e6c8cc70edded9 to 573dbda3ec08b6908129091bbf2f82a507528bbd120990902b208b9bc62d3b5f.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step drop:notNull:stock_balance_history.closing_on_hand (additive)
-- operational risk: access-exclusive-lock
alter table "stock_balance_history" alter column "closing_on_hand" drop not null;

-- step replace:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","optional":true,"scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["source","product","region_key","on_date"]}],"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);
