# Fleet Management source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); [`docs/architecture.md`](../../docs/architecture.md) explains how it works and where each part of the code is; this file says what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
drivers/
fleet_alerts/
geofences/
routes/
  deliveries/
vehicles/
  vehicle_logs/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps: `operations` (`board`), `configuration` (`vehicles`, `drivers`, `geofences`, `logs`), `tracking` (`status`, a public portal at `/app/tracking/status?token=…`)
- Automations: `check_fleet_health`, `plan_routes`, `process_fleet_message`, `refresh_route_eta`, `track_delivery`
- Policies: `delivery_tracking`, `fleet_automation`, `fleet_configuration`, `fleet_operations`, `fleet_read`, `fleet_tracking`
- Custom fields: `geofence_boundary`, `route_track`, `route_waypoints`, `vehicle_log_details`
- Syncs: `deliveries.stops_csv`, `vehicles.gps_csv`, `vehicles.transponder`
- Integrations: `google_routes`, `gps_transponder` (and Fuselage's own workspace `whatsapp` and `email`)

## Gates

`fuselage check` proves discovery, schema history, rules and types. `fuselage test` runs the workspace tests. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- No table of raw pings. A fix folds into the vehicle's snapshot and the route's `track` (at most 60 points), and a fix older than the stored one never overwrites it.
- `vehicles.transponder` asks the gateway before it reads the database, so a quiet gateway leaves the database asleep.
- `planned_distance_km`, `service_due`, `active_geofences`, `pod_distance_m` and a delivery's verification are worked out by the write, never typed.
- Nobody orders stops by hand: `plan_routes` writes the drafts, and a person dispatches them. Its limits (300 stops, 100 vehicles, 100 stops a route) bound one run's CPU.
- A route's status change carries its stops and vehicle in the same write. Cancelling returns unmade stops to the queue; nothing leaves a stop on the road without a route.
- A telemetry, health or intake alert that is still open is never opened twice; speeding and idling count on it (`occurrence_count`, `ended_at`).
- `process_fleet_message` has no `batch`: a batch drops the ids of a burst past its size.
- A public visitor holds no grant. What they learn is `track_delivery`'s declared output and nothing more.
- Keep every visible string in both `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`.

## Read next

- [`+agent.md`](./+agent.md): the workspace brief Norbius loads.
- [`docs/architecture.md`](../../docs/architecture.md): records, flows, permissions and code map.
