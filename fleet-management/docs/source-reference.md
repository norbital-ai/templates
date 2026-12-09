# Source Reference (`norbital-fleet-management`)

Exact, file-by-file inventory of the Fleet Management workspace verified against `src/`,
`migrations/`, `seed/`, and `tests/`. See [architecture.md](architecture.md) for diagrams of how
these components interact at runtime.

## Workspace Manifest, i18n & Agent Brief

| File                       | Purpose                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/+workspace.ts`        | Workspace defaults: `tz: 'Asia/Singapore'`, `locale: 'en-SG'`, `languages: ['en', 'zh']`, `currency: 'SGD'`, theme (`palette: 'crisp'`, `accent: 'blue'`, `radius: 'default'`), apps `['operations', 'configuration', 'tracking']`, built-in connections (`whatsapp`, `email`), `ai: {}`, `convert: { to: ['pdf'] }`, and rate limits (`fleet_read`, `fleet_tracking`). |
| `src/i18n/+messages.ts`    | English (`en`) UI, app/page, Dispatch Board, model, field, enum, state, POD, scorecard, TCO, integration, and CSV schema message catalog.                                                                                                                                                                                                                               |
| `src/i18n/+zh.messages.ts` | Simplified Chinese (`zh`) counterpart covering every catalog key.                                                                                                                                                                                                                                                                                                       |
| `src/agent/+agent.md`      | Brief for the built-in **Fleet Operations Assistant**.                                                                                                                                                                                                                                                                                                                  |
| `src/agent/AGENTS.md`      | Workspace-level contributor summary and validation gates (`fuselage check`, `fuselage build`, `fuselage test`).                                                                                                                                                                                                                                                         |

## Custom Fields (4)

| Directory / Files                                                                                           | Purpose                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/data/custom_field/route_waypoints/` (`+custom_field.ts`, `+renderer.svelte`, `waypoint-status.svelte`) | Ordered array (`many: true`) of `{ name, lat, lng, eta?, arrived_at?, status?: pending \| arrived \| skipped }` with interactive editor, accessible radio group, dense badge, and table display. |
| `src/data/custom_field/geofence_boundary/` (`+custom_field.ts`, `+renderer.svelte`)                         | Ordered WGS84 polygon ring vertices (`many: true`, `max_items: 500`) for non-circular geofences.                                                                                                 |
| `src/data/custom_field/route_track/` (`+custom_field.ts`, `+renderer.svelte`)                               | Compressed Ramer-Douglas-Peucker GPS trip trail (`many: true`, `max_items: 60`) of `{ lat, lng, at, speed_kmh }`.                                                                                |
| `src/data/custom_field/vehicle_log_details/` (`+custom_field.ts`, `shape.ts`, `+renderer.svelte`)           | Discriminated union (`by: 'kind'`) holding kind-specific structured details for `inspection`, `maintenance`, `fuel`, and `incident` logs.                                                        |

## Record Models (7) & Syncs (3)

### 1. `vehicles` (`src/data/model/vehicles/`)

- **`+model.ts`** (`icon: 'lucide:truck'`, `record_label`: `registration_no · vehicle_name`)
  - **Fields:** `registration_no`, `vehicle_name`, `vehicle_type` (8 kinds, default `lorry`), `transponder_id`, `status` (`available | en_route | idle | stopped | maintenance | offline`), `driver_id?` (`set_null`), `required_license_class` (`class_3 | class_4 | class_5 | hazmat | crane`), `tank_capacity_l?`, `insurance_expiry?`, `road_tax_expiry?`, `inspection_expiry?`, `service_interval_km?` (default `15000`), `next_service_km?`, `next_service_date?`, `service_due` (hidden `bool`, stored by write transforms when within 500 km of `next_service_km`), `last_location?`, `current_speed_kmh`, `speed_limit_kmh` (default `70`), `heading_deg?`, `ignition_on`, `odometer_km`, `fuel_pct?`, `last_ping_at?`, `idle_since?`, `active_geofences` (`text[]`), `notes?`, `is_overspeed` (CEL computed).
  - **Constraints & Indexes:** unique `registration_no`; unique + `import_key` `transponder_id`; checks `valid_speed`, `valid_odometer`, `valid_fuel`, `valid_tank`, `valid_next_service`; indexes `by_status`, `by_driver`, `find`.
  - **Transforms & Effects:** `create.transform` and `update.transform` compute `service_due`, reject stale out-of-order pings, enforce monotonic odometer, derive status (preserving `maintenance`), track `idle_since`, and update `active_geofences` against up to 1,000 active circle/polygon zones. `update.effect` appends compressed `route_track` points, opens/closes `unscheduled_trip` routes, auto-marks waypoints within 250 m, and maintains deduplicated `geofence_enter`, `geofence_exit`, `overspeed`, `excessive_idle`, and parked `fuel_anomaly` alerts.
