-- 0002_schema.sql: 168 step(s), from e365d13b55114cf6f4b3c39abf6d75a41571439d95f438cf73cf376952d75688 to 01b5c4f330d5b7a1f76438268c53609982aeb825f9161609b40a2271e78c5753.
-- Edit freely: `verify` replays every file on a scratch database and compares it with the schema.
-- hazard: additive: adds an object or widens a stored type without discarding existing values.
-- hazard: DESTRUCTIVE: drops data (a table or a stored column) or rebuilds it; runs only under its accept line.
-- hazard: validating: refuses, naming the constraint and the row count, if existing rows break it.
-- operational risk: access-exclusive-lock: may acquire an ACCESS EXCLUSIVE lock, blocking reads and writes while held.
-- operational risk: table-scan: may scan existing rows; work grows with the table.
-- operational risk: writes-blocked: may block table writers, or conflicting row writers for an UPDATE.

-- step drop:trigger:telemetry_pings.store_row_rules (additive)
drop trigger if exists store_row_rules on "telemetry_pings";

-- step drop:trigger:telemetry_pings.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "telemetry_pings";

-- step drop:trigger:telemetry_pings.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "telemetry_pings";

-- step drop:index:telemetry_pings.telemetry_pings__gist__bb1c4cd7 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "telemetry_pings__gist__bb1c4cd7";

-- step drop:index:telemetry_pings.telemetry_pings__gin__242392e1 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "telemetry_pings__gin__242392e1";

-- step drop:index:telemetry_pings.telemetry_pings__ix__89134843 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "telemetry_pings__ix__89134843";

-- step drop:index:telemetry_pings.telemetry_pings__ix__d8eb7aac (additive)
-- operational risk: access-exclusive-lock
drop index if exists "telemetry_pings__ix__d8eb7aac";

-- step drop:index:telemetry_pings.telemetry_pings__ix__1babb5a4 (additive)
-- operational risk: access-exclusive-lock
drop index if exists "telemetry_pings__ix__1babb5a4";

-- step replace:trigger:fleet_alerts.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "fleet_alerts";

-- step replace:trigger:fleet_alerts.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "fleet_alerts";

-- step replace:trigger:routes.store_statement_rules_update (additive)
drop trigger if exists store_statement_rules_update on "routes";

-- step replace:trigger:routes.store_statement_rules_delete (additive)
drop trigger if exists store_statement_rules_delete on "routes";

-- step drop:fk:telemetry_pings.telemetry_pings__fk__96675671 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__fk__96675671";

-- step drop:fk:telemetry_pings.telemetry_pings__fk__e8865523 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__fk__e8865523";

