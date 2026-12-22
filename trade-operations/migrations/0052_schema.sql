-- 0052_schema.sql: 148 step(s), from 9aa6bd8f54005b4d931eb40a17ccba42542f21a65e3b1708c6b1686c45ae9f28 to 597775675afbefdd36ea7e672910e08cf9d8cc35ee7a0651eb798c1b698ed172.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step data:legacy_commission (destructive)
-- accept: data:legacy_commission
-- Statements and payouts from before commission runs: nothing writes them any more (staging 1 and 0 rows, production none).
delete from "commission_payouts";
delete from "commission_statements";

-- step drop:trigger:commission_payouts.store_row_rules (additive)
drop trigger if exists store_row_rules on "commission_payouts";

-- step drop:trigger:commission_payouts.store_search (additive)
drop trigger if exists store_search on "commission_payouts";

-- step drop:trigger:orders.fus_label_5cf10080_insert (additive)
drop trigger if exists fus_label_5cf10080_insert on "orders";

-- step drop:trigger:orders.fus_label_5cf10080_update (additive)
drop trigger if exists fus_label_5cf10080_update on "orders";

-- step drop:index:commission_payouts.commission_payouts__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_payouts__gin__242392e1";

-- step drop:index:commission_payouts.commission_payouts__ix__4d0bb674 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_payouts__ix__4d0bb674";

