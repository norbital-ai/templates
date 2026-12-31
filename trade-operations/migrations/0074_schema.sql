-- 0074_schema.sql: 23 step(s), from 097b3d4e03676fb1a596a779a138b48da36e459ce2605d588ed4d48e6b6cdb79 to 5c73acc5f4149c2c79a6d9fc25918fdb0f876b904939ace985890eedbe0f3409.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:function:fus_record_label_logistics_carriers_9be4e5ac (additive)
create or replace function "fus_record_label_logistics_carriers_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:logistics_carriers (additive)
create table "logistics_carriers" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"name" text not null,
	"active" boolean default true not null,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_logistics_carriers_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_logistics_carriers_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, ''))) stored,
	constraint "logistics_carriers__uq__7b9c2684" unique ("name")
);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"acceptance_discount_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts","was":"buyer_contact"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"customer_po_files":{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","many":true,"max":"20MiB","optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"estimated_fx_rate":{"kind":"decimal","min":0,"optional":true,"scale":6},"internal_memo":{"kind":"text","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"kingdee_action":{"hidden":true,"kind":"enum","optional":true,"values":["void","close"]},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_carrier":{"kind":"ref","optional":true,"to":"logistics_carriers","where":{"active":{"eq":true}}},"logistics_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"order_source":{"kind":"enum","optional":true,"values":["sales_contract","customer_po"]},"ordered_on":{"default":{"var":"today"},"kind":"date"},"other_freight":{"kind":"decimal","min":0,"optional":true,"scale":2},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true,"was":"customer_po_no"},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance","wire_and_acceptance","wire_or_acceptance"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"payment_time":{"kind":"date","optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["direction","active","ordered_on","number"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"credit_note":{"default":false,"kind":"bool"},"currency":{"kind":"currency"},"debit_note":{"default":false,"kind":"bool"},"due_on":{"kind":"date","optional":true},"employee":{"hidden":true,"kind":"text","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"original_invoice":{"kind":"text","optional":true},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["kind","issued_on","reference"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:warehouses (additive)
select fus_history_register('warehouses','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"address":{"kind":"text","optional":true},"address_override":{"kind":"text","optional":true},"external_code":{"kind":"text"},"group_code":{"kind":"text","optional":true},"group_name":{"kind":"text","optional":true},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","external_code","group_code","group_name"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:column:orders.payment_method (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "payment_method" text;

-- step create:column:orders.order_source (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "order_source" text;

-- step create:column:orders.customer_po_files (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "customer_po_files" jsonb;

-- step create:column:transactions.debit_note (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" add column "debit_note" boolean default false;

-- step create:column:warehouses.address_override (additive)
-- operational risk: access-exclusive-lock
alter table "warehouses" add column "address_override" text;

-- step create:column:orders.logistics_carrier (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "logistics_carrier" uuid;

-- step create:history:schema:logistics_carriers (additive)
select fus_history_register('logistics_carriers','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"name":{"kind":"text"},"notes":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["name"],"import_key":true,"name":"unique_name"}]}'::jsonb);

-- step create:notNull:transactions.debit_note (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "transactions" where "debit_note" is null' into n;
	if n > 0 then raise exception 'notNull:transactions.debit_note refuses % existing row(s)', n; end if;
end $store$;
alter table "transactions" alter column "debit_note" set not null;

-- step create:constraint:orders.orders__ck__93d9031e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("payment_method" in (''wire_transfer'', ''acceptance'', ''wire_and_acceptance'', ''wire_or_acceptance'')) is false' into n;
	if n > 0 then raise exception 'orders__ck__93d9031e refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__93d9031e" check ("payment_method" in ('wire_transfer', 'acceptance', 'wire_and_acceptance', 'wire_or_acceptance'));

-- step create:constraint:orders.orders__ck__6ec72a2b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("order_source" in (''sales_contract'', ''customer_po'')) is false' into n;
	if n > 0 then raise exception 'orders__ck__6ec72a2b refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__6ec72a2b" check ("order_source" in ('sales_contract', 'customer_po'));

-- step create:constraint:orders.orders__ck__2871a3ec (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where (("customer_po_files" is null or store_json_valid("customer_po_files", ''{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","many":true,"max":"20MiB","optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'orders__ck__2871a3ec refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__2871a3ec" check (("customer_po_files" is null or store_json_valid("customer_po_files", '{"accept":["application/pdf","image/jpeg","image/png"],"kind":"file","many":true,"max":"20MiB","optional":true}'::jsonb) is true));

-- step create:fk:orders.orders__fk__49878000 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" c where c."logistics_carrier" is not null and not exists (select 1 from "logistics_carriers" p where p."id" = c."logistics_carrier")' into n;
	if n > 0 then raise exception 'orders__fk__49878000 refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__fk__49878000" foreign key ("logistics_carrier") references "logistics_carriers" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_release_orders','credit_releases','credit_snapshots','document_templates','kingdee_directories','logistics_carriers','order_amendments','order_files','order_groups','order_line_purchase_links','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:orders (additive)
drop trigger if exists fus_audit on "orders";
create trigger fus_audit after insert or update or delete on "orders" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["contact","contacts"],["ledger","sys_integration"],["logistics_carrier","logistics_carriers"],["logistics_handler","sys_user"],["owner","sys_user"],["party","parties"],["payment_terms","settlements"],["warehouse","warehouses"]]');

-- step create:trigger:logistics_carriers.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "logistics_carriers" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:logistics_carriers.logistics_carriers__gin__242392e1 (additive)
create index "logistics_carriers__gin__242392e1" on "logistics_carriers" using gin (fus_search);

-- step create:index:orders.orders__ix__c6f1eedc (additive)
-- operational risk: writes-blocked, table-scan
create index "orders__ix__c6f1eedc" on "orders" ("logistics_carrier");

-- step create:engine:audit:logistics_carriers (additive)
drop trigger if exists fus_audit on "logistics_carriers";
create trigger fus_audit after insert or update or delete on "logistics_carriers" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
