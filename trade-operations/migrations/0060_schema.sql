-- 0060_schema.sql: 45 step(s), from 0c6673b49aafcd919497f2a9e7bf81f6b5db66483424a3d087d2dec36db255d2 to 07f39b62397eb3e844073b6aff9f714bdc7b450e081bf281e70c42d0eee97cbd.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:brand_logistics.store_row_rules (additive)
drop trigger if exists store_row_rules on "brand_logistics";

-- step drop:index:brand_logistics.brand_logistics__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "brand_logistics__gin__242392e1";

-- step drop:index:brand_logistics.brand_logistics__ix__6f2f6ce2 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "brand_logistics__ix__6f2f6ce2";

-- step replace:trigger:products.store_row_rules (additive)
drop trigger if exists store_row_rules on "products";

-- step drop:fk:brand_logistics.brand_logistics__fk__20de0683 (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop constraint if exists "brand_logistics__fk__20de0683";

-- step drop:constraint:brand_logistics.brand_logistics__uq__bba0978b (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop constraint if exists "brand_logistics__uq__bba0978b";

-- step drop:notNull:brand_logistics.brand (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" alter column "brand" drop not null;

-- step drop:notNull:brand_logistics.logistics_handler (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" alter column "logistics_handler" drop not null;

-- step drop:column:brand_logistics.brand (destructive)
-- accept: drop:column:brand_logistics.brand
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop column if exists "brand" cascade;

-- step drop:column:brand_logistics.notes (destructive)
-- accept: drop:column:brand_logistics.notes
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop column if exists "notes" cascade;

-- step drop:column:brand_logistics.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop column if exists "fus_record_label" cascade;

-- step drop:column:brand_logistics.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop column if exists fus_search cascade;

-- step drop:column:brand_logistics.logistics_handler (destructive)
-- accept: drop:column:brand_logistics.logistics_handler
-- operational risk: access-exclusive-lock
alter table "brand_logistics" drop column if exists "logistics_handler" cascade;

-- the brand's name each product held as text stays under another name until the products name their brand below
alter table "products" rename column "brand" to "brand_name";

-- step drop:table:brand_logistics (destructive)
-- accept: drop:table:brand_logistics
-- operational risk: access-exclusive-lock
drop table if exists "brand_logistics" cascade;

-- step drop:function:fus_record_label_brand_logistics_216e2c79 (additive)
drop function if exists "fus_record_label_brand_logistics_216e2c79"(text) cascade;

-- step create:function:fus_record_label_brands_9be4e5ac (additive)
create or replace function "fus_record_label_brands_9be4e5ac"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['name']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('name', to_jsonb("name")) AS j FROM (SELECT $1 AS "name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_brand_assignments_81c34d54 (additive)
create or replace function "fus_record_label_brand_assignments_81c34d54"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "brands" x WHERE x."id" = label_inputs."brand") AS r0 FROM (SELECT $1 AS "brand") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:brand_assignments.fus_record_label (additive)
create or replace function "fus_record_label_brand_assignments_81c34d54_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_brand_assignments_81c34d54"(new."brand"); return new; end $store_label$;

-- step create:table:brands (additive)
create table "brands" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"source_number" text not null,
	"name" text not null,
	"active" boolean default true not null,
	"source_updated_at" timestamptz not null,
	"fus_record_label" text generated always as ("fus_record_label_brands_9be4e5ac"("name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_brands_9be4e5ac"("name"), '') || ' ' || coalesce("name"::text, '') || ' ' || coalesce("source_number"::text, ''))) stored,
	"source" text not null,
	constraint "brands__ck__dcfa7025" check (isfinite("source_updated_at")),
	constraint "brands__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:table:brand_assignments (additive)
create table "brand_assignments" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"brand" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	"profile" uuid not null,
	constraint "brand_assignments__uq__1d25fcc3" unique nulls not distinct ("profile", "brand") deferrable initially immediate
);

-- step replace:column:products.brand (destructive)
-- accept: replace:column:products.brand
-- operational risk: access-exclusive-lock
alter table "products" add column "brand" uuid;

-- step replace:history:schema:products (additive)
select fus_history_register('products','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"brand":{"inverse":"products","kind":"ref","optional":true,"to":"brands"},"brand_en":{"kind":"text","optional":true},"category":{"kind":"text","optional":true},"external_code":{"kind":"text"},"name":{"kind":"text"},"producing_area":{"kind":"text","optional":true},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text","optional":true},"source_updated_at":{"kind":"instant"},"spec":{"kind":"text","optional":true},"tax_rate":{"kind":"decimal","max":100,"min":0,"optional":true,"scale":2},"unit":{"kind":"text","optional":true}},"record_label":"record.name","search":{"text":["name","external_code","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:history:schema:brands (additive)
select fus_history_register('brands','{"audit":true,"fields":{"active":{"default":true,"kind":"bool"},"external_code":{"kind":"text"},"name":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"source_number":{"kind":"text"},"source_updated_at":{"kind":"instant"}},"record_label":"record.name","search":{"text":["name","source_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"source_code"}]}'::jsonb);

-- step create:history:schema:brand_assignments (additive)
select fus_history_register('brand_assignments','{"audit":true,"fields":{"brand":{"inverse":"people","kind":"ref","to":"brands"},"profile":{"inverse":"brands","kind":"ref","owned":true,"to":"user_profiles"}},"record_label":"record.brand.name","unique":[{"fields":["profile","brand"],"name":"once"}]}'::jsonb);

-- step create:fk:brands.brands__fk__5ddafbd8 (additive)
alter table "brands" add constraint "brands__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:products.products__fk__ab86e010 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "products" c where c."brand" is not null and not exists (select 1 from "brands" p where p."id" = c."brand")' into n;
	if n > 0 then raise exception 'products__fk__ab86e010 refuses % existing row(s)', n; end if;
end $store$;
alter table "products" add constraint "products__fk__ab86e010" foreign key ("brand") references "brands" ("id") on delete restrict on update restrict;

-- step create:fk:brand_assignments.brand_assignments__fk__1199c9b0 (additive)
alter table "brand_assignments" add constraint "brand_assignments__fk__1199c9b0" foreign key ("profile") references "user_profiles" ("id") on delete cascade on update restrict;

-- step create:fk:brand_assignments.brand_assignments__fk__ab86e010 (additive)
alter table "brand_assignments" add constraint "brand_assignments__fk__ab86e010" foreign key ("brand") references "brands" ("id") on delete restrict on update restrict;

-- step replace:trigger:products.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "products" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_assignments','brands','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_changes','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','selling_limits','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:products (additive)
drop trigger if exists fus_audit on "products";
create trigger fus_audit after insert or update or delete on "products" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["brand","brands"],["source","sys_integration"]]');

-- step create:trigger:brands.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "brands" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:brands.brands__gin__242392e1 (additive)
create index "brands__gin__242392e1" on "brands" using gin (fus_search);

-- step create:trigger:brand_assignments.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "brand_assignments" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:brand_assignments.store_search (additive)
create trigger store_search before insert or update of "brand" on "brand_assignments" for each row execute function "fus_record_label_brand_assignments_81c34d54_row"();

-- step create:trigger:brands.fus_label_b1ab9aef_insert (additive)
create trigger fus_label_b1ab9aef_insert after insert on "brands" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"brand","key":"id","set":"\"fus_record_label_brand_assignments_81c34d54\"(m.\"brand\")","table":"brand_assignments"}');

-- step create:trigger:brands.fus_label_b1ab9aef_update (additive)
create trigger fus_label_b1ab9aef_update after update of "name" on "brands" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"brand","key":"id","set":"\"fus_record_label_brand_assignments_81c34d54\"(m.\"brand\")","table":"brand_assignments"}');

