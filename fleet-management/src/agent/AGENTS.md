# Fleet Management Workspace (`norbital-fleet-management`)

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

- **Apps**: `operations` (`board`, the Dispatch Board: Live for routes, deliveries and alerts, Plan for stops and draft routes), `configuration` (`vehicles`, `drivers`, `geofences`, `logs`), `tracking` (public portal, `/app/tracking/status?token=…`, `audience: { public: ['fleet_tracking'] }`). Workspace integrations (`gps_transponder`, `google_routes`, `whatsapp`, `email`) live in Settings → Integrations → Connections.
- **Models (7 total — no raw `telemetry_pings` table)**:
  - `vehicles` (live GPS snapshot, `active_geofences`, `idle_since`, compliance & service dates; `transponder` Traccar sync & `gps_csv` file sync via `import_key` on `transponder_id`)
  - `vehicles/vehicle_logs` (polymorphic `inspection` | `maintenance` | `fuel` | `incident` with unified `cost` TCO and `vehicle_log_details`)
  - `routes` (planned & dispatched routes + `unscheduled_trip` with compliance guardrails, compressed `route_track`, odometer deltas; a route carries its vehicle's status and its stops)
  - `routes/deliveries` (multi-stop delivery orders; no `route_id` is the unrouted queue; `stops_csv` file sync, customer `tracking_token`, GPS/hash-verified POD, A4 PDF receipt)
  - `fleet_alerts` (deduplicated alerts with `ended_at`, `occurrence_count`, acknowledge/resolve, and failed-stop re-queueing)
  - `geofences` (circle & polygon boundaries, speed limits, `max_idle_minutes`)
  - `drivers` (profiles, license classes/expiries, live derived safety/efficiency scorecard)
- **Custom fields**: `route_waypoints`, `geofence_boundary`, `route_track`, `vehicle_log_details`.
- **Integrations**: `gps_transponder` (Traccar-compatible HTTP polling + HMAC-SHA256 `webhook.handle`), `google_routes` (optional traffic for planning & ETA), built-in `whatsapp` & `email` channel connections.
- **Automations**: `plan_routes` (`mode: 'call'`; bounded: 300 stops, 100 vehicles, 100 stops a route), `refresh_route_eta` (`mode: 'call'`, in batches), `track_delivery` (`mode: 'call'`, the public tracking page's), `check_fleet_health` (multi-field time triggers on `vehicles` & `drivers` plus a write trigger the moment a vehicle enters the stored `service_due`, once), `process_fleet_message` (each inbound `sys_message` once; unreadable ones share one `message_intake` alert).
- **Policies**: `fleet_read` (both apps), `fleet_operations`, `fleet_configuration`, `fleet_automation`, `fleet_tracking` (public visitors may only call `track_delivery`, which answers the one delivery a token names; no grant, so they read nothing), `delivery_tracking` (what that call reads: a delivery's `tracking` output).

## Gates

Run `fuselage check`, `fuselage build`, and `fuselage test` after source or schema changes. Commit generated `migrations/` SQL, `snapshot.json`, `migrations.lock.json`, and `physical.json` together. Never commit `.norbital/`.
