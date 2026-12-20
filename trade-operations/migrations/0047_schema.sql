-- 0047_schema.sql: 11 step(s), from 3bb0b9ad52fe6891cfef971f00f43a3d862c978eba228a5922b168b1a0b9aa99 to 1f7e4c07d8add09a31b744e28f7441ccf735d3c73044023cc60f094b33b254b0.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:source_payments.source_payments__ck__dcfa7025 (additive)
-- operational risk: access-exclusive-lock
alter table "source_payments" drop constraint if exists "source_payments__ck__dcfa7025";

-- step drop:constraint:transactions.transactions__ck__674adc60 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__674adc60";

-- step drop:constraint:transactions.transactions__ck__1a7b4670 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__1a7b4670";

-- step drop:constraint:transactions.transactions__ck__dcfa7025 (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" drop constraint if exists "transactions__ck__dcfa7025";

-- step drop:notNull:source_payments.source_updated_at (additive)
-- operational risk: access-exclusive-lock
alter table "source_payments" alter column "source_updated_at" drop not null;

-- step drop:column:source_payments.source_updated_at (destructive)
-- accept: drop:column:source_payments.source_updated_at
-- operational risk: access-exclusive-lock
alter table "source_payments" drop column if exists "source_updated_at" cascade;

-- step drop:column:transactions.documents (destructive)
-- accept: drop:column:transactions.documents
-- operational risk: access-exclusive-lock
alter table "transactions" drop column if exists "documents" cascade;

-- step drop:column:transactions.source_updated_at (destructive)
-- accept: drop:column:transactions.source_updated_at
-- operational risk: access-exclusive-lock
alter table "transactions" drop column if exists "source_updated_at" cascade;

-- step replace:history:schema:source_payments (additive)
select fus_history_register('source_payments','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"allocations":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"amount":{"kind":"decimal","scale":8},"gross":{"kind":"decimal","scale":8},"line":{"kind":"text"}},"kind":"object","many":true}},"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"external_code":{"kind":"text"},"invoice":{"kind":"ref","optional":true,"to":"transactions"},"kind":{"kind":"enum","values":["receipt","payment","refund","offset"]},"offset_against":{"kind":"text","optional":true},"order":{"inverse":"source_payments","kind":"ref","to":"orders"},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"settled_on":{"kind":"date"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}}},"indexes":[{"on":["order","active"]},{"on":["invoice","active"]},{"on":["active","settled_on"]}],"record_label":"record.reference","unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"currency":{"kind":"currency"},"due_on":{"kind":"date","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step data:transactions.items (data)
-- hazard: the shape of transactions.items changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over transactions); the check below counts the rows the new shape still refuses.
-- step check:transactions.items (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "transactions" where "items" is not null and store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of transactions.items refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:transactions.transactions__ck__ac227eb5 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "transactions" where (("items" is null or store_json_valid("items", ''{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'transactions__ck__ac227eb5 refuses % existing row(s)', n; end if;
end $store$;
alter table "transactions" add constraint "transactions__ck__ac227eb5" check (("items" is null or store_json_valid("items", '{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true));
