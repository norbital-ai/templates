# Treasury — Architecture

How the workspace connects purchase orders, bank financing, currency hedges and the month-end. Paths are relative to the
template root. The [domain reference](reference.md) holds the terms, product list and formulas; section 10 maps the files.

## 1. The problem and the shape

A company that buys on credit from several banks has to answer, every day: how much room is left, what falls due, what each
bank really charges, and whether the bank's paper matches what was agreed. Buyers, accountants and the treasury team each
hold part of the answer. This workspace keeps it in one book.

```mermaid
flowchart LR
  po[Purchase order] -->|Earmark it| line[Financing line<br/>drawdown]
  form[Financing request] --> po
  line -->|Allocate| facility[Bank facility]
  advice[Bank advice PDF] -->|read, match,<br/>Treasury approves| line
  line --> month[Month-end]
  rates[Official exchange rates] --> month
  rates --> hedges[FX deals]
```

- **Four apps:** Treasury, Hedging, Purchasing and Configuration.
- **One set of calculations.** Pages, automations and exports call the same exact-decimal functions in `src/service/`, so a
  figure on screen is the figure in the closing.
- **Paginated server reports.** Overview, Costs, Month-end, financing detail and Hedging views call server-side `mode: 'call'` report automations (`reports` policy) that paginate through the book instead of shipping large tables to the browser. `month_end_lock` and `month_end_line.sheet` share the same paginated closing-book loader (`closingBook`) in `src/service/treasury/io.ts`.
- **Refusals appear where the work is.** Allocating, cancelling, closing a bill, earmarking and locking answer the form that
  started them. Recording an advice and settling run as jobs, and the line shows the run.

## 2. Records

```mermaid
erDiagram
  bank ||--o{ facility : lends
  bank ||--o{ letter_of_offer : signs
  bank ||--o{ watch_point : has
  facility ||--o{ sub_limit : "caps inside"
  facility ||--o{ facility_fee : "fee rules"
  facility |o--o{ drawdown : "is drawn by"
  business_partner |o--o{ drawdown : "is paid by"
  business_partner ||--o{ supplier_bank : "is accepted by"
  bank ||--o{ supplier_bank : accepts
  drawdown ||--o{ drawdown_charge : "actual charges"
  drawdown |o--o{ bank_document : "advised by"
  purchase_order ||--o{ po_line : orders
  purchase_order ||--o{ invoice : "invoiced by"
  invoice ||--o{ invoice_line : lists
  purchase_order ||--o{ po_document : files
  purchase_order ||--o{ po_financing : "financed through"
  drawdown ||--o{ po_financing : finances
  purchase_order |o--o{ facility_form : "requested by"
  facility_form ||--o{ facility_attachment : attaches
  month_end ||--o{ month_end_line : freezes
  bank |o--o{ fx_deal : "is party to"
  fx_deal ||--o{ fx_fixing : "fixes on"
  fx_deal |o--o{ fx_document : "evidenced by"
  fx_proposal |o--o{ fx_deal : "offers, as alternatives"
```

`fx_rate` stands alone: one rate per currency and day, as USD per unit.

Some records are easy to confuse:

- A **facility** is the agreed credit line. A **sub-limit** caps part of it and never adds credit. A **fee rule** estimates
  a charge until the actual one is recorded.
- A **drawdown** (shown as a financing line) is one obligation. A **financing request** (`facility_form`) is an application
  with its evidence; saving one allocates nothing.
- A **bank advice** (`bank_document`) is evidence. A line changes only when Treasury approves what the advice says.
- A **month-end** is a frozen copy, not a second ledger.

Two saves converge a neighbour record regardless of write order: `letter_of_offer` recomputes its facility's `review_date`
as the latest `next_review_date` across all letters on create, update and delete; `facility_form` sets or clears
**Pay by LC** (`lc_requested`) on its purchase order when LC requests are created, switched to T/T, or unlinked.

## 3. A financing line

```mermaid
stateDiagram-v2
  [*] --> earmarked
  earmarked --> applied
  earmarked --> active : advice recorded
  applied --> active : advice recorded
  active --> settled
  earmarked --> cancelled
  applied --> cancelled
  active --> cancelled
  unclear --> active
  unclear --> settled
  unclear --> cancelled
  settled --> [*]
  cancelled --> [*]
```

- **Earmark.** A planned payment. Finance and Treasury create one by hand or from a purchase order with **Earmark it**
  (`drawdown_earmark_po`), which supports full or partial PO coverage, sets `product: 'lc'` when `lc_requested` is true,
  and refuses an order that is cancelled, needs no financing, is already fully covered, has no supplier or amount, or has
  no exchange rate on or before today.
