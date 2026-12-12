# Portfolio Manager — System Architecture & Inner Mechanisms

This document details the two-app runtime architecture, data ownership, auto-derived holding
valuation, market valuation and signal engines, daily agent orchestration, run
warnings, citation verification gate, dual screen/PDF rendering path, and access-control
enforcement implemented in `templates/portfolio-manager/src/`.

---

## 1. System Topology & Runtime Architecture

Portfolio Manager is a two-app, four-model, two-automation Fuselage workspace (`src/+workspace.ts`)
with one bulk statement file sync (`holding.statement`). It declares no custom fields and no custom
integration definitions: external market data is read over keyless public HTTP and headless browser
facilities, and outbound chat delivery reuses Fuselage's built-in Envoy-deployed channel accounts
(`whatsapp`, `telegram`, `slack`, `discord`).

```text
+--------------------------------------------------------------------------------------------+
|                                PRESENTATION & AGENT SURFACES                               |
|                                                                                            |
|  +----------------------------------+  +-------------------------------+  +--------------+ |
|  | App: portfolio (daily ops)       |  | App: configuration            |  | Norbius      | |
|  | (portfolio_manage + read)        |  | (portfolio_manage ONLY)       |  | +agent.md    | |
|  |  - dashboard (KPIs, 90d trend,   |  |  - settings (2 tabs):         |  | - Q&A on book| |
|  |      charts, positions that open |  |    * Book and report (base    |  | - Edits focus| |
|  |      their holding, Run report)  |  |      ccy, benchmarks, focus,  |  | - Runs agent | |
|  |  - holdings (book + CSV/XLSX     |  |      delivery channel)        |  +------+-------+ |
|  |      statement import + Run)     |  |    * Subscribers              |         |         |
|  |  - reports (archive + self-sub + |  |      (report_subscription)    |         |         |
|  |      Run report)                 |  +---------------+---------------+         |         |
|  +----------------+-----------------+                  |                         |         |
|                   |                                    |                         |         |
|  +----------------v------------------------------------+---------------------+   |         |
|  | Record Representations                                                    |   |         |
|  |  - holding/+representation.svelte (figures entered vs calculated)         |   |         |
|  |  - portfolio_settings/+representation.svelte (unified 1-Save settings)    |   |         |
|  |  - report/+representation.svelte (locked view, owners' warnings, PDF)     |   |         |
|  +----------------+----------------------------------------------------------+   |         |
+-------------------|--------------------------------------------------------------|---------+
                    | PageFuselage ctx.query / ctx.act / ctx.run / ctx.sync_control|
                    v                                                              v
+--------------------------------------------------------------------------------------------+
|                                   FUSELAGE HOST & ENGINE LAYER                             |
|                                                                                            |
|  +------------------------+  +------------------------+  +------------------------------+  |
|  | Policy & Constraint    |  | Automation & Sync      |  | Host Facilities              |  |
|  | Guard                  |  | - portfolio_agent      |  |  - ctx.web.read (HTTP/RSS)   |  |
|  |  - portfolio_manage    |  |   cron: 0 8 * * * (tz) |  |  - ctx.browser (nav/eval)    |  |
|  |  - portfolio_read      |  |   manual: { send? }    |  |  - ctx.ai.sys_2.infer        |  |
|  |    (currency output)   |  | - report_pdf           |  |  - ctx.convert.record (PDF)  |  |
|  |  - portfolio_automation|  | - holding.statement    |  |  - ctx.notify (inbox + Envoy)|  |
|  |                        |  |   CSV/XLSX file sync   |  |                              |  |
|  +------------+-----------+  +-----------+------------+  +---------------+--------------+  |
|               |                          |                               |                 |
+---------------|--------------------------|-------------------------------|-----------------+
                v                          v                               v
+--------------------------------------------+   +-------------------------------------------+
|       TENANT DATABASE (PGlite / PG)        |   |        EXTERNAL SERVICES & CHANNELS       |
|                                            |   |                                           |
|  Domain Models (4):                        |   |  Keyless Market & News HTTP:              |
|   - holding             (book + signals)   |   |   - open.er-api.com (FX rates)            |
|   - report              (1/day + warnings) |   |   - query1.finance.yahoo.com (1y bars)    |
|   - portfolio_settings  (singleton config) |   |   - news.google.com/rss (7d news fallback)|
|   - report_subscription (1/user opt-in)    |   |                                           |
|                                            |   |  Browser Search & Reading:                |
|  System Tables Used:                       |   |   - Bing -> DuckDuckGo -> Mojeek cascade  |
|   - sys_user            (subscribers)      |   |   - Holding custom URLs (IR / filings)    |
|   - sys_envoy_channel   (report_channel)   |   |                                           |
|   - sys_envoy / sys_integration (channels) |   |  Outbound Delivery (configured channel):  |
|   - sys_file            (holding docs)     |   |   - In-app inbox (always)                 |
|   - sys_notification / sys_message         |   |   - Selected Envoy channel (WA/TG/Slack/  |
|                                            |   |     Discord) via portfolio_settings       |
+--------------------------------------------+   +-------------------------------------------+
```

