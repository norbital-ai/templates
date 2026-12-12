# Portfolio Manager — Source Reference

Complete inventory of `templates/portfolio-manager` verified directly against `src/`, `seed/`,
`tests/`, `migrations/`, and workspace manifests.

---

## 1. Workspace & Template Manifest

### `norbital.template.json`

| Key                | Value                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `key`              | `norbital-portfolio-manager`                                                                                                         |
| `name` / `name_zh` | `Portfolio Manager` / `投资组合管理`                                                                                                 |
| `industry`         | `Finance`                                                                                                                            |
| `visibility`       | `public`                                                                                                                             |
| `counts`           | `models: 4`, `apps: 2`, `automations: 2`                                                                                             |
| `capabilities`     | `data_modeling`, `browser_automation`, `ai_classification`, `document_intelligence`, `channel_integrations`, `scheduled_automations` |
| `tags` / `tags_zh` | `Finance`, `Portfolio`, `Family office` / `财务`, `投资组合`, `家族办公室`                                                           |

### `src/+workspace.ts`

| Option      | Value                            | Notes                                                                                    |
| ----------- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| `tz`        | `'Asia/Singapore'`               | Governs `portfolio_agent` cron timing, `ctx.today`, and report timestamps                |
| `locale`    | `'en-US'`                        | Default formatting locale                                                                |
| `languages` | `['en', 'zh']`                   | Backed by `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`                         |
| `currency`  | `'USD'`                          | Workspace currency default (`portfolio_settings.base_currency` overrides book valuation) |
| `apps`      | `['portfolio', 'configuration']` | Daily operations app (`portfolio`) + manager-only setup app (`configuration`)            |
| `convert`   | `{ to: ['pdf'] }`                | Enables `ctx.convert.record('report', id, { to: 'pdf' })`                                |

Custom fields (`src/data/custom_field/`): **none**.
Custom integrations (`src/integration/`): **none** (uses built-in Envoy-deployed chat integrations).

---

## 2. Data Models & Syncs (`src/data/model/`)

### 2.1 `holding` (`src/data/model/holding/`)

- **`+model.ts`** (`icon: 'lucide:trending-up'`, `record_label`: `record.instrument`)
  - **Constraints:** `holding_key` — `UNIQUE (instrument, currency)` with `import_key: true` (`errors.duplicate_holding`); `loan_is_owed` — `CHECK (asset_class != 'loan' OR value_base <= 0)` (`errors.loan_is_owed`).
  - **Index:** `find` — full-text search on `['instrument', 'symbol', 'detail', 'research_direction', 'research_summary']`.
  - **Output:** `default: 'all'`.
  - **Verbs & Transforms:** `create` (`fields: 'all'`, `filled: { fields: ['value_base'] }`), `update` (`fields: 'all'`), `delete`. Both `create` and `update` transforms call `withTotals` (`valuation.ts`) to auto-calculate `cost_value`, `market_value`, `value_base`, and `unrealised_pl` from unit inputs (`quantity`, `avg_cost`, `unit_price`, `fx_rate`) unless explicitly overridden, and refuse a line whose base value needs a rate nobody knows (`errors.holding_rate`).
- **`valuation.ts`** — Exports `withTotals`.
- **`+statement.sync.ts`** (`sync('holding', 'statement')`) — `with: 'file'`, `parser: ['xlsx', 'csv']`. Bulk statement import & export across 16 statement columns; matches existing lines by `(symbol, currency)` then `(isin, currency)` then `(instrument, currency)` to upsert via `holding_key`; leaves what an empty cell does not say; refuses blank instruments, intra-file duplicates, and positive `loan` values.
- **`+representation.svelte`** — Editable **Position**, **Valuation** and **What to research**, then read-only **Market now** (including 90-day `pnl_history` line chart) and **Research**, each shown once the agent has filled it; reads `base_currency` through `portfolio_settings` `currency` output.

#### Statement & User-Authored Fields (20)

