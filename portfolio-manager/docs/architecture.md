# Portfolio Manager Architecture

How the workspace values a multi-currency book, researches it, and files one cited report per day. All paths are relative to `templates/portfolio-manager`.

## 1. Closed-system design

A family office holds securities, cash, and credit facilities across currencies and reconciles them against statements and daily market data. Each real-world fact has one owner, and every derived figure is computed by pure services under `src/service/` (`book`, `channel`, `holding`, `market`, `report`, with thin `io.ts` adapters where needed) alongside UI label helpers in `src/lib/portfolio/labels.ts`.

```mermaid
flowchart LR
  statement[CSV or XLSX statement] -->|holding.statement| holding
  person[Portfolio owner] --> holding
  settings[portfolio_settings] --> agent
  holding --> agent[portfolio_agent<br/>08:00 daily or Run report]
  web[Exchange rates, quotes,<br/>search pages, news feed] --> agent
  agent -->|prices, signals, research| holding
  agent -->|one per day| report
  report -->|printed to PDF| delivery[In-app inbox and<br/>one chat channel]
  subscribers[report_subscription] --> delivery
```

- **Two apps.** `portfolio` (`dashboard`, `holdings`, `reports`) serves owners and viewers; `configuration` (`settings`) serves owners only.
- **Two automations.** `portfolio_agent` (`concurrency: { max: 1 }`) prices, researches, files, and delivers; `report_pdf` renders a filed report to PDF.
- **No custom integrations or custom fields.** Market feeds use keyless public HTTP endpoints, and chat delivery uses workspace-owned chat accounts bound to an active envoy.
- **One time zone.** `tz` in `src/+workspace.ts` (`Asia/Singapore`) sets the 08:00 cron, the report date, P&L history dates, and quote-vs-statement calendar date checks.

## 2. Models and invariants

```mermaid
erDiagram
  sys_user ||--o| report_subscription : "subscribes"
  sys_integration |o--o| portfolio_settings : "report_channel"
  holding {
    text instrument "unique with currency"
    enum asset_class "equity, structured, fund, bond, metal, cash, loan, other"
    currency statement_base_currency "base currency when statement was saved"
    decimal value_base "zero or less for loans"
    decimal fx_rate "strictly positive when set"
    object quote_basis "source, currency, base, market time"
    object pnl_history "up to 90 dated entries"
  }
  report {
    date for_date "unique; past dates immutable"
    markdown headline "cited lead"
    object markets "keyed by symbol"
    object positions "keyed by holding_id with currency"
    object sources
    object warnings
  }
  portfolio_settings {
    currency base_currency "singleton row"
    object benchmarks
    text report_focus
  }
```

| Invariant                                                                                    | Where enforced                                                                                                                              |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| One holding per `(instrument, currency)`                                                     | `holding` unique constraint (`holding_key`)                                                                                                 |
| Loan `value_base <= 0` and statement loan `<= 0`                                             | `holding` check (`loan_is_owed`), `holding/+statement.sync.ts`                                                                              |
| `fx_rate > 0` when present                                                                   | `holding` check (`fx_rate_positive`), `src/service/holding/+service.ts`, `+statement.sync.ts`                                               |
| `holding.sources.url` and `insights.url` are valid HTTP(S) URLs                              | `holding` `format: 'url'` schema + `isSafeHttpUrl` guard                                                                                    |
| `holding.documents` capped at 10 MiB per file                                                | `holding` field spec                                                                                                                        |
| `currency === base` clears `fx_rate`; `cash`/`loan` clear cost and P&L                       | `normalizeHolding` in `src/service/holding/+service.ts`                                                                                     |
| Editing quantity, symbol, currency, class, or statement value clears stale live quotes       | `normalizeHolding` in `src/service/holding/+service.ts`                                                                                     |
| Only one `portfolio_settings` row may exist                                                  | `portfolio_settings` `create.transform` (`errors.settings_singleton`)                                                                       |
| Past reports are immutable; only `portfolio_automation` may update today's report            | `report` `update.transform` (`errors.report_immutable`)                                                                                     |
| Owners edit statement fields only; the agent updates quote, signal, and research fields only | `portfolio_manage` and `portfolio_automation` policies (`OWNER_HOLDING_FIELDS`/`AGENT_HOLDING_FIELDS` in `src/service/holding/+service.ts`) |
| Dual-currency holdings sharing a name never collide in reports                               | `report.positions` keyed by `holding_id`, `report.markets` keyed by `symbol`                                                                |
| Quote dates compare against `price_date` in workspace `tz`                                   | `isQuoteBeforeStatement` in `src/service/book/+service.ts`                                                                                  |
| Foreign cost and value never fall back to unconverted local amounts                          | `valueLine` and `costInBase` in `src/service/book/+service.ts`                                                                              |
| Every commentary paragraph cites only its own holding's sources                              | `buildPositionsPrompt` + `buildPositionReportEntry` + `cite`                                                                                |
| Subscribed owners receive one report notification per day                                    | Shared `once: report-<date>` key across subscriber and manager notices                                                                      |

