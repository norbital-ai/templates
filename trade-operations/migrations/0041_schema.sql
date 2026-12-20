-- 0041_schema.sql: 127 step(s), from 6dde8e91bfa79a17b724dcbd9f6bbe27bfd97997961c131d179495163b1cc0cd to 15b078fb762b5f30596c7895920a8b19f530584d1883ae0270190d822676185b.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:trigger:source_purchase_lines.store_row_rules (additive)
drop trigger if exists store_row_rules on "source_purchase_lines";

-- step drop:index:source_purchase_lines.source_purchase_lines__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_purchase_lines__gin__242392e1";

-- step drop:index:source_purchase_lines.source_purchase_lines__ix__d2608477 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_purchase_lines__ix__d2608477";

-- step drop:index:source_purchase_lines.source_purchase_lines__ix__fbb5542f (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_purchase_lines__ix__fbb5542f";

-- step drop:index:source_purchase_lines.source_purchase_lines__ix__5c31a36e (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_purchase_lines__ix__5c31a36e";

-- step drop:trigger:source_sales_lines.store_row_rules (additive)
drop trigger if exists store_row_rules on "source_sales_lines";

-- step drop:index:source_sales_lines.source_sales_lines__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_sales_lines__gin__242392e1";

-- step drop:index:source_sales_lines.source_sales_lines__ix__b96cde56 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_sales_lines__ix__b96cde56";

-- step drop:index:source_sales_lines.source_sales_lines__ix__4d0bb674 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_sales_lines__ix__4d0bb674";

-- step drop:index:source_sales_lines.source_sales_lines__ix__03931c54 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_sales_lines__ix__03931c54";

-- step drop:index:source_purchase_lines.source_purchase_lines__ix__7703c55b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_purchase_lines__ix__7703c55b";

-- step drop:index:source_sales_lines.source_sales_lines__ix__7703c55b (additive)
-- operational risk: access-exclusive-lock
drop index if exists "source_sales_lines__ix__7703c55b";

-- step drop:fk:source_purchase_lines.source_purchase_lines__fk__5ddafbd8 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__fk__5ddafbd8";

-- step drop:fk:source_sales_lines.source_sales_lines__fk__b4f64f88 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__fk__b4f64f88";

-- step drop:fk:source_sales_lines.source_sales_lines__fk__5ddafbd8 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__fk__5ddafbd8";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__78f18773 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__78f18773";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__0cbab224 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__0cbab224";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__7414a4a0";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__89cacadd (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__89cacadd";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__50ca80a5 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__50ca80a5";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__08e2eb53 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__08e2eb53";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__09a1b7aa (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__09a1b7aa";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__fd9e3d00 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__fd9e3d00";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__dcfa7025 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__dcfa7025";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__5a2555b3 (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__5a2555b3";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__uq__9a96c6fb (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__uq__9a96c6fb";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__dfe9e8ca (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__dfe9e8ca";

-- step drop:constraint:source_purchase_lines.source_purchase_lines__ck__05bc5bca (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop constraint if exists "source_purchase_lines__ck__05bc5bca";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__eaa6886d (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__eaa6886d";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__edfa9d99 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__edfa9d99";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__0cbab224 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__0cbab224";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__7414a4a0 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__7414a4a0";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__dbb35c28 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__dbb35c28";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__50ca80a5 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__50ca80a5";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__fd9e3d00 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__fd9e3d00";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__7c880442 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__7c880442";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__dcfa7025 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__dcfa7025";

-- step drop:constraint:source_sales_lines.source_sales_lines__ck__5a2555b3 (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__ck__5a2555b3";

-- step drop:constraint:source_sales_lines.source_sales_lines__uq__9a96c6fb (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop constraint if exists "source_sales_lines__uq__9a96c6fb";

-- step drop:notNull:source_purchase_lines.active (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "active" drop not null;

-- step drop:notNull:source_purchase_lines.business_on (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "business_on" drop not null;

-- step drop:notNull:source_purchase_lines.currency (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "currency" drop not null;

-- step drop:notNull:source_purchase_lines.external_code (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "external_code" drop not null;

-- step drop:notNull:source_purchase_lines.kind (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "kind" drop not null;

-- step drop:notNull:source_purchase_lines.product_code (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "product_code" drop not null;

-- step drop:notNull:source_purchase_lines.quantity (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "quantity" drop not null;

-- step drop:notNull:source_purchase_lines.reference (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "reference" drop not null;

-- step drop:notNull:source_purchase_lines.source_updated_at (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "source_updated_at" drop not null;

-- step drop:notNull:source_purchase_lines.unit (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "unit" drop not null;

-- step drop:notNull:source_purchase_lines.source (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "source" drop not null;

-- step drop:notNull:source_sales_lines.active (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "active" drop not null;

-- step drop:notNull:source_sales_lines.business_on (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "business_on" drop not null;

-- step drop:notNull:source_sales_lines.currency (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "currency" drop not null;

-- step drop:notNull:source_sales_lines.external_code (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "external_code" drop not null;

-- step drop:notNull:source_sales_lines.kind (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "kind" drop not null;

-- step drop:notNull:source_sales_lines.quantity (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "quantity" drop not null;

-- step drop:notNull:source_sales_lines.reference (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "reference" drop not null;

-- step drop:notNull:source_sales_lines.source_updated_at (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "source_updated_at" drop not null;

-- step drop:notNull:source_sales_lines.unit (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "unit" drop not null;

-- step drop:notNull:source_sales_lines.source (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "source" drop not null;

-- step drop:default:source_purchase_lines.active (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" alter column "active" drop default;

-- step drop:default:source_sales_lines.active (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" alter column "active" drop default;

-- step drop:column:source_purchase_lines.active (destructive)
-- accept: drop:column:source_purchase_lines.active
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "active" cascade;

-- step drop:column:source_purchase_lines.billed_amount (destructive)
-- accept: drop:column:source_purchase_lines.billed_amount
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "billed_amount" cascade;

-- step drop:column:source_purchase_lines.business_on (destructive)
-- accept: drop:column:source_purchase_lines.business_on
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "business_on" cascade;

-- step drop:column:source_purchase_lines.currency (destructive)
-- accept: drop:column:source_purchase_lines.currency
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "currency" cascade;

-- step drop:column:source_purchase_lines.external_code (destructive)
-- accept: drop:column:source_purchase_lines.external_code
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "external_code" cascade;

-- step drop:column:source_purchase_lines.kind (destructive)
-- accept: drop:column:source_purchase_lines.kind
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "kind" cascade;

-- step drop:column:source_purchase_lines.lot_number (destructive)
-- accept: drop:column:source_purchase_lines.lot_number
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "lot_number" cascade;

-- step drop:column:source_purchase_lines.net_amount (destructive)
-- accept: drop:column:source_purchase_lines.net_amount
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "net_amount" cascade;

-- step drop:column:source_purchase_lines.open_amount (destructive)
-- accept: drop:column:source_purchase_lines.open_amount
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "open_amount" cascade;

-- step drop:column:source_purchase_lines.order_reference (destructive)
-- accept: drop:column:source_purchase_lines.order_reference
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "order_reference" cascade;

-- step drop:column:source_purchase_lines.paid_on (destructive)
-- accept: drop:column:source_purchase_lines.paid_on
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "paid_on" cascade;

-- step drop:column:source_purchase_lines.product_code (destructive)
-- accept: drop:column:source_purchase_lines.product_code
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "product_code" cascade;

-- step drop:column:source_purchase_lines.product_name (destructive)
-- accept: drop:column:source_purchase_lines.product_name
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "product_name" cascade;

-- step drop:column:source_purchase_lines.quantity (destructive)
-- accept: drop:column:source_purchase_lines.quantity
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "quantity" cascade;

-- step drop:column:source_purchase_lines.reference (destructive)
-- accept: drop:column:source_purchase_lines.reference
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "reference" cascade;

-- step drop:column:source_purchase_lines.source_updated_at (destructive)
-- accept: drop:column:source_purchase_lines.source_updated_at
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "source_updated_at" cascade;

-- step drop:column:source_purchase_lines.supplier_code (destructive)
-- accept: drop:column:source_purchase_lines.supplier_code
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "supplier_code" cascade;

-- step drop:column:source_purchase_lines.supplier_name (destructive)
-- accept: drop:column:source_purchase_lines.supplier_name
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "supplier_name" cascade;

-- step drop:column:source_purchase_lines.tax_amount (destructive)
-- accept: drop:column:source_purchase_lines.tax_amount
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "tax_amount" cascade;

-- step drop:column:source_purchase_lines.unit (destructive)
-- accept: drop:column:source_purchase_lines.unit
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "unit" cascade;

-- step drop:column:source_purchase_lines.upstream (destructive)
-- accept: drop:column:source_purchase_lines.upstream
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "upstream" cascade;

-- step drop:column:source_purchase_lines.warehouse_code (destructive)
-- accept: drop:column:source_purchase_lines.warehouse_code
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "warehouse_code" cascade;

-- step drop:column:source_purchase_lines.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "fus_record_label" cascade;

-- step drop:column:source_purchase_lines.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists fus_search cascade;

-- step drop:column:source_sales_lines.active (destructive)
-- accept: drop:column:source_sales_lines.active
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "active" cascade;

-- step drop:column:source_sales_lines.booked_cost (destructive)
-- accept: drop:column:source_sales_lines.booked_cost
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "booked_cost" cascade;

-- step drop:column:source_sales_lines.booked_cost_currency (destructive)
-- accept: drop:column:source_sales_lines.booked_cost_currency
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "booked_cost_currency" cascade;

-- step drop:column:source_sales_lines.business_on (destructive)
-- accept: drop:column:source_sales_lines.business_on
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "business_on" cascade;

-- step drop:column:source_sales_lines.currency (destructive)
-- accept: drop:column:source_sales_lines.currency
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "currency" cascade;

-- step drop:column:source_sales_lines.external_code (destructive)
-- accept: drop:column:source_sales_lines.external_code
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "external_code" cascade;

-- step drop:column:source_sales_lines.kind (destructive)
-- accept: drop:column:source_sales_lines.kind
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "kind" cascade;

-- step drop:column:source_sales_lines.lot_number (destructive)
-- accept: drop:column:source_sales_lines.lot_number
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "lot_number" cascade;

-- step drop:column:source_sales_lines.net_amount (destructive)
-- accept: drop:column:source_sales_lines.net_amount
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "net_amount" cascade;

-- step drop:column:source_sales_lines.order_line (destructive)
-- accept: drop:column:source_sales_lines.order_line
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "order_line" cascade;

-- step drop:column:source_sales_lines.quantity (destructive)
-- accept: drop:column:source_sales_lines.quantity
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "quantity" cascade;

-- step drop:column:source_sales_lines.reference (destructive)
-- accept: drop:column:source_sales_lines.reference
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "reference" cascade;

-- step drop:column:source_sales_lines.source_dimensions (destructive)
-- accept: drop:column:source_sales_lines.source_dimensions
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "source_dimensions" cascade;

-- step drop:column:source_sales_lines.source_updated_at (destructive)
-- accept: drop:column:source_sales_lines.source_updated_at
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "source_updated_at" cascade;

-- step drop:column:source_sales_lines.tax_amount (destructive)
-- accept: drop:column:source_sales_lines.tax_amount
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "tax_amount" cascade;

-- step drop:column:source_sales_lines.unit (destructive)
-- accept: drop:column:source_sales_lines.unit
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "unit" cascade;

-- step drop:column:source_sales_lines.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "fus_record_label" cascade;

-- step drop:column:source_sales_lines.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists fus_search cascade;

-- step drop:column:source_purchase_lines.source (destructive)
-- accept: drop:column:source_purchase_lines.source
-- operational risk: access-exclusive-lock
alter table "source_purchase_lines" drop column if exists "source" cascade;

-- step drop:column:source_sales_lines.order (destructive)
-- accept: drop:column:source_sales_lines.order
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "order" cascade;

-- step drop:column:source_sales_lines.source (destructive)
-- accept: drop:column:source_sales_lines.source
-- operational risk: access-exclusive-lock
alter table "source_sales_lines" drop column if exists "source" cascade;

-- step drop:table:source_purchase_lines (destructive)
-- accept: drop:table:source_purchase_lines
-- operational risk: access-exclusive-lock
drop table if exists "source_purchase_lines" cascade;

-- step drop:table:source_sales_lines (destructive)
-- accept: drop:table:source_sales_lines
-- operational risk: access-exclusive-lock
drop table if exists "source_sales_lines" cascade;

-- step drop:function:fus_record_label_source_purchase_lines_adab4a93 (additive)
drop function if exists "fus_record_label_source_purchase_lines_adab4a93"(text) cascade;

-- step drop:function:fus_record_label_source_sales_lines_adab4a93 (additive)
drop function if exists "fus_record_label_source_sales_lines_adab4a93"(text) cascade;

-- step create:function:fus_record_label_trade_lines_adab4a93 (additive)
create or replace function "fus_record_label_trade_lines_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:trade_lines (additive)
create table "trade_lines" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"external_code" text not null,
	"direction" text not null,
	"kind" text not null,
	"reference" text not null,
	"dated_on" date not null,
	"order_line" text,
	"lot_number" text,
	"unit" text not null,
	"quantity" numeric not null,
	"currency" text not null,
	"net" numeric,
	"tax" numeric,
	"cost_currency" text,
	"cost" numeric,
	"margin" numeric,
	"fus_record_label" text generated always as ("fus_record_label_trade_lines_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_trade_lines_adab4a93"("reference"), '') || ' ' || coalesce("reference"::text, '') || ' ' || coalesce("lot_number"::text, ''))) stored,
	"source" text not null,
	"order" uuid,
	"party" uuid,
	"product" uuid,
	constraint "trade_lines__ck__107d7293" check ("direction" in ('sales', 'purchasing')),
	constraint "trade_lines__ck__adc62177" check ("kind" in ('delivery', 'invoice')),
	constraint "trade_lines__ck__0e70e78c" check (isfinite("dated_on")),
	constraint "trade_lines__ck__fd9e3d00" check ("quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("quantity", 3) = "quantity"),
	constraint "trade_lines__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "trade_lines__ck__4555d747" check ("net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("net", fus_minor_units("currency")) = "net"),
	constraint "trade_lines__ck__dacd0b8f" check ("tax" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tax", fus_minor_units("currency")) = "tax"),
	constraint "trade_lines__ck__3f70d4c1" check ("cost_currency" ~ '^[A-Z]{3}$'),
	constraint "trade_lines__ck__37b6476b" check ("cost" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("cost", fus_minor_units("cost_currency")) = "cost"),
	constraint "trade_lines__ck__06cb2e2d" check ("margin" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("margin", fus_minor_units("cost_currency")) = "margin"),
	constraint "trade_lines__uq__9a96c6fb" unique nulls not distinct ("source", "external_code")
);

-- step create:history:schema:trade_lines (additive)
select fus_history_register('trade_lines','{"audit":true,"fields":{"cost":{"currency":"cost_currency","kind":"money","optional":true},"cost_currency":{"kind":"currency","optional":true},"currency":{"kind":"currency"},"dated_on":{"kind":"date"},"direction":{"kind":"enum","values":["sales","purchasing"]},"external_code":{"hidden":true,"kind":"text"},"kind":{"kind":"enum","values":["delivery","invoice"]},"lot_number":{"kind":"text","optional":true},"margin":{"currency":"cost_currency","kind":"money","optional":true},"net":{"currency":"currency","kind":"money","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"order_line":{"hidden":true,"kind":"text","optional":true},"party":{"kind":"ref","optional":true,"to":"parties"},"product":{"kind":"ref","optional":true,"to":"products"},"quantity":{"kind":"decimal","scale":3},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"tax":{"currency":"currency","kind":"money","optional":true},"unit":{"kind":"text"}},"indexes":[{"on":["direction","kind","dated_on"]},{"on":["order"]}],"record_label":"record.reference","search":{"text":["reference","lot_number"]},"unique":[{"fields":["source","external_code"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:fk:trade_lines.trade_lines__fk__5ddafbd8 (additive)
alter table "trade_lines" add constraint "trade_lines__fk__5ddafbd8" foreign key ("source") references "sys_integration" ("id") on delete restrict on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__c7ead3b4 (additive)
alter table "trade_lines" add constraint "trade_lines__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__33fd37de (additive)
alter table "trade_lines" add constraint "trade_lines__fk__33fd37de" foreign key ("party") references "parties" ("id") on delete restrict on update restrict;

-- step create:fk:trade_lines.trade_lines__fk__add6e10f (additive)
alter table "trade_lines" add constraint "trade_lines__fk__add6e10f" foreign key ("product") references "products" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_payouts','commission_rules','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payables','source_payments','source_purchase_orders','source_receivables','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step create:trigger:trade_lines.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "trade_lines" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:trade_lines.trade_lines__gin__242392e1 (additive)
create index "trade_lines__gin__242392e1" on "trade_lines" using gin (fus_search);

-- step create:index:trade_lines.trade_lines__ix__9f3e5b5d (additive)
create index "trade_lines__ix__9f3e5b5d" on "trade_lines" ("direction", "kind", "dated_on");

-- step create:index:trade_lines.trade_lines__ix__4d0bb674 (additive)
create index "trade_lines__ix__4d0bb674" on "trade_lines" ("order");

-- step create:index:trade_lines.trade_lines__ix__7703c55b (additive)
create index "trade_lines__ix__7703c55b" on "trade_lines" ("source");

-- step create:index:trade_lines.trade_lines__ix__0152d43f (additive)
create index "trade_lines__ix__0152d43f" on "trade_lines" ("party");

-- step create:index:trade_lines.trade_lines__ix__5eccff31 (additive)
create index "trade_lines__ix__5eccff31" on "trade_lines" ("product");

-- step create:engine:audit:trade_lines (additive)
drop trigger if exists fus_audit on "trade_lines";
create trigger fus_audit after insert or update or delete on "trade_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["party","parties"],["product","products"],["source","sys_integration"]]');
