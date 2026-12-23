-- 0014_schema.sql: 94 step(s), from 45a55b0cc9d01b85e8261e74b505681a2db61d69fe4133cfa11d33bbdf0041f7 to 8819ea1c77a0609e35ddb0607157e9de608b454016c999966fc1c80bf4feb931.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:agreement_settings.store_row_rules (additive)
drop trigger if exists store_row_rules on "agreement_settings";

-- step drop:index:agreement_settings.agreement_settings__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "agreement_settings__gin__242392e1";

-- step drop:trigger:signed_documents.store_row_rules (additive)
drop trigger if exists store_row_rules on "signed_documents";

-- step drop:index:signed_documents.signed_documents__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "signed_documents__gin__242392e1";

-- step drop:trigger:template_documents.store_row_rules (additive)
drop trigger if exists store_row_rules on "template_documents";

-- step drop:index:template_documents.template_documents__gin__33ffc27d (additive)
-- operational risk: access-exclusive-lock
drop index if exists "template_documents__gin__33ffc27d";

-- step drop:index:template_documents.template_documents__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "template_documents__gin__242392e1";

-- step drop:index:signed_documents.signed_documents__ix__2a6a296f (additive)
-- operational risk: access-exclusive-lock
drop index if exists "signed_documents__ix__2a6a296f";

-- step drop:index:signed_documents.signed_documents__ix__ec319d9e (additive)
-- operational risk: access-exclusive-lock
drop index if exists "signed_documents__ix__ec319d9e";

-- step drop:index:signed_documents.signed_documents__ix__8f2c87cc (additive)
-- operational risk: access-exclusive-lock
drop index if exists "signed_documents__ix__8f2c87cc";

-- step drop:index:signed_documents.signed_documents__ix__f5e02c4a (additive)
-- operational risk: access-exclusive-lock
drop index if exists "signed_documents__ix__f5e02c4a";

