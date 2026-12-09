-- 0006_schema.sql: 3 step(s), from e14074d1bdcdfbff8e345f8e909fbb38570f559a11f7ced7db66cd7b0a01c6c5 to f69b9d4777d9fffbb0505926a72b5e3899ff0c10c99f184ef9aca7d73696fbc4.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.

-- step replace:history:schema:vehicles (additive)
select fus_history_register('vehicles','{"audit":true,"check":{"valid_fuel":{"or":[{"fuel_pct":{"is_null":true}},{"fuel_pct":{"gte":0,"lte":100}}]},"valid_next_service":{"or":[{"next_service_km":{"is_null":true}},{"next_service_km":{"gte":0}}]},"valid_odometer":{"odometer_km":{"gte":0}},"valid_speed":{"current_speed_kmh":{"gte":0},"speed_limit_kmh":{"gt":0}},"valid_tank":{"or":[{"tank_capacity_l":{"is_null":true}},{"tank_capacity_l":{"gt":0}}]}},"computed":{"is_overspeed":{"expr":{"gt":[{"field":"current_speed_kmh"},{"field":"speed_limit_kmh"}]},"kind":"bool"}},"fields":{"active_geofences":{"default":[],"kind":"text","many":true},"current_speed_kmh":{"default":0,"kind":"decimal","scale":1},"driver_id":{"inverse":"vehicles","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"fuel_pct":{"kind":"decimal","optional":true,"scale":1},"heading_deg":{"kind":"decimal","optional":true,"scale":1},"idle_since":{"kind":"instant","optional":true},"ignition_on":{"default":false,"kind":"bool"},"inspection_expiry":{"kind":"date","optional":true},"insurance_expiry":{"kind":"date","optional":true},"last_location":{"kind":"point","optional":true},"last_ping_at":{"kind":"instant","optional":true},"next_service_date":{"kind":"date","optional":true},"next_service_km":{"kind":"decimal","optional":true,"scale":1},"notes":{"format":"markdown","kind":"text","optional":true},"odometer_km":{"default":0,"kind":"decimal","scale":1},"registration_no":{"kind":"text"},"required_license_class":{"default":"class_3","kind":"enum","values":["class_3","class_4","class_5","hazmat","crane"]},"road_tax_expiry":{"kind":"date","optional":true},"service_due":{"default":false,"hidden":true,"kind":"bool"},"service_interval_km":{"default":15000,"kind":"int","min":1,"optional":true},"speed_limit_kmh":{"default":70,"kind":"decimal","scale":1},"status":{"default":"available","kind":"enum","values":["available","en_route","idle","stopped","maintenance","offline"]},"tank_capacity_l":{"kind":"decimal","optional":true,"scale":1},"transponder_id":{"kind":"text"},"vehicle_name":{"kind":"text"},"vehicle_type":{"default":"lorry","kind":"enum","values":["van","lorry","tipper","crane_truck","trailer","pickup","tanker","car"]}},"indexes":[{"on":["status"]},{"on":["driver_id"]}],"record_label":"record.registration_no + '' · '' + record.vehicle_name","search":{"text":["registration_no","vehicle_name","transponder_id"]},"unique":[{"fields":["registration_no"],"name":"registration_no"},{"fields":["transponder_id"],"import_key":true,"name":"transponder_id"}]}'::jsonb);

-- step create:column:vehicles.service_due (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "service_due" boolean default false;

-- step data:vehicles.service_due (data)
-- what the write transforms now store (`serviceKmDue`, src/lib/geo.ts): a next service odometer within 500 km of the
-- odometer. Only rows that disagree are touched, so a rerun changes nothing.
update "vehicles" set "service_due" = ("next_service_km" is not null and "odometer_km" + 500 >= "next_service_km")
where "service_due" is distinct from ("next_service_km" is not null and "odometer_km" + 500 >= "next_service_km");

-- step create:notNull:vehicles.service_due (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where "service_due" is null' into n;
	if n > 0 then raise exception 'notNull:vehicles.service_due refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" alter column "service_due" set not null;
