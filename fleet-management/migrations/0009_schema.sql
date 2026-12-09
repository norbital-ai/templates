-- 0009_schema.sql: 39 step(s), from 71b8ca7141d61ec787b03729bbe1fc5dad9e7d975b4f5132689ba9435fc7fa67 to 593a118960c52481614b2ffca137f4467a88345f2284a07d22bc66582ee0df36.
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

-- step replace:trigger:deliveries.store_row_rules (additive)
drop trigger if exists store_row_rules on "deliveries";

-- step replace:trigger:deliveries.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "deliveries";

-- step replace:trigger:deliveries.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "deliveries";

-- step drop:fk:requestor.requestor__fk__5c80de5d (additive)
-- operational risk: access-exclusive-lock
alter table "requestor" drop constraint if exists "requestor__fk__5c80de5d";

-- step drop:constraint:approval_request.approval_request__ck__74b8639f (additive)
-- operational risk: access-exclusive-lock
alter table "approval_request" drop constraint if exists "approval_request__ck__74b8639f";

-- step drop:constraint:fleet_alerts.fleet_alerts__ck__53b61711 (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" drop constraint if exists "fleet_alerts__ck__53b61711";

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

-- step replace:history:schema:fleet_alerts (additive)
select fus_history_register('fleet_alerts','{"audit":true,"fields":{"alert_number":{"kind":"seq","pattern":"ALT-{yyyy}-{000}"},"alert_type":{"kind":"enum","values":["overspeed","geofence_enter","geofence_exit","excessive_idle","offline","route_delay","delivery_exception","compliance_expiry","maintenance_due","fuel_anomaly","safety_defect","message_intake"]},"delivery_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"deliveries"},"driver_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"ended_at":{"kind":"instant","optional":true},"geofence_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"geofences"},"limit_kmh":{"kind":"decimal","optional":true,"scale":1},"location":{"kind":"point","optional":true},"measured_speed_kmh":{"kind":"decimal","optional":true,"scale":1},"occurrence_count":{"default":1,"kind":"int","min":1},"recorded_at":{"kind":"instant"},"resolution_notes":{"format":"markdown","kind":"text","optional":true},"resolved_at":{"kind":"instant","optional":true},"route_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"severity":{"default":"warning","kind":"enum","values":["info","warning","critical"]},"status":{"initial":"open","kind":"state","states":{"acknowledged":{"to":["resolved","open"]},"open":{"to":["acknowledged","resolved"]},"resolved":{"stamp":"resolved_at","to":[]}}},"summary":{"kind":"text"},"vehicle_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"cascade","optional":true,"to":"vehicles"}},"indexes":[{"on":["status","severity","recorded_at"]},{"on":["vehicle_id","status"]},{"on":["alert_type","status"]}],"locks":{"resolved_locked":{"except":["resolution_notes"],"where":{"status":{"eq":"resolved"}}}},"record_label":"record.alert_number != null ? record.alert_number + '' · '' + record.summary : record.summary","search":{"text":["alert_number","summary","resolution_notes"]}}'::jsonb);

-- step replace:history:schema:deliveries (additive)
select fus_history_register('deliveries','{"audit":true,"check":{"valid_quantities":{"and":[{"ordered_qty":{"gt":0}},{"or":[{"delivered_qty":{"is_null":true}},{"delivered_qty":{"gte":0}}]}]}},"fields":{"address":{"kind":"text"},"cargo_summary":{"kind":"text","optional":true},"consignee_name":{"kind":"text"},"consignee_phone":{"format":"phone","kind":"text","optional":true},"delivered_qty":{"kind":"decimal","optional":true,"scale":2},"delivery_number":{"kind":"seq","pattern":"DEL-{yyyy}-{000}"},"do_reference":{"kind":"text","optional":true},"failure_reason":{"kind":"enum","optional":true,"values":["recipient_absent","wrong_address","refused_damaged","refused_wrong_item","site_closed","other"]},"location":{"kind":"point"},"notes":{"format":"markdown","kind":"text","optional":true},"ordered_qty":{"default":1,"kind":"decimal","scale":2},"pod_captured_at":{"kind":"instant","optional":true},"pod_distance_m":{"kind":"int","min":0,"optional":true},"pod_location":{"kind":"point","optional":true},"pod_photo_sha256":{"kind":"text","optional":true},"pod_photos":{"accept":["image/*","application/pdf"],"kind":"file","many":true,"max":"5MiB","optional":true},"pod_signed":{"default":false,"kind":"bool"},"pod_verification_status":{"default":"pending","kind":"enum","values":["pending","verified","off_site","unsigned","quantity_mismatch","duplicate_photo"]},"recipient_name":{"kind":"text","optional":true},"route_id":{"inverse":"deliveries","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"source_message_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"},"status":{"initial":"pending","kind":"state","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}},"stop_sequence":{"default":1,"kind":"int","min":1},"tracking_token":{"kind":"text","optional":true}},"indexes":[{"on":["route_id","stop_sequence"]},{"on":["status","pod_verification_status"]},{"on":["pod_photo_sha256"]}],"locks":{"delivered_pod_locked":{"except":["notes","pod_verification_status"],"where":{"status":{"eq":"delivered"}}}},"record_label":"record.delivery_number != null ? record.delivery_number + '' · '' + record.consignee_name : record.consignee_name","search":{"text":["delivery_number","do_reference","consignee_name","address","tracking_token","recipient_name"]},"unique":[{"fields":["tracking_token"],"name":"tracking_token_unique","where":{"tracking_token":{"is_null":false}}}]}'::jsonb);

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

-- step create:constraint:fleet_alerts.fleet_alerts__ck__aa884acc (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" where ("alert_type" in (''overspeed'', ''geofence_enter'', ''geofence_exit'', ''excessive_idle'', ''offline'', ''route_delay'', ''delivery_exception'', ''compliance_expiry'', ''maintenance_due'', ''fuel_anomaly'', ''safety_defect'', ''message_intake'')) is false' into n;
	if n > 0 then raise exception 'fleet_alerts__ck__aa884acc refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__ck__aa884acc" check ("alert_type" in ('overspeed', 'geofence_enter', 'geofence_exit', 'excessive_idle', 'offline', 'route_delay', 'delivery_exception', 'compliance_expiry', 'maintenance_due', 'fuel_anomaly', 'safety_defect', 'message_intake'));

-- step replace:trigger:deliveries.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "deliveries" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step replace:trigger:deliveries.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "deliveries" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"address":["address"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step replace:trigger:deliveries.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "deliveries" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"address":["address"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step create:index:approval_request.approval_request__ux__fad33ea9 (additive)
-- operational risk: writes-blocked, table-scan
create unique index "approval_request__ux__fad33ea9" on "approval_request" ("model", "record") where ("status" = 'Pending'::text);

-- step data:workspace_notices (data)
update "sys_notification" set "source" = 'workspace' where "id" like 'event:%' or "id" like 'alert:%';
delete from "sys_config" where "key" in ('alerts.cooldown', 'alerts.history');