-- step drop:fk:signed_documents.signed_documents__fk__2831372d (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__fk__2831372d";

-- step drop:fk:signed_documents.signed_documents__fk__49ca93cd (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__fk__49ca93cd";

-- step drop:fk:signed_documents.signed_documents__fk__bb6799a4 (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__fk__bb6799a4";

-- step drop:fk:signed_documents.signed_documents__fk__a5e37432 (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__fk__a5e37432";

-- step drop:constraint:agreement_settings.agreement_settings__ck__2a757fd6 (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop constraint if exists "agreement_settings__ck__2a757fd6";

-- step drop:constraint:agreement_settings.agreement_settings__ck__d6588134 (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop constraint if exists "agreement_settings__ck__d6588134";

-- step drop:constraint:agreement_settings.agreement_settings__uq__af546d87 (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop constraint if exists "agreement_settings__uq__af546d87";

-- step drop:constraint:signed_documents.signed_documents__ck__08062e6a (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__ck__08062e6a";

-- step drop:constraint:signed_documents.signed_documents__ck__459cf665 (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__ck__459cf665";

-- step drop:constraint:signed_documents.signed_documents__ck__3ef079d4 (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop constraint if exists "signed_documents__ck__3ef079d4";

-- step drop:constraint:template_documents.template_documents__ck__4d17747d (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop constraint if exists "template_documents__ck__4d17747d";

-- step drop:constraint:template_documents.template_documents__ck__39057635 (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop constraint if exists "template_documents__ck__39057635";

-- step drop:constraint:template_documents.template_documents__ck__b5406c07 (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop constraint if exists "template_documents__ck__b5406c07";

-- step drop:constraint:template_documents.template_documents__ck__9cd73ce6 (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop constraint if exists "template_documents__ck__9cd73ce6";

-- step drop:constraint:template_documents.template_documents__uq__3e1e6a0d (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop constraint if exists "template_documents__uq__3e1e6a0d";

-- step drop:notNull:agreement_settings.provider_signatory_name (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" alter column "provider_signatory_name" drop not null;

-- step drop:notNull:agreement_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" alter column "scope" drop not null;

-- step drop:notNull:signed_documents.signed_copy (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "signed_copy" drop not null;

-- step drop:notNull:signed_documents.signed_on (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "signed_on" drop not null;

-- step drop:notNull:signed_documents.terms (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "terms" drop not null;

-- step drop:notNull:signed_documents.title (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "title" drop not null;

-- step drop:notNull:template_documents.body (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "body" drop not null;

-- step drop:notNull:template_documents.commitment (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "commitment" drop not null;

-- step drop:notNull:template_documents.key (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "key" drop not null;

-- step drop:notNull:template_documents.kind (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "kind" drop not null;

-- step drop:notNull:template_documents.scope (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "scope" drop not null;

-- step drop:notNull:template_documents.title (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "title" drop not null;

-- step drop:notNull:template_documents.version (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "version" drop not null;

-- step drop:notNull:signed_documents.company (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "company" drop not null;

-- step drop:notNull:signed_documents.template_version (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "template_version" drop not null;

-- step drop:default:agreement_settings.scope (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" alter column "scope" drop default;

-- step drop:default:signed_documents.signed_on (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" alter column "signed_on" drop default;

-- step drop:default:template_documents.commitment (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "commitment" drop default;

-- step drop:default:template_documents.kind (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "kind" drop default;

-- step drop:default:template_documents.scope (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "scope" drop default;

-- step drop:default:template_documents.version (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" alter column "version" drop default;

-- step drop:column:agreement_settings.provider_address (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_address
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_address" cascade;

-- step drop:column:agreement_settings.provider_company (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_company
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_company" cascade;

-- step drop:column:agreement_settings.provider_signatory_name (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_signatory_name
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_signatory_name" cascade;

-- step drop:column:agreement_settings.provider_signatory_title (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_signatory_title
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_signatory_title" cascade;

-- step drop:column:agreement_settings.provider_signature (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_signature
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_signature" cascade;

-- step drop:column:agreement_settings.provider_uen (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.provider_uen
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "provider_uen" cascade;

-- step drop:column:agreement_settings.scope (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:column:agreement_settings.scope
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "scope" cascade;

-- step drop:column:agreement_settings.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists "fus_record_label" cascade;

-- step drop:column:agreement_settings.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "agreement_settings" drop column if exists fus_search cascade;

-- step drop:column:signed_documents.signed_copy (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.signed_copy
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "signed_copy" cascade;

-- step drop:column:signed_documents.signed_on (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.signed_on
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "signed_on" cascade;

-- step drop:column:signed_documents.terms (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.terms
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "terms" cascade;

-- step drop:column:signed_documents.title (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.title
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "title" cascade;

-- step drop:column:signed_documents.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "fus_record_label" cascade;

-- step drop:column:signed_documents.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists fus_search cascade;

-- step drop:column:template_documents.body (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.body
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "body" cascade;

-- step drop:column:template_documents.commitment (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.commitment
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "commitment" cascade;

-- step drop:column:template_documents.drafting_instructions (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.drafting_instructions
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "drafting_instructions" cascade;

-- step drop:column:template_documents.key (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.key
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "key" cascade;

-- step drop:column:template_documents.kind (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.kind
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "kind" cascade;

-- step drop:column:template_documents.required (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.required
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "required" cascade;

-- step drop:column:template_documents.scope (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.scope
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "scope" cascade;

-- step drop:column:template_documents.subject (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.subject
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "subject" cascade;

-- step drop:column:template_documents.title (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.title
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "title" cascade;

-- step drop:column:template_documents.version (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:column:template_documents.version
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "version" cascade;

-- step drop:column:template_documents.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists "fus_record_label" cascade;

-- step drop:column:template_documents.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "template_documents" drop column if exists fus_search cascade;

-- step drop:column:signed_documents.company (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.company
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "company" cascade;

-- step drop:column:signed_documents.project (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.project
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "project" cascade;

-- step drop:column:signed_documents.signed_by (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.signed_by
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "signed_by" cascade;

-- step drop:column:signed_documents.template_version (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:column:signed_documents.template_version
-- operational risk: access-exclusive-lock
alter table "signed_documents" drop column if exists "template_version" cascade;

-- step drop:table:agreement_settings (destructive)
-- why: the signatory printed on generated documents; documents now live in Google Docs, and only the seeded row is stored
-- accept: drop:table:agreement_settings
-- operational risk: access-exclusive-lock
drop table if exists "agreement_settings" cascade;

-- step drop:table:signed_documents (destructive)
-- why: signed copies of generated documents; documents now live in Google Docs, and no copy was ever uploaded
-- accept: drop:table:signed_documents
-- operational risk: access-exclusive-lock
drop table if exists "signed_documents" cascade;

-- step drop:table:template_documents (destructive)
-- why: the template catalogue; documents now live in Google Docs, and only seeded templates are stored
-- accept: drop:table:template_documents
-- operational risk: access-exclusive-lock
drop table if exists "template_documents" cascade;

-- step drop:function:fus_record_label_agreement_settings_83767349 (additive)
drop function if exists "fus_record_label_agreement_settings_83767349"(text, text) cascade;

-- step drop:function:fus_record_label_signed_documents_b133a643 (additive)
drop function if exists "fus_record_label_signed_documents_b133a643"(date, text) cascade;

-- step drop:function:fus_record_label_template_documents_71e2f250 (additive)
drop function if exists "fus_record_label_template_documents_71e2f250"(text, int) cascade;

-- step replace:history:schema:companies (additive)
select fus_history_register('companies','{"audit":true,"computed":{"company_key":{"expr":{"trim":{"regex_replace":[{"trim":{"regex_replace":[{"regex_replace":[{"lower":{"field":"name"}},"&"," and "]},"[^0-9a-zÀ-￿]+"," "]}},"( (private|pte|pvt|public|limited|ltd|sdn|bhd|berhad|inc|incorporated|llc|llp|lp|plc|pty|corp|corporation|co|company|gmbh|ag|sa|bv|nv|tbk|pt|jsc))+$",""]}},"kind":"text"},"uen_key":{"expr":{"upper":{"regex_replace":[{"field":"uen"},"[^A-Za-z0-9]",""]}},"kind":"text"}},"fields":{"address":{"kind":"text","optional":true},"description":{"kind":"text","optional":true},"documents":{"accept":["*/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"domain":{"kind":"text","optional":true},"follow_up_days":{"default":7,"kind":"int","max":90,"min":1},"google_doc":{"format":"url","kind":"text","optional":true},"industry":{"kind":"text","optional":true},"job_count":{"kind":"count","of":"projects"},"manual_fields":{"hidden":true,"kind":"enum","many":true,"optional":true,"values":["industry","description"]},"name":{"kind":"text"},"nda_required":{"kind":"bool","optional":true},"notes":{"format":"markdown","kind":"text","optional":true},"owner":{"default":{"var":"actor.id"},"kind":"ref","optional":true,"to":"sys_user"},"preferences":{"kind":"json","optional":true,"shape":{"fields":{"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"preference":{"kind":"text"},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"topic":{"kind":"text"}},"kind":"object","many":true}},"profile_error":{"kind":"text","optional":true},"profiled_at":{"kind":"instant","optional":true},"progress":{"kind":"enum","optional":true,"values":["in_progress","maintenance"]},"region":{"kind":"text","optional":true},"research":{"format":"markdown","kind":"text","optional":true},"research_error":{"kind":"text","optional":true},"researched_at":{"kind":"instant","optional":true},"source":{"default":"manual","kind":"enum","values":["manual","csv","apollo"]},"stage":{"initial":"lead","kind":"state","states":{"client":{"to":["qualified"]},"lead":{"to":["qualified","client","lost"]},"lost":{"to":["lead","client"]},"qualified":{"to":["lead","client","lost"]}}},"uen":{"kind":"text","optional":true},"use_cases":{"kind":"text","many":true,"optional":true},"website":{"kind":"text","optional":true}},"indexes":[{"on":["stage"]}],"record_label":"record.name","search":{"text":["name","uen","domain"]},"unique":[{"fields":["company_key"],"name":"one_company"},{"fields":["domain"],"name":"one_company_per_domain"},{"fields":["uen_key"],"name":"one_company_per_uen"}]}'::jsonb);

-- step replace:history:schema:projects (additive)
select fus_history_register('projects','{"audit":true,"fields":{"capture_rules":{"format":"markdown","kind":"text","max":8000,"optional":true},"company_id":{"inverse":"projects","kind":"ref","to":"companies"},"data_migration":{"kind":"json","optional":true,"shape":{"fields":{"data":{"kind":"text"},"format":{"kind":"text"},"included":{"kind":"text","many":true},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"decisions":{"kind":"json","optional":true,"shape":{"fields":{"decided_on":{"kind":"date","optional":true},"decision":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"definitions":{"kind":"json","optional":true,"shape":{"fields":{"meaning":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"term":{"kind":"text"}},"kind":"object","many":true}},"fees":{"kind":"json","optional":true,"shape":{"fields":{"fee":{"kind":"text"},"includes":{"kind":"text"},"item":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"generation_error":{"kind":"text","optional":true},"google_doc":{"format":"url","kind":"text","optional":true},"implementation_scope":{"kind":"json","optional":true,"shape":{"fields":{"dependencies":{"kind":"text","many":true,"optional":true},"feature":{"kind":"text"},"included":{"kind":"text","many":true},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"lead_contact_id":{"inverse":"led_projects","kind":"ref","optional":true,"to":"contacts"},"manual_fields":{"hidden":true,"kind":"enum","many":true,"optional":true,"values":["overview"]},"milestones":{"kind":"json","optional":true,"shape":{"fields":{"client_review":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"milestone":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"timeline":{"kind":"text"}},"kind":"object","many":true}},"name":{"kind":"text"},"overview":{"format":"markdown","kind":"text","optional":true},"signatory":{"inverse":"signs_projects","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"status":{"kind":"enum","optional":true,"values":["discovery","in_delivery","uat","complete","on_hold"]},"summary":{"kind":"text","optional":true},"target_on":{"kind":"date","optional":true},"uat_tests":{"kind":"json","optional":true,"shape":{"fields":{"expected_result":{"kind":"text"},"name":{"kind":"text"},"objective":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"ref":{"kind":"text"},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}}},"record_label":"record.name","search":{"text":["name","company_id"]}}'::jsonb);

-- step replace:history:schema:outreach_settings (additive)
select fus_history_register('outreach_settings','{"audit":true,"fields":{"apollo_field_id":{"hidden":true,"kind":"text","optional":true},"apollo_projects_variable":{"default":"{{potential_projects}}","kind":"text"},"email_guidance":{"default":"- Write 80 to 150 words in plain, friendly language, to the contact by first name.\n- Open with one specific thing the research found about the company.\n- Offer the one or two products or services that fit it best, and say what each would do for the contact.\n- Ask for one small next step, such as a short call.\n- Sign off with the sender’s name and the seller’s company.","format":"markdown","kind":"text"},"projects_prompt":{"format":"markdown","kind":"text"},"prompt_version":{"default":1,"kind":"int","min":1},"scope":{"default":"workspace","hidden":true,"kind":"enum","values":["workspace"]},"sender_name":{"kind":"text","optional":true}},"record_label":"''Outreach settings''","unique":[{"fields":["scope"],"name":"one_outreach_settings"}]}'::jsonb);

-- step create:column:companies.google_doc (additive)
-- operational risk: access-exclusive-lock
alter table "companies" add column "google_doc" text;

-- step create:column:projects.google_doc (additive)
-- operational risk: access-exclusive-lock
alter table "projects" add column "google_doc" text;

-- step create:column:outreach_settings.email_guidance (additive)
-- operational risk: access-exclusive-lock
alter table "outreach_settings" add column "email_guidance" text default '- Write 80 to 150 words in plain, friendly language, to the contact by first name.
- Open with one specific thing the research found about the company.
- Offer the one or two products or services that fit it best, and say what each would do for the contact.
- Ask for one small next step, such as a short call.
- Sign off with the sender’s name and the seller’s company.'::text;

-- step create:notNull:outreach_settings.email_guidance (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "outreach_settings" where "email_guidance" is null' into n;
	if n > 0 then raise exception 'notNull:outreach_settings.email_guidance refuses % existing row(s)', n; end if;
end $store$;
alter table "outreach_settings" alter column "email_guidance" set not null;

-- step create:constraint:companies.companies__ck__ba9f8b9c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "companies" where ("google_doc" ~ ''^https?://\S+$'') is false' into n;
	if n > 0 then raise exception 'companies__ck__ba9f8b9c refuses % existing row(s)', n; end if;
end $store$;
alter table "companies" add constraint "companies__ck__ba9f8b9c" check ("google_doc" ~ '^https?://\S+$');

-- step create:constraint:projects.projects__ck__ba9f8b9c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where ("google_doc" ~ ''^https?://\S+$'') is false' into n;
	if n > 0 then raise exception 'projects__ck__ba9f8b9c refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__ba9f8b9c" check ("google_doc" ~ '^https?://\S+$');

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['activities','apollo_contacts','approval_request','calendar_entries','cohort_members','cohorts','companies','contacts','issues','meeting_recordings','meeting_speakers','message_filing','notes','offering_settings','outreach_settings','potential_projects','products','project_documents','projects','sequences','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_memory','sys_team','sys_user','sys_workspace','tasks']::text[]));
