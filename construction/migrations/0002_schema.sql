-- 0002_schema.sql: 48 step(s), from f433af9a7f326e3cf1523d378bbb459735d5d14f5c4793ce915f35ba08a9cf2a to aaece212357403b26f860ba2d7f94468c9f7c4fc54440ba93b8ab9414b179c53.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:compliance_records.store_row_rules (additive)
drop trigger if exists store_row_rules on "compliance_records";

-- step drop:index:compliance_records.compliance_records__gin__73732636 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "compliance_records__gin__73732636";

-- step drop:index:compliance_records.compliance_records__ix__7db76398 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "compliance_records__ix__7db76398";

-- step drop:index:compliance_records.compliance_records__ix__eb10cfe3 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "compliance_records__ix__eb10cfe3";

-- step drop:index:compliance_records.compliance_records__ix__17a654f9 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "compliance_records__ix__17a654f9";

-- step drop:fk:compliance_records.compliance_records__fk__6b4b5400 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__fk__6b4b5400";

-- step drop:fk:compliance_records.compliance_records__fk__9ee6b710 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__fk__9ee6b710";

-- step drop:constraint:compliance_records.compliance_records__ck__47e3c6b8 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__47e3c6b8";

-- step drop:constraint:compliance_records.compliance_records__ck__df54a8a4 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__df54a8a4";

