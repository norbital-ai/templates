-- 0038_schema.sql: 3 step(s), from 34030c6d37c069b214b35e4f716846b64eccb97462d7742c89311f6d5dd0a0b9 to ad0aa7e0f92bef0727f76105eab9f2328cedd60d9f7334c06c78c04f611b09ab.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:check_alerts.check_alerts__ck__24b92900 (additive)
-- operational risk: access-exclusive-lock
alter table "check_alerts" drop constraint if exists "check_alerts__ck__24b92900";

-- step replace:history:schema:check_alerts (additive)
select fus_history_register('check_alerts','{"audit":true,"fields":{"check":{"kind":"enum","values":["reminder","short","reserved_short","old_stock","old_money"]},"stage":{"kind":"text"},"subject":{"kind":"text"}},"record_label":"record.check + '' · '' + record.subject","unique":[{"fields":["check","subject"],"import_key":true,"name":"one_per_subject"}]}'::jsonb);

-- step create:constraint:check_alerts.check_alerts__ck__afd4c7b8 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "check_alerts" where ("check" in (''reminder'', ''short'', ''reserved_short'', ''old_stock'', ''old_money'')) is false' into n;
	if n > 0 then raise exception 'check_alerts__ck__afd4c7b8 refuses % existing row(s)', n; end if;
end $store$;
alter table "check_alerts" add constraint "check_alerts__ck__afd4c7b8" check ("check" in ('reminder', 'short', 'reserved_short', 'old_stock', 'old_money'));
