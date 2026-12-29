# Construction Operations source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); [`docs/architecture.md`](../../docs/architecture.md) explains how it works and where each part of the code is; this file says what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
activities/
asset_mappings/
bim_settings/
contacts/
item_matrix/
project_messages/
projects/
  adhoc_costs/
  commercial_documents/
  contracts/
  cost_estimates/
  project_files/
  sustainability_logs/
  tasks/
report_templates/
sop_rules/
```

## Surfaces

- Apps: `operations` (`projects`, `partners`), `configuration` (`item_matrix`, `bim_compliance`, `report_templates`)
- Automations: `analyze_bim_file`, `file_project_messages`, `generate_payment_claim`, `sync_messages`
- Policies: `construction_automation`, `construction_commercial`, `construction_connections`, `construction_delivery`, `construction_read`
- Custom fields: `bim_pin`, `bim_takeoff`, `priced_lines`, `project_zones`
- Syncs: `item_matrix.matrix`, `project_files.autodesk_files`, `tasks.autodesk_schedule`, `tasks.schedule_file`
- Integrations: `autodesk_acc` (and Fuselage's own `whatsapp`, `email`, `personal_whatsapp`, `personal_email`)

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and direct-import `src/service/*/+verify.tla.ts` specs over pure `src/service/*/+service.ts` modules. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- The server never parses IFC. The browser takes the model off (`src/lib/viewer/takeoff.ts`, worker `src/data/model/projects/takeoff.worker.ts`) and stores `bim_takeoff`; a new `bim_file` clears it and voids the estimate.
- Workspace rates, tolerances, size bands, material densities, service aliases and statutory compliance rules are authored in `item_matrix`, `bim_settings` and `sop_rules`; `src/service/bim_config/+service.ts` holds only fallback defaults used when no `bim_settings` row overrides them (and `src/service/bim_pricing/+service.ts` / `src/service/bim_reclassify/+service.ts` fall back to ISO IFC class heuristics for discipline hints).
- Every line of a contract or commercial document names an `item_matrix` code (`resolveCatalogLines`), and an `adhoc_costs` row needs an active `additional_cost` item (whose `unit` and `currency` are server-derived).
- Money is `ScaledDecimal` (`src/service/decimal/+service.ts`), never a number. Progress claims evaluate strictly on a tax-exclusive basis (stripping GST from prior `certified_amount` via `certifiedNetOfTax`) over leaf tasks. Three-way match reconciles every active sibling atomically (`src/service/commercial_match/+service.ts`). Project totals are SQL aggregates, never a page of rows.
- Project-owned child models never mutate `project_id`, and cross-project or self-referencing foreign keys are refused.
- Contract terms live only on `contracts`.
- A quantity surveyor's `asset_mappings` row (`source: qs`) wins over every model decision. A proposed rate prices nothing until approved.
- A message a person classified is never routed again by a model.
- A task's `zone` must be one of its project's `zones` when the project has any.
- The viewer's 3D libraries and `web-ifc` load from their CDN at pinned versions, never from the release.
- Keep every visible string in both `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`.

## Read next

- [`+agent.md`](./+agent.md): the workspace brief Norbius loads.
- [`docs/architecture.md`](../../docs/architecture.md): records, flows, permissions and code map.