- **Allocate.** Treasury puts the earmark on an active facility, with the negotiated rate if there is one. Going past the
  headroom is allowed and shown as a warning.
- **Record the advice.** The line becomes active with the bank's number, dates, rate and charges. When the bank's rate
  differs from the agreed one, the bank's is used and a structured bilingual discrepancy note is appended.
- **Settle.** Settles an `active` or `unclear` line (never `applied`) and archives it. The workspace recalculates interest
  with the bank's rounding and appends a structured bilingual note on any difference of a cent or more.
- **Close a bill.** An LC, import bill, DA or term bill ends in cash or in a new financing line. Converting settles the bill
  and creates the new line in one write, with the same purchase orders and invoices, so the amount is never counted twice.

A settled or cancelled line is sealed: only its archive flag, discrepancy note and notes can change. `unclear` is for lines
brought in from older books.

## 4. Bank advices

```mermaid
flowchart TD
  upload[Treasury uploads the PDF] --> read[bank_document_read<br/>copies the printed figures]
  read -->|cannot read| failed[failed: Read again]
  read --> match{One open line with<br/>the same reference?}
  match -->|no, or a needed figure missing| person[checked: a person links the line<br/>or fills the figure in]
  match -->|yes| apply[drawdown_record_advice /<br/>drawdown_settle]
  person --> apply
  apply --> approve{Treasury review}
  approve -->|approve| applied[Line, charges and advice<br/>saved together; advice locked]
  approve -->|reject| person
```

- The reader copies and never calculates, leaves out account numbers, and lists figures it is unsure of.
- A match needs a reference of at least six letters and digits: the bank reference, LC number or bill number, including the
  bank's bill number on an invoice. The bank and currency must agree when known.
- Beside the PDF, live checks compare the days, the interest and the total debited with the line's own terms.
- Both `bank_document_read` and `bank_document.update.effect` schedule `drawdown_record_advice` or `drawdown_settle`
  directly (keyed by document id and revision) once matched and complete. Every line change by those automations is held
  for approval by the `treasury` policy, and direct `drawdown.update` calls from Treasury cannot move a line to `active`
  or `settled` or write settlement fields.

## 5. Purchasing

