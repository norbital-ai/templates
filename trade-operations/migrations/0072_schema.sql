-- 0072_schema.sql: 10 step(s), from 10c8add3ebc2cc243ff582e87cc11fb4c4ddaaf70e2257584753f6dcd169e088 to 43a015b99814ce0f56801d8c304249e2a750353519cf6aa25db6a9e4b4fcc22e.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:order_lines.order_lines__ck__018eefbf (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" drop constraint if exists "order_lines__ck__018eefbf";

-- step drop:column:order_lines.estimated_payment_date (destructive)
-- accept: drop:column:order_lines.estimated_payment_date
-- operational risk: access-exclusive-lock
alter table "order_lines" drop column if exists "estimated_payment_date" cascade;

-- step replace:history:schema:account_entries (additive)
select fus_history_register('account_entries','{"audit":true,"fields":{"audited":{"default":true,"kind":"bool"},"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"delivered_on":{"kind":"date","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"due_on":{"kind":"date","optional":true},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["invoice","expense","receipt","payment","accrual"]},"offsets":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"against":{"kind":"text"},"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"party":{"kind":"ref","optional":true,"to":"parties"},"reference":{"kind":"text"},"remaining":{"currency":"currency","kind":"money"},"reverses":{"hidden":true,"kind":"text","optional":true},"settled_on":{"kind":"date","optional":true},"settlement":{"kind":"ref","optional":true,"to":"settlements"},"settlements":{"hidden":true,"kind":"json","shape":{"fields":{"amount":{"kind":"decimal","scale":8},"on":{"kind":"date"}},"kind":"object","many":true}},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"staff_name":{"kind":"text","optional":true},"standalone":{"default":false,"hidden":true,"kind":"bool"}},"indexes":[{"on":["direction","remaining"]},{"on":["direction","settled_on"]},{"on":["party"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserved":{"default":0,"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"credit_note":{"default":false,"kind":"bool"},"currency":{"kind":"currency"},"due_on":{"kind":"date","optional":true},"employee":{"hidden":true,"kind":"text","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"original_invoice":{"kind":"text","optional":true},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["kind","issued_on","reference"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:account_entries.audited (additive)
-- operational risk: access-exclusive-lock
alter table "account_entries" add column "audited" boolean default true;

-- step create:column:transactions.credit_note (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" add column "credit_note" boolean default false;

-- step create:column:transactions.original_invoice (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" add column "original_invoice" text;

-- step create:notNull:account_entries.audited (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "account_entries" where "audited" is null' into n;
	if n > 0 then raise exception 'notNull:account_entries.audited refuses % existing row(s)', n; end if;
end $store$;
alter table "account_entries" alter column "audited" set not null;

-- step create:notNull:transactions.credit_note (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "transactions" where "credit_note" is null' into n;
	if n > 0 then raise exception 'notNull:transactions.credit_note refuses % existing row(s)', n; end if;
end $store$;
alter table "transactions" alter column "credit_note" set not null;
