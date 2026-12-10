-- 0007_schema.sql: 3 step(s), from 93271b5c4bbf63d815898f523fa5c32d55640728047b0e9c3fc44b464553b6ff to b116a3bcaeca734ce3874644623a171e218a34723a6794f438b5b78ddecdcbe5.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:source_payments.source_payments__ck__3256edb7 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payments" drop constraint if exists "source_payments__ck__3256edb7";

-- step replace:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund","offset"]},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["order","reference"],"name":"one_source_receipt_per_order"}]}'::jsonb);

-- step create:constraint:source_payments.source_payments__ck__a276d314 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payments" where ("kind" in (''receipt'', ''payment'', ''refund'', ''offset'')) is false' into n;
	if n > 0 then raise exception 'source_payments__ck__a276d314 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payments" add constraint "source_payments__ck__a276d314" check ("kind" in ('receipt', 'payment', 'refund', 'offset'));
