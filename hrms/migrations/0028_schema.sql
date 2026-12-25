-- 0028_schema.sql: 98 step(s), from b60262ab18e09d0ff5dc8374aa8e71706c5df77335b4f2996bb788a037561325 to c1359122441ce042b4113d9fade68ab49eccb0148c7f9e665c7ab73836e65b44.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:adhoc_catalog_entry.adhoc_catalog_entry__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "adhoc_catalog_entry__ix__26554388";

-- step drop:index:claim_catalog_entry.claim_catalog_entry__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "claim_catalog_entry__ix__26554388";

-- step drop:index:leave_catalog_entry.leave_catalog_entry__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "leave_catalog_entry__ix__26554388";

-- step drop:index:loan_catalog_entry.loan_catalog_entry__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "loan_catalog_entry__ix__26554388";

-- step drop:index:loan_catalog_entry_repayment.loan_catalog_entry_repayment__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "loan_catalog_entry_repayment__ix__26554388";

-- step drop:index:payslip.payslip__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "payslip__ix__26554388";

-- step drop:index:workplace_case_catalog_entry.workplace_case_catalog_entry__ix__26554388 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "workplace_case_catalog_entry__ix__26554388";

-- step replace:trigger:claim_catalog_entry.store_search (additive)
drop trigger if exists store_search on "claim_catalog_entry";

-- step replace:trigger:employment.fus_label_d6a5fd96_insert (additive)
drop trigger if exists fus_label_d6a5fd96_insert on "employment";

-- step replace:trigger:employment.fus_label_d6a5fd96_update (additive)
drop trigger if exists fus_label_d6a5fd96_update on "employment";

-- step replace:index:tax_certificate.tax_certificate__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "tax_certificate__gin__242392e1";

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
drop trigger if exists store_statement_rules_insert on "payslip";

-- step replace:trigger:payslip.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payslip";

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payslip";

-- step replace:trigger:payslip.store_search (additive)
drop trigger if exists store_search on "payslip";

-- step replace:trigger:employee_profile.fus_label_e11aae72_insert (additive)
drop trigger if exists fus_label_e11aae72_insert on "employee_profile";

-- step replace:trigger:employee_profile.fus_label_e11aae72_update (additive)
drop trigger if exists fus_label_e11aae72_update on "employee_profile";

-- step drop:fk:adhoc_catalog_entry.adhoc_catalog_entry__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "adhoc_catalog_entry" drop constraint if exists "adhoc_catalog_entry__fk__70277288";

-- step drop:fk:claim_catalog_entry.claim_catalog_entry__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" drop constraint if exists "claim_catalog_entry__fk__70277288";

-- step drop:fk:leave_catalog_entry.leave_catalog_entry__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "leave_catalog_entry" drop constraint if exists "leave_catalog_entry__fk__70277288";

-- step drop:fk:loan_catalog_entry.loan_catalog_entry__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" drop constraint if exists "loan_catalog_entry__fk__70277288";

-- step drop:fk:loan_catalog_entry_repayment.loan_catalog_entry_repayment__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry_repayment" drop constraint if exists "loan_catalog_entry_repayment__fk__70277288";

-- step drop:fk:payslip.payslip__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" drop constraint if exists "payslip__fk__70277288";

-- step drop:fk:workplace_case_catalog_entry.workplace_case_catalog_entry__fk__70277288 (additive)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop constraint if exists "workplace_case_catalog_entry__fk__70277288";

-- step drop:constraint:claim_catalog_entry.claim_catalog_entry__ck__74db4e5f (additive)
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" drop constraint if exists "claim_catalog_entry__ck__74db4e5f";