- **`+representation.svelte`** — Create form and 5-tab `RecordShell` **Vehicle Hub** (**Record** with compliance/service & live SQL-aggregated TCO summary, **Live Position** map with active route overlay, **Fleet Logs** with scoped create sheet, **Routes**, and **Alerts** with scoped create sheet).
- **`+transponder.sync.ts`** (`sync('vehicles', 'transponder')`) — `with: 'gps_transponder'`, `policies: ['fleet_automation']`, `every: '5min'`, inbound-only. Polls `GET <poll_path>?since=<cursor>` before querying DB; normalizes Traccar & generic payloads; suppresses stationary/unchanged writes (`< 50 m`, `< 3 km/h`, `< 0.5 km` odo, `< 1%` fuel, `< 15 min` ignition heartbeat); advances cursor to max fix timestamp.
- **`+gps_csv.sync.ts`** (`sync('vehicles', 'gps_csv')`) — `with: 'file'`, `parser: ['csv', 'xlsx']`. Matches vehicles case-insensitively by `transponder_id` or `registration_no`, validates WGS84/speed/odometer/fuel bounds, and collapses fixes chronologically onto vehicle snapshots.

### 2. `vehicle_logs` (`src/data/model/vehicles/vehicle_logs/`)

- **`+model.ts`** (`icon: 'lucide:clipboard-list'`, `log_number`: `LOG-{yyyy}-{000}`)
  - **Fields:** `log_number`, `kind` (`inspection | maintenance | fuel | incident`), `vehicle_id` (`cascade`), `driver_id?` (`set_null`), `route_id?` (`set_null`), `occurred_at`, `odometer_km?`, `status` (`open -> in_progress | completed | waived`, `in_progress -> completed | waived`), `summary`, `cost?` (`money`), `location?`, `details?` (`vehicle_log_details`), `attachments?`, `source_message_id?`, `notes?`.
  - **Constraints:** `valid_odometer`, `completed_log_locked` (`status = 'completed'`, `except: ['notes', 'attachments']`).
  - **Transforms & Effects:** Validates `details.kind === kind`; auto-attributes `incident` logs to the active route's driver; computes fuel `km_per_liter`; critical DVIR defects ground vehicle to `maintenance` + `safety_defect` alert; maintenance completion advances `next_service_km` / `next_service_date` and restores `available` if unblocked; fuel logs check tank overfill (>105%) and station GPS distance (>1,000 m within 30 min).
- **`+representation.svelte`** — `SegmentedControl` of the kind (`inspection`, `maintenance`, `fuel`, `incident`) with Schema-validated structured details editor, the log's papers beside what was read from them.

### 3. `routes` (`src/data/model/routes/`)

