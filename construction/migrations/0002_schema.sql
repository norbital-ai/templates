-- 0002_schema.sql: 22 step(s), from aaece212357403b26f860ba2d7f94468c9f7c4fc54440ba93b8ab9414b179c53 to 7d2ea045915bee45e44304e716196bc0f597ce9e582a8a25c6f4e57529e0459c.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:constraint:projects.projects__ck__37c34870 (additive)
-- operational risk: access-exclusive-lock
alter table "projects" drop constraint if exists "projects__ck__37c34870";

-- step replace:history:schema:sys_conversation (additive)
select fus_history_register('sys_conversation','{"fields":{"archived_at":{"kind":"instant","optional":true},"created_at":{"default":{"var":"now"},"kind":"instant"},"envoy":{"kind":"text","optional":true},"inputs":{"default":[],"kind":"json"},"integration":{"kind":"ref","on_delete":"cascade","optional":true,"to":"sys_integration"},"kind":{"kind":"enum","optional":true,"values":["dm","group","email","task"]},"lease_until":{"kind":"instant","optional":true},"model":{"default":"default","kind":"text"},"outputs":{"default":[],"kind":"json"},"owner":{"kind":"text","optional":true},"parent":{"kind":"text","optional":true},"participants":{"kind":"json","optional":true},"plan":{"kind":"json","optional":true},"read":{"default":{},"kind":"json"},"restart_at":{"kind":"text","optional":true},"restart_from":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"run":{"kind":"text","optional":true},"status":{"default":"idle","kind":"enum","values":["idle","running","stopped"]},"thread":{"kind":"text","optional":true},"title":{"kind":"text","optional":true},"updated_at":{"default":{"var":"now"},"kind":"instant"}},"key":"text","record_label":"record.title"}'::jsonb);

-- step replace:history:schema:sys_envoy (additive)
select fus_history_register('sys_envoy','{"check":{"triage_coherence":{"or":[{"triage":{"eq":true}},{"triage_scope":{"eq":"all"}}]}},"fields":{"active":{"default":true,"kind":"bool"},"audience":{"default":"private","kind":"enum","values":["private","public"]},"created_at":{"default":{"var":"now"},"kind":"instant"},"delegation":{"default":"disabled","kind":"enum","values":["enabled","disabled"]},"dm":{"default":"union","kind":"enum","values":["union","envoy"]},"group_messages":{"default":"mention_or_reply","kind":"enum","values":["disabled","mention_or_reply","all"]},"name":{"kind":"text"},"policies":{"default":[],"format":"policy","kind":"text","many":true},"revision":{"default":1,"kind":"int"},"task":{"default":"","format":"markdown","kind":"text"},"triage":{"default":false,"kind":"bool"},"triage_scope":{"default":"all","hidden":true,"kind":"enum","values":["dm","group","all"]}},"key":"uuid","record_label":"record.name"}'::jsonb);

-- step replace:history:schema:sys_invitation (additive)
select fus_history_register('sys_invitation','{"check":{"addressed":{"or":[{"email":{"is_null":false}},{"phone":{"is_null":false}}]},"exclusive_outcome":{"or":[{"accepted_at":{"is_null":true}},{"revoked_at":{"is_null":true}}]}},"fields":{"accepted_at":{"kind":"instant","optional":true},"email":{"kind":"text","optional":true},"expires_at":{"kind":"instant"},"external":{"default":false,"kind":"bool"},"invited_by":{"kind":"ref","optional":true,"to":"sys_user"},"party":{"kind":"json","optional":true},"phone":{"kind":"text","optional":true},"revision":{"default":1,"kind":"int"},"revoked_at":{"kind":"instant","optional":true},"team":{"kind":"ref","on_delete":"restrict","optional":true,"to":"sys_team"}},"indexes":[{"on":[{"lower":"email"}]},{"on":["phone"]}],"key":"text","record_label":"record.email"}'::jsonb);

