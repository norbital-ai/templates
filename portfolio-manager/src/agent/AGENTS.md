# Portfolio Manager source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file
says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership; only the leaf folder names the model.

```text
holding/                  (+model.ts, +statement.sync.ts, +representation.svelte, valuation.ts)
portfolio_settings/       (+model.ts, +representation.svelte)
report/                   (+model.ts, +representation.svelte)
report_subscription/      (+model.ts)
```

## Surfaces

- App `portfolio` (daily operations; `portfolio_manage` and `portfolio_read`): `dashboard`, `holdings`, `reports`
- App `configuration` (setup & distribution; `portfolio_manage` only): `settings` (tabs: Book and report, Subscribers)
- Automations: `portfolio_agent` (daily, 08:00 in the workspace zone, `src/+workspace.ts` `tz`; records structured `warnings` on `report` when FX, quotes, benchmarks, research, model calls, or delivery partially fail), `report_pdf` (a report printed for download, as the agent sends it)
- File sync: `holding/+statement.sync.ts` (`with: 'file'`, CSV/XLSX bulk statement import/export, upserts by `(instrument, currency)` `import_key` with ticker/ISIN resolution; never listed in `capabilities.syncs`)
- Policies: `portfolio_manage`, `portfolio_read` (reads `portfolio_settings` via narrow `currency` output only; no `configuration` app), `portfolio_automation`
- Teams: `sys_team` rows; seeded `investors` (holds `portfolio_manage`) and `portfolio_viewers` (holds `portfolio_read`)
- Shared modules: `src/lib/portfolio/book.ts` (the totals), `src/lib/portfolio/market.ts` (rate, quote and headline readers, browser research, sources and citations), `src/lib/portfolio/channel.ts` (whether an account is connected)
- Record views:
  - `src/data/model/holding/+representation.svelte` separates the figures a person enters from what the agent calculated and read (read-only)
  - `src/data/model/portfolio_settings/+representation.svelte` unifies base currency, benchmarks, report focus, and delivery channel in one Save
  - `src/data/model/report/+representation.svelte` is the client-facing report, with its PDF download; run warnings show to owners only, since the PDF, sent or downloaded, is this view printed
- Custom fields, integrations: none; delivery goes through `portfolio_settings.report_channel` (chosen in Configuration → Book and report from active `sys_envoy_channel` chat bindings, or auto-selected only when a single connected chat envoy channel exists)

## Gates

`fuselage check` proves discovery, schema history, rules and types. `fuselage test` runs the tests.
`fuselage build` writes `.norbital/` and the release artifact. Migrations under `migrations/` are
generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- Four models. Cash and facilities are `holding` lines; a facility's base value is never positive.
- Holding valuation arithmetic (`cost_value`, `market_value`, `value_base`, `unrealised_pl`) is auto-derived in `holding` create/update transforms (`valuation.ts`) from unit inputs unless explicitly overridden; a foreign line whose rate nobody knows is refused, never valued one to one.
- `portfolio_settings` exposes a narrow `currency` output (`base_currency` only) so read-only viewers (`portfolio_read`) format Holdings cleanly without accessing configuration or delivery channels.
- Currency, benchmarks, `report_focus`, and `report_channel` live on the single `portfolio_settings` row; subscribers are `report_subscription` rows, one per user, each client's own: configuration, not code.
- Every claim in a report links its source (`cite` in `market.ts`); an uncited section is dropped.
- Partial failures during a run are stored in `report.warnings` and shown to owners, counted on the Dashboard and listed on the report.
- One report per day: a second run that day updates it.
- The agent asks the model for no host tool.
