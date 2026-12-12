# Portfolio Manager

![Portfolio Manager application](docs/screenshots/application.webp)

Portfolio Manager is a unified investment book and daily research workspace built for family offices, treasury committees, and private finance teams. Instead of reconciling monthly bank statements across disconnected spreadsheets, chasing currency conversions by hand, and manually scanning financial news every morning, the workspace brings every asset, cash account, and credit facility into one structured book and publishes a cited morning briefing automatically.

Each morning—or whenever a portfolio owner clicks **Run report**—a built-in research agent revalues listed securities at current market quotes, translates multi-currency balances and unquoted holdings into the portfolio's base currency, measures trading momentum and volume activity, reviews relevant market and position news, and compiles a clean, immutable daily report. Every analytical claim links directly to its source, unverified claims are excluded, and the finished briefing is delivered as a formatted PDF to subscribed stakeholders in the app and over their connected messaging channel.

[![Watch the Portfolio Manager demo](https://img.youtube.com/vi/E7g99wjaX3c/maxresdefault.jpg)](https://www.youtube.com/watch?v=E7g99wjaX3c)

## Expected Business Impact

- **Eliminate daily spreadsheet reconciliation:** Consolidate equities, funds, bonds, structured products, precious metals, cash accounts, and credit facilities into one multi-currency book with bulk CSV/XLSX statement import and automatic valuation arithmetic: cost, market value, base value and unrealised P&L are worked out from quantity, unit cost, unit price and FX rate on save.
- **Cut morning preparation time:** Replace manual quote checks, foreign-exchange lookups, and headline scanning with an automated 08:00 briefing that summarises portfolio totals, benchmark moves, and position-level calls in a one-minute read.
- **Enforce research discipline and transparent run health:** Every commentary sentence in the daily briefing must cite a verified source, published daily reports are locked against manual edits, and owners see what a run could not fetch, read or deliver on the report itself.
- **Spot unusual market activity early:** Automatic trading signals highlight multi-period returns, trend direction, buying versus selling pressure, momentum, volatility, and sudden trading-volume surges (more than double the 20-session average) without requiring separate charting tools.
- **Keep stakeholders aligned without manual forwarding:** Principals and viewers can self-subscribe to receive the same formatted PDF briefing every morning inside the workspace or directly on WhatsApp, Telegram, Slack, or Discord.

## Roles & Access

The workspace separates daily operations from setup and distribution through two business roles plus a dedicated background research agent:

- **Portfolio Owners (`investors` / `portfolio_manage`):** Access both the **Portfolio** and **Configuration** apps. Manage the entire investment book—adding/updating holdings manually or via bulk CSV/XLSX statement import, attaching supporting documents, setting per-position `research_direction` and book-wide `report_focus`, configuring base currency, benchmarks, outbound delivery channel, and the subscriber roster, deleting obsolete reports, and triggering **Run report** on demand. Even portfolio owners cannot edit a published daily report, preserving snapshot integrity.
- **Portfolio Viewers (`portfolio_viewers` / `portfolio_read`):** Access the **Portfolio** app only (**Dashboard**, **Holdings**, **Reports**) on a read-only basis, with a narrow viewer-safe `currency` output on `portfolio_settings` so base-currency amounts format cleanly without exposing setup or delivery channels. Viewers cannot access **Configuration**, modify positions, view other subscribers, or trigger runs, but can download any report as a PDF and subscribe or unsubscribe themselves directly from **Reports**.
- **Daily Research Agent (`portfolio_automation`):** Operates in the background with scoped authority to read holdings, settings, subscribers, and active Envoy messaging accounts, update calculated market metrics and daily P&L history on each position, and publish the day's report. It cannot add or delete holdings or change workspace settings.

## Apps & Functionality

The workspace is organised into two applications — **Portfolio** for daily monitoring and book maintenance, and **Configuration** (restricted to Portfolio Owners) for setup and distribution — supported by the built-in **Norbius** assistant.

### Portfolio

| Page / Module               | Functionality                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**               | Executive view of the latest daily snapshot: net assets and change since the prior report, invested capital, cash, liabilities, and unrealised P&L; 90-report net-asset trend line; asset-class allocation and currency-exposure breakdowns (with exchange rates used); position-by-position P&L bar chart; **Positions and calls** table whose rows open their holding; and header **Open report** and, for owners, **Run report** with live run status.                                                                                                                                                                        |
| **Holdings**                | Complete multi-currency ledger covering equities, structured products, funds, bonds, metals, cash accounts, and credit facilities (enforced as zero or negative values). Displays statement values alongside live valuation, multi-period returns, trend, pressure, volume movement, and last-researched timestamp. The actions menu imports a statement over the book (CSV or XLSX, with a template), exports it and runs the report. Opening a holding shows its **Position**, **Valuation** (totals worked out on save) and **What to research**, then, for reading only, **Market now** (with a P&L chart) and **Research**. |
| **Reports**                 | Chronological archive of immutable daily reports showing report date, lead, net assets, daily change, and market view. Includes a one-click **Subscribe / Unsubscribe** button for every reader, and **Run report** in the actions menu for portfolio owners.                                                                                                                                                                                                                                                                                                                                                                    |
| **Daily Report View & PDF** | Client-ready read-only layout for any single day's report: PDF download, lead headline, executive bullets, net-asset trend chart, allocation and P&L charts, currency-exposure and exchange-rate table, benchmark and quoted-holdings market table, full positions summary, and cited per-position analyses (_What happened_, _Why it matters for the book_, _Call_). This layout is rendered to PDF for distribution; what the run could not do is shown above it to owners only, never in the PDF.                                                                                                                             |

### Configuration (Portfolio Owners Only)

| Page / Module | Functionality                                                                                                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settings**  | Two tabs: **Book and report** edits the settings in one Save — base currency (defaults to USD), market benchmarks (e.g., `^GSPC`, `^STI`), standing report focus, and the delivery channel with where tomorrow's report will go; **Subscribers** manages who receives it. |

### Norbius Assistant

Conversational assistant briefed on the workspace's investment rules: answers book and report questions using recorded figures and cited sources, refers to holdings by name or ticker, and can update per-line `research_direction` or book-wide `report_focus` before running a fresh report.

## Automations & Connections

- **Daily Valuation, Research & Briefing Run (`portfolio_agent`):** Runs automatically every morning at 08:00 (workspace time zone) and can be triggered on demand via **Run report**—including an optional `send: false` dry-run mode that refreshes the book and files the report without messaging subscribers. What it could not do (FX, quotes, benchmarks, research, AI, delivery) is kept on the report for its owners.
- **Automated Market & FX Revaluation:** Pulls free, keyless foreign-exchange rates and 1-year daily market price/volume histories for quoted securities and benchmarks (including minor-unit quotes such as `GBp` and cross-currency precious-metal quotes). Unquoted assets and deposits retain their latest statement snapshot plus accrued interest, revalued daily at current exchange rates.
- **Bulk Statement Import (`holding.statement`):** CSV/XLSX file sync that matches existing positions by ticker (`symbol`), `isin`, or `(instrument, currency)` and upserts them in bulk, leaving what an empty cell does not say, working out the totals, and refusing a positive loan or a foreign line whose rate is unknown.
- **Report Download (`report_pdf`):** **Download PDF** on any report hands an owner or viewer the same document its subscribers were sent, charts included.
- **Web Research & Source Verification:** Researches overall market developments and the largest portfolio positions via automated web browsing (with Google News RSS fallback) plus any investor-relations or filing URLs saved on individual holdings, guided by standing `report_focus` and line-level `research_direction`. Every generated paragraph is checked for inline source citations; any unsupported claim is discarded before publication.
- **PDF Distribution & Volume Alerts:** Renders the day's report to PDF and sends it to every subscriber's in-app inbox and through the selected Envoy chat channel (`portfolio_settings.report_channel` — WhatsApp, Telegram, Slack, or Discord; auto-selected only when a single connected Envoy channel exists, otherwise in-app only until chosen in **Configuration → Settings → Book and report**). Portfolio owners also receive a summary alert and dedicated notifications whenever any holding trades above twice its 20-session average volume.

## Scope & Boundaries

**Included out of the box:**

- Unified tracking of quoted and unquoted holdings, cash balances, accrued interest, and negative-value credit facilities in any reporting currency, with automatic valuation derivation and bulk CSV/XLSX statement import/export.
- Automated daily valuation, technical trading signals, 90-day per-position P&L tracking, cited research summaries, run warnings for owners, immutable daily reports, PDF generation, and multi-channel briefing delivery.
- Clear role separation between portfolio owners (**Portfolio** + **Configuration**) and read-only viewers (**Portfolio** with viewer-safe currency formatting and self-service report subscriptions).

**Outside the software boundary:**

- **Trade execution and brokerage routing:** The workspace records holdings and produces cited research calls, but does not place orders, connect to broker execution desks, or move cash.
- **Automated bank custody feeds:** Statement quantities, cost basis, accrued interest, and unquoted valuations are maintained from periodic bank statements (manually or via CSV/XLSX upload) rather than live custodian APIs.
- **Regulated investment advice and fiduciary sign-off:** AI-synthesised calls and summaries support human review and decision-making; investment approvals, suitability assessments, and fiduciary decisions remain the responsibility of the family office or licensed advisors.
- **Statutory accounting, tax, and real-time trading:** Realised tax-lot accounting, general-ledger entries, regulatory filings, and tick-by-tick intraday trading analytics sit outside this workspace.

## Documentation

- [Technical Documentation Index & Developer Quickstart](docs/README.md) — local setup, verification commands, workspace configuration, and migration/seed workflows.
- [System Architecture & Inner Mechanisms](docs/architecture.md) — deep technical walkthrough with ASCII diagrams covering runtime topology, data model ownership, auto-derived valuation and FX formulas, technical signal calculations, research and citation gating, run warnings, report rendering, and access control.
- [Source Reference](docs/source-reference.md) — complete inventory of models, fields, constraints, bulk statement sync, shared calculation modules, automation hooks, app pages, record representations, policies, teams, and localisation keys.

## Read the last quote

A holding separates its statement date, the reported market time and the time the report calculated its value. The quote details identify the feed and quote currency. A closing price uses the timestamp of its own bar. Older holdings may lack these details. Unknown market time is shown explicitly. A quote known to predate the statement cannot replace it. A saved quote value with a different base currency cannot be reused as the new base.
