# How Fleet Management works

Fleet Management brings GPS telemetry, route planning, multi-stop deliveries, proof of delivery, and vehicle logs into one closed system. Every fact has one canonical owner, pure TypeScript kernels hold business math and transitions, and thin Fuselage models and automations enforce persistence and authority.

## The records

```mermaid
flowchart LR
  drivers --> vehicles
  vehicles --> routes
  drivers --> routes
  routes -->|canonical stops| deliveries
  vehicles --> vehicle_logs
  geofences -.->|active_geofences| vehicles
  vehicles --> fleet_alerts
  routes --> fleet_alerts
  deliveries --> fleet_alerts
  geofences --> fleet_alerts
```

| Model          | What one row represents                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vehicles`     | A vehicle, compliance dates, service schedule, live GPS snapshot, and immutable `active_geofences` zone IDs. Raw ping logs are not stored                 |
| `drivers`      | A driver and licence record. Safety and efficiency scorecards are calculated on read                                                                      |
| `routes`       | One dispatched run or an `unscheduled_trip` opened on unrouted movement. Holds a simplified track of at most 60 points. Stops live in `deliveries` alone  |
| `deliveries`   | The sole canonical stop record (`stop_sequence`, per-stop `eta_minutes`, `arrived_at`, POD verification, and SHA-256 fingerprint). Unrouted when unlinked |
| `vehicle_logs` | One DVIR inspection, maintenance work order, fuel/toll receipt, or incident/summons                                                                       |
| `geofences`    | A circle or polygon zone with optional speed limit, maximum idle threshold, and enter/exit alerts. Polygon `center` is derived as its centroid            |
| `fleet_alerts` | An actionable alert. Repeated overspeeding, idling, and intake failures aggregate onto the open alert (`occurrence_count`, `ended_at`)                    |

Three custom fields hold structured values: `route_track`, `geofence_boundary`, and `vehicle_log_details`.

## Record lifecycles and locks

| Record         | State transitions                                                                   | Mutable while locked                                                             |
| -------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `routes`       | `planned` -> `dispatched` -> `en_route` -> `arrived` -> `completed`, or `cancelled` | `cargo_notes`                                                                    |
| `deliveries`   | `pending` -> `en_route` -> `arrived` -> `delivered`, `partial`, or `failed`         | `notes`, `pod_verification_status`, and first server-computed `pod_photo_sha256` |
| `vehicle_logs` | `open` -> `in_progress` -> `completed` or `waived`                                  | `notes`, `attachments`                                                           |
| `fleet_alerts` | `open` <-> `acknowledged` -> `resolved`                                             | `resolution_notes`                                                               |

Unscheduled trips may also close directly from `planned` to `completed` if a vehicle parks before the create effect advances the trip to `en_route`.

## Core invariants

| Invariant                 | Rule enforced                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Single stop source        | `deliveries` owns route stops. `routes.planned_distance_km`, 250 m stop arrival, and per-stop ETAs derive from ordered remaining `deliveries`        |
| Dispatch compliance       | Moving a route to `dispatched` or `en_route` checks vehicle status, statutory expiries, driver status, licence expiry, and required licence class    |
| Monotonic telemetry       | Stale fixes (`last_ping_at < stored`) are rejected, odometer never moves backwards, and telemetry never clobbers `vehicles.status = 'maintenance'`   |
| Immutable zone membership | `vehicles.active_geofences` stores `Id<'geofences'>`. Deactivating or deleting a geofence prunes its ID from affected vehicles                       |
| POD verification order    | `evaluatePodStatus` applies strict precedence: `duplicate_photo`, `off_site` (>300 m), `quantity_mismatch`, `unsigned`, then `verified`              |
| Server photo hashing      | `pod_photo_sha256` is computed from stored `pod_photos` metadata via `ctx.files.meta`. Altering a populated hash on a delivered stop is refused      |
| Convergent vehicle logs   | Same-vehicle batch patches merge commutatively. Grounding and `km_per_liter` converge across `create`, `update`, `waive`, and `delete`               |
| Quiet background sync     | `gps_transponder` implements a `check` probe and `vehicles.transponder` skips no-op stationary heartbeats so parked fleets leave the database asleep |
| Public tracking isolation | Anonymous visitors hold only `fleet_tracking` (no table reads, 120 calls/hour per IP). `track_delivery` returns one stop's status, ETA, and POD only |

## Workflows

### Planning

`plan_routes` assigns up to 300 unrouted deliveries across up to 100 free vehicles that have compliant documents, a qualified active driver, and either a live position or a depot geofence. `src/service/planner/+service.ts` seeds routes with distant stops, inserts stops at minimum incremental cost, and balances total duration with a cap of 100 stops per run.

Travel times default to `haversineKm * 1.22` at 42 km/h plus 10 minutes unload time per stop. When Google Routes is connected, `plan_routes` refines leg durations via `/directions/v2:computeRoutes` in chunks of up to 26 stops and falls back to estimates if Google is unavailable. Re-planning replaces only auto-planned draft routes and leaves manually created standing routes intact. Positions and unscheduled trips are read as a snapshot, so vehicles may keep sending while Google is asked; a stop, route, vehicle or driver that changes meanwhile stops the whole plan with a conflict.

### Live telemetry and ETAs

1. `vehicles.transponder` polls the gateway every 5 minutes (gated by `gps_transponder.check`) and handles signed webhooks immediately. `vehicles.gps_csv` imports positions from CSV/XLSX. Both reuse `foldTransponderFixes` and omit non-telemetry columns.
2. `vehicles.update.transform` runs `applyVehicleTelemetrySnapshot` to guard timestamp order, preserve non-null heading and fuel, keep odometer monotonic, protect `maintenance` status, and compute sorted `active_geofences` IDs.
3. `vehicles.update.effect` runs `evaluateTelemetryEffects` to append compressed track points (at most 60 points), advance `dispatched` routes and their pending stops to `en_route` on movement, mark remaining deliveries `arrived` with `arrived_at` within 250 m, recompute per-stop and route ETAs, open or close `unscheduled_trip` routes, and deduplicate overspeed, geofence, idle, and parked fuel-drop alerts.
4. `refresh_route_eta` walks active routes in pages of 100, computes per-stop ETAs via `/distanceMatrix/v2:computeRouteMatrix` (single leg), `/directions/v2:computeRoutes` (multi-stop), or distance estimates, writes `deliveries.eta_minutes` and `routes.eta_minutes`, and raises one `route_delay` alert per delayed route (>= 15 minutes late). It asks Google for every route first and writes afterwards: a route whose status, vehicle, ends or stops changed meanwhile keeps its change and is left out. A write that meets a position in the same instant is repeated without asking Google again.
5. `check_fleet_health` runs from declarative time triggers (30-minute heartbeat timeout coalesced to 5-minute buckets, with a second look 5 minutes later for vehicles whose first check met another one coming back, 30-day compliance lead and +1-day expired check, 14-day service date lead) and a `service_due` write trigger (500 km lead).

### Driver message intake

`process_fleet_message` runs without `batch` so burst messages are never dropped. It skips already-filed messages via indexed `source_message_id` lookups, filters readable attachments before calling AI, drops trivial acknowledgement chatter (`ok`, `thanks`) with zero AI calls, and calls `ctx.ai.sys_2.infer` in `mode: 'single'` (up to 16 files). For PODs, it restricts `pod_photos` to `image/*` and `application/pdf`, appends rather than overwriting existing photos, and computes real SHA-256 digests before updating `deliveries`.

Nothing is filed for a sender who matches no driver, for a POD whose delivery is on another driver's route, or for a reference or vehicle that cannot be found. Each of these opens a `delivery_exception` alert instead.

## Permissions

Default teams live in [`seed/public/sys_team.json`](../seed/public/sys_team.json) and can be edited in Settings -> Organization -> Teams.

| Policy                | Extends            | Seeded team    | Scope                                                                                                                |
| --------------------- | ------------------ | -------------- | -------------------------------------------------------------------------------------------------------------------- |
| `fleet_read`          | —                  | Viewers        | Read all fleet records and open both staff apps                                                                      |
| `fleet_operations`    | `fleet_read`       | Dispatchers    | Write vehicles, routes, deliveries, logs, and alerts; run planning, ETA refresh, health checks, and transponder sync |
| `fleet_configuration` | `fleet_operations` | Administrators | Write drivers and geofences                                                                                          |

Internal policies are `fleet_automation` (syncs and automations), `delivery_tracking` (`track_delivery` read scope), and `fleet_tracking` (public visitor call scope).

## Code layout

| Path                                                     | Responsibility                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/app/operations/`                                    | Dispatch Board (`+board.page.svelte`, `live-panel.svelte`, `plan-panel.svelte`) and Fleet Logs (`+logs.page.svelte`)                                                                                                                                                                                               |
| `src/app/configuration/`                                 | Vehicles, Drivers, and Geofences pages                                                                                                                                                                                                                                                                             |
| `src/app/tracking/`                                      | Public Track Delivery page (`+status.page.svelte`)                                                                                                                                                                                                                                                                 |
| `src/data/model/vehicles/`                               | `vehicles` model, `transponder`/`gps_csv` syncs, `vehicle-map-tab.svelte`, and `vehicle_logs/` (`+model.ts`, `+representation.svelte`)                                                                                                                                                                             |
| `src/data/model/routes/`                                 | `routes` model and `deliveries/` (`+model.ts`, `+stops_csv.sync.ts`, `pod-pdf.ts`, `pod-receipt-dialog.svelte`)                                                                                                                                                                                                    |
| `src/data/model/drivers/`, `geofences/`, `fleet_alerts/` | Driver, geofence, and alert models and representations                                                                                                                                                                                                                                                             |
| `src/automation/`                                        | Five automations (`check_fleet_health`, `plan_routes`, `process_fleet_message`, `refresh_route_eta`, `track_delivery`)                                                                                                                                                                                             |
| `src/integration/`                                       | `gps_transponder` (with `check` probe) and `google_routes`                                                                                                                                                                                                                                                         |
| `src/lib/`                                               | Client UI helpers (`beside-evidence.svelte`, `board.ts`, `point-map.svelte`)                                                                                                                                                                                                                                       |
| `src/service/<domain>/`                                  | Pure zero-dep domain services (`+service.ts`) with colocated TLA+ formal verification (`+verify.tla.ts`, `+telemetry.verify.tla.ts`) run by `fuselage verify`: `analytics`, `dispatch`, `geo` (geometry, multi-stop ETAs, track simplification), `health`, `intake`, `planner`, `pod`, `telemetry`, `vehicle_logs` |