| Field                | Kind & Parameters                                                                                          | Optional | Default    | Notes                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------- | -------- | ---------- | ------------------------------------------------------------------------------- |
| `instrument`         | `text`                                                                                                     | No       | —          | Instrument / account / facility display name                                    |
| `symbol`             | `text`                                                                                                     | Yes      | —          | Exchange-suffixed (`AAPL`, `0700.HK`) or Bloomberg-style (`AAPL UW`, `700 HK`)  |
| `isin`               | `text`                                                                                                     | Yes      | —          | International Securities Identification Number                                  |
| `asset_class`        | `enum` (`equity`, `structured`, `fund`, `bond`, `metal`, `cash`, `loan`, `other`)                          | No       | `'equity'` | `cash` and `loan` are excluded from `isPosition()`                              |
| `currency`           | `currency` (ISO 4217 3-letter)                                                                             | No       | —          | Line denomination currency                                                      |
| `quantity`           | `decimal`, `scale: 4`                                                                                      | No       | `1`        | Share / unit / ounce count                                                      |
| `avg_cost`           | `decimal`, `scale: 4`                                                                                      | Yes      | —          | Average cost per unit (local); auto-derives `cost_value` on save                |
| `unit_price`         | `decimal`, `scale: 4`                                                                                      | Yes      | —          | Statement/manual unit price (local); auto-derives `market_value` on save        |
| `fx_rate`            | `decimal`, `scale: 6`                                                                                      | Yes      | —          | Statement FX rate (base per 1 local unit); auto-derives `value_base` on save    |
| `cost_value`         | `decimal`, `scale: 2`                                                                                      | Yes      | —          | Historical cost in line currency (auto-derived unless overridden)               |
| `market_value`       | `decimal`, `scale: 2`                                                                                      | No       | `0`        | Statement market value in line currency (auto-derived unless overridden)        |
| `value_base`         | `decimal`, `scale: 2`                                                                                      | No       | —          | Statement value in base currency (`filled`, `<= 0` when `asset_class = 'loan'`) |
| `unrealised_pl`      | `decimal`, `scale: 2`                                                                                      | Yes      | —          | Statement unrealised P&L in line currency (auto-derived unless overridden)      |
| `accrued_interest`   | `decimal`, `scale: 2`                                                                                      | Yes      | —          | Accrued unpaid interest in line currency; added to `lineValue`                  |
| `risk_rating`        | `int`, `min: 1`, `max: 5`                                                                                  | Yes      | —          | Internal 1–5 risk score                                                         |
| `price_date`         | `date`                                                                                                     | Yes      | —          | Date of the statement snapshot (`YYYY-MM-DD`)                                   |
| `detail`             | `text`                                                                                                     | Yes      | —          | Terms / instrument notes                                                        |
| `documents`          | `file`, `many: true`, `max: '32MiB'`, `accept: ['application/pdf', 'image/png', 'image/jpeg', 'text/csv']` | Yes      | —          | Supporting statements, contract notes, confirmations                            |
| `sources`            | `object[]`, `key: 'url'`: `{ label: text, url: text }`                                                     | Yes      | —          | Custom URLs fetched every run via `readPage()`                                  |
| `research_direction` | `text`                                                                                                     | Yes      | —          | Thesis, catalysts, risks, or peers passed into LLM prompt                       |

#### Agent-Calculated Fields (19)

