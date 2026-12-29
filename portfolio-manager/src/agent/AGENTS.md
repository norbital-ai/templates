# Portfolio Manager source

For UI changes, plan the user's task with `product-ux`, follow its `references/ui-standard.md`, and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md).

## Model ownership

`src/data/model/` mirrors ownership; only the leaf folder names the model.

```text
holding/                  (+model.ts, +statement.sync.ts, +representation.svelte)
portfolio_settings/       (+model.ts, +representation.svelte)
report/                   (+model.ts, +representation.svelte)
report_subscription/      (+model.ts)
```

## Surfaces

- App `portfolio` (`portfolio_manage` and `portfolio_read`): `dashboard`, `holdings`, `reports`.
- App `configuration` (`portfolio_manage` only): `settings` with `Book and report` and `Subscribers` tabs.
- Automations: `portfolio_agent` (`concurrency: { max: 1 }`, daily 08:00 in workspace `tz`, records structured `warnings` on `report`), `report_pdf` (renders the report record view to PDF).
- File sync: `holding/+statement.sync.ts` (`with: 'file'`, CSV/XLSX bulk import/export matching by separate symbol, ISIN, and instrument indexes per currency; includes `risk_rating`).
- Policies: `portfolio_manage` (owner fields on `holding`), `portfolio_read` (narrow `currency` query on `portfolio_settings`, self-only `report_subscription`), `portfolio_automation` (agent fields on `holding`, today-only `report.update`).
- Teams: `sys_team` rows; seeded `investors` (`portfolio_manage`) and `portfolio_viewers` (`portfolio_read`).
- Verified pure services (`src/service/`):
  - `src/service/holding/+service.ts` (`OWNER_HOLDING_FIELDS`, `AGENT_HOLDING_FIELDS`, `normalizeHolding`, `evaluateHoldingBatch` + colocated `+verify.tla.ts`) and `src/service/holding/io.ts` (`withTotals`)
  - `src/service/book/+service.ts` (exact `ScaledDecimal` rounding/formatting, `valueLine`, `costInBase`, `isQuoteBeforeStatement`, `computeMetricsKernel`, `computeMetrics`, `isPosition`, `roundNumber` + colocated `+verify.tla.ts`)
  - `src/service/channel/+service.ts` (`resolveDeliveryChannel`, chat handle mapping + colocated `+verify.tla.ts`)
  - `src/service/market/+service.ts` (Yahoo Finance, ExchangeRate-API, Google News RSS parsers, bounded `signalsOf`, `cite`, `isSafeHttpUrl`, `providerName` + colocated `+verify.tla.ts`) and `src/service/market/io.ts` (`readPage`, `search` browser/web glue)
  - `src/service/report/+service.ts` (consolidated position prompt builder with per-holding isolated sources, report entry builder, lead prompt builder, `dedupeMarkets`, `nextPnlHistory`, `buildFxUsed` + colocated `+verify.tla.ts`)
- UI helpers (`src/lib/portfolio/`):
  - `labels.ts` (shared translated enum labels, badge variants, signed percentage formatting)
- Record views:
  - `holding/+representation.svelte` separates editable statement inputs from read-only live signals, collapsible technical indicators, and cited research.
  - `portfolio_settings/+representation.svelte` keeps base currency, delivery channel, benchmarks, and report focus in one section and one Save.
  - `report/+representation.svelte` is the locked client-facing report and PDF view, with header PDF download popover, bounded charts, run warnings for owners only, and a rendered Sources footer.

## Gates

`fuselage check` checks discovery, schema history, SQL/policy EXPLAIN plans, rules, and types. `fuselage verify` proves manifest laws and colocated direct-import `src/service/*/+verify.tla.ts` specs. `fuselage build` writes `.norbital/` and the release artifact. Commit generated SQL files under `migrations/` together with `snapshot.json`, `migrations.lock.json`, and `physical.json`.

## Invariants

- Four models. Cash and credit facilities (`loan`, `value_base <= 0`) are `holding` rows.
- `src/service/holding/+service.ts` (`normalizeHolding`) derives statement totals, stamps `statement_base_currency`, clears `fx_rate` when `currency === base`, clears cost/P&L on `cash`/`loan`, refuses `fx_rate <= 0` or unrated foreign lines, and clears stale live snapshots on statement edits.
- `portfolio_settings` is enforced as a singleton in `create.transform` (`errors.settings_singleton`) and exposes a narrow `currency` query for `portfolio_read`.
- `report.update` is enforced server-side in `update.transform`: only `portfolio_automation` may update today's report, and past reports are immutable (`errors.report_immutable`).
- `holding.update` fields are partitioned between `OWNER_HOLDING_FIELDS` (`portfolio_manage`) and `AGENT_HOLDING_FIELDS` (`portfolio_automation`).
- `report.positions` keys by `holding_id` (with `currency`) and `report.markets` keys by `symbol`, so dual-currency lines sharing an instrument name never collide.
- Every commentary paragraph cites only its own holding's allowed sources; uncited or cross-cited sections are dropped.
- Subscribed owners and unsubscribed owners share `once: report-<date>` so nobody receives duplicate daily report notices.
- `portfolio_agent` requests no host tool from the model.
