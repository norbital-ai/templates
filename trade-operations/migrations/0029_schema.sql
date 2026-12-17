-- 0029_schema.sql: 3 step(s), from e4e3ac247ed0edae9c7a8525751b767c2f765e947775ad0f0ac16af6bf989f08 to cf58421686289c969c53f435aa640b32c95c6451edd958595aff79894909745e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"allocations":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"decimal","scale":8},"gross":{"kind":"decimal","scale":8},"line":{"kind":"text"}},"kind":"object","many":true}},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund","offset"]},"offset_against":{"kind":"text","optional":true},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"},{"fields":["order","reference"],"name":"one_source_receipt_per_order"}]}'::jsonb);

-- step create:column:source_payments.received_on (additive)
-- operational risk: access-exclusive-lock
alter table "source_payments" add column "received_on" date;

-- step create:constraint:source_payments.source_payments__ck__c88b8d10 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "source_payments" where (isfinite("received_on")) is false' into n;
	if n > 0 then raise exception 'source_payments__ck__c88b8d10 refuses % existing row(s)', n; end if;
end $store$;
alter table "source_payments" add constraint "source_payments__ck__c88b8d10" check (isfinite("received_on"));