-- step drop:index:commission_payouts.commission_payouts__ix__1300944c (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_payouts__ix__1300944c";

-- step drop:index:commission_payouts.commission_payouts__ix__8e7d4d16 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_payouts__ix__8e7d4d16";

-- step drop:index:commission_statements.commission_statements__ix__d64fda64 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_statements__ix__d64fda64";

-- step replace:index:commission_statements.commission_statements__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "commission_statements__gin__242392e1";

-- step drop:fk:commission_payouts.commission_payouts__fk__b4f64f88 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__fk__b4f64f88";

-- step drop:fk:commission_payouts.commission_payouts__fk__e3e83cf2 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__fk__e3e83cf2";

-- step drop:fk:commission_payouts.commission_payouts__fk__ef680e0b (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__fk__ef680e0b";

-- step drop:fk:commission_statements.commission_statements__fk__d43c5c3d (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__fk__d43c5c3d";

-- step drop:constraint:commission_payouts.commission_payouts__ck__0a224f12 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__ck__0a224f12";

-- step drop:constraint:commission_payouts.commission_payouts__ck__5d935bc4 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__ck__5d935bc4";

-- step drop:constraint:commission_payouts.commission_payouts__uq__da073eb0 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__uq__da073eb0";

-- step drop:constraint:commission_payouts.commission_payouts__uq__9d4ac50b (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop constraint if exists "commission_payouts__uq__9d4ac50b";

-- step drop:constraint:commission_statements.commission_statements__ck__a2ccb494 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__ck__a2ccb494";

-- step drop:constraint:commission_statements.commission_statements__uq__268a00e8 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__uq__268a00e8";

-- step drop:constraint:commission_statements.commission_statements__ck__8a3a9260 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__ck__8a3a9260";

-- step drop:constraint:commission_statements.commission_statements__ck__568c0e59 (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__ck__568c0e59";

-- step drop:constraint:commission_statements.commission_statements__uq__38b6184b (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop constraint if exists "commission_statements__uq__38b6184b";

-- step drop:constraint:orders.orders__ck__88a3e5ab (additive)
-- operational risk: access-exclusive-lock
alter table "orders" drop constraint if exists "orders__ck__88a3e5ab";

-- step drop:notNull:commission_payouts.paid_at (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" alter column "paid_at" drop not null;

-- step drop:notNull:commission_statements.acknowledged_at (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "acknowledged_at" drop not null;

-- step drop:notNull:commission_statements.calculation_hash (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "calculation_hash" drop not null;

-- step drop:notNull:commission_statements.number (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "number" drop not null;

-- step drop:notNull:commission_statements.order_count (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "order_count" drop not null;

-- step drop:notNull:commission_statements.period (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "period" drop not null;

-- step drop:notNull:commission_statements.snapshot (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "snapshot" drop not null;

-- step drop:notNull:commission_payouts.order (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" alter column "order" drop not null;

-- step drop:notNull:commission_payouts.paid_by (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" alter column "paid_by" drop not null;

-- step drop:notNull:commission_payouts.statement (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" alter column "statement" drop not null;

-- step drop:notNull:commission_statements.acknowledged_by (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "acknowledged_by" drop not null;

-- step drop:column:commission_payouts.allocations (destructive)
-- accept: drop:column:commission_payouts.allocations
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "allocations" cascade;

-- step drop:column:commission_payouts.paid_at (destructive)
-- accept: drop:column:commission_payouts.paid_at
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "paid_at" cascade;

-- step drop:column:commission_payouts.sequence (destructive)
-- accept: drop:column:commission_payouts.sequence
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "sequence" cascade;

-- step drop:column:commission_payouts.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "fus_record_label" cascade;

-- step drop:column:commission_payouts.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists fus_search cascade;

-- step drop:column:commission_statements.acknowledged_at (destructive)
-- accept: drop:column:commission_statements.acknowledged_at
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "acknowledged_at" cascade;

-- step drop:column:commission_statements.calculation_hash (destructive)
-- accept: drop:column:commission_statements.calculation_hash
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "calculation_hash" cascade;

-- step drop:column:commission_statements.number (destructive)
-- accept: drop:column:commission_statements.number
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "number" cascade;

-- step drop:column:commission_statements.order_count (destructive)
-- accept: drop:column:commission_statements.order_count
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "order_count" cascade;

-- step drop:column:commission_statements.period (destructive)
-- accept: drop:column:commission_statements.period
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "period" cascade;

-- step drop:column:commission_statements.snapshot (destructive)
-- accept: drop:column:commission_statements.snapshot
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "snapshot" cascade;

-- step drop:column:orders.commission (destructive)
-- accept: drop:column:orders.commission
-- operational risk: access-exclusive-lock
alter table "orders" drop column if exists "commission" cascade;

-- step drop:column:commission_payouts.order (destructive)
-- accept: drop:column:commission_payouts.order
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "order" cascade;

-- step drop:column:commission_payouts.paid_by (destructive)
-- accept: drop:column:commission_payouts.paid_by
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "paid_by" cascade;

-- step drop:column:commission_payouts.statement (destructive)
-- accept: drop:column:commission_payouts.statement
-- operational risk: access-exclusive-lock
alter table "commission_payouts" drop column if exists "statement" cascade;

-- step drop:column:commission_statements.acknowledged_by (destructive)
-- accept: drop:column:commission_statements.acknowledged_by
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "acknowledged_by" cascade;

-- step replace:column:commission_statements.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists "fus_record_label" cascade;

-- step replace:column:commission_statements.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "commission_statements" drop column if exists fus_search cascade;

-- step drop:table:commission_payouts (destructive)
-- accept: drop:table:commission_payouts
-- operational risk: access-exclusive-lock
drop table if exists "commission_payouts" cascade;

-- step drop:function:fus_record_label_commission_payouts_96021ec0 (additive)
drop function if exists "fus_record_label_commission_payouts_96021ec0"(uuid) cascade;

-- step drop:function:commission_payouts.fus_record_label (additive)
drop function if exists "fus_record_label_commission_payouts_96021ec0_row"() cascade;

-- step drop:function:fus_record_label_commission_statements_dfa6c159 (additive)
drop function if exists "fus_record_label_commission_statements_dfa6c159"(text) cascade;

-- step create:function:fus_record_label_commission_closings_25e8dff4 (additive)
create or replace function "fus_record_label_commission_closings_25e8dff4"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['number']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('number', to_jsonb(x."number")) FROM "commission_runs" x WHERE x."id" = label_inputs."run") AS r0 FROM (SELECT $1 AS "run") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:commission_closings.fus_record_label (additive)
create or replace function "fus_record_label_commission_closings_25e8dff4_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_commission_closings_25e8dff4"(new."run"); return new; end $store_label$;

-- step create:function:fus_record_label_commission_runs_dfa6c159 (additive)
create or replace function "fus_record_label_commission_runs_dfa6c159"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['number']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('number', to_jsonb("number")) AS j FROM (SELECT $1 AS "number") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commission_overrides_88dc2205 (additive)
create or replace function "fus_record_label_commission_overrides_88dc2205"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reason']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reason', to_jsonb("reason")) AS j FROM (SELECT $1 AS "reason") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_commission_statements_c5de8eab (additive)
create or replace function "fus_record_label_commission_statements_c5de8eab"(text) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "sys_user" x WHERE x."id" = label_inputs."owner") AS r0 FROM (SELECT $1 AS "owner") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:commission_statements.fus_record_label (additive)
create or replace function "fus_record_label_commission_statements_c5de8eab_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_commission_statements_c5de8eab"(new."owner"); return new; end $store_label$;

-- step create:function:fus_record_label_commission_lines_adab4a93 (additive)
create or replace function "fus_record_label_commission_lines_adab4a93"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['reference']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('reference', to_jsonb("reference")) AS j FROM (SELECT $1 AS "reference") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:commission_closings (additive)
create table "commission_closings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"run" uuid not null,
	"fus_record_label" text,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored,
	constraint "commission_closings__uq__06828073" unique ("run") deferrable initially immediate
);

-- step create:table:commission_runs (additive)
create table "commission_runs" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"number" text not null,
	"kind" text default 'monthly'::text not null,
	"period" date not null,
	"status" text default 'preparing' not null,
	"prepared_at" timestamptz not null,
	"note" text,
	"fus_record_label" text generated always as ("fus_record_label_commission_runs_dfa6c159"("number")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_runs_dfa6c159"("number"), ''))) stored,
	"prepared_by" text,
	constraint "commission_runs__uq__268a00e8" unique nulls not distinct ("number") deferrable initially immediate,
	constraint "commission_runs__ck__4c60f824" check ("kind" in ('monthly', 'off_cycle')),
	constraint "commission_runs__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_runs__ck__d3f71c53" check ("status" in ('closed', 'draft', 'preparing')),
	constraint "commission_runs__ck__66972462" check (isfinite("prepared_at")),
	constraint "commission_runs__ex__c0f5847b" exclude using btree ("period" with =) where (coalesce("kind" = 'monthly'::text, false)) deferrable initially immediate
);

-- step create:table:commission_overrides (additive)
create table "commission_overrides" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"period" date not null,
	"currency" text not null,
	"amount" numeric not null,
	"reason" text not null,
	"fus_record_label" text generated always as ("fus_record_label_commission_overrides_88dc2205"("reason")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_overrides_88dc2205"("reason"), ''))) stored,
	"owner" text not null,
	"order" uuid,
	constraint "commission_overrides__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_overrides__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_overrides__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "commission_overrides__ck__8d1ccc53" check (("amount" is distinct from '0'::numeric))
);

-- step create:table:commission_lines (additive)
create table "commission_lines" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"status" text not null,
	"period" date not null,
	"subject" text not null,
	"reason" text,
	"reference" text not null,
	"invoiced_on" date,
	"product" text,
	"quantity" numeric,
	"unit" text,
	"currency" text not null,
	"floor_net" numeric,
	"spread" numeric,
	"basis_unit" text,
	"receipt" text,
	"received_on" date,
	"days_to_pay" int,
	"received" numeric,
	"paid_before" numeric,
	"amount" numeric,
	"fus_record_label" text generated always as ("fus_record_label_commission_lines_adab4a93"("reference")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_commission_lines_adab4a93"("reference"), ''))) stored,
	"statement" uuid not null,
	"order" uuid,
	constraint "commission_lines__ck__6f420a0d" check ("status" in ('earned', 'ineligible', 'unresolved', 'adjustment')),
	constraint "commission_lines__ck__8a3a9260" check (isfinite("period")),
	constraint "commission_lines__ck__8ae29b51" check ("reason" in ('paid_late', 'not_eligible', 'owner_unverified', 'rule_missing', 'floor_missing', 'unit_mismatch', 'expression_error', 'receipt_unmatched')),
	constraint "commission_lines__ck__515d6c19" check (isfinite("invoiced_on")),
	constraint "commission_lines__ck__fd9e3d00" check ("quantity" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("quantity", 3) = "quantity"),
	constraint "commission_lines__ck__7414a4a0" check ("currency" ~ '^[A-Z]{3}$'),
	constraint "commission_lines__ck__0136f038" check ("floor_net" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("floor_net", 8) = "floor_net"),
	constraint "commission_lines__ck__4d157826" check ("spread" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("spread", 8) = "spread"),
	constraint "commission_lines__ck__c88b8d10" check (isfinite("received_on")),
	constraint "commission_lines__ck__4427423f" check ("received" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("received", fus_minor_units("currency")) = "received"),
	constraint "commission_lines__ck__959327f4" check ("paid_before" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("paid_before", fus_minor_units("currency")) = "paid_before"),
	constraint "commission_lines__ck__b5e772de" check ("amount" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("amount", fus_minor_units("currency")) = "amount"),
	constraint "commission_lines__ck__4b735d5c" check ((("amount" is null and coalesce("status" = 'unresolved'::text, false)) or ("amount" is not null and "status" is distinct from 'unresolved'::text)))
);

-- step replace:column:commission_statements.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "fus_record_label" text;

-- step replace:column:commission_statements.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "commission_statements" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

-- step replace:history:schema:commission_statements (additive)
select fus_history_register('commission_statements','{"audit":true,"check":{"pays_or_carries":{"amount":{"gte":"0"},"carried_out":{"lte":"0"}}},"fields":{"adjustments":{"currency":"currency","default":"0","kind":"money"},"amount":{"currency":"currency","default":"0","kind":"money"},"carried_in":{"currency":"currency","default":"0","kind":"money"},"carried_out":{"currency":"currency","default":"0","kind":"money"},"currency":{"kind":"currency"},"earned":{"currency":"currency","default":"0","kind":"money"},"invoices":{"default":0,"kind":"int","min":0},"owner":{"kind":"ref","to":"sys_user"},"run":{"inverse":"statements","kind":"ref","owned":true,"to":"commission_runs"},"to_recover":{"currency":"currency","default":"0","kind":"money"},"unresolved":{"default":0,"kind":"int","min":0}},"indexes":[{"on":["owner","currency"]}],"record_label":"record.owner.name","unique":[{"fields":["run","owner","currency"],"name":"one_statement_a_run"}]}'::jsonb);

-- step replace:history:schema:orders (additive)
select fus_history_register('orders','{"audit":true,"computed":{"active":{"expr":{"and":[{"not":{"field":"archived"}},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]},{"ne":[{"coalesce":[{"json_text":[{"field":"kingdee"},"closed"]},"false"]},"true"]}]},"kind":"bool"},"kingdee_fid":{"expr":{"json_text":[{"field":"kingdee"},"fid"]},"kind":"text"},"unaudited":{"expr":{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"draft"]},"kind":"bool"},"voided":{"expr":{"or":[{"field":"archived"},{"eq":[{"coalesce":[{"json_text":[{"field":"kingdee"},"status"]},""]},"void"]}]},"kind":"bool"}},"fields":{"ai_remarks":{"kind":"text","optional":true},"archived":{"default":false,"kind":"bool"},"buyer_contact":{"kind":"ref","optional":true,"to":"contacts"},"contract_remarks":{"kind":"text","optional":true},"currency":{"kind":"currency"},"customer_po_no":{"kind":"text","max":100,"optional":true},"delivery_address":{"kind":"text","optional":true},"direction":{"kind":"enum","values":["sales","purchasing"]},"estimated_delivery_date":{"kind":"date","optional":true},"kingdee":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"closed":{"kind":"bool"},"employee_id":{"kind":"text","optional":true},"exchange_rate":{"kind":"text"},"fid":{"kind":"text"},"owner_verified":{"kind":"bool","optional":true},"reference":{"kind":"text"},"status":{"kind":"enum","values":["draft","issued","void"]},"version":{"kind":"text"}},"kind":"object"}},"ledger":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"line_count":{"kind":"count","of":"lines"},"linked":{"default":false,"kind":"bool"},"logistics_handler":{"kind":"ref","optional":true,"to":"sys_user","where":{"active":{"eq":true}}},"net":{"kind":"sum","of":"lines.net"},"number":{"kind":"seq","pattern":"TR-{yyyy}-{0000}"},"open_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"gt":"0"}}},"ordered_on":{"default":{"var":"today"},"kind":"date"},"owner":{"default":{"var":"actor.id"},"kind":"ref","to":"sys_user"},"owner_name":{"kind":"text","optional":true},"party":{"inverse":"orders","kind":"ref","to":"parties"},"party_name":{"kind":"text","optional":true},"payment_method":{"kind":"enum","optional":true,"values":["wire_transfer","acceptance_bill"]},"payment_terms":{"kind":"ref","optional":true,"to":"settlements","where":{"active":{"eq":true}}},"print_values":{"fields":{"key":{"kind":"text"},"value":{"kind":"text"}},"kind":"object","many":true,"optional":true},"source_order_key":{"hidden":true,"kind":"text","optional":true},"tax":{"kind":"sum","of":"lines.tax"},"tax_inclusive":{"default":false,"kind":"bool"},"total":{"kind":"sum","of":"lines.total"},"trade":{"default":{"kind":"domestic"},"kind":"json","shape":{"arms":{"domestic":{},"foreign":{"other_terms":{"kind":"text","optional":true},"place_of_delivery":{"kind":"text","optional":true},"place_of_loading":{"kind":"text","optional":true},"shipment":{"kind":"period","of":"date","optional":true},"shipping_mark":{"kind":"text","optional":true},"shipping_terms":{"kind":"enum","optional":true,"values":["exw","fca","fas","fob","cfr","cif","cpt","cip","dap","dpu","ddp"]}}},"by":"kind","kind":"union"}},"unreported_line_count":{"kind":"count","of":"lines","where":{"remaining_quantity":{"is_null":true}}},"warehouse":{"kind":"ref","optional":true,"to":"warehouses"},"write_target":{"hidden":true,"kind":"json","optional":true,"shape":{"fields":{"account":{"kind":"text"},"branch":{"kind":"text"}},"kind":"object"}}},"indexes":[{"on":["direction","linked","ordered_on"]},{"on":["party"]},{"on":["owner"]},{"on":["direction","active","linked"]},{"on":["ledger","kingdee_fid"]}],"record_label":"record.number","search":{"text":["number","party_name"]},"unique":[{"fields":["source_order_key"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step replace:history:schema:transactions (additive)
select fus_history_register('transactions','{"audit":true,"fields":{"currency":{"kind":"currency"},"due_on":{"kind":"date","optional":true},"employee":{"hidden":true,"kind":"text","optional":true},"erp_id":{"hidden":true,"kind":"text"},"issued_on":{"kind":"date","optional":true},"items":{"kind":"json","optional":true,"shape":{"fields":{"delivery":{"kind":"text","optional":true},"lot_number":{"kind":"text","optional":true},"net_amount":{"kind":"decimal","optional":true,"scale":8},"order_line_id":{"kind":"text"},"product_name":{"kind":"text"},"quantity":{"kind":"decimal","scale":3},"unit":{"kind":"text"}},"kind":"object","many":true}},"kind":{"kind":"enum","values":["invoice","delivery"]},"order":{"inverse":"transactions","kind":"ref","to":"orders"},"reference":{"kind":"text"},"source":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"kingdee"}}},"status":{"default":"issued","kind":"enum","values":["draft","issued","void"]},"total":{"currency":"currency","kind":"money","optional":true}},"indexes":[{"on":["order","kind","status"]},{"on":["kind","status","issued_on"]},{"on":["source","reference"]}],"record_label":"record.reference","search":{"text":["reference","kind"]},"unique":[{"fields":["source","erp_id"],"import_key":true,"name":"natural_key"}]}'::jsonb);

-- step create:column:commission_statements.invoices (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "invoices" int default '0'::int;

-- step create:column:commission_statements.earned (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "earned" numeric default '0'::numeric;

-- step create:column:commission_statements.adjustments (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "adjustments" numeric default '0'::numeric;

-- step create:column:commission_statements.carried_in (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "carried_in" numeric default '0'::numeric;

-- step create:column:commission_statements.carried_out (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "carried_out" numeric default '0'::numeric;

-- step create:column:commission_statements.to_recover (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "to_recover" numeric default '0'::numeric;

-- step create:column:commission_statements.unresolved (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "unresolved" int default '0'::int;

-- step create:column:transactions.employee (additive)
-- operational risk: access-exclusive-lock
alter table "transactions" add column "employee" text;

-- step create:column:commission_statements.run (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" add column "run" uuid;

-- step create:history:schema:commission_closings (additive)
select fus_history_register('commission_closings','{"audit":true,"fields":{"run":{"inverse":"closings","kind":"ref","to":"commission_runs"}},"record_label":"record.run.number","unique":[{"fields":["run"],"name":"closed_once"}]}'::jsonb);

-- step create:history:schema:commission_runs (additive)
select fus_history_register('commission_runs','{"audit":true,"fields":{"kind":{"default":"monthly","kind":"enum","values":["monthly","off_cycle"]},"note":{"kind":"text","optional":true},"number":{"kind":"seq","pattern":"CR-{yyyy}-{0000}"},"period":{"kind":"date","precision":"month"},"prepared_at":{"kind":"instant"},"prepared_by":{"kind":"ref","optional":true,"to":"sys_user"},"status":{"initial":"preparing","kind":"state","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}},"locks":{"closed_run":{"where":{"status":{"eq":"closed"}}}},"record_label":"record.number","unique":[{"fields":["period"],"name":"one_run_a_month","where":{"kind":{"eq":"monthly"}}}]}'::jsonb);

-- step create:history:schema:commission_overrides (additive)
select fus_history_register('commission_overrides','{"audit":true,"check":{"an_amount":{"amount":{"ne":"0"}}},"fields":{"amount":{"currency":"currency","kind":"money"},"currency":{"kind":"currency"},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"owner":{"kind":"ref","to":"sys_user"},"period":{"kind":"date","precision":"month"},"reason":{"kind":"text"}},"indexes":[{"on":["period"]}],"record_label":"record.reason"}'::jsonb);

-- step create:history:schema:commission_lines (additive)
select fus_history_register('commission_lines','{"audit":true,"check":{"unresolved_has_no_amount":{"or":[{"amount":{"is_null":true},"status":{"eq":"unresolved"}},{"amount":{"is_null":false},"status":{"ne":"unresolved"}}]}},"fields":{"amount":{"currency":"currency","kind":"money","optional":true},"basis_unit":{"kind":"text","optional":true},"currency":{"kind":"currency"},"days_to_pay":{"kind":"int","optional":true},"floor_net":{"kind":"decimal","optional":true,"scale":8},"invoiced_on":{"kind":"date","optional":true},"order":{"kind":"ref","on_delete":"set_null","optional":true,"to":"orders"},"paid_before":{"currency":"currency","kind":"money","optional":true},"period":{"kind":"date","precision":"month"},"product":{"kind":"text","optional":true},"quantity":{"kind":"decimal","optional":true,"scale":3},"reason":{"kind":"enum","optional":true,"values":["paid_late","not_eligible","owner_unverified","rule_missing","floor_missing","unit_mismatch","expression_error","receipt_unmatched"]},"receipt":{"kind":"text","optional":true},"received":{"currency":"currency","kind":"money","optional":true},"received_on":{"kind":"date","optional":true},"reference":{"kind":"text"},"spread":{"kind":"decimal","optional":true,"scale":8},"statement":{"inverse":"lines","kind":"ref","owned":true,"to":"commission_statements"},"status":{"kind":"enum","values":["earned","ineligible","unresolved","adjustment"]},"subject":{"hidden":true,"kind":"text"},"unit":{"kind":"text","optional":true}},"indexes":[{"on":["period","subject"]}],"record_label":"record.reference"}'::jsonb);

-- step create:backfill:commission_statements.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "commission_statements" m set "fus_record_label" = "fus_record_label_commission_statements_c5de8eab"(m."owner"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step create:default:commission_statements.amount (additive)
-- operational risk: access-exclusive-lock
alter table "commission_statements" alter column "amount" set default '0'::numeric;

-- step create:notNull:commission_statements.invoices (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "invoices" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.invoices refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "invoices" set not null;

-- step create:notNull:commission_statements.earned (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "earned" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.earned refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "earned" set not null;

-- step create:notNull:commission_statements.adjustments (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "adjustments" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.adjustments refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "adjustments" set not null;

-- step create:notNull:commission_statements.carried_in (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "carried_in" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.carried_in refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "carried_in" set not null;

-- step create:notNull:commission_statements.carried_out (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "carried_out" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.carried_out refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "carried_out" set not null;

-- step create:notNull:commission_statements.to_recover (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "to_recover" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.to_recover refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "to_recover" set not null;

-- step create:notNull:commission_statements.unresolved (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "unresolved" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.unresolved refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "unresolved" set not null;

-- step create:notNull:commission_statements.run (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where "run" is null' into n;
	if n > 0 then raise exception 'notNull:commission_statements.run refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" alter column "run" set not null;

-- step create:constraint:commission_statements.commission_statements__ck__728f89b9 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("invoices" >= 0) is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__728f89b9 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__728f89b9" check ("invoices" >= 0);

-- step create:constraint:commission_statements.commission_statements__ck__13714bca (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("earned" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("earned", fus_minor_units("currency")) = "earned") is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__13714bca refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__13714bca" check ("earned" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("earned", fus_minor_units("currency")) = "earned");

-- step create:constraint:commission_statements.commission_statements__ck__849337e4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("adjustments" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("adjustments", fus_minor_units("currency")) = "adjustments") is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__849337e4 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__849337e4" check ("adjustments" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("adjustments", fus_minor_units("currency")) = "adjustments");

-- step create:constraint:commission_statements.commission_statements__ck__bac2739c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("carried_in" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("carried_in", fus_minor_units("currency")) = "carried_in") is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__bac2739c refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__bac2739c" check ("carried_in" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("carried_in", fus_minor_units("currency")) = "carried_in");

-- step create:constraint:commission_statements.commission_statements__ck__02fa31ff (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("carried_out" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("carried_out", fus_minor_units("currency")) = "carried_out") is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__02fa31ff refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__02fa31ff" check ("carried_out" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("carried_out", fus_minor_units("currency")) = "carried_out");

-- step create:constraint:commission_statements.commission_statements__ck__9d1c483b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("to_recover" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("to_recover", fus_minor_units("currency")) = "to_recover") is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__9d1c483b refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__9d1c483b" check ("to_recover" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("to_recover", fus_minor_units("currency")) = "to_recover");

-- step create:constraint:commission_statements.commission_statements__ck__31b2c1fb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ("unresolved" >= 0) is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__31b2c1fb refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__31b2c1fb" check ("unresolved" >= 0);

-- step create:constraint:commission_statements.commission_statements__uq__df1de81f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "commission_statements" group by "run", "owner", "currency" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'commission_statements__uq__df1de81f refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__uq__df1de81f" unique nulls not distinct ("run", "owner", "currency") deferrable initially immediate;

-- step create:constraint:commission_statements.commission_statements__ck__f6b40cfa (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" where ((coalesce("amount" >= ''0''::numeric, false) and coalesce("carried_out" <= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'commission_statements__ck__f6b40cfa refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__ck__f6b40cfa" check ((coalesce("amount" >= '0'::numeric, false) and coalesce("carried_out" <= '0'::numeric, false)));

-- step create:fk:commission_closings.commission_closings__fk__d4d90bc8 (additive)
alter table "commission_closings" add constraint "commission_closings__fk__d4d90bc8" foreign key ("run") references "commission_runs" ("id") on delete restrict on update restrict;

-- step create:fk:commission_runs.commission_runs__fk__e5ca590b (additive)
alter table "commission_runs" add constraint "commission_runs__fk__e5ca590b" foreign key ("prepared_by") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:commission_overrides.commission_overrides__fk__6b4b5400 (additive)
alter table "commission_overrides" add constraint "commission_overrides__fk__6b4b5400" foreign key ("owner") references "sys_user" ("id") on delete restrict on update restrict;

-- step create:fk:commission_overrides.commission_overrides__fk__c7ead3b4 (additive)
alter table "commission_overrides" add constraint "commission_overrides__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step create:fk:commission_statements.commission_statements__fk__30fa02e3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "commission_statements" c where c."run" is not null and not exists (select 1 from "commission_runs" p where p."id" = c."run")' into n;
	if n > 0 then raise exception 'commission_statements__fk__30fa02e3 refuses % existing row(s)', n; end if;
end $store$;
alter table "commission_statements" add constraint "commission_statements__fk__30fa02e3" foreign key ("run") references "commission_runs" ("id") on delete cascade on update restrict;

-- step create:fk:commission_lines.commission_lines__fk__2662fe3f (additive)
alter table "commission_lines" add constraint "commission_lines__fk__2662fe3f" foreign key ("statement") references "commission_statements" ("id") on delete cascade on update restrict;

-- step create:fk:commission_lines.commission_lines__fk__c7ead3b4 (additive)
alter table "commission_lines" add constraint "commission_lines__fk__c7ead3b4" foreign key ("order") references "orders" ("id") on delete set null on update restrict;

-- step replace:index:commission_statements.commission_statements__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "commission_statements__gin__242392e1" on "commission_statements" using gin (fus_search);

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['account_entries','activities','approval_request','brand_logistics','check_alerts','commercial_settings','commission_closings','commission_lines','commission_overrides','commission_rules','commission_runs','commission_statements','contacts','credit_controls','credit_releases','credit_snapshots','document_templates','order_amendments','order_files','order_groups','order_lines','orders','packagings','parties','pricing_floors','products','settlements','source_lot_costs','source_payments','source_purchase_orders','source_stock_commitments','stock_balance_history','stock_snapshots','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','trade_lines','transactions','user_profiles','warehouses']::text[]));

-- step replace:engine:audit:commission_statements (additive)
drop trigger if exists fus_audit on "commission_statements";
create trigger fus_audit after insert or update or delete on "commission_statements" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["run","commission_runs"]]','[["owner","sys_user"],["run","commission_runs"]]');

-- step create:trigger:commission_closings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_closings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:commission_closings.store_search (additive)
create trigger store_search before insert or update of "run" on "commission_closings" for each row execute function "fus_record_label_commission_closings_25e8dff4_row"();

-- step create:trigger:commission_runs.fus_label_395086be_insert (additive)
create trigger fus_label_395086be_insert after insert on "commission_runs" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"run","key":"id","set":"\"fus_record_label_commission_closings_25e8dff4\"(m.\"run\")","table":"commission_closings"}');

-- step create:trigger:commission_runs.fus_label_395086be_update (additive)
create trigger fus_label_395086be_update after update of "number" on "commission_runs" for each row when (old."number" is distinct from new."number") execute function store_label_follow('{"fk":"run","key":"id","set":"\"fus_record_label_commission_closings_25e8dff4\"(m.\"run\")","table":"commission_closings"}');

-- step create:index:commission_closings.commission_closings__gin__242392e1 (additive)
create index "commission_closings__gin__242392e1" on "commission_closings" using gin (fus_search);

-- step create:trigger:commission_runs.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_runs" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:trigger:commission_runs.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "commission_runs" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"kind":["kind"],"note":["note"],"period":["period"],"prepared_at":["prepared_at"],"prepared_by":["prepared_by"],"status":["status"]},"key":["id"],"locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"parents":[],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:trigger:commission_runs.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "commission_runs" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"kind":["kind"],"note":["note"],"period":["period"],"prepared_at":["prepared_at"],"prepared_by":["prepared_by"],"status":["status"]},"key":["id"],"locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"parents":[],"states":{"status":{"initial":"preparing","states":{"closed":{"to":[]},"draft":{"to":["preparing","closed"]},"preparing":{"to":["draft"]}}}}}');

-- step create:index:commission_runs.commission_runs__gin__242392e1 (additive)
create index "commission_runs__gin__242392e1" on "commission_runs" using gin (fus_search);

-- step create:trigger:commission_overrides.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_overrides" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_overrides.commission_overrides__gin__242392e1 (additive)
create index "commission_overrides__gin__242392e1" on "commission_overrides" using gin (fus_search);

-- step create:index:commission_overrides.commission_overrides__ix__86756a06 (additive)
create index "commission_overrides__ix__86756a06" on "commission_overrides" ("period");

-- step create:trigger:commission_statements.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "commission_statements" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "commission_statements" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "commission_statements" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"adjustments":["adjustments"],"amount":["amount"],"carried_in":["carried_in"],"carried_out":["carried_out"],"currency":["currency"],"earned":["earned"],"invoices":["invoices"],"owner":["owner"],"run":["run"],"to_recover":["to_recover"],"unresolved":["unresolved"]},"key":["id"],"locks":[],"parents":[{"column":"run","key":"id","locks":[{"constraint":"commission_runs__lock__23d790e1","except":[],"name":"closed_run","sql":"(coalesce(t.\"status\" = ''closed''::text, false))"}],"relation":"statements","table":"commission_runs","type":"uuid"}],"states":{}}');

-- step create:trigger:commission_statements.store_search (additive)
create trigger store_search before insert or update of "owner" on "commission_statements" for each row execute function "fus_record_label_commission_statements_c5de8eab_row"();

-- step create:trigger:sys_user.fus_label_63099bdf_insert (additive)
create trigger fus_label_63099bdf_insert after insert on "sys_user" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"owner","key":"id","set":"\"fus_record_label_commission_statements_c5de8eab\"(m.\"owner\")","table":"commission_statements"}');

-- step create:trigger:sys_user.fus_label_63099bdf_update (additive)
create trigger fus_label_63099bdf_update after update of "name" on "sys_user" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"owner","key":"id","set":"\"fus_record_label_commission_statements_c5de8eab\"(m.\"owner\")","table":"commission_statements"}');

-- step create:index:commission_statements.commission_statements__ix__08205a4e (additive)
-- operational risk: writes-blocked, table-scan
create index "commission_statements__ix__08205a4e" on "commission_statements" ("owner", "currency");

-- step create:trigger:commission_lines.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "commission_lines" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:commission_lines.commission_lines__gin__242392e1 (additive)
create index "commission_lines__gin__242392e1" on "commission_lines" using gin (fus_search);

-- step create:index:commission_lines.commission_lines__ix__972e250e (additive)
create index "commission_lines__ix__972e250e" on "commission_lines" ("period", "subject");

-- step create:index:commission_closings.commission_closings__ix__c3388c74 (additive)
create index "commission_closings__ix__c3388c74" on "commission_closings" ("run");

-- step create:index:commission_runs.commission_runs__ix__f8634572 (additive)
create index "commission_runs__ix__f8634572" on "commission_runs" ("prepared_by");

-- step create:index:commission_overrides.commission_overrides__ix__eb10cfe3 (additive)
create index "commission_overrides__ix__eb10cfe3" on "commission_overrides" ("owner");

-- step create:index:commission_overrides.commission_overrides__ix__4d0bb674 (additive)
create index "commission_overrides__ix__4d0bb674" on "commission_overrides" ("order");

-- step create:index:commission_statements.commission_statements__ix__c3388c74 (additive)
-- operational risk: writes-blocked, table-scan
create index "commission_statements__ix__c3388c74" on "commission_statements" ("run");

-- step create:index:commission_lines.commission_lines__ix__8e7d4d16 (additive)
create index "commission_lines__ix__8e7d4d16" on "commission_lines" ("statement");

-- step create:index:commission_lines.commission_lines__ix__4d0bb674 (additive)
create index "commission_lines__ix__4d0bb674" on "commission_lines" ("order");

-- step create:engine:audit:commission_closings (additive)
drop trigger if exists fus_audit on "commission_closings";
create trigger fus_audit after insert or update or delete on "commission_closings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["run","commission_runs"]]');

-- step create:engine:audit:commission_runs (additive)
drop trigger if exists fus_audit on "commission_runs";
create trigger fus_audit after insert or update or delete on "commission_runs" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["prepared_by","sys_user"]]');

-- step create:engine:audit:commission_overrides (additive)
drop trigger if exists fus_audit on "commission_overrides";
create trigger fus_audit after insert or update or delete on "commission_overrides" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["order","orders"],["owner","sys_user"]]');

-- step create:engine:audit:commission_lines (additive)
drop trigger if exists fus_audit on "commission_lines";
create trigger fus_audit after insert or update or delete on "commission_lines" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["statement","commission_statements"]]','[["order","orders"],["statement","commission_statements"]]');
