# Fleet Management — Technical Documentation

![Fleet Management Dispatch Board](screenshots/application.webp)

Technical documentation and developer guide for the **Fleet Management** (`norbital-fleet-management`) Fuselage workspace.

## Documentation Map

- **[Architecture & Inner Mechanisms](architecture.md)** — Detailed pure-ASCII diagrams and specifications covering system topology, 7-model data ownership ER diagram, state machines and locks, snapshot telemetry & compressed trip track propagation, route planning, POD verification, zero-app message intake, proactive monitoring automations, and RBAC.
- **[Source Reference](source-reference.md)** — Exact file-by-file inventory of workspace configuration, models, custom fields, syncs, integrations, apps/pages, automations, shared libraries, policies, migrations, and tests.
- **[Business Overview (English)](../README.md)** / **[业务概览（简体中文）](../README.zh.md)** — Customer-facing scope, roles, apps, automations, and boundaries.

## Workspace Summary

| Dimension                  | Configuration                                                                                                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Handle / Name              | `norbital-fleet-management` — Fleet Management (`车队管理`)                                                                                                                                                                                     |
| Locale & Regional Defaults | Timezone `Asia/Singapore`, locale `en-SG`, languages `en` / `zh`, currency `SGD`, PDF conversion enabled (`convert: { to: ['pdf'] }`)                                                                                                           |
| Apps (3)                   | `operations` (`board`), `configuration` (`vehicles`, `drivers`, `geofences`, `logs`), `tracking` (public portal: `status`)                                                                                                                      |
| Record Models (7)          | `vehicles`, `vehicle_logs`, `routes`, `deliveries`, `fleet_alerts`, `geofences`, `drivers` (no raw `telemetry_pings` table)                                                                                                                     |
| Custom Fields (4)          | `route_waypoints`, `geofence_boundary`, `route_track`, `vehicle_log_details`                                                                                                                                                                    |
| Syncs (3)                  | `vehicles.transponder` (HTTP/webhook), `vehicles.gps_csv` (CSV/XLSX), `deliveries.stops_csv` (CSV/XLSX)                                                                                                                                         |
| Integrations (2 + 2)       | Custom: `gps_transponder` (Traccar/generic HTTP + HMAC-SHA256 webhook), `google_routes` (optional traffic matrix/ETA); Built-in connections: `whatsapp`, `email`                                                                                |
| Automations (5)            | `plan_routes` (`mode: 'call'`), `refresh_route_eta` (`mode: 'call'`), `track_delivery` (`mode: 'call'`, the public page's), `check_fleet_health` (time + `service_due` write triggers + manual), `process_fleet_message` (`sys_message` create) |
| Teams (3) & Policies (6)   | `fleet_administrators`, `fleet_dispatchers`, `fleet_viewers` across `fleet_read`, `fleet_operations`, `fleet_configuration`, `fleet_automation`, `delivery_tracking`, and public `fleet_tracking`                                               |

## Developer Quickstart

Run all commands from this template directory:

```bash
bun install --frozen-lockfile   # Install pinned workspace dependencies
bunx fuselage check             # Type-check, compile manifest, and verify migration history
bun run test                    # Run automated Vitest + Effect TestWorkspace suites
bunx fuselage build             # Compile release artifacts and update migrations if schema changed
```

Additional development commands from `package.json`:

```bash
bun run dev                     # Start tethered Fuselage dev watcher (`fuselage dev`)
bun run format                  # Format source and docs with Prettier
```

## Migration & Seed Workflow

### Schema & Migrations (`migrations/`)

- The database schema is declared declaratively in `src/data/model/**/+model.ts` and `src/data/custom_field/**/+custom_field.ts`.
- Running `bunx fuselage build` generates the next editable SQL migration under `migrations/` and replays the entire migration chain (`0001_initial.sql` through the latest migration) against a scratch database to verify parity with the compiled manifest.
- Always commit generated `migrations/*.sql`, `migrations/snapshot.json`, `migrations/migrations.lock.json`, and `migrations/physical.json` together.
- Never commit `.norbital/` — it is generated output.
- Verify migration replay at every prefix with `bunx fuselage check` before opening a change.

### Seeding & Local Data (`seed/`)

- A freshly provisioned workspace starts with the three starting `sys_team` rows (`seed/public/sys_team.json`). Add vehicles, drivers, and geofences under **Configuration**, pair `gps_transponder`, `google_routes`, `whatsapp`, or `email` connections under **Settings → Integrations → Connections**, then plan and dispatch deliveries from **Fleet Operations → Dispatch Board**.
- `seed/+seeder.ts` binds the external demo fixture tree (`fleet-management`) and starts `check_fleet_health` during managed demo resets.
- Automated tests under `tests/` run strictly against isolated in-memory PGlite databases via `TestWorkspace` (`tests/test-runtime.ts`) using synthetic fixtures — no external PostgreSQL server or live credentials are required.