-- step replace:history:schema:projects (additive)
select fus_history_register('projects','{"audit":true,"check":{"valid_bim_costing_state":{"or":[{"bim_costing_error":{"is_null":true}},{"bim_costing_dirty":{"eq":false}}]},"valid_gfa":{"or":[{"gfa_m2":{"is_null":true}},{"gfa_m2":{"gt":0}}]}},"fields":{"active_contract_count":{"kind":"count","of":"contracts","where":{"status":{"in":["under_review","active"]}}},"address":{"kind":"text","optional":true},"autodesk_project_id":{"kind":"text","optional":true},"bca_project_ref":{"kind":"text","optional":true},"bep_version":{"kind":"text","optional":true},"bim_compliance":{"kind":"json","optional":true,"shape":{"fields":{"checked_at":{"kind":"text"},"fail_count":{"kind":"int"},"findings":{"fields":{"actual":{"kind":"text"},"affected_count":{"kind":"int"},"authority":{"kind":"enum","values":["corenet_x","bca","scdf","pub","ura","company_sop"]},"clause_ref":{"kind":"text","optional":true},"expected":{"kind":"text"},"remediation":{"kind":"text","optional":true},"rule_code":{"kind":"text"},"rule_name":{"kind":"text"},"sample_express_ids":{"kind":"int","many":true,"optional":true},"severity":{"kind":"enum","values":["error","warning","info"]},"status":{"kind":"enum","values":["pass","warning","fail"]}},"kind":"object","many":true},"pass_count":{"kind":"int"},"score_pct":{"kind":"int"},"total_rules":{"kind":"int"},"warn_count":{"kind":"int"}},"kind":"object"}},"bim_costing_dirty":{"default":false,"kind":"bool"},"bim_costing_error":{"hidden":true,"kind":"text","optional":true},"bim_file":{"accept":["*/*"],"kind":"file","max":"250MiB","optional":true},"bim_manager":{"kind":"text","optional":true},"bim_summary":{"kind":"json","optional":true,"shape":{"fields":{"analyzed_at":{"kind":"text"},"asset_count":{"kind":"int"},"asset_signatures":{"kind":"text","many":true,"optional":true},"dropped_duplicates":{"kind":"int","optional":true},"multi_storey_splits":{"kind":"int","optional":true},"propagated_services":{"kind":"int","optional":true},"schema":{"kind":"text"},"stage":{"kind":"text","optional":true},"storey_count":{"kind":"int"},"storeys":{"kind":"text","many":true},"upgraded_classes":{"kind":"int","optional":true}},"kind":"object"}},"bim_takeoff":{"accept":["application/json"],"hidden":true,"kind":"file","max":"16MiB","optional":true},"bim_takeoff_views":{"accept":["image/jpeg"],"hidden":true,"kind":"file","many":true,"max":"1MiB","optional":true},"bim_version":{"kind":"text","optional":true},"building_typology":{"kind":"enum","optional":true,"values":["residential","non_residential","industrial"]},"client_id":{"inverse":"client_projects","kind":"ref","on_delete":"set_null","optional":true,"to":"contacts"},"conquas_band_target":{"kind":"text","optional":true},"currency":{"default":"SGD","kind":"currency"},"description":{"format":"markdown","kind":"text","optional":true},"gfa_m2":{"kind":"decimal","optional":true,"scale":2},"green_mark_target":{"kind":"enum","optional":true,"values":["certified","gold_plus","platinum","sle","ze"]},"location":{"kind":"point","optional":true},"open_document_count":{"kind":"count","of":"commercial_documents","where":{"status":{"in":["issued","verified","certified","disputed"]}}},"open_task_count":{"kind":"count","of":"tasks","where":{"status":{"in":["todo","in_progress","blocked"]}}},"project_manager":{"kind":"ref","optional":true,"to":"sys_user"},"project_name":{"kind":"text"},"project_number":{"kind":"text","optional":true},"project_role":{"default":"main_contractor","kind":"enum","values":["main_contractor","subcontractor","specialist_contractor"]},"qualified_person":{"kind":"text","optional":true},"schedule_range":{"kind":"period","of":"date","optional":true},"status":{"initial":"active","kind":"state","states":{"active":{"to":["tendering","on_hold","defects_liability","complete","cancelled"]},"cancelled":{"to":["tendering","active"]},"complete":{"to":["defects_liability"]},"defects_liability":{"to":["complete","active"]},"on_hold":{"to":["active","cancelled"]},"tendering":{"to":["active","cancelled"]}}},"submission_gateway":{"kind":"enum","optional":true,"values":["design","piling","construction","completion"]},"sustainability_assessor":{"kind":"text","optional":true},"zones":{"kind":"custom","of":"project_zones","optional":true}},"record_label":"record.project_number != null ? record.project_number + '' · '' + record.project_name : record.project_name","search":{"text":["project_name","project_number"]},"unique":[{"fields":["project_number"],"name":"project_number"}]}'::jsonb);