### Key Runtime Configuration Anchors (`src/+workspace.ts`)

- **`tz: 'Asia/Singapore'`**: Single source of truth for the `0 8 * * *` cron firing time, `ctx.today`
  date on `report.for_date` and `holding.pnl_history[].date`, and the formatted `Data as of ...`
  timestamp in `report.market_view`.
- **`apps: ['portfolio', 'configuration']`**: Splits daily operations (`portfolio`, shared by owners
  and viewers) from setup and distribution (`configuration`, owners only).
- **`languages: ['en', 'zh']` & `locale: 'en-US'`**: Bilingual UI and error messages backed by
  `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`.
- **`convert: { to: ['pdf'] }`**: Enables `ctx.convert.record('report', id, { to: 'pdf', ... })` and
  the `report_pdf` download from `+representation.svelte`.

---

## 2. Data Model & Ownership ER Diagram

All four domain models are independent root models under `src/data/model/`. Rather than spawning
normalized child tables for snapshot arrays, historical time series, daily report breakdowns, and
run warnings are stored as typed, key-validated JSONB object arrays (`many: true`) enforced at the
PostgreSQL layer via `store_json_valid(...)` check constraints.

```text
+-----------------------------------------------------------------+
|                            holding                              |
|  PK: id (uuid)    record_label: record.instrument               |
|  UK* [holding_key]: (instrument, currency)  (import_key: true)  |
|  FTS index [find]: instrument, symbol, detail,                  |
|                    research_direction, research_summary         |
|  CHECK [loan_is_owed]: asset_class != 'loan' OR value_base <= 0 |
|  SYNC [statement]: CSV/XLSX bulk import & export                |
+-----------------------------------------------------------------+
| Statement & User-Authored Fields (20):                          |
|  - instrument (text)               - symbol (text?)             |
|  - isin (text?)                    - asset_class (enum[8])      |
|  - currency (ISO3)                 - quantity (dec:4, def 1)    |
|  - avg_cost (dec:4?)               - unit_price (dec:4?)        |
|  - fx_rate (dec:6?)                - cost_value (dec:2?) *      |
|  - market_value (dec:2, def 0) *   - value_base (dec:2) *       |
|  - unrealised_pl (dec:2?) *        - accrued_interest (dec:2?)  |
|  - risk_rating (int 1..5?)         - price_date (date?)         |
|  - detail (text?)                  - documents (file[] <=32MiB?)|
|  - sources (obj[] key:url?)        - research_direction (text?) |
|  (* auto-derived on create/update via valuation.ts)             |
+-----------------------------------------------------------------+
| Agent-Calculated Fields (19):                                   |
|  - live_price (dec:4?)             - live_value_base (dec:2?)   |
|  - live_change_pct (dec:2?)        - price_updated_at (inst?)   |
|  - volume_ratio (dec:2?)           - movement (enum[4]?)        |
|  - change_1w_pct / 1m / 1y (dec:2?)- trend (up|sideways|down?)  |
|  - money_flow (dec:2?)             - pressure (buy|bal|sell?)   |
|  - rsi (dec:2?)                    - from_high_pct (dec:2?)     |
|  - volatility_pct (dec:2?)         - pnl_history (obj[] key:dt) |
|  - research_summary (markdown?)    - research_at (instant?)     |
|  - insights (obj[] key:url?)                                    |
+-----------------------------------------------------------------+

+-------------------------------------------+   +---------------------------------------------+
|            portfolio_settings             |   |                   report                    |
|  PK: id (uuid)                            |   |  PK: id (uuid)                              |
|  Outputs:                                 |   |  UNIQUE [one_per_day]: (for_date)           |
|    - default: all                         |   |  FTS [find]: headline, summary, market_view |
|    - currency: ['base_currency'] (viewer) |   |  record_label: 'Portfolio report' + date    |
|  Runtime singleton guard:                 |   +---------------------------------------------+
|    refuses if rows.length > 1             |   |  - for_date (date)  - base_currency (ISO3)  |
+-------------------------------------------+   |  - headline (md)    - summary (md)          |
|  - base_currency (ISO3; def USD if empty) |   |  - market_view (md?)                        |
|  - benchmarks (obj[] key:symbol?):        |   |  - net_assets, invested, cash, liabilities, |
|      { name?: text, symbol: text }        |   |    unrealised_pl?, day_change? (all dec:2)  |
|  - report_focus (text?)                   |   |  - markets[]     (key: instrument)          |
|  - report_channel (ref -> sys_integration?|   |  - allocation[]  (key: label)               |
|      on_delete: set_null)                 |   |  - exposure[]    (key: currency)            |
+-------------------------------------------+   |  - fx_used[]     (key: pair, scale 6)       |
|            report_subscription            |   |  - positions[]   (key: instrument)          |
|  PK: id (uuid)                            |   |  - sources[]     (key: url)                 |
|  UNIQUE [one_per_user]: (user)            |   |  - warnings[]    ({ category, subject,      |
|  record_label: record.user.name           |   |                     message })              |
+-------------------------------------------+   +---------------------------------------------+
|  - user (ref -> sys_user, def actor.id)   |
|    FK ON DELETE RESTRICT                  |
+---------------------+---------------------+
                      | N:1 (unique 1:1)
                      v
+-------------------------------------------+   +---------------------------------------------+
|             sys_user (system)             |   |  sys_envoy / sys_envoy_channel / sys_int.   |
|  - id, name, email, phone, team           |   |  - Active sys_envoy joined through          |
|  - whatsapp / telegram / slack / discord  |   |    sys_envoy_channel to workspace (owner=N) |
|    handles used by ctx.notify delivery    |   |    chat sys_integration; selected via       |
|                                           |   |    portfolio_settings.report_channel        |
+-------------------------------------------+   +---------------------------------------------+
```

