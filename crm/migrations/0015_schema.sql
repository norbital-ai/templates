-- 0015_schema.sql: 13 step(s), from 8819ea1c77a0609e35ddb0607157e9de608b454016c999966fc1c80bf4feb931 to 6d5a34b614dde58e562fa79f9d02cc78d75b29e8eff20fdea62f74d677e3cddb.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:companies.companies__ck__884ea79e (additive)
-- operational risk: access-exclusive-lock
alter table "companies" drop constraint if exists "companies__ck__884ea79e";

-- step drop:constraint:companies.companies__ck__ba9f8b9c (additive)
-- operational risk: access-exclusive-lock
alter table "companies" drop constraint if exists "companies__ck__ba9f8b9c";

-- step drop:constraint:projects.projects__ck__ba9f8b9c (additive)
-- operational risk: access-exclusive-lock
alter table "projects" drop constraint if exists "projects__ck__ba9f8b9c";

-- step drop:column:companies.documents (destructive)
-- why: a company's files are project_documents rows now; no workspace had stored one here
-- accept: drop:column:companies.documents
-- operational risk: access-exclusive-lock
alter table "companies" drop column if exists "documents" cascade;

-- step drop:column:companies.google_doc (destructive)
-- why: links are project_documents rows now, several to a company
-- accept: drop:column:companies.google_doc
-- operational risk: access-exclusive-lock
alter table "companies" drop column if exists "google_doc" cascade;

-- step drop:column:projects.google_doc (destructive)
-- why: links are project_documents rows now, several to a job
-- accept: drop:column:projects.google_doc
-- operational risk: access-exclusive-lock
alter table "projects" drop column if exists "google_doc" cascade;

-- step replace:history:schema:companies (additive)
select fus_history_register('companies','{"audit":true,"computed":{"company_key":{"expr":{"trim":{"regex_replace":[{"trim":{"regex_replace":[{"regex_replace":[{"lower":{"field":"name"}},"&"," and "]},"[^0-9a-zÀ-￿]+"," "]}},"( (private|pte|pvt|public|limited|ltd|sdn|bhd|berhad|inc|incorporated|llc|llp|lp|plc|pty|corp|corporation|co|company|gmbh|ag|sa|bv|nv|tbk|pt|jsc))+$",""]}},"kind":"text"},"uen_key":{"expr":{"upper":{"regex_replace":[{"field":"uen"},"[^A-Za-z0-9]",""]}},"kind":"text"}},"fields":{"address":{"kind":"text","optional":true},"description":{"kind":"text","optional":true},"domain":{"kind":"text","optional":true},"follow_up_days":{"default":7,"kind":"int","max":90,"min":1},"industry":{"kind":"text","optional":true},"job_count":{"kind":"count","of":"projects"},"manual_fields":{"hidden":true,"kind":"enum","many":true,"optional":true,"values":["industry","description"]},"name":{"kind":"text"},"nda_required":{"kind":"bool","optional":true},"notes":{"format":"markdown","kind":"text","optional":true},"owner":{"default":{"var":"actor.id"},"kind":"ref","optional":true,"to":"sys_user"},"preferences":{"kind":"json","optional":true,"shape":{"fields":{"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"preference":{"kind":"text"},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"topic":{"kind":"text"}},"kind":"object","many":true}},"profile_error":{"kind":"text","optional":true},"profiled_at":{"kind":"instant","optional":true},"progress":{"kind":"enum","optional":true,"values":["in_progress","maintenance"]},"region":{"kind":"text","optional":true},"research":{"format":"markdown","kind":"text","optional":true},"research_error":{"kind":"text","optional":true},"researched_at":{"kind":"instant","optional":true},"source":{"default":"manual","kind":"enum","values":["manual","csv","apollo"]},"stage":{"initial":"lead","kind":"state","states":{"client":{"to":["qualified"]},"lead":{"to":["qualified","client","lost"]},"lost":{"to":["lead","client"]},"qualified":{"to":["lead","client","lost"]}}},"uen":{"kind":"text","optional":true},"use_cases":{"kind":"text","many":true,"optional":true},"website":{"kind":"text","optional":true}},"indexes":[{"on":["stage"]}],"record_label":"record.name","search":{"text":["name","uen","domain"]},"unique":[{"fields":["company_key"],"name":"one_company"},{"fields":["domain"],"name":"one_company_per_domain"},{"fields":["uen_key"],"name":"one_company_per_uen"}]}'::jsonb);

