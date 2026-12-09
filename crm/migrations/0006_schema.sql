-- 0006_schema.sql: 7 step(s), from 91566da043992b6f4994d74a7063a0091ad2bbb7238cb936d226b11937636eb0 to e892905c304d6b3f3425cb592d46a20c879e40d5f2d6fe86cc0cb5ce06067a61.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step create:function:fus_record_label_message_filing_fd0a9441 (additive)
create or replace function "fus_record_label_message_filing_fd0a9441"() returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (to_jsonb('Message filing'::text) #>> '{}') AS value FROM (SELECT jsonb_build_object() AS j FROM (SELECT 1 AS unused) label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:message_filing (additive)
create table "message_filing" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"scope" text default 'workspace'::text not null,
	"filed_through" int default '0'::int not null,
	"fus_record_label" text generated always as ("fus_record_label_message_filing_fd0a9441"()) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_message_filing_fd0a9441"(), ''))) stored,
	constraint "message_filing__ck__d6588134" check ("scope" in ('workspace')),
	constraint "message_filing__ck__ad20e777" check ("filed_through" >= 0),
	constraint "message_filing__uq__082d6ef7" unique ("scope")
);

-- step create:history:schema:message_filing (additive)
select fus_history_register('message_filing','{"audit":true,"fields":{"filed_through":{"default":0,"kind":"int","min":0},"scope":{"default":"workspace","hidden":true,"kind":"enum","values":["workspace"]}},"record_label":"''Message filing''","unique":[{"fields":["scope"],"import_key":true,"name":"one_message_filing"}]}'::jsonb);

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','agreement_settings','apollo_contacts','approval_request','calendar_entries','cohort_members','cohorts','companies','contacts','issues','meeting_recordings','meeting_speakers','message_filing','notes','offering_settings','outreach_settings','potential_projects','products','project_documents','projects','sequences','signed_documents','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','tasks','template_documents']::text[]));

-- step create:trigger:message_filing.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "message_filing" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:message_filing.message_filing__gin__242392e1 (additive)
create index "message_filing__gin__242392e1" on "message_filing" using gin (fus_search);

-- step create:engine:audit:message_filing (additive)
drop trigger if exists fus_audit on "message_filing";
create trigger fus_audit after insert or update or delete on "message_filing" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
