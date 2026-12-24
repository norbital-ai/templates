-- 0027_schema.sql: 88 step(s), from f11f39ad81267ca9929a429f1b932f7cbf8cbf6d376aa3af2e755b450aca4887 to b60262ab18e09d0ff5dc8374aa8e71706c5df77335b4f2996bb788a037561325.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:employee_profile.employee_profile__hnsw__3ca89811 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "employee_profile__hnsw__3ca89811";

-- step drop:index:employee_profile.employee_profile__gist__bb1c4cd7 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "employee_profile__gist__bb1c4cd7";

-- step drop:index:employee_profile.employee_profile__hnsw__6b8a17de (additive)
-- operational risk: access-exclusive-lock
drop index if exists "employee_profile__hnsw__6b8a17de";

-- step drop:index:statutory_finding.statutory_finding__ix__9442f833 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "statutory_finding__ix__9442f833";

-- step replace:index:workplace_case_catalog_entry.workplace_case_catalog_entry__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "workplace_case_catalog_entry__gin__242392e1";

-- step replace:trigger:obligation.store_row_rules (additive)
drop trigger if exists store_row_rules on "obligation";

-- step replace:trigger:obligation.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "obligation";

-- step replace:trigger:obligation.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "obligation";

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payroll_run";

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payroll_run";

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
drop trigger if exists store_statement_rules_insert on "payslip";

-- step replace:trigger:payslip.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "payslip";

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "payslip";

-- step replace:trigger:statutory_finding.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "statutory_finding";

-- step replace:trigger:statutory_finding.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "statutory_finding";

-- step replace:trigger:statutory_source.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "statutory_source";

-- step replace:trigger:statutory_source.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "statutory_source";

-- step drop:fk:statutory_finding.statutory_finding__fk__d42a73ec (additive)
-- operational risk: access-exclusive-lock
alter table "statutory_finding" drop constraint if exists "statutory_finding__fk__d42a73ec";

