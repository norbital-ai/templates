-- 0030_schema.sql: 5 step(s), from cf58421686289c969c53f435aa640b32c95c6451edd958595aff79894909745e to 0633c84177a5b74f3515ead97d101b95f13fa966db2b5f3cdc150055df69c4ee.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:stock_snapshots (additive)
select fus_history_register('stock_snapshots','{"audit":true,"fields":{"arrived_on":{"kind":"date","optional":true},"as_of":{"kind":"instant"},"currency":{"kind":"currency","optional":true},"external_code":{"kind":"text"},"lot_number":{"kind":"text","optional":true},"on_hand":{"kind":"decimal","scale":3},"product":{"kind":"ref","to":"products"},"received_on":{"kind":"date","optional":true},"shipped_on":{"kind":"date","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"unit":{"kind":"text","optional":true},"unit_cost":{"kind":"decimal","optional":true,"scale":8},"warehouse":{"kind":"ref","to":"warehouses"}},"indexes":[{"on":["product","warehouse"]}],"record_label":"record.product.name + '' · '' + record.warehouse.name + (record.lot_number != null ? '' · '' + record.lot_number : '''')","search":{"text":["product","warehouse","lot_number","external_code"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:stock_snapshots.arrived_on (additive)
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" add column "arrived_on" date;

-- step create:column:stock_snapshots.shipped_on (additive)
-- operational risk: access-exclusive-lock
alter table "stock_snapshots" add column "shipped_on" date;

-- step create:constraint:stock_snapshots.stock_snapshots__ck__7ecf28e6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "stock_snapshots" where (isfinite("arrived_on")) is false' into n;
	if n > 0 then raise exception 'stock_snapshots__ck__7ecf28e6 refuses % existing row(s)', n; end if;
end $store$;
alter table "stock_snapshots" add constraint "stock_snapshots__ck__7ecf28e6" check (isfinite("arrived_on"));

-- step create:constraint:stock_snapshots.stock_snapshots__ck__1de04721 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "stock_snapshots" where (isfinite("shipped_on")) is false' into n;
	if n > 0 then raise exception 'stock_snapshots__ck__1de04721 refuses % existing row(s)', n; end if;
end $store$;
alter table "stock_snapshots" add constraint "stock_snapshots__ck__1de04721" check (isfinite("shipped_on"));
