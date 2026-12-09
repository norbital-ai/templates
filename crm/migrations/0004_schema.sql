-- 0004_schema.sql: 7 step(s), from 4724abf97d10d2bec865a734980aaf29a96e60383a19a9c69f350804e0efdef5 to 6b3e865e9f6f09b8722bc1be42eaab0c3946d3c8981d091d3f12bdcc7aded95b.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_apollo_contacts_a08bec4d (additive)
create or replace function "fus_record_label_apollo_contacts_a08bec4d"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['company']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('company', to_jsonb("company")) AS j FROM (SELECT $1 AS "company") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:apollo_contacts (additive)
create table "apollo_contacts" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"company" text not null,
	"domain" text,
	"website" text,
	"industry" text,
	"full_name" text,
	"job_title" text,
	"email" text,
	"phone" text,
	"fus_record_label" text generated always as ("fus_record_label_apollo_contacts_a08bec4d"("company")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_apollo_contacts_a08bec4d"("company"), ''))) stored
);

-- step create:history:schema:apollo_contacts (additive)
select fus_history_register('apollo_contacts','{"audit":true,"fields":{"company":{"kind":"text"},"domain":{"kind":"text","optional":true},"email":{"kind":"text","optional":true},"full_name":{"kind":"text","optional":true},"industry":{"kind":"text","optional":true},"job_title":{"kind":"text","optional":true},"phone":{"kind":"text","optional":true},"website":{"kind":"text","optional":true}},"record_label":"record.company"}'::jsonb);

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','agreement_settings','apollo_contacts','approval_request','calendar_entries','cohort_members','cohorts','companies','contacts','issues','meeting_recordings','meeting_speakers','notes','offering_settings','outreach_settings','potential_projects','products','project_documents','projects','sequences','signed_documents','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','tasks','template_documents']::text[]));

-- step create:trigger:apollo_contacts.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "apollo_contacts" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:apollo_contacts.apollo_contacts__gin__242392e1 (additive)
create index "apollo_contacts__gin__242392e1" on "apollo_contacts" using gin (fus_search);

-- step create:engine:audit:apollo_contacts (additive)
drop trigger if exists fus_audit on "apollo_contacts";
create trigger fus_audit after insert or update or delete on "apollo_contacts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
