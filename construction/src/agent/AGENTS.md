# Construction Operations source

[`docs/architecture.md`](../../docs/architecture.md) explains how it works and where each part of the code is; this file says what an edit must not break.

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
