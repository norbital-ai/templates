-- 0006_schema.sql: 42 step(s), from 224319462a25f3f005467d285050449b105955d243be547c07d7799e7d8d1733 to 2fcd15b4d1b60a4df89b31fc73b4c472c46fa906020e706c373871816ac09a92.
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

-- step replace:history:schema:holding (additive)
select fus_history_register('holding','{"audit":true,"check":{"loan_is_owed":{"or":[{"asset_class":{"ne":"loan"}},{"value_base":{"lte":"0"}}]}},"fields":{"accrued_interest":{"kind":"decimal","optional":true,"scale":2},"asset_class":{"default":"equity","kind":"enum","values":["equity","structured","fund","bond","metal","cash","loan","other"]},"avg_cost":{"kind":"decimal","optional":true,"scale":4},"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"cost_value":{"kind":"decimal","optional":true,"scale":2},"currency":{"kind":"currency"},"detail":{"kind":"text","optional":true},"documents":{"accept":["application/pdf","image/png","image/jpeg","text/csv"],"kind":"file","many":true,"max":"32MiB","optional":true},"from_high_pct":{"kind":"decimal","optional":true,"scale":2},"fx_rate":{"kind":"decimal","optional":true,"scale":6},"insights":{"fields":{"headline":{"kind":"text"},"source_name":{"kind":"text","optional":true},"url":{"kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"instrument":{"kind":"text"},"isin":{"kind":"text","optional":true},"live_change_pct":{"kind":"decimal","optional":true,"scale":2},"live_price":{"kind":"decimal","optional":true,"scale":4},"live_value_base":{"kind":"decimal","optional":true,"scale":2},"market_value":{"default":0,"kind":"decimal","scale":2},"money_flow":{"kind":"decimal","optional":true,"scale":2},"movement":{"kind":"enum","optional":true,"values":["surge","active","normal","quiet"]},"pnl_history":{"fields":{"date":{"kind":"date"},"pnl":{"kind":"decimal","scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2}},"key":"date","kind":"object","many":true,"optional":true},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"price_date":{"kind":"date","optional":true},"price_updated_at":{"kind":"instant","optional":true},"quantity":{"default":1,"kind":"decimal","scale":4},"research_at":{"kind":"instant","optional":true},"research_direction":{"kind":"text","optional":true},"research_summary":{"format":"markdown","kind":"text","optional":true},"risk_rating":{"kind":"int","max":5,"min":1,"optional":true},"rsi":{"kind":"decimal","optional":true,"scale":2},"sources":{"fields":{"label":{"kind":"text"},"url":{"kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"symbol":{"kind":"text","optional":true},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]},"unit_price":{"kind":"decimal","optional":true,"scale":4},"unrealised_pl":{"kind":"decimal","optional":true,"scale":2},"value_base":{"kind":"decimal","scale":2},"volatility_pct":{"kind":"decimal","optional":true,"scale":2},"volume_ratio":{"kind":"decimal","optional":true,"scale":2}},"record_label":"record.instrument","search":{"text":["instrument","symbol","detail","research_direction","research_summary"]},"unique":[{"fields":["instrument","currency"],"import_key":true,"name":"holding_key"}]}'::jsonb);

-- step replace:history:schema:portfolio_settings (additive)
select fus_history_register('portfolio_settings','{"audit":true,"fields":{"base_currency":{"kind":"currency"},"benchmarks":{"fields":{"name":{"kind":"text","optional":true},"symbol":{"kind":"text"}},"key":"symbol","kind":"object","many":true,"optional":true},"report_channel":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_integration"},"report_focus":{"kind":"text","optional":true}},"record_label":"''Portfolio settings''"}'::jsonb);

-- step replace:history:schema:report (additive)
select fus_history_register('report','{"audit":true,"fields":{"allocation":{"fields":{"label":{"kind":"text"},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"label","kind":"object","many":true,"optional":true},"base_currency":{"kind":"currency"},"cash":{"kind":"decimal","scale":2},"day_change":{"kind":"decimal","optional":true,"scale":2},"exposure":{"fields":{"currency":{"kind":"text"},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"currency","kind":"object","many":true,"optional":true},"for_date":{"kind":"date"},"fx_used":{"fields":{"pair":{"kind":"text"},"rate":{"kind":"decimal","scale":6}},"key":"pair","kind":"object","many":true,"optional":true},"headline":{"format":"markdown","kind":"text"},"invested":{"kind":"decimal","scale":2},"liabilities":{"kind":"decimal","scale":2},"market_view":{"format":"markdown","kind":"text","optional":true},"markets":{"fields":{"change_1m_pct":{"kind":"decimal","optional":true,"scale":2},"change_1w_pct":{"kind":"decimal","optional":true,"scale":2},"change_1y_pct":{"kind":"decimal","optional":true,"scale":2},"change_pct":{"kind":"decimal","optional":true,"scale":2},"instrument":{"kind":"text"},"level":{"kind":"decimal","scale":2},"pressure":{"kind":"enum","optional":true,"values":["buying","balanced","selling"]},"trend":{"kind":"enum","optional":true,"values":["up","sideways","down"]}},"key":"instrument","kind":"object","many":true,"optional":true},"net_assets":{"kind":"decimal","scale":2},"positions":{"fields":{"analysis":{"format":"markdown","kind":"text","optional":true},"call":{"kind":"enum","optional":true,"values":["buy","sell","hold","watch"]},"change_pct":{"kind":"decimal","optional":true,"scale":2},"confidence":{"kind":"decimal","optional":true,"scale":2},"headline":{"kind":"text","optional":true},"instrument":{"kind":"text"},"pnl":{"kind":"decimal","scale":2},"pnl_pct":{"kind":"decimal","optional":true,"scale":2},"symbol":{"kind":"text","optional":true},"value":{"kind":"decimal","scale":2},"weight":{"kind":"decimal","scale":2}},"key":"instrument","kind":"object","many":true,"optional":true},"sources":{"fields":{"at":{"kind":"instant"},"publisher":{"kind":"text"},"title":{"kind":"text"},"url":{"format":"url","kind":"text"}},"key":"url","kind":"object","many":true,"optional":true},"summary":{"format":"markdown","kind":"text"},"unrealised_pl":{"kind":"decimal","optional":true,"scale":2},"warnings":{"fields":{"category":{"kind":"enum","values":["fx","quote","benchmark","research","model","delivery"]},"message":{"kind":"text"},"subject":{"kind":"text"}},"kind":"object","many":true,"optional":true}},"record_label":"''Portfolio report · '' + string(record.for_date)","search":{"text":["headline","summary","market_view"]},"unique":[{"fields":["for_date"],"name":"one_per_day"}]}'::jsonb);

