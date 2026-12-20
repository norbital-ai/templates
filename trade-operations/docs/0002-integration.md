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

Reads are the normal path. Writes are narrow: an order's SO or PO, and, where a ledger opts in, a customer's credit
limit. POs take part once the ledger's **Verified SQL account for purchase documents** is set; until then a PO stays
local. Who owns each part of a linked order, what a write sends and what a read brings is
[the order lifecycle](0005-kingdee-order-lifecycle.md).

### Feed cadence

| Feed                                               | Cadence | Mechanism                                                                              |
| -------------------------------------------------- | ------- | -------------------------------------------------------------------------------------- |
| Parties, contacts, products, warehouses, packaging | 10 min  | Master rowversions (`FModifyTime`), joined columns included                            |
| Settlement methods (`t_Settle`)                    | 10 min  | Full listing only when its fingerprint moves                                           |
| Orders and lines                                   | 5 min   | `SEOrder` / `POOrder.FOperDate` window, with the unaudited orders watched for deletion |
| Deliveries, receipts, invoices; payments           | 5 min   | Document header rowversions, with the `draft` deliveries watched for deletion          |
| Purchase receipt and invoice lines                 | 5 min   | Header rowversions (opt-in)                                                            |
| Stock (`ICInventory`)                              | 5 min   | Fingerprinted listing, as often as the deliveries that take from it                    |
| Sales lines                                        | 5 min   | Header rowversions                                                                     |
| Lot costs                                          | 15 min  | Fingerprinted listing                                                                  |
| Stock at the end of each past day                  | 15 min  | Fingerprinted: the stock, and the documents dated in the last 92 days                  |
| Open order commitments                             | 5 min   | Fingerprinted SQL snapshot (opt-in)                                                    |
| Credit position and credit releases                | 10 min  | Fingerprinted SQL snapshot, with an incremental `t_Log.FLogID` seek (opt-in)           |
| AR aging, AP aging, purchase listing               | 10 min  | Rowversion delta and bucket reconciliation; fingerprinted period snapshots             |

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

KIS stamps document headers, never their lines. The order feeds follow `SEOrder.FOperDate` and `POOrder.FOperDate`;
the delivery, invoice and receipt feeds follow `ICStockBill.FOperDate`, `ICSale.FOperDate` or `ICPurchase.FOperDate`
and the invoice's open item `t_RP_Contact.FModifyTime` from the header that moved to the SO or PO its lines name,
and read only those orders' documents. An entry edited without
its header being saved again would not be seen; KIS saves a bill whole.

A row that cannot be applied yet (an SO whose customer or settlement method is not synchronized, a document whose
SO is not audited) does not hold the bookmark. Its SO is kept by identity in the cursor, at most 500, and read
again when what it waits on changes here. The stock and settlement feeds list their tables whole, each only when
its fingerprint moved.

A feed whose projection changes (another column, another rule) lists again by itself. Only a different database, or
one restored from a backup, stops a feed for a person.

## 4. Why a network blip is safe

A network blip is an interrupted page, not a lost business fact. The design handles it in five places:

1. **Page + cursor are atomic.** A partial page never lands, and a cursor never runs ahead of its rows. After a
   reconnect the sync re-reads the same window.
2. **Upserts are keyed by source identity.** A page can be replayed without creating a second row: the key is
   `source` + `external_code`, `external_id`, `erp_id`, or the model's declared natural key. A repeat updates
   the same record.
3. **The source remains the idempotency authority.** A source order family is discovered by its owned `FUUID`
   before a bill number is trusted. A repeated observation updates source evidence; it does not create a second
   local agreement.
4. **Parents gate children.** A delivery or invoice waits for the issued source order counterpart; a payment
   waits for its owned invoice. The sync answers `attention`/`documentReview` and writes nothing of that order until
   the parent is present. It does not invent a missing link.
5. **Outbox, not fire-and-forget.** A write-back is queued in the transaction that changed the local record. The
   outbox freezes the committed image, retries, preserves order per record, records a dead letter, and only
   acknowledges after the source answers. A retry after an unknown outcome can therefore be resolved by source
   identity instead of guessing.

Kingdee voids, closes and archives audited documents in place, so they arrive as a moved row. KIS deletes an
unaudited bill outright, and a delete moves no rowversion: each feed's cursor watches the unaudited orders and
deliveries it read, at most 500, and one that is gone becomes `void` here with no listing and no extra round trip.
KIS also stamps a document and not a line taken off it: when a purchase document or an invoice is read again, the
lines it lost become inactive. Removed master rows are not searched for.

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