| Field              | Kind & Parameters                                                                  | Optional                                                        | Notes                                                                      |
| ------------------ | ---------------------------------------------------------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `quote_basis`      | optional object                                                                    | Quote source, currency, base currency and optional observed_at. |
| `live_price`       | `decimal`, `scale: 4`                                                              | Yes                                                             | Latest major-unit market price (minor currencies divided by 100)           |
| `live_value_base`  | `decimal`, `scale: 2`                                                              | Yes                                                             | Live valuation in base currency (including accrued interest)               |
| `live_change_pct`  | `decimal`, `scale: 2`                                                              | Yes                                                             | 1-day percentage move vs `previousClose` / prior close                     |
| `price_updated_at` | `instant`                                                                          | Yes                                                             | Timestamp of last live price update (`ctx.now`)                            |
| `volume_ratio`     | `decimal`, `scale: 2`                                                              | Yes                                                             | Last complete session volume ÷ prior 20-session mean                       |
| `movement`         | `enum` (`surge`, `active`, `normal`, `quiet`)                                      | Yes                                                             | Volume tier from `movementOf(volume_ratio)`                                |
| `change_1w_pct`    | `decimal`, `scale: 2`                                                              | Yes                                                             | Return vs 5 sessions prior (`closes.at(-6)`)                               |
| `change_1m_pct`    | `decimal`, `scale: 2`                                                              | Yes                                                             | Return vs 21 sessions prior (`closes.at(-22)`)                             |
| `change_1y_pct`    | `decimal`, `scale: 2`                                                              | Yes                                                             | Return vs earliest bar (`closes[0]`, requires >= 200 closes)               |
| `trend`            | `enum` (`up`, `sideways`, `down`)                                                  | Yes                                                             | Price & SMA50 vs SMA200 (requires >= 200 closes)                           |
| `money_flow`       | `decimal`, `scale: 2`                                                              | Yes                                                             | 20-session Chaikin Money Flow (`-1` to `1`, requires >= 10 valid bars)     |
| `pressure`         | `enum` (`buying`, `balanced`, `selling`)                                           | Yes                                                             | `> 0.05` buying, `< -0.05` selling, else balanced                          |
| `rsi`              | `decimal`, `scale: 2`                                                              | Yes                                                             | 14-session Wilder RSI (`0` to `100`)                                       |
| `from_high_pct`    | `decimal`, `scale: 2`                                                              | Yes                                                             | Percentage distance from 252-bar high (requires >= 200 closes)             |
| `volatility_pct`   | `decimal`, `scale: 2`                                                              | Yes                                                             | Annualised sample std dev of up to 63 daily log returns                    |
| `pnl_history`      | `object[]`, `key: 'date'`: `{ date: date, pnl: decimal(2), pnl_pct?: decimal(2) }` | Yes                                                             | Rolling 90-day (`PNL_DAYS = 90`) base-currency P&L history                 |
| `research_summary` | `text`, `format: 'markdown'`                                                       | Yes                                                             | Latest cited position analysis (`What happened`, `Why it matters`, `Call`) |
| `research_at`      | `instant`                                                                          | Yes                                                             | Timestamp of last news/source read (`ctx.now`)                             |
| `insights`         | `object[]`, `key: 'url'`: `{ headline: text, source_name?: text, url: text }`      | Yes                                                             | Top 6 read headlines/pages (`headline` clipped to 300 chars)               |

---

### 2.2 `report` (`src/data/model/report/`)

- **`+model.ts`** (`icon: 'lucide:newspaper'`, `record_label`: `'Portfolio report · ' + string(record.for_date)`)
  - **Constraint:** `one_per_day` — `UNIQUE (for_date)` (`errors.report_exists`).
  - **Index:** `find` — full-text search on `['headline', 'summary', 'market_view']`.
  - **Output:** `default: 'all'`.
  - **Verbs:** `create` (all 18 fields), `update` (all 18 fields), `delete`.
  - **Fields (18):** `for_date`, `base_currency`, `headline`, `summary`, `markets?`, `market_view?`, `net_assets`, `invested`, `cash`, `liabilities`, `unrealised_pl?`, `day_change?`, `allocation?`, `exposure?`, `fx_used?`, `positions?`, `sources?`, `warnings?` (`object[]` of `{ category: 'fx' | 'quote' | 'benchmark' | 'research' | 'model' | 'delivery', subject, message }`).
- **`+representation.svelte`** — Locked `RecordShell` rendering the run's warnings with **Run report** (owners only), **Download PDF** (`report_pdf`, its run shown beside it), headline, summary, 3 charts (30-report trend, allocation, P&L), Markdown tables (currencies + FX, markets, positions), and per-position cited sections. Dual-used for interactive display and PDF print (`?record=report/<id>&print`).

---

### 2.3 `portfolio_settings` (`src/data/model/portfolio_settings/`)