-- step drop:constraint:payslip.payslip__uq__3d3c1b56 (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" drop constraint if exists "payslip__uq__3d3c1b56";

-- step drop:constraint:tax_certificate.tax_certificate__ck__9cd73ce6 (additive)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" drop constraint if exists "tax_certificate__ck__9cd73ce6";

-- step drop:notNull:claim_catalog_entry.unit (additive)
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" alter column "unit" drop not null;

-- step drop:notNull:tax_certificate.version (additive)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" alter column "version" drop not null;

-- step drop:notNull:tax_certificate.year (additive)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" alter column "year" drop not null;

-- step drop:notNull:adhoc_catalog_entry.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "adhoc_catalog_entry" alter column "entity_id" drop not null;

-- step drop:notNull:claim_catalog_entry.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" alter column "entity_id" drop not null;

-- step drop:notNull:leave_catalog_entry.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "leave_catalog_entry" alter column "entity_id" drop not null;

-- step drop:notNull:loan_catalog_entry.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" alter column "entity_id" drop not null;

-- step drop:notNull:loan_catalog_entry_repayment.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry_repayment" alter column "entity_id" drop not null;

-- step drop:notNull:payslip.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" alter column "entity_id" drop not null;

-- step drop:notNull:workplace_case_catalog_entry.entity_id (additive)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" alter column "entity_id" drop not null;

-- step drop:default:claim_catalog_entry.unit (additive)
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" alter column "unit" drop default;

-- Whether an exit pays out the leave that is left is HR's to say whatever its ground. A dismissal for misconduct never
-- paid it out, so one stored says so. This statement is written by hand: a migration generated again takes it as it is.
update "employment" set "ending" = "ending" || '{"encash_leave": false}'
where "ending" ->> 'kind' = 'exit' and "ending" ->> 'ground' = 'MISCONDUCT_DISMISSAL';

-- step drop:column:claim_catalog_entry.unit (destructive)
-- accept: drop:column:claim_catalog_entry.unit
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" drop column if exists "unit" cascade;

-- step drop:column:payslip.period (destructive)
-- accept: drop:column:payslip.period
-- operational risk: access-exclusive-lock
alter table "payslip" drop column if exists "period" cascade;

-- step drop:column:tax_certificate.version (destructive)
-- accept: drop:column:tax_certificate.version
-- operational risk: access-exclusive-lock
alter table "tax_certificate" drop column if exists "version" cascade;

-- step drop:column:tax_certificate.year (destructive)
-- accept: drop:column:tax_certificate.year
-- operational risk: access-exclusive-lock
alter table "tax_certificate" drop column if exists "year" cascade;

-- step drop:column:adhoc_catalog_entry.entity_id (destructive)
-- accept: drop:column:adhoc_catalog_entry.entity_id
-- operational risk: access-exclusive-lock
alter table "adhoc_catalog_entry" drop column if exists "entity_id" cascade;

-- step drop:column:claim_catalog_entry.entity_id (destructive)
-- accept: drop:column:claim_catalog_entry.entity_id
-- operational risk: access-exclusive-lock
alter table "claim_catalog_entry" drop column if exists "entity_id" cascade;

-- step drop:column:leave_catalog_entry.entity_id (destructive)
-- accept: drop:column:leave_catalog_entry.entity_id
-- operational risk: access-exclusive-lock
alter table "leave_catalog_entry" drop column if exists "entity_id" cascade;

-- step drop:column:loan_catalog_entry.entity_id (destructive)
-- accept: drop:column:loan_catalog_entry.entity_id
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" drop column if exists "entity_id" cascade;

-- step drop:column:loan_catalog_entry_repayment.entity_id (destructive)
-- accept: drop:column:loan_catalog_entry_repayment.entity_id
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry_repayment" drop column if exists "entity_id" cascade;

-- step drop:column:payslip.entity_id (destructive)
-- accept: drop:column:payslip.entity_id
-- operational risk: access-exclusive-lock
alter table "payslip" drop column if exists "entity_id" cascade;

-- step drop:column:workplace_case_catalog_entry.entity_id (destructive)
-- accept: drop:column:workplace_case_catalog_entry.entity_id
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop column if exists "entity_id" cascade;

-- step replace:column:tax_certificate.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" drop column if exists "fus_record_label" cascade;

-- step replace:column:tax_certificate.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" drop column if exists fus_search cascade;

-- step drop:function:fus_record_label_claim_catalog_entry_7b9dcd72 (additive)
drop function if exists "fus_record_label_claim_catalog_entry_7b9dcd72"(text, uuid, numeric, text) cascade;

-- step drop:function:fus_record_label_payslip_ff8fa9ff (additive)
drop function if exists "fus_record_label_payslip_ff8fa9ff"(uuid, text) cascade;

-- step drop:function:fus_record_label_tax_certificate_e75afa55 (additive)
drop function if exists "fus_record_label_tax_certificate_e75afa55"(int, text) cascade;

-- step replace:function:claim_catalog_entry.fus_record_label (additive)
drop function if exists "fus_record_label_claim_catalog_entry_7b9dcd72_row"() cascade;

-- step replace:function:payslip.fus_record_label (additive)
drop function if exists "fus_record_label_payslip_ff8fa9ff_row"() cascade;

-- step replace:function:claim_catalog_entry.fus_record_label (additive)
create or replace function "fus_record_label_claim_catalog_entry_e531e885_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_claim_catalog_entry_e531e885"(new."catalog_code", new."employment_id", new."quantity"); return new; end $store_label$;

-- step replace:function:payslip.fus_record_label (additive)
create or replace function "fus_record_label_payslip_52e9dce1_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_payslip_52e9dce1"(new."employee_id", new."payroll_run_id"); return new; end $store_label$;

-- step create:function:fus_record_label_claim_catalog_entry_e531e885 (additive)
create or replace function "fus_record_label_claim_catalog_entry_e531e885"(text, uuid, numeric) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_3.left_value) = 'string' AND jsonb_typeof(label_3.right_value) = 'string' THEN to_jsonb((label_3.left_value #>> '{}') || (label_3.right_value #>> '{}')) WHEN jsonb_typeof(label_3.left_value) = 'array' AND jsonb_typeof(label_3.right_value) = 'array' THEN label_3.left_value || label_3.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_3.left_value) = 'number' THEN (label_3.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_3.right_value) = 'number' THEN (label_3.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_2.left_value) = 'string' AND jsonb_typeof(label_2.right_value) = 'string' THEN to_jsonb((label_2.left_value #>> '{}') || (label_2.right_value #>> '{}')) WHEN jsonb_typeof(label_2.left_value) = 'array' AND jsonb_typeof(label_2.right_value) = 'array' THEN label_2.left_value || label_2.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_2.left_value) = 'number' THEN (label_2.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_2.right_value) = 'number' THEN (label_2.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['employee_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS right_value OFFSET 0) label_1) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_2) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['quantity']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_3) END) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code"), 'quantity', to_jsonb(("quantity")::text)) AS j, (SELECT jsonb_build_object('employee_number', to_jsonb(x."employee_number")) FROM "employment" x WHERE x."id" = label_inputs."employment_id") AS r0 FROM (SELECT $1 AS "catalog_code", $2 AS "employment_id", $3 AS "quantity") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:fus_record_label_tax_certificate_6826628f (additive)
create or replace function "fus_record_label_tax_certificate_6826628f"(uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['year']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.r0 #> ARRAY['version']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('version', to_jsonb(x."version"), 'year', to_jsonb(x."year")) FROM "tax_filing" x WHERE x."id" = label_inputs."filing_id") AS r0 FROM (SELECT $1 AS "filing_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step create:function:tax_certificate.fus_record_label (additive)
create or replace function "fus_record_label_tax_certificate_6826628f_row"() returns trigger language plpgsql as $store_label$ begin new."fus_record_label" := "fus_record_label_tax_certificate_6826628f"(new."filing_id"); return new; end $store_label$;

-- step create:function:fus_record_label_payslip_52e9dce1 (additive)
create or replace function "fus_record_label_payslip_52e9dce1"(uuid, uuid) returns text language plpgsql stable parallel safe set timezone = 'UTC' as $record_label$ begin return (SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN label_row.r0 IS NOT NULL AND label_row.r1 IS NOT NULL THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.r0 #> ARRAY['name']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) WHEN (CASE WHEN jsonb_typeof(to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL))) = 'boolean' THEN (to_jsonb(((label_row.r0 #> ARRAY['name']) IS NOT NULL)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb(''::text) ELSE 'null'::jsonb END) AS left_value, coalesce((label_row.r1 #> ARRAY['period']), 'null'::jsonb) AS right_value OFFSET 0) label_1) END) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j, (SELECT jsonb_build_object('name', to_jsonb(x."name")) FROM "employee_profile" x WHERE x."id" = label_inputs."employee_id") AS r0, (SELECT jsonb_build_object('period', to_jsonb(x."period")) FROM "payroll_run" x WHERE x."id" = label_inputs."payroll_run_id") AS r1 FROM (SELECT $1 AS "employee_id", $2 AS "payroll_run_id") label_inputs) label_row OFFSET 0) label_value); end $record_label$;

-- step replace:column:tax_certificate.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "tax_certificate" add column "fus_record_label" text;

-- step replace:column:tax_certificate.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "tax_certificate" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label", ''))) stored;

-- step replace:history:schema:adhoc_catalog_entry (additive)
select fus_history_register('adhoc_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"description":{"kind":"text"},"employment_id":{"inverse":"adhoc_catalog_entry","kind":"ref","to":"employment"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"incurred_on":{"kind":"date"},"payroll_run_id":{"inverse":"adhoc","kind":"ref","on_delete":"set_null","optional":true,"to":"payroll_run"},"quantity":{"kind":"decimal","min":0,"scale":12},"unit":{"default":"MONEY","kind":"enum","values":["DAY","CALENDAR_DAY","HOUR","MONEY","COUNT"]}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code + '' · '' + string(record.quantity)","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:claim_catalog_entry (additive)
select fus_history_register('claim_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"employment_id":{"inverse":"claim_catalog_entry","kind":"ref","to":"employment"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"incurred_on":{"kind":"date"},"payroll_run_id":{"inverse":"claim","kind":"ref","on_delete":"set_null","optional":true,"to":"payroll_run"},"quantity":{"kind":"decimal","min":0,"scale":12}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code + '' · '' + string(record.quantity)","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:leave_catalog_entry (additive)
select fus_history_register('leave_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"employment_id":{"inverse":"leave_catalog_entry","kind":"ref","to":"employment"},"encashment":{"default":false,"hidden":true,"kind":"bool"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"payroll_run_id":{"inverse":"leave","kind":"ref","on_delete":"set_null","optional":true,"to":"payroll_run"}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:loan_catalog_entry (additive)
select fus_history_register('loan_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"employment_id":{"inverse":"loan_catalog_entry","kind":"ref","to":"employment"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"quantity":{"kind":"decimal","min":0,"scale":12},"repayment_period":{"kind":"period","of":"date"}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:loan_catalog_entry_repayment (additive)
select fus_history_register('loan_catalog_entry_repayment','{"audit":true,"fields":{"amount":{"kind":"decimal","min":0,"scale":12},"employment_id":{"inverse":"loan_catalog_entry_repayment","kind":"ref","to":"employment"},"kind":{"default":"INSTALMENT","kind":"enum","values":["INSTALMENT","FINAL_SETTLEMENT"]},"loan_id":{"inverse":"repayments","kind":"ref","on_delete":"cascade","to":"loan_catalog_entry"},"paid_on":{"kind":"date","optional":true},"payment_reference":{"kind":"text","optional":true},"payroll_run_id":{"inverse":"repayment","kind":"ref","on_delete":"set_null","optional":true,"to":"payroll_run"}},"record_label":"record.employment_id.employee_number + '' · '' + string(record.amount) + (record.paid_on != null ? '' · '' + string(record.paid_on) : '''')"}'::jsonb);

-- step replace:history:schema:workplace_case_catalog_entry (additive)
select fus_history_register('workplace_case_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"closed_on":{"kind":"date","optional":true},"description":{"kind":"text","optional":true},"employment_id":{"inverse":"workplace_case_catalog_entry","kind":"ref","on_delete":"restrict","to":"employment"},"evidence_file":{"accept":["*/*"],"kind":"file","max":"20MiB","optional":true},"inputs":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"location":{"kind":"text","optional":true},"occurred_on":{"kind":"date","optional":true},"opened_on":{"kind":"date"},"reference":{"kind":"text","optional":true},"scheduled_on":{"kind":"date","optional":true},"severity":{"default":"N/A","kind":"enum","values":["DEATH","PERMANENT_TOTAL_DISABILITY","SERIOUS_INJURY","MINOR_INJURY","NEAR_MISS","PROPERTY_DAMAGE","N/A"]}},"record_label":"record.catalog_code + '' · '' + string(record.opened_on)","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:tax_certificate (additive)
select fus_history_register('tax_certificate','{"audit":true,"fields":{"certificate":{"accept":["application/pdf"],"kind":"file","max":"20MiB"},"employee_id":{"kind":"ref","to":"employee_profile"},"entity_id":{"kind":"ref","to":"entity"},"filing_id":{"kind":"ref","on_delete":"restrict","to":"tax_filing"}},"record_label":"record.filing_id.year + '' · '' + string(record.filing_id.version)","unique":[{"fields":["filing_id","employee_id"],"name":"one_copy"}]}'::jsonb);

-- step replace:history:schema:payslip (additive)
select fus_history_register('payslip','{"audit":true,"fields":{"basic_earnings":{"kind":"decimal","optional":true,"scale":12},"breakdown":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"employee_id":{"inverse":"payslips","kind":"ref","to":"employee_profile"},"employee_statutory":{"default":0,"kind":"decimal","min":0,"scale":12},"employer_cost":{"default":0,"kind":"decimal","min":0,"scale":12},"employment_id":{"inverse":"payslips","kind":"ref","to":"employment"},"gross_earnings":{"kind":"decimal","optional":true,"scale":12},"net_pay":{"default":0,"kind":"decimal","scale":12},"payroll_run_id":{"inverse":"payslips","kind":"ref","owned":true,"to":"payroll_run"},"tax_withheld":{"default":0,"kind":"decimal","min":0,"scale":12},"total_deductions":{"default":0,"kind":"decimal","min":0,"scale":12}},"record_label":"(has(record.employee_id.name) ? record.employee_id.name + '' · '' : '''') + record.payroll_run_id.period","unique":[{"fields":["payroll_run_id","employee_id"],"name":"run_person"}]}'::jsonb);

-- step replace:backfill:claim_catalog_entry.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "claim_catalog_entry" m set "fus_record_label" = "fus_record_label_claim_catalog_entry_e531e885"(m."catalog_code", m."employment_id", m."quantity"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step replace:backfill:payslip.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "payslip" m set "fus_record_label" = "fus_record_label_payslip_52e9dce1"(m."employee_id", m."payroll_run_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step create:backfill:tax_certificate.fus_record_label (backfill)
do $store_maintain$ declare kept text := current_setting('store.write', true); begin perform set_config('store.write', '{"mode": "maintain"}', true); update "tax_certificate" m set "fus_record_label" = "fus_record_label_tax_certificate_6826628f"(m."filing_id"); perform set_config('store.write', coalesce(kept, ''), true); end $store_maintain$;

-- step create:constraint:payslip.payslip__uq__e5c8b172 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "payslip" group by "payroll_run_id", "employee_id" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'payslip__uq__e5c8b172 refuses % existing row(s)', n; end if;
end $store$;
alter table "payslip" add constraint "payslip__uq__e5c8b172" unique nulls not distinct ("payroll_run_id", "employee_id") deferrable initially immediate;

-- step replace:trigger:claim_catalog_entry.store_search (additive)
create trigger store_search before insert or update of "catalog_code", "employment_id", "quantity" on "claim_catalog_entry" for each row execute function "fus_record_label_claim_catalog_entry_e531e885_row"();

-- step replace:trigger:employment.fus_label_d6a5fd96_insert (additive)
create trigger fus_label_d6a5fd96_insert after insert on "employment" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_claim_catalog_entry_e531e885\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\")","table":"claim_catalog_entry"}');

-- step replace:trigger:employment.fus_label_d6a5fd96_update (additive)
create trigger fus_label_d6a5fd96_update after update of "employee_number" on "employment" for each row when (old."employee_number" is distinct from new."employee_number") execute function store_label_follow('{"fk":"employment_id","key":"id","set":"\"fus_record_label_claim_catalog_entry_e531e885\"(m.\"catalog_code\", m.\"employment_id\", m.\"quantity\")","table":"claim_catalog_entry"}');

-- step replace:index:tax_certificate.tax_certificate__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "tax_certificate__gin__242392e1" on "tax_certificate" using gin (fus_search);

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "payslip" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payslip" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payslip" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_search (additive)
create trigger store_search before insert or update of "employee_id", "payroll_run_id" on "payslip" for each row execute function "fus_record_label_payslip_52e9dce1_row"();

-- step replace:trigger:employee_profile.fus_label_e11aae72_insert (additive)
create trigger fus_label_e11aae72_insert after insert on "employee_profile" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_payslip_52e9dce1\"(m.\"employee_id\", m.\"payroll_run_id\")","table":"payslip"}');

-- step replace:trigger:employee_profile.fus_label_e11aae72_update (additive)
create trigger fus_label_e11aae72_update after update of "name" on "employee_profile" for each row when (old."name" is distinct from new."name") execute function store_label_follow('{"fk":"employee_id","key":"id","set":"\"fus_record_label_payslip_52e9dce1\"(m.\"employee_id\", m.\"payroll_run_id\")","table":"payslip"}');

-- step replace:engine:audit:adhoc_catalog_entry (additive)
drop trigger if exists fus_audit on "adhoc_catalog_entry";
create trigger fus_audit after insert or update or delete on "adhoc_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["payroll_run_id","payroll_run"]]');

-- step replace:engine:audit:claim_catalog_entry (additive)
drop trigger if exists fus_audit on "claim_catalog_entry";
create trigger fus_audit after insert or update or delete on "claim_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["payroll_run_id","payroll_run"]]');

-- step replace:engine:audit:leave_catalog_entry (additive)
drop trigger if exists fus_audit on "leave_catalog_entry";
create trigger fus_audit after insert or update or delete on "leave_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["payroll_run_id","payroll_run"]]');

-- step replace:engine:audit:loan_catalog_entry (additive)
drop trigger if exists fus_audit on "loan_catalog_entry";
create trigger fus_audit after insert or update or delete on "loan_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"]]');

-- step replace:engine:audit:loan_catalog_entry_repayment (additive)
drop trigger if exists fus_audit on "loan_catalog_entry_repayment";
create trigger fus_audit after insert or update or delete on "loan_catalog_entry_repayment" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"],["loan_id","loan_catalog_entry"],["payroll_run_id","payroll_run"]]');

-- step replace:engine:audit:workplace_case_catalog_entry (additive)
drop trigger if exists fus_audit on "workplace_case_catalog_entry";
create trigger fus_audit after insert or update or delete on "workplace_case_catalog_entry" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employment_id","employment"]]');

-- step replace:engine:audit:payslip (additive)
drop trigger if exists fus_audit on "payslip";
create trigger fus_audit after insert or update or delete on "payslip" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[["payroll_run_id","payroll_run"]]','[["employee_id","employee_profile"],["employment_id","employment"],["payroll_run_id","payroll_run"]]');

-- step create:trigger:tax_certificate.store_search (additive)
create trigger store_search before insert or update of "filing_id" on "tax_certificate" for each row execute function "fus_record_label_tax_certificate_6826628f_row"();

-- step create:trigger:tax_filing.fus_label_913c2756_insert (additive)
create trigger fus_label_913c2756_insert after insert on "tax_filing" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"filing_id","key":"id","set":"\"fus_record_label_tax_certificate_6826628f\"(m.\"filing_id\")","table":"tax_certificate"}');

-- step create:trigger:tax_filing.fus_label_913c2756_update (additive)
create trigger fus_label_913c2756_update after update of "version", "year" on "tax_filing" for each row when (old."version" is distinct from new."version" or old."year" is distinct from new."year") execute function store_label_follow('{"fk":"filing_id","key":"id","set":"\"fus_record_label_tax_certificate_6826628f\"(m.\"filing_id\")","table":"tax_certificate"}');

-- step create:trigger:payroll_run.fus_label_19700b98_insert (additive)
create trigger fus_label_19700b98_insert after insert on "payroll_run" referencing new table as store_new for each statement execute function store_label_follow('{"fk":"payroll_run_id","key":"id","set":"\"fus_record_label_payslip_52e9dce1\"(m.\"employee_id\", m.\"payroll_run_id\")","table":"payslip"}');

-- step create:trigger:payroll_run.fus_label_19700b98_update (additive)
create trigger fus_label_19700b98_update after update of "period" on "payroll_run" for each row when (old."period" is distinct from new."period") execute function store_label_follow('{"fk":"payroll_run_id","key":"id","set":"\"fus_record_label_payslip_52e9dce1\"(m.\"employee_id\", m.\"payroll_run_id\")","table":"payslip"}');
