# Fleet Management source

For UI changes, plan the user's task with `product-ux`, follow its `references/ui-standard.md` and `references/interaction-craft.md`, and verify phone and desktop flows with `workspace-eval`.

This file is the coding-agent guide for this workspace. Norbius loads [`+agent.md`](./+agent.md), and [`docs/architecture.md`](../../docs/architecture.md) documents records, workflows, and permissions.

## Model ownership

`src/data/model/` mirrors record ownership. Each child model lives under its owner's folder, and the leaf folder names the model.

```text
drivers/
fleet_alerts/
geofences/
routes/
  deliveries/
vehicles/
  vehicle_logs/
```

## Surfaces

- Apps: `operations` (`board`, `logs`), `configuration` (`vehicles`, `drivers`, `geofences`), `tracking` (`status`, public portal at `/app/tracking/status?token=...`)
- Automations: `check_fleet_health`, `plan_routes`, `process_fleet_message`, `refresh_route_eta`, `track_delivery`
- Policies: `delivery_tracking`, `fleet_automation`, `fleet_configuration`, `fleet_operations`, `fleet_read`, `fleet_tracking`
- Custom fields: `geofence_boundary`, `route_track`, `vehicle_log_details`
- Syncs: `deliveries.stops_csv`, `vehicles.gps_csv`, `vehicles.transponder`
- Integrations: `google_routes`, `gps_transponder`, plus workspace `whatsapp` and `email`
- Pure domain kernels: `src/lib/geo.ts`, `src/lib/planner.ts`, `src/lib/analytics.ts`, `src/data/model/vehicles/telemetry.ts`, `src/data/model/vehicles/vehicle_logs/rules.ts`, `src/data/model/routes/dispatch.ts`, `src/data/model/routes/deliveries/pod.ts`, `src/automation/health.ts`, `src/automation/intake.ts`

## Gates

Run these inside this directory before finishing a change:

- `fuselage check` validates declarations, migrations, rules, and types (0 errors, 0 notes).
- `bun run test` runs `tests/fleet-kernel.prop.test.ts` (seeded property tests) and the 7 single-workspace behavioral suites.
- `fuselage build` generates `.norbital/` and the next migration when schema changes. Commit the generated SQL file, `snapshot.json`, `migrations.lock.json`, and `physical.json` together. Never edit prior committed migrations.

## Invariants

- Keep `deliveries` as the sole stop source for routes. Never reintroduce duplicate waypoint arrays on `routes`.
- Keep business rules in the pure domain kernels and test them with seeded `it.prop` tests. Keep `+model.ts`, `+automation.ts`, and `.svelte` files thin.
- Never add a raw GPS ping table. Fixes fold into the vehicle snapshot and a compressed route track of at most 60 points, rejecting stale timestamps and never overwriting `maintenance`.
- Store `Id<'geofences'>` in `vehicles.active_geofences` and prune deactivated or deleted zones from vehicles.
- Keep `gps_transponder`'s `check` probe and stationary write suppression intact so quiet gateways do not wake the database.
- Compute `planned_distance_km`, `service_due`, `pod_distance_m`, `pod_photo_sha256`, per-stop `eta_minutes`, `arrived_at`, and `pod_verification_status` server-side.
- Keep `vehicle_logs` effects convergent across `create`, `update`, `waive`, and `delete`: merge same-vehicle patches commutatively, recompute grounding from remaining blockers, and derive `km_per_liter` across ordered fuel logs.
- Keep `process_fleet_message` unbatched, in `mode: 'single'`, with readable attachment filtering, trivial chatter pre-filtering, and MIME-filtered POD photo appending.
- Keep public visitors isolated to `fleet_tracking` (`track_delivery` call only, no table reads).
- Keep every user-visible string synchronized in `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`.

## Read next

- [`+agent.md`](./+agent.md) for the workspace brief Norbius loads.
- [`docs/architecture.md`](../../docs/architecture.md) for architecture, invariants, and code layout.
