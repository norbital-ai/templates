-- 0037_schema.sql: 2 step(s), from 5d0fed9208fb3645b36e00009f8156626f6cd48a6beac299410e349c4beefcd0 to 34030c6d37c069b214b35e4f716846b64eccb97462d7742c89311f6d5dd0a0b9.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:stock_balance_history (additive)
select fus_history_register('stock_balance_history','{"audit":true,"fields":{"closing_on_hand":{"kind":"decimal","scale":3},"on_date":{"kind":"date"},"product":{"kind":"ref","to":"products"},"region_key":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true}},"record_label":"record.region_key + '' · '' + string(record.on_date)","unique":[{"fields":["source","product","region_key","on_date"],"import_key":true,"name":"one_per_pool_day"}]}'::jsonb);

-- step create:notNull:stock_balance_history.closing_on_hand (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "stock_balance_history" where "closing_on_hand" is null' into n;
	if n > 0 then raise exception 'notNull:stock_balance_history.closing_on_hand refuses % existing row(s)', n; end if;
end $store$;
alter table "stock_balance_history" alter column "closing_on_hand" set not null;
