# Portfolio Manager

![Portfolio Manager application](docs/screenshots/application.webp)

Portfolio Manager is a multi-currency investment book with a daily cited research report for family offices, treasury committees, and private finance teams. Securities, cash accounts, and credit facilities live in one book.

Each morning at 08:00 in the workspace time zone, or when an owner clicks **Run report**, the daily agent revalues the book at current quotes and exchange rates, calculates trading signals, researches market and position news, and files one report for the day. Every commentary paragraph links its own sources; uncited sections are left out. Subscribers receive the rendered report PDF in their app inbox and on the configured chat channel.

[![Watch the Portfolio Manager demo](https://img.youtube.com/vi/E7g99wjaX3c/maxresdefault.jpg)](https://www.youtube.com/watch?v=E7g99wjaX3c)

## What it does

- **One book without spreadsheet reconciliation.** Equities, funds, bonds, structured products, metals, cash, and credit facilities live in `holding`. CSV and XLSX statements import in bulk, deriving cost, market value, base value, and unrealised P&L on save.
- **Accurate base-currency switching.** Each holding records its statement base currency. Switching the book's base currency revalues both holdings and cost basis in the new currency using live FX rates rather than mixing currencies.
- **Verifiable daily research.** Every commentary paragraph cites only its own holding's sources, a Sources footer lists every citation, past reports are locked server-side, and owners see structured run warnings for any feed or delivery failure.
- **Early warning of unusual volume.** Listed holdings track returns, trend, money flow pressure, momentum, volatility, and volume ratio. Owners receive an alert when volume reaches twice the 20-session average.
- **Automatic PDF delivery.** Owners and viewers manage subscriptions without forwarding files. The report PDF delivers to the app inbox and to the chosen connected envoy channel on WhatsApp, Telegram, Slack, or Discord.

## Roles and access

- **Portfolio owners** (`portfolio_manage`) access both apps. They manage holdings and statement imports, configure the singleton settings row, manage subscribers, run `portfolio_agent`, download PDFs, and delete reports. They cannot directly overwrite agent-owned quote/research fields or edit filed reports.
- **Portfolio viewers** (`portfolio_read`) access the **Portfolio** app to read holdings and reports, download report PDFs, and subscribe or unsubscribe themselves. They read only the book's base currency from settings.
- **The daily agent** (`portfolio_automation`) reads holdings, settings, subscribers, and envoy bindings, updates only agent-owned quote/signal/research fields on holdings, and creates or updates today's report. Past reports are immutable server-side.

## Apps

### Portfolio

| Page            | Purpose                                                                                                                                                                                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**   | Review the latest report: net assets and day change, invested/cash/owed/unrealised P&L, 90-report trend, allocation and currency shares, P&L by position, and a searchable **Positions and calls** table linking directly to each holding. Owners run the report and track run status here. |
| **Holdings**    | Maintain every line with statement value, live value, day change, trend, movement, matrix totals, CSV/XLSX statement import/export, and per-holding valuation, research brief, signals, collapsible technical indicators, and cited research.                                               |
| **Reports**     | Browse daily reports with currency-formatted totals and plain-text headlines, subscribe or unsubscribe without layout shift, and open any report.                                                                                                                                           |
| **Report view** | Read or download one day's report: lead, contents, bounded charts, currency/market/position tables, cited per-position sections, and a Sources list. Download PDF opens run status in the header popover. Run warnings show to owners only and never appear in the PDF.                     |

### Configuration (owners only)

| Page         | Purpose                                                                                                                                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settings** | **Book and report** configures the singleton base currency, delivery channel, benchmarks, and report focus in one Save, showing live delivery status. **Subscribers** lists recipients with active channel handle readiness. |

### Norbius Assistant

Norbius answers book and report questions from recorded figures and cited sources, updates `research_direction` or `report_focus`, and starts fresh report runs.

## Automations and feeds

- **Daily report (`portfolio_agent`):** Runs serially (`concurrency: { max: 1 }`) at 08:00 in the workspace time zone or on demand. Setting `send: false` files the report without notifying subscribers. Subscribed owners receive one deduplicated report notice per day.
- **Quotes and exchange rates:** Read keyless public feeds, converting minor currency units (such as GBp) and cross-currency quotes, comparing quote dates against `price_date` in the workspace time zone.
- **Statement import (`holding.statement`):** Matches rows by ticker, ISIN, or instrument name per currency, preserves blank cells, validates loans and FX rates, and round-trips `risk_rating`.
- **Research:** Searches Bing, DuckDuckGo, and Mojeek via browser for the market and the six largest positions, reads Google News RSS for remaining lines, and reads stored `holding.sources` URLs.
- **Delivery:** Sends the PDF to in-app inboxes and to the selected connected envoy channel (or auto-selects when one connected envoy channel exists).
- **PDF download (`report_pdf`):** Renders the report record view to PDF with the same authority as subscriber delivery.

## Scope and boundaries

This workspace does not place trades, connect to custodian banks, provide regulated investment advice, or maintain statutory tax-lot or general-ledger books.

## Documentation

- [Technical documentation](docs/README.md)
- [Architecture](docs/architecture.md)
