-- 0070_schema.sql: 31 step(s), from dff6af8bf7d894429dfbe98e15540730493f945f2a479877b78bc6f345f15d6b to a92b82b2e5055b8d0b8131b0656bd89aaeeb1ec9937a1fc026a056f0654cc9a8.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:function:fus_record_label_kingdee_directories_c2dba383 (additive)
create or replace function "fus_record_label_kingdee_directories_c2dba383"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['account_name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('account_name', to_jsonb("account_name")) AS j FROM (SELECT $1 AS "account_name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_order_line_purchase_li_02ec6e44 (additive)
create or replace function "fus_record_label_order_line_purchase_li_02ec6e44"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['product_name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('product_name', to_jsonb(x."product_name")) FROM "order_lines" x WHERE x."id" = label_inputs."sales_line") AS r0 FROM (SELECT $1 AS "sales_line") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:order_line_purchase_links.fus_record_label (additive)
create or replace function "fus_record_label_order_line_purchase_li_02ec6e44_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_order_line_purchase_li_02ec6e44"(new."sales_line"); return new; end $store_label$;

-- step create:table:kingdee_directories (additive)
create table "kingdee_directories" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"account_id" text not null,
	"account_name" text not null,
	"users" jsonb not null,
	"employees" jsonb not null,
	"terms" jsonb not null,
	"currencies" jsonb not null,
	"observed_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_kingdee_directories_c2dba383"("account_name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_kingdee_directories_c2dba383"("account_name"), ''))) stored,
	"source" text not null,
	constraint "kingdee_directories__ck__b29a2acf" check (("users" is null or store_json_valid("users", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__c19663dd" check (("employees" is null or store_json_valid("employees", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__21f76d77" check (("terms" is null or store_json_valid("terms", '{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__de697358" check (("currencies" is null or store_json_valid("currencies", '{"kind":"json","shape":{"fields":{"code":{"kind":"text"},"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}'::jsonb) is true)),
	constraint "kingdee_directories__ck__50d89d25" check (isfinite("observed_at")),
	constraint "kingdee_directories__uq__39d526be" unique ("source") deferrable initially immediate
);

-- step create:table:order_line_purchase_links (additive)
create table "order_line_purchase_links" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_po_no" text,
	"allocated_qty" numeric,
	"sales_line" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"purchase_order" uuid,
	"purchase_order_line" uuid,
	constraint "order_line_purchase_links__ck__ceae5f42" check ("allocated_qty" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("allocated_qty", 3) = "allocated_qty" and "allocated_qty" >= 0)
);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"acceptance_discount_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"archived":{"default":false,"kind":"bool"},"contact":{"kind":"ref","optional":true,"to":"contacts","was":"buyer_contact"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"estimated_fx_rate":{"kind":"decimal","min":0,"optional":true,"scale":6},"internal_memo":{"kind":"text","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"kingdee_action":{"hidden":true,"kind":"enum","optional":true,"values":["void","close"]},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_fee":{"kind":"decimal","min":0,"optional":true,"scale":2},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"other_freight":{"kind":"decimal","min":0,"optional":true,"scale":2},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"party_order_no":{"kind":"text","max":100,"optional":true,"was":"customer_po_no"},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"payment_time":{"kind":"date","optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"computed":{"open_qty":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},0,{"minus":[{"field":"quantity"},{"coalesce":[{"field":"shipped_quantity"},0]}]}]},"kind":"decimal","scale":3},"remaining_quantity":{"expr":{"when":[{"or":[{"coalesce":[{"field":"line_closed"},false]},{"lte":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},0,{"minus":[{"field":"quantity"},{"field":"shipped_quantity"}]}]},"kind":"decimal","scale":3}},"fields":{"batch_sequence":{"hidden":true,"kind":"int","min":1,"optional":true},"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"estimated_payment_date":{"kind":"date","optional":true},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"group":{"inverse":"lines","kind":"ref","on_delete":"restrict","optional":true,"to":"order_groups"},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"reserved":{"default":0,"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]},{"on":["remaining_quantity","order"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:orders.kingdee_action (additive)
-- operational risk: access-exclusive-lock
alter table "orders" add column "kingdee_action" text;

-- step create:column:order_lines.estimated_payment_date (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "estimated_payment_date" date;

-- step create:history:schema:kingdee_directories (additive)
select fus_history_register('kingdee_directories','{"audit":true,"fields":{"account_id":{"kind":"text"},"account_name":{"kind":"text"},"currencies":{"kind":"json","shape":{"fields":{"code":{"kind":"text"},"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"employees":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"observed_at":{"kind":"instant"},"source":{"kind":"ref","on_delete":"cascade","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"terms":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}},"users":{"kind":"json","shape":{"fields":{"id":{"kind":"text"},"name":{"kind":"text"}},"kind":"object","many":true}}},"record_label":"record.account_name","unique":[{"fields":["source"],"name":"per_source"}]}'::jsonb);

-- step create:history:schema:order_line_purchase_links (additive)
select fus_history_register('order_line_purchase_links','{"audit":true,"fields":{"allocated_qty":{"kind":"decimal","min":0,"optional":true,"scale":3},"external_po_no":{"kind":"text","optional":true},"purchase_order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders","where":{"direction":{"eq":"purchasing"}}},"purchase_order_line":{"kind":"ref","on_delete":"set_null","optional":true,"to":"order_lines"},"sales_line":{"inverse":"purchase_links","kind":"ref","owned":true,"to":"order_lines"}},"indexes":[{"on":["sales_line"]},{"on":["purchase_order"]}],"record_label":"record.sales_line.product_name"}'::jsonb);

-- step create:constraint:orders.orders__ck__8ade3ccb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "orders" where ("kingdee_action" in (''void'', ''close'')) is false' into n;
	if n > 0 then raise exception 'orders__ck__8ade3ccb refuses % existing row(s)', n; end if;
end $store$;
alter table "orders" add constraint "orders__ck__8ade3ccb" check ("kingdee_action" in ('void', 'close'));

-- step create:constraint:order_lines.order_lines__ck__018eefbf (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" where (isfinite("estimated_payment_date")) is false' into n;
	if n > 0 then raise exception 'order_lines__ck__018eefbf refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__ck__018eefbf" check (isfinite("estimated_payment_date"));

-- step create:fk:kingdee_directories.kingdee_directories__fk__1a858809 (additive)
alter table "kingdee_directories" add constraint "kingdee_directories__fk__1a858809" foreign key ("source") references "sys_integration" ("id") on delete cascade on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__bdc53200 (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__bdc53200" foreign key ("sales_line") references "order_lines" ("id") on delete cascade on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__d6a90f1b (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__d6a90f1b" foreign key ("purchase_order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:order_line_purchase_links.order_line_purchase_links__fk__bc453443 (additive)
alter table "order_line_purchase_links" add constraint "order_line_purchase_links__fk__bc453443" foreign key ("purchase_order_line") references "order_lines" ("id") on delete set null on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_release_orders','credit_releases','credit_snapshots','document_templates','kingdee_directories','order_amendments','order_files','order_groups','order_line_purchase_links','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:kingdee_directories.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "kingdee_directories" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:kingdee_directories.kingdee_directories__gin__242392e1 (additive)
create index "kingdee_directories__gin__242392e1" on "kingdee_directories" using gin (fus_search);

-- step create:trigger:order_line_purchase_links.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "order_line_purchase_links" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:order_line_purchase_links.store_search (additive)
create trigger store_search before insert or update of "sales_line" on "order_line_purchase_links" for each row execute function "fus_record_label_order_line_purchase_li_02ec6e44_row"();

-- step create:trigger:order_lines.fus_label_76d8dd36_insert (additive)
create trigger fus_label_76d8dd36_insert after insert on "order_lines" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"sales_line","key":"id","set":"\"fus_record_label_order_line_purchase_li_02ec6e44\"(m.\"sales_line\")","table":"order_line_purchase_links"}');

-- step create:trigger:order_lines.fus_label_76d8dd36_update (additive)
create trigger fus_label_76d8dd36_update after update of "product_name" on "order_lines" for each row when (old."product_name" is distinct from new."product_name") execute function store_label_follow('{"fk":"sales_line","key":"id","set":"\"fus_record_label_order_line_purchase_li_02ec6e44\"(m.\"sales_line\")","table":"order_line_purchase_links"}');

-- step create:index:order_line_purchase_links.order_line_purchase_links__gin__242392e1 (additive)
create index "order_line_purchase_links__gin__242392e1" on "order_line_purchase_links" using gin (fus_search);

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__e4ed8d07 (additive)
create index "order_line_purchase_links__ix__e4ed8d07" on "order_line_purchase_links" ("sales_line");

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__c323e145 (additive)
create index "order_line_purchase_links__ix__c323e145" on "order_line_purchase_links" ("purchase_order");

-- step create:index:kingdee_directories.kingdee_directories__ix__7703c55b (additive)
create index "kingdee_directories__ix__7703c55b" on "kingdee_directories" ("source");

-- step create:index:order_line_purchase_links.order_line_purchase_links__ix__e677b45f (additive)
create index "order_line_purchase_links__ix__e677b45f" on "order_line_purchase_links" ("purchase_order_line");

-- step create:engine:audit:kingdee_directories (additive)
drop trigger if exists fus_audit on "kingdee_directories";
create trigger fus_audit after insert or update or delete on "kingdee_directories" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:order_line_purchase_links (additive)
drop trigger if exists fus_audit on "order_line_purchase_links";
create trigger fus_audit after insert or update or delete on "order_line_purchase_links" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["sales_line","order_lines"]]','[["purchase_order","orders"],["purchase_order_line","order_lines"],["sales_line","order_lines"]]');