- **`+model.ts`** (`icon: 'lucide:route'`, `route_number`: `RTE-{yyyy}-{000}`)
  - **Fields:** `route_number`, `title`, `kind` (`dispatched | unscheduled_trip`), `status` (`planned -> dispatched | en_route | cancelled`, `dispatched -> en_route | cancelled`, `en_route -> arrived | completed | cancelled`, `arrived -> completed`), `origin_name`, `origin_location`, `destination_name`, `destination_location`, `waypoints?`, `track?`, `planned_departure`, `planned_arrival`, `actual_departure?`, `actual_arrival?`, `planned_distance_km`, `start_odometer_km?`, `end_odometer_km?`, `actual_distance_km?`, `idle_minutes`, `eta_minutes?`, `max_speed_recorded_kmh?`, `cargo_notes?`, `vehicle_id` (`restrict`), `driver_id?` (`set_null`).
  - **Constraints:** `valid_window`, `valid_actual_distance`, `valid_odometers`, `closed_locked` (`except: ['cargo_notes']`).
  - **Transforms & Effects:** Compliance-gated dispatch (vehicle status & expiries, driver status, license expiry, `driverSatisfiesLicense`); computes `planned_distance_km`, `actual_distance_km`, `eta_minutes`, timestamps, and atomically syncs vehicle `status` via `with.vehicles.update`. Its stops follow it the same way (`with.deliveries.update`): dispatched, they go `en_route`; cancelled, the unmade ones return to the unrouted queue. `delete` refuses a route with stops under way. `create.effect` departs an `unscheduled_trip` (`planned -> en_route`), opened for a vehicle already on the road.
- **`+representation.svelte`** — `RecordShell` with **Record** form and **Deliveries** tab (scoped create sheet).

### 4. `deliveries` (`src/data/model/routes/deliveries/`)

