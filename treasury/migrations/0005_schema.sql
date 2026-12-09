-- 0005_schema.sql: 3 step(s), from 5f4c8a999e5ec8054f48b4fde093e40ef4503f7ef78e20e12f77e1a34b9b6d81 to 3fa505a054bda8c6361abf964d472e11bb1888f324a612167c4da7c45d83ca5e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:fx_rate.fx_rate__uq__0191a37e (additive)
-- operational risk: access-exclusive-lock
alter table "fx_rate" drop constraint if exists "fx_rate__uq__0191a37e";

-- step replace:history:schema:fx_rate (additive)
select fus_history_register('fx_rate','{"audit":true,"fields":{"currency":{"kind":"currency"},"preliminary":{"default":false,"kind":"bool"},"rate_date":{"kind":"date"},"usd_per_unit":{"kind":"decimal","scale":12}},"record_label":"record.currency","unique":[{"fields":["currency","rate_date"],"import_key":true,"name":"fx_per_day"}]}'::jsonb);

-- step create:constraint:fx_rate.fx_rate__uq__cb9332fd (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "fx_rate" group by "currency", "rate_date" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'fx_rate__uq__cb9332fd refuses % existing row(s)', n; end if;
end $store$;
alter table "fx_rate" add constraint "fx_rate__uq__cb9332fd" unique nulls not distinct ("currency", "rate_date");
