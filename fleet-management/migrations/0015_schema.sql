-- 0015_schema.sql: 29 step(s), from 9eac572ef2352a46312082748a7006929dc858bca6ee251a465d116653a9b292 to b678930d5a9a87b7d5b9f7dcb9be9b5fa24ac56d6442ab4f3836ed7040ef2a19.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:vehicles.vehicles__gin__5a40a3d7 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "vehicles__gin__5a40a3d7";

-- step replace:trigger:routes.store_row_rules (additive)
drop trigger if exists store_row_rules on "routes";

-- step replace:trigger:routes.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "routes";

-- step replace:trigger:routes.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "routes";

-- step replace:trigger:deliveries.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "deliveries";

-- step replace:trigger:deliveries.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "deliveries";

-- step replace:trigger:vehicles.store_row_rules (additive)
drop trigger if exists store_row_rules on "vehicles";

-- step drop:constraint:routes.routes__ck__1ea66dd1 (additive)
-- operational risk: access-exclusive-lock
alter table "routes" drop constraint if exists "routes__ck__1ea66dd1";

-- step drop:constraint:vehicles.vehicles__ck__4081f55b (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" drop constraint if exists "vehicles__ck__4081f55b";

-- step drop:notNull:vehicles.active_geofences (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" alter column "active_geofences" drop not null;

-- step drop:default:vehicles.active_geofences (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" alter column "active_geofences" drop default;

-- step drop:column:routes.waypoints (destructive)
-- accept: drop:column:routes.waypoints
-- operational risk: access-exclusive-lock
alter table "routes" drop column if exists "waypoints" cascade;

-- step replace:column:vehicles.active_geofences (destructive)
-- accept: replace:column:vehicles.active_geofences
-- operational risk: access-exclusive-lock
alter table "vehicles" rename column "active_geofences" to "_old_active_geofences";
alter table "vehicles" add column "active_geofences" jsonb;
update "vehicles" v
set
	"active_geofences" = (
		select coalesce(jsonb_agg(to_jsonb(matched.id) order by matched.id), '[]'::jsonb)
		from (
			select distinct g."id"::text as id
			from unnest(v."_old_active_geofences") as elem(val)
			join "geofences" g on g."code" = elem.val or g."id"::text = elem.val
		) matched
	),
	"revision" = v."revision" + 1,
	"updated_at" = now()
where cardinality(v."_old_active_geofences") > 0;
alter table "vehicles" drop column if exists "_old_active_geofences" cascade;

-- step replace:history:schema:routes (additive)
select fus_history_register('routes','{"audit":true,"check":{"valid_actual_distance":{"or":[{"actual_distance_km":{"is_null":true}},{"actual_distance_km":{"gte":0}}]},"valid_odometers":{"and":[{"or":[{"start_odometer_km":{"is_null":true}},{"start_odometer_km":{"gte":0}}]},{"or":[{"end_odometer_km":{"is_null":true}},{"end_odometer_km":{"gte":0}}]}]},"valid_window":{"planned_arrival":{"gte":{"field":"planned_departure"}}}},"fields":{"actual_arrival":{"kind":"instant","optional":true},"actual_departure":{"kind":"instant","optional":true},"actual_distance_km":{"kind":"decimal","optional":true,"scale":2},"cargo_notes":{"format":"markdown","kind":"text","optional":true},"destination_location":{"kind":"point"},"destination_name":{"kind":"text"},"driver_id":{"inverse":"routes","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"end_odometer_km":{"kind":"decimal","optional":true,"scale":1},"eta_minutes":{"kind":"int","min":0,"optional":true},"idle_minutes":{"default":0,"kind":"int","min":0},"kind":{"default":"dispatched","kind":"enum","values":["dispatched","unscheduled_trip"]},"max_speed_recorded_kmh":{"kind":"decimal","optional":true,"scale":1},"origin_location":{"kind":"point"},"origin_name":{"kind":"text"},"planned_arrival":{"kind":"instant"},"planned_departure":{"kind":"instant"},"planned_distance_km":{"default":0,"kind":"decimal","scale":2},"route_number":{"kind":"seq","pattern":"RTE-{yyyy}-{000}"},"start_odometer_km":{"kind":"decimal","optional":true,"scale":1},"status":{"initial":"planned","kind":"state","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","completed","cancelled"]}}},"title":{"kind":"text"},"track":{"kind":"custom","of":"route_track","optional":true},"vehicle_id":{"inverse":"routes","kind":"ref","on_delete":"restrict","to":"vehicles"}},"indexes":[{"on":["vehicle_id","status"]},{"on":["driver_id","status"]},{"on":["status","planned_departure"]},{"on":["kind"]}],"locks":{"closed_locked":{"except":["cargo_notes"],"where":{"status":{"in":["completed","cancelled"]}}}},"record_label":"record.route_number != null ? record.route_number + '' · '' + record.title : record.title","search":{"text":["route_number","title","origin_name","destination_name","cargo_notes"]}}'::jsonb);

-- step replace:history:schema:deliveries (additive)
select fus_history_register('deliveries','{"audit":true,"check":{"valid_quantities":{"and":[{"ordered_qty":{"gt":0}},{"or":[{"delivered_qty":{"is_null":true}},{"delivered_qty":{"gte":0}}]}]}},"fields":{"address":{"kind":"text"},"arrived_at":{"kind":"instant","optional":true},"cargo_summary":{"kind":"text","optional":true},"consignee_name":{"kind":"text"},"consignee_phone":{"format":"phone","kind":"text","optional":true},"delivered_qty":{"kind":"decimal","optional":true,"scale":2},"delivery_number":{"kind":"seq","pattern":"DEL-{yyyy}-{000}"},"do_reference":{"kind":"text","optional":true},"eta_minutes":{"kind":"int","min":0,"optional":true},"failure_reason":{"kind":"enum","optional":true,"values":["recipient_absent","wrong_address","refused_damaged","refused_wrong_item","site_closed","other"]},"location":{"kind":"point"},"notes":{"format":"markdown","kind":"text","optional":true},"ordered_qty":{"default":1,"kind":"decimal","scale":2},"pod_captured_at":{"kind":"instant","optional":true},"pod_distance_m":{"kind":"int","min":0,"optional":true},"pod_location":{"kind":"point","optional":true},"pod_photo_sha256":{"kind":"text","optional":true},"pod_photos":{"accept":["image/*","application/pdf"],"kind":"file","many":true,"max":"5MiB","optional":true},"pod_signed":{"default":false,"kind":"bool"},"pod_verification_status":{"default":"pending","kind":"enum","values":["pending","verified","off_site","unsigned","quantity_mismatch","duplicate_photo"]},"recipient_name":{"kind":"text","optional":true},"route_id":{"inverse":"deliveries","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"source_message_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"},"status":{"initial":"pending","kind":"state","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}},"stop_sequence":{"default":1,"kind":"int","min":1},"tracking_token":{"kind":"text","optional":true}},"indexes":[{"on":["route_id","stop_sequence"]},{"on":["status","pod_verification_status"]},{"on":["pod_photo_sha256"]},{"on":["source_message_id"]}],"locks":{"delivered_pod_locked":{"except":["notes","pod_verification_status","pod_photo_sha256"],"where":{"status":{"eq":"delivered"}}}},"record_label":"record.delivery_number != null ? record.delivery_number + '' · '' + record.consignee_name : record.consignee_name","search":{"text":["delivery_number","do_reference","consignee_name","address","tracking_token","recipient_name"]},"unique":[{"fields":["tracking_token"],"name":"tracking_token_unique","where":{"tracking_token":{"is_null":false}}}]}'::jsonb);

-- step replace:history:schema:vehicles (additive)
select fus_history_register('vehicles','{"audit":true,"check":{"valid_fuel":{"or":[{"fuel_pct":{"is_null":true}},{"fuel_pct":{"gte":0,"lte":100}}]},"valid_next_service":{"or":[{"next_service_km":{"is_null":true}},{"next_service_km":{"gte":0}}]},"valid_odometer":{"odometer_km":{"gte":0}},"valid_speed":{"current_speed_kmh":{"gte":0},"speed_limit_kmh":{"gt":0}},"valid_tank":{"or":[{"tank_capacity_l":{"is_null":true}},{"tank_capacity_l":{"gt":0}}]}},"computed":{"is_overspeed":{"expr":{"gt":[{"field":"current_speed_kmh"},{"field":"speed_limit_kmh"}]},"kind":"bool"}},"fields":{"active_geofences":{"kind":"ref","many":true,"optional":true,"to":"geofences"},"current_speed_kmh":{"default":0,"kind":"decimal","scale":1},"driver_id":{"inverse":"vehicles","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"fuel_pct":{"kind":"decimal","optional":true,"scale":1},"heading_deg":{"kind":"decimal","optional":true,"scale":1},"idle_since":{"kind":"instant","optional":true},"ignition_on":{"default":false,"kind":"bool"},"inspection_expiry":{"kind":"date","optional":true},"insurance_expiry":{"kind":"date","optional":true},"last_location":{"kind":"point","optional":true},"last_ping_at":{"kind":"instant","optional":true},"next_service_date":{"kind":"date","optional":true},"next_service_km":{"kind":"decimal","optional":true,"scale":1},"notes":{"format":"markdown","kind":"text","optional":true},"odometer_km":{"default":0,"kind":"decimal","scale":1},"registration_no":{"kind":"text"},"required_license_class":{"default":"class_3","kind":"enum","values":["class_3","class_4","class_5","hazmat","crane"]},"road_tax_expiry":{"kind":"date","optional":true},"service_due":{"default":false,"hidden":true,"kind":"bool"},"service_interval_km":{"default":15000,"kind":"int","min":1,"optional":true},"speed_limit_kmh":{"default":70,"kind":"decimal","scale":1},"status":{"default":"available","kind":"enum","values":["available","en_route","idle","stopped","maintenance","offline"]},"tank_capacity_l":{"kind":"decimal","optional":true,"scale":1},"transponder_id":{"kind":"text"},"vehicle_name":{"kind":"text"},"vehicle_type":{"default":"lorry","kind":"enum","values":["van","lorry","tipper","crane_truck","trailer","pickup","tanker","car"]}},"indexes":[{"on":["status"]},{"on":["driver_id"]}],"record_label":"record.registration_no + '' · '' + record.vehicle_name","search":{"text":["registration_no","vehicle_name","transponder_id"]},"unique":[{"fields":["registration_no"],"name":"registration_no"},{"fields":["transponder_id"],"import_key":true,"name":"transponder_id"}]}'::jsonb);

-- step replace:history:schema:vehicle_logs (additive)
select fus_history_register('vehicle_logs','{"audit":true,"check":{"valid_odometer":{"or":[{"odometer_km":{"is_null":true}},{"odometer_km":{"gte":0}}]}},"fields":{"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"5MiB","optional":true},"cost":{"currency":"SGD","kind":"money","optional":true},"details":{"kind":"custom","of":"vehicle_log_details","optional":true},"driver_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"kind":{"kind":"enum","values":["inspection","maintenance","fuel","incident"]},"location":{"kind":"point","optional":true},"log_number":{"kind":"seq","pattern":"LOG-{yyyy}-{000}"},"notes":{"format":"markdown","kind":"text","optional":true},"occurred_at":{"kind":"instant"},"odometer_km":{"kind":"decimal","optional":true,"scale":1},"route_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"source_message_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"},"status":{"initial":"open","kind":"state","states":{"completed":{"to":[]},"in_progress":{"to":["completed","waived"]},"open":{"to":["in_progress","completed","waived"]},"waived":{"to":[]}}},"summary":{"kind":"text"},"vehicle_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"cascade","to":"vehicles"}},"indexes":[{"on":["vehicle_id","kind","occurred_at"]},{"on":["driver_id","kind"]},{"on":["status"]},{"on":["source_message_id"]}],"locks":{"completed_log_locked":{"except":["notes","attachments"],"where":{"status":{"eq":"completed"}}}},"record_label":"record.log_number != null ? record.log_number + '' · '' + record.summary : record.summary","search":{"text":["log_number","summary","notes"]}}'::jsonb);

-- step create:column:deliveries.eta_minutes (additive)
-- operational risk: access-exclusive-lock
alter table "deliveries" add column "eta_minutes" int;

-- step create:column:deliveries.arrived_at (additive)
-- operational risk: access-exclusive-lock
alter table "deliveries" add column "arrived_at" timestamptz;

-- step data:vehicles.active_geofences (data)
-- hazard: the shape of vehicles.active_geofences changed; rows written under the old shape may not decode under the new one.
-- Transform them here (an UPDATE over vehicles); the check below counts the rows the new shape still refuses.
-- step check:vehicles.active_geofences (validating)
do $store$ declare n bigint; begin
	execute 'select count(*) from "vehicles" where "active_geofences" is not null and store_json_valid("active_geofences", ''{"kind":"ref","many":true,"optional":true,"to":"geofences"}''::jsonb) is not true' into n;
	if n > 0 then raise exception 'the shape of vehicles.active_geofences refuses % existing row(s)', n; end if;
end $store$;

-- step create:constraint:deliveries.deliveries__ck__2b730288 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "deliveries" where ("eta_minutes" >= 0) is false' into n;
	if n > 0 then raise exception 'deliveries__ck__2b730288 refuses % existing row(s)', n; end if;
end $store$;
alter table "deliveries" add constraint "deliveries__ck__2b730288" check ("eta_minutes" >= 0);

-- step create:constraint:deliveries.deliveries__ck__4de0ee62 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "deliveries" where (isfinite("arrived_at")) is false' into n;
	if n > 0 then raise exception 'deliveries__ck__4de0ee62 refuses % existing row(s)', n; end if;
end $store$;
alter table "deliveries" add constraint "deliveries__ck__4de0ee62" check (isfinite("arrived_at"));

-- step create:constraint:vehicles.vehicles__ck__14c88c20 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (("active_geofences" is null or store_json_valid("active_geofences", ''{"kind":"ref","many":true,"optional":true,"to":"geofences"}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__14c88c20 refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__14c88c20" check (("active_geofences" is null or store_json_valid("active_geofences", '{"kind":"ref","many":true,"optional":true,"to":"geofences"}'::jsonb) is true));

-- step replace:trigger:routes.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "routes" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"planned","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","completed","cancelled"]}}}}}');

