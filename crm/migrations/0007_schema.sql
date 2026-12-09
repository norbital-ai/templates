-- 0007_schema.sql: 31 step(s), from e892905c304d6b3f3425cb592d46a20c879e40d5f2d6fe86cc0cb5ce06067a61 to 242dc3ca9733371388e08e79b02d66bff81f1c709e62fd851fd704330389cb7b.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: rename: readers of the old name break; the data stays.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:index:approval_request.approval_request__ux__2e4b03bd (additive)
-- operational risk: access-exclusive-lock
drop index if exists "approval_request__ux__2e4b03bd";

-- step drop:trigger:requestor.store_row_rules (additive)
drop trigger if exists store_row_rules on "requestor";

-- step drop:index:requestor.requestor__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "requestor__gin__242392e1";

-- step drop:index:requestor.requestor__ix__084de4b0 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "requestor__ix__084de4b0";

-- step drop:fk:requestor.requestor__fk__5c80de5d (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop constraint if exists "requestor__fk__5c80de5d";

-- step drop:constraint:approval_request.approval_request__ck__74b8639f (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" drop constraint if exists "approval_request__ck__74b8639f";

-- step drop:constraint:sys_conversation.sys_conversation__ck__56b593d1 (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" drop constraint if exists "sys_conversation__ck__56b593d1";

-- step drop:notNull:requestor.user_id (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" alter column "user_id" drop not null;

-- step drop:notNull:sys_conversation.read (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" alter column "read" drop not null;

-- step drop:notNull:requestor.approval_request_id (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" alter column "approval_request_id" drop not null;

-- step drop:default:sys_conversation.read (additive)
-- operational risk: access-exclusive-lock
alter table "sys_conversation" alter column "read" drop default;

-- step drop:column:requestor.user_id (destructive)
-- accept: drop:column:requestor.user_id
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "user_id" cascade;

-- step drop:column:requestor.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "fus_record_label" cascade;

-- step drop:column:requestor.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists fus_search cascade;

-- step drop:column:sys_conversation.read (destructive)
-- accept: drop:column:sys_conversation.read
-- operational risk: access-exclusive-lock
alter table "sys_conversation" drop column if exists "read" cascade;

-- step drop:column:requestor.approval_request_id (destructive)
-- accept: drop:column:requestor.approval_request_id
-- operational risk: access-exclusive-lock
alter table "requestor" drop column if exists "approval_request_id" cascade;

-- step drop:table:requestor (destructive)
-- accept: drop:table:requestor
-- operational risk: access-exclusive-lock
drop table if exists "requestor" cascade;

-- step drop:function:fus_record_label_requestor_94fd6520 (additive)
drop function if exists "fus_record_label_requestor_94fd6520"(text) cascade;

-- step rename:approval_request.collection_name->model (rename)
-- operational risk: access-exclusive-lock
alter table "approval_request" rename column "collection_name" to "model";

-- step rename:approval_request.record_id->record (rename)
-- operational risk: access-exclusive-lock
alter table "approval_request" rename column "record_id" to "record";

-- step replace:history:schema:approval_request (additive)
select fus_history_register('approval_request','{"fields":{"action":{"kind":"enum","values":["create","update","delete"]},"approver_teams":{"kind":"json","shape":{"kind":"text","many":true}},"approver_users":{"kind":"json","shape":{"kind":"text","many":true}},"closed_at":{"kind":"instant","optional":true},"closed_by":{"kind":"text","optional":true},"created_at":{"kind":"instant"},"model":{"kind":"text","was":"collection_name"},"record":{"kind":"text","was":"record_id"},"requester":{"kind":"text"},"revision":{"default":1,"kind":"int"},"status":{"kind":"enum","values":["Pending","ChangesRequested","Approved","Rejected","Superseded","Withdrawn"]},"step":{"kind":"int"},"step_names":{"kind":"json","shape":{"kind":"text","many":true}},"steps":{"kind":"int"},"superseder_teams":{"kind":"json","shape":{"kind":"text","many":true}}},"key":"uuid","search":{"text":["model"]},"unique":[{"fields":["model","record"],"name":"one_pending_request","where":{"status":{"eq":"Pending"}}}]}'::jsonb);

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.title"}'::jsonb);

-- step replace:history:schema:cohorts (additive)
select fus_history_register('cohorts','{"audit":true,"fields":{"apollo_sequence_id":{"hidden":true,"kind":"text","optional":true},"done_at":{"kind":"instant","optional":true},"launched_at":{"kind":"instant","optional":true},"meeting_count":{"kind":"count","of":"members","where":{"meeting_booked":{"eq":true}}},"member_count":{"kind":"count","of":"members"},"name":{"kind":"text"},"replied_count":{"kind":"count","of":"members","where":{"replied":{"eq":true}}},"sequence":{"inverse":"cohorts","kind":"ref","to":"sequences"},"status":{"initial":"draft","kind":"state","states":{"done":{"stamp":"done_at"},"draft":{"to":["launched","done"]},"launched":{"stamp":"launched_at","to":["done"]}}},"stopped_count":{"kind":"count","of":"members","where":{"stopped":{"is_null":false}}},"synced_at":{"kind":"instant","optional":true}},"locks":{"sent":{"except":["name","status","synced_at"],"where":{"status":{"ne":"draft"}}}},"record_label":"record.name","search":{"text":["name"]}}'::jsonb);

-- step replace:history:schema:potential_projects (additive)
select fus_history_register('potential_projects','{"audit":true,"fields":{"company":{"inverse":"potential_projects","kind":"ref","on_delete":"cascade","to":"companies"},"prompt_version":{"hidden":true,"kind":"int","min":1,"optional":true},"rank":{"default":1,"kind":"int","min":1},"status":{"default":"proposed","kind":"enum","values":["proposed","kept","discarded"]},"summary":{"kind":"text"}},"indexes":[{"on":["company","rank"]}],"record_label":"record.summary"}'::jsonb);

-- step create:column:approval_request.requester (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" add column "requester" text;
-- step data:approval_request (data)
update "approval_request" r set "status" = a.state, "requester" = coalesce(a.requestor_user, a.requestor) from fus_approvals a where a.id = r.id;

-- step create:column:sys_notification.source (additive)
-- operational risk: access-exclusive-lock
alter table "sys_notification" add column "source" text default 'app'::text;

-- step create:notNull:approval_request.requester (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "approval_request" where "requester" is null' into n;
	if n > 0 then raise exception 'notNull:approval_request.requester refuses % existing row(s)', n; end if;
end $store$;
alter table "approval_request" alter column "requester" set not null;

-- step create:notNull:sys_notification.source (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_notification" where "source" is null' into n;
	if n > 0 then raise exception 'notNull:sys_notification.source refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_notification" alter column "source" set not null;

-- step create:constraint:approval_request.approval_request__ck__6059f86d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "approval_request" where ("status" in (''Pending'', ''ChangesRequested'', ''Approved'', ''Rejected'', ''Superseded'', ''Withdrawn'')) is false' into n;
	if n > 0 then raise exception 'approval_request__ck__6059f86d refuses % existing row(s)', n; end if;
end $store$;
alter table "approval_request" add constraint "approval_request__ck__6059f86d" check ("status" in ('Pending', 'ChangesRequested', 'Approved', 'Rejected', 'Superseded', 'Withdrawn'));

-- step create:constraint:sys_notification.sys_notification__ck__8664bf27 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_notification" where ("source" in (''app'', ''workspace'')) is false' into n;
	if n > 0 then raise exception 'sys_notification__ck__8664bf27 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_notification" add constraint "sys_notification__ck__8664bf27" check ("source" in ('app', 'workspace'));

-- step create:index:approval_request.approval_request__ux__fad33ea9 (additive)
-- operational risk: writes-blocked, table-scan
create unique index "approval_request__ux__fad33ea9" on "approval_request" ("model", "record") where ("status" = 'Pending'::text);

-- step data:workspace_notices (data)
update "sys_notification" set "source" = 'workspace' where "id" like 'event:%' or "id" like 'alert:%';
delete from "sys_config" where "key" in ('alerts.cooldown', 'alerts.history');