-- step create:index:brand_assignments.brand_assignments__gin__242392e1 (additive)
create index "brand_assignments__gin__242392e1" on "brand_assignments" using gin (fus_search);

-- step create:index:brands.brands__ix__7703c55b (additive)
create index "brands__ix__7703c55b" on "brands" ("source");

-- step create:index:products.products__ix__11900a50 (additive)
-- operational risk: writes-blocked, table-scan
create index "products__ix__11900a50" on "products" ("brand");

-- step create:index:brand_assignments.brand_assignments__ix__e7b09326 (additive)
create index "brand_assignments__ix__e7b09326" on "brand_assignments" ("profile");

-- step create:index:brand_assignments.brand_assignments__ix__11900a50 (additive)
create index "brand_assignments__ix__11900a50" on "brand_assignments" ("brand");

-- step create:engine:audit:brands (additive)
drop trigger if exists fus_audit on "brands";
create trigger fus_audit after insert or update or delete on "brands" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["source","sys_integration"]]');

-- step create:engine:audit:brand_assignments (additive)
drop trigger if exists fus_audit on "brand_assignments";
create trigger fus_audit after insert or update or delete on "brand_assignments" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["profile","user_profiles"]]','[["brand","brands"],["profile","user_profiles"]]');

-- backfill: a connected Kingdee lists its brands and products again at the next pull. Where it is not connected nothing
-- would, so each brand a product named becomes one of that name; the first listing after connecting retires it.
insert into "brands" ("id", "external_code", "source_number", "name", "active", "source_updated_at", "source")
select gen_random_uuid(), 'name-' || md5(p."brand_name"), '', p."brand_name", true, max(p."source_updated_at"), p."source"
from "products" p join "sys_integration" i on i."id" = p."source" and not i."active"
where nullif(btrim(p."brand_name"), '') is not null
group by p."source", p."brand_name";
update "products" p set "brand" = b."id" from "brands" b
where b."source" = p."source" and b."external_code" = 'name-' || md5(p."brand_name");

-- step replace:column:products.brand (destructive)
-- accept: replace:column:products.brand
-- operational risk: access-exclusive-lock
alter table "products" drop column "brand_name" cascade;
