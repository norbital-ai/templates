# Portfolio Manager

![Portfolio Manager application](docs/screenshots/application.webp)

Portfolio Manager is an investment book with a daily research report, built for family offices, treasury committees and private finance teams. Every security, cash account and credit facility sits in one multi-currency book.

Each morning, or whenever an owner clicks **Run report**, a research agent revalues the book at current quotes and exchange rates, measures how each listed security is trading, reads the news on the market and the positions, and files one report for the day. Every paragraph of commentary links its source; a section without one is left out. Subscribers receive the report as a PDF in the app and on their connected chat channel.

[![Watch the Portfolio Manager demo](https://img.youtube.com/vi/E7g99wjaX3c/maxresdefault.jpg)](https://www.youtube.com/watch?v=E7g99wjaX3c)

## Expected Business Impact

- **No spreadsheet reconciliation:** One book holds equities, funds, bonds, structured products, metals, cash and credit facilities. Statements import in bulk from CSV or XLSX, and cost, market value, base value and unrealised P&L are worked out on save.
- **Shorter mornings:** The 08:00 report gives the totals, benchmark moves and a call on each position in a one-minute read.
- **Research you can check:** Every commentary paragraph cites what the agent read, nobody can edit a filed report, and owners see what a run could not fetch, read or deliver.
- **Early warning of unusual trading:** Each listed security shows its returns, trend, buying or selling pressure, momentum, volatility and volume. Owners are notified when volume reaches twice its 20-session average.
- **No manual forwarding:** Owners and viewers subscribe themselves and receive the same PDF in the app or on WhatsApp, Telegram, Slack or Discord.

## Roles & Access

- **Portfolio owners** (`portfolio_manage`) use both apps. They maintain holdings by hand or by statement import, attach documents, say what to research, set the base currency, benchmarks and delivery channel, manage subscribers, run the report and delete reports. They cannot edit a filed report.
- **Portfolio viewers** (`portfolio_read`) use the **Portfolio** app to read the book and the reports, download a report as a PDF, and subscribe or unsubscribe themselves. They cannot change holdings, run the report, or see the settings or other subscribers.
- **The daily research agent** (`portfolio_automation`) reads the book, settings and subscribers, updates the prices, signals and research on each line, and files the report. It cannot add or delete holdings or change settings.

## Apps & Functionality

### Portfolio

| Page          | What you do there                                                                                                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Dashboard** | Read the latest report at a glance: net assets and the change since the last report, invested, cash, owed and unrealised P&L, the trend over 90 reports, allocation and currency shares, P&L by position, and **Positions and calls**, whose rows open their holding. Owners run the report here and follow its progress.                              |
| **Holdings**  | Keep the book: every line with its statement value, live value, day and month change, trend, pressure and volume. Owners import a statement (CSV or XLSX, with a template), export the book and run the report. A holding shows **Position**, **Valuation** and **What to research**, then what the agent found under **Market now** and **Research**. |
| **Reports**   | Open any past report, subscribe or unsubscribe.                                                                                                                                                                                                                                                                                                        |
| **A report**  | Read or download one day's report: the lead, the contents, charts of net assets, allocation and P&L, the currency, market and position tables, and a cited section per position (_What happened_, _Why it matters for the book_, _Call_). The PDF is this same view. Only owners see the run's warnings, and the PDF leaves them out.                  |

### Configuration (owners only)

| Page         | What you do there                                                                                                                                                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settings** | **Book and report** sets the base currency (USD by default), the benchmarks (such as `^GSPC` or `^STI`), the standing report focus and the delivery channel, and says where the next report will go. **Subscribers** manages who receives it. |

### Norbius Assistant

Norbius answers questions about the book and the reports from recorded figures and cited sources. It can set what to research on a line (`research_direction`) or across the book (`report_focus`) and then run a fresh report.

## Automations & Connections

- **Daily report (`portfolio_agent`):** Runs at 08:00 in the workspace time zone, or on demand. A run with `send: false` files the report without sending it to subscribers. A rate, quote, page, AI answer or channel that fails is recorded on the report for its owners.
- **Prices and rates:** Come from free public feeds that need no key, including quotes in pence and metals priced in another currency. Each quote shows its feed, currency and market time, and a quote older than the statement never replaces it. A line with no quote keeps its statement value plus accrued interest, revalued at the day's exchange rate.
- **Statement import (`holding.statement`):** Matches each row to a line by ticker, ISIN or name, in the same currency. An empty cell keeps the current value. The import refuses a loan with a positive value and a foreign line whose rate is unknown.
- **Research:** Searches the web for the market and the six largest positions, reads a news feed for the rest, and reads any pages saved on a holding.
- **Delivery:** Sends the PDF to each subscriber's app inbox and through the chosen chat channel (WhatsApp, Telegram, Slack or Discord). With none chosen, it uses the only connected channel; with several connected, it stays in the app until an owner chooses one.
- **PDF download (`report_pdf`):** Gives owners and viewers the same document subscribers receive.

## Scope & Boundaries

The workspace does not:

- **Trade.** It records holdings and gives cited calls. It places no orders and moves no cash.
- **Connect to a custodian bank.** Quantities, costs, accrued interest and unquoted values come from statements you enter or import.
- **Give regulated advice.** The calls support a person's decision. Approval and suitability stay with the family office or its licensed advisers.
- **Keep statutory books.** Tax lots, ledger entries, regulatory filings and intraday trading analysis are out of scope.

## Documentation

- [Technical documentation](docs/README.md): set up, run and test the template.
- [Architecture](docs/architecture.md): the records, valuation, daily run, access rules and where the code is.
