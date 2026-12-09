# Treasury Technical Documentation

![Treasury application](screenshots/application.webp)

Technical documentation and developer guide for the `templates/treasury` Norbital Fuselage workspace (`norbital-treasury`).

## Documentation Index

- **[Business overview (English)](../README.md)** — Executive scope, business impact, roles, apps, automations, and boundaries.
- **[业务概览（简体中文）](../README.zh.md)** — Customer-facing Simplified Chinese overview.
- **[Architecture and inner mechanisms](architecture.md)** — Deep technical guide with 10 pure-ASCII diagrams covering runtime topology (4 apps, 12 pages), 26-model ownership ER graph, drawdown state machine & atomic bill conversion, bank-advice AI & approval pipeline, purchasing/CSV-import/PDF-pack flow, `BigDecimal` calculation engines, month-end locking & export sync, FX hedging (`fixing_rate` extraction & 3,000-path bootstrap simulation), attention and its morning notice, and access-control authority matrix.
- **[Domain and calculation reference](reference.md)** — Glossary, 37-product catalogue, interest/charge/month-end formulas, invoice cross-check tolerances, FX hedging mechanics, and attention criteria.
- **[Source reference](source-reference.md)** — Verified inventory of all 26 models, 4 applications (12 pages), 10 custom record views, 16 automations, 11 policies, 4 teams, 1 integration, 2 file syncs, 1 remote sync, and 9 shared libraries.
- **[App media credits](../assets/app-media/CREDITS.md)** — Attribution for application banner photography.

## Developer Quickstart

Run commands inside the `templates/treasury` directory:

```bash
bun install --frozen-lockfile   # Install pinned Fuselage toolchain and workspace deps
bunx fuselage check             # Validate discovery, schema history, rules, and TypeScript types
bun run test                    # Execute the workspace Vitest / Fuselage test suite
bunx fuselage build             # Compile .norbital/, generate next SQL migration if schema changed, and pack release
bun run format                  # Format workspace source with Prettier
```

### Schema & Migration Workflow

- Schema definitions live under `src/data/model/**/+model.ts`.
- Running `bunx fuselage build` after a schema edit generates the next numbered SQL migration under `migrations/` (`0001_initial.sql` through `0006_schema.sql`) and replays the migration chain against a scratch database.
- Always commit `migrations/*.sql`, `migrations/snapshot.json`, `migrations/migrations.lock.json`, and `migrations/physical.json` together. Never commit `.norbital/`.
- `bunx fuselage check` verifies schema history and physical definitions across every migration prefix.

### Workspace Configuration & External Connections

- A fresh workspace starts with its teams and no business rows: configure banks, facilities, sub-limits, fee rules, business partners, and reporting exchange rates under **Configuration**, and assign members to the four seeded teams (`seed/public/sys_team.json`: Treasury, Finance, Purchasing, View).
- To enable the official daily exchange rates (the `fx_rate` `mas_rates` sync, with **Sync now** on **Configuration → Exchange rates**), connect an organization-wide `mas_rates` integration instance with a Monetary Authority of Singapore API key under **Settings → Integrations → Connections** (credentials stay in the host's sealed store and are never seeded).
- Optional demonstration data is loaded out-of-band via `fuselage seed` using `seed/+seeder.ts` (which also kicks off initial document reading for unread advices, FX documents, and proposals).
