# Portfolio Manager — Architecture

How the workspace values a book, researches it and files one cited report a day. File paths are relative to the
template root; section 7 maps the files.

## 1. The problem and the shape

A family office holds securities, cash and loans in several currencies, and reads a monthly statement and the news to
know where it stands. This workspace keeps one book of lines, revalues it every morning at the day's quotes and
exchange rates, and writes one report whose every paragraph links its source.

```mermaid
flowchart LR
  statement[CSV or XLSX statement] -->|holding.statement| holding
  person[Portfolio owner] --> holding
  settings[portfolio_settings] --> agent
  holding --> agent[portfolio_agent<br/>08:00 daily or Run report]
  web[Exchange rates, quotes,<br/>search pages, news feed] --> agent
  agent -->|prices, signals, research| holding
  agent -->|one a day| report
  report -->|printed to PDF| delivery[In-app inbox and<br/>one chat channel]
  subscribers[report_subscription] --> delivery
```

- **Two apps.** `portfolio` (Dashboard, Holdings, Reports) is for owners and viewers; `configuration` (Settings) is for
  owners.
- **Two automations.** `portfolio_agent` prices, researches, files and sends; `report_pdf` prints a filed report for
  download.
- **No custom integration.** Market data comes from keyless public pages, and delivery uses a chat account that an envoy
  is deployed on.
- **One time zone.** `tz` in `src/+workspace.ts` (`Asia/Singapore`) sets the 08:00 run, the report's date and the date of
  each P&L entry.

## 2. Records

```mermaid
erDiagram
  sys_user ||--o| report_subscription : "subscribes"
  sys_integration |o--o| portfolio_settings : "report_channel"
  holding {
    text instrument "unique with currency"
    enum asset_class "equity, structured, fund, bond, metal, cash, loan, other"
    decimal value_base "in base; zero or less for a loan"
    object quote_basis "feed, currency, base, market time"
    object pnl_history "up to 90 dated entries"
  }
  report {
    date for_date "unique"
    markdown headline "cited lead"
    object positions "value, P and L, call, analysis"
    object sources
    object warnings
  }
  portfolio_settings {
    currency base_currency
    object benchmarks
    text report_focus
  }
```

- **`holding`** is one line of the book. Cash and loans are lines too. Its fields fall into two groups: what a person or a
  statement enters, and what the agent writes (`quote_basis` to `insights`).
- **`report`** is one day's report. It copies every figure it shows, so a past report does not change with the book.
- **`portfolio_settings`** is a single row. The agent refuses to run when there are two.
- **`report_subscription`** is one row per subscribed user.

### Totals worked out on save

`holding/valuation.ts` fills a line's totals on create and update. A total the write sends is kept.

| Total           | Worked out as                                                                                   |
| --------------- | ----------------------------------------------------------------------------------------------- |
| `cost_value`    | `quantity × avg_cost`                                                                           |
| `market_value`  | `quantity × unit_price`; a new line given only `value_base` takes that value at the line's rate |
| `value_base`    | `market_value × rate`                                                                           |
| `unrealised_pl` | `market_value − cost_value`; cash and loans have none                                           |

The rate is the line's `fx_rate`, else 1 for the base currency, else the rate the stored totals imply. A line that needs a
rate and has none is refused (`errors.holding_rate`).

### Statement import

`holding.statement` reads a CSV or XLSX sheet. A row updates the line with the same ticker, else the same ISIN, else the
same name, in the same currency; any other row is a new line. An empty cell keeps what the line holds. The import refuses a
blank name, the same line twice and a loan with a positive value. Export writes the book as the same sheet.

## 3. Valuing the book

`src/lib/portfolio/market.ts` reads the feeds; `src/lib/portfolio/book.ts` does the arithmetic in exact decimals.

- **Rates** come from `open.er-api.com`, inverted to base per unit.
- **Quotes** come from Yahoo Finance's one-year daily chart. `quoteSymbol` accepts plain and exchange-suffixed tickers
  (`AAPL`, `0700.HK`) and the Bloomberg suffixes for the US, Hong Kong, Singapore and London (`AAPL UW`, `700 HK`,
  `D05 SP`, `VOD LN`); any other suffix is not quoted. Prices in pence, South African cents and Israeli agorot are divided
  by 100.