## 3. Holding valuation and statement import

`normalizeHolding` in `src/service/holding/+service.ts` is a pure, idempotent transform invoked on `holding` create and update:

- Derives `cost_value = quantity * avg_cost`, `market_value = quantity * unit_price`, `value_base = market_value * rate`, and `unrealised_pl = market_value - cost_value` unless explicitly supplied.
- Stamps `statement_base_currency` with the active `portfolio_settings.base_currency` (default `USD`).
- Always applies rate `1` and clears `fx_rate` when `currency === base`.
- Derives `fx_rate = value_base / market_value` when a foreign line provides or updates `value_base` without `fx_rate`, and refuses non-positive or missing foreign rates.
- Clears `avg_cost`, `unit_price`, `cost_value`, and `unrealised_pl` on `cash` and `loan` rows.
- Clears stale `quote_basis`, `live_*`, `price_updated_at`, `volume_ratio`, and `movement` whenever statement valuation inputs change, and also clears technical signals when `symbol` changes.

`holding/+statement.sync.ts` imports and exports CSV and XLSX statements, resolving existing rows via separate `(symbol, currency)`, `(isin, currency)`, and `(instrument, currency)` indexes, validating positive loans (direct or derived from `quantity * unit_price`), non-positive `fx_rate`, blank instruments, and duplicate rows before commit.

## 4. Book valuation and market signals

`src/service/book/+service.ts` computes line values, base costs, and portfolio totals in exact `ScaledDecimal` arithmetic using `half-from-zero` rounding:

- `valueLine` selects the first applicable value: live quote multiplied by quantity and quote-currency FX plus accrued interest; stored `live_value_base` matching the active base currency and dated on or after `price_date` in `ctx.tz`; or statement `market_value` plus accrued interest converted at today's FX rate (or the statement rate only when `statement_base_currency` matches `base`). A foreign line whose base currency changed with no available FX rate returns `unconverted: true` and `0` with a report `fx` warning rather than mixing currencies.
- `costInBase` returns `null` when `cost_value` is absent or when no conversion rate exists for a foreign currency in the active base. When `statement_base_currency` matches `base`, it uses `fx_rate`, then implied statement rate, then live FX; when base currency switched, it converts cost at live FX so P&L stays accurate in the new base currency.
- `computeMetrics` aggregates `invested`, `cash`, `total_assets`, `liabilities`, `net_assets`, `unrealised_pl`, `allocation`, and `exposure` with deterministic tie-breaking and excludes loans from allocation and currency exposure.

`src/service/market/+service.ts` parses Yahoo Finance charts, ExchangeRate-API quotes, and Google News RSS (including named and numeric HTML entities) and computes bounded technical signals in `signalsOf` (`0 <= rsi <= 100`, `-1 <= money_flow <= 1`, `from_high_pct <= 0`, `volatility_pct >= 0`), while `src/service/market/io.ts` searches Bing, DuckDuckGo, and Mojeek in order via `ctx.browser` with `ctx.web.read` fallback and strict `http(s)` URL validation.