-- step data:projects.bim_compliance (data)
-- hazard: the shape of projects.bim_compliance changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over projects); the check below counts the rows the new shape still refuses.
-- step check:projects.bim_compliance (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "projects" where "bim_compliance" is not null and store_json_valid("bim_compliance", ''{"kind":"json","optional":true,"shape":{"fields":{"checked_at":{"kind":"text"},"fail_count":{"kind":"int"},"findings":{"fields":{"actual":{"kind":"text"},"affected_count":{"kind":"int"},"authority":{"kind":"enum","values":["corenet_x","bca","scdf","pub","ura","company_sop"]},"clause_ref":{"kind":"text","optional":true},"expected":{"kind":"text"},"remediation":{"kind":"text","optional":true},"rule_code":{"kind":"text"},"rule_name":{"kind":"text"},"sample_express_ids":{"kind":"int","many":true,"optional":true},"severity":{"kind":"enum","values":["error","warning","info"]},"status":{"kind":"enum","values":["pass","warning","fail"]}},"kind":"object","many":true},"pass_count":{"kind":"int"},"score_pct":{"kind":"int"},"total_rules":{"kind":"int"},"warn_count":{"kind":"int"}},"kind":"object"}}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of projects.bim_compliance refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:sys_conversation.sys_conversation__ck__fb93ee62 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_conversation" where ("kind" in (''dm'', ''group'', ''email'', ''task'')) is false' into n;
	if n > 0 then raise exception 'sys_conversation__ck__fb93ee62 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_conversation" add constraint "sys_conversation__ck__fb93ee62" check ("kind" in ('dm', 'group', 'email', 'task'));

-- step create:constraint:sys_conversation.sys_conversation__ck__7f853ba6 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_conversation" where ("status" in (''idle'', ''running'', ''stopped'')) is false' into n;
	if n > 0 then raise exception 'sys_conversation__ck__7f853ba6 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_conversation" add constraint "sys_conversation__ck__7f853ba6" check ("status" in ('idle', 'running', 'stopped'));

-- step create:constraint:sys_envoy.sys_envoy__ck__c813bbcb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_envoy" where ((coalesce("triage" = true, false) or coalesce("triage_scope" = ''all''::text, false))) is false' into n;
	if n > 0 then raise exception 'sys_envoy__ck__c813bbcb refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_envoy" add constraint "sys_envoy__ck__c813bbcb" check ((coalesce("triage" = true, false) or coalesce("triage_scope" = 'all'::text, false)));

-- step create:constraint:sys_invitation.sys_invitation__ck__e2d2706a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_invitation" where (("accepted_at" is null or "revoked_at" is null)) is false' into n;
	if n > 0 then raise exception 'sys_invitation__ck__e2d2706a refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_invitation" add constraint "sys_invitation__ck__e2d2706a" check (("accepted_at" is null or "revoked_at" is null));

-- step create:constraint:sys_message.sys_message__ck__b261603c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("role" in (''user'', ''assistant'', ''system'', ''tool'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__b261603c refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__b261603c" check ("role" in ('user', 'assistant', 'system', 'tool'));

-- step create:constraint:sys_message.sys_message__ck__72297355 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("state" in (''pending'', ''queued'', ''scheduled'', ''consumed'', ''cancelled'', ''confirm'', ''approved'', ''streaming'', ''running'', ''job'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__72297355 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__72297355" check ("state" in ('pending', 'queued', 'scheduled', 'consumed', 'cancelled', 'confirm', 'approved', 'streaming', 'running', 'job'));

-- step create:constraint:sys_message.sys_message__ck__b52b9954 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("mode" in (''agent'', ''plan'', ''compact'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__b52b9954 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__b52b9954" check ("mode" in ('agent', 'plan', 'compact'));

-- step create:constraint:sys_message.sys_message__ck__1573b699 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("direction" in (''inbound'', ''outbound'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__1573b699 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__1573b699" check ("direction" in ('inbound', 'outbound'));

-- step create:constraint:sys_message.sys_message__ck__d40d36b1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("origin" in (''live'', ''sync'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__d40d36b1 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__d40d36b1" check ("origin" in ('live', 'sync'));

-- step create:constraint:sys_message.sys_message__ck__ad7a04f4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where ("status" in (''queued'', ''sending'', ''sent'', ''uncertain'', ''deferred'', ''delivered'', ''read'', ''opened'', ''replied'', ''bounced'', ''failed'', ''complained'', ''skipped'')) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__ad7a04f4 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__ad7a04f4" check ("status" in ('queued', 'sending', 'sent', 'uncertain', 'deferred', 'delivered', 'read', 'opened', 'replied', 'bounced', 'failed', 'complained', 'skipped'));

-- step create:constraint:sys_message.sys_message__ck__a4c99d24 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("direction" is null or "integration" is not null)) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__a4c99d24 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__a4c99d24" check (("direction" is null or "integration" is not null));

-- step create:constraint:sys_message.sys_message__ck__da4868a3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("status" is null or coalesce("direction" = ''outbound''::text, false))) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__da4868a3 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__da4868a3" check (("status" is null or coalesce("direction" = 'outbound'::text, false)));

-- step create:constraint:sys_message.sys_message__ck__e1ef6fea (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_message" where (("origin" is null or "direction" is not null)) is false' into n;
	if n > 0 then raise exception 'sys_message__ck__e1ef6fea refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_message" add constraint "sys_message__ck__e1ef6fea" check (("origin" is null or "direction" is not null));

-- step create:constraint:sys_run.sys_run__ck__1b530e90 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("cause" in (''cron'', ''effect'', ''event'', ''schedule'', ''wake'', ''start'', ''retry'', ''handoff'', ''continue'', ''provider'', ''platform'', ''manual'', ''direct'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__1b530e90 refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__1b530e90" check ("cause" in ('cron', 'effect', 'event', 'schedule', 'wake', 'start', 'retry', 'handoff', 'continue', 'provider', 'platform', 'manual', 'direct'));

-- step create:constraint:sys_run.sys_run__ck__49750d0d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "sys_run" where ("state" in (''queued'', ''running'', ''waiting'', ''succeeded'', ''failed'', ''stopped'', ''skipped'')) is false' into n;
	if n > 0 then raise exception 'sys_run__ck__49750d0d refuses % existing row(s)', n; end if;
end $store$;
alter table "sys_run" add constraint "sys_run__ck__49750d0d" check ("state" in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'stopped', 'skipped'));

-- step create:constraint:projects.projects__ck__d061633e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where (("bim_compliance" is null or store_json_valid("bim_compliance", ''{"kind":"json","optional":true,"shape":{"fields":{"checked_at":{"kind":"text"},"fail_count":{"kind":"int"},"findings":{"fields":{"actual":{"kind":"text"},"affected_count":{"kind":"int"},"authority":{"kind":"enum","values":["corenet_x","bca","scdf","pub","ura","company_sop"]},"clause_ref":{"kind":"text","optional":true},"expected":{"kind":"text"},"remediation":{"kind":"text","optional":true},"rule_code":{"kind":"text"},"rule_name":{"kind":"text"},"sample_express_ids":{"kind":"int","many":true,"optional":true},"severity":{"kind":"enum","values":["error","warning","info"]},"status":{"kind":"enum","values":["pass","warning","fail"]}},"kind":"object","many":true},"pass_count":{"kind":"int"},"score_pct":{"kind":"int"},"total_rules":{"kind":"int"},"warn_count":{"kind":"int"}},"kind":"object"}}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'projects__ck__d061633e refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__d061633e" check (("bim_compliance" is null or store_json_valid("bim_compliance", '{"kind":"json","optional":true,"shape":{"fields":{"checked_at":{"kind":"text"},"fail_count":{"kind":"int"},"findings":{"fields":{"actual":{"kind":"text"},"affected_count":{"kind":"int"},"authority":{"kind":"enum","values":["corenet_x","bca","scdf","pub","ura","company_sop"]},"clause_ref":{"kind":"text","optional":true},"expected":{"kind":"text"},"remediation":{"kind":"text","optional":true},"rule_code":{"kind":"text"},"rule_name":{"kind":"text"},"sample_express_ids":{"kind":"int","many":true,"optional":true},"severity":{"kind":"enum","values":["error","warning","info"]},"status":{"kind":"enum","values":["pass","warning","fail"]}},"kind":"object","many":true},"pass_count":{"kind":"int"},"score_pct":{"kind":"int"},"total_rules":{"kind":"int"},"warn_count":{"kind":"int"}},"kind":"object"}}'::jsonb) is true));

-- step create:constraint:projects.projects__ck__e7af9a36 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "projects" where (("bim_costing_error" is null or coalesce("bim_costing_dirty" = false, false))) is false' into n;
	if n > 0 then raise exception 'projects__ck__e7af9a36 refuses % existing row(s)', n; end if;
end $store$;
alter table "projects" add constraint "projects__ck__e7af9a36" check (("bim_costing_error" is null or coalesce("bim_costing_dirty" = false, false)));