- **A quote older than the statement is ignored.** Each quote carries its market time, or none when the feed does not
  say.

`lineValue` takes the first of these that applies, adding accrued interest to the first and third:

1. Quantity × today's quote × the rate of the quote's currency.
2. The last live value, when it is in the same base currency and no older than the statement.
3. The statement's market value at today's rate, or at the statement's own rate when no rate was read.

`computeMetrics` then adds the book up. Cash and invested lines make total assets; loans make liabilities; net assets are
the difference. Allocation and currency shares are measured against total assets and leave loans out. A position's P&L is
its value now less its cost at the statement's rate.

### Signals

`signalsOf` reads the year's bars. A signal whose history is too short is empty, never zero.

| Signal                      | Rule                                                                                                                         | Needs             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Week, month and year change | Against 5 sessions back, 21 sessions back, the year's first close                                                            | 200 closes (year) |
| Trend                       | `up`: price and 50-session average above the 200-session average; `down`: both below; else `sideways`                        | 200 closes        |
| From the high               | Distance from the highest of the last 252 sessions                                                                           | 200 closes        |
| Pressure                    | 20-session Chaikin money flow: above 0.05 `buying`, below −0.05 `selling`, else `balanced`                                   | 10 usable bars    |
| RSI                         | 14 sessions, Wilder                                                                                                          | 15 closes         |
| Volatility                  | Last 63 daily log returns, annualised                                                                                        | 20 returns        |
| Movement                    | Last complete session's volume against the 20 before it: from 2 `surge`, from 1.3 `active`, up to 0.5 `quiet`, else `normal` | Volume            |

## 4. The daily run

`src/automation/+portfolio_agent.automation.ts`, under the `portfolio_automation` policy:

1. **Read** the book (up to 200 lines), the settings and the subscribers (up to 1,000). Past either limit the run refuses,
   so no line or reader is left out silently. An empty book ends the run.
2. **Choose the channel**: the one named in the settings, if it is connected. With none named, the only connected chat
   account that has an active envoy. Otherwise the app inbox alone.
3. **Price** each line and add up the book.
4. **Research** in the browser: the market, then the six largest positions, each through Bing, then DuckDuckGo, then
   Mojeek. Other positions, and those with no result, read a Google News feed. Every position's saved `sources` are read too.
5. **Write** one section per position with something read or a quote: what happened, why it matters, the call. A position
   with page text gets its own model call; the rest share one.
6. **Cite.** `cite` turns each `[n]` into a link and drops a section when any paragraph cites nothing or names a source
   that does not exist. The position keeps its figures without a call.
7. **Save** prices, signals, research and the day's P&L on each line.
8. **File** the report with the benchmarks, totals, the change since the previous report, and the lead. An uncited lead is replaced by
   the totals. A second run that day rewrites the day's report.
9. **Send** the report, printed to PDF, to every subscriber; tell owners it is ready, and name each line with surging volume. The
   `once` keys stop a rerun from notifying twice.

**When something fails.** A missing rate, quote, benchmark, page, model answer or channel does not stop the run: it is
recorded in `report.warnings`. Owners see the warnings on the Dashboard and on the report; viewers and the PDF do not show
them. A failed PDF does stop the run, so nobody is sent a report without its document.

## 5. The report view

`src/data/model/report/+representation.svelte` is both the page and the PDF. It is locked for everyone, administrators
included. **Download PDF** runs `report_pdf`, which prints the same view with the same authority as the copy subscribers
receive.

## 6. Who may do what

| Record or action                                    | `portfolio_manage` (owners)  | `portfolio_read` (viewers)     | `portfolio_automation` (the agent) |
| --------------------------------------------------- | ---------------------------- | ------------------------------ | ---------------------------------- |
| Apps                                                | `portfolio`, `configuration` | `portfolio`                    | —                                  |
| Run report (`portfolio_agent`)                      | Yes                          | —                              | Runs as this policy                |
| Download PDF (`report_pdf`)                         | Yes                          | Yes                            | Runs as this policy                |
| `holding`                                           | Read, create, update, delete | Read                           | Read, update                       |
| `report`                                            | Read, delete                 | Read                           | Read, create, update               |
| `portfolio_settings`                                | Read, create, update, delete | Read `base_currency` only      | Read                               |
| `report_subscription`                               | Read, create, delete         | Read, create, delete their own | Read                               |
| `sys_integration`, `sys_envoy`, `sys_envoy_channel` | Read                         | —                              | Read                               |
| `sys_user`                                          | Read                         | —                              | —                                  |