-- step drop:constraint:fleet_alerts.fleet_alerts__ck__a609798c (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" drop constraint if exists "fleet_alerts__ck__a609798c";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__a6c148ea (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__a6c148ea";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__3ff6ce43 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__3ff6ce43";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__e59ac590 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__e59ac590";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__2a2166c8 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__2a2166c8";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__59d37111 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__59d37111";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__c754df42 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__c754df42";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__5f5ae9d4 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__5f5ae9d4";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__c47030b4 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__c47030b4";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__babbdfa2 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__babbdfa2";

-- step drop:constraint:telemetry_pings.telemetry_pings__ex__8ec199ca (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ex__8ec199ca";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__0bc395cb (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__0bc395cb";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__c9f2e974 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__c9f2e974";

-- step drop:constraint:telemetry_pings.telemetry_pings__ck__7a5aee23 (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop constraint if exists "telemetry_pings__ck__7a5aee23";

-- step drop:constraint:vehicles.vehicles__uq__91253f56 (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" drop constraint if exists "vehicles__uq__91253f56";

-- step drop:constraint:vehicles.vehicles__uq__a8429021 (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" drop constraint if exists "vehicles__uq__a8429021";

-- step drop:notNull:telemetry_pings.ignition_on (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "ignition_on" drop not null;

-- step drop:notNull:telemetry_pings.location (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "location" drop not null;

-- step drop:notNull:telemetry_pings.recorded_at (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "recorded_at" drop not null;

-- step drop:notNull:telemetry_pings.source (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "source" drop not null;

-- step drop:notNull:telemetry_pings.speed_kmh (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "speed_kmh" drop not null;

-- step drop:notNull:telemetry_pings.transponder_id (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "transponder_id" drop not null;

-- step drop:notNull:telemetry_pings.vehicle_id (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "vehicle_id" drop not null;

-- step drop:default:telemetry_pings.ignition_on (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "ignition_on" drop default;

-- step drop:default:telemetry_pings.source (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "source" drop default;

-- step drop:default:telemetry_pings.speed_kmh (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" alter column "speed_kmh" drop default;

-- step drop:column:telemetry_pings.altitude_m (destructive)
-- accept: drop:column:telemetry_pings.altitude_m
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "altitude_m" cascade;

-- step drop:column:telemetry_pings.external_ping_id (destructive)
-- accept: drop:column:telemetry_pings.external_ping_id
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "external_ping_id" cascade;

-- step drop:column:telemetry_pings.fuel_pct (destructive)
-- accept: drop:column:telemetry_pings.fuel_pct
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "fuel_pct" cascade;

-- step drop:column:telemetry_pings.hdop (destructive)
-- accept: drop:column:telemetry_pings.hdop
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "hdop" cascade;

-- step drop:column:telemetry_pings.heading_deg (destructive)
-- accept: drop:column:telemetry_pings.heading_deg
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "heading_deg" cascade;

-- step drop:column:telemetry_pings.ignition_on (destructive)
-- accept: drop:column:telemetry_pings.ignition_on
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "ignition_on" cascade;

-- step drop:column:telemetry_pings.location (destructive)
-- accept: drop:column:telemetry_pings.location
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "location" cascade;

-- step drop:column:telemetry_pings.odometer_km (destructive)
-- accept: drop:column:telemetry_pings.odometer_km
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "odometer_km" cascade;

-- step drop:column:telemetry_pings.recorded_at (destructive)
-- accept: drop:column:telemetry_pings.recorded_at
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "recorded_at" cascade;

-- step drop:column:telemetry_pings.source (destructive)
-- accept: drop:column:telemetry_pings.source
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "source" cascade;

-- step drop:column:telemetry_pings.speed_kmh (destructive)
-- accept: drop:column:telemetry_pings.speed_kmh
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "speed_kmh" cascade;

-- step drop:column:telemetry_pings.transponder_id (destructive)
-- accept: drop:column:telemetry_pings.transponder_id
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "transponder_id" cascade;

-- step drop:column:telemetry_pings.fus_record_label (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "fus_record_label" cascade;

-- step drop:column:telemetry_pings.fus_search (additive)
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists fus_search cascade;

-- step drop:column:telemetry_pings.route_id (destructive)
-- accept: drop:column:telemetry_pings.route_id
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "route_id" cascade;

-- step drop:column:telemetry_pings.vehicle_id (destructive)
-- accept: drop:column:telemetry_pings.vehicle_id
-- operational risk: access-exclusive-lock
alter table "telemetry_pings" drop column if exists "vehicle_id" cascade;

-- step drop:table:telemetry_pings (destructive)
-- accept: drop:table:telemetry_pings
-- operational risk: access-exclusive-lock
drop table if exists "telemetry_pings" cascade;

-- step drop:function:fus_record_label_telemetry_pings_5b8eb29a (additive)
drop function if exists "fus_record_label_telemetry_pings_5b8eb29a"(numeric, text) cascade;

-- step create:function:fus_record_label_deliveries_2c19ad04 (additive)
create or replace function "fus_record_label_deliveries_2c19ad04"(text, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['delivery_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['delivery_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['delivery_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['consignee_name']), 'null'::jsonb) AS right_value OFFSET 0) label_1) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['delivery_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['delivery_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN coalesce((label_row.j #> ARRAY['consignee_name']), 'null'::jsonb) ELSE 'null'::jsonb END) #>> '{}') AS value FROM (SELECT jsonb_build_object('delivery_number', to_jsonb("delivery_number"), 'consignee_name', to_jsonb("consignee_name")) AS j FROM (SELECT $1 AS "consignee_name", $2 AS "delivery_number") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:function:fus_record_label_vehicle_logs_b4e5cc45 (additive)
create or replace function "fus_record_label_vehicle_logs_b4e5cc45"(text, text) returns text language sql immutable parallel safe set timezone = 'UTC' as $record_label$SELECT CASE
		WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN NULL
		WHEN left(value, 1) IN ('{', '[') AND pg_input_is_valid(value, 'jsonb') THEN NULL
		WHEN value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}([.]\d+)?)?(Z|[+-]\d{2}:\d{2})$' THEN
			CASE WHEN (value::timestamptz AT TIME ZONE 'UTC')::time = '00:00:00'::time THEN to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')
			ELSE to_char(value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') END
		ELSE nullif(btrim(value), '') END
		FROM (SELECT ((CASE WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['log_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['log_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS TRUE THEN (SELECT CASE WHEN jsonb_typeof(label_1.left_value) = 'string' AND jsonb_typeof(label_1.right_value) = 'string' THEN to_jsonb((label_1.left_value #>> '{}') || (label_1.right_value #>> '{}')) WHEN jsonb_typeof(label_1.left_value) = 'array' AND jsonb_typeof(label_1.right_value) = 'array' THEN label_1.left_value || label_1.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_1.left_value) = 'number' THEN (label_1.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_1.right_value) = 'number' THEN (label_1.right_value #>> '{}') END)::numeric) END FROM (SELECT (SELECT CASE WHEN jsonb_typeof(label_0.left_value) = 'string' AND jsonb_typeof(label_0.right_value) = 'string' THEN to_jsonb((label_0.left_value #>> '{}') || (label_0.right_value #>> '{}')) WHEN jsonb_typeof(label_0.left_value) = 'array' AND jsonb_typeof(label_0.right_value) = 'array' THEN label_0.left_value || label_0.right_value ELSE to_jsonb((CASE WHEN jsonb_typeof(label_0.left_value) = 'number' THEN (label_0.left_value #>> '{}') END)::numeric + (CASE WHEN jsonb_typeof(label_0.right_value) = 'number' THEN (label_0.right_value #>> '{}') END)::numeric) END FROM (SELECT coalesce((label_row.j #> ARRAY['log_number']), 'null'::jsonb) AS left_value, to_jsonb(' · '::text) AS right_value OFFSET 0) label_0) AS left_value, coalesce((label_row.j #> ARRAY['summary']), 'null'::jsonb) AS right_value OFFSET 0) label_1) WHEN (CASE WHEN jsonb_typeof(to_jsonb((coalesce((label_row.j #> ARRAY['log_number']), 'null'::jsonb) <> 'null'::jsonb))) = 'boolean' THEN (to_jsonb((coalesce((label_row.j #> ARRAY['log_number']), 'null'::jsonb) <> 'null'::jsonb)) #>> '{}') END)::boolean IS FALSE THEN coalesce((label_row.j #> ARRAY['summary']), 'null'::jsonb) ELSE 'null'::jsonb END) #>> '{}') AS value FROM (SELECT jsonb_build_object('log_number', to_jsonb("log_number"), 'summary', to_jsonb("summary")) AS j FROM (SELECT $1 AS "log_number", $2 AS "summary") label_inputs) label_row OFFSET 0) label_value$record_label$;

-- step create:table:deliveries (additive)
create table "deliveries" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"delivery_number" text not null,
	"stop_sequence" int default '1'::int not null,
	"do_reference" text,
	"consignee_name" text not null,
	"consignee_phone" text,
	"address" text not null,
	"location" point not null,
	"cargo_summary" text,
	"ordered_qty" numeric default '1'::numeric not null,
	"delivered_qty" numeric,
	"status" text default 'pending' not null,
	"tracking_token" text,
	"recipient_name" text,
	"pod_signed" boolean default false not null,
	"pod_captured_at" timestamptz,
	"pod_location" point,
	"pod_distance_m" int,
	"pod_photos" jsonb,
	"pod_photo_sha256" text,
	"pod_verification_status" text default 'pending'::text not null,
	"failure_reason" text,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_deliveries_2c19ad04"("consignee_name", "delivery_number")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_deliveries_2c19ad04"("consignee_name", "delivery_number"), '') || ' ' || coalesce("delivery_number"::text, '') || ' ' || coalesce("do_reference"::text, '') || ' ' || coalesce("consignee_name"::text, '') || ' ' || coalesce("address"::text, '') || ' ' || coalesce("tracking_token"::text, '') || ' ' || coalesce("recipient_name"::text, ''))) stored,
	"route_id" uuid,
	"source_message_id" text,
	constraint "deliveries__uq__b7d38e23" unique nulls not distinct ("delivery_number") deferrable initially immediate,
	constraint "deliveries__ck__5106bfd6" check ("stop_sequence" >= 1),
	constraint "deliveries__ck__6a7ad3da" check ("consignee_phone" ~ '^\+?[0-9][0-9 ()\-.]{2,}$'),
	constraint "deliveries__ck__59d37111" check ("location"[1] between -90 and 90 and "location"[0] between -180 and 180),
	constraint "deliveries__ck__b59f3b97" check ("ordered_qty" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("ordered_qty", 2) = "ordered_qty"),
	constraint "deliveries__ck__42e051e6" check ("delivered_qty" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("delivered_qty", 2) = "delivered_qty"),
	constraint "deliveries__ck__6e1769bb" check ("status" in ('arrived', 'delivered', 'en_route', 'failed', 'partial', 'pending')),
	constraint "deliveries__ck__38d41958" check (isfinite("pod_captured_at")),
	constraint "deliveries__ck__942bd82f" check ("pod_location"[1] between -90 and 90 and "pod_location"[0] between -180 and 180),
	constraint "deliveries__ck__bcf1dbbc" check ("pod_distance_m" >= 0),
	constraint "deliveries__ck__5de88ebf" check (("pod_photos" is null or store_json_valid("pod_photos", '{"accept":["image/*","application/pdf"],"kind":"file","many":true,"max":"5MiB","optional":true}'::jsonb) is true)),
	constraint "deliveries__ck__698d2a8c" check ("pod_verification_status" in ('pending', 'verified', 'off_site', 'unsigned', 'quantity_mismatch', 'duplicate_photo')),
	constraint "deliveries__ck__98e7c99e" check ("failure_reason" in ('recipient_absent', 'wrong_address', 'refused_damaged', 'refused_wrong_item', 'site_closed', 'other')),
	constraint "deliveries__ex__2c38c7c8" exclude using btree ("tracking_token" with =) where ("tracking_token" is not null) deferrable initially immediate,
	constraint "deliveries__ck__ebe0a362" check ((coalesce("ordered_qty" > '0'::numeric, false) and ("delivered_qty" is null or coalesce("delivered_qty" >= '0'::numeric, false))))
);

-- step create:table:vehicle_logs (additive)
create table "vehicle_logs" ("id" uuid primary key, revision int not null default 1, created_at timestamptz not null default now(), created_by text, updated_at timestamptz not null default now(), updated_by text,
	"log_number" text not null,
	"kind" text not null,
	"occurred_at" timestamptz not null,
	"odometer_km" numeric,
	"status" text default 'open' not null,
	"summary" text not null,
	"cost" numeric,
	"location" point,
	"details" jsonb,
	"attachments" jsonb,
	"notes" text,
	"fus_record_label" text generated always as ("fus_record_label_vehicle_logs_b4e5cc45"("log_number", "summary")) stored,
	fus_search tsvector generated always as (fus_search_document(coalesce("fus_record_label_vehicle_logs_b4e5cc45"("log_number", "summary"), '') || ' ' || coalesce("log_number"::text, '') || ' ' || coalesce("summary"::text, '') || ' ' || coalesce("notes"::text, ''))) stored,
	"vehicle_id" uuid not null,
	"driver_id" uuid,
	"route_id" uuid,
	"source_message_id" text,
	constraint "vehicle_logs__uq__da7e7ef4" unique nulls not distinct ("log_number") deferrable initially immediate,
	constraint "vehicle_logs__ck__118f71f1" check ("kind" in ('inspection', 'maintenance', 'fuel', 'incident')),
	constraint "vehicle_logs__ck__096096fe" check (isfinite("occurred_at")),
	constraint "vehicle_logs__ck__c754df42" check ("odometer_km" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("odometer_km", 1) = "odometer_km"),
	constraint "vehicle_logs__ck__65417903" check ("status" in ('completed', 'in_progress', 'open', 'waived')),
	constraint "vehicle_logs__ck__51a39b0f" check ("cost" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("cost", 2) = "cost"),
	constraint "vehicle_logs__ck__59d37111" check ("location"[1] between -90 and 90 and "location"[0] between -180 and 180),
	constraint "vehicle_logs__ck__d5b839dd" check (("details" is null or store_json_valid("details", '{"kind":"custom","of":"vehicle_log_details","optional":true}'::jsonb) is true)),
	constraint "vehicle_logs__ck__fe9f6609" check (("attachments" is null or store_json_valid("attachments", '{"accept":["*/*"],"kind":"file","many":true,"max":"5MiB","optional":true}'::jsonb) is true)),
	constraint "vehicle_logs__ck__7a5aee23" check (("odometer_km" is null or coalesce("odometer_km" >= '0'::numeric, false)))
);

-- step replace:history:schema:fleet_alerts (additive)
select fus_history_register('fleet_alerts','{"audit":true,"fields":{"alert_number":{"kind":"seq","pattern":"ALT-{yyyy}-{000}"},"alert_type":{"kind":"enum","values":["overspeed","geofence_enter","geofence_exit","excessive_idle","offline","route_delay","delivery_exception","compliance_expiry","maintenance_due","fuel_anomaly","safety_defect"]},"delivery_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"deliveries"},"driver_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"ended_at":{"kind":"instant","optional":true},"geofence_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"geofences"},"limit_kmh":{"kind":"decimal","optional":true,"scale":1},"location":{"kind":"point","optional":true},"measured_speed_kmh":{"kind":"decimal","optional":true,"scale":1},"occurrence_count":{"default":1,"kind":"int","min":1},"recorded_at":{"kind":"instant"},"resolution_notes":{"format":"markdown","kind":"text","optional":true},"resolved_at":{"kind":"instant","optional":true},"route_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"severity":{"default":"warning","kind":"enum","values":["info","warning","critical"]},"status":{"initial":"open","kind":"state","states":{"acknowledged":{"to":["resolved","open"]},"open":{"to":["acknowledged","resolved"]},"resolved":{"stamp":"resolved_at","to":[]}}},"summary":{"kind":"text"},"vehicle_id":{"inverse":"fleet_alerts","kind":"ref","on_delete":"cascade","to":"vehicles"}},"indexes":[{"on":["status","severity","recorded_at"]},{"on":["vehicle_id","status"]},{"on":["alert_type","status"]}],"locks":{"resolved_locked":{"except":["resolution_notes"],"where":{"status":{"eq":"resolved"}}}},"record_label":"record.alert_number != null ? record.alert_number + '' · '' + record.summary : record.summary","search":{"text":["alert_number","summary","resolution_notes"]}}'::jsonb);

-- step replace:history:schema:geofences (additive)
select fus_history_register('geofences','{"audit":true,"check":{"positive_speed_limit":{"or":[{"speed_limit_kmh":{"is_null":true}},{"speed_limit_kmh":{"gt":0}}]}},"fields":{"active":{"default":true,"kind":"bool"},"alert_on_enter":{"default":false,"kind":"bool"},"alert_on_exit":{"default":false,"kind":"bool"},"boundary":{"kind":"custom","of":"geofence_boundary","optional":true},"center":{"kind":"point"},"code":{"kind":"text"},"max_idle_minutes":{"kind":"int","min":1,"optional":true},"name":{"kind":"text"},"notes":{"format":"markdown","kind":"text","optional":true},"radius_m":{"default":250,"kind":"int","min":25},"shape":{"default":"circle","kind":"enum","values":["circle","polygon"]},"speed_limit_kmh":{"kind":"decimal","optional":true,"scale":1},"zone_type":{"default":"depot","kind":"enum","values":["depot","job_site","customer","corridor","restricted"]}},"indexes":[{"on":["active","zone_type"]}],"record_label":"record.code + '' · '' + record.name","search":{"text":["code","name","notes"]},"unique":[{"fields":["code"],"import_key":true,"name":"code"}]}'::jsonb);

-- step replace:history:schema:routes (additive)
select fus_history_register('routes','{"audit":true,"check":{"valid_actual_distance":{"or":[{"actual_distance_km":{"is_null":true}},{"actual_distance_km":{"gte":0}}]},"valid_odometers":{"and":[{"or":[{"start_odometer_km":{"is_null":true}},{"start_odometer_km":{"gte":0}}]},{"or":[{"end_odometer_km":{"is_null":true}},{"end_odometer_km":{"gte":0}}]}]},"valid_window":{"planned_arrival":{"gte":{"field":"planned_departure"}}}},"fields":{"actual_arrival":{"kind":"instant","optional":true},"actual_departure":{"kind":"instant","optional":true},"actual_distance_km":{"kind":"decimal","optional":true,"scale":2},"cargo_notes":{"format":"markdown","kind":"text","optional":true},"destination_location":{"kind":"point"},"destination_name":{"kind":"text"},"driver_id":{"inverse":"routes","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"end_odometer_km":{"kind":"decimal","optional":true,"scale":1},"eta_minutes":{"kind":"int","min":0,"optional":true},"idle_minutes":{"default":0,"kind":"int","min":0},"kind":{"default":"dispatched","kind":"enum","values":["dispatched","unscheduled_trip"]},"max_speed_recorded_kmh":{"kind":"decimal","optional":true,"scale":1},"origin_location":{"kind":"point"},"origin_name":{"kind":"text"},"planned_arrival":{"kind":"instant"},"planned_departure":{"kind":"instant"},"planned_distance_km":{"default":0,"kind":"decimal","scale":2},"route_number":{"kind":"seq","pattern":"RTE-{yyyy}-{000}"},"start_odometer_km":{"kind":"decimal","optional":true,"scale":1},"status":{"initial":"planned","kind":"state","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","cancelled"]}}},"title":{"kind":"text"},"track":{"kind":"custom","of":"route_track","optional":true},"vehicle_id":{"inverse":"routes","kind":"ref","on_delete":"restrict","to":"vehicles"},"waypoints":{"kind":"custom","of":"route_waypoints","optional":true}},"indexes":[{"on":["vehicle_id","status"]},{"on":["driver_id","status"]},{"on":["status","planned_departure"]},{"on":["kind"]}],"locks":{"closed_locked":{"except":["cargo_notes"],"where":{"status":{"in":["completed","cancelled"]}}}},"record_label":"record.route_number != null ? record.route_number + '' · '' + record.title : record.title","search":{"text":["route_number","title","origin_name","destination_name","cargo_notes"]}}'::jsonb);

-- step replace:history:schema:vehicles (additive)
select fus_history_register('vehicles','{"audit":true,"check":{"valid_fuel":{"or":[{"fuel_pct":{"is_null":true}},{"fuel_pct":{"gte":0,"lte":100}}]},"valid_next_service":{"or":[{"next_service_km":{"is_null":true}},{"next_service_km":{"gte":0}}]},"valid_odometer":{"odometer_km":{"gte":0}},"valid_speed":{"current_speed_kmh":{"gte":0},"speed_limit_kmh":{"gt":0}},"valid_tank":{"or":[{"tank_capacity_l":{"is_null":true}},{"tank_capacity_l":{"gt":0}}]}},"computed":{"is_overspeed":{"expr":{"gt":[{"field":"current_speed_kmh"},{"field":"speed_limit_kmh"}]},"kind":"bool"}},"fields":{"active_geofences":{"default":[],"kind":"text","many":true},"current_speed_kmh":{"default":0,"kind":"decimal","scale":1},"destination_label":{"kind":"text","optional":true},"destination_location":{"kind":"point","optional":true},"driver_id":{"inverse":"vehicles","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"fuel_pct":{"kind":"decimal","optional":true,"scale":1},"heading_deg":{"kind":"decimal","optional":true,"scale":1},"idle_since":{"kind":"instant","optional":true},"ignition_on":{"default":false,"kind":"bool"},"inspection_expiry":{"kind":"date","optional":true},"insurance_expiry":{"kind":"date","optional":true},"last_location":{"kind":"point","optional":true},"last_ping_at":{"kind":"instant","optional":true},"next_service_date":{"kind":"date","optional":true},"next_service_km":{"kind":"decimal","optional":true,"scale":1},"notes":{"format":"markdown","kind":"text","optional":true},"odometer_km":{"default":0,"kind":"decimal","scale":1},"registration_no":{"kind":"text"},"required_license_class":{"default":"class_3","kind":"enum","values":["class_3","class_4","class_5","hazmat","crane"]},"road_tax_expiry":{"kind":"date","optional":true},"service_interval_km":{"default":15000,"kind":"int","min":1,"optional":true},"speed_limit_kmh":{"default":70,"kind":"decimal","scale":1},"status":{"default":"available","kind":"enum","values":["available","en_route","idle","stopped","maintenance","offline"]},"tank_capacity_l":{"kind":"decimal","optional":true,"scale":1},"transponder_id":{"kind":"text"},"vehicle_name":{"kind":"text"},"vehicle_type":{"default":"lorry","kind":"enum","values":["van","lorry","tipper","crane_truck","trailer","pickup","tanker","car"]}},"indexes":[{"on":["status"]},{"on":["driver_id"]}],"record_label":"record.registration_no + '' · '' + record.vehicle_name","search":{"text":["registration_no","vehicle_name","transponder_id","destination_label"]},"unique":[{"fields":["registration_no"],"name":"registration_no"},{"fields":["transponder_id"],"import_key":true,"name":"transponder_id"}]}'::jsonb);

-- step create:column:fleet_alerts.ended_at (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" add column "ended_at" timestamptz;

-- step create:column:fleet_alerts.occurrence_count (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" add column "occurrence_count" int default '1'::int;

-- step create:column:geofences.shape (additive)
-- operational risk: access-exclusive-lock
alter table "geofences" add column "shape" text default 'circle'::text;

-- step create:column:geofences.boundary (additive)
-- operational risk: access-exclusive-lock
alter table "geofences" add column "boundary" jsonb;

-- step create:column:geofences.max_idle_minutes (additive)
-- operational risk: access-exclusive-lock
alter table "geofences" add column "max_idle_minutes" int;

-- step create:column:routes.kind (additive)
-- operational risk: access-exclusive-lock
alter table "routes" add column "kind" text default 'dispatched'::text;

-- step create:column:routes.track (additive)
-- operational risk: access-exclusive-lock
alter table "routes" add column "track" jsonb;

-- step create:column:routes.start_odometer_km (additive)
-- operational risk: access-exclusive-lock
alter table "routes" add column "start_odometer_km" numeric;

-- step create:column:routes.end_odometer_km (additive)
-- operational risk: access-exclusive-lock
alter table "routes" add column "end_odometer_km" numeric;

-- step create:column:routes.idle_minutes (additive)
-- operational risk: access-exclusive-lock
alter table "routes" add column "idle_minutes" int default '0'::int;

-- step create:column:vehicles.required_license_class (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "required_license_class" text default 'class_3'::text;

-- step create:column:vehicles.tank_capacity_l (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "tank_capacity_l" numeric;

-- step create:column:vehicles.insurance_expiry (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "insurance_expiry" date;

-- step create:column:vehicles.road_tax_expiry (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "road_tax_expiry" date;

-- step create:column:vehicles.inspection_expiry (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "inspection_expiry" date;

-- step create:column:vehicles.service_interval_km (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "service_interval_km" int default '15000'::int;

-- step create:column:vehicles.next_service_km (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "next_service_km" numeric;

-- step create:column:vehicles.next_service_date (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "next_service_date" date;

-- step create:column:vehicles.idle_since (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "idle_since" timestamptz;

-- step create:column:vehicles.active_geofences (additive)
-- operational risk: access-exclusive-lock
alter table "vehicles" add column "active_geofences" text[] default '{}'::text[];

-- step create:column:fleet_alerts.driver_id (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" add column "driver_id" uuid;

-- step create:column:fleet_alerts.delivery_id (additive)
-- operational risk: access-exclusive-lock
alter table "fleet_alerts" add column "delivery_id" uuid;

-- step create:history:schema:deliveries (additive)
select fus_history_register('deliveries','{"audit":true,"check":{"valid_quantities":{"and":[{"ordered_qty":{"gt":0}},{"or":[{"delivered_qty":{"is_null":true}},{"delivered_qty":{"gte":0}}]}]}},"fields":{"address":{"kind":"text"},"cargo_summary":{"kind":"text","optional":true},"consignee_name":{"kind":"text"},"consignee_phone":{"format":"phone","kind":"text","optional":true},"delivered_qty":{"kind":"decimal","optional":true,"scale":2},"delivery_number":{"kind":"seq","pattern":"DEL-{yyyy}-{000}"},"do_reference":{"kind":"text","optional":true},"failure_reason":{"kind":"enum","optional":true,"values":["recipient_absent","wrong_address","refused_damaged","refused_wrong_item","site_closed","other"]},"location":{"kind":"point"},"notes":{"format":"markdown","kind":"text","optional":true},"ordered_qty":{"default":1,"kind":"decimal","scale":2},"pod_captured_at":{"kind":"instant","optional":true},"pod_distance_m":{"kind":"int","min":0,"optional":true},"pod_location":{"kind":"point","optional":true},"pod_photo_sha256":{"kind":"text","optional":true},"pod_photos":{"accept":["image/*","application/pdf"],"kind":"file","many":true,"max":"5MiB","optional":true},"pod_signed":{"default":false,"kind":"bool"},"pod_verification_status":{"default":"pending","kind":"enum","values":["pending","verified","off_site","unsigned","quantity_mismatch","duplicate_photo"]},"recipient_name":{"kind":"text","optional":true},"route_id":{"inverse":"deliveries","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"source_message_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"},"status":{"initial":"pending","kind":"state","states":{"arrived":{"to":["delivered","partial","failed"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}},"stop_sequence":{"default":1,"kind":"int","min":1},"tracking_token":{"kind":"text","optional":true}},"indexes":[{"on":["route_id","stop_sequence"]},{"on":["status","pod_verification_status"]},{"on":["pod_photo_sha256"]}],"locks":{"delivered_pod_locked":{"except":["notes","pod_verification_status"],"where":{"status":{"eq":"delivered"}}}},"record_label":"record.delivery_number != null ? record.delivery_number + '' · '' + record.consignee_name : record.consignee_name","search":{"text":["delivery_number","do_reference","consignee_name","address","tracking_token","recipient_name"]},"unique":[{"fields":["tracking_token"],"name":"tracking_token_unique","where":{"tracking_token":{"is_null":false}}}]}'::jsonb);

-- step create:history:schema:vehicle_logs (additive)
select fus_history_register('vehicle_logs','{"audit":true,"check":{"valid_odometer":{"or":[{"odometer_km":{"is_null":true}},{"odometer_km":{"gte":0}}]}},"fields":{"attachments":{"accept":["*/*"],"kind":"file","many":true,"max":"5MiB","optional":true},"cost":{"currency":"SGD","kind":"money","optional":true},"details":{"kind":"custom","of":"vehicle_log_details","optional":true},"driver_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"set_null","optional":true,"to":"drivers"},"kind":{"kind":"enum","values":["inspection","maintenance","fuel","incident"]},"location":{"kind":"point","optional":true},"log_number":{"kind":"seq","pattern":"LOG-{yyyy}-{000}"},"notes":{"format":"markdown","kind":"text","optional":true},"occurred_at":{"kind":"instant"},"odometer_km":{"kind":"decimal","optional":true,"scale":1},"route_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"set_null","optional":true,"to":"routes"},"source_message_id":{"kind":"ref","on_delete":"set_null","optional":true,"to":"sys_message"},"status":{"initial":"open","kind":"state","states":{"completed":{"to":[]},"in_progress":{"to":["completed","waived"]},"open":{"to":["in_progress","completed","waived"]},"waived":{"to":[]}}},"summary":{"kind":"text"},"vehicle_id":{"inverse":"vehicle_logs","kind":"ref","on_delete":"cascade","to":"vehicles"}},"indexes":[{"on":["vehicle_id","kind","occurred_at"]},{"on":["driver_id","kind"]},{"on":["status"]}],"locks":{"completed_log_locked":{"except":["notes","attachments"],"where":{"status":{"eq":"completed"}}}},"record_label":"record.log_number != null ? record.log_number + '' · '' + record.summary : record.summary","search":{"text":["log_number","summary","notes"]}}'::jsonb);

-- step create:notNull:fleet_alerts.occurrence_count (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" where "occurrence_count" is null' into n;
	if n > 0 then raise exception 'notNull:fleet_alerts.occurrence_count refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" alter column "occurrence_count" set not null;

-- step create:notNull:geofences.shape (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "geofences" where "shape" is null' into n;
	if n > 0 then raise exception 'notNull:geofences.shape refuses % existing row(s)', n; end if;
end $store$;
alter table "geofences" alter column "shape" set not null;

-- step create:notNull:routes.kind (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where "kind" is null' into n;
	if n > 0 then raise exception 'notNull:routes.kind refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" alter column "kind" set not null;

-- step create:notNull:routes.idle_minutes (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where "idle_minutes" is null' into n;
	if n > 0 then raise exception 'notNull:routes.idle_minutes refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" alter column "idle_minutes" set not null;

-- step create:notNull:vehicles.required_license_class (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where "required_license_class" is null' into n;
	if n > 0 then raise exception 'notNull:vehicles.required_license_class refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" alter column "required_license_class" set not null;

-- step create:notNull:vehicles.active_geofences (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where "active_geofences" is null' into n;
	if n > 0 then raise exception 'notNull:vehicles.active_geofences refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" alter column "active_geofences" set not null;

-- step create:constraint:fleet_alerts.fleet_alerts__ck__53b61711 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" where ("alert_type" in (''overspeed'', ''geofence_enter'', ''geofence_exit'', ''excessive_idle'', ''offline'', ''route_delay'', ''delivery_exception'', ''compliance_expiry'', ''maintenance_due'', ''fuel_anomaly'', ''safety_defect'')) is false' into n;
	if n > 0 then raise exception 'fleet_alerts__ck__53b61711 refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__ck__53b61711" check ("alert_type" in ('overspeed', 'geofence_enter', 'geofence_exit', 'excessive_idle', 'offline', 'route_delay', 'delivery_exception', 'compliance_expiry', 'maintenance_due', 'fuel_anomaly', 'safety_defect'));

-- step create:constraint:fleet_alerts.fleet_alerts__ck__c67b4f5f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" where (isfinite("ended_at")) is false' into n;
	if n > 0 then raise exception 'fleet_alerts__ck__c67b4f5f refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__ck__c67b4f5f" check (isfinite("ended_at"));

-- step create:constraint:fleet_alerts.fleet_alerts__ck__f0e92891 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" where ("occurrence_count" >= 1) is false' into n;
	if n > 0 then raise exception 'fleet_alerts__ck__f0e92891 refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__ck__f0e92891" check ("occurrence_count" >= 1);

-- step create:constraint:geofences.geofences__ck__b8c1ec42 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "geofences" where ("shape" in (''circle'', ''polygon'')) is false' into n;
	if n > 0 then raise exception 'geofences__ck__b8c1ec42 refuses % existing row(s)', n; end if;
end $store$;
alter table "geofences" add constraint "geofences__ck__b8c1ec42" check ("shape" in ('circle', 'polygon'));

-- step create:constraint:geofences.geofences__ck__71c7d2b4 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "geofences" where (("boundary" is null or store_json_valid("boundary", ''{"kind":"custom","of":"geofence_boundary","optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'geofences__ck__71c7d2b4 refuses % existing row(s)', n; end if;
end $store$;
alter table "geofences" add constraint "geofences__ck__71c7d2b4" check (("boundary" is null or store_json_valid("boundary", '{"kind":"custom","of":"geofence_boundary","optional":true}'::jsonb) is true));

-- step create:constraint:geofences.geofences__ck__b3c25dcf (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "geofences" where ("max_idle_minutes" >= 1) is false' into n;
	if n > 0 then raise exception 'geofences__ck__b3c25dcf refuses % existing row(s)', n; end if;
end $store$;
alter table "geofences" add constraint "geofences__ck__b3c25dcf" check ("max_idle_minutes" >= 1);

-- step create:constraint:routes.routes__ck__20ca4c7e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where ("kind" in (''dispatched'', ''unscheduled_trip'')) is false' into n;
	if n > 0 then raise exception 'routes__ck__20ca4c7e refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__20ca4c7e" check ("kind" in ('dispatched', 'unscheduled_trip'));

-- step create:constraint:routes.routes__ck__b458b691 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where (("track" is null or store_json_valid("track", ''{"kind":"custom","of":"route_track","optional":true}''::jsonb) is true)) is false' into n;
	if n > 0 then raise exception 'routes__ck__b458b691 refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__b458b691" check (("track" is null or store_json_valid("track", '{"kind":"custom","of":"route_track","optional":true}'::jsonb) is true));

-- step create:constraint:routes.routes__ck__d048440c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where ("start_odometer_km" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("start_odometer_km", 1) = "start_odometer_km") is false' into n;
	if n > 0 then raise exception 'routes__ck__d048440c refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__d048440c" check ("start_odometer_km" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("start_odometer_km", 1) = "start_odometer_km");

-- step create:constraint:routes.routes__ck__9b7030a3 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where ("end_odometer_km" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("end_odometer_km", 1) = "end_odometer_km") is false' into n;
	if n > 0 then raise exception 'routes__ck__9b7030a3 refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__9b7030a3" check ("end_odometer_km" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("end_odometer_km", 1) = "end_odometer_km");

-- step create:constraint:routes.routes__ck__ebdcc060 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where ("idle_minutes" >= 0) is false' into n;
	if n > 0 then raise exception 'routes__ck__ebdcc060 refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__ebdcc060" check ("idle_minutes" >= 0);

-- step create:constraint:routes.routes__ck__0b24398b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where (("actual_distance_km" is null or coalesce("actual_distance_km" >= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'routes__ck__0b24398b refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__0b24398b" check (("actual_distance_km" is null or coalesce("actual_distance_km" >= '0'::numeric, false)));

-- step create:constraint:routes.routes__ck__a9c8030d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "routes" where ((("start_odometer_km" is null or coalesce("start_odometer_km" >= ''0''::numeric, false)) and ("end_odometer_km" is null or coalesce("end_odometer_km" >= ''0''::numeric, false)))) is false' into n;
	if n > 0 then raise exception 'routes__ck__a9c8030d refuses % existing row(s)', n; end if;
end $store$;
alter table "routes" add constraint "routes__ck__a9c8030d" check ((("start_odometer_km" is null or coalesce("start_odometer_km" >= '0'::numeric, false)) and ("end_odometer_km" is null or coalesce("end_odometer_km" >= '0'::numeric, false))));

-- step create:constraint:vehicles.vehicles__ck__e808ec67 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where ("required_license_class" in (''class_3'', ''class_4'', ''class_5'', ''hazmat'', ''crane'')) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__e808ec67 refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__e808ec67" check ("required_license_class" in ('class_3', 'class_4', 'class_5', 'hazmat', 'crane'));

-- step create:constraint:vehicles.vehicles__ck__11d07163 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where ("tank_capacity_l" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("tank_capacity_l", 1) = "tank_capacity_l") is false' into n;
	if n > 0 then raise exception 'vehicles__ck__11d07163 refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__11d07163" check ("tank_capacity_l" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("tank_capacity_l", 1) = "tank_capacity_l");

-- step create:constraint:vehicles.vehicles__ck__9f45320d (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (isfinite("insurance_expiry")) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__9f45320d refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__9f45320d" check (isfinite("insurance_expiry"));

-- step create:constraint:vehicles.vehicles__ck__cec73a7e (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (isfinite("road_tax_expiry")) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__cec73a7e refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__cec73a7e" check (isfinite("road_tax_expiry"));

-- step create:constraint:vehicles.vehicles__ck__2ef0a3de (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (isfinite("inspection_expiry")) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__2ef0a3de refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__2ef0a3de" check (isfinite("inspection_expiry"));

-- step create:constraint:vehicles.vehicles__ck__1ab16288 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where ("service_interval_km" >= 1) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__1ab16288 refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__1ab16288" check ("service_interval_km" >= 1);

-- step create:constraint:vehicles.vehicles__ck__e1f3f4b1 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where ("next_service_km" not in (''NaN''::numeric, ''Infinity''::numeric, ''-Infinity''::numeric) and round("next_service_km", 1) = "next_service_km") is false' into n;
	if n > 0 then raise exception 'vehicles__ck__e1f3f4b1 refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__e1f3f4b1" check ("next_service_km" not in ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) and round("next_service_km", 1) = "next_service_km");

-- step create:constraint:vehicles.vehicles__ck__3982413f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (isfinite("next_service_date")) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__3982413f refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__3982413f" check (isfinite("next_service_date"));

-- step create:constraint:vehicles.vehicles__ck__52062a9c (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (isfinite("idle_since")) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__52062a9c refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__52062a9c" check (isfinite("idle_since"));

-- step create:constraint:vehicles.vehicles__ck__4081f55b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (not jsonb_path_exists(to_jsonb("active_geofences"), ''strict $[*] ? (@.type() != "string")'')) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__4081f55b refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__4081f55b" check (not jsonb_path_exists(to_jsonb("active_geofences"), 'strict $[*] ? (@.type() != "string")'));

-- step create:constraint:vehicles.vehicles__uq__acbf142b (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "vehicles" where "registration_no" is not null group by "registration_no" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'vehicles__uq__acbf142b refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__uq__acbf142b" unique ("registration_no") deferrable initially immediate;

-- step create:constraint:vehicles.vehicles__uq__b3f2f36f (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select coalesce(sum(n - 1), 0)::int as n from (select count(*) as n from "vehicles" where "transponder_id" is not null group by "transponder_id" having count(*) > 1) d' into n;
	if n > 0 then raise exception 'vehicles__uq__b3f2f36f refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__uq__b3f2f36f" unique ("transponder_id");

-- step create:constraint:vehicles.vehicles__ck__fefd9f8a (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (("tank_capacity_l" is null or coalesce("tank_capacity_l" > ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__fefd9f8a refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__fefd9f8a" check (("tank_capacity_l" is null or coalesce("tank_capacity_l" > '0'::numeric, false)));

-- step create:constraint:vehicles.vehicles__ck__d2361fcb (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "vehicles" where (("next_service_km" is null or coalesce("next_service_km" >= ''0''::numeric, false))) is false' into n;
	if n > 0 then raise exception 'vehicles__ck__d2361fcb refuses % existing row(s)', n; end if;
end $store$;
alter table "vehicles" add constraint "vehicles__ck__d2361fcb" check (("next_service_km" is null or coalesce("next_service_km" >= '0'::numeric, false)));

-- step create:fk:fleet_alerts.fleet_alerts__fk__9710ade9 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" c where c."driver_id" is not null and not exists (select 1 from "drivers" p where p."id" = c."driver_id")' into n;
	if n > 0 then raise exception 'fleet_alerts__fk__9710ade9 refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__fk__9710ade9" foreign key ("driver_id") references "drivers" ("id") on delete set null on update restrict;

-- step create:fk:fleet_alerts.fleet_alerts__fk__d7e93781 (validating)
-- operational risk: access-exclusive-lock, table-scan
do $store$ declare n bigint; begin
	execute 'select count(*)::int as n from "fleet_alerts" c where c."delivery_id" is not null and not exists (select 1 from "deliveries" p where p."id" = c."delivery_id")' into n;
	if n > 0 then raise exception 'fleet_alerts__fk__d7e93781 refuses % existing row(s)', n; end if;
end $store$;
alter table "fleet_alerts" add constraint "fleet_alerts__fk__d7e93781" foreign key ("delivery_id") references "deliveries" ("id") on delete set null on update restrict;

-- step create:fk:deliveries.deliveries__fk__96675671 (additive)
alter table "deliveries" add constraint "deliveries__fk__96675671" foreign key ("route_id") references "routes" ("id") on delete set null on update restrict;

-- step create:fk:deliveries.deliveries__fk__a9b434a7 (additive)
alter table "deliveries" add constraint "deliveries__fk__a9b434a7" foreign key ("source_message_id") references "sys_message" ("id") on delete set null on update restrict;

-- step create:fk:vehicle_logs.vehicle_logs__fk__e8865523 (additive)
alter table "vehicle_logs" add constraint "vehicle_logs__fk__e8865523" foreign key ("vehicle_id") references "vehicles" ("id") on delete cascade on update restrict;

-- step create:fk:vehicle_logs.vehicle_logs__fk__9710ade9 (additive)
alter table "vehicle_logs" add constraint "vehicle_logs__fk__9710ade9" foreign key ("driver_id") references "drivers" ("id") on delete set null on update restrict;

-- step create:fk:vehicle_logs.vehicle_logs__fk__96675671 (additive)
alter table "vehicle_logs" add constraint "vehicle_logs__fk__96675671" foreign key ("route_id") references "routes" ("id") on delete set null on update restrict;

-- step create:fk:vehicle_logs.vehicle_logs__fk__a9b434a7 (additive)
alter table "vehicle_logs" add constraint "vehicle_logs__fk__a9b434a7" foreign key ("source_message_id") references "sys_message" ("id") on delete set null on update restrict;

-- step replace:trigger:fleet_alerts.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "fleet_alerts" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"alert_type":["alert_type"],"delivery_id":["delivery_id"],"driver_id":["driver_id"],"ended_at":["ended_at"],"geofence_id":["geofence_id"],"limit_kmh":["limit_kmh"],"location":["location"],"measured_speed_kmh":["measured_speed_kmh"],"occurrence_count":["occurrence_count"],"recorded_at":["recorded_at"],"resolution_notes":["resolution_notes"],"resolved_at":["resolved_at"],"route_id":["route_id"],"severity":["severity"],"status":["status"],"summary":["summary"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"fleet_alerts__lock__1b968df4","except":["resolution_notes"],"name":"resolved_locked","sql":"(coalesce(t.\"status\" = ''resolved''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"acknowledged":{"to":["resolved","open"]},"open":{"to":["acknowledged","resolved"]},"resolved":{"stamp":"resolved_at","to":[]}}}}}');

-- step replace:trigger:fleet_alerts.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "fleet_alerts" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"alert_type":["alert_type"],"delivery_id":["delivery_id"],"driver_id":["driver_id"],"ended_at":["ended_at"],"geofence_id":["geofence_id"],"limit_kmh":["limit_kmh"],"location":["location"],"measured_speed_kmh":["measured_speed_kmh"],"occurrence_count":["occurrence_count"],"recorded_at":["recorded_at"],"resolution_notes":["resolution_notes"],"resolved_at":["resolved_at"],"route_id":["route_id"],"severity":["severity"],"status":["status"],"summary":["summary"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"fleet_alerts__lock__1b968df4","except":["resolution_notes"],"name":"resolved_locked","sql":"(coalesce(t.\"status\" = ''resolved''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"acknowledged":{"to":["resolved","open"]},"open":{"to":["acknowledged","resolved"]},"resolved":{"stamp":"resolved_at","to":[]}}}}}');

-- step replace:trigger:routes.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "routes" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"actual_arrival":["actual_arrival"],"actual_departure":["actual_departure"],"actual_distance_km":["actual_distance_km"],"cargo_notes":["cargo_notes"],"destination_location":["destination_location"],"destination_name":["destination_name"],"driver_id":["driver_id"],"end_odometer_km":["end_odometer_km"],"eta_minutes":["eta_minutes"],"idle_minutes":["idle_minutes"],"kind":["kind"],"max_speed_recorded_kmh":["max_speed_recorded_kmh"],"origin_location":["origin_location"],"origin_name":["origin_name"],"planned_arrival":["planned_arrival"],"planned_departure":["planned_departure"],"planned_distance_km":["planned_distance_km"],"start_odometer_km":["start_odometer_km"],"status":["status"],"title":["title"],"track":["track"],"vehicle_id":["vehicle_id"],"waypoints":["waypoints"]},"key":["id"],"locks":[{"constraint":"routes__lock__6d835f77","except":["cargo_notes"],"name":"closed_locked","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"planned","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","cancelled"]}}}}}');

-- step replace:trigger:routes.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "routes" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"actual_arrival":["actual_arrival"],"actual_departure":["actual_departure"],"actual_distance_km":["actual_distance_km"],"cargo_notes":["cargo_notes"],"destination_location":["destination_location"],"destination_name":["destination_name"],"driver_id":["driver_id"],"end_odometer_km":["end_odometer_km"],"eta_minutes":["eta_minutes"],"idle_minutes":["idle_minutes"],"kind":["kind"],"max_speed_recorded_kmh":["max_speed_recorded_kmh"],"origin_location":["origin_location"],"origin_name":["origin_name"],"planned_arrival":["planned_arrival"],"planned_departure":["planned_departure"],"planned_distance_km":["planned_distance_km"],"start_odometer_km":["start_odometer_km"],"status":["status"],"title":["title"],"track":["track"],"vehicle_id":["vehicle_id"],"waypoints":["waypoints"]},"key":["id"],"locks":[{"constraint":"routes__lock__6d835f77","except":["cargo_notes"],"name":"closed_locked","sql":"(coalesce(t.\"status\" = any(array[''completed''::text, ''cancelled''::text]::text[]), false))"}],"parents":[],"states":{"status":{"initial":"planned","states":{"arrived":{"to":["completed"]},"cancelled":{"to":[]},"completed":{"to":[]},"dispatched":{"to":["en_route","cancelled"]},"en_route":{"to":["arrived","completed","cancelled"]},"planned":{"to":["dispatched","en_route","cancelled"]}}}}}');

-- step replace:history:current (additive)
-- operational risk: writes-blocked, table-scan
update fus_history_current set active=false where active and not (model=any(array['approval_request','deliveries','drivers','fleet_alerts','geofences','routes','sys_api_key','sys_conversation','sys_envoy','sys_envoy_channel','sys_file','sys_integration','sys_invitation','sys_team','sys_user','sys_workspace','vehicle_logs','vehicles']::text[]));

-- step replace:engine:audit:fleet_alerts (additive)
drop trigger if exists fus_audit on "fleet_alerts";
create trigger fus_audit after insert or update or delete on "fleet_alerts" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["delivery_id","deliveries"],["driver_id","drivers"],["geofence_id","geofences"],["route_id","routes"],["vehicle_id","vehicles"]]');

-- step create:index:fleet_alerts.fleet_alerts__ix__688d7e26 (additive)
-- operational risk: writes-blocked, table-scan
create index "fleet_alerts__ix__688d7e26" on "fleet_alerts" ("alert_type", "status");

-- step create:index:routes.routes__ix__917b7fae (additive)
-- operational risk: writes-blocked, table-scan
create index "routes__ix__917b7fae" on "routes" ("driver_id", "status");

-- step create:index:routes.routes__ix__279af9d4 (additive)
-- operational risk: writes-blocked, table-scan
create index "routes__ix__279af9d4" on "routes" ("kind");

-- step create:trigger:deliveries.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "deliveries" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step create:trigger:deliveries.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "deliveries" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"address":["address"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step create:trigger:deliveries.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "deliveries" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"address":["address"],"cargo_summary":["cargo_summary"],"consignee_name":["consignee_name"],"consignee_phone":["consignee_phone"],"delivered_qty":["delivered_qty"],"do_reference":["do_reference"],"failure_reason":["failure_reason"],"location":["location"],"notes":["notes"],"ordered_qty":["ordered_qty"],"pod_captured_at":["pod_captured_at"],"pod_distance_m":["pod_distance_m"],"pod_location":["pod_location"],"pod_photo_sha256":["pod_photo_sha256"],"pod_photos":["pod_photos"],"pod_signed":["pod_signed"],"pod_verification_status":["pod_verification_status"],"recipient_name":["recipient_name"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"stop_sequence":["stop_sequence"],"tracking_token":["tracking_token"]},"key":["id"],"locks":[{"constraint":"deliveries__lock__7bf3fe69","except":["notes","pod_verification_status"],"name":"delivered_pod_locked","sql":"(coalesce(t.\"status\" = ''delivered''::text, false))"}],"parents":[],"states":{"status":{"initial":"pending","states":{"arrived":{"to":["delivered","partial","failed"]},"delivered":{"to":[]},"en_route":{"to":["arrived","delivered","partial","failed"]},"failed":{"to":["pending"]},"partial":{"to":["delivered"]},"pending":{"to":["en_route","arrived","delivered","partial","failed"]}}}}}');

-- step create:index:deliveries.deliveries__gist__bb1c4cd7 (additive)
create index "deliveries__gist__bb1c4cd7" on "deliveries" using gist ("location");

-- step create:index:deliveries.deliveries__gist__0b7d8f41 (additive)
create index "deliveries__gist__0b7d8f41" on "deliveries" using gist ("pod_location");

-- step create:index:deliveries.deliveries__gin__242392e1 (additive)
create index "deliveries__gin__242392e1" on "deliveries" using gin (fus_search);

-- step create:index:deliveries.deliveries__ix__7c0857ff (additive)
create index "deliveries__ix__7c0857ff" on "deliveries" ("route_id", "stop_sequence");

-- step create:index:deliveries.deliveries__ix__9068cb65 (additive)
create index "deliveries__ix__9068cb65" on "deliveries" ("status", "pod_verification_status");

-- step create:index:deliveries.deliveries__ix__4319fa21 (additive)
create index "deliveries__ix__4319fa21" on "deliveries" ("pod_photo_sha256");

-- step create:index:vehicles.vehicles__gin__5a40a3d7 (additive)
-- operational risk: writes-blocked, table-scan
create index "vehicles__gin__5a40a3d7" on "vehicles" using gin ("active_geofences");

-- step create:trigger:vehicle_logs.store_row_rules (additive)
create trigger store_row_rules before insert or update or delete on "vehicle_logs" for each row execute function store_row_rules('{"audit":true,"key":["id"],"states":{"status":{"initial":"open","states":{"completed":{"to":[]},"in_progress":{"to":["completed","waived"]},"open":{"to":["in_progress","completed","waived"]},"waived":{"to":[]}}}}}');

-- step create:trigger:vehicle_logs.store_statement_rules_update (additive)
create trigger store_statement_rules_update after update on "vehicle_logs" referencing old table as store_old new table as store_new for each statement execute function store_statement_rules('{"fields":{"attachments":["attachments"],"cost":["cost"],"details":["details"],"driver_id":["driver_id"],"kind":["kind"],"location":["location"],"notes":["notes"],"occurred_at":["occurred_at"],"odometer_km":["odometer_km"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"summary":["summary"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"vehicle_logs__lock__6463a861","except":["notes","attachments"],"name":"completed_log_locked","sql":"(coalesce(t.\"status\" = ''completed''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"completed":{"to":[]},"in_progress":{"to":["completed","waived"]},"open":{"to":["in_progress","completed","waived"]},"waived":{"to":[]}}}}}');

-- step create:trigger:vehicle_logs.store_statement_rules_delete (additive)
create trigger store_statement_rules_delete after delete on "vehicle_logs" referencing old table as store_old for each statement execute function store_statement_rules('{"fields":{"attachments":["attachments"],"cost":["cost"],"details":["details"],"driver_id":["driver_id"],"kind":["kind"],"location":["location"],"notes":["notes"],"occurred_at":["occurred_at"],"odometer_km":["odometer_km"],"route_id":["route_id"],"source_message_id":["source_message_id"],"status":["status"],"summary":["summary"],"vehicle_id":["vehicle_id"]},"key":["id"],"locks":[{"constraint":"vehicle_logs__lock__6463a861","except":["notes","attachments"],"name":"completed_log_locked","sql":"(coalesce(t.\"status\" = ''completed''::text, false))"}],"parents":[],"states":{"status":{"initial":"open","states":{"completed":{"to":[]},"in_progress":{"to":["completed","waived"]},"open":{"to":["in_progress","completed","waived"]},"waived":{"to":[]}}}}}');

-- step create:index:vehicle_logs.vehicle_logs__gist__bb1c4cd7 (additive)
create index "vehicle_logs__gist__bb1c4cd7" on "vehicle_logs" using gist ("location");

-- step create:index:vehicle_logs.vehicle_logs__gin__242392e1 (additive)
create index "vehicle_logs__gin__242392e1" on "vehicle_logs" using gin (fus_search);

-- step create:index:vehicle_logs.vehicle_logs__ix__06a95ef1 (additive)
create index "vehicle_logs__ix__06a95ef1" on "vehicle_logs" ("vehicle_id", "kind", "occurred_at");

-- step create:index:vehicle_logs.vehicle_logs__ix__fa953899 (additive)
create index "vehicle_logs__ix__fa953899" on "vehicle_logs" ("driver_id", "kind");

-- step create:index:vehicle_logs.vehicle_logs__ix__0442e781 (additive)
create index "vehicle_logs__ix__0442e781" on "vehicle_logs" ("status");

-- step create:index:fleet_alerts.fleet_alerts__ix__6210f4c9 (additive)
-- operational risk: writes-blocked, table-scan
create index "fleet_alerts__ix__6210f4c9" on "fleet_alerts" ("driver_id");

-- step create:index:fleet_alerts.fleet_alerts__ix__579fb163 (additive)
-- operational risk: writes-blocked, table-scan
create index "fleet_alerts__ix__579fb163" on "fleet_alerts" ("delivery_id");

-- step create:index:deliveries.deliveries__ix__d8eb7aac (additive)
create index "deliveries__ix__d8eb7aac" on "deliveries" ("route_id");

-- step create:index:deliveries.deliveries__ix__3f524f14 (additive)
create index "deliveries__ix__3f524f14" on "deliveries" ("source_message_id");

-- step create:index:vehicle_logs.vehicle_logs__ix__1babb5a4 (additive)
create index "vehicle_logs__ix__1babb5a4" on "vehicle_logs" ("vehicle_id");

-- step create:index:vehicle_logs.vehicle_logs__ix__6210f4c9 (additive)
create index "vehicle_logs__ix__6210f4c9" on "vehicle_logs" ("driver_id");

-- step create:index:vehicle_logs.vehicle_logs__ix__d8eb7aac (additive)
create index "vehicle_logs__ix__d8eb7aac" on "vehicle_logs" ("route_id");

-- step create:index:vehicle_logs.vehicle_logs__ix__3f524f14 (additive)
create index "vehicle_logs__ix__3f524f14" on "vehicle_logs" ("source_message_id");

-- step create:engine:audit:deliveries (additive)
drop trigger if exists fus_audit on "deliveries";
create trigger fus_audit after insert or update or delete on "deliveries" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["route_id","routes"],["source_message_id","sys_message"]]');

-- step create:engine:audit:vehicle_logs (additive)
drop trigger if exists fus_audit on "vehicle_logs";
create trigger fus_audit after insert or update or delete on "vehicle_logs" for each row when (current_setting('fuselage.write', true) is distinct from statement_timestamp()::text) execute function fus_audit('[]','[["driver_id","drivers"],["route_id","routes"],["source_message_id","sys_message"],["vehicle_id","vehicles"]]');
