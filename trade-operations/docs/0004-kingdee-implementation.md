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
raised, so every statement here is valid at 100: no `TRY_CONVERT`/`TRY_CAST` (110) or `OPENJSON` (130). Confirm the level with `SELECT @@VERSION, compatibility_level FROM sys.databases WHERE name = DB_NAME()`.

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

| Direction           | Supported behavior                                                                                                                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Kingdee → workspace | Masters, orders, deliveries (unaudited ones as `draft`), invoices, payments, stock, receivables, payables, credit and sales facts.                                                                                                             |
| Workspace → Kingdee | Linked SOs and POs, written audited, their changes and line notes, void and close; opted in, credit limits and the DOs an approved credit release lets through.                                                                                |
| Ownership           | [The order lifecycle](0005-kingdee-order-lifecycle.md) says who owns each part of a linked order. A delivery (`ICStockBill`) is written only when an approved credit release audits it. Workspace profile fields survive a master's next read. |

## Credentials and repeat deployment

Pair each Kingdee integration instance with its own SQL connection string in the native credential
fields. Use the approved network endpoint and the database and login for the on-premises account set.
Fuselage tests the account-set bindings before displaying Connected. For parties, contacts, products,
warehouses, stock and settlement methods it checks the required tables and markers, then executes the
sync projection with `TOP 0`. SQL Server validates the columns and SELECT permissions without returning business rows.
Unpaired, paused and failed-test
instances do not run source reads or deliver queued changes. Administrators see the ledger state in
Settings → Connections → Integrations. Use Test connection on previously paired
instances to run the stronger check.
Fuselage seals credentials on the host. A ledger that only reads uses a login with `db_datareader` or explicit SELECT
on the mapped tables; its inability to write is a load-bearing control, not a convenience. One that writes adds only
the object and column grants its enabled operations need, never `db_datawriter` or `db_owner`.
Creating an order inserts the SO or PO and its lines and updates the allocator (`ICMaxNum`). A change needs SELECT,
INSERT, UPDATE and DELETE on the order's lines and UPDATE on its header; an amendment of an audited SO or PO also needs
SELECT and INSERT on the change log (`ICOrderAlter`).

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

For the sales and purchases reports and commission, enter the same form of identity in **Verified SQL account for
ledger-wide invoice analysis** on one ledger per account set, and test the connection. It reads every audited
delivery, receipt and invoice line of the account set into `trade_lines`, those from outside Trade too, because
`ICSale` has no branch column. Use it only on a ledger whose Finance and Commercial Manager roles may see all of the
account's invoices. A blank value stops the feed and keeps what was read.

Purchase orders are orders. Set **Verified SQL account for purchase documents** on one ledger per account set and test
the connection: the `kingdee` syncs on `orders`, `order_lines`, `transactions` and `source_payments` then treat a PO
(`POOrder`, 71) as they treat an SO, with receipts (`ICStockBill` 1) as its deliveries, purchase invoices (`ICPurchase`)
as its invoices and AP payments as its receipts, and the balances and trade lines read the purchase side too. Like a
sales order, a PO is written only while **Verified SQL account for order writes** is also set, and to the same account.
**Verified SQL account for purchase listing** adds a purchase ledger's own list (`source_purchase_orders`), with the
customs duty and import VAT it shares out over the lines.

For balances, set **Verified SQL account for receivables aging** and **Verified SQL account for payables aging** to the
one verified account identity, on one ledger per account set, and set its verified base currency. Apply **Verified
legacy AR contact exclusions** (and the AP ones) only to entries approved by that account's finance team. Exclusion
identifiers belong to the selected account set; start with an empty list and configure only the entries that its
finance team has verified. Finance, Commercial Managers, `sales_all_orders`, and `procurement_all_orders` read every balance;
plain `sales` reads its own orders' and plain `procurement` reads purchase orders'.

A linked order retains the configured account and branch (`write_target`). A write
authorized for a different account or branch cannot run against the new destination. Clear the field to stop outbound writes. Review old or unpinned queued
orders individually before enabling writes. Both the lookup and the final SQL transaction check
the destination identity before reading commercial bindings or mutating anything. A restored
database or changed recovery fork requires review.

