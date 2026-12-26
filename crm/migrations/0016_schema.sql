-- 0016_schema.sql: 82 step(s), from 6d5a34b614dde58e562fa79f9d02cc78d75b29e8eff20fdea62f74d677e3cddb to 429c34af668d5d3e54e675c5811f7d32edf9be78dc6af26b1cb3e312208715a5.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step create:function:fus_record_label_workspace_settings_8c81725d (additive)
create or replace function "fus_record_label_workspace_settings_8c81725d"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['seller_name']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['seller_name']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN coalesce((label_row.j #> ARRAY['seller_name']), 'null'::jsonb) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['seller_name']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['seller_name']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN to_jsonb('Workspace settings'::text) ELSE 'null'::jsonb END) #>> '{}') AS value FROM (SELECT jsonb_build_object('seller_name', to_jsonb("seller_name")) AS j FROM (SELECT $1 AS "seller_name") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:workspace_settings (additive)
create table "workspace_settings" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"scope" text default 'workspace'::text not null,
	"seller_name" text,
	"offering_summary" text,
	"research_focus" text,
	"projects_prompt" text,
	"email_guidance" text default '- Write 80 to 150 words in plain, friendly language, to the contact by first name.
- Open with one specific thing the research found about the company.
- Offer the one or two products or services that fit it best, and say what each would do for the contact.
- Ask for one small next step, such as a short call.
- Sign off with the sender’s name and the seller’s company.'::text not null,
	"sender_name" text,
	"apollo_projects_variable" text default '{{potential_projects}}'::text not null,
	"apollo_field_id" text,
	"fus_record_label" text generated always as ("fus_record_label_workspace_settings_8c81725d"("seller_name")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_workspace_settings_8c81725d"("seller_name"), ''))) stored,
	constraint "workspace_settings__ck__d6588134" check ("scope" in ('workspace')),
	constraint "workspace_settings__uq__af546d87" unique ("scope") deferrable initially immediate
);

-- step create:column:calendar_entries.etag (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" add column "etag" text;

-- step create:column:calendar_entries.norbital_activity (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" add column "norbital_activity" text;

-- step create:column:calendar_entries.organizer_email (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" add column "organizer_email" text;

-- step create:column:calendar_entries.attendee_emails (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" add column "attendee_emails" text[];

-- step data:workspace_settings.backfill (additive)
insert into "workspace_settings" (
	"id", "created_at", "created_by", "updated_at", "updated_by",
	"scope", "seller_name", "offering_summary", "research_focus",
	"projects_prompt", "email_guidance", "sender_name",
	"apollo_projects_variable", "apollo_field_id"
)
select
	coalesce(o."id", r."id"),
	coalesce(o."created_at", r."created_at"),
	coalesce(o."created_by", r."created_by"),
	greatest(o."updated_at", r."updated_at"),
	coalesce(r."updated_by", o."updated_by"),
	'workspace',
	o."seller_name",
	o."offering_summary",
	o."research_focus",
	r."projects_prompt",
	coalesce(r."email_guidance", '- Write 80 to 150 words in plain, friendly language, to the contact by first name.
- Open with one specific thing the research found about the company.
- Offer the one or two products or services that fit it best, and say what each would do for the contact.
- Ask for one small next step, such as a short call.
- Sign off with the sender’s name and the seller’s company.'),
	r."sender_name",
	coalesce(r."apollo_projects_variable", '{{potential_projects}}'),
	r."apollo_field_id"
from "offering_settings" o
full outer join "outreach_settings" r on r."scope" = o."scope"
where not exists (select 1 from "workspace_settings");

-- step data:calendar_entries.backfill (additive)
update "calendar_entries"
set
	"etag" = nullif("source_event"->>'etag', ''),
	"norbital_activity" = nullif("source_event"->'extendedProperties'->'private'->>'norbital_activity', ''),
	"organizer_email" = case
		when coalesce(("source_event"->'organizer'->>'self')::boolean, false) then null
		else lower(nullif(btrim("source_event"->'organizer'->>'email'), ''))
	end,
	"attendee_emails" = (
		select coalesce(array_agg(email order by place), '{}')
		from (
			select lower(btrim(a.value->>'email')) as email, min(a.place) as place
			from jsonb_array_elements(coalesce(nullif("source_event"->'attendees', 'null'::jsonb), '[]'::jsonb)) with ordinality a(value, place)
			where coalesce((a.value->>'self')::boolean, false) = false
				and coalesce(a.value->>'responseStatus', '') <> 'declined'
				and nullif(btrim(a.value->>'email'), '') is not null
			group by 1
		) guests
	)
where "source_event" is not null;

-- step data:meeting_recordings.backfill (additive)
insert into "meeting_recordings" (
	"id", "created_at", "created_by", "updated_at", "updated_by",
	"meeting", "title", "audio", "transcription", "transcription_error"
)
select
	gen_random_uuid(),
	a."created_at",
	a."created_by",
	a."updated_at",
	a."updated_by",
	a."id",
	a."recording"->>'name',
	a."recording",
	case when a."transcription" = 'none' then 'failed' else a."transcription" end,
	case when a."transcription" = 'none' then 'This recording was never transcribed.' else a."transcription_error" end
from "activities" a
where a."recording" is not null
	and not exists (
		select 1 from "meeting_recordings" mr
		where mr."meeting" = a."id" and mr."audio"->>'id' = a."recording"->>'id'
	);

-- a voice note still waiting for its transcript is classified without one, as a failed transcription is
update "activities"
set
	"detail" = concat_ws(E'\n', nullif(btrim("detail"), ''), '[voice note — transcription failed]'),
	"classification" = 'pending'
where "recording" is not null
	and "kind" = 'message'
	and "transcription" = 'none'
	and "classification" is null;

-- a file is read through the field it was uploaded to
update "sys_file" set "field" = 'meeting_recordings.audio' where "field" = 'activities.recording';

-- step data:companies.nda_required.backfill (additive)
update "companies"
set "notes" = concat_ws(E'\n\n', nullif(btrim("notes"), ''), 'NDA required.')
where "nda_required" is true
	and strpos(coalesce("notes", ''), 'NDA required.') = 0;

-- step data:notes.backfill (additive)
insert into "activities" (
	"id", "created_at", "created_by", "updated_at", "updated_by",
	"kind", "subject", "detail", "occurred_at"
)
select
	n."id",
	n."created_at",
	n."created_by",
	n."updated_at",
	n."updated_by",
	'note',
	n."title",
	n."body",
	n."created_at"
from "notes" n
where not exists (select 1 from "activities" a where a."id" = n."id");

-- step drop:trigger:notes.store_row_rules (additive)
drop trigger if exists store_row_rules on "notes";

-- step drop:index:notes.notes__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "notes__gin__242392e1";

-- step drop:trigger:offering_settings.store_row_rules (additive)
drop trigger if exists store_row_rules on "offering_settings";

-- step drop:index:offering_settings.offering_settings__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "offering_settings__gin__242392e1";

-- step drop:trigger:outreach_settings.store_row_rules (additive)
drop trigger if exists store_row_rules on "outreach_settings";

-- step drop:index:outreach_settings.outreach_settings__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "outreach_settings__gin__242392e1";

-- step drop:constraint:activities.activities__ck__3f003fb0 (additive)
-- operational risk: access-exclusive-lock
alter table "activities" drop constraint if exists "activities__ck__3f003fb0";

-- step drop:constraint:activities.activities__ck__c13ed51f (additive)
-- operational risk: access-exclusive-lock
alter table "activities" drop constraint if exists "activities__ck__c13ed51f";

-- step drop:constraint:calendar_entries.calendar_entries__ck__f0f4a2ad (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" drop constraint if exists "calendar_entries__ck__f0f4a2ad";

-- step drop:constraint:offering_settings.offering_settings__ck__d6588134 (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop constraint if exists "offering_settings__ck__d6588134";

-- step drop:constraint:offering_settings.offering_settings__uq__af546d87 (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop constraint if exists "offering_settings__uq__af546d87";

-- step drop:constraint:outreach_settings.outreach_settings__ck__c646736e (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop constraint if exists "outreach_settings__ck__c646736e";

-- step drop:constraint:outreach_settings.outreach_settings__ck__d6588134 (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop constraint if exists "outreach_settings__ck__d6588134";

-- step drop:constraint:outreach_settings.outreach_settings__uq__af546d87 (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop constraint if exists "outreach_settings__uq__af546d87";

-- step drop:constraint:potential_projects.potential_projects__ck__c646736e (additive)
-- operational risk: access-exclusive-lock
alter table "potential_projects" drop constraint if exists "potential_projects__ck__c646736e";

-- step drop:notNull:activities.transcription (additive)
-- operational risk: access-exclusive-lock
alter table "activities" alter column "transcription" drop not null;

-- step drop:notNull:calendar_entries.source_event (additive)
-- operational risk: access-exclusive-lock
alter table "calendar_entries" alter column "source_event" drop not null;

-- step drop:notNull:notes.title (additive)
-- operational risk: access-exclusive-lock
alter table "notes" alter column "title" drop not null;

-- step drop:notNull:offering_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" alter column "scope" drop not null;

-- step drop:notNull:outreach_settings.apollo_projects_variable (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "apollo_projects_variable" drop not null;

-- step drop:notNull:outreach_settings.email_guidance (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "email_guidance" drop not null;

-- step drop:notNull:outreach_settings.projects_prompt (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "projects_prompt" drop not null;

-- step drop:notNull:outreach_settings.prompt_version (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "prompt_version" drop not null;

-- step drop:notNull:outreach_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "scope" drop not null;

-- step drop:default:activities.transcription (additive)
-- operational risk: access-exclusive-lock
alter table "activities" alter column "transcription" drop default;

-- step drop:default:offering_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" alter column "scope" drop default;

-- step drop:default:outreach_settings.apollo_projects_variable (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "apollo_projects_variable" drop default;

-- step drop:default:outreach_settings.email_guidance (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "email_guidance" drop default;

-- step drop:default:outreach_settings.prompt_version (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "prompt_version" drop default;

-- step drop:default:outreach_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" alter column "scope" drop default;

-- step drop:column:activities.recording (destructive)
-- accept: drop:column:activities.recording
-- operational risk: access-exclusive-lock
alter table "activities" drop column if exists "recording" cascade;

-- step drop:column:activities.transcription (destructive)
-- accept: drop:column:activities.transcription
-- operational risk: access-exclusive-lock
alter table "activities" drop column if exists "transcription" cascade;

-- step drop:column:activities.transcription_error (destructive)
-- accept: drop:column:activities.transcription_error
-- operational risk: access-exclusive-lock
alter table "activities" drop column if exists "transcription_error" cascade;

-- step drop:column:calendar_entries.source_event (destructive)
-- accept: drop:column:calendar_entries.source_event
-- operational risk: access-exclusive-lock
alter table "calendar_entries" drop column if exists "source_event" cascade;

-- step drop:column:companies.nda_required (destructive)
-- accept: drop:column:companies.nda_required
-- operational risk: access-exclusive-lock
alter table "companies" drop column if exists "nda_required" cascade;

-- step drop:column:notes.body (destructive)
-- accept: drop:column:notes.body
-- operational risk: access-exclusive-lock
alter table "notes" drop column if exists "body" cascade;

-- step drop:column:notes.title (destructive)
-- accept: drop:column:notes.title
-- operational risk: access-exclusive-lock
alter table "notes" drop column if exists "title" cascade;

-- step drop:column:notes.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "notes" drop column if exists "fus_record_label" cascade;

-- step drop:column:notes.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "notes" drop column if exists fus_search cascade;

-- step drop:column:offering_settings.offering_summary (destructive)
-- accept: drop:column:offering_settings.offering_summary
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists "offering_summary" cascade;

-- step drop:column:offering_settings.research_focus (destructive)
-- accept: drop:column:offering_settings.research_focus
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists "research_focus" cascade;

-- step drop:column:offering_settings.scope (destructive)
-- accept: drop:column:offering_settings.scope
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists "scope" cascade;

-- step drop:column:offering_settings.seller_name (destructive)
-- accept: drop:column:offering_settings.seller_name
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists "seller_name" cascade;

-- step drop:column:offering_settings.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists "fus_record_label" cascade;

-- step drop:column:offering_settings.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "offering_settings" drop column if exists fus_search cascade;

-- step drop:column:outreach_settings.apollo_field_id (destructive)
-- accept: drop:column:outreach_settings.apollo_field_id
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "apollo_field_id" cascade;

-- step drop:column:outreach_settings.apollo_projects_variable (destructive)
-- accept: drop:column:outreach_settings.apollo_projects_variable
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "apollo_projects_variable" cascade;

-- step drop:column:outreach_settings.email_guidance (destructive)
-- accept: drop:column:outreach_settings.email_guidance
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "email_guidance" cascade;

-- step drop:column:outreach_settings.projects_prompt (destructive)
-- accept: drop:column:outreach_settings.projects_prompt
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "projects_prompt" cascade;

-- step drop:column:outreach_settings.prompt_version (destructive)
-- accept: drop:column:outreach_settings.prompt_version
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "prompt_version" cascade;

-- step drop:column:outreach_settings.scope (destructive)
-- accept: drop:column:outreach_settings.scope
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "scope" cascade;

-- step drop:column:outreach_settings.sender_name (destructive)
-- accept: drop:column:outreach_settings.sender_name
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "sender_name" cascade;

-- step drop:column:outreach_settings.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists "fus_record_label" cascade;

-- step drop:column:outreach_settings.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" drop column if exists fus_search cascade;

-- step drop:column:potential_projects.prompt_version (destructive)
-- accept: drop:column:potential_projects.prompt_version
-- operational risk: access-exclusive-lock
alter table "potential_projects" drop column if exists "prompt_version" cascade;

-- step drop:table:notes (destructive)
-- accept: drop:table:notes
-- operational risk: access-exclusive-lock
drop table if exists "notes" cascade;

-- step drop:table:offering_settings (destructive)
-- accept: drop:table:offering_settings
-- operational risk: access-exclusive-lock
drop table if exists "offering_settings" cascade;

-- step drop:table:outreach_settings (destructive)
-- accept: drop:table:outreach_settings
-- operational risk: access-exclusive-lock
drop table if exists "outreach_settings" cascade;

-- step drop:function:fus_record_label_notes_5885c30b (additive)
drop function if exists "fus_record_label_notes_5885c30b"(text) cascade;

-- step drop:function:fus_record_label_offering_settings_47e8d36b (additive)
drop function if exists "fus_record_label_offering_settings_47e8d36b"(text) cascade;

-- step drop:function:fus_record_label_outreach_settings_13b8e9dd (additive)
drop function if exists "fus_record_label_outreach_settings_13b8e9dd"() cascade;

-- step replace:history:schema:calendar_entries (additive)
select fus_history_register('calendar_entries','{"audit":true,"fields":{"account":{"kind":"ref","to":"sys_integration","where":{"integration":{"eq":"google_calendar"}}},"attendee_emails":{"hidden":true,"kind":"text","many":true,"optional":true},"calendar_id":{"hidden":true,"kind":"text"},"description":{"kind":"text","optional":true},"end_at":{"kind":"instant","optional":true},"end_on":{"kind":"date","optional":true},"end_zone":{"kind":"text","optional":true},"etag":{"hidden":true,"kind":"text","optional":true},"event_status":{"kind":"enum","values":["confirmed","tentative","cancelled"]},"external_id":{"hidden":true,"kind":"text"},"location":{"kind":"text","optional":true},"norbital_activity":{"hidden":true,"kind":"text","optional":true},"organizer_email":{"hidden":true,"kind":"text","optional":true},"source_user":{"kind":"ref","to":"sys_user"},"start_at":{"kind":"instant","optional":true},"start_on":{"kind":"date","optional":true},"start_zone":{"kind":"text","optional":true},"subject":{"kind":"text"},"web_url":{"kind":"text","optional":true}},"indexes":[{"on":["source_user","start_at"]},{"on":["source_user","start_on"]},{"on":["calendar_id","external_id"]},{"on":["organizer_email"]}],"record_label":"record.subject","search":{"text":["subject","description","location"]},"unique":[{"fields":["account","calendar_id","external_id"],"import_key":true,"name":"one_entry_per_event"}]}'::jsonb);

-- step replace:history:schema:companies (additive)
select fus_history_register('companies','{"audit":true,"computed":{"company_key":{"expr":{"trim":{"regex_replace":[{"trim":{"regex_replace":[{"regex_replace":[{"lower":{"field":"name"}},"&"," and "]},"[^0-9a-zÀ-￿]+"," "]}},"( (private|pte|pvt|public|limited|ltd|sdn|bhd|berhad|inc|incorporated|llc|llp|lp|plc|pty|corp|corporation|co|company|gmbh|ag|sa|bv|nv|tbk|pt|jsc))+$",""]}},"kind":"text"},"uen_key":{"expr":{"upper":{"regex_replace":[{"field":"uen"},"[^A-Za-z0-9]",""]}},"kind":"text"}},"fields":{"address":{"kind":"text","optional":true},"description":{"kind":"text","optional":true},"domain":{"kind":"text","optional":true},"follow_up_days":{"default":7,"kind":"int","max":90,"min":1},"industry":{"kind":"text","optional":true},"job_count":{"kind":"count","of":"projects"},"manual_fields":{"hidden":true,"kind":"enum","many":true,"optional":true,"values":["industry","description"]},"name":{"kind":"text"},"notes":{"format":"markdown","kind":"text","optional":true},"owner":{"default":{"var":"actor.id"},"kind":"ref","optional":true,"to":"sys_user"},"preferences":{"kind":"json","optional":true,"shape":{"fields":{"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"preference":{"kind":"text"},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"topic":{"kind":"text"}},"kind":"object","many":true}},"profile_error":{"kind":"text","optional":true},"profiled_at":{"kind":"instant","optional":true},"progress":{"kind":"enum","optional":true,"values":["in_progress","maintenance"]},"region":{"kind":"text","optional":true},"research":{"format":"markdown","kind":"text","optional":true},"research_error":{"kind":"text","optional":true},"researched_at":{"kind":"instant","optional":true},"source":{"default":"manual","kind":"enum","values":["manual","csv","apollo"]},"stage":{"initial":"lead","kind":"state","states":{"client":{"to":["qualified"]},"lead":{"to":["qualified","client","lost"]},"lost":{"to":["lead","client"]},"qualified":{"to":["lead","client","lost"]}}},"uen":{"kind":"text","optional":true},"use_cases":{"kind":"text","many":true,"optional":true},"website":{"kind":"text","optional":true}},"indexes":[{"on":["stage"]}],"record_label":"record.name","search":{"text":["name","uen","domain"]},"unique":[{"fields":["company_key"],"name":"one_company"},{"fields":["domain"],"name":"one_company_per_domain"},{"fields":["uen_key"],"name":"one_company_per_uen"}]}'::jsonb);

-- step replace:history:schema:contacts (additive)
select fus_history_register('contacts','{"audit":true,"check":{"signatory_needs_customer":{"or":[{"company_signatory":{"eq":false}},{"company_id":{"is_null":false}}]}},"computed":{"discord_key":{"expr":{"lower":{"regex_replace":[{"trim":{"field":"discord"}},"^(discord:)?@?","discord:"]}},"kind":"text"},"email_key":{"expr":{"lower":{"field":"email"}},"kind":"text"},"phone_key":{"expr":{"regex_replace":[{"field":"phone"},"\\D",""]},"kind":"text"},"slack_key":{"expr":{"lower":{"regex_replace":[{"trim":{"field":"slack"}},"^(slack:)?@?","slack:"]}},"kind":"text"},"telegram_key":{"expr":{"lower":{"regex_replace":[{"trim":{"field":"telegram"}},"^@?","@"]}},"kind":"text"}},"fields":{"angle":{"format":"markdown","kind":"text","optional":true},"company_id":{"inverse":"contacts","kind":"ref","optional":true,"to":"companies"},"company_signatory":{"default":false,"kind":"bool"},"discord":{"kind":"text","optional":true},"email":{"kind":"text","optional":true},"full_name":{"kind":"text"},"is_primary":{"kind":"bool","optional":true},"job_title":{"kind":"text","optional":true},"notes":{"kind":"text","optional":true},"phone":{"kind":"text","optional":true},"seniority":{"kind":"enum","optional":true,"values":["owner","manager","staff"]},"slack":{"kind":"text","optional":true},"telegram":{"kind":"text","optional":true},"voice_consent_at":{"kind":"instant","optional":true},"voice_embedding":{"dim":512,"kind":"vector","metric":"cosine","optional":true},"voice_enrolled_at":{"kind":"instant","optional":true},"voice_last_match_at":{"kind":"instant","optional":true},"voice_samples":{"default":0,"kind":"int","min":0}},"indexes":[{"on":["email_key"]},{"on":["phone_key"]},{"on":["telegram_key"]},{"on":["slack_key"]},{"on":["discord_key"]}],"record_label":"record.full_name","search":{"text":["full_name","email","phone","company_id"]},"unique":[{"fields":["email_key"],"name":"one_contact_per_email"},{"fields":["company_id"],"name":"one_signatory_per_company","where":{"company_signatory":{"eq":true}}}]}'::jsonb);

-- step replace:history:schema:potential_projects (additive)
select fus_history_register('potential_projects','{"audit":true,"fields":{"company":{"inverse":"potential_projects","kind":"ref","on_delete":"cascade","to":"companies"},"rank":{"default":1,"kind":"int","min":1},"status":{"default":"proposed","kind":"enum","values":["proposed","kept","discarded"]},"summary":{"kind":"text"}},"indexes":[{"on":["company","rank"]}],"record_label":"record.summary"}'::jsonb);

-- step replace:history:schema:activities (additive)
select fus_history_register('activities','{"audit":true,"fields":{"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"attendees":{"kind":"text","many":true,"optional":true},"calendar_account":{"kind":"ref","optional":true,"to":"sys_integration","where":{"integration":{"eq":"google_calendar"}}},"calendar_etag":{"hidden":true,"kind":"text","optional":true},"calendar_id":{"hidden":true,"kind":"text","optional":true},"calendar_manual":{"default":false,"kind":"bool"},"calendar_notify":{"default":false,"kind":"bool"},"calendar_revision":{"default":0,"hidden":true,"kind":"int"},"calendar_status":{"kind":"enum","optional":true,"values":["confirmed","tentative","cancelled"]},"classification":{"kind":"enum","optional":true,"values":["pending","useful","ignored","review"]},"classified_at":{"kind":"instant","optional":true},"classified_by":{"kind":"enum","optional":true,"values":["hard_filter","model","manual","calendar"]},"company":{"inverse":"activities","kind":"ref","optional":true,"to":"companies"},"contact_id":{"inverse":"activities","kind":"ref","optional":true,"to":"contacts"},"detail":{"format":"markdown","kind":"text","optional":true},"direction":{"kind":"enum","optional":true,"values":["inbound","outbound"]},"external_id":{"hidden":true,"kind":"text","optional":true},"handle":{"kind":"text","optional":true},"happened_on":{"kind":"date","optional":true},"kind":{"default":"note","kind":"enum","values":["note","recording","call","message","meeting","milestone"]},"location":{"kind":"text","optional":true},"notes":{"format":"markdown","kind":"text","optional":true},"notes_at":{"kind":"instant","optional":true},"occurred_at":{"default":{"var":"now"},"kind":"instant"},"owner":{"default":{"var":"actor.id"},"kind":"ref","optional":true,"to":"sys_user"},"project_id":{"inverse":"activities","kind":"ref","optional":true,"to":"projects"},"reason":{"kind":"text","optional":true},"scheduled_end_at":{"kind":"instant","optional":true},"scheduled_end_on":{"kind":"date","optional":true},"scheduled_start_at":{"kind":"instant","optional":true},"scheduled_start_on":{"kind":"date","optional":true},"source_calendar":{"inverse":"crm_activities","kind":"ref","on_delete":"set_null","optional":true,"to":"calendar_entries"},"source_key":{"hidden":true,"kind":"text","optional":true},"source_message":{"inverse":"crm_activities","kind":"ref","optional":true,"to":"sys_message"},"source_seq":{"hidden":true,"kind":"int","optional":true},"source_user":{"kind":"ref","optional":true,"to":"sys_user"},"status":{"initial":"open","kind":"state","states":{"cancelled":{"to":["open"]},"done":{"to":["open"]},"open":{"to":["done","cancelled"]}}},"subject":{"kind":"text"},"thread_key":{"hidden":true,"kind":"text","optional":true},"transport":{"kind":"text","optional":true}},"indexes":[{"on":["occurred_at"]},{"on":["kind","status"]},{"on":["classification","source_seq"]},{"on":["source_user","occurred_at"]},{"on":["source_key","thread_key","occurred_at"]}],"record_label":"record.subject","search":{"text":["subject","detail","handle","company","project_id"]},"unique":[{"fields":["source_key","external_id"],"name":"one_activity_per_external_message","where":{"external_id":{"is_null":false},"source_calendar":{"is_null":true},"source_key":{"is_null":false}}},{"fields":["source_message"],"name":"one_activity_per_native_message"},{"fields":["source_calendar","external_id"],"name":"one_activity_per_calendar_event","where":{"external_id":{"is_null":false},"source_calendar":{"is_null":false}}}]}'::jsonb);

-- step create:history:schema:workspace_settings (additive)
select fus_history_register('workspace_settings','{"audit":true,"fields":{"apollo_field_id":{"hidden":true,"kind":"text","optional":true},"apollo_projects_variable":{"default":"{{potential_projects}}","kind":"text"},"email_guidance":{"default":"- Write 80 to 150 words in plain, friendly language, to the contact by first name.\n- Open with one specific thing the research found about the company.\n- Offer the one or two products or services that fit it best, and say what each would do for the contact.\n- Ask for one small next step, such as a short call.\n- Sign off with the sender’s name and the seller’s company.","format":"markdown","kind":"text"},"offering_summary":{"format":"markdown","kind":"text","optional":true},"projects_prompt":{"format":"markdown","kind":"text","optional":true},"research_focus":{"format":"markdown","kind":"text","optional":true},"scope":{"default":"workspace","hidden":true,"kind":"enum","values":["workspace"]},"seller_name":{"kind":"text","optional":true},"sender_name":{"kind":"text","optional":true}},"record_label":"record.seller_name != null ? record.seller_name : \"Workspace settings\"","unique":[{"fields":["scope"],"name":"one_workspace_settings"}]}'::jsonb);

-- step create:constraint:calendar_entries.calendar_entries__ck__ff3799a6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "calendar_entries" where (not jsonb_path_exists(to_jsonb("attendee_emails"), ''strict $[*] ? (@.type() != "string")'')) is false' into n;
	if n > 0 then raise exception 'calendar_entries__ck__ff3799a6 refuses % existing row(s)', n; end if;
end $store$;
alter table "calendar_entries" add constraint "calendar_entries__ck__ff3799a6" check (not jsonb_path_exists(to_jsonb("attendee_emails"), 'strict $[*] ? (@.type() != "string")'));

-- step create:constraint:contacts.contacts__ex__7a961294 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "contacts" where "company_id" is not null and (coalesce("company_signatory" = true, false)) group by "company_id" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'contacts__ex__7a961294 refuses % existing row(s)', n; end if;
end $store$;
alter table "contacts" add constraint "contacts__ex__7a961294" exclude using btree ("company_id" with =) where (coalesce("company_signatory" = true, false)) deferrable initially immediate;

-- step create:constraint:contacts.contacts__ck__37cce5fe (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "contacts" where ((coalesce("company_signatory" = false, false) or "company_id" is not null)) is false' into n;
	if n > 0 then raise exception 'contacts__ck__37cce5fe refuses % existing row(s)', n; end if;
end $store$;
alter table "contacts" add constraint "contacts__ck__37cce5fe" check ((coalesce("company_signatory" = false, false) or "company_id" is not null));

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','apollo_contacts','approval_request','calendar_entries','cohort_members','cohorts','companies','contacts','issues','meeting_recordings','meeting_speakers','message_filing','potential_projects','products','project_documents','projects','sequences','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','tasks','workspace_settings']::text[]));

-- step create:index:calendar_entries.calendar_entries__gin__e0cc7336 (additive)
-- operational risk: writes-blocked, table-scan
create index "calendar_entries__gin__e0cc7336" on "calendar_entries" using gin ("attendee_emails");

-- step create:index:calendar_entries.calendar_entries__ix__a78b52fd (additive)
-- operational risk: writes-blocked, table-scan
create index "calendar_entries__ix__a78b52fd" on "calendar_entries" ("organizer_email");

-- step create:trigger:workspace_settings.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "workspace_settings" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:workspace_settings.workspace_settings__gin__242392e1 (additive)
create index "workspace_settings__gin__242392e1" on "workspace_settings" using gin (fus_search);

-- step create:engine:audit:workspace_settings (additive)
drop trigger if exists fus_audit on "workspace_settings";
create trigger fus_audit after insert or update or delete on "workspace_settings" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[]');