- **`+model.ts`** (`icon: 'lucide:package-check'`, `delivery_number`: `DEL-{yyyy}-{000}`)
  - **Fields:** `delivery_number`, `route_id?` (`set_null`, `null` = unrouted queue), `stop_sequence`, `do_reference?`, `consignee_name`, `consignee_phone?`, `address`, `location`, `cargo_summary?`, `ordered_qty`, `delivered_qty?`, `status` (`pending | en_route | arrived | partial | failed | delivered`), `tracking_token?` (partial unique, auto `TRK-xxxxxxxxxx`), `recipient_name?`, `pod_signed`, `pod_captured_at?`, `pod_location?`, `pod_distance_m?`, `pod_photos?`, `pod_photo_sha256?`, `pod_verification_status` (`pending | verified | off_site | unsigned | quantity_mismatch | duplicate_photo`), `failure_reason?` (6 values), `source_message_id?`, `notes?`.
  - **Constraints:** `tracking_token_unique`, `valid_quantities`, `delivered_pod_locked` (`except: ['notes', 'pod_verification_status']`).
  - **Outputs:** `default` (with the route's number, status, vehicle plate and driver) and `tracking` (what `track_delivery` may tell a consignee: never a position, phone or driver).
  - **Transforms & Effects:** Auto-generates `tracking_token`, derives `pod_location` from route vehicle GPS, computes `pod_distance_m`, checks duplicate `pod_photo_sha256`, evaluates `pod_verification_status`, and raises `delivery_exception` alerts on failures or flagged PODs. A stop back to `pending` drops what its last attempt recorded.
- **`+representation.svelte`** & **`pod-pdf.ts`** — Delivery & POD form, a tried stop's proof first and its photos beside it, with the A4 PDF POD receipt (`buildPodReceiptHtml` + `<PdfPreview>`).
- **`+stops_csv.sync.ts`** (`sync('deliveries', 'stops_csv')`) — `with: 'file'`, `parser: ['csv', 'xlsx']`. Refuses a row without a consignee, address, valid coordinates or a positive quantity; skips one whose DO is already waiting or on the road; the rest join the unrouted queue.

### 5. `fleet_alerts` (`src/data/model/fleet_alerts/`)

- **`+model.ts`** (`icon: 'lucide:siren'`, `alert_number`: `ALT-{yyyy}-{000}`) — 12 `alert_type` values (`overspeed`, `geofence_enter`, `geofence_exit`, `excessive_idle`, `offline`, `route_delay`, `delivery_exception`, `compliance_expiry`, `maintenance_due`, `fuel_anomaly`, `safety_defect`, `message_intake`), `severity`, `status` (`open <-> acknowledged -> resolved`, native `stamp: 'resolved_at'`), `ended_at?`, `occurrence_count`, optional refs to `vehicle_id`, `driver_id`, `route_id`, `delivery_id`, `geofence_id`, `resolved_locked` (`except: ['resolution_notes']`), create + update only.
- **`+representation.svelte`** — Alert & resolution form with vehicle-filtered route `<Picker>`.

### 6. `geofences` (`src/data/model/geofences/`)

- **`+model.ts`** (`icon: 'lucide:radar'`, `import_key`: `code`) — Circle or polygon zones (`zone_type`, `shape`, `center`, `radius_m`, `boundary?`, `speed_limit_kmh?`, `max_idle_minutes?`, `alert_on_enter`, `alert_on_exit`, `active`). Enforces `>= 3` vertices when `shape = 'polygon'`.
- **`+representation.svelte`** — Adaptive circle/polygon boundary editor.

### 7. `drivers` (`src/data/model/drivers/`)

- **`+model.ts`** (`icon: 'lucide:user-round'`, `import_key`: `employee_code`) — Driver master profile with `license_class`, `license_expiry?`, `phone?`, `email?`, CEL-computed `phone_key` (digits-only WhatsApp matching), and `status`.
- **`+representation.svelte`** — Driver form plus live SQL-aggregated **Driver Scorecard** (`computeDriverScorecard`).

## Integrations (2 Custom + 2 Built-in)

| Integration / File                                  | Driver & Auth                                                                                                                                      | Allowlist, Webhook & Rate                                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `src/integration/gps_transponder/+integration.ts`   | `http`, Bearer `api_key`; config `base_url`, `poll_path` (default `/api/positions`); credentials `api_key`, `webhook_secret`.                      | `GET /**`; webhook `hmac-sha256` via `webhook_secret`; rate `20/s`; `test` performs `GET <poll_path>`. |
| `src/integration/google_routes/+integration.ts`     | `http`, header `X-Goog-Api-Key: api_key`, `base_url: 'https://routes.googleapis.com'`; credential `api_key`.                                       | `POST /directions/**`, `POST /distanceMatrix/**`; rate `10/s`.                                         |
| Built-in `whatsapp` & `email` (`src/+workspace.ts`) | Declared in `workspace.connections` (`Driver & Dispatch WhatsApp`, `Fleet Operations Email`), configured in Settings → Integrations → Connections. | Consumed by `process_fleet_message` on inbound `sys_message` creation.                                 |

## Apps & Pages (3 Apps, 6 Pages)

### `operations` (`src/app/operations/`)

| File                 | Description                                                                                                                                                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `+app.ts`            | Declares **Fleet Operations** (`lucide:navigation`) with single page `board`.                                                                                                                                                                                                                                |
| `+board.page.svelte` | **Dispatch Board** (`Split`): `<Map of="vehicles">` with the routes, stops, and alerts over it, **Refresh ETAs** and **Check fleet health** in its ⚡ menu, the **Live / Plan** switch, the focus the map and the panel share, and the new-stop sheet a click on the map opens (with the address looked up). |
| `live-panel.svelte`  | **Live**: **Routes** (cards of the open routes and their stops), **Deliveries** (`<Table of="deliveries">`, open ones first, with open and re-queue), and **Alerts** (`<Table of="fleet_alerts">` with acknowledge, resolve, re-queue failed stop, and report).                                              |
| `plan-panel.svelte`  | **Plan**: the departure and the **Plan** and **Re-plan** buttons over **Stops** (`<Table>` of the unrouted queue: native CSV/XLSX import, paste a list) and **Draft Routes** (`<Table>` of the drafts, dispatch).                                                                                            |
| `board.ts`           | The board's reads, what is in focus, and the route colours.                                                                                                                                                                                                                                                  |
| `bulk-stops.ts`      | `readStopLines`: a pasted list of stops, one a line.                                                                                                                                                                                                                                                         |

### `configuration` (`src/app/configuration/`)

| File                     | Description                                                                                                          |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `+app.ts`                | Declares **Configuration** (`lucide:sliders-horizontal`) with pages `vehicles`, `drivers`, `geofences`, `logs`.      |
| `+vehicles.page.svelte`  | `<Table of="vehicles">` ordered by `registration_no` asc (10 columns); opens 5-tab Vehicle Hub.                      |
| `+drivers.page.svelte`   | `<Table of="drivers">` ordered by `employee_code` asc (7 columns); opens Driver profile + Scorecard.                 |
| `+geofences.page.svelte` | `Split` layout with linked table ↔ `<Map of="geofences">` focus, rendering both circle rings and polygon boundaries. |
| `+logs.page.svelte`      | `<Table of="vehicle_logs">` with segmented kind filter (`all`, `inspection`, `maintenance`, `fuel`, `incident`).     |

### `tracking` (`src/app/tracking/`)

| File                  | Description                                                                                                       |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `+app.ts`             | Declares public **Delivery Tracking** (`audience: { public: ['fleet_tracking'] }`) with portal page `status`.     |
| `+status.page.svelte` | Public token lookup: calls `track_delivery` and shows the delivery's status, ETA, carrier plate, and POD details. |

## Automations (5)

| File                                                  | Trigger / Mode                                                                                                   | Policies & Concurrency                            | Behavior                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/automation/+plan_routes.automation.ts`           | `mode: 'call'`                                                                                                   | `['fleet_automation']`                            | Plans draft routes for the unrouted queue, and on `replan_planned` the drafts' stops, across free vehicles with qualified drivers: at most 300 stops, 100 vehicles, and 100 stops a route; Google Routes times the routes chosen, one request per 26 legs. |
| `src/automation/+track_delivery.automation.ts`        | `mode: 'call'`, public                                                                                           | `['delivery_tracking']`                           | Answers the one delivery a tracking token names, or `null`.                                                                                                                                                                                                |
| `src/automation/+refresh_route_eta.automation.ts`     | `mode: 'call'`                                                                                                   | `['fleet_automation']`                            | Refreshes every `dispatched`/`en_route` route's ETA, 100 at a time (8 concurrent Google Routes lookups or GPS fallback); opens deduplicated `route_delay` alerts at `>= 15 min` (`>= 45 min` critical).                                                    |
| `src/automation/+check_fleet_health.automation.ts`    | Time triggers on `vehicles` & `drivers`, write trigger on `vehicles.service_due` entering `true`, and manual run | `['fleet_automation']`, `concurrency: { max: 1 }` | Marks stale vehicles `offline`, raises deduplicated `offline`, `compliance_expiry`, and `maintenance_due` alerts, and notifies `fleet_operations` with daily `once` keys and a link to the alert or the board.                                             |
| `src/automation/+process_fleet_message.automation.ts` | Write trigger on `sys_message` create (`direction = 'inbound'`)                                                  | `['fleet_automation']`, `concurrency: { max: 1 }` | Uses `ctx.ai.sys_2.infer` (`mode: 'multi'`) to file inbound WhatsApp/Email PODs and `vehicle_logs`; creates a warning `delivery_exception` per unmatched item and one `message_intake` for all unreadable messages.                                        |

## Shared Libraries (5)

| File                             | Exports & Purpose                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/lib/geo.ts`                 | `PlainTimeSchema`, `parsePlainTime`, `roundCoord`, `toDecimal`, `formatBigDecimal`, `formatDecimal`, `parseInstant`, `haversineKm`, `haversineMeters`, `isInsideZone`, `computeRouteDistanceKm`, `computeTrackDistanceKm`, `simplifyTrack`, `appendCompressedTrackPoint`, `estimateEtaMinutes`, `serviceKmDue`, `deriveVehicleStatus`, `driverSatisfiesLicense`, `normalizeTransponderPayload`. |
| `src/lib/planner.ts`             | `planRuns`, `runTimes`, `MAX_STOPS_PER_RUN`.                                                                                                                                                                                                                                                                                                                                                    |
| `src/lib/point-map.svelte`       | The map the `route_track`, `geofence_boundary` and `route_waypoints` renderers draw on; a click places a point where the value is editable.                                                                                                                                                                                                                                                     |
| `src/lib/beside-evidence.svelte` | A delivery's or a log's fields beside its photos and papers.                                                                                                                                                                                                                                                                                                                                    |
| `src/lib/analytics.ts`           | `RECENT_FUEL_LOGS`, `computeTcoSummary`, `computeDriverScorecard`.                                                                                                                                                                                                                                                                                                                              |

## Access Control (3 Seeded Teams, 6 Policies)

| File                                                       | Definition                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `seed/public/sys_team.json`                                | Starting teams: `fleet_administrators` (`fleet_read`, `fleet_operations`, `fleet_configuration`), `fleet_dispatchers` (`fleet_read`, `fleet_operations`), `fleet_viewers` (`fleet_read`).                                                                                |
| `src/access_control/policy/+fleet_read.policy.ts`          | Apps `operations` and `configuration`; read `default` output on `vehicles`, `routes`, `deliveries`, `vehicle_logs`, `fleet_alerts`, `geofences`, `drivers`.                                                                                                              |
| `src/access_control/policy/+fleet_operations.policy.ts`    | CRUD on `vehicles`, `routes` (`moves: 'all'`), `deliveries` (`moves: 'all'`), `vehicle_logs` (`moves: 'all'`); read/create/update (`moves: 'all'`) on `fleet_alerts`; automations `plan_routes`, `refresh_route_eta`, `check_fleet_health`; sync `vehicles.transponder`. |
| `src/access_control/policy/+fleet_configuration.policy.ts` | App `configuration`; CRUD on `geofences`, `drivers`, `sys_integration`.                                                                                                                                                                                                  |
| `src/access_control/policy/+fleet_automation.policy.ts`    | System policy for syncs & automations across `vehicles`, `routes`, `deliveries`, `vehicle_logs`, `fleet_alerts`, `geofences`, `drivers`, `sys_integration`, `sys_message`, `sys_conversation`.                                                                           |
| `src/access_control/policy/+fleet_tracking.policy.ts`      | Public visitors: may call `track_delivery`, and nothing else.                                                                                                                                                                                                            |
| `src/access_control/policy/+delivery_tracking.policy.ts`   | What `track_delivery` reads: a delivery's `tracking` output.                                                                                                                                                                                                             |

## Migrations, Seeding & Tests

| File                                                                         | Purpose                                                                                                                                       |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrations/*.sql`, `snapshot.json`, `migrations.lock.json`, `physical.json` | Compiled database migration chain and lock metadata.                                                                                          |
| `seed/+seeder.ts`                                                            | Binds external demo fixture tree (`fleet-management`) and starts `check_fleet_health` for `fuselage seed`.                                    |
| `tests/test-runtime.ts`                                                      | Scoped `TestWorkspace` helper plus `fixtureId`, `recordOf`, and `rowsOf` utilities.                                                           |
| `tests/fleet-telemetry-and-routes.test.ts`                                   | Verifies snapshot telemetry, compressed tracks, compliance-gated dispatch, POD verification, vehicle logs, and RBAC.                          |
| `tests/fleet-intake-and-health.test.ts`                                      | Verifies `process_fleet_message` WhatsApp/Email filing & unmatched-message alerts, plus `check_fleet_health` time and `service_due` triggers. |
| `tests/public-tracking.test.ts`                                              | Verifies that a visitor learns only what `track_delivery` answers about a token.                                                              |
| `tests/route-eta.test.ts`                                                    | Verifies `refresh_route_eta` on a fleet larger than one batch.                                                                                |
| `tests/unscheduled-trip.test.ts`                                             | Verifies that an unscheduled trip opens, departs and closes once.                                                                             |
| `tests/route-planner-and-bulk-intake.test.ts`                                | Verifies the planner, `plan_routes`, a route's stops following it, pasted and imported stops, and re-queueing.                                |
| `tests/telemetry-zone-and-geofences.test.ts`                                 | Verifies circle/polygon geofence detection, waypoint timezone wall-clock stamping, and zone speed/idle overrides.                             |