- **`+model.ts`** (`icon: 'lucide:settings'`, `record_label`: `'Portfolio settings'`)
  - **Fields (4):** `base_currency` (`currency`), `benchmarks?` (`object[]`, `key: 'symbol'`), `report_focus?` (`text`), `report_channel?` (`ref -> sys_integration`, `on_delete: 'set_null'`).
  - **Outputs:** `default: 'all'`, `currency: { fields: ['base_currency'] }` (viewer-safe).
  - **Verbs:** `create` (`fields: 'all'`), `update` (`fields: 'all'`), `delete`.
- **`+representation.svelte`** — One-Save `RecordForm` with **Book and daily report** (`base_currency`, `benchmarks`, `report_focus`) and **Delivery channel** (`report_channel` among the chat accounts an envoy is deployed on, with where the next report goes).

---

### 2.4 `report_subscription` (`src/data/model/report_subscription/+model.ts`)

- **Icon:** `lucide:bell`, `record_label`: `record.user.name`.
- **Constraint:** `one_per_user` — `UNIQUE (user)` (`errors.already_subscribed`).
- **Output:** `default: { fields: 'all', user: { fields: ['name'] } }`.
- **Verbs:** `create` (`user`, default `{ var: 'actor.id' }`), `delete` (no `update`).

---

## 3. Shared Domain Libraries & UI Components (`src/lib/portfolio/`)

| File         | Exports & Purpose                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `book.ts`    | `Statement`, `RateOf`, `BookLine`, `Metrics`, `lineValue`, `costInBase`, `isPosition`, `computeMetrics` (exact `BigDecimal`, `half-from-zero`).                                                                                 |
| `market.ts`  | `RATES_URL`, `QUOTE_URL`, `NEWS_URL`, `QUOTE_SOURCE`, `RATES_SOURCE`, `sourceOf`, `numbered`, `cite`, `unlinked`, `parseRates`, `quoteSymbol`, `signalsOf`, `parseQuote`, `movementOf`, `parseHeadlines`, `readPage`, `search`. |
| `channel.ts` | `isConnected(status)` — Schema-decoded check on `sys_integration.status.state === 'connected'`.                                                                                                                                 |

---

## 4. Automations (`src/automation/`)

### `portfolio_agent`

| Property                 | Value                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identifier               | `portfolio_agent`                                                                                                                                            |
| Triggers                 | `on: [{ cron: '0 8 * * *' }]` (in workspace `tz`), plus manual `ctx.run('portfolio_agent', { send? })`                                                       |
| Input schema             | `{ send: { kind: 'bool', optional: true, default: true } }`                                                                                                  |
| Policies                 | `['portfolio_automation']`                                                                                                                                   |
| Internal constants       | `PNL_DAYS = 90`, `RESEARCHED = 6`, `LINES = 200`, `SUBSCRIBERS = 1000`, `READS = 4`, `DEFAULT_CURRENCY = 'USD'`                                              |
| Refusal error keys       | `errors.settings_ambiguous`, `errors.book_too_large`, `errors.too_many_subscribers`, `errors.holdings_not_updated`, `errors.report_not_filed`                |
| Notification `once` keys | `report-sent-${ctx.today}` (subscribers + PDF), `report-${ctx.today}` (investors summary), `movement-${line.id}-${ctx.today}` (investors volume surge alert) |

### `report_pdf`

| Property     | Value                                                                                           |
| ------------ | ----------------------------------------------------------------------------------------------- |
| Trigger      | `ctx.run('report_pdf', { report })` (**Download PDF**); `portfolio_manage` and `portfolio_read` |
| Input schema | `{ report: { kind: 'rows', of: 'report' } }`                                                    |
| Output       | `files`: each report printed by `ctx.convert.record`, as the subscribers' copy is               |
| Policies     | `['portfolio_automation']`                                                                      |

---

## 5. Applications & Pages (2 Apps, 4 Pages)

Each page declares in its `+app.ts` the controls a Norbius walkthrough may point at (`landmarks`).

### `portfolio` (`src/app/portfolio/`)

- **App ID:** `portfolio` (`lucide:briefcase`, banner `app-media/portfolio-banner.svg`), accessible to `portfolio_manage` and `portfolio_read`.