-- step drop:constraint:employee_profile.employee_profile__ck__506250ac (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop constraint if exists "employee_profile__ck__506250ac";

-- step drop:constraint:employee_profile.employee_profile__ck__9f439b64 (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop constraint if exists "employee_profile__ck__9f439b64";

-- step drop:constraint:employee_profile.employee_profile__ck__59d37111 (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop constraint if exists "employee_profile__ck__59d37111";

-- step drop:constraint:obligation.obligation__ck__55274696 (additive)
-- operational risk: access-exclusive-lock
alter table "obligation" drop constraint if exists "obligation__ck__55274696";

-- step drop:constraint:pay_group.pay_group__ck__25aee9ea (additive)
-- operational risk: access-exclusive-lock
alter table "pay_group" drop constraint if exists "pay_group__ck__25aee9ea";

-- step drop:constraint:payslip.payslip__ck__d716be55 (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" drop constraint if exists "payslip__ck__d716be55";

-- step drop:constraint:shift_pattern.shift_pattern__ck__872be363 (additive)
-- operational risk: access-exclusive-lock
alter table "shift_pattern" drop constraint if exists "shift_pattern__ck__872be363";

-- step drop:constraint:statutory_finding.statutory_finding__ck__cc788915 (additive)
-- operational risk: access-exclusive-lock
alter table "statutory_finding" drop constraint if exists "statutory_finding__ck__cc788915";

-- step drop:constraint:statutory_source.statutory_source__ck__d9ec03c5 (additive)
-- operational risk: access-exclusive-lock
alter table "statutory_source" drop constraint if exists "statutory_source__ck__d9ec03c5";

-- step drop:notNull:loan_catalog_entry.recovered (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" alter column "recovered" drop not null;

-- step drop:notNull:payslip.ordinary_wages (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" alter column "ordinary_wages" drop not null;

-- step drop:notNull:workplace_case_catalog_entry.kind (additive)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" alter column "kind" drop not null;

-- step drop:default:payslip.ordinary_wages (additive)
-- operational risk: access-exclusive-lock
alter table "payslip" alter column "ordinary_wages" drop default;

-- step replace:default:pay_group.payment_schedule (additive)
-- operational risk: access-exclusive-lock
alter table "pay_group" alter column "payment_schedule" drop default;

-- What the dropped fields still hold moves to where it is read from now on. This block is written by hand: a migration
-- generated again takes it as it is, before its first dropped column.

-- a face enrolled before the template bank becomes the one vector of a bank
update "employee_profile"
set "face_templates" = jsonb_build_object('model', 'arcface-w600k-r50-v1', 'vectors', jsonb_build_array(
	jsonb_build_object('tag', 'frontal', 'embedding', "face_embedding"::text::jsonb, 'quality', 1)
))
where "face_embedding" is not null
	and coalesce(jsonb_array_length("face_templates" -> 'vectors'), 0) = 0;

-- a Chinese company whose region only its source reference named states it from its first change
update "entity_change" c
set "statutory_parameters" = coalesce(c."statutory_parameters", '{}') || jsonb_build_object('region', e."source_reference")
from "entity" e
where e."id" = c."entity_id"
	and e."settings_code" = 'CN'
	and e."source_reference" in ('SH', 'KM')
	and c."effective_from" = (select min(f."effective_from") from "entity_change" f where f."entity_id" = e."id")
	and coalesce(c."statutory_parameters" ->> 'region', '') = '';
-- check: chinese_companies_with_no_change_to_state_their_region_in
select e."id", e."source_reference" from "entity" e
where e."settings_code" = 'CN'
	and e."source_reference" in ('SH', 'KM')
	and not exists (select 1 from "entity_change" f where f."entity_id" = e."id");

-- check: cases_whose_kind_is_not_their_catalogue_code
select "id", "kind", "catalog_code" from "workplace_case_catalog_entry" where "kind" <> "catalog_code";

-- a group "every few months" has always been paid as a monthly one, so it states that; a schedule and a pattern keep what a
-- run reads; a group on a frequency no run could pay is refused by the check below
update "pay_group" set "payment_schedule" = ("payment_schedule" - 'month_interval' - 'anchor_date') || '{"frequency":"MONTHLY"}'
where "payment_schedule" ->> 'frequency' = 'INTEGER_MONTHS';
update "pay_group" set "payment_schedule" = "payment_schedule" - 'short_month' where "payment_schedule" ? 'short_month';
update "shift_pattern" set "pattern" = "pattern" - 'week_start' where "pattern" ? 'week_start';

-- the stored law reads what the seed's does: a case by its catalogue code, in the rules and effects that read a case,
update "jurisdiction_change"
set "law" = "law" || (
	select jsonb_object_agg(family.key, coalesce((
		select jsonb_object_agg(rule.key, case
			when rule.value::text like '%workplace_case_catalog_entry%'
				then regexp_replace(rule.value::text, '([."''])kind\M', '\1catalog_code', 'g')::jsonb
			else rule.value
		end)
		from jsonb_each(family.value) rule
	), family.value))
	from jsonb_each("law") family
	where family.key in ('registered_rule', 'registered_effect') and jsonb_typeof(family.value) = 'object'
)
where "law"::text like '%workplace_case_catalog_entry%';
-- a Chinese company's region from its parameters alone,
update "jurisdiction_change"
set "law" = replace("law"::text, 'get(ctx.subject.employer, ''source_reference'', '''')', '''''')::jsonb
where "law"::text like '%''source_reference''%';
-- a payslip's ordinary wages from its checkpoint,
update "jurisdiction_change"
set "law" = regexp_replace(
	replace("law"::text, '"ordinary_wages", ', ''),
	'Number\((ctx\.entry|slip)\.ordinary_wages\)',
	'Math.max(0, get(get(\1, ''breakdown.checkpoints'', []).find((point) => point.code === ''ORDINARY_WAGES''), ''value'', 0))',
	'g'
)::jsonb
where "law"::text like '%ordinary_wages%';
-- and names no pay frequency that is gone
update "jurisdiction_change"
set "law" = replace("law"::text, '"TEN_DAY", "WEEKLY", "BIWEEKLY", "DAILY"]', '"TEN_DAY"]')::jsonb
	#- '{registered_rule,WAGE_PAYMENT_MONTHLY}' #- '{registered_rule,WAGE_PERIOD}'
where "law"::text like '%"BIWEEKLY"%' or "law"::text like '%INTEGER_MONTHS%';
-- Japan's substitute leave takes back its premium as an entry HR keys: no run gives an overtime row one, so it never paid
update "jurisdiction_change"
set "law" = jsonb_set(
	"law" #- '{overtime_catalog,OVERTIME_SUBSTITUTED}',
	'{adhoc_catalog}',
	coalesce("law" -> 'adhoc_catalog', '{}') || jsonb_build_object(
		'OVERTIME_SUBSTITUTED',
		"law" #> '{overtime_catalog,OVERTIME_SUBSTITUTED}' || '{"party": "EMPLOYEE", "off_cycle_eligible": false}'
	)
)
where jsonb_typeof("law" #> '{overtime_catalog,OVERTIME_SUBSTITUTED}') = 'object';
-- check: laws_that_still_read_a_dropped_field
select "jurisdiction_code", "effective_from" from "jurisdiction_change"
where "law"::text ~ 'source_reference|ordinary_wages|BIWEEKLY|INTEGER_MONTHS';

-- step drop:column:employee_profile.face_consent_at (destructive)
-- accept: drop:column:employee_profile.face_consent_at
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "face_consent_at" cascade;

-- step drop:column:employee_profile.face_embedding (destructive)
-- accept: drop:column:employee_profile.face_embedding
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "face_embedding" cascade;

-- step drop:column:employee_profile.face_enrolled_at (destructive)
-- accept: drop:column:employee_profile.face_enrolled_at
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "face_enrolled_at" cascade;

-- step drop:column:employee_profile.location (destructive)
-- accept: drop:column:employee_profile.location
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "location" cascade;

-- step drop:column:employee_profile.source_reference (destructive)
-- accept: drop:column:employee_profile.source_reference
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists "source_reference" cascade;

-- step drop:column:employee_profile.fus_embedding (additive)
-- operational risk: access-exclusive-lock
alter table "employee_profile" drop column if exists fus_embedding cascade;

-- step drop:column:entity.source_reference (destructive)
-- accept: drop:column:entity.source_reference
-- operational risk: access-exclusive-lock
alter table "entity" drop column if exists "source_reference" cascade;

-- step drop:column:loan_catalog_entry.recovered (additive)
-- operational risk: access-exclusive-lock
alter table "loan_catalog_entry" drop column if exists "recovered" cascade;

-- step drop:column:payslip.ordinary_wages (destructive)
-- accept: drop:column:payslip.ordinary_wages
-- operational risk: access-exclusive-lock
alter table "payslip" drop column if exists "ordinary_wages" cascade;

-- step drop:column:statutory_finding.verified_on (destructive)
-- accept: drop:column:statutory_finding.verified_on
-- operational risk: access-exclusive-lock
alter table "statutory_finding" drop column if exists "verified_on" cascade;

-- step drop:column:statutory_source.last_checked_on (destructive)
-- accept: drop:column:statutory_source.last_checked_on
-- operational risk: access-exclusive-lock
alter table "statutory_source" drop column if exists "last_checked_on" cascade;

-- step drop:column:workplace_case_catalog_entry.kind (destructive)
-- accept: drop:column:workplace_case_catalog_entry.kind
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop column if exists "kind" cascade;

-- step drop:column:statutory_finding.verified_by (destructive)
-- accept: drop:column:statutory_finding.verified_by
-- operational risk: access-exclusive-lock
alter table "statutory_finding" drop column if exists "verified_by" cascade;

-- step replace:column:workplace_case_catalog_entry.fus_record_label (backfill)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop column if exists "fus_record_label" cascade;

-- step replace:column:workplace_case_catalog_entry.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "workplace_case_catalog_entry" drop column if exists fus_search cascade;

-- step drop:function:fus_record_label_workplace_case_catalog_3796e911 (additive)
drop function if exists "fus_record_label_workplace_case_catalog_3796e911"(text, date) cascade;

-- step create:function:fus_record_label_workplace_case_catalog_6112c397 (additive)
create or replace function "fus_record_label_workplace_case_catalog_6112c397"(text, date) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['catalog_code']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, to_jsonb((coalesce((label_row.j #> ARRAY['opened_on']), 'null'::jsonb) #>> '{}')) AS right_value OFFSET 0) label_1) #>> '{}') AS value FROM (SELECT jsonb_build_object('catalog_code', to_jsonb("catalog_code"), 'opened_on', to_jsonb("opened_on"::text)) AS j FROM (SELECT $1 AS "catalog_code", $2 AS "opened_on") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step replace:column:workplace_case_catalog_entry.fus_record_label (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "workplace_case_catalog_entry" add column "fus_record_label" text generated always as ("fus_record_label_workplace_case_catalog_6112c397"("catalog_code", "opened_on")) stored;

-- step replace:column:workplace_case_catalog_entry.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "workplace_case_catalog_entry" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_workplace_case_catalog_6112c397"("catalog_code", "opened_on"), ''))) stored;

-- step replace:history:schema:employee_profile (additive)
select fus_history_register('employee_profile','{"audit":true,"fields":{"address":{"kind":"text","optional":true},"bank":{"kind":"custom","of":"bank","optional":true},"birth_city":{"kind":"text","optional":true},"date_of_birth":{"kind":"date","optional":true},"documents":{"accept":["application/pdf","image/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"email":{"format":"email","kind":"text","optional":true},"face_enrollment_status":{"default":"NONE","kind":"enum","values":["NONE","PENDING","APPROVED","SUSPENDED"]},"face_photo":{"accept":["image/jpeg","image/png"],"kind":"file","max":"5MiB","optional":true},"face_templates":{"kind":"json","optional":true,"shape":{"fields":{"model":{"kind":"text"},"vectors":{"fields":{"embedding":{"kind":"number","many":true},"quality":{"kind":"number"},"tag":{"kind":"text"}},"kind":"object","many":true}},"kind":"object"}},"gender":{"kind":"enum","optional":true,"values":["MALE","FEMALE"]},"identity_number":{"kind":"text","optional":true},"invitation_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_invitation"},"name":{"kind":"text"},"number":{"kind":"seq","pattern":"HR-{0000}"},"particulars_confirmed_on":{"kind":"date","optional":true},"phone":{"format":"phone","kind":"text","optional":true},"true_as_of":{"kind":"date","optional":true},"user_id":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_user"}},"record_label":"record.name","search":{"text":["name","email","phone"]},"unique":[{"fields":["invitation_id"],"name":"invitation_id"},{"fields":["user_id"],"name":"user_id"}]}'::jsonb);

-- step replace:history:schema:entity (additive)
select fus_history_register('entity','{"audit":true,"fields":{"bank":{"kind":"custom","of":"bank","optional":true},"code":{"kind":"text","optional":true},"confidential":{"default":false,"kind":"bool"},"late_notice_minutes":{"kind":"int","min":1,"optional":true},"late_notice_policies":{"kind":"enum","many":true,"optional":true,"values":["supervisor","manager","hr_controller","hr_manager","senior_management"]},"name":{"kind":"text"},"registered_address":{"kind":"text","optional":true},"representative_name":{"kind":"text","optional":true},"settings_code":{"kind":"text"},"time_zone":{"format":"zone","kind":"text"},"true_as_of":{"default":"2000-01-01","kind":"date"}},"record_label":"record.name","search":{"text":["code","name"]},"unique":[{"fields":["code"],"name":"code"}]}'::jsonb);

-- step replace:history:schema:pay_group (additive)
select fus_history_register('pay_group','{"audit":true,"fields":{"entity_id":{"inverse":"pay_groups","kind":"ref","to":"entity"},"name":{"kind":"text"},"payment_schedule":{"default":{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25]},"kind":"json","shape":{"fields":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"frequency":{"kind":"enum","values":["MONTHLY","SEMI_MONTHLY","TEN_DAY"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1}},"kind":"object"}},"true_as_of":{"default":"2000-01-01","kind":"date"}},"record_label":"record.name","search":{"text":["name"]},"unique":[{"fields":["entity_id","name"],"name":"entity_name"}]}'::jsonb);

-- step replace:history:schema:shift_pattern (additive)
select fus_history_register('shift_pattern','{"audit":true,"fields":{"code":{"kind":"text"},"effective_range":{"kind":"period","of":"date"},"entity_id":{"inverse":"shift_pattern","kind":"ref","to":"entity"},"name":{"kind":"text","optional":true},"pattern":{"fields":{"cycle":{"fields":{"shift_definition_id":{"kind":"ref","to":"shift_definition"}},"kind":"object","many":true,"optional":true},"days":{"fields":{"FRIDAY":{"kind":"ref","to":"shift_definition"},"MONDAY":{"kind":"ref","to":"shift_definition"},"SATURDAY":{"kind":"ref","to":"shift_definition"},"SUNDAY":{"kind":"ref","to":"shift_definition"},"THURSDAY":{"kind":"ref","to":"shift_definition"},"TUESDAY":{"kind":"ref","to":"shift_definition"},"WEDNESDAY":{"kind":"ref","to":"shift_definition"}},"kind":"object","optional":true}},"kind":"object"}},"record_label":"record.code","unique":[{"fields":["entity_id","code"],"name":"entity_code"}]}'::jsonb);

-- step replace:history:schema:loan_catalog_entry (additive)
select fus_history_register('loan_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"employment_id":{"inverse":"loan_catalog_entry","kind":"ref","to":"employment"},"entity_id":{"kind":"ref","to":"entity"},"evidence_file":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"quantity":{"kind":"decimal","min":0,"scale":12},"repayment_period":{"kind":"period","of":"date"}},"record_label":"record.employment_id.employee_number + '' · '' + record.catalog_code","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:workplace_case_catalog_entry (additive)
select fus_history_register('workplace_case_catalog_entry','{"audit":true,"fields":{"catalog_code":{"kind":"text"},"closed_on":{"kind":"date","optional":true},"description":{"kind":"text","optional":true},"employment_id":{"inverse":"workplace_case_catalog_entry","kind":"ref","on_delete":"restrict","to":"employment"},"entity_id":{"inverse":"workplace_case_catalog_entries","kind":"ref","to":"entity"},"evidence_file":{"accept":["*/*"],"kind":"file","max":"20MiB","optional":true},"inputs":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"location":{"kind":"text","optional":true},"occurred_on":{"kind":"date","optional":true},"opened_on":{"kind":"date"},"reference":{"kind":"text","optional":true},"scheduled_on":{"kind":"date","optional":true},"severity":{"default":"N/A","kind":"enum","values":["DEATH","PERMANENT_TOTAL_DISABILITY","SERIOUS_INJURY","MINOR_INJURY","NEAR_MISS","PROPERTY_DAMAGE","N/A"]}},"record_label":"record.catalog_code + '' · '' + string(record.opened_on)","search":{"text":["employment_id"]}}'::jsonb);

-- step replace:history:schema:obligation (additive)
select fus_history_register('obligation','{"audit":true,"check":{"superseded_kinds":{"or":[{"state":{"ne":"SUPERSEDED"}},{"kind":{"in":["DUTY","EXIT_DUTY","CONTRACT_RENEWAL"]}}]}},"fields":{"cases":{"fields":{"amount":{"kind":"number","min":0,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"text","optional":true},"employment_id":{"kind":"text","optional":true},"occurrence_key":{"kind":"text"},"title":{"kind":"text"}},"kind":"object","many":true,"optional":true},"due_on":{"kind":"date","optional":true},"employee_id":{"kind":"ref","optional":true,"to":"employee_profile"},"employment_id":{"kind":"ref","optional":true,"to":"employment"},"entity_id":{"inverse":"obligations","kind":"ref","to":"entity"},"evidence":{"accept":["application/pdf","image/*"],"kind":"file","max":"20MiB","optional":true},"fulfilled_on":{"kind":"date","optional":true},"kind":{"default":"DUTY","kind":"enum","values":["DUTY","EXIT_DUTY","CONTRACT_RENEWAL","RECOVERY","ANNUAL_FILING","ANNUAL_PARTICULARS","SYNC_FAILURE","TAKEN_BACK"]},"occurrence_key":{"kind":"text"},"state":{"initial":"OPEN","kind":"state","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED","SUPERSEDED"]},"SUPERSEDED":{"to":["OPEN"]},"WAIVED":{"to":["OPEN"]}}},"tax_figures":{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"json"}}},"tax_inputs":{"hidden":true,"kind":"json","optional":true,"shape":{"kind":"record","of":{"kind":"record","of":{"kind":"text"}}}},"title":{"kind":"text"},"waiver_reason":{"kind":"text","optional":true}},"locks":{"fulfilled_task":{"except":["tax_figures","tax_inputs"],"where":{"state":{"eq":"FULFILLED"}}},"waived_task":{"except":["waiver_reason","state"],"where":{"state":{"in":["WAIVED","SUPERSEDED"]}}}},"record_label":"record.title","unique":[{"fields":["occurrence_key"],"import_key":true,"name":"one_occurrence"}]}'::jsonb);

-- step replace:history:schema:payroll_run (additive)
select fus_history_register('payroll_run','{"audit":true,"check":{"people_off_cycle":{"or":[{"kind":{"eq":"OFF_CYCLE"}},{"people":{"is_null":true}}]}},"fields":{"calculation":{"default":{"kind":"working"},"hidden":true,"kind":"json","shape":{"arms":{"current":{},"stuck":{"reason":{"kind":"text","optional":true}},"working":{"after":{"kind":"text","optional":true},"next":{"fields":{"people":{"kind":"text","many":true,"optional":true}},"kind":"object","optional":true},"people":{"kind":"text","many":true,"optional":true},"since":{"kind":"instant","optional":true}}},"by":"kind","kind":"union"}},"entity_id":{"inverse":"payroll_runs","kind":"ref","to":"entity"},"kind":{"default":"ON_CYCLE","kind":"enum","values":["ON_CYCLE","OFF_CYCLE"]},"pay_date":{"kind":"date"},"pay_group_id":{"inverse":"payroll_runs","kind":"ref","on_delete":"restrict","to":"pay_group"},"people":{"kind":"ref","many":true,"optional":true,"to":"employee_profile"},"period":{"kind":"text"},"run_number":{"kind":"seq"},"salary_coverage":{"kind":"period","of":"date"},"state":{"initial":"PREPARING","kind":"state","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}},"locks":{"closed_run":{"except":["state","calculation"],"where":{"state":{"eq":"CLOSED"}}}},"record_label":"''Run '' + string(record.run_number) + '' · '' + record.period","unique":[{"fields":["pay_group_id","period"],"name":"one_cycle_run","where":{"kind":{"eq":"ON_CYCLE"}}}]}'::jsonb);

-- step replace:history:schema:payslip (additive)
select fus_history_register('payslip','{"audit":true,"fields":{"basic_earnings":{"kind":"decimal","optional":true,"scale":12},"breakdown":{"default":{},"kind":"json","shape":{"kind":"record","of":{"kind":"json"}}},"employee_id":{"inverse":"payslips","kind":"ref","to":"employee_profile"},"employee_statutory":{"default":0,"kind":"decimal","min":0,"scale":12},"employer_cost":{"default":0,"kind":"decimal","min":0,"scale":12},"employment_id":{"inverse":"payslips","kind":"ref","to":"employment"},"entity_id":{"kind":"ref","to":"entity"},"gross_earnings":{"kind":"decimal","optional":true,"scale":12},"net_pay":{"default":0,"kind":"decimal","scale":12},"payroll_run_id":{"inverse":"payslips","kind":"ref","owned":true,"to":"payroll_run"},"period":{"kind":"text","optional":true},"tax_withheld":{"default":0,"kind":"decimal","min":0,"scale":12},"total_deductions":{"default":0,"kind":"decimal","min":0,"scale":12}},"record_label":"(has(record.employee_id.name) ? record.employee_id.name + '' · '' : '''') + (record.period != null ? record.period : '''')","unique":[{"fields":["payroll_run_id","employee_id","entity_id"],"name":"run_person"}]}'::jsonb);

-- step replace:history:schema:statutory_finding (additive)
select fus_history_register('statutory_finding','{"audit":true,"check":{"confirmed_lacks_nothing":{"or":[{"status":{"ne":"CONFIRMED"}},{"missing":{"is_null":true}}]}},"fields":{"announced_on":{"kind":"date","optional":true},"check_by":{"kind":"date","optional":true},"families":{"kind":"text","many":true},"fit":{"kind":"enum","values":["VALUE","ROW","STRUCTURAL"]},"instrument_key":{"kind":"text"},"jurisdiction_code":{"kind":"text"},"missing":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"research_run_id":{"kind":"text","optional":true},"source_quote":{"kind":"text","optional":true},"source_urls":{"kind":"text","many":true},"status":{"initial":"PROPOSED","kind":"state","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}},"summary":{"kind":"text","optional":true},"title":{"kind":"text"}},"locks":{"confirmed_finding":{"except":["status","notes"],"where":{"status":{"eq":"CONFIRMED"}}},"decided_finding":{"where":{"status":{"eq":"REJECTED"}}}},"record_label":"record.title","unique":[{"fields":["jurisdiction_code","instrument_key"],"name":"one_instrument"}]}'::jsonb);

-- step replace:history:schema:statutory_source (additive)
select fus_history_register('statutory_source','{"audit":true,"fields":{"family":{"kind":"text","optional":true},"jurisdiction_code":{"kind":"text"},"notes":{"kind":"text","optional":true},"origin":{"default":"PERSON","kind":"enum","values":["REFERENCE","AGENT","PERSON"]},"replaces_url":{"format":"url","kind":"text","optional":true},"research_run_id":{"kind":"text","optional":true},"status":{"initial":"PROPOSED","kind":"state","states":{"ACTIVE":{"to":["RETIRED"]},"PROPOSED":{"to":["ACTIVE","RETIRED"]},"RETIRED":{"to":["ACTIVE"]}}},"title":{"kind":"text"},"url":{"format":"url","kind":"text"}},"locks":{"retired_source":{"except":["status","notes"],"where":{"status":{"eq":"RETIRED"}}}},"record_label":"record.title","unique":[{"fields":["jurisdiction_code","url"],"name":"source_url"}]}'::jsonb);

-- step create:column:obligation.kind (additive)
-- operational risk: access-exclusive-lock
alter table "obligation" add column "kind" text default 'DUTY'::text;

-- step create:column:payroll_run.people (additive)
-- operational risk: access-exclusive-lock
alter table "payroll_run" add column "people" jsonb;

-- What a task is was read from the start of its key; an exit's duty may name the exit further in.
update "obligation" o set "kind" = k."kind", "revision" = o."revision" + 1
from (values
	('ANNUAL:%', 'ANNUAL_FILING'),
	('recovery:%', 'RECOVERY'),
	('CONTRACT_RENEWAL:%', 'CONTRACT_RENEWAL'),
	('annual-particulars:%', 'ANNUAL_PARTICULARS'),
	('entitlement-failure:%', 'SYNC_FAILURE'),
	('event-kind:%', 'SYNC_FAILURE'),
	('ledger-failure:%', 'SYNC_FAILURE'),
	('REOPENED:%', 'TAKEN_BACK'),
	('exit:%', 'EXIT_DUTY'),
	('%:exit:%', 'EXIT_DUTY')
) k("key", "kind")
where o."occurrence_key" like k."key";

-- A task the server put away was a waived one with a sentence of the server's.
update "obligation" set "state" = 'SUPERSEDED', "revision" = "revision" + 1
where "state" = 'WAIVED' and "kind" in ('DUTY', 'EXIT_DUTY', 'CONTRACT_RENEWAL') and "waiver_reason" in (
	'The exit was cancelled.',
	'The exit date moved; this task answered the earlier date.',
	'The contract end / offboarding has been recorded.',
	'The contract was renewed or converted to open-ended.',
	'The cessation date changed or the shutdown was withdrawn.'
);

-- Thailand's stored law put its shutdown notices away the same way.
update "jurisdiction_change"
set "law" = replace(
	replace("law"::text, 'task.state === ''WAIVED'' && task.waiver_reason === reason', 'task.state === ''SUPERSEDED'''),
	'state: ''WAIVED'', waiver_reason: reason', 'state: ''SUPERSEDED'', waiver_reason: reason'
)::jsonb
where "law"::text like '%TEMPORARY_SHUTDOWN_NOTICE_REVISION%';

-- Whom HR named for an off-cycle run was held as payslips: they are the people it pays whose entries it does not name.
-- No trigger runs: which run closed after which is read from `updated_at`, and one that waits for approval is filled too.
alter table "payroll_run" disable trigger user;
update "payroll_run" r set "people" = named."people"
from (
	select s."payroll_run_id", jsonb_agg(distinct s."employee_id") as "people"
	from "payslip" s
	where not exists (
		select 1 from "adhoc_catalog_entry" a join "employment" e on e."id" = a."employment_id"
		where a."payroll_run_id" = s."payroll_run_id" and e."employee_id" = s."employee_id"
	)
	group by s."payroll_run_id"
) named
where r."id" = named."payroll_run_id" and r."kind" = 'OFF_CYCLE';
alter table "payroll_run" enable trigger user;

-- step replace:default:pay_group.payment_schedule (additive)
-- operational risk: access-exclusive-lock
alter table "pay_group" alter column "payment_schedule" set default '{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25]}'::jsonb;

-- step data:pay_group.payment_schedule (data)
-- hazard: the shape of pay_group.payment_schedule changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over pay_group); the check below counts the rows the new shape still refuses.
-- step check:pay_group.payment_schedule (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "pay_group" where "payment_schedule" is null or store_json_valid("payment_schedule", ''{"default":{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25]},"kind":"json","shape":{"fields":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"frequency":{"kind":"enum","values":["MONTHLY","SEMI_MONTHLY","TEN_DAY"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of pay_group.payment_schedule refuses % existing row(s)', n; end if;
end $store$;

-- step data:shift_pattern.pattern (data)
-- hazard: the shape of shift_pattern.pattern changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over shift_pattern); the check below counts the rows the new shape still refuses.
-- step check:shift_pattern.pattern (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "shift_pattern" where "pattern" is null or store_json_valid("pattern", ''{"fields":{"cycle":{"fields":{"shift_definition_id":{"kind":"ref","to":"shift_definition"}},"kind":"object","many":true,"optional":true},"days":{"fields":{"FRIDAY":{"kind":"ref","to":"shift_definition"},"MONDAY":{"kind":"ref","to":"shift_definition"},"SATURDAY":{"kind":"ref","to":"shift_definition"},"SUNDAY":{"kind":"ref","to":"shift_definition"},"THURSDAY":{"kind":"ref","to":"shift_definition"},"TUESDAY":{"kind":"ref","to":"shift_definition"},"WEDNESDAY":{"kind":"ref","to":"shift_definition"}},"kind":"object","optional":true}},"kind":"object"}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of shift_pattern.pattern refuses % existing row(s)', n; end if;
end $store$;

-- step create:notNull:obligation.kind (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where "kind" is null' into n;
	if n > 0 then raise exception 'notNull:obligation.kind refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" alter column "kind" set not null;

-- step create:constraint:pay_group.pay_group__ck__b8eb6621 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "pay_group" where (("payment_schedule" is null or store_json_valid("payment_schedule", ''{"default":{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25]},"kind":"json","shape":{"fields":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"frequency":{"kind":"enum","values":["MONTHLY","SEMI_MONTHLY","TEN_DAY"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'pay_group__ck__b8eb6621 refuses % existing row(s)', n; end if;
end $store$;
alter table "pay_group" add constraint "pay_group__ck__b8eb6621" check (("payment_schedule" is null or store_json_valid("payment_schedule", '{"default":{"business_day":"PREVIOUS","frequency":"MONTHLY","non_working_weekdays":[0,6],"pay_cutoff_day":1,"pay_days":[25]},"kind":"json","shape":{"fields":{"business_day":{"kind":"enum","values":["NONE","PREVIOUS","NEXT"]},"frequency":{"kind":"enum","values":["MONTHLY","SEMI_MONTHLY","TEN_DAY"]},"non_working_weekdays":{"kind":"int","many":true,"max":6,"min":0},"pay_cutoff_day":{"default":1,"kind":"int","max":28,"min":1},"pay_days":{"kind":"int","many":true,"max":31,"min":1,"min_items":1}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:shift_pattern.shift_pattern__ck__21d60a06 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "shift_pattern" where (("pattern" is null or store_json_valid("pattern", ''{"fields":{"cycle":{"fields":{"shift_definition_id":{"kind":"ref","to":"shift_definition"}},"kind":"object","many":true,"optional":true},"days":{"fields":{"FRIDAY":{"kind":"ref","to":"shift_definition"},"MONDAY":{"kind":"ref","to":"shift_definition"},"SATURDAY":{"kind":"ref","to":"shift_definition"},"SUNDAY":{"kind":"ref","to":"shift_definition"},"THURSDAY":{"kind":"ref","to":"shift_definition"},"TUESDAY":{"kind":"ref","to":"shift_definition"},"WEDNESDAY":{"kind":"ref","to":"shift_definition"}},"kind":"object","optional":true}},"kind":"object"}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'shift_pattern__ck__21d60a06 refuses % existing row(s)', n; end if;
end $store$;
alter table "shift_pattern" add constraint "shift_pattern__ck__21d60a06" check (("pattern" is null or store_json_valid("pattern", '{"fields":{"cycle":{"fields":{"shift_definition_id":{"kind":"ref","to":"shift_definition"}},"kind":"object","many":true,"optional":true},"days":{"fields":{"FRIDAY":{"kind":"ref","to":"shift_definition"},"MONDAY":{"kind":"ref","to":"shift_definition"},"SATURDAY":{"kind":"ref","to":"shift_definition"},"SUNDAY":{"kind":"ref","to":"shift_definition"},"THURSDAY":{"kind":"ref","to":"shift_definition"},"TUESDAY":{"kind":"ref","to":"shift_definition"},"WEDNESDAY":{"kind":"ref","to":"shift_definition"}},"kind":"object","optional":true}},"kind":"object"}'::jsonb) is true));

-- step create:constraint:obligation.obligation__ck__a1b167be (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where ("kind" in (''DUTY'', ''EXIT_DUTY'', ''CONTRACT_RENEWAL'', ''RECOVERY'', ''ANNUAL_FILING'', ''ANNUAL_PARTICULARS'', ''SYNC_FAILURE'', ''TAKEN_BACK'')) is false' into n;
	if n > 0 then raise exception 'obligation__ck__a1b167be refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__a1b167be" check ("kind" in ('DUTY', 'EXIT_DUTY', 'CONTRACT_RENEWAL', 'RECOVERY', 'ANNUAL_FILING', 'ANNUAL_PARTICULARS', 'SYNC_FAILURE', 'TAKEN_BACK'));

-- step create:constraint:obligation.obligation__ck__b9a0fa8f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where ("state" in (''FULFILLED'', ''OPEN'', ''SUPERSEDED'', ''WAIVED'')) is false' into n;
	if n > 0 then raise exception 'obligation__ck__b9a0fa8f refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__b9a0fa8f" check ("state" in ('FULFILLED', 'OPEN', 'SUPERSEDED', 'WAIVED'));

-- step create:constraint:obligation.obligation__ck__1698d03e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "obligation" where (("state" is distinct from ''SUPERSEDED''::text or coalesce("kind" = any(array[''DUTY''::text, ''EXIT_DUTY''::text, ''CONTRACT_RENEWAL''::text]::text[]), false))) is false' into n;
	if n > 0 then raise exception 'obligation__ck__1698d03e refuses % existing row(s)', n; end if;
end $store$;
alter table "obligation" add constraint "obligation__ck__1698d03e" check (("state" is distinct from 'SUPERSEDED'::text or coalesce("kind" = any(array['DUTY'::text, 'EXIT_DUTY'::text, 'CONTRACT_RENEWAL'::text]::text[]), false)));

-- step create:constraint:payroll_run.payroll_run__ck__ec68b183 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "payroll_run" where (("people" is null or store_json_valid("people", ''{"kind":"ref","many":true,"optional":true,"to":"employee_profile"}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'payroll_run__ck__ec68b183 refuses % existing row(s)', n; end if;
end $store$;
alter table "payroll_run" add constraint "payroll_run__ck__ec68b183" check (("people" is null or store_json_valid("people", '{"kind":"ref","many":true,"optional":true,"to":"employee_profile"}'::jsonb) is true));

-- step create:constraint:payroll_run.payroll_run__ck__4b381e3a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "payroll_run" where ((coalesce("kind" = ''OFF_CYCLE''::text, false) or "people" is null)) is false' into n;
	if n > 0 then raise exception 'payroll_run__ck__4b381e3a refuses % existing row(s)', n; end if;
end $store$;
alter table "payroll_run" add constraint "payroll_run__ck__4b381e3a" check ((coalesce("kind" = 'OFF_CYCLE'::text, false) or "people" is null));

-- step replace:index:workplace_case_catalog_entry.workplace_case_catalog_entry__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "workplace_case_catalog_entry__gin__242392e1" on "workplace_case_catalog_entry" using gin (fus_search);

-- step replace:trigger:obligation.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "obligation" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED","SUPERSEDED"]},"SUPERSEDED":{"to":["OPEN"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- step replace:trigger:obligation.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "obligation" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"kind":["kind"],"occurrence_key":["occurrence_key"],"state":["state"],"tax_figures":["tax_figures"],"tax_inputs":["tax_inputs"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":["tax_figures","tax_inputs"],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = any(array[''WAIVED''::text, ''SUPERSEDED''::text]::text[]), false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED","SUPERSEDED"]},"SUPERSEDED":{"to":["OPEN"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- step replace:trigger:obligation.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "obligation" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"cases":["cases"],"due_on":["due_on"],"employee_id":["employee_id"],"employment_id":["employment_id"],"entity_id":["entity_id"],"evidence":["evidence"],"fulfilled_on":["fulfilled_on"],"kind":["kind"],"occurrence_key":["occurrence_key"],"state":["state"],"tax_figures":["tax_figures"],"tax_inputs":["tax_inputs"],"title":["title"],"waiver_reason":["waiver_reason"]},"key":["id"],"locks":[{"constraint":"obligation__lock__0b5cd795","except":["tax_figures","tax_inputs"],"name":"fulfilled_task","sql":"(coalesce(t.\"state\" = ''FULFILLED''::text, false))"},{"constraint":"obligation__lock__5b17b510","except":["waiver_reason","state"],"name":"waived_task","sql":"(coalesce(t.\"state\" = any(array[''WAIVED''::text, ''SUPERSEDED''::text]::text[]), false))"}],"parents":[],"states":{"state":{"initial":"OPEN","states":{"FULFILLED":{"to":[]},"OPEN":{"to":["FULFILLED","WAIVED","SUPERSEDED"]},"SUPERSEDED":{"to":["OPEN"]},"WAIVED":{"to":["OPEN"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payroll_run" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"people":["people"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payroll_run.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payroll_run" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"calculation":["calculation"],"entity_id":["entity_id"],"kind":["kind"],"pay_date":["pay_date"],"pay_group_id":["pay_group_id"],"people":["people"],"period":["period"],"salary_coverage":["salary_coverage"],"state":["state"]},"key":["id"],"locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"parents":[],"states":{"state":{"initial":"PREPARING","states":{"CLOSED":{"to":["PREPARING"]},"DRAFT":{"to":["PREPARING","CLOSED"]},"PREPARING":{"to":["DRAFT"]}}}}}');

-- step replace:trigger:payslip.store_statement_rules_insert (additive)
create trigger store_statement_rules_insert after insert on "payslip" referencing new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "payslip" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:payslip.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "payslip" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"basic_earnings":["basic_earnings"],"breakdown":["breakdown"],"employee_id":["employee_id"],"employee_statutory":["employee_statutory"],"employer_cost":["employer_cost"],"employment_id":["employment_id"],"entity_id":["entity_id"],"gross_earnings":["gross_earnings"],"net_pay":["net_pay"],"payroll_run_id":["payroll_run_id"],"period":["period"],"tax_withheld":["tax_withheld"],"total_deductions":["total_deductions"]},"key":["id"],"locks":[],"parents":[{"column":"payroll_run_id","key":"id","locks":[{"constraint":"payroll_run__lock__23d790e1","except":["state","calculation"],"name":"closed_run","sql":"(coalesce(t.\"state\" = ''CLOSED''::text, false))"}],"relation":"payslips","table":"payroll_run","type":"uuid"}],"states":{}}');

-- step replace:trigger:statutory_finding.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "statutory_finding" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"announced_on":["announced_on"],"check_by":["check_by"],"families":["families"],"fit":["fit"],"instrument_key":["instrument_key"],"jurisdiction_code":["jurisdiction_code"],"missing":["missing"],"notes":["notes"],"research_run_id":["research_run_id"],"source_quote":["source_quote"],"source_urls":["source_urls"],"status":["status"],"summary":["summary"],"title":["title"]},"key":["id"],"locks":[{"constraint":"statutory_finding__lock__e58aad66","except":["status","notes"],"name":"confirmed_finding","sql":"(coalesce(t.\"status\" = ''CONFIRMED''::text, false))"},{"constraint":"statutory_finding__lock__943c1d92","except":[],"name":"decided_finding","sql":"(coalesce(t.\"status\" = ''REJECTED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}}}}');

-- step replace:trigger:statutory_finding.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "statutory_finding" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"announced_on":["announced_on"],"check_by":["check_by"],"families":["families"],"fit":["fit"],"instrument_key":["instrument_key"],"jurisdiction_code":["jurisdiction_code"],"missing":["missing"],"notes":["notes"],"research_run_id":["research_run_id"],"source_quote":["source_quote"],"source_urls":["source_urls"],"status":["status"],"summary":["summary"],"title":["title"]},"key":["id"],"locks":[{"constraint":"statutory_finding__lock__e58aad66","except":["status","notes"],"name":"confirmed_finding","sql":"(coalesce(t.\"status\" = ''CONFIRMED''::text, false))"},{"constraint":"statutory_finding__lock__943c1d92","except":[],"name":"decided_finding","sql":"(coalesce(t.\"status\" = ''REJECTED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"CONFIRMED":{"to":["REJECTED"]},"PROPOSED":{"to":["CONFIRMED","REJECTED"]},"REJECTED":{"to":[]}}}}}');

-- step replace:trigger:statutory_source.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "statutory_source" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"family":["family"],"jurisdiction_code":["jurisdiction_code"],"notes":["notes"],"origin":["origin"],"replaces_url":["replaces_url"],"research_run_id":["research_run_id"],"status":["status"],"title":["title"],"url":["url"]},"key":["id"],"locks":[{"constraint":"statutory_source__lock__1ead6ebb","except":["status","notes"],"name":"retired_source","sql":"(coalesce(t.\"status\" = ''RETIRED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"ACTIVE":{"to":["RETIRED"]},"PROPOSED":{"to":["ACTIVE","RETIRED"]},"RETIRED":{"to":["ACTIVE"]}}}}}');

-- step replace:trigger:statutory_source.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "statutory_source" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"family":["family"],"jurisdiction_code":["jurisdiction_code"],"notes":["notes"],"origin":["origin"],"replaces_url":["replaces_url"],"research_run_id":["research_run_id"],"status":["status"],"title":["title"],"url":["url"]},"key":["id"],"locks":[{"constraint":"statutory_source__lock__1ead6ebb","except":["status","notes"],"name":"retired_source","sql":"(coalesce(t.\"status\" = ''RETIRED''::text, false))"}],"parents":[],"states":{"status":{"initial":"PROPOSED","states":{"ACTIVE":{"to":["RETIRED"]},"PROPOSED":{"to":["ACTIVE","RETIRED"]},"RETIRED":{"to":["ACTIVE"]}}}}}');

-- step replace:engine:audit:payroll_run (additive)
drop trigger if exists fus_audit on "payroll_run";
create trigger fus_audit after insert or update or delete on "payroll_run" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["entity_id","entity"],["pay_group_id","pay_group"],["people","employee_profile"]]');

-- step replace:engine:audit:statutory_finding (additive)
drop trigger if exists fus_audit on "statutory_finding";
create trigger fus_audit after insert or update or delete on "statutory_finding" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
