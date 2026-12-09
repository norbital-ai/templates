# Architecture & Inner Mechanisms (`norbital-fleet-management`)

This document explains the internal runtime topology, 7-model data ownership schema, state machines
and compliance guardrails, snapshot GPS telemetry & compressed track pipeline, route planner, POD
verification and public token lookup isolation, unified vehicle logs, proactive monitoring and zero-app intake automations, and access-control boundaries of the
Fleet Management workspace. Every symbol, constraint, threshold, and formula below is verified
directly against `src/`.

## Table of Contents

1. [System Topology & Runtime Architecture](#1-system-topology--runtime-architecture)
2. [Data Model & Ownership ER Diagram](#2-data-model--ownership-er-diagram)
3. [State Machines, Locks & Write-Time Guardrails](#3-state-machines-locks--write-time-guardrails)
4. [Snapshot Telemetry Ingestion & Compressed Track Pipeline](#4-snapshot-telemetry-ingestion--compressed-track-pipeline)
5. [Route Planning & Dispatch](#5-route-planning--dispatch)
6. [Multi-Stop Deliveries, POD Verification & Public Tracking Isolation](#6-multi-stop-deliveries-pod-verification--public-tracking-isolation)
7. [Unified Fleet Logs, Proactive Health & Zero-App Intake Automations](#7-unified-fleet-logs-proactive-health--zero-app-intake-automations)
8. [Access Control, Authority Matrix & Rate Limits](#8-access-control-authority-matrix--rate-limits)

---

## 1. System Topology & Runtime Architecture

The workspace organizes operational dispatch (`operations`), master configuration & logs
(`configuration`), and public customer tracking (`tracking`) across 3 Fuselage apps, backed by 7
record models, 4 custom fields, 2 custom HTTP integrations + 2 built-in channel connections, 3
syncs, 5 automations, and 3 pure-functional libraries (`src/lib/geo.ts`, `src/lib/planner.ts`,
`src/lib/analytics.ts`).

```text
+----------------------------------------------------------------------------------------------+
|                                  EXTERNAL SYSTEMS & INPUTS                                   |
|                                                                                              |
|  +-------------------------+  +-------------------------+  +-------------------------------+ |
|  | GPS Transponder Gateway |  | Google Routes API (opt) |  | Channels & File Uploads       | |
|  | - Traccar / generic     |  | - POST /distanceMatrix/ |  | - WhatsApp & Email inbound    | |
|  | - HMAC-SHA256 webhooks  |  | - POST /directions/     |  | - vehicles.gps_csv (CSV/XLSX) | |
|  | - GET <poll_path>?since |  |   (TRAFFIC_AWARE)       |  | - deliveries.stops_csv        | |
|  +------------+------------+  +------------+------------+  +---------------+---------------+ |
+---------------|----------------------------|-------------------------------|-----------------+
                | webhook wake / HTTP GET    | HTTP POST (X-Goog-Api-Key)    | sys_message / file
                v                            ^                               v
+--------------------------------------------|-------------------------------------------------+
|                         FUSELAGE HOST RUNTIME & INTEGRATION LAYER                            |
|                                                                                              |
|  +----------------------------------+    +------------------------------------------------+  |
|  | Integrations (sealed creds)      |    | Schedulers & Trigger Dispatch                  |  |
|  | - gps_transponder (20/s, Bearer, |    | - Sync poll: every '5min' + webhook wake       |  |
|  |   HMAC-SHA256 webhook verify)    |    | - Declarative time triggers (vehicles/drivers) |  |
|  | - google_routes (10/s, API Key)  |    | - Write triggers (service_due, sys_message)    |  |
|  | - whatsapp, email (built-in)     |    | - Page RPC calls (mode: 'call')                |  |
|  +-----------------+----------------+    +------------------------+-----------------------+  |
+--------------------|----------------------------------------------|--------------------------+
                     v                                              v
+----------------------------------------------------------------------------------------------+
|                             WORKSPACE SERVER LAYER (src/)                                    |
|                                                                                              |
|  +--------------------------------+   +---------------------------------------------------+  |
|  | Syncs (3)                      |   | Automations (5, policy: fleet_automation)         |  |
|  | - vehicles.transponder (HTTP)  |   | - plan_routes          (mode: 'call')             |  |
|  | - vehicles.gps_csv (CSV/XLSX)  |   | - refresh_route_eta    (mode: 'call', Google/GPS) |  |
|  | - deliveries.stops_csv (file)  |   | - check_fleet_health   (time + service_due + man) |  |
|  +----------------+---------------+   | - process_fleet_message(sys_message create, AI)   |  |
|                   |                   | - track_delivery       (public; delivery_tracking)|  |
|                   |                   +-------------------------+-------------------------+  |
|                   v                                             v                            |
|  +----------------------------------------------------------------------------------------+  |
|  | Record Models (7) & In-Transaction / Post-Commit Engine                                |  |
|  |   vehicles  (live snapshot, active_geofences, service_due, update.effect -> routes/    |  |
|  |              fleet_alerts)  |  vehicle_logs (inspection/maintenance/fuel/incident)     |  |
|  |   routes    (compliance-gated dispatch, compressed track, carries vehicles and stops)  |  |
|  |   deliveries (POD GPS/hash verification, A4 PDF, unrouted queue)                       |  |
|  |   fleet_alerts (11 deduplicated alert types)  |  geofences (circle/polygon) | drivers  |  |
|  +-------------------------------------------+--------------------------------------------+  |
|                                              |                                               |
|  +-------------------------------------------v--------------------------------------------+  |
|  | Pure Domain Libraries: src/lib/geo.ts | src/lib/planner.ts | src/lib/analytics.ts      |  |
|  +-------------------------------------------+--------------------------------------------+  |
|                                              |                                               |
|  +-------------------------------------------v--------------------------------------------+  |
|  | Tenant Relational Store (PGlite local/test, PostgreSQL prod)                           |  |
|  | Native triggers: store_row_rules, store_statement_rules (locks + exceptions),          |  |
|  | store_json_valid (4 custom fields), fus_search_* text indexes                          |  |
|  +----------------------------------------------------------------------------------------+  |
+----------------------------------------------^-----------------------------------------------+
                                               | PageFuselage queries, ctx.act, ctx.run
+----------------------------------------------|-----------------------------------------------+
|                               WORKSPACE UI & AGENT LAYER                                     |
|                                                                                              |
|  +-----------------------------+  +----------------------------+  +-----------------------+  |
|  | App: operations             |  | App: configuration         |  | App: tracking (public)|  |
|  | - board (Dispatch Board)    |  | - vehicles  (5-tab Hub)    |  | - status (?token=     |  |
|  |   Live: Routes|Deliveries|  |  | - drivers   (Scorecard)    |  |   lookup)             |  |
|  |     Alerts                  |  | - geofences (Table + Map)  |  |   policy:             |  |
|  |   Plan: Stops|Draft Routes  |  | - logs      (4-kind log)   |  |   fleet_tracking      |  |
|  +-----------------------------+  +----------------------------+  +-----------------------+  |
|  | Custom Renderers: route_waypoints, geofence_boundary, route_track, vehicle_log_details |  |
|  | Workspace Assistant: src/agent/+agent.md (Fleet Operations Assistant)                  |  |
|  +----------------------------------------------------------------------------------------+  |
+----------------------------------------------------------------------------------------------+
```

### Key Architectural Properties

- **Zero raw ping table bloat:** Live GPS positions from `vehicles.transponder` and `vehicles.gps_csv` fold chronologically into the vehicle's live snapshot (`vehicles`) via `import_key` on `transponder_id`, with stationary-write suppression (`< 50 m`, `< 3 km/h`, `< 0.5 km` odo, `< 1%` fuel, and `< 15 min` active ignition heartbeat) and Ramer-Douglas-Peucker compressed trails (`<= 60` points) stored on `routes.track`.
- **Idle-friendly external polling:** `vehicles.transponder` issues its external HTTP `GET` _before_ querying the tenant database so empty polls leave idle databases asleep.
- **Database-enforced invariants:** State transitions, terminal record locks (`closed_locked`, `delivered_pod_locked`, `completed_log_locked`, `resolved_locked`), lock exceptions, native `resolved_at` timestamp stamping, partial unique `tracking_token`, and numeric check constraints execute directly inside PostgreSQL / PGlite.

---

## 2. Data Model & Ownership ER Diagram

The workspace defines 7 models (`vehicles`, `vehicle_logs`, `routes`, `deliveries`,
`fleet_alerts`, `geofences`, `drivers`) and 4 custom fields (`route_waypoints`,
`geofence_boundary`, `route_track`, `vehicle_log_details`).

```text
+----------------------------------+             +-----------------------------------------+
| drivers                          |             | geofences                               |
+----------------------------------+             +-----------------------------------------+
| PK  id                           |             | PK  id                                  |
| UK* employee_code   (import_key) |             | UK* code               (import_key)     |
|     full_name                    |             |     name / zone_type (5 kinds)          |
|     license_number?              |             |     shape (circle | polygon)            |
|     license_class (class_3..crane)|            |     center (point) / radius_m (>= 25)   |
|     license_expiry? (date)       |             | CF  boundary?      (geofence_boundary)  |
|     phone? / email?              |             |     speed_limit_kmh? / max_idle_minutes?|
| CEL phone_key (digits only)      |             |     alert_on_enter / alert_on_exit      |
|     status (active|on_leave|     |             |     active (bool) / notes?              |
|             suspended|inactive)  |             +--------------------+--------------------+
+--------+-----------+-------------+                                  | 1
         | 1         | 1                                              | geofence_id? (set_null)
         | set_null  | driver_id? (set_null)                          | 0..*
         v 0..*      |                                                |
+-------------------------------+                                     |
| vehicles                      |                                     |
+-------------------------------+                                     |
| PK  id                        |                                     |
| UK  registration_no           |                                     |
| UK* transponder_id (imp_key)  |                                     |
|     vehicle_name / _type (8)  |                                     |
|     status (6 enum values)    |                                     |
|     required_license_class    |                                     |
|     tank_capacity_l?          |                                     |
|     insurance/road_tax/       |                                     |
|       inspection_expiry?      |                                     |
|     service_interval_km?      |                                     |
|     next_service_km?/_date?   |                                     |
|     service_due (hidden bool) |                                     |
|     last_location? (point)    |                                     |
|     current_speed_kmh / limit |                                     |
|     heading_deg? / ignition_on|                                     |
|     odometer_km / fuel_pct?   |                                     |
|     last_ping_at? / idle_since|                                     |
|     active_geofences (text[]) |                                     |
| CEL is_overspeed              |                                     |
+--+----------+----------+------+                                     |
   | 1        | 1        | 1                                          |
   | cascade  | restrict | cascade                                    |
   v 0..*     |          +---------------------------+                |
+-----------------------+                            |                |
| vehicle_logs          |                            v 0..*           v 0..*
+-----------------------+              +-------------------------------------------+
| PK  id                |              | fleet_alerts (create + update, no delete) |
| SEQ LOG-{yyyy}-{000}  |              +-------------------------------------------+
|     kind (inspection| |              | PK  id                                    |
|      maintenance|     |              | SEQ alert_number (ALT-{yyyy}-{000})       |
|      fuel|incident)   |              |     alert_type (12 enum values)           |
| FK  vehicle_id        |              |     severity (info | warning | critical)  |
| FK? driver_id         |              | ST  status (open <-> ack -> resolved)     |
| FK? route_id          |              |     recorded_at / ended_at? / occ_count   |
|     occurred_at       |              |     location? / measured_speed / limit    |
|     odometer_km?      |              |     summary / resolution_notes?           |
| ST  status (open->    |              |     resolved_at? (native stamp)           |
|      in_progress->    |              | FK? vehicle_id (cascade)                  |
|      completed|waived)|              | FK? driver_id / route_id / delivery_id /  |
|     cost? (money)     |              |     geofence_id (all set_null)            |
| CF  details? (union)  |              | LCK resolved_locked (except res_notes)    |
|     attachments?      |              +-----------------+-------------------------+
| FK? source_message_id |                                ^
| LCK completed_log_lck |                                | delivery_id? (set_null)
+-----------------------+                                |
              |                                          |
              v 0..*                                     |
+---------------------------------------+                |
| routes                                |                |
+---------------------------------------+                |
| PK  id                                |                |
| SEQ route_number (RTE-{yyyy}-{000})   |                |
|     title / kind (dispatched|unsch.)  |                |
| ST  status (planned->dispatched->     |                |
|       en_route->arrived->completed|   |                |
|       cancelled)                      |                |
|     origin_name / _location           |                |
|     destination_name / _location      |                |
| CF  waypoints?    (route_waypoints)   |                |
| CF  track?        (route_track <=60)  |                |
|     planned_departure / _arrival      |                |
|     actual_departure? / _arrival?     |                |
|     planned_distance_km / actual_km?  |                |
|     start_odometer_km? / end_odo_km?  |                |
|     idle_minutes / eta_minutes?       |                |
|     max_speed_recorded_kmh?           |                |
| FK  vehicle_id / FK? driver_id        |                |
| LCK closed_locked (except cargo_notes)|                |
+------------------+--------------------+                |
                   | 1                                   |
                   | route_id? (optional, set_null)      |
                   v 0..*                                |
+--------------------------------------------------------+---+
| deliveries                                                 |
+------------------------------------------------------------+
| PK  id | SEQ delivery_number (DEL-{yyyy}-{000})            |
| FK? route_id (null = unrouted queue) | stop_sequence (>=1) |
|     do_reference? / consignee_name / consignee_phone?      |
|     address / location (point) / cargo_summary?            |
|     ordered_qty (>0) / delivered_qty? (>=0)                |
| ST  status (pending->en_route->arrived->delivered|partial| |
|             failed; failed->pending; partial->delivered)   |
| PUK tracking_token? (auto TRK-xxxxxxxxxx)                  |
|     recipient_name? / pod_signed / pod_captured_at?        |
|     pod_location? / pod_distance_m? / pod_photos?          |
|     pod_photo_sha256? / pod_verification_status (6 enum)   |
|     failure_reason? (6 enum) / FK? source_message_id       |
| LCK delivered_pod_locked (except notes, pod_verif_status)  |
+------------------------------------------------------------+
```

### Custom Fields (4)

| Custom Field          | Used On                | Structure & Constraints                                                                                                                    |
| --------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `route_waypoints`     | `routes.waypoints`     | Array of `{ name, lat (-90..90), lng (-180..180), eta?, arrived_at?, status?: pending\|arrived\|skipped }`.                                |
| `geofence_boundary`   | `geofences.boundary`   | Array (`max_items: 500`) of `{ lat, lng }` polygon ring vertices; `geofences` transform enforces `>= 3` vertices when `shape = 'polygon'`. |
| `route_track`         | `routes.track`         | Array (`max_items: 60`) of `{ lat, lng, at: instant, speed_kmh >= 0 }` simplified by Ramer-Douglas-Peucker.                                |
| `vehicle_log_details` | `vehicle_logs.details` | Discriminated union by `kind`: `inspection`, `maintenance`, `fuel`, or `incident` (defined in `shape.ts`); must match `vehicle_logs.kind`. |

---

## 3. State Machines, Locks & Write-Time Guardrails

```text
(A) routes.status (initial: planned)
====================================
  planned ----dispatch----> dispatched ----depart----> en_route ----reach----> arrived
    |  \                        |                        |   \                    |
    |   \------depart-----------|----------------------->|    \--complete----+    | finish
    | cancel                    | cancel                 | cancel            v    v
    v                           v                        v               +-----------+
  +------------------------------------------------------+               | completed |
  |                      cancelled                       |               +-----------+
  +------------------------------------------------------+               | closed_locked
  | closed_locked (except cargo_notes); vehicle->available*              | (except cargo_notes)
  +------------------------------------------------------+               | actual_arrival, ETA=0
                                                                         | vehicle->available*
  Compliance Gate on entering `dispatched` / `en_route` (`kind = 'dispatched'`):
    REFUSES if:
      - vehicle.status === 'maintenance'
      - vehicle insurance_expiry / road_tax_expiry / inspection_expiry < ctx.today
      - driver.status !== 'active' or driver.license_expiry < ctx.today
      - !driverSatisfiesLicense(driver.license_class, vehicle.required_license_class)
        (class_5 >= class_4 >= class_3; hazmat/crane exact-match required, satisfy class_3/4)

(B) deliveries.status (initial: pending)
========================================
  pending ---> en_route ---> arrived ---> delivered  [LOCK: delivered_pod_locked; except
     |             |            |             ^       notes, pod_verification_status]
     +-------------+------------+---> partial-+
     |             |            |
     +-------------+------------+---> failed ---(re-queue)--> pending (route_id = null)

  en_route | arrived ---(route cancelled)--> pending (route_id = null)
  Back in pending, a stop drops what its last attempt recorded (its history keeps it).

(C) vehicle_logs.status (initial: open)
=======================================
  open ---> in_progress ---> completed  [LOCK: completed_log_locked; except notes, attachments]
    |            |
    +------------+---------> waived

(D) fleet_alerts.status (initial: open; create + update only, no delete verb)
=============================================================================
  open <---> acknowledged ---> resolved [STAMP: resolved_at; LOCK: resolved_locked except
    |                                    resolution_notes]
    +------------------------> resolved
```

---

## 4. Snapshot Telemetry Ingestion & Compressed Track Pipeline

Live GPS telemetry flows through `vehicles.transponder` (HMAC-SHA256 webhook wake + 5-minute poll)
or `vehicles.gps_csv` (CSV/XLSX upload) and writes directly onto `vehicles` via `import_key`
`transponder_id`.

```text
  GPS Gateway (Traccar / Generic)          Bulk CSV / XLSX Upload
    GET <poll_path>?since=cursor             vehicles.$import.gps_csv
    (BEFORE querying DB!)                    (matches transponder_id or plate)
         |                                         |
         | normalizeTransponderPayload             | validate bounds (refuse on error,
         | (Traccar knots->km/h, totalDistance/1k) | warn on unknown vehicle)
         | suppress stationary writes:             | fold chronologically per vehicle
         |  <50m, <3km/h, <0.5km odo, <1% fuel,    |
         |  <15m active-ignition heartbeat         |
         +--------------------+--------------------+
                              v
  +------------------------------------------------------------------------------------------+
  | vehicles.update.transform  (in-transaction, as_of: 'act')                                |
  | 1. Reject stale out-of-order fixes (after.last_ping_at < before.last_ping_at)            |
  | 2. Enforce monotonic odometer_km; preserve prior non-null heading_deg & fuel_pct         |
  | 3. Derive status (immune if maintenance): speed > 3 -> en_route | ign_on -> idle | stop  |
  | 4. Track continuous idle_since when status === 'idle'                                    |
  | 5. Recompute active_geofences[] across active circle & polygon zones (max 1000 zones)    |
  | 6. Store hidden service_due = serviceKmDue(odometer_km, next_service_km) (<= 500 km)     |
  +-------------------------------------------+----------------------------------------------+
                                              |
                                              v
  +------------------------------------------------------------------------------------------+
  | vehicles.update.effect  (post-commit; forward-moving telemetry fixes only)               |
  | 1. Active route update:                                                                  |
  |    - appendCompressedTrackPoint (5-dec coords, >=150m/10m/20km/h filter, RDP <=60 pts)   |
  |    - start/end odometer delta (or track distance), idle_minutes, max_speed, live ETA     |
  |    - auto-mark waypoints 'arrived' within 250m (wall-clock time in ctx.tz)               |
  |    - auto-close unscheduled_trip when !ignition_on && speed <= 3                         |
  |    - if no active route & speed > 10 km/h & moved >= 1500m -> create unscheduled_trip    |
  | 2. Geofence enter/exit alerts (diff before.active_geofences vs after.active_geofences)   |
  | 3. Deduplicated overspeed alert (tightest zone limit; BigDecimal excess >=15 = critical; |
  |    updates existing open/ack alert ended_at, occurrence_count, peak speed)               |
  | 4. Deduplicated excessive_idle alert (default 20 min or tightest zone max_idle_minutes;  |
  |    >= 2x threshold = critical)                                                           |
  | 5. Sudden parked fuel drop: >= 12% drop with < 2 km odometer -> critical fuel_anomaly    |
  +------------------------------------------------------------------------------------------+
```

---

## 5. Route Planning & Dispatch

### `plan_routes` (`src/automation/+plan_routes.automation.ts`, `src/lib/planner.ts`)

1. **Stops:** the unrouted queue (`deliveries` pending, no route) in its order, at most 300. On `replan_planned`, also the pending stops of `planned` routes, which it takes back; a planned route without any is not its draft and stays as it is. A re-plan takes all of its stops or refuses.
2. **Vehicles and drivers:** vehicles that hold no open route, are not in maintenance, have no expired papers and have a position (their last GPS fix, else the depot geofence), at most 100; each with its own driver where they are free and qualified (`driverSatisfiesLicense`, unexpired licence), else a spare one.
3. **Travel time:** straight line × 1.22 at 42 km/h, each leg worked out once. Once the routes are chosen, Google Routes (when connected) times the legs they drive, one directions request per 26; a route Google cannot time keeps the estimate.
4. **Planning (`planRuns`), 10 minutes a stop, at most 100 stops a run:** one far-apart stop per run, every other stop where it costs least (a minute over the lightest run weighs 0.65 of a minute's drive), then stops move between runs, and runs untangle (2-opt), while that lowers `0.55 × longest run + 0.45 × all driving`.
5. **Writes, in one act:** draft `planned` routes (re-using the drafts it re-plans, cancelling the ones left over) leaving at `departure` (else now), with each stop's `eta` as a waypoint, and each delivery's `route_id` and `stop_sequence`. Answers `{ routes, stops, stops_left, shortest_minutes, longest_minutes, used_google_routes }`; `stops_left` still wait in the queue.

### What a route carries (`src/data/model/routes/+model.ts`)

- `routes.create.transform`: validates compliance if created active, inherits `vehicle.driver_id`, and computes `planned_distance_km` (`1.22x` Haversine polyline) and initial `eta_minutes`. `routes.create.effect` departs an `unscheduled_trip` by its own move (`planned -> en_route`).
- `routes.update.transform`: enforces compliance gate on entering `dispatched`/`en_route`, stamps `actual_departure` / `actual_arrival` and `start_odometer_km` / `end_odometer_km`, derives `actual_distance_km`, zeroes `eta_minutes` on arrival/completion, and carries in the same write its vehicle's (and prior vehicle's) `status`, never over `maintenance`, and its stops: dispatched, pending stops go `en_route`; cancelled, the unmade ones return to the unrouted queue.
- `routes.delete.transform`: refuses a route with stops under way; else restores `vehicle.status = 'available'` (if not `maintenance`) when deleting an active dispatched route.

---

## 6. Multi-Stop Deliveries, POD Verification & Public Tracking Isolation

### Automated POD Verification (`src/data/model/routes/deliveries/+model.ts`)

Every delivery auto-generates a unique `tracking_token` (`TRK-<last-10-id-hex>`) on create. When
POD fields change on a `delivered` or `partial` stop:

1. Backfills `pod_captured_at = ctx.now` and `pod_location` from the route's vehicle `last_location` if omitted.
2. Computes `pod_distance_m = round(haversineMeters(stop.location, pod_location))`.
3. Checks `pod_photo_sha256` against all other `deliveries` for photo reuse.
4. Evaluates `pod_verification_status` in strict priority order (unless set by hand):
   - `duplicate_photo` — matching `pod_photo_sha256` on another delivery
   - `off_site` — `pod_distance_m > 300`
   - `quantity_mismatch` — `status === 'partial'` or `delivered_qty !== ordered_qty`
   - `unsigned` — `!pod_signed` or blank `recipient_name`
   - `verified` — all checks pass
5. Post-commit `update.effect` raises a `delivery_exception` alert (`critical` for `failed`, `duplicate_photo`, or `off_site`; `warning` for `partial`, `unsigned`, or `quantity_mismatch`).

### Public Tracking Isolation (`tracking` App)

A visitor holds only `fleet_tracking`, which grants no read: its one capability is calling `track_delivery` with a
token. That call runs under `delivery_tracking`, reads the `tracking` output of the delivery the token names, and
answers status, ETA, plate and proof of delivery, or `null`. Each address may ask 120 times an hour.

---

## 7. Unified Fleet Logs, Proactive Health & Zero-App Intake Automations

### Unified Vehicle Logs (`src/data/model/vehicles/vehicle_logs/+model.ts`)

- **`inspection` (DVIR):** A `critical_defect` result (on create or update escalation) grounds the vehicle to `status = 'maintenance'` and raises a critical `safety_defect` alert.
- **`maintenance`:** Moving to `in_progress` sets vehicle `status = 'maintenance'`. Moving to `completed` advances `next_service_km` (explicit or `odometer + service_interval_km`) and `next_service_date`, and restores vehicle `status = 'available'` when no other open critical DVIR or in-progress maintenance log blocks it.
- **`fuel`:** Auto-computes `details.km_per_liter` against the vehicle's previous fuel log odometer. Raises critical `fuel_anomaly` when `fuel_liters > tank_capacity_l * 1.05`, and warning `fuel_anomaly` when the receipt location is `> 1000 m` from vehicle GPS within 30 minutes of `last_ping_at`.
- **`incident`:** Auto-attributes `driver_id` (and `route_id`) by matching the vehicle's route window covering `occurred_at`, falling back to the vehicle's primary `driver_id`.

### Automations (5)

| Automation              | Trigger / Mode                                                                                                                                                                                                                | Behavior                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plan_routes`           | `mode: 'call'`                                                                                                                                                                                                                | Plans draft routes for the unrouted queue (section 5).                                                                                                                                                                                                                                                                                                                                              |
| `track_delivery`        | `mode: 'call'`, public                                                                                                                                                                                                        | Answers the delivery a tracking token names (section 6).                                                                                                                                                                                                                                                                                                                                            |
| `refresh_route_eta`     | `mode: 'call'`                                                                                                                                                                                                                | Recalculates ETAs for `dispatched`/`en_route` routes (8 concurrent Google Routes calls or GPS fallback); opens deduplicated `route_delay` alerts at `>= 15 min` (`>= 45 min` critical).                                                                                                                                                                                                             |
| `check_fleet_health`    | Time triggers (`last_ping_at` +30m `5min` grain; `next_service_date` -14d/+1d; vehicle/driver expiries -30d/+1d at 07:00), write trigger (`vehicles.service_due` enters `true`), and manual sweep (`concurrency: { max: 1 }`) | Marks stale `en_route`/`idle` vehicles `offline` (`>= 90 min` critical), raises deduplicated `offline` / `compliance_expiry` / `maintenance_due` alerts, and notifies `fleet_operations` with daily `once` keys, opening the one alert or the Dispatch Board. Manual runs scan keyset batches of 250.                                                                                               |
| `process_fleet_message` | Write trigger on `sys_message` create (`direction = 'inbound'`, `concurrency: { max: 1 }`; never batched, since a batch past 2,000 records starts without their ids)                                                          | Processes inbound WhatsApp/Email messages once via `ctx.ai.sys_2.infer` (`mode: 'multi'`, readable image/PDF/text attachments). Files `pod` onto `deliveries` or `inspection`/`maintenance`/`fuel`/`incident` onto `vehicle_logs`; raises a warning `delivery_exception` per unmatched delivery/vehicle, and one `message_intake` counting the messages the AI could not read until it is resolved. |

---

## 8. Access Control, Authority Matrix & Rate Limits

Policies in `src/access_control/policy/*.policy.ts` and seeded `sys_team` rows
(`seed/public/sys_team.json`) implement strict role isolation. Rate limits in `src/+workspace.ts`:
`fleet_read: { act: '300/min', read: '600/min', agent: '60/h' }`, `fleet_tracking: { act: '120/h' }` per address.

### Permission Matrix

| Resource / Action                  | `fleet_tracking` (public) | `fleet_read` (`fleet_viewers`) | `fleet_operations` (+read = `fleet_dispatchers`) | `fleet_configuration` (+ops+read = `fleet_administrators`) | `fleet_automation` (system)                  |
| ---------------------------------- | ------------------------- | ------------------------------ | ------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------- |
| App: `operations`                  | —                         | Access (Live)                  | Access (Live + Plan)                             | Access (Live + Plan)                                       | —                                            |
| App: `configuration`               | —                         | Access (read)                  | Access (vehicles, logs)                          | Access                                                     | —                                            |
| App: `tracking`                    | Access (public portal)    | —                              | —                                                | —                                                          | —                                            |
| `vehicles`                         | —                         | Read                           | CRUD (incl. `gps_csv` import)                    | CRUD                                                       | Read, Update                                 |
| `vehicle_logs`                     | —                         | Read                           | CRUD (all moves)                                 | CRUD (all moves)                                           | Read, Create, Update (all moves)             |
| `routes`                           | —                         | Read                           | CRUD (all moves)                                 | CRUD (all moves)                                           | Read, Create, Update (all moves)             |
| `deliveries`                       | —                         | Read                           | CRUD (all moves, incl. `stops_csv`)              | CRUD (all moves)                                           | Read, Update (all moves)                     |
| `track_delivery`                   | Call                      | —                              | —                                                | —                                                          | Executes under `delivery_tracking`           |
| `fleet_alerts`                     | —                         | Read                           | Read, Create, Update (all moves)                 | Read, Create, Update (all moves)                           | Read, Create, Update (all moves)             |
| `geofences`                        | —                         | Read                           | Read                                             | CRUD                                                       | Read                                         |
| `drivers`                          | —                         | Read                           | Read                                             | CRUD                                                       | Read                                         |
| `sys_integration`                  | —                         | —                              | —                                                | CRUD                                                       | Read                                         |
| `sys_message` / `sys_conversation` | —                         | —                              | —                                                | —                                                          | Read                                         |
| `plan_routes`                      | —                         | —                              | Manual invoke                                    | Manual invoke                                              | Executes under `fleet_automation`            |
| `refresh_route_eta`                | —                         | —                              | Manual invoke                                    | Manual invoke                                              | Executes under `fleet_automation`            |
| `check_fleet_health`               | —                         | —                              | Manual invoke                                    | Manual invoke                                              | Triggers + executes under `fleet_automation` |
| `vehicles.transponder`             | —                         | —                              | Manual sync trigger                              | Manual sync trigger                                        | Poll/webhook under `fleet_automation`        |

### UI Capability Gating

Pages adapt directly from `ctx.catalog`:

- **Dispatch Board (`operations/+board.page.svelte`):** Offers **Plan** only where the viewer may create deliveries and routes, **Refresh ETAs** where they may update routes, and **Check fleet health** where they may update vehicles; its tables offer what each grant allows.
- **Vehicle Hub (`vehicles/+representation.svelte`):** Enables scoped **Fleet Logs** and **Alerts** creation sheets only when `vehicle_logs.create` / `fleet_alerts.create` are granted.
- **Route Record (`routes/+representation.svelte`):** Enables scoped **Deliveries** creation sheet only when `deliveries.create` is granted.