Writes additionally require `billerId` (the logistics person's, else the salesperson's, `user_profiles.kingdee_biller_id` goes before it), the
salesperson's `kingdee_employee_id` and `kingdee_department_id` in `user_profiles`,
`currencyBindings` (ISO currency to source ID and base flag) and
`settlementRules` (source settlement number to credit days/month-end rule, which also dates an invoice due). Optional
write toggles:

- Manager approval in Norbital does not write to Kingdee. The subsequent explicit link writes a new SO or PO already audited. The connection checks the configured `approverId` (or the biller) against `dbo.t_User`. Purchasing requires matching verified purchase and write accounts.
- `directWriteCreditLimit` (bool, default `false`): an approved credit release audits each of its DOs, and raises the limit by what is needed where that was agreed, in one transaction a DO ([credit](0002-integration.md#limits-written-to-kingdee-and-the-do-audited)). The connection test checks every grant it takes.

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
(`FItemID` → `external_code`, `FNumber` → `code`, `FName` → `name`, `FDeleted` → inactive), without Kingdee's `*` row (`FItemID` 0): one request first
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
so its projection shows the shortfall. Unknown tax rates and units are not
invented; order entry requires the missing commercial values before confirming.

Owned orders are anchored by the `SEOrder.FUUID` (or `POOrder.FTplOrderID` / `POOrder.FUUID`) derived from the
order and its `source_order_key`. An order entered in Kingdee's own client may carry no UUID (a PO never does), so its
`FInterID` identifies it. Archive families are verified within the account set and branch; bill number
alone is never ownership. Header windows read only live versions (`FChangeMark=0`), and on cold start (`from = 0x0`)
only open orders (`FCancellation=0 AND FClosed=0 AND FStatus<>3`), beside the owned ones by identity.
`order_lines` uses a joinless UUID window (`headerUuidWindow`) incrementally, and on cold start skips the historical
`[0x0, upper)` window scan (`skipInitialScan`), seeding its bookmark at `MIN_ACTIVE_ROWVERSION()` and reading only owned
local orders. Lines are fetched by captured `FInterID`. An amended SO or PO archives the version it replaces
(`FChangeMark=1`) under the same bill number.

### How Kingdee keeps bills and money

An order is an agreement. Goods move on a stock document made from it, a bill follows the goods, and money is matched to
the bill. Only the bill and the money are in the receivables and payables (`t_RP_Contact`).

```text
  SALES      SEOrder (81) --> ICStockBill (21, delivery) --> ICSale (80 VAT, 86 ordinary) --------+
                                                                                                   v
                                                                          t_RP_Contact: one row a bill or a payment
                                                                          FRemainAmount = what is still unpaid
                                                                                                   ^
  PURCHASE   POOrder (71) --> ICStockBill (1, receipt) ----> ICPurchase (75 VAT, 76 ordinary) -----+
                                     \--> ICExpenses (duty, import VAT, freight) -------------------+
                                                                                                   |
  MONEY      t_RP_NewReceiveBill (receipt, payment, advance, refund) -----------------------------+

  A match    t_RP_NewCheckInfo, with its two sides in t_rp_CheckEntry: a bill with money, or a bill with a credit note
```

| What it is                     | How Kingdee keeps it                                                                                                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A bill paid at once or ahead   | An ordinary bill whose row is matched in full to an advance or to a receipt of the day: nothing is left on it                                                                                      |
| A credit note (红字发票)       | The same tables, with `FROB` −1 and negative quantities and amounts. Its lines name the bill they take back, or a return, or nothing when it was typed in. Its `t_RP_Contact` amount is below zero |
| An extra charge (a debit note) | No table of that name. A supplier's duty, import VAT or freight is an expense bill (`ICExpenses`), a payable of type 2, shared out over the receipts it belongs to by `ICHookRelations`            |
| A refund of money              | A `t_RP_NewReceiveBill` of its own (`FClassTypeID` 1000015 from a customer's side), not a credit note                                                                                              |
| When a bill falls due          | The bill's plan: `t_RP_Plan_Ar` or `t_RP_Plan_Ap`                                                                                                                                                  |
| Goods received and not billed  | One balance in the general ledger (2202.03) for the whole account set, with no order and no due date                                                                                               |

Two habits of its tables decide how they are read. A purchase bill line leaves `FAllAmount` at 0, so its total is net plus
tax. And `t_rp_CheckEntry` holds each match twice, once from each side.

**What payables aging shows, stage by stage.** An order placed is a commitment and is not in it. An advance paid to a
supplier stands as money in hand, not as a bill. Goods received before the bill are in the one figure **Not yet
invoiced**. The bill enters the buckets by its plan's due date, and leaves once it is matched in full. Kingdee keeps no
payment date on a purchase order line, so **Include unaudited / unlinked POs** in Payables aging works one out for what is ordered
and not yet billed: its delivery date plus the supplier's payment terms (`buildUnbilledOrderEntries` in
`src/service/accounts/+service.ts`). Nothing of it is stored, and it is off at first, so the figures match Kingdee's books.

### Documents, payments, balances and trade lines

These four are books read month by month ([integration](0002-integration.md#month-by-month)). Each asks one checkpoint
of every month's sums and reads again only a month whose sums moved.

**Documents** (`documents.ts`) are each order's deliveries, receipts, returns, invoices and credit notes, audited or
not, by document date. Kingdee stamps the order line on every document made from it, however many steps on
(`FOrderInterID`, `FOrderEntryID`), so a line names its order directly. A document that also covers other orders, or
lines of no order, gives each order here its own share. An unaudited document lands as `draft`, and a delivery counts
as delivered only once `issued`; one un-audited in Kingdee becomes a draft again, and a cancelled one `void`. A document that no longer names an order is told
`void`. Some old orders have two lines of one number: a delivery is matched to the line with the same goods
(`OUTER APPLY (SELECT TOP 1 … ORDER BY item match)`), and the second is held as `<number>:<goods>`. No document links or
PDFs are fabricated from SQL rows.

An invoice may merge several deliveries of the same order line and lot; each of its items names the delivery it bills
(`<document>/<entry>`). A credit note that names the invoice it reverses rather than a delivery (how a month-end
estimate is taken back once the real invoice is issued) is read through that invoice, onto the same delivery lines.
The VAT invoice that replaces the estimate is entered by hand and names no source document
(`ICSaleEntry.FSourceTranType` 0): its line note is the SO number, with `-NN` the SO's NNth delivery. `noted-invoices.ts`
reads that note as the line's source where the SO is the invoice customer's own and one delivery, or one order line,
fits its product and quantity. An ordinary invoice (普通发票, type 86 or 76) bills like a VAT one; its lines carry no
amount with tax, so their `FAmount` is the total. A purchase invoice's total is its net plus tax. A warehouse transfer
(type 41) made from a receipt names it as a return does and is not read.

**Payments** (`payments.ts`) are what settled each order's invoices, by settlement date. Its `external_code` is
`<receipt|payment>:<check>`, with `:<receipt|offset>` when several receipts or an offset settled it and `:<order>` when
the invoice is split between orders. `allocations` holds what it settled of each invoice line, which commission reads.

- An invoice's settlements come from its own receivable or payable (`t_RP_Contact`): a settlement entry's `FInvoiceID`
  may name the other side of an offset, and an opening balance's an unrelated invoice, so only entries where
  `t_RP_Contact.FInvoiceID = FBillID` are read.
- KIS stores every link twice, invoice→receipt and its mirror; only the invoice side is read.
- Each entry's own `FCheckAmountFor` is taken, in the invoice's own currency, foreign ones included. An invoice's
  entries add up to what KIS calls settled, whether several receipts or a credit note settled it. A receipt with an
  exchange adjustment, and a refund, are read like any other.
- A payment no longer matched becomes inactive. A remaining balance of zero is never treated as proof of payment.

**Balances** (`accounts.ts`, `account_entries`) are every audited `t_RP_Contact` entry of both sides, kept by its
accounting date (`FFincDate`): invoices (type 3 for customers, 4 for suppliers), supplier expenses (2), receipts (5) and
payments (6) that are still open or were settled since 1 January 2025. Each keeps its party, reference, order, due date,
settlement method, first delivery, salesperson or buyer (`FEmployee`, named by `t_Emp`; Kingdee copies it from the
invoice's `FEmpID`, and it is empty on some opening balances), what is left (`FRemainAmount`, in the verified base
currency), every dated settlement (`t_RP_NewCheckInfo`), the invoice it reverses and Kingdee's own offsets. An invoice
falls due by its earliest open plan date, then the last plan date (then, for a sale, the AR contact date); only one with
none of them falls due by its settlement method's rule. The month-end balance of GL 2202.03 (goods received and not yet
invoiced) is kept from December 2024 as an `accrual:<month>` row. Each month's checkpoint carries the count, id sum,
remaining, due dates, latest `FModifyTime`, latest invoice `FOperDate` and settlement sums, so an edited due plan, a
settlement's date or an entry deleted outright moves its month. Entries of a kind the read does not know, and
settlements with no date, are counted (`accountsIncomplete`), never dropped in silence.

The reports restate any day from 31 December 2024 on: a past balance is what is left now plus what was settled after
that day (`src/service/accounts/+service.ts`). Each credit note is taken off the invoice it belongs to, in this order:
Kingdee's recorded offsets; the invoice it reverses (unless that was a month-end estimate); the one standalone VAT
invoice of the same amount within 45 days, else several that add up exactly; the reversed invoice as a fallback; the
same order. What is left of the credits, with receipts no invoice names, pays the oldest due first, invoices with no due
date last. Each invoice keeps which of them it was paid with, the oldest first. **Receipts and credits: Not taken off** shows each invoice as
billed. Both show what the party owes in all, which is the same either way.

**Trade lines** (`trade-lines.ts`, `trade_lines`) are every audited delivery, receipt and invoice line of the account
set, sales and purchases alike. A delivery is worth what its order line sells it at; an invoice line is dated by its
accounting date. A credit note's goods are those of the invoice it corrects, and a hand-entered line's those its note
names. Where `deliveryCostAccount` names the same verified account, each delivery carries Kingdee's own cost
(`ICStockBillEntry.FAmount`) and each invoice line that cost shared out by quantity; margin is in the cost's currency,
converting a sale in another currency at the exchange rate on its Kingdee document. Sales reads its own lines through
the `commercial` query, which leaves cost and margin out. A line Kingdee has not costed yet is left out of the margin,
and counted.

### Stock availability

The projection and reservations are [their own document](0008-stock-projection-and-reservation.md).
What they read from Kingdee:

- **Stock** (`stock_snapshots`) is Kingdee's `ICInventory`, read whole when the connection's 5-minute check says it
  moved, in the same question as the deliveries that take from it.
- **Orders only Kingdee holds** (`source_stock_commitments`). Set `stockAvailabilityAccount` to the verified database
  and recovery-fork identity on one ledger per account set. The connection test checks the open-order projection and
  account without loading business rows. The read groups source lines by branch, order and item before
  transfer. SQL Server hashes that exact result and sends the groups only when the result or local warehouse
  attribution changes. Each transfer is bounded to 10,000 groups and 1 MB of source JSON. The local snapshot stores
  quantities per product and warehouse with the orders behind them, and no customer or price. A failed poll keeps the
  previous snapshot.
- **The stock of each past day** (`stock_balance_history`, `stock-days.ts`), on the same account. Kingdee's books go by
  the date written on a document (`FDate`), not by the day it was audited (`FCheckDate`), and a document audited today
  may be dated weeks back, or days ahead. So whenever a stock document or the stock moved, and on a new day, the read works every day of the stock month Kingdee has
  open (`t_SystemProfile`: `IC`, `CurrentYear` and `CurrentPeriod`), never fewer than the last 92, and those around a document dated ahead, out anew: the stock now, less
  every audited document dated after the day. A day before that is final, because Kingdee takes no document dated in a closed month. A warehouse holding goods has a row on
  the day each month opens, so a day is read from its own month alone. Only the days that come out different are written, and an unchanged
  answer is not even sent (its fingerprint is compared in Kingdee's database). Stock and documents are read as one
  moment: if a row version moved meanwhile, the read is made again. A document type whose direction has not been
  verified stops it. A page shows a day once a read made after its end has completed (`knownThrough`).

An order line's warehouse comes from its Trade Operations order (KIS order lines name none). The figures are blank
before the first stock read and where units disagree. The time of the last stock read is highlighted once it is older than
**Kingdee stock counts as out of date after** (Config → Reminders, default 30 minutes); from then nothing more is
reserved until the next read. The feeds publish on their own schedules and can differ for a few minutes while Kingdee
posts a shipment and the next reads catch up.

### Stock cost under a pricing floor

`stockLotCostAccount` opts one verified ledger per account set into a read of audited, non-cancelled
purchase receipts. The query groups `ICStockBillEntry` type 1 receipts by item and batch and limits
the payload to lots that have positive on-hand rows. A lot's cost is what was paid for it over what came,
across all of its receipts. A lot with a receipt Kingdee has not priced yet has no cost. The first purchase
receipt supplies the lot's date. The source sends the complete bounded result only when its fingerprint changes.

A proposed pricing floor is compared with the weighted average cost of the stock that remains
(`averageLotCost`). A lot without a cost, an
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
state, entry ids) as the same values, never as a change that bounces back. A batch (`order_groups`) is known by its
`source_key`, not by the date its lines are due on: a batch the read makes is known by that date, one made here by a key
of its own, and either keeps it when its date moves.

A new order's write creates its SO or PO; a later one reads it first. Several local changes before the write runs
are sent as one change of the latest terms, so it lands whole or not at all. The header, batch and line writes of one save
each send the whole order; the first lands it, and the others find Kingdee the same. A change refused as it is saved, with no
write: on an order Kingdee voided or closed, and a quantity or a removal below what shipped. A line
write that meets a Kingdee header the read has not brought in yet waits for it.

An SO created in Kingdee is priced as its clerks priced it: with tax when every line's price with tax has at most four
decimals, else without. Its lines keep Kingdee's own net, tax and total.

Linking creates the order header and its entries in `SEOrder` and `SEOrderEntry` for sales, or `POOrder` and
`POOrderEntry` for purchases. The same transaction audits it: it writes
`FStatus=1`, `FCheckerID` and `FCheckDate`.
Each line's delivery date (`SEOrderEntry.FDate` and
`FAdviceConsignDate`; `POOrderEntry.FDate`) is its batch's delivery date, or the order's. It defaults to the order date
when unspecified, and is sent with the order and whenever it changes here.
The other side's own order number (`party_order_no`) is the header's `FHeadSelfS0192` on an SO, where none is `-`, and
`FHeadSelfP0255` (供应商订单编号) on a PO, where none is empty; it is read and written both ways.
One serializable SQL batch takes a transaction-owned application lock, allocates the numeric
FInterID through ICMaxNum, and writes the complete header/line set. Retries use the original sales `FUUID` or purchase `FTplOrderID`
independently of the nonunique bill number. A missing previously linked order stops the write. A retry verifies the written
source header, line cardinality and financial values before acknowledging the existing order.
A lost response therefore retries the same order rather than creating a duplicate.

A change to an audited SO or PO amends it. The source batch verifies the expected current
version and lines under lock, preserves the previous source header/lines as an amendment archive,
increments FVersionNo and updates the live header and lines. A quantity below
existing fulfillment is refused before committing. A newer source version than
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
failure. Restoring the network is sufficient for these failures. The order SQL puts a code in front of the text of a
refusal the writer has to tell apart: `[locked]` where Kingdee holds the order in a state that takes no such change,
`[diverged]` where the order it holds is not the one sent. The person reads the text alone. A refused SQL write names its
reason on the record, and Kingdee's terms [come back](0005-kingdee-order-lifecycle.md#when-kingdee-refuses). Use **Try again** in Settings → Connections →
Integrations → Kingdee → Activity after fixing a source prerequisite, or **Stop trying** for a write
that should not run. Retiring retains its original payload, error, operator and retirement time,
marks it skipped and releases later writes. It neither cancels an in-flight SQL request nor undoes
an accepted remote write.

If a document's month is read before the order it names is here, the month is not counted as read: the feed reports
`monthsWaiting`, keeps what it had, and reads the month again; it does not attempt an invalid document upsert or
reconcile rows as absent while waiting.

Unsupported source documents and credit settings fail explicitly. They must not fabricate empty successful results.

## Before connecting an account set

Account sets differ. Read each of these on the target (read login) before enabling the feed or write that depends on
it.

| Check                          | Query or step                                                                                                                                                                                                                                 | Why                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine and level               | `SELECT @@VERSION, compatibility_level FROM sys.databases WHERE name = DB_NAME()`                                                                                                                                                             | An engine before 2016 has no `FOR JSON` and no `HASHBYTES` over 8,000 bytes, so every read stops.                                                                                                                                                                                                                                                    |
| `SEOrder` defaults and `FUUID` | `sys.columns` (nullability, default) for `FVersionNo`, `FUUID`, `FChangeMark`, `FCancellation`, `FClosed`, `FStatus`; `SELECT COUNT(*) FROM dbo.SEOrder WHERE FUUID IS NULL`                                                                  | The writer sends `FVersionNo='000'`. An order with no `FUUID` is identified by its `FInterID`, imported and linked like any other.                                                                                                                                                                                                                   |
| `ICOrderAlter` widths          | `sys.columns` for `ICOrderAlter`                                                                                                                                                                                                              | The change cause is cut to `FChangeCauses` keeping its tag; a column under 19 characters refuses amendments.                                                                                                                                                                                                                                         |
| Order-line columns             | `sys.columns` for `SEOrder`, `SEOrderEntry`, `POOrderEntry`: the packaging, purchase order and customer order columns `bills.ts` names                                                                                                        | They are custom columns. The order feeds read them, so a missing one fails every read of orders.                                                                                                                                                                                                                                                     |
| Purchase columns               | `sys.columns` for `POOrder`, `POOrderEntry`, `ICPurchase`, `ICPurchaseEntry`: `FUUID` / `FTplOrderID`, `FDeptID`, `FBillerID`, `FSettleID`, `FSettleDate`, `FCess` vs `FTaxRate`, `FTaxAmount`, `FAuxTaxPrice`, `FBrNo`                       | The schema is detected at run time (`submission.ts`, `order-source.ts`): KIS's `POOrder` has no `FUUID`, so a PO correlates by `FTplOrderID` (`nvarchar(100)`), carries the full KIS header and entry fields (`FPOStyle=252`, `FAreaPS=20302`, `FPlanMode=14036`, `FMrpAutoClosed=1`) and keeps its VAT rate in `POOrderEntry.FCess` (`FTaxRate=0`). |
| Settlement placement           | `SELECT k.FType, ce.FType, ce.FType_SRC, COUNT(*) FROM dbo.t_rp_CheckEntry ce JOIN dbo.t_RP_NewCheckInfo k ON k.FInterID=ce.FInterID GROUP BY k.FType, ce.FType, ce.FType_SRC`                                                                | The payment feed reads the invoice side of each link, under its receivable (`FType` 3) or payable (4); another placement holds payments for review.                                                                                                                                                                                                  |
| Order-line units               | `SELECT e.FUnitID, d.FUnitID AS base_unit, COUNT(*) FROM dbo.SEOrderEntry e JOIN dbo.t_ICItem d ON d.FItemID=e.FItemID GROUP BY e.FUnitID, d.FUnitID`                                                                                         | Lines read `FQty` in the base unit. A line entered in a pack unit (25kg/包) would carry the pack's name and price beside a base quantity.                                                                                                                                                                                                            |
| Credit control                 | `SELECT FValue FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey='CreditEnable'`; `SELECT FCreditControl, FCreditType, FMainAmtCustom, FRangeCustom FROM dbo.ICCreditOption WHERE FGroupID=2`; `SELECT COUNT(*) FROM dbo.ICCreditObject` | `kis-sales-out-v1` needs `CreditEnable=1` and one group-2 option with `FCreditControl` 2 or 3. `FCreditType=1` checks a DO at audit, without which none waits for a release. Auditing a released DO also needs write grants on `ICStockBill`, `ICInventory`, `SEOrderEntry`, `SEOrder`, `ICCreditInstant`, `ICCreditInstantEntry` and `t_Log`.       |
| Rowversion indexes             | `sys.indexes` on `SEOrder.FOperDate`, `ICStockBill.FOperDate`, `ICSale.FOperDate`, `t_RP_Contact.FModifyTime`                                                                                                                                 | Without them each window scans its table on the server. It costs ERP CPU, not link bytes; adding an index is the account set owner's decision.                                                                                                                                                                                                       |
| Collation                      | `SELECT DATABASEPROPERTYEX(DB_NAME(), 'Collation')`                                                                                                                                                                                           | Text columns may be `varchar` in GBK.                                                                                                                                                                                                                                                                                                                |

## Local validation

`bunx fuselage check` validates discovery, schema migration replay, SQL/policy `EXPLAIN` plans, static rules and types,
and `bunx fuselage verify` proves manifest laws and colocated TLA+ specs (`src/service/**/+verify.tla.ts`). Verification
runs no SQL Server, so a changed query is tried against a Kingdee test account set before release.

Next: [Kingdee order lifecycle](0005-kingdee-order-lifecycle.md)
