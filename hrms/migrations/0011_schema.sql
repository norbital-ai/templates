-- 0011_schema.sql: 27 step(s), from 890b575cfa9ac89ef0ab5c49f160a9706928a19e54469733b2a7aadd66264132 to 02fedeea9d91eca86eb9ee49fd99bdfa2b4f7ea2dc47ce421f4971d4ba017be9.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_tax_certificate_e75afa55 (additive)
create or replace function "fus_record_label_tax_certificate_e75afa55"(int, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['year']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['version']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('year', to_jsonb("year"), 'version', to_jsonb("version")) AS j FROM (SELECT $1 AS "version", $2 AS "year") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_tax_filing_e75afa55 (additive)
create or replace function "fus_record_label_tax_filing_e75afa55"(int, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['year']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['version']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('year', to_jsonb("year"), 'version', to_jsonb("version")) AS j FROM (SELECT $1 AS "version", $2 AS "year") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:tax_certificate (additive)
create table "tax_certificate" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"year" text not null,
	"version" int not null,
	"certificate" jsonb not null,
	"fus_record_label" text generated always as ("fus_record_label_tax_certificate_e75afa55"("version", "year")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_tax_certificate_e75afa55"("version", "year"), ''))) stored,
	"entity_id" uuid not null,
	"employee_id" uuid not null,
	"filing_id" uuid not null,
	constraint "tax_certificate__ck__9cd73ce6" check ("version" >= 1),
	constraint "tax_certificate__ck__2b1c41be" check (("certificate" is null or store_json_valid("certificate", '{"accept":["application/pdf"],"kind":"file","max":"20MiB"}'::jsonb) is true)),
	constraint "tax_certificate__uq__db3edcbc" unique nulls not distinct ("filing_id", "employee_id") deferrable initially immediate
);

-- step create:table:tax_filing (additive)
create table "tax_filing" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"year" text not null,
	"version" int not null,
	"fingerprint" text not null,
	"archive" jsonb not null,
	"receipt" jsonb,
	"reference" text,
	"filed_on" date,
	"fus_record_label" text generated always as ("fus_record_label_tax_filing_e75afa55"("version", "year")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_tax_filing_e75afa55"("version", "year"), ''))) stored,
	"entity_id" uuid not null,
	"partner_id" uuid,
	"obligation_id" uuid not null,
	constraint "tax_filing__ck__9cd73ce6" check ("version" >= 1),
	constraint "tax_filing__ck__740b86a4" check (("archive" is null or store_json_valid("archive", '{"accept":["application/zip"],"kind":"file","max":"100MiB"}'::jsonb) is true)),
	constraint "tax_filing__ck__1889936a" check (("receipt" is null or store_json_valid("receipt", '{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true}'::jsonb) is true)),
	constraint "tax_filing__ck__c9cbf536" check (isfinite("filed_on")),
	constraint "tax_filing__uq__3efcbd89" unique nulls not distinct ("entity_id", "year", "version") deferrable initially immediate
);

-- step create:history:schema:tax_certificate (additive)
select fus_history_register('tax_certificate','{"audit":true,"fields":{"certificate":{"accept":["application/pdf"],"kind":"file","max":"20MiB"},"employee_id":{"kind":"ref","to":"employee_profile"},"entity_id":{"kind":"ref","to":"entity"},"filing_id":{"kind":"ref","on_delete":"restrict","to":"tax_filing"},"version":{"kind":"int","min":1},"year":{"kind":"text"}},"record_label":"record.year + '' · '' + string(record.version)","unique":[{"fields":["filing_id","employee_id"],"name":"one_copy"}]}'::jsonb);

-- step create:history:schema:tax_filing (additive)
select fus_history_register('tax_filing','{"audit":true,"fields":{"archive":{"accept":["application/zip"],"kind":"file","max":"100MiB"},"entity_id":{"kind":"ref","to":"entity"},"filed_on":{"kind":"date","optional":true},"fingerprint":{"kind":"text"},"obligation_id":{"kind":"ref","on_delete":"restrict","to":"obligation"},"partner_id":{"kind":"ref","optional":true,"to":"entity"},"receipt":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"reference":{"kind":"text","optional":true},"version":{"kind":"int","min":1},"year":{"kind":"text"}},"locks":{"filed":{"where":{"filed_on":{"is_null":false}}}},"record_label":"record.year + '' · '' + string(record.version)","unique":[{"fields":["entity_id","year","version"],"name":"one_version"}]}'::jsonb);

-- step create:fk:tax_certificate.tax_certificate__fk__70277288 (additive)
alter table "tax_certificate" add constraint "tax_certificate__fk__70277288" foreign key ("entity_id") references "entity" ("id") on delete restrict on update restrict;

-- step create:fk:tax_certificate.tax_certificate__fk__dfe472ed (additive)
alter table "tax_certificate" add constraint "tax_certificate__fk__dfe472ed" foreign key ("employee_id") references "employee_profile" ("id") on delete restrict on update restrict;

-- step create:fk:tax_certificate.tax_certificate__fk__3f84f19b (additive)
alter table "tax_certificate" add constraint "tax_certificate__fk__3f84f19b" foreign key ("filing_id") references "tax_filing" ("id") on delete restrict on update restrict;

-- step create:fk:tax_filing.tax_filing__fk__70277288 (additive)
alter table "tax_filing" add constraint "tax_filing__fk__70277288" foreign key ("entity_id") references "entity" ("id") on delete restrict on update restrict;

-- step create:fk:tax_filing.tax_filing__fk__117ab81f (additive)
alter table "tax_filing" add constraint "tax_filing__fk__117ab81f" foreign key ("partner_id") references "entity" ("id") on delete restrict on update restrict;

-- step create:fk:tax_filing.tax_filing__fk__f1da2522 (additive)
alter table "tax_filing" add constraint "tax_filing__fk__f1da2522" foreign key ("obligation_id") references "obligation" ("id") on delete restrict on update restrict;

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['adhoc_catalog_entry','approval_request','claim_catalog_entry','contract_terms','dependant','employee_balance','employee_profile','employment','entity','entity_change','entity_hr_controller','holiday','jurisdiction','jurisdiction_change','leave_catalog_entry','leave_catalog_entry_day','ledger_entry','loan_catalog_entry','loan_catalog_entry_repayment','obligation','pay_amendment','pay_group','payroll_run','payslip','roster_entry','shift_definition','shift_pattern','statutory_finding','statutory_parameters','statutory_source','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','tax_certificate','tax_filing','work_event','workplace_case_catalog_entry']::text[]));

