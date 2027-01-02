# Portfolio Manager source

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
