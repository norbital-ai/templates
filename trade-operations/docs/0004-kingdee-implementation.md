# Kingdee SQL integration

Kingdee-specific bindings belong to this template. `+integration.ts` declares the SQL Server
driver, sealed credentials, account-set configuration and connection test. Fuselage owns the shared
SQL Server pairing gate, the read scheduler and the outbox. The template issues
fixed SQL through the driver's existing `call` operation and SQL Server's built-in
`sys.sp_executesql`; business data is bound as parameters. Settings never accept SQL text.
Trade Operations opens its own TDS session to the on-premises Kingdee SQL Server account set
over an authorized network connection. Fuselage schedules and executes SQL reads and authorized writes in that session.
Deployment uses the SQL endpoint provided by the network operator; the transport carries TCP traffic.
Operators create orders, approve and change terms, and manage tasks in Trade Operations.
The order form, approvals, documents and reports use the Trade Operations database. The link
carries background replication of mapped table rows, including incoming fulfillment and
accounting evidence. A work action completes against the local database, and an outbound write
is a separate job. Staff can keep changing and approving orders while the link is unavailable.
The outbox retains pending source writes for retry.

It is written for SQL Server 2017 and later. An account set upgraded from an older engine stays at compatibility level 100 unless
raised, so every statement here is valid at 100: no `TRY_CONVERT`/`TRY_CAST` (110) or `OPENJSON` (130). A test guards
the source. Confirm the level with `SELECT @@VERSION, compatibility_level FROM sys.databases WHERE name = DB_NAME()`.

```text
Kingdee SQL Server  <-- TDS over the configured network path -->  Trade Operations runtime
      SELECT current rows and rowversions  ----------------------->  ledger and sync state
      SO/PO, notes and credit limits       <-----------------------  outbox
```

Colony currently uses Fuselage’s public-destination TCP guard for database integrations. It rejects a
private IP literal or a DNS name with any private address before opening a socket. Network routing
alone does not change that check. A deployment using the guard can reach a restricted TCP endpoint
with a permitted address that forwards to the Kingdee host over the configured network. An endpoint that resolves
only to private addresses requires a host-level policy for that destination. The network operator
must verify the chosen endpoint from the deployed runtime. Fuselage verifies the SQL TLS endpoint’s
name and certificate.

## What moves between the systems

| Direction           | Supported behavior                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kingdee → workspace | Masters, orders, deliveries (unaudited ones as `draft`), invoices, payments, stock, receivables, payables, credit and sales facts.                                                                     |
| Workspace → Kingdee | Linked SOs and POs, their line notes, audit, void and close, and, opted in, credit limits.                                                                                                             |
| Ownership           | [The order lifecycle](0005-kingdee-order-lifecycle.md) says who owns each part of a linked order. Deliveries (`ICStockBill`) are never written. Workspace profile fields survive a master's next read. |

## Credentials and repeat deployment

Pair each Kingdee integration instance with its own SQL connection string in the native credential
fields. Use the approved network endpoint and the database and login for the on-premises account set.
Fuselage tests the account-set bindings before displaying Connected. For parties, contacts, products,
warehouses, stock and settlement methods it checks the required tables and markers, then executes the
sync projection with `TOP 0`. SQL Server validates the columns and SELECT permissions without returning business rows.
Unpaired, paused and failed-test
instances do not run source reads or deliver queued changes. Administrators see the ledger state in
Settings → Integrations → Connections. Use Test connection on previously paired
instances to run the stronger check.
Fuselage seals credentials on the host. A ledger that only reads uses a login with `db_datareader` or explicit SELECT
on the mapped tables; its inability to write is a load-bearing control, not a convenience. One that writes adds only
the object and column grants its enabled operations need, never `db_datawriter` or `db_owner`.
Creating an order inserts the SO or PO and its lines and updates the allocator (`ICMaxNum`). A change needs SELECT,
INSERT, UPDATE and DELETE on the order's lines and UPDATE on its header; an SO amendment also needs SELECT and INSERT
on the change log (`ICOrderAlter`).

Each instance has its own credentials, configuration, model scope, bookmark and outbox. A new
counterpart uses the same template deployment and another configured instance and SQL endpoint.
The template adds no objects, CDC jobs, progress tables or scripts to Kingdee.

Read settings:

- `baseCurrency`: verified account-set base currency; the default is CNY for the reference ledger.
- `branchNo`: source branch; the reference value is `0`.
- `maxWindowMinutes`: unfinished-window age alert, default 15.

