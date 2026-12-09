-- 0005_schema.sql: 25 step(s), from 8e7a7797a0454d338a68b8919330269583212e6f84c031f5a021b217e5bdf2ca to e14074d1bdcdfbff8e345f8e909fbb38570f559a11f7ced7db66cd7b0a01c6c5.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: backfill: a derived column is filled from every row (time grows with the table).
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-rewrite: may rewrite the table; disk use and work grow with existing data.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step drop:index:vehicles.vehicles__gist__50d83c78 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "vehicles__gist__50d83c78";

-- step replace:index:vehicles.vehicles__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "vehicles__gin__242392e1";

-- step drop:constraint:vehicles.vehicles__ck__11917abe (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" drop constraint if exists "vehicles__ck__11917abe";

-- step drop:notNull:fleet_alerts.vehicle_id (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" alter column "vehicle_id" drop not null;

-- step drop:column:vehicles.destination_label (destructive)
-- accept: drop:column:vehicles.destination_label
-- operational risk: access-exclusive-lock
alter table "vehicles" drop column if exists "destination_label" cascade;

-- step drop:column:vehicles.destination_location (destructive)
-- accept: drop:column:vehicles.destination_location
-- operational risk: access-exclusive-lock
alter table "vehicles" drop column if exists "destination_location" cascade;

-- step replace:column:vehicles.fus_search (backfill)
-- operational risk: access-exclusive-lock
alter table "vehicles" drop column if exists fus_search cascade;

-- step create:function:fus_record_label_tracking_lookups_cebcfbe1 (additive)
create or replace function "fus_record_label_tracking_lookups_cebcfbe1"(text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT (coalesce((label_row.j #> ARRAY['token']), 'null'::jsonb) #>> '{}') AS value FROM (SELECT jsonb_build_object('token', to_jsonb("token")) AS j FROM (SELECT $1 AS "token") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:tracking_lookups (additive)
create table "tracking_lookups" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"token" text not null,
	"fus_record_label" text generated always as ("fus_record_label_tracking_lookups_cebcfbe1"("token")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_tracking_lookups_cebcfbe1"("token"), ''))) stored,
	"visitor" text not null,
	"delivery" uuid
);

-- step replace:column:vehicles.fus_search (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "vehicles" add column fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_vehicles_f09c224b"("registration_no", "vehicle_name"), '') || ' ' || coalesce("registration_no"::text, '') || ' ' || coalesce("vehicle_name"::text, '') || ' ' || coalesce("transponder_id"::text, ''))) stored;

-- step replace:history:schema:drivers (additive)
select fus_history_register('drivers','{"audit":true,"computed":{"phone_key":{"expr":{"regex_replace":[{"field":"phone"},"\\D",""]},"kind":"text"}},"fields":{"email":{"format":"email","kind":"text","optional":true},"employee_code":{"kind":"text"},"full_name":{"kind":"text"},"license_class":{"default":"class_4","kind":"enum","values":["class_3","class_4","class_5","hazmat","crane"]},"license_expiry":{"kind":"date","optional":true},"license_number":{"kind":"text","optional":true},"notes":{"format":"markdown","kind":"text","optional":true},"phone":{"format":"phone","kind":"text","optional":true},"status":{"default":"active","kind":"enum","values":["active","on_leave","suspended","inactive"]}},"indexes":[{"on":["status"]},{"on":["phone_key"]}],"record_label":"record.employee_code + '' · '' + record.full_name","search":{"text":["employee_code","full_name","license_number","phone","email"]},"unique":[{"fields":["employee_code"],"import_key":true,"name":"employee_code"}]}'::jsonb);

-- step replace:history:schema:fleet_alerts (additive)
select fus_history_register('fleet_alerts','{"audit":true,"fields":{"alert_number":{"kind":"seq","pattern":"ALT-{yyyy}-{000}"},"alert_type":{"kind":"enum","values":["overspeed","geofence_enter","geofence_exit","excessive_idle","offline","route_delay","delivery_exception","compliance_expiry","maintenance_due","fuel_anomaly","safety_defect"]},"delivery_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"deliveries"},"driver_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"ended_at":{"kind":"instant","optional":true},"geofence_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"geofences"},"limit_kmh":{"kind":"decimal","optional":true,"scale":1},"location":{"kind":"point","optional":true},"measured_speed_kmh":{"kind":"decimal","optional":true,"scale":1},"occurrence_count":{"default":1,"kind":"int","min":1},"recorded_at":{"kind":"instant"},"resolution_notes":{"format":"markdown","kind":"text","optional":true},"resolved_at":{"kind":"instant","optional":true},"route_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"severity":{"default":"warning","kind":"enum","values":["info","warning","critical"]},"status":{"initial":"open","kind":"state","states":{"acknowledged":{"to":["resolved","open"]},"open":{"to":["acknowledged","resolved"]},"resolved":{"stamp":"resolved_at","to":[]}}},"summary":{"kind":"text"},"vehicle_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"cascade","optional":true,"to":"vehicles"}},"indexes":[{"on":["status","severity","recorded_at"]},{"on":["vehicle_id","status"]},{"on":["alert_type","status"]}],"locks":{"resolved_locked":{"except":["resolution_notes"],"where":{"status":{"eq":"resolved"}}}},"record_label":"record.alert_number != null ? record.alert_number + '' · '' + record.summary : record.summary","search":{"text":["alert_number","summary","resolution_notes"]}}'::jsonb);

-- step replace:history:schema:vehicles (additive)
select fus_history_register('vehicles','{"audit":true,"check":{"valid_fuel":{"or":[{"fuel_pct":{"is_null":true}},{"fuel_pct":{"gte":0,"lte":100}}]},"valid_next_service":{"or":[{"next_service_km":{"is_null":true}},{"next_service_km":{"gte":0}}]},"valid_odometer":{"odometer_km":{"gte":0}},"valid_speed":{"current_speed_kmh":{"gte":0},"speed_limit_kmh":{"gt":0}},"valid_tank":{"or":[{"tank_capacity_l":{"is_null":true}},{"tank_capacity_l":{"gt":0}}]}},"computed":{"is_overspeed":{"expr":{"gt":[{"field":"current_speed_kmh"},{"field":"speed_limit_kmh"}]},"kind":"bool"}},"fields":{"active_geofences":{"default":[],"kind":"text","many":true},"current_speed_kmh":{"default":0,"kind":"decimal","scale":1},"driver_id":{"inverse":"vehicles","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"fuel_pct":{"kind":"decimal","optional":true,"scale":1},"heading_deg":{"kind":"decimal","optional":true,"scale":1},"idle_since":{"kind":"instant","optional":true},"ignition_on":{"default":false,"kind":"bool"},"inspection_expiry":{"kind":"date","optional":true},"insurance_expiry":{"kind":"date","optional":true},"last_location":{"kind":"point","optional":true},"last_ping_at":{"kind":"instant","optional":true},"next_service_date":{"kind":"date","optional":true},"next_service_km":{"kind":"decimal","optional":true,"scale":1},"notes":{"format":"markdown","kind":"text","optional":true},"odometer_km":{"default":0,"kind":"decimal","scale":1},"registration_no":{"kind":"text"},"required_license_class":{"default":"class_3","kind":"enum","values":["class_3","class_4","class_5","hazmat","crane"]},"road_tax_expiry":{"kind":"date","optional":true},"service_interval_km":{"default":15000,"kind":"int","min":1,"optional":true},"speed_limit_kmh":{"default":70,"kind":"decimal","scale":1},"status":{"default":"available","kind":"enum","values":["available","en_route","idle","stopped","maintenance","offline"]},"tank_capacity_l":{"kind":"decimal","optional":true,"scale":1},"transponder_id":{"kind":"text"},"vehicle_name":{"kind":"text"},"vehicle_type":{"default":"lorry","kind":"enum","values":["van","lorry","tipper","crane_truck","trailer","pickup","tanker","car"]}},"indexes":[{"on":["status"]},{"on":["driver_id"]}],"record_label":"record.registration_no + '' · '' + record.vehicle_name","search":{"text":["registration_no","vehicle_name","transponder_id"]},"unique":[{"fields":["registration_no"],"name":"registration_no"},{"fields":["transponder_id"],"import_key":true,"name":"transponder_id"}]}'::jsonb);

-- step create:column:drivers.phone_key (backfill)
-- operational risk: table-rewrite, access-exclusive-lock
alter table "drivers" add column "phone_key" text generated always as ((regexp_replace("phone", '\D', '', 'g'))::text) stored;

-- step create:history:schema:tracking_lookups (additive)
select fus_history_register('tracking_lookups','{"audit":true,"fields":{"delivery":{"kind":"ref","on_delete":"cascade","optional":true,"to":"deliveries"},"token":{"kind":"text"},"visitor":{"default":{"var":"actor.id"},"kind":"ref","on_delete":"cascade","to":"sys_user"}},"record_label":"record.token"}'::jsonb);

-- step create:fk:tracking_lookups.tracking_lookups__fk__e8127085 (additive)
alter table "tracking_lookups" add constraint "tracking_lookups__fk__e8127085" foreign key ("visitor") references "sys_user" ("id") on delete cascade on update restrict;

-- step create:fk:tracking_lookups.tracking_lookups__fk__5cb6ad9e (additive)
alter table "tracking_lookups" add constraint "tracking_lookups__fk__5cb6ad9e" foreign key ("delivery") references "deliveries" ("id") on delete cascade on update restrict;

-- step replace:index:vehicles.vehicles__gin__242392e1 (additive)
-- operational risk: writes-blocked, table-scan
create index "vehicles__gin__242392e1" on "vehicles" using gin (fus_search);

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['approval_request','deliveries','drivers','fleet_alerts','geofences','routes','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','tracking_lookups','vehicle_logs','vehicles']::text[]));

-- step create:index:drivers.drivers__ix__1c9f4db2 (additive)
-- operational risk: writes-blocked, table-scan
create index "drivers__ix__1c9f4db2" on "drivers" ("phone_key");

-- step create:trigger:tracking_lookups.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "tracking_lookups" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{}}');

-- step create:index:tracking_lookups.tracking_lookups__gin__242392e1 (additive)
create index "tracking_lookups__gin__242392e1" on "tracking_lookups" using gin (fus_search);

-- step create:index:tracking_lookups.tracking_lookups__ix__5e38f475 (additive)
create index "tracking_lookups__ix__5e38f475" on "tracking_lookups" ("visitor");

-- step create:index:tracking_lookups.tracking_lookups__ix__a25ea8b3 (additive)
create index "tracking_lookups__ix__a25ea8b3" on "tracking_lookups" ("delivery");

-- step create:engine:audit:tracking_lookups (additive)
drop trigger if exists fus_audit on "tracking_lookups";
create trigger fus_audit after insert or update or delete on "tracking_lookups" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["delivery","deliveries"],["visitor","sys_user"]]');