### Auto-Derived Holding Valuation (`src/data/model/holding/valuation.ts`)

Both `holding` transforms (`create` with `filled: { fields: ['value_base'] }`) call `withTotals` with
`portfolio_settings.base_currency` (default `'USD'`). A write that touches no figure (the daily agent's) reads
nothing, and a total the write sends stands:

- **`cost_value`** = `round2(quantity * avg_cost)` when `avg_cost` is present and `cost_value` was not explicitly overridden.
- **`market_value`** = `round2(quantity * unit_price)` when `unit_price` is present and `market_value` was not overridden; on a new line with only a base value, that value at the line's rate.
- **`value_base`** = `round2(market_value * effectiveFx)` where `effectiveFx` is `fx_rate`, else `1` if same currency as `base_currency`, else the prior implicit ratio `before.value_base / before.market_value`. A line that needs a rate and has none is refused (`errors.holding_rate`), never valued one to one.
- **`unrealised_pl`** = `round2(market_value - cost_value)` for positions (`asset_class` not in `{'cash', 'loan'}`) when `cost_value` is non-null and not explicitly overridden.

### Bulk Statement Sync (`src/data/model/holding/+statement.sync.ts`)

- `sync('holding', 'statement')` (`with: 'file'`, `parser: ['xlsx', 'csv']`) supports both **import** (with template download) and **export** (sorted by `value_base desc`).
- On import, matches each row against existing holdings by `(symbol, currency)` first, then `(isin, currency)`, falling back to `(instrument, currency)` so ticker/ISIN matches rewrite onto the canonical `instrument` and upsert cleanly through `holding_key`.
- An empty cell leaves what the line holds (its asset class included).
- Refuses blank instruments, duplicate holdings within the same uploaded file, positive `market_value`/`value_base` on `loan` lines, or a foreign line with no rate.

---

## 3. Valuation, FX Normalization & Portfolio Metrics Engine

Core valuation and aggregation live in two pure modules: `src/lib/portfolio/market.ts` (wire parsing
and normalization) and `src/lib/portfolio/book.ts` (exact `BigDecimal` arithmetic).

```text
  holding.symbol                                   open.er-api.com/v6/latest/{base}
        |                                                         |
        v                                                         v
+------------------------------+                     +-----------------------------+
| quoteSymbol(symbol)          |                     | parseRates(payload, base)   |
|  - "AAPL"     -> "AAPL"      |                     |  - Requires result="success"|
|  - "AAPL UW"  -> "AAPL"      |                     |  - Inverts every quoted > 0:|
|  - "700 HK"   -> "0700.HK"   |                     |      rate = 1 / quoted      |
|  - "D05 SP"   -> "D05.SI"    |                     |    (base per 1 foreign unit)|
|  - "VOD LN"   -> "VOD.L"     |                     |  - Forces rates[base] = 1   |
|  - unknown ex -> null (skip) |                     |  - Parse error -> empty Map |
+--------------+---------------+                     +--------------+--------------+
               |                                                    |
               v                                                    |
  Yahoo Finance v8 chart (range=1y, interval=1d)                    |
               |                                                    |
               v                                                    |
+----------------------------------------------------+              |
| parseQuote(payload)                                |              |
|  1. quoted = regularMarketPrice ?? closes.at(-1)   |              |
|  2. Compute signalsOf(quoted, bars) on RAW scale   |              |
|  3. Check MINOR currency map:                      |              |
|       GBp/GBX -> GBP, ZAc -> ZAR, ILA -> ILS       |              |
|     If minor: price = quoted / 100                 |              |
|     Else:     price = quoted                       |              |
|  4. currency = major ?? meta.currency (optional)   |              |
+----------------------+-----------------------------+              |
                       |                                            |
                       +---------------------+----------------------+
                                             |
                                             v
+--------------------------------------------------------------------------------------------+
|                 3-TIER VALUATION PRECEDENCE: lineValue(row, quote, rateOf)                 |
|                                                                                            |
|  Precompute:                                                                               |
|    statementRate = (market_value == 0) ? null : value_base / market_value                  |
|    own           = rateOf(row.currency) ?? statementRate                                   |
|    accrued       = (accrued_interest != null && own != null) ? accrued_interest * own : 0  |
|                                                                                            |
|  [Tier 1] Live quote answered AND rateOf(quote.currency ?? row.currency) is defined?       |
|           YES --> round2( quantity * quote.price * rateOf(quote.currency) + accrued )      |
|           NO  |                                                                            |
|               v                                                                            |
|  [Tier 2] Cached live_value_base != null AND price_updated_at != null                      |
|           AND (price_date == null OR price_updated_at[0..9] >= price_date)?                |
|           YES --> decimal(live_value_base)                                                 |
|           NO  |                                                                            |
|               v                                                                            |
|  [Tier 3] Statement snapshot fallback:                                                     |
|           own != null --> round2( market_value * own + accrued )                           |
|           own == null --> round2( value_base + accrued )                                   |
+---------------------------------------------+----------------------------------------------+
                                              |
                                              v
+--------------------------------------------------------------------------------------------+
|                   BOOK AGGREGATION: computeMetrics(rows) & costInBase(row)                 |
|                                                                                            |
|  Per position (asset_class not in {'cash', 'loan'}):                                       |
|    costInBase(row) = round2( (cost_value ?? 0) * (statementRate ?? 1) )                    |
|    unrealised_pl   = lineValue - costInBase(row)       [non-positions contribute 0]        |
|                                                                                            |
|  Buckets:                                                                                  |
|    loan  lines  --> liabilities += (-row.value)        [positive debt magnitude; excluded  |
|                                                         from allocation & FX exposure]     |
|    cash  lines  --> cash        += row.value           [allocation['cash'], exposure[ccy]] |
|    other lines  --> invested    += row.value           [allocation[class],  exposure[ccy]] |
|                                                                                            |
|  Totals (all BigDecimal rounded scale 2, half-from-zero):                                  |
|    total_assets  = cash + invested                                                         |
|    net_assets    = total_assets - liabilities                                              |
|    weight(part)  = (total_assets > 0) ? round2((part.value * 100) / total_assets) : 0      |
|    day_change    = net_assets - previous_report.net_assets   (null on first report)        |
+--------------------------------------------------------------------------------------------+
```

---

## 4. Technical Signals & Volume Activity Pipeline

When `parseQuote` decodes a Yahoo Finance 1-year daily chart payload (`range=1y&interval=1d`), it
derives nine technical signals in `signalsOf(quoted, bars)` plus `change_pct`, `volume_ratio`, and
`movementOf(volume_ratio)`. Missing or short histories return `null` per metric rather than synthetic
zeros.

- **Price & Returns:** `change_pct` vs `previousClose ?? closes[-2]`; `1W` vs `closes.at(-6)`; `1M` vs `closes.at(-22)`; `1Y` vs `closes[0]` (requires `>= 200` closes); `from_high_pct` vs `max(quoted, last 252 highs)`.
- **Trend, Momentum & Volatility:** `trend` (`up` if `price > sma200 && sma50 > sma200`, `down` if both below, else `sideways`, requires `>= 200` closes); 14-session Wilder `rsi` (`>= 15` closes); annualised `volatility_pct` (`std_sample` of up to 63 daily log returns `× sqrt(252) × 100`, requires `>= 20` returns).
- **Volume & Money Flow:** `volume_ratio` = last complete bar ÷ prior 20-session mean (`>= 2.0` `surge`, `>= 1.3` `active`, `<= 0.5` `quiet`, else `normal`); 20-session Chaikin `money_flow` (`> 0.05` `buying`, `< -0.05` `selling`, else `balanced`, requires `>= 10` valid bars).

---

## 5. `portfolio_agent` Execution Pipeline, Warnings & Citation Gate

`src/automation/+portfolio_agent.automation.ts` runs under `portfolio_automation`, triggered daily at
`0 8 * * *` (workspace `tz`) or manually via **Run report** (`input: { send?: boolean }`, default
`true`). Throughout all nine phases it collects structured partial-failure warnings (`{ category,
subject, message }` across `fx`, `quote`, `benchmark`, `research`, `model`, `delivery`) and persists
them on `report.warnings`: the **Dashboard** counts them and the report lists them with **Run report**, for
its owners only (a client's view and the PDF leave them out).

1. **Preflight & Context:** Loads up to 200 holdings (`errors.book_too_large` if more), singleton `portfolio_settings` (`errors.settings_ambiguous` if `> 1`), and up to 1,000 `report_subscription` rows (`errors.too_many_subscribers` if more). Reads `base_currency` (default `USD`), optional `report_focus`, and resolves `via[]` from `report_channel` or a sole connected Envoy chat channel.
2. **FX & Market Valuation:** Fetches `open.er-api.com/v6/latest/{base}` and Yahoo Finance v8 charts (4 concurrent reads); records `fx` / `quote` warnings on failures; computes book totals via `computeMetrics()`.
3. **Market & Position Research:** Browser search cascade (`Bing -> DuckDuckGo -> Mojeek`) for market news (`keep=3`) and the 6 largest positions (`keep=2`), Google News RSS fallback (4 concurrent reads) for remaining positions, plus every user-saved URL in `holding.sources` (`readPage`, clipped to 1,800 chars). Records `research` warnings on source failures.
4. **Per-Position Synthesis & Citation Gate:** Runs per-position `ctx.ai.sys_2.infer` for lines with read page text (injecting `research_direction` and book-wide `report_focus`), plus one shared batched call for headline/quote-only lines. Every `happened`, `matters`, and `reason` paragraph must pass `cite(text, sources)` (every non-empty paragraph must contain valid `[n]` references converted to `[publisher](url)`); uncited sections are dropped while quantitative metrics remain. Records `model` warnings on LLM failures.
5. **Batched Holding Persistence:** Updates live metrics, 90-day `pnl_history`, `research_at`, top 6 `insights`, and cited `research_summary`.
6. **Benchmarks & Provenance Line:** Fetches `settings.benchmarks` (recording `benchmark` warnings on failure) and builds `report.markets` and the provenance `dataLine`.
7. **Lead & Market View Synthesis:** Computes `day_change` against prior report, synthesises and citation-gates `lead` and `market`, with deterministic totals fallback.
8. **Idempotent Daily Report Upsert:** Updates today's report in place (`one_per_day`) or creates it, including `warnings`.
9. **PDF Render & Deduplicated Notifications:** Renders `portfolio-report-<today>.pdf` via `ctx.convert.record` (a failed render fails the run, so no one is sent a report without its PDF), notifies subscribers (`once: 'report-sent-<today>'`), notifies `portfolio_manage` holders (`once: 'report-<today>'`), and sends volume-surge alerts (`once: 'movement-<holding.id>-<today>'`).

---

## 6. Report Immutability, Record Representation & Dual Rendering Path

`report` has no state machine: every report is finalized on creation and locked in the UI via
`RecordShell lock`.

- **`portfolio_automation`**: `read`, `create`, `update` (same-day reruns).
- **`portfolio_manage`**: `read`, `delete` only (never create/edit).
- **`portfolio_read`**: `read` only.
- **`src/data/model/report/+representation.svelte`**: Shared by interactive reading and the one PDF (`ctx.convert.record` via `?record=report/<id>&print`): `portfolio_agent` sends it, and **Download PDF** runs `report_pdf`, which prints the same view under the same policy. Displays the run's warnings (owners only), bold cited lead, bullets, 3 charts (30-report trend, allocation, P&L), currency/FX table, markets table, full positions table, and cited per-position analyses.

---

## 7. Access Control, Teams, Policies & Viewer-Safe Currency Output

Access control uses two seeded teams (`seed/public/sys_team.json`) and three policies
(`src/access_control/policy/`):

| Resource / Action                                   | `portfolio_manage` (`investors`)                  | `portfolio_read` (`portfolio_viewers`)                                       | `portfolio_automation` (system) |
| --------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| App: `portfolio`                                    | Access (`dashboard`, `holdings`, `reports`)       | Access (`dashboard`, `holdings`, `reports`)                                  | —                               |
| App: `configuration`                                | Access (`settings`: Book and report, Subscribers) | —                                                                            | —                               |
| Automation: `portfolio_agent`                       | Manual invoke (**Run report**)                    | —                                                                            | Cron `0 8 * * *` + executes     |
| Automation: `report_pdf`                            | Manual invoke (**Download PDF**)                  | Manual invoke (**Download PDF**)                                             | Executes                        |
| `holding`                                           | R, C, U, D (incl. `statement` CSV/XLSX)           | R                                                                            | R, U                            |
| `report`                                            | R, D (no C/U)                                     | R                                                                            | R, C, U                         |
| `portfolio_settings`                                | R (`default` + `currency`), C, U, D               | R (`currency` output ONLY — `base_currency` only)                            | R                               |
| `report_subscription`                               | R, C, D                                           | R (self only), C (self verdict), D (self verdict: `errors.own_subscription`) | R                               |
| `sys_integration`, `sys_envoy`, `sys_envoy_channel` | R                                                 | —                                                                            | R                               |
| `sys_user`                                          | R                                                 | —                                                                            | —                               |

### Database-Level Guardrails

| Constraint / Guard     | Model / Location                   | Enforcement Rule                                       | Error Key                     |
| ---------------------- | ---------------------------------- | ------------------------------------------------------ | ----------------------------- |
| `holding_key`          | `holding` (DB UNIQUE + import_key) | Unique `(instrument, currency)`                        | `errors.duplicate_holding`    |
| `loan_is_owed`         | `holding` (DB CHECK)               | `asset_class <> 'loan' OR value_base <= 0`             | `errors.loan_is_owed`         |
| `one_per_day`          | `report` (DB UNIQUE)               | Unique `(for_date)`                                    | `errors.report_exists`        |
| `one_per_user`         | `report_subscription` (DB UNIQUE)  | Unique `(user)`                                        | `errors.already_subscribed`   |
| `own_subscription`     | `portfolio_read` policy verdict    | `actor.kind === 'member' && row.user === actor.id`     | `errors.own_subscription`     |
| `settings_ambiguous`   | `portfolio_agent` preflight        | `portfolio_settings.rows.length <= 1`                  | `errors.settings_ambiguous`   |
| `book_too_large`       | `portfolio_agent` preflight        | `holding.rows.length <= 200`                           | `errors.book_too_large`       |
| `too_many_subscribers` | `portfolio_agent` preflight        | `report_subscription.rows.length <= 1000`              | `errors.too_many_subscribers` |
| `report_not_filed`     | `portfolio_agent` post-upsert      | `answer.kind === 'committed' && written !== undefined` | `errors.report_not_filed`     |

### Quote provenance

New calculations store an optional `quote_basis` with the chart source, quote currency, base currency and provider observation time when supplied. A close and its timestamp share an index even with trailing gaps. The provider time takes precedence over the calculation date in the statement comparison. A cached value from a different known base is ineligible. Historical rows retain their original calculation time and carry no invented market timestamp.