-- step drop:constraint:compliance_records.compliance_records__uq__5f92f0ea (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__uq__5f92f0ea";

-- step drop:constraint:compliance_records.compliance_records__ck__38db2e31 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__38db2e31";

-- step drop:constraint:compliance_records.compliance_records__ck__827dafc6 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__827dafc6";

-- step drop:constraint:compliance_records.compliance_records__ck__05ae3645 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__05ae3645";

-- step drop:constraint:compliance_records.compliance_records__ck__271b61e7 (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop constraint if exists "compliance_records__ck__271b61e7";

-- step drop:notNull:compliance_records.category (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "category" drop not null;

-- step drop:notNull:compliance_records.record_code (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "record_code" drop not null;

-- step drop:notNull:compliance_records.recorded_on (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "recorded_on" drop not null;

-- step drop:notNull:compliance_records.severity (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "severity" drop not null;

-- step drop:notNull:compliance_records.standard (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "standard" drop not null;

-- step drop:notNull:compliance_records.status (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "status" drop not null;

-- step drop:notNull:compliance_records.title (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "title" drop not null;

-- step drop:notNull:compliance_records.project_id (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "project_id" drop not null;

-- step drop:default:compliance_records.category (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "category" drop default;

-- step drop:default:compliance_records.severity (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "severity" drop default;

-- step drop:default:compliance_records.standard (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "standard" drop default;

-- step drop:default:compliance_records.status (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" alter column "status" drop default;

-- step drop:column:compliance_records.category (destructive)
-- accept: drop:column:compliance_records.category
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "category" cascade;

-- step drop:column:compliance_records.clause_ref (destructive)
-- accept: drop:column:compliance_records.clause_ref
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "clause_ref" cascade;

-- step drop:column:compliance_records.closed_on (destructive)
-- accept: drop:column:compliance_records.closed_on
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "closed_on" cascade;

-- step drop:column:compliance_records.corrective_action (destructive)
-- accept: drop:column:compliance_records.corrective_action
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "corrective_action" cascade;

-- step drop:column:compliance_records.metric_value (destructive)
-- accept: drop:column:compliance_records.metric_value
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "metric_value" cascade;

-- step drop:column:compliance_records.record_code (destructive)
-- accept: drop:column:compliance_records.record_code
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "record_code" cascade;

-- step drop:column:compliance_records.recorded_on (destructive)
-- accept: drop:column:compliance_records.recorded_on
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "recorded_on" cascade;

-- step drop:column:compliance_records.severity (destructive)
-- accept: drop:column:compliance_records.severity
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "severity" cascade;

-- step drop:column:compliance_records.standard (destructive)
-- accept: drop:column:compliance_records.standard
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "standard" cascade;

-- step drop:column:compliance_records.status (destructive)
-- accept: drop:column:compliance_records.status
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "status" cascade;

-- step drop:column:compliance_records.title (destructive)
-- accept: drop:column:compliance_records.title
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "title" cascade;

-- step drop:column:compliance_records.bolt_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "bolt_record_label" cascade;

-- step drop:column:compliance_records.bolt_search (additive)
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists bolt_search cascade;

-- step drop:column:compliance_records.owner (destructive)
-- accept: drop:column:compliance_records.owner
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "owner" cascade;

-- step drop:column:compliance_records.project_id (destructive)
-- accept: drop:column:compliance_records.project_id
-- operational risk: access-exclusive-lock
alter table "compliance_records" drop column if exists "project_id" cascade;

-- step drop:table:compliance_records (destructive)
-- accept: drop:table:compliance_records
-- operational risk: access-exclusive-lock
drop table if exists "compliance_records" cascade;

-- step drop:function:bolt_record_label_compliance_records_518f8ec8 (additive)
drop function if exists "bolt_record_label_compliance_records_518f8ec8"(text, text) cascade;

-- step replace:history:schema:tasks (additive)
select bolt_history_register('tasks','{"audit":true,"check":{"valid_progress":{"progress_pct":{"gte":0,"lte":100}}},"fields":{"actual_range":{"kind":"period","of":"date","optional":true},"assignee":{"kind":"ref","optional":true,"to":"sys_user"},"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"20MiB","optional":true},"baseline_range":{"kind":"period","of":"date","optional":true},"bim_express_ids":{"kind":"int","many":true,"optional":true},"bim_global_ids":{"kind":"text","many":true,"optional":true},"contract_id":{"inverse":"tasks","kind":"ref","on_delete":"set_null","optional":true,"to":"contracts"},"description":{"format":"markdown","images":"attachments","kind":"text","optional":true},"external_id":{"kind":"text","optional":true},"is_milestone":{"default":false,"kind":"bool"},"kind":{"default":"adhoc","kind":"enum","values":["bim","adhoc"]},"last_updated_on":{"kind":"date","optional":true},"priority":{"default":"medium","kind":"enum","values":["low","medium","high","critical"]},"progress_pct":{"default":0,"kind":"decimal","scale":1},"project_id":{"inverse":"tasks","kind":"ref","owned":true,"to":"projects"},"schedule_range":{"kind":"period","of":"date","optional":true},"source_message_id":{"inverse":"tasks","kind":"ref","on_delete":"set_null","optional":true,"to":"project_messages"},"status":{"initial":"todo","kind":"state","states":{"blocked":{"to":["in_progress","todo","cancelled"]},"cancelled":{"to":["todo"]},"done":{"to":["in_progress"]},"in_progress":{"to":["blocked","done","todo","cancelled"]},"todo":{"to":["in_progress","blocked","done","cancelled"]}}},"subcontractor_id":{"inverse":"tasks","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"task_code":{"kind":"text"},"title":{"kind":"text"},"trade_specialty":{"default":"general","kind":"enum","values":["general","civil_earthworks","piling","structural","roofing","facade","waterproofing","flooring","finishing","mne","electrical","plumbing","hvac","fire_protection","elv_security","landscaping"]},"wbs_path":{"kind":"text","optional":true},"zone":{"kind":"text","optional":true}},"indexes":[{"on":["project_id","status"]}],"record_label":"record.task_code != null ? record.task_code + '' · '' + record.title : record.title","search":{"text":["task_code","wbs_path","title","zone"]},"unique":[{"fields":["project_id","task_code"],"import_key":true,"name":"task_code"}]}'::jsonb);

-- step create:column:tasks.bim_global_ids (additive)
-- operational risk: access-exclusive-lock
alter table "tasks" add column "bim_global_ids" text[];

-- step create:constraint:tasks.tasks__ck__eae4b0a5 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "tasks" where (not jsonb_path_exists(to_jsonb("bim_global_ids"), ''strict $[*] ? (@.type() != "string")'')) is false' into n;
	if n > 0 then raise exception 'tasks__ck__eae4b0a5 refuses % existing row(s)', n; end if;
end $store$;
alter table "tasks" add constraint "tasks__ck__eae4b0a5" check (not jsonb_path_exists(to_jsonb("bim_global_ids"), 'strict $[*] ? (@.type() != "string")'));

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update bolt_history_current set active=false where active and not (model=any(array['activities','adhoc_costs','approval_request','asset_mappings','bim_settings','commercial_documents','contacts','contracts','cost_estimates','item_matrix','project_files','project_messages','projects','report_templates','sop_rules','sustainability_logs','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','tasks']::text[]));

-- step create:index:tasks.tasks__gin__f32957eb (additive)
-- operational risk: writes-blocked, table-scan
create index "tasks__gin__f32957eb" on "tasks" using gin ("bim_global_ids");
