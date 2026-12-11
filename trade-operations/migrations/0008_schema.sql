-- 0008_schema.sql: 15 step(s), from b116a3bcaeca734ce3874644623a171e218a34723a6794f438b5b78ddecdcbe5 to ad52d21d6925da983dbaa2f22efa82bd006983c23b4bc00db6820d5b140a9d37.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:function:fus_record_label_packagings_9be4e5ac (additive)
create or replace function "fus_record_label_packagings_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:packagings (additive)
create table "packagings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_packagings_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_packagings_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, ''))) stored,
	"source" text not null,
	constraint "packagings__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "packagings__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step replace:history:schema:order_lines (additive)
select fus_history_register('order_lines','{"audit":true,"check":{"unit_price_nonnegative":{"unit_price":{"gte":"0"}}},"fields":{"currency":{"kind":"currency"},"discount_pct":{"default":0,"kind":"decimal","max":100,"min":0,"scale":2},"floor_net":{"currency":"currency","kind":"money","optional":true,"scale":8},"floor_on":{"kind":"date","optional":true},"line_closed":{"kind":"bool","optional":true},"line_key":{"hidden":true,"kind":"text","optional":true},"net":{"currency":"currency","kind":"money"},"order":{"inverse":"lines","kind":"ref","owned":true,"to":"orders"},"packaging":{"kind":"ref","optional":true,"to":"packagings","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"product":{"kind":"ref","to":"products"},"product_code":{"kind":"text"},"product_name":{"kind":"text"},"product_spec":{"kind":"text","optional":true},"purchase_order_no":{"kind":"text","optional":true},"quantity":{"kind":"decimal","min":0,"scale":3},"shipped_quantity":{"kind":"decimal","optional":true,"scale":3},"source_entry_id":{"hidden":true,"kind":"text","optional":true},"tax":{"currency":"currency","kind":"money"},"tax_rate":{"kind":"decimal","max":100,"min":0,"scale":2},"total":{"currency":"currency","kind":"money"},"unit":{"kind":"text"},"unit_price":{"currency":"currency","kind":"money","scale":4}},"indexes":[{"on":["product"]}],"record_label":"record.order.number + '' · '' + record.product_name","search":{"text":["product","product_code"]},"unique":[{"fields":["order","line_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:order_lines.purchase_order_no (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "purchase_order_no" text;

-- step create:column:order_lines.packaging (additive)
-- operational risk: access-exclusive-lock
alter table "order_lines" add column "packaging" uuid;

-- step create:history:schema:packagings (additive)
select fus_history_register('packagings','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"external_code":{"kind":"text"},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:fk:order_lines.order_lines__fk__7f76d202 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "order_lines" c where c."packaging" is not null and not exists (select 1 from "packagings" p where p."id" = c."packaging")' into n;
	if n > 0 then raise exception 'order_lines__fk__7f76d202 refuses % existing row(s)', n; end if;
end $store$;
alter table "order_lines" add constraint "order_lines__fk__7f76d202" foreign key ("packaging") references "packagings" ("id") on delete restrict on update restrict;

-- step create:fk:packagings.packagings__fk__5ddafbd8 (additive)
alter table "packagings" add constraint "packagings__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','commercial_settings','commission_rules','commission_statements','contacts','credit_releases','credit_snapshots','document_templates','order_files','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_lines','source_purchase_orders','source_receivables','source_sales_lines','source_stock_commitments','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:order_lines (additive)
drop trigger if exists fus_audit on "order_lines";
create trigger fus_audit after insert or update or delete on "order_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["order","orders"]]','[["order","orders"],["packaging","packagings"],["product","products"]]');

-- step create:trigger:packagings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "packagings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:packagings.packagings__gin__242392e1 (additive)
create index "packagings__gin__242392e1" on "packagings" using gin (fus_search);

-- step create:index:order_lines.order_lines__ix__a8bdf93c (additive)
-- operational risk: writes-blocked, table-scan
create index "order_lines__ix__a8bdf93c" on "order_lines" ("packaging");

-- step create:index:packagings.packagings__ix__7703c55b (additive)
create index "packagings__ix__7703c55b" on "packagings" ("source");

-- step create:engine:audit:packagings (additive)
drop trigger if exists fus_audit on "packagings";
create trigger fus_audit after insert or update or delete on "packagings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');