## 5. Daily run orchestration

`src/automation/+portfolio_agent.automation.ts` runs with `concurrency: { max: 1 }` under `portfolio_automation`:

1. Loads holdings (max 200), settings (singleton), subscribers (max 1,000), and active envoy chat bindings.
2. Resolves outbound delivery through `resolveDeliveryChannel` (`src/service/channel/+service.ts`), requiring both an active envoy binding and a `connected` integration status.
3. Fetches FX rates, holding quotes (`concurrency: 4`), and benchmark quotes (`concurrency: 4`), accepting quotes whose calendar date in `ctx.tz` is on or after `price_date`.
4. Values the book, runs browser search on the market and top 6 positions, reads RSS feeds for remaining positions, and reads stored `holding.sources`.
5. Sends one consolidated `ctx.ai.sys_2.infer` call for all eligible positions (`buildPositionsPrompt`) and validates each position's commentary strictly against `[QUOTE_SOURCE, ...line.pages]` (`buildPositionReportEntry`), preventing cross-holding citation leakage.
6. Updates holdings: live quotes and signals, dated `pnl_history`, `research_summary` and `research_at` whenever a cited call is produced, and `insights` independently when pages were read.
7. Sends one `ctx.ai.sys_2.infer` call for the report lead and market paragraph (`buildLeadPrompt`), computes `day_change` only when the prior report shares `base_currency`, and files or updates today's report.
8. Renders the report PDF via `ctx.convert.record` when `send !== false` and subscribers exist, sends subscriber and manager notices under shared `once: report-<date>`, and alerts managers when `movement === 'surge'`.

## 6. Access matrix

| Resource or action                                  | `portfolio_manage`                        | `portfolio_read`             | `portfolio_automation`          |
| --------------------------------------------------- | ----------------------------------------- | ---------------------------- | ------------------------------- |
| Apps                                                | `portfolio`, `configuration`              | `portfolio`                  | None                            |
| `portfolio_agent`                                   | Start                                     | None                         | Runs under this policy          |
| `report_pdf`                                        | Start                                     | Start                        | Runs under this policy          |
| `holding`                                           | Read, create, update owner fields, delete | Read                         | Read, update agent fields       |
| `report`                                            | Read, delete                              | Read                         | Read, create, update today only |
| `portfolio_settings`                                | Read, create (singleton), update, delete  | Read `currency` query only   | Read                            |
| `report_subscription`                               | Read, create, delete                      | Read, create, delete own row | Read                            |
| `sys_integration`, `sys_envoy`, `sys_envoy_channel` | Read                                      | None                         | Read                            |
| `sys_user`                                          | Read                                      | None                         | None                            |

## 7. File map

- **Models (`src/data/model/`):** `holding/` (`+model.ts`, `+statement.sync.ts`, `+representation.svelte`), `portfolio_settings/` (`+model.ts`, `+representation.svelte`), `report/` (`+model.ts`, `+representation.svelte`), `report_subscription/` (`+model.ts`).
- **Automations (`src/automation/`):** `+portfolio_agent.automation.ts`, `+report_pdf.automation.ts`.
- **Apps (`src/app/`):** `portfolio/` (`+app.ts`, `+dashboard.page.svelte`, `+holdings.page.svelte`, `+reports.page.svelte`), `configuration/` (`+app.ts`, `+settings.page.svelte`).
- **Pure services & verification (`src/service/<domain>/`):** `book/`, `channel/`, `holding/` (`+ io.ts`), `market/` (`+ io.ts`), `report/` (`+assembly.verify.tla.ts`) (`+service.ts` + colocated `+verify.tla.ts` specs run with manifest laws via `fuselage verify`).
- **UI helpers (`src/lib/portfolio/`):** `labels.ts`.
- **Policies (`src/access_control/policy/`):** `+portfolio_manage.policy.ts`, `+portfolio_read.policy.ts`, `+portfolio_automation.policy.ts`.
- **i18n (`src/i18n/`):** `+messages.ts`, `+zh.messages.ts`.