| Local table                | Source read (SQL Server)                                                                                                                                                                                                                       | Cadence / gate                                                                      | Surfaced as                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `parties`                  | `t_Item`, `t_Organization`, `t_SubMessage` (list 26), `t_Supplier`; opt-in write to `ICCreditObject`                                                                                                                                           | 10 min read + outbox write (when a credit target changes)                           | Partners list/record, partner profile and credit targets, order party picker                           |
| `products`                 | `t_Item`, `t_ICItem`, unit, brand (class 2038) and category (class 2037) `t_Item`                                                                                                                                                              | 10 min                                                                              | Warehouse products, order line picker, price book, reports                                             |
| `warehouses`               | `t_Item`, `t_Stock`, parent `t_Item`                                                                                                                                                                                                           | 10 min                                                                              | Warehouse tab, order warehouse picker, price group                                                     |
| `stock_snapshots`          | `ICInventory`, `t_ICItem`, unit `t_Item`; a lot's first receipt, arrival in its warehouse and last delivery from `ICStockBill`, `ICStockBillEntry`                                                                                             | 5 min; listed when its fingerprint moved                                            | Warehouse → Stock; availability                                                                        |
| `stock_balance_history`    | `ICInventory`, `ICStockBill` (`FDate`), `ICStockBillEntry`, `t_ICItem`, `t_Item`                                                                                                                                                               | 15 min; sent when its fingerprint moved                                             | Orders → Delivery plan; a product's past stock                                                         |
| `credit_snapshots`         | `ICCreditOption` / `ICCreditField` / `ICCreditObject`, `ICSale`/`ICSaleEntry`, `t_Rp_BegData`, `t_RP_ARPBill`, `t_RP_NewReceiveBill`/`t_rp_ARBillOfSH`, `ICStockBill`/`ICStockBillEntry`, `v_IC_CreditPlan_AR`                                 | 10 min, opt-in `creditPolicy` + `creditAccount`                                     | Partner limit, used, available, hold and observation time                                              |
| `credit_releases`          | `ICCreditOption`/`ICCreditField`/`ICCreditObject`, unaudited `ICStockBill` (21), full KIS exposure & `v_IC_CreditPlan_AR`, `t_Log` (`XS100016` by `FLogID`); opt-in `ICCreditObject` bump/restore                                              | 10 min, opt-in `creditPolicy` + `creditAccount` (+ opt-in `directWriteCreditLimit`) | Partners → Credit release, the customer's Credit releases tab; formal release approvals & bypass trail |
| `source_lot_costs`         | `ICStockBill`, `ICStockBillEntry`, `t_ICItem`, `t_Item`                                                                                                                                                                                        | 15 min, opt-in `stockLotCostAccount`                                                | Stock cost evidence                                                                                    |
| `source_stock_commitments` | `SEOrder`, `SEOrderEntry`, `POOrder`, `POOrderEntry`, `t_ICItem`, `t_Item`                                                                                                                                                                     | 5 min, opt-in `stockAvailabilityAccount`                                            | Warehouse → Stock: promised out, promised in and projected per region                                  |
| `source_receivables`       | `t_RP_Contact`, `t_RP_NewCheckInfo`, `t_RP_Plan_Ar`, `ICSale`/`ICSaleEntry`, `ICStockBill`, `t_Settle`, `t_Organization`                                                                                                                       | 10 min, opt-in `receivablesAccount`                                                 | Analysis → AR aging                                                                                    |
| `source_payables`          | `t_RP_Contact` (FRP 0), `t_RP_NewCheckInfo`, `t_RP_Plan_Ap`, `ICPurchase`, `ICExpenses`, `ICStockBill`, `POOrder`, `t_Settle`, `t_Supplier`, `t_Balance`/`t_Account` (2202.03)                                                                 | 10 min, opt-in `payablesAccount`                                                    | Analysis → AP aging                                                                                    |
| `source_sales_lines`       | deliveries `ICStockBill`/`ICStockBillEntry`; invoices `ICSale`/`ICSaleEntry`; linked to owned orders                                                                                                                                           | 15 min, two syncs (`kingdee`, opt-in `invoice_only`)                                | Sales analysis, partner agreement fulfilment, reports                                                  |
| `source_payments`          | `t_rp_CheckEntry`, `t_RP_NewCheckInfo`, `t_RP_Contact`, `t_RP_NewReceiveBill`, `t_Currency`                                                                                                                                                    | 5 min; AR receipts and AP payments; invoice must exist first                        | An order's Payments tab, AR/AP aging                                                                   |
| `source_purchase_lines`    | receipts `ICStockBill`/`ICStockBillEntry` type 1; `ICPurchase`/`ICPurchaseEntry`; payable `t_RP_Contact` FRP 0 type 4, `t_RP_NewCheckInfo`; `t_Supplier`, `t_Item`, `t_Currency`                                                               | 5 min, two syncs (`receipts`, `invoices`), opt-in `purchaseAccount`                 | Sales analysis purchase chain                                                                          |
| `source_purchase_orders`   | `POOrder`/`POOrderEntry`, `ICStockBill`/`ICStockBillEntry` (1), `ICPurchase`/`ICPurchaseEntry`, `t_RP_Contact`/`t_RP_Plan_Ap`/`t_rp_CheckEntry`, `ICExpenses`/`ICHookRelations`                                                                | 1 h, opt-in `purchaseListingAccount`                                                | Analysis → Purchase listing                                                                            |
| `transactions`             | deliveries and receipts `ICStockBill`/`ICStockBillEntry` (unaudited `draft` and audited `issued`), invoices `ICSale`/`ICSaleEntry` and `ICPurchase`/`ICPurchaseEntry`, parent `SEOrder` or `POOrder`, live DO credit check (`credit-check.ts`) | 5 min; parent SO or PO must be issued                                               | Order Transactions (with deterministic DO `credit_check`), AR aging, reports                           |
| `contacts`                 | `t_Item`, `t_Organization` / `t_Supplier` (`FContact`, `FMobilePhone` or `FPhone`, `FEmail`)                                                                                                                                                   | 10 min                                                                              | Partner Contacts (the party's primary contact), order buyer contact                                    |
| `settlements`              | `t_Settle`                                                                                                                                                                                                                                     | 10 min; listed when its fingerprint moved                                           | Order payment terms, printed settlement name                                                           |
| `packagings`               | `t_Item` class 3001 (包装规格)                                                                                                                                                                                                                 | 10 min                                                                              | Order line packaging                                                                                   |
| `orders`                   | `SEOrder`/`POOrder` and entries, `ICOrderAlter`, `ICMaxNum`, `t_User`, `t_Item`, `t_ICItem`, `t_Organization`, `t_Supplier`, `t_Settle`, `t_Emp`, `t_Department`, `t_Currency`                                                                 | 5 min read + outbox write (opt-in `writeAccount`)                                   | Orders list, order record (SO or PO header)                                                            |

`order_lines` is the SO's or PO's lines: its `kingdee` sync reads `SEOrderEntry` and `POOrderEntry` every 5 minutes,
and a line change writes the order's SO or PO.

Local-only tables (never written by Kingdee): `user_profiles`, `order_files`, `activities`, `commercial_settings`,
`document_templates`, `pricing_floors`, `commission_rules`. A party's workspace profile
fields (`related_party`, `tax_id`, `bank_name`, `bank_account`, `profile_notes`) and non-primary contacts are
local too; only its Kingdee master fields and primary contact come from Kingdee.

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
Integration workers advance their durable cursors on their declared schedule, after a write, or after an explicit
operator request. A refresh of the browser never resets a cursor.

- **Pages, not per-row calls.** One SQL page returns up to 999 rows; one page is one local set-based upsert and
  one cursor compare-and-set. Work grows with changed pages, not with the number of rows in the local table.
- **Changes only.** A rowversion window reads just what moved since the last completed bookmark. A master feed
  lists its table once, when it begins. On cold start (`cursor = null`), `orders` pushes
  `FChangeMark=0` and open-only (`FCancellation=0 AND FClosed=0 AND FStatus<>3`)
  into SQL instead of streaming historical closed orders; `order_lines`, `transactions`, `source_payments`,
  and linked `source_sales_lines` skip historical window scans (`skipInitialScan`), seeding their bookmark at
  `MIN_ACTIVE_ROWVERSION()` and reading only owned local orders. Incrementally, `order_lines` polls a joinless UUID
  window (`headerUuidWindow`). An idle poll costs each master, order, or document feed **one** small ceiling probe
  (`MIN_ACTIVE_ROWVERSION()`) — `orderWindow` skips its window query whenever `bookmark === upper` and no unaudited
  order or delivery is watched. A master feed verifies its tables' marker columns hourly, not on every poll.
- **Period-incremental Purchase Listing and 1-trip idle AR/AP.** `source_purchase_orders` includes per-period,
  masters, and expenses digests in its single checkpoint query: an idle poll costs one request, and a PO, receipt,
  invoice, or payment change re-queries only the affected `YYYY-MM` period(s) (`CONVERT(varchar(7), o.FDate, 23) IN (...)`)
  rather than all months since 2025-01. `source_receivables` and `source_payables` skip their `moved` delta query
  whenever `prior.bookmark === before.upper`, keeping idle polls to one checkpoint request.
- **One connection, kept.** The host keeps one logged-in, TLS-encrypted SQL connection pool per connection
  string while it is used and for 150 seconds after, so a request costs its statement and reply, not two
  logins and a TLS handshake (about 19 KB). A transaction returns its session at the default isolation level.
- **Stock lists only lots with stock**, and only when the listing's SQL fingerprint moved: otherwise its 15-minute
  poll is one small request.
- **SQL does the aggregation.** Stock availability, open commitments, lot costs and AR aging are grouped and
  summed in SQL (`SUM`, `GROUP BY`, `TOP (10001)` guards); the local side maps typed rows, it does not scan
  history.
- **No duplicate ledger.** Source facts land in one projection per fact; reports read the projection instead of
  calling the source again. A missing feed stays missing.
- **No per-row reads inside sync bodies.** A sync read is one request per page. Taxonomies, mappings and prior
  local rows are read up front, not inside the row loop.
- **Kingdee is the only poll.** Pages follow the workspace over one live stream of changes. A health change
  commits a `sys_integration` update, which `source_health` listens to (one notice a day of one thing); nothing
  sweeps. A paused or unpaired ledger simply waits.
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
- **Opt-in feeds.** Purchase documents, stock availability, lot cost, booked delivery cost, receivables and
  ledger-wide invoice analysis need their own verified SQL account. A tenant that does not use them runs no query for
  them.

## 7. Failure states an operator will see

| State                                             | Meaning                                                                                             | Recovery                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `attention` / `windowLag`                         | A source window is older than `maxWindowMinutes`                                                    | Check the SQL route, locks and source load; the cursor is kept                                                         |
| Connection error                                  | The SQL login, route or account set failed                                                          | Fix the connection in Settings → Integrations. Queued writes wait.                                                     |
| `dead` outbox row                                 | Kingdee refused a write-back (a SQL refusal is never retried)                                       | The record names the reason; [what comes back](0005-kingdee-order-lifecycle.md#when-kingdee-refuses) follows by itself |
| `attention` / `orderSource`                       | Some orders wait, or are held in an unreadable way; every other order goes on                       | Fix what each reason names: a party, a settlement method, a salesperson's profile, or the order in Kingdee             |
| `attention` / `documentReview`                    | A document waits for its order or invoice, or cannot be matched with it; what was read before stays | It is read again when its order next moves; reconcile in Kingdee what stays                                            |
| `attention` / `creditDisabled`, `creditDetection` | Kingdee's credit control is off, or a delivery could not be judged                                  | Check the customer and the credit settings it names                                                                    |
| Stale cursor/account                              | The database is another one, or was restored from a backup                                          | Review the snapshot before resetting; do not guess                                                                     |

Fuselage tells workspace administrators of a failed read or connection; `source_health` tells them, once a
day, of an `attention` a read reports while it succeeds. The record's status is the source of truth; a notification is a prompt, not a second state.

## 8. Adding a feed

1. Add a model or a model sync under `src/data/model/`, with an `import_key` constraint and only the fields the business
   reads.
2. Put the SQL projection under `src/integration/kingdee/` and declare its tables, joins, rowversions, filters
   and typed columns. Fake nothing: a missing column is a refusal.
3. Decide whether it is a change feed or a complete listing; if it can be deleted in source, add reconciliation.
4. Add the model read/output and policy grants. Source mirrors stay read-only to members.
5. Add a test that decodes a changed page, a replay and a missing parent, and try the query against a Kingdee test
   account set.
6. Document the new local table and source table here and in [the source reference](0003-source-reference.md).

## 9. Credit

`creditPolicy` names where the ledger's credit limits are, and `creditAccount` (`<database GUID>/<recovery fork GUID>`)
pins the account set. Set both on one ledger per account set, with `baseCurrency=CNY`; until then no credit SQL runs.
The read login needs SELECT on the credit, customer, currency, invoice, receivable, receipt and delivery tables. A
ledger moved to another account set needs a new pin and mapped masters: its old cursor is refused.

| `creditPolicy`      | Limit                                                                                                            | What blocks a delivery                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `kis-sales-out-v1`  | `ICCreditObject` (`FAmount`, `FCreditDays`)                                                                      | The one blocking option of `ICCreditOption` group 2 (`FCreditControl=2`): amount, term or both (`FRangeCustom`) |
| `kis-org-credit-v1` | The customer card: `t_Organization.FCreditLimit` where `FIsCreditMgr` is on, with `ICCreditObject`'s credit days | Both, over the fixed `ORG_CREDIT_PLAN`                                                                          |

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

Every synced sales delivery carries a `credit_check` (`passed`, `failed`, `released`, `bypassed`, `unchecked`).
`credit_releases` opens a row for each unaudited blue delivery Kingdee would block, linked to an order or not.

- **One snapshot.** The read takes the settings, the unaudited deliveries, their customers' exposure and overdue
  invoices, and the open rows it watches, hashed in SQL. With no unaudited delivery it computes no exposure. A customer
  it cannot judge is skipped with a reason, and the others go on.
- **The release log.** Under `kis-sales-out-v1` it seeks new `XS100016` lines of `t_Log` by `FLogID`, the last 7 days at
  first. Under `kis-org-credit-v1`, which logs none, it judges the customer again after the audit.
- **An approval** holds for the delivery as approved: `approved_content_hash` is a SHA-256 of its total and lines.
- **The outcome.** An audited delivery Kingdee released, or that went over the limit, closes as `released` with a
  matching approval and as `bypassed` without one. An edit after approval closes as `superseded`, and opens a new row
  if the delivery is still blocked. One that no longer needs a release closes as `cleared` (after one more read where
  the log may still name it), and a deleted one as `withdrawn`.

A release only requested changes nothing in Kingdee and reads **Waiting for approval**. Approval takes a Commercial
Manager and Finance, whoever asks.

### Limits written to Kingdee

`directWriteCreditLimit` lets an approved limit reach Kingdee, with `writeAccount` set and `SELECT, INSERT, UPDATE` on
`dbo.ICCreditObject` (and `UPDATE` on `dbo.t_Organization` on the card policy). Off, someone sets the limit in Kingdee,
or releases the delivery there with the credit manager's password. No delivery is ever audited by SQL: Kingdee's own
stock, cost and receivable logic runs.

- A partner's `credit_limit_target` / `credit_days_target`, and a `permanent` release, set the limit. Other edits of a
  partner never touch Kingdee.
- A `one_time` release raises the customer's limit and days by what its approved one-time releases lack together, so
  Kingdee lets the delivery be audited (`temp_bump_status: active`). Once it is audited or closed, the read records the restore on
  the release (`temp_bump_restore`) and `+kingdee_restore.sync.ts` writes it: the limit goes back to the customer's own,
  unless it is no longer the raised one. A limit set since stands.
- On the card policy every write starts from the card's limit and writes the card, so a limit a Kingdee user changed
  stands.
- One refused write does not stop the others. A refusal of a change nobody made, such as a restore, reaches the
  administrators.

Next: [source reference](0003-source-reference.md) · [Kingdee implementation runbook](0004-kingdee-implementation.md)

## Confirming an order and recovering a lost reply

1. Select the order's ledger. Check the connection and permissions for each enabled operation. The setup
   summary reports configuration. Run the connection test to establish actual access. Reading alone
   requires no outgoing order mapping.
2. For submission configure the account and branch, a positive biller ID, currency bindings with exactly
   one base, and settlement rules for active payment terms. A purchase also needs its purchase account
   pinned to the same target. Bind the owner's employee and department. Review the specific error on each
   skipped draft before retrying. Credit reads and direct credit changes have separate controls.
3. If a reply is lost, retain the original order identity. Reconcile it against the remote document and
   compare the contents before another attempt. Leave conflicting or unverifiable outcomes for review.
   New amendment reasons use neutral order wording. Existing amendment identities remain recognizable.
4. For reports, an incomplete set of recent shards cannot prove a zero balance. Read complete history when
   required. A report is current only for its selected period, ledger and data revision.