Connected ledgers start read-only. To authorize order writes, obtain the database and recovery
fork identity directly from the verified account set and enter the result in **Verified SQL account
for order writes**. Run **Test connection** after saving it.

```sql
SELECT CONCAT(database_guid, '/', recovery_fork_guid)
FROM sys.database_recovery_status WHERE database_id = DB_ID();
```

For invoice-date Sales Analysis, enter the same form of identity in **Verified SQL account for
ledger-wide invoice analysis** on one ledger per account set. Enable sync and run **Test
connection**. This enables an account-wide read because `ICSale` has no branch column. Use it only on a ledger whose Finance and
Commercial Manager roles may see the account's invoices, including those from outside Trade. Since January 2025 the report includes audited, uncancelled invoices of types 80 and 86. A linked invoice row takes priority over the matching account row by ledger and detail ID. The delivery view and commission still require order evidence. A blank value stops that feed and retains the cached report facts.

Purchase orders are orders. Set **Verified SQL account for purchase documents** on one ledger per account
set and test the connection: the `kingdee` syncs on `orders`, `order_lines`, `transactions` and
`source_payments` then treat a PO (`POOrder`, 71) as they treat an SO, in the same rowversion windows, with
receipts (`ICStockBill` 1) as its deliveries, purchase invoices (`ICPurchase`) as its invoices and AP
payments (`t_RP_Contact` FRP 0 type 4) as its receipts. Like a sales order, a PO is written only while **Verified SQL
account for order writes** is also set. For lot
analysis, two more syncs read receipt lines
(with lot, warehouse and the order each received) and purchase invoice lines (with the receipt each bills
and the invoice's payable and its last `t_RP_NewCheckInfo` settlement) into `source_purchase_lines`, each
by its header rowversion; a payment moves the payable's own rowversion, so its invoice is read again. A line taken
off a document becomes inactive when the document is read again. Amounts keep their currency's
minor units and quantities three decimals. A blank value stops the feeds and keeps what was read.

For account-wide Aging, set **Verified SQL account for receivables aging** and test the enabled
connection. Use one ledger per account set and set its verified base currency. Apply **Verified
legacy AR contact exclusions** only to entries approved by that account's finance team.
Exclusion identifiers belong to the selected account set; start with an empty list and configure
only the entries that its finance team has verified. Finance and Commercial Managers can read
the account snapshot. Sales and Procurement keep their existing order scope.

A linked order retains the configured account and branch (`write_target`). A write
authorized for a different account or branch cannot run against the new destination. Clear the field to stop outbound writes. Review old or unpinned queued
orders individually before enabling writes. Both the lookup and the final SQL transaction check
the destination identity before reading commercial bindings or mutating anything. A restored
database or changed recovery fork requires review.

Writes additionally require `billerId` (overridable per user via `user_profiles.kingdee_biller_id`), the
salesperson's `kingdee_employee_id` and `kingdee_department_id` in `user_profiles`,
`currencyBindings` (ISO currency to source ID and base flag) and
`settlementRules` (source settlement number to credit days/month-end rule, which also dates an invoice due). Optional
write toggles:

- Manager approval in Norbital does not write to Kingdee. The subsequent explicit link writes a new SO or PO already audited. The connection checks the configured `approverId` (or the biller) against `dbo.t_User`. Purchasing requires matching verified purchase and write accounts. Audited PO lines are locked here.
- `stockLocks` (bool, default `false`): keeps Kingdee's sales-order stock locks equal to the reservations here. The job takes off every such lock it did not make, so switch it on in one workspace only for each Kingdee database. Release the reservations before switching it off: what is locked then stays locked.
- `directWriteCreditLimit` (bool, default `false`): writes [approved credit limits](0002-integration.md#limits-written-to-kingdee). The connection test checks its grants.

An order's payment terms name a `settlements` row and the writer
sends its code. IDs and business rules must be
verified for each account set; there are no guessed exchange, employee or payment-term mappings.
`fromMonthEnd: true` selects the configured month-end rule: zero days means current month-end, and any
positive term means next month-end (including both 30 and 60). It does not add days to month-end.
A counterpart using a different rule needs its own verified rule binding.

## Reads without CDC

Parties, products and warehouses use the native `FModifyTime` markers on their actual master and
joined detail rows. The effective marker is the greatest dependency marker. SQL's type metadata
must confirm each declared marker is a native eight-byte rowversion, including a marker exposed
through a view. `FNumber` is a display number; stable master identities use `FItemID`.

Contacts follow the same markers on `t_Item`, `t_Organization` and `t_Supplier`, and packaging those on `t_Item`. The one
contact on a customer or supplier master (`FContact` → name, `FMobilePhone`, else `FPhone` → phone, `FEmail` → email) is
its party's primary contact; a blank `FContact` removes it. Settlement methods mirror `t_Settle`
(`FItemID` → `external_code`, `FNumber` → `code`, `FName` → `name`, `FDeleted` → inactive): one request first
fingerprints the table, and the feed lists it whole only when that moved. A Kingdee order whose
settlement code is not mirrored yet waits for it.

Each window captures `U = MIN_ACTIVE_ROWVERSION()` before fetching data and selects
`bookmark <= effective_marker < U`. The ceiling remains fixed across keyset pages. The engine
commits each page and its continuation together; only completion advances the saved bookmark to U.
An in-flight transaction cannot be skipped by advancing past its uncommitted marker. Failed reads,
invalid rows or failed model writes leave the last committed page position unchanged.

One SQL request returns the account identity and ceiling. Hourly, and on a feed's first poll, the same
request also returns the declared marker columns' metadata, which the cursor fingerprints; in between the
cursor keeps the fingerprint it last verified, and an account or fork that changed is still refused at once. A
projection or a Kingdee table that changed on the same account lists the feed again.
If a versioned feed has no unfinished window, no full listing is due, and its ceiling equals its bookmark,
the worker stops before querying business rows. A changed page needs the checkpoint and data requests. [SQL Server rowversion boundary](https://learn.microsoft.com/en-us/sql/t-sql/functions/min-active-rowversion-transact-sql)

This copies current state. It does not retain every intermediate edit as a transaction log would.
A master feed lists its tables once, when it begins or its projection changes; after that only rows whose marker
moved are read, and no periodic listing runs (the link is metered). A joined row's own marker is part of the
effective marker, so a joined edit is not missed. Kingdee's audited records are deleted softly and
arrive as moved rows; a master row removed outright stays as last read.

With read-committed snapshot isolation a poll completes while an update is open. On an account set using locking read
committed, a read can wait for the source writer. Include that account set’s isolation setting
and lock behavior in deployment acceptance. [SQL Server locking and row versioning](https://learn.microsoft.com/en-us/sql/relational-databases/sql-server-transaction-locking-and-row-versioning-guide?view=sql-server-2017)

Stock is an aggregate complete read of ICInventory by item, warehouse and batch, of rows with a non-zero
quantity: a spent lot leaves the listing. A product the listing leaves out has no stock as of that listing,
so its projection shows the shortfall. Unknown product prices, tax and units are not
invented; order entry requires the missing commercial values before confirming.

Owned orders are anchored by the `SEOrder.FUUID` (or `POOrder.FTplOrderID` / `POOrder.FUUID`) derived from the
order and its `source_order_key`. An order entered in Kingdee's own client may carry no UUID (a PO never does), so its
`FInterID` identifies it. Archive families are verified within the account set and branch; bill number
alone is never ownership. Header windows read only live versions (`FChangeMark=0`), and on cold start (`from = 0x0`)
only open orders (`FCancellation=0 AND FClosed=0 AND FStatus<>3`), beside the owned ones by identity.
`order_lines` uses a joinless UUID window (`headerUuidWindow`)
incrementally, and both `order_lines` and document-graph feeds (`transactions`, `source_payments`, linked `source_sales_lines`)
skip historical `[0x0, upper)` window scans on cold start (`skipInitialScan`), seeding their bookmark at
`MIN_ACTIVE_ROWVERSION()` and reading only owned local orders.
Lines are fetched by captured `FInterID`. Delivery and invoice lineage follows the physical source
order/entry references. Missing downstream documents become void only after a complete, verified
read of their order; they stay here.
No document links or PDFs are fabricated from SQL rows. Unaudited deliveries sync into `transactions` as
`draft` (excluded from delivered quantities, aging and `source_sales_lines`), and one un-audited in Kingdee becomes a
draft again. An unaudited invoice waits; one un-audited after it was read is held for review, and what was read stays.
Discovery returns only distinct document IDs. The reader then verifies headers and loads the
complete lines of issued documents. A header missing after discovery fails that observation.
An invoice may merge multiple deliveries of the same order line and lot; each of its items names the delivery it
bills (`<document>/<entry>`), and Sales Analysis follows a delivery to its invoices by that name. A document that also
covers other orders, or lines of no order, gives each order here its own lines.
A credit note that names the invoice it reverses rather than a delivery (how a month-end estimate is
taken back once the real invoice is issued) is read through that invoice, onto the same delivery lines.
The VAT invoice that replaces the estimate is entered by hand and names no source document
(`ICSaleEntry.FSourceTranType` 0): its line note is the SO number, with `-NN` the SO's NNth delivery. `noted-invoices.ts`
reads that note as the line's source where the SO is the invoice customer's own and one delivery, or one order line, fits
its product and quantity. Any other note leaves the line in account-wide reports only. KIS offsets the credit note
against the replacement and leaves the estimate to take the cash, so an order shows the true billing only with all three;
a `source_payments` offset names the document it was settled against (`offset_against`).
An ordinary invoice (普通发票, type 86 or 76) bills like a VAT one; its lines carry no amount with tax, so their
`FAmount` is the total. A purchase invoice's total is its net plus tax. A warehouse transfer (type 41) made from a receipt names it as a return does and is not read.
An amended SO or PO archives the version it replaces (`FChangeMark=1`) under the same bill number.

Financial reads discover distinct settlement IDs before loading the complete allocations.

- An invoice's settlements come from its own receivable or payable (`t_RP_Contact`): a settlement entry's `FInvoiceID`
  may name the other side of an offset, and an opening balance's an unrelated invoice.
- KIS stores every link twice, invoice→receipt and its mirror; only the invoice side is read.
- Each entry's own `FCheckAmountFor` is taken, in the invoice's own currency, foreign ones included. An invoice's
  entries add up to what KIS calls settled, whether several receipts or a credit note settled it.

Missing facts stay as inactive rows. An ambiguous allocation, an unsupported reversal or a settlement in another
currency than its invoice holds its order for review. A remaining balance of zero is never treated as proof of payment.
Owned feeds obtain account identity and source time in one request and finish on the last data page.
The committed cursor retains the database, recovery fork and branch after completion, so a later
poll against a different destination stops before reading document or order details.

Invoice-only Sales Analysis has a separate bookmark on the native `ICSale.FOperDate` header
rowversion. It copies issued sales-invoice and accrual lines from January 2025 with verified
standalone or invoice-source codes. The local row key uses `ICSaleEntry.FDetailID`. The same
row keeps its identity when the source audit or data changes. KIS saves an invoice whole, so a line
change moves its header, and a line the saved invoice no longer has becomes inactive. Dates come from the
invoice. A later red line retains its signed values in its own month. Rows without a shipment
remain report facts with no local order, lot cost, booked freight or commission basis.
Displayed amounts use the invoice denomination. Verify base-currency reconciliation and the
linked portion of mixed-source invoices against the connected account set.

For Delivery date, opt in to `deliveryCostAccount` with the verified database and recovery-fork
identity and the account-set base currency. The connection test validates the projection with
an empty ID set. The linked sales-analysis feed reads `ICStockBillEntry.FAmount` on the same
bounded page as each issued delivery line. Switching the account on, or to another account, reads every
owned order's documents once more, as the feed's first read did, so deliveries already read gain their cost. It stores the precise amount and its currency once
on the shipment fact. An invoice fact carries the same amount prorated to its billed quantity, so
Invoice date shows the cost in the invoice's month without counting the delivery twice. Invoices that bill more than
was delivered carry no cost. A source null stays unknown. Sales Analysis and its export present delivery cost in that currency. Margin
is in the cost's currency: a sale in another currency converts its booked net at the exchange rate on
its Kingdee order, and stays unknown without one. It also needs billed net and any freight that the
order's freight treatment deducts. Finance
and Commercial Managers read booked cost through Fuselage's full output. The scoped Sales and
Procurement output excludes the booked amount and denomination. The delivery document, receipts
and quote floor use their existing fields.

Account-wide Aging uses `t_RP_Contact.FRemainAmount` in the verified base currency. It keeps the
AR contact ID, customer and business date, and for an invoice its settlement method (`t_Settle`)
and first delivery date, which the entries view shows. It restores past balances by adding signed
`t_RP_NewCheckInfo` movements dated after the selected cutoff. Cutoffs start on 31 December 2024. Open and recently settled invoice and receipt positions include opening invoices, credit
notes and unapplied cash. An invoice falls due by its earliest open plan date, then the last plan date, then the AR
contact date; only one with none of them falls due by its settlement method's rule.

The first read, and one after the account, base currency or exclusions change, lists the kept ledger
whole in bounded pages and publishes it only if a second checkpoint matches the first. After that the
ledger is kept current an open item at a time. Each run asks one checkpoint: the rowversion
ceiling, the guards, and for 64 buckets of open items (by id) their count, id and due-date sums and
remaining balance, and the count, date sum and amount of their dated settlements, all computed in SQL.
Then:

- open items whose own row, invoice (`ICSale.FOperDate`), customer (`t_Organization.FModifyTime`) or a
  delivery the invoice bills (`ICStockBill.FOperDate`) moved since the bookmark are read by id and merged
  (when the ceiling equals the saved bookmark, the `moved` query is skipped outright);
  one that no longer counts (paid before 2025, deleted) leaves the report;
- a bucket whose sums still disagree with the merged entries is read again whole: this catches what moves
  no rowversion, such as an edited due plan, a settlement's date or an open item deleted outright;
- when nothing moved and every bucket agrees, the run reads and writes nothing.

Purchase Listing (`source_purchase_orders`) follows the same principle at monthly grain: a single checkpoint
returns a global digest alongside per-period (`YYYY-MM`), masters, and expenses digests. When the global digest
matches, the run exits after that one request; when only PO/receipt/invoice/payment rows in specific months moved
(and masters/expenses digests are unchanged), only the dirty `YYYY-MM` period(s) are queried from `POOrderEntry`
and invoice-number projections, then verified against a second checkpoint before publishing only changed periods.

A ledger of more than 5,000 items is stored in eight shards, and only a shard with such a change is written. More than
5,000 moved items between two runs read the ledger whole instead. An undated settlement, an
unclassified balance or a failed account pin retains the previous snapshot. The atomic publish limit is
5 MiB. A renamed settlement method shows on an invoice when that invoice next moves.

Aging uses the local account snapshot for enabled ledgers once it has been published. Linked
transaction and payment rows remain the evidence on their orders. Other ledgers and order-scoped
users use the linked calculation. For an account snapshot, the report can show the original
open-invoice buckets or estimate allocation using unapplied cash and credits. The estimate nets a credit note first:
against what Kingdee offset it with after the cutoff, else the invoice it reverses or the one that replaced it. The
rest, with unapplied cash, goes to the oldest due invoice first, puts invoices with no due date last and breaks ties
by numeric Kingdee contact ID. An invoice with no due date ages as undated. Both views show the
actual signed net receivable (owed, or in credit), and the estimate leaves invoice and payment facts intact.

### Stock availability

One calculation, the projection (`src/lib/projection.ts`), feeds the Stock tab, each product's sheet, the Delivery plan on
the Orders page (the timeline, and what is at risk), an order's own Impact tab, the reservation rules and the daily checks. It keeps nothing: it is worked
out from the stock, the open order lines and what is reserved, so the same inputs always give the same answers.

It starts today. A sale or a purchase whose date has passed is not counted, nor is what it had reserved: Kingdee's stock
already holds what became of it. One that is still not fulfilled is listed as overdue under **At risk**
(`src/lib/delivery-risks.ts`), and whoever it belongs to hears of it every morning, until it has a new date or is
closed.

For each product, over all regions:

1. Take Kingdee's stock, less what is reserved.
2. Walk the sales lines that still want goods by day, then by when they were placed. One with no date counts first, as
   due today. Only the day counts: what arrives on a day can go out that day.
3. Keep two running totals: the goods there by that day (step 1 and every purchase due by then) and the goods wanted so
   far. What stays of the walk is one step for each day on which something moves; any day asked for is looked up there.
4. A delivery is **OK** when the first total covers the second, and it names what it leans on: stock, or the purchase
   that covers it. Otherwise it is **short** by the difference, at most its own quantity, until the purchase that covers
   it.

A sale counts for what is still to ship from the moment it is saved, waiting for approval or not. A purchase counts once
it is in Kingdee, and never without a date. An order Kingdee holds and the workspace does not counts from
`source_stock_commitments`. A row that cannot be placed is never dropped in silence: a product the workspace does not
know and a line of no quantity are listed under **To fix**, and a quantity in a unit that cannot be read leaves its whole
product unknown.

**Reserving.** `order_lines.reserved` keeps goods that are in stock now for a sales line, in the region its order ships
from (its warehouse's group, or the warehouse itself). It counts while the line's batch is dated today or later.

`Available = Kingdee's stock − reserved − due today and not reserved`, region by region.

- A write may leave more reserved in a region than it found only out of what is Available there, with Kingdee's stock
  read within **Max age of stock data**. A write that leaves no more (a Give, a Release) needs nothing Available.
- Only the order's own salesperson lets go of what it reserves. A Release takes effect at once; a Reserve or a Give by a
  salesperson goes to a manager, counts as it stands meanwhile, and must still fit Kingdee's stock when it is approved.
- A reservation ends with what it rests on: goods that left on an audited DO come out of it first; a smaller quantity,
  a closed line, an archived or ended order, a warehouse in another region and a new date on a batch whose date had passed let it go.
- No order save is refused for stock. Purchases never count for a reservation.

**In Kingdee.** Where the connection's `stockLocks` is on, `kingdee_stock_locks` writes each reservation as Kingdee's own stock lock (`t_LockStock` for the SO row,
lot by lot, with the SO row's lock mark), the rows Kingdee's Lock function writes, and keeps them equal to the
reservations. The Kingdee program then refuses the audit of a stock bill that would leave a lot below what is locked
there. Nothing is added to Kingdee's database, and the database itself refuses nothing: the stop is in the Kingdee
program.

Before today there is no projection but the stock itself: `stock_balance_history` holds what Kingdee's books say was
there at the end of each day, one row for each product, region and day on which it changed. Kingdee's books go by the date
written on a document (`FDate`), not by the day it was audited (`FCheckDate`), and a document audited today may be dated
weeks back. So a past day can change, and `src/integration/kingdee/stock-days.ts` works every day of the last 92 out anew
at each read, every 15 minutes: the stock now, less every audited document dated after the day. A document added, dated
back, undone or deleted since is in that sum by itself. Only the days that come out different are written, and an
unchanged answer is not even sent (its fingerprint is compared in Kingdee's database). Stock and documents are read as
one moment: if a row version moved meanwhile, the read is made again. A document type whose direction has not been
verified stops it. A page shows a day once a read made after its end has completed (`knownThrough`).

Set `stockAvailabilityAccount` to the verified database and recovery-fork identity on one ledger
per account set. The connection test checks the open-order projection and account without loading
business rows. The five-minute reader groups source lines by branch, order and item before transfer.
SQL Server hashes that exact result and sends the groups only when the result or local warehouse
attribution changes. Each transfer is bounded to 10,000 groups and 1 MB of source JSON. The local
snapshot stores quantities per product and warehouse with the orders behind them, and no customer or price. A failed
poll keeps the previous snapshot.

An order line's warehouse comes from its Trade Operations order (KIS order lines name none); an open order
without one is counted for its product and cannot reserve. The figures are blank before the first stock read and where
units disagree. **Stock as of** is highlighted once the last read is older than **Say that stock is out of date after** (Trade
configuration → Reminders, default 30 minutes); from then nothing more is reserved until the next read. The two feeds publish on
their own schedules. They provide an inventory estimate for planning and can differ while Kingdee
posts a shipment and the next reads catch up.

### Stock cost under a pricing floor

`stockLotCostAccount` opts one verified ledger per account set into a read of audited, non-cancelled
purchase receipts. The query groups `ICStockBillEntry` type 1 receipts by item and batch and limits
the payload to lots that have positive on-hand rows. Each costed batch needs a positive received
quantity and amount, a valid business date and one purchase unit price across its receipts. A red
receipt or mixed purchase prices leave that batch unpriced. The first purchase receipt supplies the
batch date. The source sends the complete bounded result only when its fingerprint changes.

A proposed pricing floor is compared with the weighted average cost of the stock that remains
(`averageLotCost`): each lot's own cost, or its purchase price where Kingdee gives none. A lot without either, an
incompatible unit or another currency withholds the average. Configuration, Finance and Commercial Managers can read
the purchase basis. The comparison is advisory: it changes no stock, approval or document, and an outbound booked
amount can differ from the receipt price.

### Link budget and geographic latency

Incremental reads fit a narrow link when measured change volume and competing traffic leave headroom. Sequential SQL
requests and TLS setup add round trips even with small responses, so measure the actual path's p95 latency and loss
alongside payload bytes and reconciliation duration. The stock feed reads a full lot aggregate, and the order and
finance feeds read whole families with their linked evidence. A document's lines are all read, the unrelated ones too,
so a mixed document cannot look complete.

## Writes

What an order's write sends, and what comes back, is [the order lifecycle](0005-kingdee-order-lifecycle.md). This is how
it reaches Kingdee.

The `orders` `kingdee` sync mirrors the header (`kingdee`: FInterID, bill number, version, audit/void and
closed state, exchange rate) and the `order_lines` one its entries, bound by `source_entry_id`. Each read
row carries a content hash as its `$version`; an unchanged order is skipped. A write acknowledges only
the order's identity (`$id`), so the next read brings back what Kingdee holds (version, audit
state, entry ids) as the same values, never as a change that bounces back.

A new order's write creates its SO or PO; a later one reads it first. Several local changes before the write runs
are sent as one change of the latest terms, so it lands whole or not at all. A change refused as it is saved, with no
write: on an order Kingdee voided or closed, to an audited PO, and a quantity or a removal below what shipped. A line
write that meets a Kingdee header the read has not brought in yet waits for it.

An SO created in Kingdee is priced as its clerks priced it: with tax when every line's price with tax has at most four
decimals, else without. Its lines keep Kingdee's own net, tax and total.

Linking creates the order header and its entries in `SEOrder` and `SEOrderEntry` for sales, or `POOrder` and
`POOrderEntry` for purchases. By default the order awaits audit in Kingdee. With the relevant approval setting
enabled, the same transaction writes `FStatus=1`, `FCheckerID` and `FCheckDate`. Existing drafts keep their status.
Each line's delivery date (`SEOrderEntry.FDate` and
`FAdviceConsignDate`; `POOrderEntry.FDate`) is the domestic delivery date or the last day of the foreign shipment window. It defaults to the order date
when unspecified, and is sent with the order and whenever it changes here.
One serializable SQL batch takes a transaction-owned application lock, allocates the numeric
FInterID through ICMaxNum, and writes the complete header/line set. Retries use the original sales `FUUID` or purchase `FTplOrderID`
independently of the nonunique bill number. A missing previously linked order stops the write. A retry verifies the written
source header, line cardinality and financial values before acknowledging the existing order.
A lost response therefore retries the same order rather than creating a duplicate.

Amendments use the existing Kingdee SO lineage. The source batch verifies the expected current
version and lines under lock, preserves the previous source header/lines as an amendment archive,
increments FVersionNo and updates the permitted live lines. A header change and
a quantity below existing fulfillment are refused before committing. A newer source version than
the one just read is a conflict, never permission to overwrite a direct Kingdee edit. Each
amendment records a change cause naming the order and its target lines, so a replay after a lost
response recognises its own amendment.

Kingdee stamps a header and never its lines, so a write of lines or notes alone moves the header's rowversion too.

Deliveries and invoices attach to the order whose SO they reference and to the order line bound to
their SO entry. Source change timestamps are retained as the source's raw local value; observation
timestamps are UTC instants. The connector does not invent a timezone or historical approval time.

A failed delivery preserves the local order and its lines. Fuselage keeps the queued payload and
idempotency key across a temporary SQL failure and retries roughly every minute while the
verified connection is active. Inbound SQL reads retry on their usual schedule after a temporary
failure. Restoring the network is sufficient for these failures. A refused SQL write names its reason on the
record, and Kingdee's terms [come back](0005-kingdee-order-lifecycle.md#when-kingdee-refuses). Use **Replay dead letters** in Settings →
Integrations → Kingdee → Sync after fixing a source prerequisite, or **Retire write** for a write
that should not run. Retiring retains its original payload, error, operator and retirement time,
marks it skipped and releases later writes. It neither cancels an in-flight SQL request nor undoes
an accepted remote write.

If a document poll runs before the order's SO read catches up, it reports `documentReview`, keeps the order's
evidence and reads it again once the order is issued; it does not attempt an invalid document upsert or reconcile
rows as absent while waiting.

Unsupported source documents and credit settings fail explicitly. They must not fabricate empty successful results.

## Before connecting an account set

Account sets differ. Read each of these on the target (read login) before enabling the feed or write that depends on
it.

| Check                          | Query or step                                                                                                                                                                                                                    | Why                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine and level               | `SELECT @@VERSION, compatibility_level FROM sys.databases WHERE name = DB_NAME()`                                                                                                                                                | An engine before 2016 has no `FOR JSON` and no `HASHBYTES` over 8,000 bytes, so every read stops.                                                                                                                                                                                                                                                    |
| `SEOrder` defaults and `FUUID` | `sys.columns` (nullability, default) for `FVersionNo`, `FUUID`, `FChangeMark`, `FCancellation`, `FClosed`, `FStatus`; `SELECT COUNT(*) FROM dbo.SEOrder WHERE FUUID IS NULL`                                                     | The writer sends `FVersionNo='000'`. An order with no `FUUID` is identified by its `FInterID`, imported and linked like any other.                                                                                                                                                                                                                   |
| `ICOrderAlter` widths          | `sys.columns` for `ICOrderAlter`                                                                                                                                                                                                 | The change cause is cut to `FChangeCauses` keeping its tag; a column under 19 characters refuses amendments.                                                                                                                                                                                                                                         |
| Order-line columns             | `sys.columns` for `SEOrder`, `SEOrderEntry`, `POOrderEntry`: the packaging, purchase order and customer order columns `bills.ts` names                                                                                           | They are custom columns. The order feeds read them, so a missing one fails every read of orders.                                                                                                                                                                                                                                                     |
| Purchase columns               | `sys.columns` for `POOrder`, `POOrderEntry`, `ICPurchase`, `ICPurchaseEntry`: `FUUID` / `FTplOrderID`, `FDeptID`, `FBillerID`, `FSettleID`, `FSettleDate`, `FCess` vs `FTaxRate`, `FTaxAmount`, `FAuxTaxPrice`, `FBrNo`          | The schema is detected at run time (`submission.ts`, `order-source.ts`): KIS's `POOrder` has no `FUUID`, so a PO correlates by `FTplOrderID` (`nvarchar(100)`), carries the full KIS header and entry fields (`FPOStyle=252`, `FAreaPS=20302`, `FPlanMode=14036`, `FMrpAutoClosed=1`) and keeps its VAT rate in `POOrderEntry.FCess` (`FTaxRate=0`). |
| Settlement placement           | `SELECT k.FType, ce.FType, ce.FType_SRC, COUNT(*) FROM dbo.t_rp_CheckEntry ce JOIN dbo.t_RP_NewCheckInfo k ON k.FInterID=ce.FInterID GROUP BY k.FType, ce.FType, ce.FType_SRC`                                                   | The payment feed reads the invoice side of each link, under its receivable (`FType` 3) or payable (4); another placement holds payments for review.                                                                                                                                                                                                  |
| Order-line units               | `SELECT e.FUnitID, d.FUnitID AS base_unit, COUNT(*) FROM dbo.SEOrderEntry e JOIN dbo.t_ICItem d ON d.FItemID=e.FItemID GROUP BY e.FUnitID, d.FUnitID`                                                                            | Lines read `FQty` in the base unit. A line entered in a pack unit (25kg/包) would carry the pack's name and price beside a base quantity.                                                                                                                                                                                                            |
| Credit control                 | `SELECT FValue FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey='CreditEnable'`; `SELECT FCreditControl, FMainAmtCustom, FRangeCustom FROM dbo.ICCreditOption WHERE FGroupID=2`; `SELECT COUNT(*) FROM dbo.ICCreditObject` | `kis-sales-out-v1` needs `CreditEnable=1`, one group-2 option with `FCreditControl=2`, and SELECT on `t_Log`.                                                                                                                                                                                                                                        |
| Rowversion indexes             | `sys.indexes` on `SEOrder.FOperDate`, `ICStockBill.FOperDate`, `ICSale.FOperDate`, `t_RP_Contact.FModifyTime`                                                                                                                    | Without them each window scans its table on the server. It costs ERP CPU, not link bytes; adding an index is the account set owner's decision.                                                                                                                                                                                                       |
| Collation                      | `SELECT DATABASEPROPERTYEX(DB_NAME(), 'Collation')`                                                                                                                                                                              | Text columns may be `varchar` in GBK.                                                                                                                                                                                                                                                                                                                |

## Local validation

Template tests cover SQL calls, mappings, rowversion windows, continuation validation, verified submissions, source
lineage and financial ambiguity guards. `fuselage test` runs no SQL Server, so a changed query is tried against a
Kingdee test account set before release.

Next: [Kingdee order lifecycle](0005-kingdee-order-lifecycle.md)