-- step replace:trigger:routes.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "routes" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"actual_arrival":["actual_arrival"],"actual_departure":["actual_departure"],"actual_distance_km":["actual_distance_km"],"cargo_notes":["cargo_notes"],"destination_location":["destination_location"],"destination_name":["destination_name"],"driver_id":["driver_id"],"end_odometer_km":["end_odometer_km"],"eta_minutes":["eta_minutes"],"idle_minutes":["idle_minutes"],"kind":["kind"],"max_speed_recorded_kmh":["max_speed_recorded_kmh"],"origin_location":["origin_location"],"origin_name":["origin_name"],"planned_arrival":["planned_arrival"],"planned_departure":["planned_departure"],"planned_distance_km":["planned_distance_km"],"start_odometer_km":["start_odometer_km"],"status":["status"],"title":["title"],"track":["track"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"routes__lock__6d835f77","except":["cargo_notes"],"name":"closed_locked","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"planned","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","completed","cancelled"]}}}}}');

-- step replace:trigger:routes.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "routes" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"actual_arrival":["actual_arrival"],"actual_departure":["actual_departure"],"actual_distance_km":["actual_distance_km"],"cargo_notes":["cargo_notes"],"destination_location":["destination_location"],"destination_name":["destination_name"],"driver_id":["driver_id"],"end_odometer_km":["end_odometer_km"],"eta_minutes":["eta_minutes"],"idle_minutes":["idle_minutes"],"kind":["kind"],"max_speed_recorded_kmh":["max_speed_recorded_kmh"],"origin_location":["origin_location"],"origin_name":["origin_name"],"planned_arrival":["planned_arrival"],"planned_departure":["planned_departure"],"planned_distance_km":["planned_distance_km"],"start_odometer_km":["start_odometer_km"],"status":["status"],"title":["title"],"track":["track"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"routes__lock__6d835f77","except":["cargo_notes"],"name":"closed_locked","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"planned","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","completed","cancelled"]}}}}}');

-- step replace:trigger:deliveries.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "deliveries" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"address":["address"],"arrived_at":["arrived_at"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"eta_minutes":["eta_minutes"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status","pod_photo_sha256"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step replace:trigger:deliveries.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "deliveries" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"address":["address"],"arrived_at":["arrived_at"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"eta_minutes":["eta_minutes"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status","pod_photo_sha256"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed","pending"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed","pending"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step replace:trigger:vehicles.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "vehicles" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step replace:engine:audit:vehicles (additive)
drop trigger if exists fus_audit on "vehicles";
create trigger fus_audit after insert or update or delete on "vehicles" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["active_geofences","geofences"],["driver_id","drivers"]]');