The seed has two teams: **Portfolio owners** holds `portfolio_manage`, **Portfolio viewers** holds `portfolio_read`.

The database enforces the rules that hold for every writer: one line per instrument and currency, a loan's base value at
zero or below, one report per date, one subscription per user.

## 7. Where the code is

### Workspace

| File                     | Holds                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| `src/+workspace.ts`      | Time zone, locale, languages (`en`, `zh`), default currency, the two apps, PDF conversion   |
| `norbital.template.json` | Template name, description, counts and tags for the gallery                                 |
| `src/i18n/+messages.ts`  | English text; `+zh.messages.ts` is the Chinese                                              |
| `src/agent/+agent.md`    | The brief Norbius reads; [`AGENTS.md`](../src/agent/AGENTS.md) is the one for coding agents |

There are no custom fields and no custom integrations.

### Models (`src/data/model/`)

| Folder                 | Files                                                                                                                                                                                     |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `holding/`             | `+model.ts`; `valuation.ts` (totals worked out on save); `+statement.sync.ts` (CSV/XLSX import and export); `+representation.svelte` (a line: entered figures, then what the agent found) |
| `report/`              | `+model.ts`; `+representation.svelte` (the report page and its PDF)                                                                                                                       |
| `portfolio_settings/`  | `+model.ts`; `+representation.svelte` (book settings and delivery channel in one Save)                                                                                                    |
| `report_subscription/` | `+model.ts`                                                                                                                                                                               |

### Automations (`src/automation/`)

| File                             | Starts                                           | Does                                                 |
| -------------------------------- | ------------------------------------------------ | ---------------------------------------------------- |
| `+portfolio_agent.automation.ts` | Daily at 08:00 workspace time, or **Run report** | Prices, researches, files and sends the day's report |
| `+report_pdf.automation.ts`      | **Download PDF** on a report                     | Prints the report                                    |

`portfolio_agent` takes `send` (default `true`); `false` files the report without sending it to subscribers.

### Apps (`src/app/`)

| Page                                  | Shows                                                                                               |
| ------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `portfolio/+dashboard.page.svelte`    | The latest report's totals, 90-report trend, shares, P&L and calls; **Open report**, **Run report** |
| `portfolio/+holdings.page.svelte`     | The book; statement import, template and export; **Run report**                                     |
| `portfolio/+reports.page.svelte`      | Every report; **Subscribe** / **Unsubscribe**; **Run report**                                       |
| `configuration/+settings.page.svelte` | **Book and report** and **Subscribers** tabs                                                        |

Each app's `+app.ts` also names the controls a Norbius walkthrough may point at (`landmarks`).

### Shared code (`src/lib/portfolio/`)

| File         | Holds                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------ |
| `market.ts`  | Feed addresses, rate, quote and headline readers, signals, browser search, sources and citations |
| `book.ts`    | A line's value and cost in base, and the book's totals, allocation and exposure                  |
| `channel.ts` | Whether a chat account is connected                                                              |

### Access, seeds, tests and migrations

| Path                         | Holds                                                                                   |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| `src/access_control/policy/` | `portfolio_manage`, `portfolio_read`, `portfolio_automation`                            |
| `seed/public/sys_team.json`  | The two starting teams                                                                  |
| `seed/test/holding.json`     | The four-line book the tests load                                                       |
| `seed/+seeder.ts`            | Names the demo's external data; none of it is in this repository                        |
| `tests/market.test.ts`       | Feed readers, signals, citations, valuation                                             |
| `tests/research.test.ts`     | Browser search and its fallback                                                         |
| `tests/portfolio.test.ts`    | Access, totals, import, whole runs, warnings, PDF and delivery                          |
| `migrations/`                | SQL history with its generated `snapshot.json`, `migrations.lock.json`, `physical.json` |