| File                     | Key Queries & UI Elements                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `+dashboard.page.svelte` | Latest `report`, 90-report trend, and the ids of the `holding` rows the report's positions name. Header **Open report** + **Run report** (owners, with live `RunStatus` and a count of the last run's warnings), KPI cards, 3 charts (P&L from the report's positions), and **Positions and calls** table whose rows open their holding. |
| `+holdings.page.svelte`  | Reads `portfolio_settings` via viewer-safe `currency` output; `<Table of="holding">` (`value_base` desc, 12 columns). Actions menu: `holding.statement` Import, Template and Export, and **Run report** (owners).                                                                                                                        |
| `+reports.page.svelte`   | User's own `report_subscription` + `<Table of="report">` (`for_date` desc, `new: false`). Header self-service **Subscribe / Unsubscribe** toggle; **Run report** in the actions menu (owners).                                                                                                                                           |

### `configuration` (`src/app/configuration/`)

- **App ID:** `configuration` (`lucide:sliders-horizontal`), gated exclusively to `portfolio_manage`.

| File                    | Key Queries & UI Elements                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `+settings.page.svelte` | Two tabs: **Book and report** (`RecordShell` over singleton `portfolio_settings`) and **Subscribers** (`<Table of="report_subscription">`). |

---

## 6. Access Control (`src/access_control/`)

### Teams (`seed/public/sys_team.json`)

| Team Id             | Name                | Policies               |
| ------------------- | ------------------- | ---------------------- |
| `investors`         | `Portfolio owners`  | `['portfolio_manage']` |
| `portfolio_viewers` | `Portfolio viewers` | `['portfolio_read']`   |

### Policies (`src/access_control/policy/`)

| Policy File                       | Capabilities                                                                             | Grants                                                                                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `+portfolio_manage.policy.ts`     | `apps: ['portfolio', 'configuration']`, `automations: ['portfolio_agent', 'report_pdf']` | `holding` (CRUD), `report` (R/D only), `portfolio_settings` (CRUD + `default` & `currency` outputs), `report_subscription` (R/C/D), `sys_integration` (R), `sys_envoy` (R), `sys_envoy_channel` (R), `sys_user` (R) |
| `+portfolio_read.policy.ts`       | `apps: ['portfolio']`, `automations: ['report_pdf']`                                     | `holding` (R), `report` (R), `portfolio_settings` (`currency` output only), `report_subscription` (self-only R/C/D refusing `errors.own_subscription`)                                                              |
| `+portfolio_automation.policy.ts` | None (system identity)                                                                   | `holding` (R/U), `report` (R/C/U), `portfolio_settings` (R), `report_subscription` (R), `sys_integration` (R), `sys_envoy` (R), `sys_envoy_channel` (R)                                                             |

---

## 7. Agent Briefs, Localisation, Seeds, Tests & Migrations

| Area               | Files                                                                                                                    | Notes                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Agent instructions | `src/agent/+agent.md`, `src/agent/AGENTS.md`                                                                             | Norbius domain rules & writing style; coding-agent source map & invariants                                           |
| Localisation       | `src/i18n/+messages.ts`, `src/i18n/+zh.messages.ts`                                                                      | Complete English and Simplified Chinese UI, warning categories, holding representation, settings, and error catalogs |
| Seeds              | `seed/+seeder.ts`, `seed/public/sys_team.json`, `seed/test/holding.json`                                                 | Optional external demo seeder (`tree: 'portfolio-manager'`); two starting teams; 4-line synthetic test fixture       |
| Tests              | `tests/market.test.ts`, `tests/research.test.ts`, `tests/portfolio.test.ts`                                              | Unit, Effect browser/fallback, and PGlite `TestWorkspace` integration tests                                          |
| Migrations         | `migrations/0001_initial.sql` – `0006_schema.sql`, `snapshot.json`, `migrations.lock.json`, `physical.json`              | Full compiled SQL migration chain and lock metadata                                                                  |
| Static assets      | `assets/app-media/portfolio-banner.svg`, `docs/screenshots/application.webp`, `docs/screenshots/workspace-overview.webp` | App card banner and verified workspace/application screenshots                                                       |