-- step create:column:approval_request.requester (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" add column "requester" text;

-- step data:approval_request (data)
update "approval_request" r set "status" = a.state, "requester" = coalesce(a.requestor_user, a.requestor) from fus_approvals a where a.id = r.id;

-- step create:column:sys_notification.source (additive)
-- operational risk: access-exclusive-lock
alter table "sys_notification" add column "source" text default 'app'::text;

-- step create:column:holding.avg_cost (additive)
-- operational risk: access-exclusive-lock
alter table "holding" add column "avg_cost" numeric;

-- step create:column:holding.unit_price (additive)
-- operational risk: access-exclusive-lock
alter table "holding" add column "unit_price" numeric;

-- step create:column:holding.fx_rate (additive)
-- operational risk: access-exclusive-lock
alter table "holding" add column "fx_rate" numeric;

-- step create:column:portfolio_settings.report_focus (additive)
-- operational risk: access-exclusive-lock
alter table "portfolio_settings" add column "report_focus" text;

-- step create:column:report.warnings (additive)
-- operational risk: access-exclusive-lock
alter table "report" add column "warnings" jsonb;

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

-- step create:constraint:holding.holding__ck__2b145f67 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where ("avg_cost" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("avg_cost", 4) = "avg_cost") is false' into n;
	if n > 0 then raise exception 'holding__ck__2b145f67 refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__2b145f67" check ("avg_cost" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("avg_cost", 4) = "avg_cost");

-- step create:constraint:holding.holding__ck__b6b6665c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where ("unit_price" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("unit_price", 4) = "unit_price") is false' into n;
	if n > 0 then raise exception 'holding__ck__b6b6665c refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__b6b6665c" check ("unit_price" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("unit_price", 4) = "unit_price");

-- step create:constraint:holding.holding__ck__687f4577 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "holding" where ("fx_rate" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("fx_rate", 6) = "fx_rate") is false' into n;
	if n > 0 then raise exception 'holding__ck__687f4577 refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__ck__687f4577" check ("fx_rate" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("fx_rate", 6) = "fx_rate");

-- step data:holding.instrument (data)
-- Lines that share a name and a currency are told apart by a number, so the key below refuses none of them.
update "holding" set "instrument" = "holding"."instrument" || ' (' || twin.n || ')'
from (select "id", row_number() over (partition by "instrument", "currency" order by "id") as n from "holding") twin
where twin."id" = "holding"."id" and twin.n > 1;

-- step create:constraint:holding.holding__uq__1b5dbbda (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "holding" group by "instrument", "currency" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'holding__uq__1b5dbbda refuses % existing row(s)', n; end if;
end $store$;
alter table "holding" add constraint "holding__uq__1b5dbbda" unique nulls not distinct ("instrument", "currency");

-- step create:constraint:report.report__ck__0c51b72f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "report" where (("warnings" is null or store_json_valid("warnings", ''{"fields":{"category":{"kind":"enum","values":["fx","quote","benchmark","research","model","delivery"]},"message":{"kind":"text"},"subject":{"kind":"text"}},"kind":"object","many":true,"optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'report__ck__0c51b72f refuses % existing row(s)', n; end if;
end $store$;
alter table "report" add constraint "report__ck__0c51b72f" check (("warnings" is null or store_json_valid("warnings", '{"fields":{"category":{"kind":"enum","values":["fx","quote","benchmark","research","model","delivery"]},"message":{"kind":"text"},"subject":{"kind":"text"}},"kind":"object","many":true,"optional":true}'::jsonb) is true));

-- step create:index:approval_request.approval_request__ux__fad33ea9 (additive)
-- operational risk: writes-blocked, table-scan
create unique index "approval_request__ux__fad33ea9" on "approval_request" ("model", "record") where ("status" = 'Pending'::text);

-- step data:workspace_notices (data)
update "sys_notification" set "source" = 'workspace' where "id" like 'event:%' or "id" like 'alert:%';
delete from "sys_config" where "key" in ('alerts.cooldown', 'alerts.history');