**Purchase orders** are typed in, read from a PDF (`purchase_order_read`) or imported from CSV or XLSX. The reader fills only
empty fields, and adds item lines only to an order without any. Payments go out on Fridays, or on Tuesdays when urgent; any
other payment date is refused. Finance and Treasury record supplier invoices, and the order shows every difference from what
was ordered ([invoice checks](reference.md#invoice-checks)).

**Financing requests** ask for a T/T or an LC. `facility_form_read` names each attachment, fills empty fields from the order,
the proforma and the customer's order, links the purchase order with the same number that the request's owner created, and marks the request **To check** when
the papers disagree with it. It never sets the pay-by date. **Download PDF pack** (`facility_form_pack`) joins the request, a
paper sign-off page and every attachment, up to 4 MiB; it fails rather than leave a file out.

## 6. Month-end

A month that is not locked is worked out live. `month_end_lock` copies every line that was owed at the month-end, with its
rate, accrued interest and charges, and 13 headline figures; later edits never change it. `month_end_unlock` returns the
month to live figures until it is locked again. Months imported from a spreadsheet are permanently read-only.

Only those two automations may write the figures or the lock, so an administrator cannot type them either. The
`month_end_line.sheet` export gives the same columns for a locked or a live month, and refuses imported spreadsheet
summaries (`errors.month_imported`).

## 7. Hedging

- **Rates.** The `fx_rate.mas_rates` sync reads the Monetary Authority of Singapore's end-of-day rates every eight hours, or
  on **Sync now**. Its `mas_rates` integration provides a `test` probe; sync reads bound concurrency to 4, cache past empty
  holidays alongside final days in the cursor, and convert through SGD to USD per unit. Rates can also be typed in (positive
  rates only).
- **Documents.** `fx_document_read` files a term sheet, confirmation, notice or letter with its deal. An unmatched term sheet
  or confirmation becomes a `draft` deal; a termination sets the deal's end date; a fixing notice fills in that day's rate.
- **Proposals.** `fx_proposal_read` turns each alternative a banker offers into a `proposal` deal to compare. A person marks
  the one traded (`draft`) and then confirms it (`live`).
- **Deals.** A deal shows its value today, results so far, scenarios, and how likely each outcome is
  ([hedging rules](reference.md#fx-hedging)).

## 8. Attention

`src/service/attention/+service.ts` (with `src/service/attention/io.ts`) holds one list of rules over eight models. The **Attention** tab on the Overview shows it live, and
`daily_alerts` sends its count to Treasury at 08:00. No reminder is stored. The
[rules](reference.md#attention-rules) are in the domain reference.

## 9. Who may do what

| Team           | Sees                                                       | Changes                                                                                                                                              |
| -------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Treasury**   | Everything                                                 | Banks, facilities, lines (except direct moves to `active`/`settled` or settlement fields), advices, rates, hedges, month-end locks; POs and invoices |
| **Finance**    | Everything                                                 | Earmarks only (while still an earmark, and never their status), business partners except which banks accept them, invoices and documents on an order |
| **Purchasing** | Purchasing only; only their own orders, requests and files | Their own orders until the first invoice, their own order documents, their own financing requests                                                    |
| **View**       | Everything                                                 | Nothing; may download a PDF pack and run read-only report RPCs                                                                                       |

Each automation that crosses these lines runs under a narrow policy of its own:

| Policy              | Used by                                                                                             | Limit                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `bank_advices`      | `bank_document_read`, `drawdown_record_advice`, `drawdown_settle`                                   | Every change to a line waits for Treasury's approval                                                   |
| `bill_closing`      | `drawdown_close_bill`                                                                               | Settles convertible bills and creates linked replacement lines                                         |
| `month_end_closing` | `month_end_lock`, `month_end_unlock`                                                                | Writes only month-ends                                                                                 |
| `po_earmarks`       | `drawdown_earmark_po`                                                                               | Creates an earmark and its link to the order                                                           |
| `purchase_orders`   | `purchase_order_read`                                                                               | Fills orders; a purchaser who starts it reaches only their own                                         |
| `facility_forms`    | `facility_form_read`, `facility_form_pack`                                                          | Fills requests and names attachments; `facility_form_read` enforces ownership for purchasers           |
| `fx_reader`         | `fx_document_read`, `fx_proposal_read`                                                              | Creates deals, deletes `proposal` deals only; on an existing deal sets only `ended_on` and fixing rate |
| `fx_rates`          | `fx_rate.mas_rates`                                                                                 | Writes exchange rates                                                                                  |
| `reports`           | `treasury_overview`, `treasury_costs`, `month_end_preview`, `drawdown_analysis`, `hedging_snapshot` | Read-only access across reporting models                                                               |

`drawdown_allocate` runs under `treasury_system`, `daily_alerts` runs under `reports`, and `drawdown_cancel` runs under `finance_system`.

## 10. Where the code is

### Workspace

| File                         | Holds                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| `src/+workspace.ts`          | Time zone (`Asia/Singapore`), languages, apps, PDF conversion, light and dark colours |
| `src/integration/mas_rates/` | The Monetary Authority of Singapore connection (an API key)                           |
| `src/i18n/+messages.ts`      | English text; `+zh.messages.ts` is the Chinese                                        |
| `src/agent/+agent.md`        | The brief Norbius reads; [`AGENTS.md`](../src/agent/AGENTS.md) is for coding agents   |
| `norbital.template.json`     | Name, description, counts and tags for the gallery                                    |

### Models (`src/data/model/`)

A child's folder sits inside its owner's. Folders marked † have their own `+representation.svelte`.

| Owner                 | Children                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bank/` †             | `letter_of_offer/`, `watch_point/`                                                                                                                                             |
| `facility/` †         | `facility_fee/`, `sub_limit/`                                                                                                                                                  |
| `business_partner/` † | `supplier_bank/`                                                                                                                                                               |
| `drawdown/` †         | `bank_document/` †, `drawdown_charge/`                                                                                                                                         |
| `purchase_order/` †   | `po_line/`, `invoice/` (with `invoice_line/`), `po_document/`, `po_financing/`, `facility_form/` † (with `facility_attachment/`); `+import.sync.ts` imports and exports orders |
| `month_end/`          | `month_end_line/`; its `+sheet.sync.ts` exports the month                                                                                                                      |
| `fx_rate/`            | None; `+mas_rates.sync.ts` reads the official rates                                                                                                                            |
| `fx_deal/` †          | `fx_fixing/`, `fx_document/` †                                                                                                                                                 |
| `fx_proposal/` †      | None                                                                                                                                                                           |

### Apps (`src/app/`)

| App             | Pages                                                                                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `treasury`      | `dashboard` (**Overview**, with its **Attention** tab), `drawdowns` (**Financing**: lines and bank advices), `costs` (invoice calculator, bank comparison, rates by month), `month_end` |
| `hedging`       | `overview`, `book` (**Hedge book**: deals, documents, proposals, fixings)                                                                                                               |
| `purchasing`    | `purchase_orders`, `facility_forms` (**Financing requests**)                                                                                                                            |
| `configuration` | `banks`, `facilities`, `partners` (**Business partners**), `fx_rates` (**Exchange rates**)                                                                                              |

### Automations (`src/automation/`)

| Group        | Automations                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Lines        | `drawdown_earmark_po`, `drawdown_allocate`, `drawdown_cancel`, `drawdown_record_advice`, `drawdown_settle`, `drawdown_close_bill` |
| Bank advices | `bank_document_read`                                                                                                              |
| Purchasing   | `purchase_order_read`, `facility_form_read`, `facility_form_pack`                                                                 |
| Hedging      | `fx_document_read`, `fx_proposal_read`                                                                                            |
| Month-end    | `month_end_lock`, `month_end_unlock`                                                                                              |
| Reports      | `treasury_overview`, `treasury_costs`, `month_end_preview`, `drawdown_analysis`, `hedging_snapshot`                               |
| Daily        | `daily_alerts` (08:00, `rest: '24h'`)                                                                                             |

A reader starts when its document is uploaded or replaced, and again from **Read again**. All five AI document readers
run in single-shot inference (`mode: 'single'`) with `concurrency: { max: 4 }`.

### Pure services & formal verification (`src/service/`)

Pure zero-dep domain services (`+service.ts`) paired with colocated TLA+ specs (`+verify.tla.ts` / `+<aspect>.verify.tla.ts`) verified by `fuselage verify`, plus thin `ctx` I/O companions (`io.ts`):

| Folder in `src/service/` | Holds                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `attention/` (`+ io.ts`) | The Attention rules and multi-model exception triage for the page and morning notice                                               |
| `calculations/`          | Exact decimals, dates, tenor, accrual, interest, facility headroom (`+headroom.verify.tla.ts`), and strict `usdOn` FX rate lookup  |
| `charges/` (`+ io.ts`)   | Charge types, bank advice completeness/field-presence guards, charge stage replacement, and `documentApplied` I/O                  |
| `documents/` (`+ io.ts`) | Extraction schema constants, non-overwriting field fill helper, and converting uploaded documents into text/capped images (max 16) |
| `fx/`                    | Structures, outcomes, fixings, valuation, scenarios, Monte Carlo odds (`+analytics.verify.tla.ts`), and the watch list             |
| `notes/`                 | Structured bilingual note codec (`encodeNote`, `appendNote`, `decodeNotes`)                                                        |
| `products/`              | The 37 products: whether each uses the limit, its report line, whether it is compared, and what it converts into                   |
| `purchasing/`            | Payment days, invoice checks, and purchase order status                                                                            |
| `treasury/` (`+ io.ts`)  | Dated room, maturities, cost of funds, estimates, bank comparison, month-end reports (`+reports.verify.tla.ts`), `closingBook` I/O |

### Shared client/UI code (`src/lib/`)

| File                     | Holds                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `report-cache.svelte.ts` | Stale-while-revalidate reactive report cache over server RPC calls |
| `reading.ts`             | **Read again**                                                     |
| `SourceDocument.svelte`  | A document beside its form and citation popover                    |
| `UploadStart.svelte`     | Starting a record from its PDF or by hand                          |

### Access, seeds, verification and migrations

| Path                              | Holds                                                                                                                                                                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/access_control/policy/`      | Four team policies (`treasury`, `finance`, `purchasing`, `viewer`) and nine for automations                                                                                                                                                  |
| `seed/public/sys_team.json`       | The four starting teams                                                                                                                                                                                                                      |
| `seed/+seeder.ts`                 | Names the demo's external data; none of it is in this repository                                                                                                                                                                             |
| `src/service/**/+*.verify.tla.ts` | Direct-import TLA+ formal verification specs across all nine `src/service/` domains (`attention`, `calculations`, `charges`, `documents`, `fx`, `notes`, `products`, `purchasing`, `treasury`), run with manifest laws via `fuselage verify` |
| `migrations/`                     | SQL history with its generated `snapshot.json` and `migrations.lock.json`                                                                                                                                                                    |