-- step create:trigger:tax_certificate.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "tax_certificate" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:tax_certificate.tax_certificate__gin__242392e1 (additive)
create index "tax_certificate__gin__242392e1" on "tax_certificate" using gin (fus_search);

-- step create:trigger:tax_filing.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "tax_filing" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:trigger:tax_filing.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "tax_filing" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"archive":["archive"],"entity_id":["entity_id"],"filed_on":["filed_on"],"fingerprint":["fingerprint"],"obligation_id":["obligation_id"],"partner_id":["partner_id"],"receipt":["receipt"],"reference":["reference"],"version":["version"],"year":["year"]},"key":["id"],"locks":[{"constraint":"tax_filing__lock__d0481a76","except":[],"name":"filed","sql":"(t.\"filed_on\" is not null)"}],"parents":[],"states":{}}');

-- step create:trigger:tax_filing.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "tax_filing" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"archive":["archive"],"entity_id":["entity_id"],"filed_on":["filed_on"],"fingerprint":["fingerprint"],"obligation_id":["obligation_id"],"partner_id":["partner_id"],"receipt":["receipt"],"reference":["reference"],"version":["version"],"year":["year"]},"key":["id"],"locks":[{"constraint":"tax_filing__lock__d0481a76","except":[],"name":"filed","sql":"(t.\"filed_on\" is not null)"}],"parents":[],"states":{}}');

-- step create:index:tax_filing.tax_filing__gin__242392e1 (additive)
create index "tax_filing__gin__242392e1" on "tax_filing" using gin (fus_search);

-- step create:index:tax_certificate.tax_certificate__ix__26554388 (additive)
create index "tax_certificate__ix__26554388" on "tax_certificate" ("entity_id");

-- step create:index:tax_certificate.tax_certificate__ix__b0e10b14 (additive)
create index "tax_certificate__ix__b0e10b14" on "tax_certificate" ("employee_id");

-- step create:index:tax_certificate.tax_certificate__ix__801666b1 (additive)
create index "tax_certificate__ix__801666b1" on "tax_certificate" ("filing_id");

-- step create:index:tax_filing.tax_filing__ix__26554388 (additive)
create index "tax_filing__ix__26554388" on "tax_filing" ("entity_id");

-- step create:index:tax_filing.tax_filing__ix__8722227c (additive)
create index "tax_filing__ix__8722227c" on "tax_filing" ("partner_id");

-- step create:index:tax_filing.tax_filing__ix__09b84cf7 (additive)
create index "tax_filing__ix__09b84cf7" on "tax_filing" ("obligation_id");

-- step create:engine:audit:tax_certificate (additive)
drop trigger if exists fus_audit on "tax_certificate";
create trigger fus_audit after insert or update or delete on "tax_certificate" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["employee_id","employee_profile"],["entity_id","entity"],["filing_id","tax_filing"]]');

-- step create:engine:audit:tax_filing (additive)
drop trigger if exists fus_audit on "tax_filing";
create trigger fus_audit after insert or update or delete on "tax_filing" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["entity_id","entity"],["obligation_id","obligation"],["partner_id","entity"]]');
