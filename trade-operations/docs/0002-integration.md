# Integration

Status: normative. [The architecture](0001-architecture.md) owns the workspace shape; this document owns the
Kingdee boundary: what is copied, where it lands, why a dropped connection does not duplicate or lose rows, and
why the loop stays cheap. [The order lifecycle](0005-kingdee-order-lifecycle.md) owns the two-way order rules, and
[the integration runbook](0004-kingdee-implementation.md) the SQL.

## 1. What Kingdee is

Kingdee KIS is the accounting and stock system of record. Trade Operations reads it over SQL Server through the
host's `sqlserver` driver. It is not a REST integration and not an event stream: every observation is a bounded
SQL read or a verified SQL write.

One **ledger** is one `sys_integration` row with `integration = 'kingdee'`, a display name, an `active` flag, a
safe `configuration`, and a sealed connection string in `fus_credential`. The workspace declares no connection
slot; an administrator adds each ledger at run time. A source row always carries its ledger (`source`), and an
order belongs to its party's ledger (`ledger`).

The source system owns:

- which sales or purchase order, delivery, receipt, invoice, payment, credit position or stock lot exists;
- the source document number, identity, status, audit/void state and modification marker;
- credit enforcement and the statutory accounting result.

Trade Operations owns:

- the agreement, its floors and commission basis;
- what staff may see, approve, change and archive;
- the local projections needed to work and report.

## 2. Two directions

```text
READ (poll)                                      WRITE (outbox)
Kingdee tables -> verified page -> local table    local change   -> sys_outbox -> verified SQL -> Kingdee
     ^                                                        |
     |                                                        v
     +------------- the SO or PO read back onto the order ------+
```

Reads are the normal path. Writes are narrow: an order's SO or PO; where a ledger opts in, a customer's credit limit with the DOs an approved credit release lets through. POs take part
once the ledger's **Verified SQL account for purchase documents** is set; until then a PO stays local. Who owns each part of a linked order, what a write sends and what a read brings is
[the order lifecycle](0005-kingdee-order-lifecycle.md).

### One timer, one question

The connection has one timer, every 5 minutes, and one question (`src/integration/kingdee/check.ts`). It asks Kingdee, in
a single statement, how each table the feeds read stands now, and gives each feed a stamp made of its own tables. A feed
whose stamp is the one its last complete read was made under is not read.

```
every 5 minutes
      |
      v
one question: how do your tables stand?          about 2.4 s of Kingdee's time, one row back
      |
      +-- a table with a row version   its count, and its newest version
      +-- a table without one          its count, the sum of its rows' checksums, and exact totals of its figures
      |
      v
which feeds read a table that moved?
      |
      +-- none      nothing more is asked
      +-- some      only those are read, what owns before what it owns
      v
one write of the connection's status
```

A feed is read whatever its stamp says when its last read failed or has pages left, when a write here touched something it
reads from the workspace, when the connection's settings changed, when the day turned, and at least once an hour. While a
Kingdee write is still open the question vouches for nothing, and every feed is read. `bunx fuselage check` validates the
workspace rules, queries and types, and `bunx fuselage verify` model-checks the pure domain services under
`src/service/**/+verify.tla.ts`.

| Feed                                                                   | What a read costs                                                                                                                                                   |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parties, contacts, products, warehouses, packaging                     | Master rowversions (`FModifyTime`), joined columns included                                                                                                         |
| Settlement methods (`t_Settle`)                                        | Full listing only when its fingerprint moves                                                                                                                        |
| Orders, batches and lines                                              | `SEOrder` / `POOrder.FOperDate` window, with the unaudited orders watched for deletion                                                                              |
| Order amendments (`ICOrderAlter`)                                      | Log entries added since the last read, and every entry of an order linked since                                                                                     |
| Deliveries, receipts, returns, invoices and credit notes of each order | Month by month (section 3), by document date                                                                                                                        |
| Receipts and payments matched to those invoices                        | Month by month, by settlement date                                                                                                                                  |
| Stock (`ICInventory`)                                                  | Fingerprinted listing                                                                                                                                               |
| Open order commitments                                                 | Fingerprinted SQL snapshot (opt-in)                                                                                                                                 |
| Stock at the end of each day                                           | Fingerprinted: the open stock month, the stock, and the documents dated from that month on, or from 92 days back if that is earlier (opt-in, with open commitments) |
| Lot costs                                                              | Fingerprinted listing (opt-in)                                                                                                                                      |
| Customer and supplier balances (`t_RP_Contact`)                        | Month by month, by entry date (opt-in)                                                                                                                              |
| Delivery and invoice lines of the account set                          | Month by month, by document date (opt-in)                                                                                                                           |
| Purchase listing                                                       | Month by month, by order month (opt-in)                                                                                                                             |
| Credit position                                                        | Fingerprinted SQL snapshot (opt-in)                                                                                                                                 |
| Credit control setting                                                 | Fingerprinted SQL snapshot (opt-in, with credit)                                                                                                                    |
| Credit releases                                                        | Fingerprinted SQL snapshot of the unaudited DOs (opt-in)                                                                                                            |