-- step replace:history:schema:projects (additive)
select fus_history_register('projects','{"audit":true,"fields":{"capture_rules":{"format":"markdown","kind":"text","max":8000,"optional":true},"company_id":{"inverse":"projects","kind":"ref","to":"companies"},"data_migration":{"kind":"json","optional":true,"shape":{"fields":{"data":{"kind":"text"},"format":{"kind":"text"},"included":{"kind":"text","many":true},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"decisions":{"kind":"json","optional":true,"shape":{"fields":{"decided_on":{"kind":"date","optional":true},"decision":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"definitions":{"kind":"json","optional":true,"shape":{"fields":{"meaning":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"term":{"kind":"text"}},"kind":"object","many":true}},"fees":{"kind":"json","optional":true,"shape":{"fields":{"fee":{"kind":"text"},"includes":{"kind":"text"},"item":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"generation_error":{"kind":"text","optional":true},"implementation_scope":{"kind":"json","optional":true,"shape":{"fields":{"dependencies":{"kind":"text","many":true,"optional":true},"feature":{"kind":"text"},"included":{"kind":"text","many":true},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}},"lead_contact_id":{"inverse":"led_projects","kind":"ref","optional":true,"to":"contacts"},"manual_fields":{"hidden":true,"kind":"enum","many":true,"optional":true,"values":["overview"]},"milestones":{"kind":"json","optional":true,"shape":{"fields":{"client_review":{"kind":"text","optional":true},"due_on":{"kind":"date","optional":true},"milestone":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"sources":{"hidden":true,"kind":"text","many":true,"optional":true},"timeline":{"kind":"text"}},"kind":"object","many":true}},"name":{"kind":"text"},"overview":{"format":"markdown","kind":"text","optional":true},"signatory":{"inverse":"signs_projects","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"status":{"kind":"enum","optional":true,"values":["discovery","in_delivery","uat","complete","on_hold"]},"summary":{"kind":"text","optional":true},"target_on":{"kind":"date","optional":true},"uat_tests":{"kind":"json","optional":true,"shape":{"fields":{"expected_result":{"kind":"text"},"name":{"kind":"text"},"objective":{"kind":"text"},"origin":{"hidden":true,"kind":"enum","optional":true,"values":["generated","manual"]},"ref":{"kind":"text"},"sources":{"hidden":true,"kind":"text","many":true,"optional":true}},"kind":"object","many":true}}},"record_label":"record.name","search":{"text":["name","company_id"]}}'::jsonb);

-- step replace:history:schema:project_documents (additive)
select fus_history_register('project_documents','{"audit":true,"fields":{"attachment":{"accept":["*/*"],"kind":"file","max":"20MiB","optional":true},"company":{"inverse":"project_documents","kind":"ref","optional":true,"to":"companies"},"google_doc":{"format":"url","kind":"text","optional":true},"kind":{"kind":"enum","optional":true,"values":["brief","supporting"]},"markdown_body":{"format":"markdown","kind":"text","optional":true},"meeting_notes":{"default":false,"kind":"bool"},"project_id":{"inverse":"documents","kind":"ref","optional":true,"to":"projects"},"received_on":{"kind":"date","optional":true},"title":{"kind":"text"}},"record_label":"record.title"}'::jsonb);

-- step create:column:project_documents.google_doc (additive)
-- operational risk: access-exclusive-lock
alter table "project_documents" add column "google_doc" text;

-- step create:column:project_documents.meeting_notes (additive)
-- operational risk: access-exclusive-lock
alter table "project_documents" add column "meeting_notes" boolean default false;

-- step create:notNull:project_documents.meeting_notes (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "project_documents" where "meeting_notes" is null' into n;
	if n > 0 then raise exception 'notNull:project_documents.meeting_notes refuses % existing row(s)', n; end if;
end $store$;
alter table "project_documents" alter column "meeting_notes" set not null;

-- step create:constraint:project_documents.project_documents__ck__ba9f8b9c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "project_documents" where ("google_doc" ~ ''^https?://\S+$'') is false' into n;
	if n > 0 then raise exception 'project_documents__ck__ba9f8b9c refuses % existing row(s)', n; end if;
end $store$;
alter table "project_documents" add constraint "project_documents__ck__ba9f8b9c" check ("google_doc" ~ '^https?://\S+$');
