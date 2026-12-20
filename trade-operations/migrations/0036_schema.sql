-- 0036_schema.sql: 2 step(s), from 573dbda3ec08b6908129091bbf2f82a507528bbd120990902b208b9bc62d3b5f to 5d0fed9208fb3645b36e00009f8156626f6cd48a6beac299410e349c4beefcd0.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.

-- step drop:index:stock_balance_history.stock_balance_history__ix__c76d6d0c (additive)
-- operational risk: access-exclusive-lock
drop index if exists "stock_balance_history__ix__c76d6d0c";

-- step replace:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","optional":true,"scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);

-- The days written so far were worked out by the date on each document, and were written again whenever one was audited
-- later. A day is now what Kingdee held at its end, by the day of each audit, written once. The old ones are not that.
delete from "stock_balance_history";