## 3. How a read works

Every model sync is one declared read. A read:

1. captures the source ceiling and a fingerprint of the tables/columns it is allowed to see;
2. reads a page of source rows in a stable order, normally **999** rows at a time;
3. normalizes values through typed readers (`text`, `bool`, `decimal`, `date`, `instant`, `currency`);
4. writes the page by the model's import key (its `import_key` constraint);
5. writes the page's continuation cursor in the **same transaction**;
6. only on the final page advances the completed-window bookmark.

The native engine commits a page and its continuation together. That is the unit of progress. A crash, a
timeout, a lost socket or a host restart either commits the whole page and its cursor, or commits neither.

### Rowversion windows

Feeds with a native SQL Server rowversion use `[bookmark, upper)` windows: only rows changed since the last
completed window are read. The bookmark is the native marker, not a local timestamp. A joined field (for
example a product's unit or brand) changes its own marker, so a joined edit is not missed.

KIS stamps document headers, never their lines. The order feeds follow `SEOrder.FOperDate` and `POOrder.FOperDate`. An
entry edited without its header being saved again would not be seen; KIS saves a bill whole.

An order that cannot be applied yet (an SO whose customer or settlement method is not synchronized) does not hold the
bookmark. It is kept by identity in the cursor, at most 500, and read again when what it waits on changes here. The
stock and settlement feeds list their tables whole, each only when its fingerprint moved.

### Month by month

The documents, the payments, the balances, the delivery and invoice lines and the purchase listing are books, read a
month at a time (`src/integration/kingdee/monthly.ts`). Each run asks one checkpoint: what every month of the book adds
up to (a count, a sum of ids and amounts, the latest change), all computed in SQL. Only a month that adds up to
something else than when it was last read is read again, whole, the newest first, as many whole months as fit one
page. A month that is the same costs nothing, and a quiet run is one request.

- **Documents** (`transactions`, `src/integration/kingdee/documents.ts`) are the deliveries, receipts, returns, invoices
  and credit notes, audited or not, by document date. Each line names its order by Kingdee's own stamp
  (`FOrderInterID`, `FOrderEntryID`), not by following a chain of source documents. A document that names several
  orders, or has a line that names none, is each order's own share (`<kind>:<id>:<order>`). Some old orders have two
  lines of one number: a line is matched to the one with the same goods, and held as `<number>:<goods>`.
- **Payments** (`source_payments`, `src/integration/kingdee/payments.ts`) are what settled each order's invoices, by
  settlement date: receipts, payments, refunds and the credit notes set off against them, with what each settled of
  every invoice line. Kingdee stores each match twice, from the invoice and from the receipt; only the invoice's side is
  read, where the receivable or payable is the invoice's own (`t_RP_Contact.FInvoiceID = FBillID`), so opening balances
  are left out. Foreign-currency receipts with exchange adjustments, and refunds, are read like the rest.
- **Balances** (`account_entries`, `src/integration/kingdee/accounts.ts`) and **trade lines** (`trade_lines`,
  `src/integration/kingdee/trade-lines.ts`) are described in section 5.

**Where the history starts.** The order feed begins with the orders open in Kingdee, so older ones are never held here.
The lowest Kingdee order number (`FInterID`) held here, for sales and for purchases each, is where that side's history
starts (`orderFloors` in `src/integration/kingdee/monthly.ts`, `src/service/kingdee_floors/+service.ts`). Documents of an
earlier order are not read. A payment, a balance or a trade line that names an order not held here is settled as it
stands when the order is older than the latest week, and the latest 20 numbers, of orders held here: its month does not
wait for it. One that names a later order waits, since that order may still be on its way.

Kingdee never deletes an audited document. A document that no longer names an order is told `void`; a payment no longer
matched becomes inactive; a row of a month that Kingdee no longer has goes. A month whose rows name an order or a party
that is not here yet is not counted as read: it is read again, and the feed asks for attention (`monthsWaiting`) while
any month waits.

A feed whose projection changes (another column, another rule) lists again by itself. Only a different database, or
one restored from a backup, stops a feed for a person.

## 4. Why a network blip is safe

A network blip is an interrupted page, not a lost business fact. The design handles it in five places:

1. **Page + cursor are atomic.** A partial page never lands, and a cursor never runs ahead of its rows. After a
   reconnect the sync re-reads the same window.
2. **Upserts are keyed by source identity.** A page can be replayed without creating a second row: the key is
   `source` + `external_code`, `source` + `erp_id`, or the model's declared natural key. A repeat updates
   the same record.
3. **The source remains the idempotency authority.** A source order family is discovered by its owned `FUUID`
   before a bill number is trusted. A repeated observation updates source evidence; it does not create a second
   local agreement.
4. **Parents gate children.** A document waits for the order it names; a balance for its order or party. Its month is
   read again until they are here, and the feed answers `attention`/`monthsWaiting` meanwhile. It does not invent a
   missing link.
5. **Outbox, not fire-and-forget.** A write-back is queued in the transaction that changed the local record. The
   outbox freezes the committed image, retries, preserves order per record, records a dead letter, and only
   acknowledges after the source answers. A retry after an unknown outcome can therefore be resolved by source
   identity instead of guessing.

Kingdee voids, closes and archives audited documents in place, so they arrive as a moved row. KIS deletes an
unaudited order outright, and a delete moves no rowversion: the orders feed's cursor watches the unaudited orders it
read, at most 500, and one that is gone becomes `void` here with no listing and no extra round trip. A deleted document
changes its month's sums, so its month is read again and the document goes. Removed master rows are not searched for.

### What is not guaranteed

- A sync page is **not** a source-wide transaction snapshot. Different feeds can be minutes apart.
- The local mirror is **not** an audit log of every source change; the source system remains that log.
- A failed feed is retried and stays visible: in `sys_integration.status`, and in Fuselage's alert to administrators.
- Credit requires the explicit [KIS policy](#9-credit) below; other native credit policies and some legacy AR cases
  refuse rather than fabricate a result.
- A source write is only as safe as its verification block. The SQL writer checks the source version, document
  family, line identities, quantities and audit/void state before it commits.

## 5. Local tables the sync writes

These are real tenant tables, not a hidden schema. "Hidden" here means **no standalone app page**: the row is
read through an order, party, product, stock or report surface. The table name is the model name.

| Local table                | Source read (SQL Server)                                                                                                                                                                                                      | Read and gate                                                                    | Surfaced as                                                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `parties`                  | `t_Item`, `t_Organization`, `t_SubMessage` (list 26), `t_Supplier`                                                                                                                                                            | —                                                                                | Partners list/record, order party picker                                                                                |
| `products`                 | `t_Item`, `t_ICItem`, unit, brand (class 2038) and category (class 2037) `t_Item`                                                                                                                                             | —                                                                                | Warehouse products, order line picker, price book, reports                                                              |
| `brands`                   | `t_Item` class 2038 (商品品牌)                                                                                                                                                                                                | —                                                                                | Product brand; Config → Products → Brands and each profile's brands                                                     |
| `warehouses`               | `t_Item`, `t_Stock`, parent `t_Item`                                                                                                                                                                                          | —                                                                                | Warehouse tab, order warehouse picker, price group                                                                      |
| `stock_snapshots`          | `ICInventory`, `t_ICItem`, unit `t_Item`; a lot's first receipt, arrival in its warehouse and last delivery from `ICStockBill`, `ICStockBillEntry`                                                                            | Listed when its fingerprint moved                                                | Logistics → Warehouse; the projection; inventory aging                                                                  |
| `stock_balance_history`    | `ICInventory`, `ICStockBill` (`FDate`), `ICStockBillEntry`, `t_ICItem`, `t_Item`, `t_SystemProfile` (the open stock month)                                                                                                    | Opt-in `stockAvailabilityAccount`; sent when its fingerprint moved               | Logistics → Warehouse → Delivery plan; a product's past stock                                                           |
| `credit_snapshots`         | `ICCreditOption` / `ICCreditField` / `ICCreditObject`, `ICSale`/`ICSaleEntry`, `t_Rp_BegData`, `t_RP_ARPBill`, `t_RP_NewReceiveBill`/`t_rp_ARBillOfSH`, `ICStockBill`/`ICStockBillEntry`, `v_IC_CreditPlan_AR`                | Opt-in `creditPolicy` + `creditAccount`                                          | Partner limit, used, available, hold and observation time                                                               |
| `credit_releases`          | `ICCreditOption`/`ICCreditField`/`ICCreditObject`, unaudited `ICStockBill` (21), full KIS exposure & `v_IC_CreditPlan_AR`; opt-in limit raise and DO audit on approval                                                        | Opt-in `creditPolicy` + `creditAccount` (+ opt-in `directWriteCreditLimit`)      | Finance → Credit release, the customer's Credit releases tab; formal release approvals & bypass trail                   |
| `source_lot_costs`         | `ICStockBill`, `ICStockBillEntry`, `t_ICItem`, `t_Item`                                                                                                                                                                       | Opt-in `stockLotCostAccount`                                                     | Cost of the lots in stock, beside the price floors and in Inventory aging                                               |
| `source_stock_commitments` | `SEOrder`, `SEOrderEntry`, `POOrder`, `POOrderEntry`, `t_ICItem`, `t_Item`                                                                                                                                                    | Opt-in `stockAvailabilityAccount`                                                | The projection: orders only Kingdee holds                                                                               |
| `account_entries`          | `t_RP_Contact` (both sides), `t_RP_NewCheckInfo`, the invoice's plan (`t_RP_Plan_Ar` / `t_RP_Plan_Ap`), `ICSale`, `ICPurchase`, `t_Settle`, `t_Emp`; month-end accruals from `t_Balance`/`t_Account` (2202.03)                | Month by month, opt-in `receivablesAccount` / `payablesAccount`                  | Reports → Receivables aging, Payables aging and Credit; Dashboard; the morning check of unpaid invoices; credit release |
| `trade_lines`              | audited delivery and receipt lines `ICStockBill`/`ICStockBillEntry`; invoice lines `ICSale`/`ICSaleEntry`, `ICPurchase`/`ICPurchaseEntry`; their order line by `FOrderInterID`/`FOrderEntryID`                                | Month by month, opt-in `invoiceAnalysisAccount` (cost: `deliveryCostAccount`)    | Reports → Sales and Purchases; commission                                                                               |
| `source_payments`          | `t_rp_CheckEntry`, `t_RP_NewCheckInfo`, `t_RP_Contact`, `t_RP_NewReceiveBill`, `t_Currency`                                                                                                                                   | Month by month; receipts, payments, refunds and offsets of each order's invoices | An order's Payments tab, commission                                                                                     |
| `source_purchase_orders`   | `POOrder`/`POOrderEntry`, `ICStockBill`/`ICStockBillEntry` (1), `ICPurchase`/`ICPurchaseEntry`, `t_RP_Contact`/`t_RP_Plan_Ap`/`t_rp_CheckEntry`, `ICExpenses`/`ICHookRelations`                                               | Month by month, opt-in `purchaseListingAccount`                                  | Reports → Purchases: duty and import VAT; the listing export                                                            |
| `transactions`             | deliveries, receipts and returns `ICStockBill`/`ICStockBillEntry` (unaudited `draft` and audited `issued`), invoices and credit notes `ICSale`/`ICSaleEntry` and `ICPurchase`/`ICPurchaseEntry`, by the order each line names | Month by month                                                                   | Order Transactions, delivered quantities, commission (`employee`: the salesperson on a sales invoice)                   |
| `credit_controls`          | `t_SystemProfile` (`CreditEnable`), `ICCreditOption`                                                                                                                                                                          | Opt-in `creditPolicy` + `creditAccount`                                          | Settings → Connections → Integrations → Kingdee: how Kingdee enforces credit                                            |
| `contacts`                 | `t_Item`, `t_Organization` / `t_Supplier` (`FContact`, `FMobilePhone` or `FPhone`, `FEmail`)                                                                                                                                  | —                                                                                | Partner Contacts (the party's primary contact), order buyer contact                                                     |
| `settlements`              | `t_Settle`                                                                                                                                                                                                                    | Listed when its fingerprint moved                                                | Order payment terms, printed settlement name                                                                            |
| `packagings`               | `t_Item` class 3001 (包装规格)                                                                                                                                                                                                | —                                                                                | Order line packaging                                                                                                    |
| `orders`                   | `SEOrder`/`POOrder` and entries, `ICOrderAlter`, `ICMaxNum`, `t_User`, `t_Item`, `t_ICItem`, `t_Organization`, `t_Supplier`, `t_Settle`, `t_Emp`, `t_Department`, `t_Currency`                                                | Outbox write (opt-in `writeAccount`)                                             | Orders list, order record (SO or PO header)                                                                             |

`order_lines` is the SO's or PO's lines: its `kingdee` sync reads `SEOrderEntry` and `POOrderEntry`,
and a line change writes the order's SO or PO. `order_groups` is the order's
batches, and `order_amendments` mirrors Kingdee's change log (`ICOrderAlter`) of the orders held here.
`kingdee_directories` holds the account set's name and its users, employees, currencies and settlement methods, which the
connection's settings are picked from.

**Balances.** `account_entries` holds one row per Kingdee `t_RP_Contact` entry, customers and suppliers both: an
audited invoice, expense, receipt or payment that is still open or was settled since 1 January 2025, with its party,
order, due date, settlement method, what is left, and every settlement and offset with its date. The month-end
balance of goods received and not yet invoiced (GL 2202.03, from December 2024) is a row of its own (`accrual:<month>`).
A past day's balance is what is left now plus what was settled after that day. One account identity serves both sides,
on one ledger per account set; `receivablesExcludedContacts` and `payablesExcludedContacts` leave out the entries
finance has listed. An entry of a kind the read does not know, or a settlement with no date, would be missing from the
account: the read counts them and asks for attention (`accountsIncomplete`).

**Trade lines.** `trade_lines` holds every audited delivery, receipt and invoice line of the account set, sales and
purchases alike, with its order line, lot, quantity, net and tax, and, where `deliveryCostAccount` names the same
account, Kingdee's cost and the margin. A credit note's goods are those of the invoice it corrects, and a hand-entered
VAT line's those its note names. It is the one source of the sales and purchases reports and of commission.

Local-only tables (never written by Kingdee): `user_profiles`, `brand_assignments`, `order_files`, `activities`, `commercial_settings`,
`selling_limits`, `document_templates`, `pricing_floors`, `logistics_carriers`, `check_alerts`, `commission_rules`, and the
commission runs with their statements, lines, closings and overrides. A party's `related_party` and non-primary contacts,
a warehouse's `address_override` and a payment term's `archived` are local too; the rest of each comes from Kingdee.

The platform tables beside them carry the sync machinery, not business rows:

| Platform table                                                              | Owns                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `sys_integration`                                                           | Each ledger account: definition, name, active flag, safe configuration, status               |
| `sys_sync`                                                                  | Per sync/instance/partition: cursor, cycle, phase, health, digest, version, last read/change |
| `sys_sync_row`                                                              | Remote identity ↔ local record, remote version, cycle and acknowledged revision              |
| `sys_outbox`                                                                | Queued write-backs: committed image, attempts, status, retry time, dead letter               |
| `sys_run`                                                                   | Run history and outcome for syncs, automations and writes                                    |
| `fus_credential`                                                            | The sealed connection secret; never a readable model field                                   |
| `fus_history`, `fus_audit`, `fus_approvals`, `sys_file`, `sys_notification` | Native Fuselage history, audit, approvals, files and notices (not integration-specific)      |

## 6. Why the loop is efficient

Opening or navigating a page reads the local materialized records; it does not start an ERP sync.
Feeds advance their durable cursors when the connection's timer comes round, after a write, or after an explicit
operator request. A refresh of the browser never resets a cursor.

- **Pages, not per-row calls.** One SQL page returns up to 999 rows; one page is one local set-based upsert and
  one cursor compare-and-set. Work grows with changed pages, not with the number of rows in the local table.
- **Changes only.** A rowversion window reads just what moved since the last completed bookmark. A master feed
  lists its table once, when it begins. On cold start (`cursor = null`), `orders` pushes
  `FChangeMark=0` and open-only (`FCancellation=0 AND FClosed=0 AND FStatus<>3`)
  into SQL instead of streaming historical closed orders; `order_lines` skips the historical window scan
  (`skipInitialScan`), seeding its bookmark at `MIN_ACTIVE_ROWVERSION()` and reading only owned local orders.
  Incrementally, `order_lines` polls a joinless UUID window (`headerUuidWindow`). An idle poll costs each master, order, or document feed **one** small ceiling probe
  (`MIN_ACTIVE_ROWVERSION()`) — `orderWindow` skips its window query whenever `bookmark === upper` and no unaudited
  order or delivery is watched. A master feed verifies its tables' marker columns hourly, not on every poll.
- **Month-incremental books.** Documents, payments, balances, trade lines and the purchase listing ask one checkpoint
  of every month's sums: an idle poll costs one request, and a change re-reads only the months whose sums moved. The
  whole history reads in minutes, not hours.
- **One connection, kept.** The host keeps one logged-in, TLS-encrypted SQL connection pool per connection
  string while it is used and for 150 seconds after, so a request costs its statement and reply, not two
  logins and a TLS handshake (about 19 KB). A transaction returns its session at the default isolation level.
- **Stock lists only lots with stock**, and only when the listing's SQL fingerprint moved: otherwise the
  read is one small request.
- **SQL does the aggregation.** Stock availability, open commitments, lot costs and the monthly checkpoints are grouped
  and summed in SQL (`SUM`, `GROUP BY`, `TOP (10001)` guards); the local side maps typed rows, it does not scan
  history.
- **No duplicate ledger.** Source facts land in one projection per fact; reports read the projection instead of
  calling the source again. A missing feed stays missing.
- **No per-row reads inside sync bodies.** A sync read is one request per page. Taxonomies, mappings and prior
  local rows are read up front, not inside the row loop.
- **Kingdee is the only poll.** Pages follow the workspace over one live stream of changes. A health change is
  stored on `sys_integration`, and the `warnings` job tells administrators of it (one notice a day of one thing);
  nothing sweeps. A paused or unpaired ledger simply waits.
- **Quiet polls.** A handler can use `local_unchanged`, its cursor and a source probe to skip row
  reads and writes. Preserve waiting orders and attention on the cursor. When local changes are possible,
  compare aggregates and batch reads for affected IDs. A verified empty poll can still update observation
  metadata for feeds that opt in.
- **Freshness.** `sys_integration.status.observed` holds the last complete read by feed. Age stock,
  commitments, lot costs and credit from that timestamp. An unverified or paused connection cannot
  confirm data. Treat absent observations as unconfirmed. Row timestamps measure changes and
  `status.failing` records failures. Neither a new clock tick nor a healthy sibling ledger refreshes data.
- **Bounded windows.** `maxWindowMinutes` (default 15) surfaces a window that is taking too long; a slow source
  becomes visible instead of silently falling behind.
- **Opt-in feeds.** Purchase documents, stock availability, lot cost, booked delivery cost, balances, the purchase
  listing and the account set's delivery and invoice lines need their own verified SQL account. A tenant that does not use them runs no query for
  them.

## 7. Failure states an operator will see

| State                              | Meaning                                                                                        | Recovery                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `attention` / `windowLag`          | A source window is older than `maxWindowMinutes`                                               | Check the SQL route, locks and source load; the cursor is kept                                                         |
| Connection error                   | The SQL login, route or account set failed                                                     | Fix the connection in Settings → Connections → Integrations. Queued writes wait.                                       |
| `dead` outbox row                  | Kingdee refused a write-back (a SQL refusal is never retried)                                  | The record names the reason; [what comes back](0005-kingdee-order-lifecycle.md#when-kingdee-refuses) follows by itself |
| `attention` / `orderSource`        | Some orders wait, or are held in an unreadable way; every other order goes on                  | Fix what each reason names: a party, a settlement method, a salesperson's profile, or the order in Kingdee             |
| `attention` / `monthsWaiting`      | Rows of some months name an order or a party that is not here yet; those months are read again | Link or import the order, or let the party's read catch up; the health line names the months                           |
| `attention` / `accountsIncomplete` | Kingdee holds balances of a kind the read does not know, or settlements with no date           | Put the entries right in Kingdee, or list them under the exclusions finance approved                                   |
| `attention` / `creditDetection`    | A delivery could not be judged                                                                 | Check the customer and the credit settings it names                                                                    |
| Stale cursor/account               | The database is another one, or was restored from a backup                                     | Review the snapshot before resetting; do not guess                                                                     |

Fuselage tells workspace administrators of a failed read or connection; the `warnings` job tells them, once a
day, of an `attention` a read reports while it succeeds. The record's status is the source of truth; a notification is a prompt, not a second state.

## 8. Adding a feed

1. Add a model or a model sync under `src/data/model/`, with an `import_key` constraint and only the fields the business
   reads.
2. Put the SQL projection under `src/integration/kingdee/` and declare its tables, joins, rowversions, filters
   and typed columns. Fake nothing: a missing column is a refusal.
3. Decide whether it is a change feed, a complete listing or a book read month by month (`monthly.ts`); if it can be
   deleted in source, add reconciliation.
4. Add the model's queries and policy grants. Source mirrors stay read-only to members.
5. Add or extend a colocated `src/service/**/+verify.tla.ts` spec for any new pure domain logic, run `bunx fuselage check`
   and `bunx fuselage verify`, and try the query against a Kingdee test account set.
6. Document the new local table and source table here and in [the source reference](0003-source-reference.md).

## 9. Credit

`creditPolicy` names where the ledger's credit limits are, and `creditAccount` (`<database GUID>/<recovery fork GUID>`)
pins the account set. Set both on one ledger per account set, with `baseCurrency=CNY`; until then no credit SQL runs.
The read login needs SELECT on the credit, customer, currency, invoice, receivable, receipt and delivery tables. A
ledger moved to another account set needs a new pin and mapped masters: its old cursor is refused.

| `creditPolicy`      | Limit                                                                                                            | What blocks a delivery                                                                                               |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `kis-sales-out-v1`  | `ICCreditObject` (`FAmount`, `FCreditDays`)                                                                      | The one blocking option of `ICCreditOption` group 2 (`FCreditControl` 2 or 3): amount, term or both (`FRangeCustom`) |
| `kis-org-credit-v1` | The customer card: `t_Organization.FCreditLimit` where `FIsCreditMgr` is on, with `ICCreditObject`'s credit days | Both, over the fixed `ORG_CREDIT_PLAN`                                                                               |

### Credit position

`credit_snapshots` holds each limited customer's limit, used credit and hold. Used credit under `kis-sales-out-v1` is the
sum `ICCreditOption.FMainAmtCustom` selects from `ICCreditField`; a missing or duplicate bit, an unknown name or a
contradictory sign refuses the whole page. On a KIS database `credit-sql.ts` runs the formula of
`p_IC_InitCreditInstantData` and takes due dates from `v_IC_CreditPlan_AR`; where those KIS tables are absent it runs a
shorter one over `t_RP_Contact`.

A customer is blocked when used credit exceeds the limit, or when the oldest open receivable is older than the credit
days. Exactly at either is not blocked. The proposed delivery is not part of a customer's position: it is added when the
delivery is judged.

The feed reads one serializable position of at most 1,000 customers (2,000 on the card policy) and 1 MB. Each needs one
active synchronized CNY customer. An unknown setting, a malformed value, a missing customer or a changed account
publishes nothing. A limit removed in Kingdee clears the one here. Available credit is limit minus used, and unknown
without a limit.

### Blocked deliveries

Kingdee never says that it refused an audit, so each unaudited DO is judged here as Kingdee would judge it
(`src/integration/kingdee/credit-release-source.ts`, `releaseMove` in `src/service/credit_release/+service.ts`). `credit_releases`
holds one open row for a customer, with every unaudited blue delivery of theirs that Kingdee would block, linked to an
order or not (`deliveries`, each with its own status). A delivery blocked later joins the open row.
Kingdee must check deliveries at audit for one to wait (信用管理 → 工具 → 公式 → 销售出库 → 控制时点 → 审核单据,
`ICCreditOption.FCreditType=1`): checked at save, a delivery over the limit is never stored.

- **One snapshot.** The read takes the settings, the unaudited deliveries (at most 500), their customers' exposure and
  oldest open receivable (at most 2,000 customers), and the deliveries it watches, hashed in SQL. With no unaudited
  delivery it computes no exposure. A customer it cannot judge is skipped with a reason, and the others go on.
- **A release that waits for approval** is kept in step like any other: the read adds a delivery blocked meanwhile and
  takes off one that no longer is. At the approval every delivery asked for must still be blocked with the contents it
  had when it was asked for (`errors.credit_release_changed`). The customer's limit, owed and room are not copied to a
  release: its page shows them live from `credit_snapshots`.
- **An approval** holds for what is on each delivery as it was asked for: `approved_hashes` keeps a SHA-256 for each,
  taken in SQL, of its customer and its lines' goods, quantities and amounts, in any order. A DO saved again as it was
  keeps its approval. It stands until the DO is audited, even once a raised limit lets it through.
- **A raise** also lapses when the customer needs more than was agreed, or has had its limit lowered since: `raise_from`
  follows the highest limit the read has seen since it was asked for.
- **The outcome.** Each delivery ends as `released` when it was audited as approved, `bypassed` when it was audited without
  a matching approval, `cleared` when it no longer needs a release, or `withdrawn` when it was deleted or voided. The row
  closes as `released` once its approved deliveries are audited, as `bypassed` when one was let through without an
  approval, and as `cleared` or `withdrawn` when none is left. `released` and `bypassed` rows are permanently locked. An
  approval whose delivery changed lapses: the row stays `blocked` and needs another. What is still blocked when a row
  closes, and whatever is blocked later, opens the customer's next row (`party:<code>`, then `party:<code>:2` and on).

A release only requested changes nothing in Kingdee and reads **Waiting for approval**. A Commercial Manager
approves it; when a manager asks, another manager decides.

### Limits written to Kingdee, and the DO audited

Whoever asks chooses one of two, for one delivery or for several of a customer in one request. A customer has one request
open at a time.

- **Let through once** (`one_time`): the delivery is audited and the limit stays.
- **Raise the limit to fit** (`permanent`): the limit goes up by just enough. It is offered only where a delivery is over
  the limit: a higher one does nothing for overdue invoices. The request holds the limit there is (`raise_from`) and the
  most it may become (`raise_to`): what the customer owes and the deliveries asked for, or a ceiling the requester sets
  instead, no lower than the limit and enough for one of them. Deliveries are let through in the order of their dates as
  far as the ceiling reaches; the rest open the next release.

`directWriteCreditLimit` lets an approved release reach Kingdee, with `writeAccount` set. The connection test checks
every right a release needs (`UPDATE` on `ICStockBill`, `ICInventory`, `SEOrderEntry`, `SEOrder`, `ICCreditObject`,
`ICCreditInstant` and `ICCreditInstantEntry`, `SELECT` on `ICCreditObject`, `SELECT` and `INSERT` on `t_Log`, and `UPDATE` on
`t_Organization` on the card policy) and names the grants to give. Off, someone sets the limit in Kingdee, or releases
the delivery there with the credit manager's password.

An approved release is one Kingdee transaction (`src/integration/kingdee/credit-limit-write.ts`), under a lock on the
customer, so two releases of a customer go one after the other:

1. A DO already audited (`FStatus > 0 OR FCheckerID > 0`) changes nothing, so a release sent twice, or whose reply was
   lost, is done once. Each audit stamps `[release:<id>_<fid>]` into `t_Log.FDescription`; if the DO is un-audited before
   readback, retrying or asking to audit again with the same release ID is refused (`already_used`).
2. It is refused when the DO is gone, void or changed since it was approved, is a return, is dated in a month Kingdee has
   closed, takes more than a lot holds, or would take stock locked for another order.
3. For a raise, the limit is worked out there and then: what the customer owes by Kingdee's formula, this DO, and the other
   approved DOs of the release that are not audited yet, are still as approved and fit under `raise_to`. At or under the
   limit, the limit stays. Over it, the limit becomes that sum, if this DO fits under `raise_to` and the limit is no lower
   than when the raise was asked for (`raise_from`). Otherwise nothing is written, and the release asks for approval again
   (`more_needed`, `limit_lowered`). On the card policy it writes the card, which Kingdee enforces and its users edit, and keeps an
   `ICCreditObject` row in step.
4. The DO is audited as Kingdee's own program does it: marked audited by the connection's `approverId` (or the biller),
   each lot's stock goes down, what its order line has shipped goes up, the order closes once nothing of it is left to
   ship, and the audit is logged in `t_Log`. Its amount and quantities move from unaudited to audited in the running
   totals of its customer, salesperson and department (`ICCreditInstant`, `ICCreditInstantEntry`): Kingdee checks credit
   against those, and does not count what is unaudited.

A refusal is a code from the SQL, said on the release in words (`errors.credit_write.*`). One refused release does not
stop the others. No edit of a partner touches Kingdee.

## 10. Confirming an order and recovering a lost reply

1. Select the order's ledger. Check the connection and permissions for each enabled operation. The setup
   summary reports configuration. Run the connection test to establish actual access. Reading alone
   requires no outgoing order mapping.
2. For submission configure the account and branch, a positive biller ID, currency bindings with exactly
   one base, and settlement rules for active payment terms. A purchase also needs its purchase account
   pinned to the same target. Bind the owner's employee and department, and the document maker of each
   logistics person. Review the specific error on each
   skipped draft before retrying. Credit reads and direct credit changes have separate controls.
3. If a reply is lost, retain the original order identity. Reconcile it against the remote document and
   compare the contents before another attempt. Leave conflicting or unverifiable outcomes for review.
   New amendment reasons use neutral order wording. Existing amendment identities remain recognizable.
4. For reports, a balance is only as complete as the months read: while a feed asks for attention
   (`monthsWaiting`), a month it names may be missing rows. A report is current only for its selected period, ledger
   and data revision.

## 11. An order, field by field

What a sales order (`SEOrder`) or purchase order (`POOrder`) written here carries. "In place" is a change Kingdee's own
staff make on an audited order; every other change to an audited order is a new Kingdee version with its change log
(`ICOrderAlter`), and to an unaudited one is saved in place.

| Here                                     | Kingdee                      | Column                                                     | Notes                                                                                                                                    |
| ---------------------------------------- | ---------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Number                                   | 编号                         | `FBillNo`                                                  | The number given here; never changes                                                                                                     |
| Party                                    | 购货单位 / 供应商            | `FCustID` / `FSupplyID`                                    |                                                                                                                                          |
| Order date                               | 日期                         | `FDate`                                                    |                                                                                                                                          |
| Currency                                 | 币别, 汇率                   | `FCurrencyID`, `FExchangeRate`                             | The rate is Kingdee's own                                                                                                                |
| Salesperson (owner)                      | 业务员, 部门                 | `FEmpID`, `FDeptID`                                        | From their profile; both required to link                                                                                                |
| Logistics person                         | 制单                         | `FBillerID`                                                | From their profile; a later change is written in place. An order naming nobody is made by its owner, else by the connection's `billerId` |
| Payment terms                            | 结算方式, 结算日期           | `FSettleID`, `FSettleDate`                                 | The date is worked out by `settlementRules`                                                                                              |
| The other side's order number            | 客户订单号 / 供应商订单编号  | `FHeadSelfS0192` / `FHeadSelfP0255`                        | In place                                                                                                                                 |
| Approver                                 | 审核, 审核日期               | `FCheckerID`, `FCheckDate`                                 | The connection's `approverId`, else its `billerId`; a new order is written audited                                                       |
| This order's identity                    | not shown                    | `FUUID` / `FTplOrderID`                                    | What makes a repeated write find the same order                                                                                          |
| Line: product, unit                      | 产品代码, 单位               | `FItemID`, `FUnitID`                                       |                                                                                                                                          |
| Line: quantity                           | 数量                         | `FAuxQty`, `FQty`                                          |                                                                                                                                          |
| Line: price, after its discount          | 单价, 含税单价, 实际含税单价 | `FAuxPrice`, `FAuxTaxPrice`, `FAuxPriceDiscount`           | 折扣率 is left empty: the price already carries the discount                                                                             |
| Line: tax rate, net, tax, total          | 税率, 金额, 税额, 价税合计   | `FCess`, `FAmount`, `FTaxAmt` / `FTaxAmount`, `FAllAmount` |                                                                                                                                          |
| Line: delivery date (its batch's)        | 交货日期, 建议交货日期       | `FDate`, `FAdviceConsignDate`                              | The second on a sales order only                                                                                                         |
| Line: packaging                          | 包装规格备注                 | `FEntrySelfS0172` / `FEntrySelfP0263`                      | In place                                                                                                                                 |
| Line: purchase order number (sales only) | 采购订单号                   | `FEntrySelfS0173`                                          | In place                                                                                                                                 |

主管, 收款条件, 交货方式 and 交货地点 are left empty: who may approve is decided here. Delivery address, contract remarks,
contact, trade terms and discounts stay here. Brands and who handles them are read from Kingdee and kept here respectively;
nothing of them is written back.

Next: [source reference](0003-source-reference.md) · [Kingdee implementation runbook](0004-kingdee-implementation.md)
