# Integration

Status: normative. [The architecture](0001-architecture.md) owns the workspace shape; this document owns the
Kingdee boundary: what is copied, where it lands, why a dropped connection does not duplicate or lose rows, and
why the loop stays cheap. The source tree and [the integration runbook](0004-kingdee-implementation.md) remain
the final authority for SQL details.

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

Reads are the normal path. Writes are narrow: syncing an order creates its SO or PO; a later saved change to the
order or its lines replaces the lines in place while the SO or PO is unaudited, as KIS's own 修改 does, and amends
an audited SO into a new version, as KIS's 订单变更 does. An audited PO refuses the change. Each line carries the
domestic delivery date or the last day of the foreign shipment window. Kingdee keeps the header (party, currency, order
date, salesperson, settlement); a local change to it is refused. Purchase
orders take part once the ledger's **Verified SQL account for purchase documents** is set (`directionsOf`);
until then a PO stays local.

| Path                           | What moves                                                                                                                                                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SO: Trade Operations → Kingdee | Syncing creates an unaudited SO with a derived `FUUID`. Edits replace lines in place while unaudited (`修改`); once audited, edits amend via archive copy, `FVersionNo + 1` and `ICOrderAlter` (`订单变更`).  |
| SO: Kingdee → Trade Operations | Header (party, salesperson, settlement, date, currency, rate, audit/void/close, version) and lines sync every 5 minutes, the lines as soon as their order arrives; void or completed history is not imported. |
| PO: Trade Operations → Kingdee | Syncing creates an unaudited PO and replaces lines while unaudited; an audited PO refuses changes and returns to Kingdee's terms.                                                                             |
| PO: Kingdee → Trade Operations | Mirrors `POOrder` headers and lines on the same cadence.                                                                                                                                                      |

### Feed cadence

| Feed                                               | Cadence       | Mechanism                                                                 |
| -------------------------------------------------- | ------------- | ------------------------------------------------------------------------- |
| Parties, contacts, products, warehouses, packaging | 10 min        | Master rowversions (`FModifyTime`), joined columns included               |
| Settlement methods (`t_Settle`)                    | 10 min        | Full listing only when fingerprint moves                                  |
| Orders and lines                                   | 5 min         | `SEOrder` / `POOrder.FOperDate` window                                    |
| Deliveries, receipts, invoices; payments           | 5 min         | Document header rowversions + active unaudited `draft` DO watch-list      |
| Sales/purchase analysis lines, lot costs           | 5–15 min      | Header rowversions (opt-in ledgers)                                       |
| Stock (`ICInventory`)                              | 15 min        | Fingerprinted listing of lots with stock                                  |
| Open SO commitments, credit & credit release       | 5 min, 10 min | Fingerprinted SQL snapshot + incremental `t_Log.FLogID` seek              |
| AR aging, AP aging, purchase listing               | 1 h           | Rowversion delta + bucket reconciliation / fingerprinted period snapshots |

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
again when what it waits on changes here. `ICInventory` and `t_Settle` carry no marker: stock and settlements list their tables, each
only when its fingerprint moved.

An SO or PO created in Kingdee arrives through the same order window: the read that first sees it creates a
draft, the next confirms it under the commission rule and freight treatment in force, and its lines follow.
A PO entered in Kingdee's own client carries no UUID (`FTplOrderID` is empty), so its `FInterID` identifies it.

What people note on an order syncs both ways on an audited order too, with no new version, as in Kingdee's own client:
a line's packaging (包装规格备注) and the purchase order that supplies it (采购订单号), and the customer's number for
the order (客户订单号; Kingdee's `-` is none, and leaves ours). A write sends only the ones that changed here.

The delivery date an order's lines share is the order's `trade` delivery date, both ways: a date moved in Kingdee
reaches the order, and the order's date is written only when it changes here.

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
   waits for its owned invoice. The sync answers `attention`/`parentPending` and writes nothing until the parent
   is present. It does not invent a missing link.
5. **Outbox, not fire-and-forget.** A write-back is queued in the transaction that changed the local record. The
   outbox freezes the committed image, retries, preserves order per record, records a dead letter, and only
   acknowledges after the source answers. A retry after an unknown outcome can therefore be resolved by source
   identity instead of guessing.

Kingdee voids, closes and archives audited documents in place, so they arrive as a moved row. KIS deletes an
unaudited bill outright, and a delete moves no rowversion: an unaudited order keeps its last read state here
and a later local change to it is refused, never recreated. Unaudited deliveries (`transactions.status = 'draft'`)
are kept in the sync cursor's bounded watch-list and folded into the existing document window via XML
parameter binding, so a hard-deleted unaudited DO reconciles to `void` without full-table listing or extra
round trips. Removed master rows are not searched for.

### What is not guaranteed

- A sync page is **not** a source-wide transaction snapshot. Different feeds can be minutes apart.
- The local mirror is **not** an audit log of every source change; the source system remains that log.
- A failed feed stays visible through `sys_integration.status` and Fuselage's alert to administrators; it is not retried forever
  in the background without surfacing.
- Credit requires the explicit native KIS policy below; other native credit policies and some legacy AR cases
  refuse rather than fabricate a result.
- A source write is only as safe as its verification block. The SQL writer checks the source version, document
  family, line identities, quantities and audit/void state before it commits.

## 5. Local tables the sync writes

These are real tenant tables, not a hidden schema. "Hidden" here means **no standalone app page**: the row is
read through an order, party, product, stock or report surface. The table name is the model name.

| Local table                | Source read (SQL Server)                                                                                                                                                                                                                       | Cadence / gate                                                                      | Surfaced as                                                                                            |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `parties`                  | `t_Item`, `t_Organization`, `t_SubMessage` (list 26), `t_Supplier`; opt-in write to `ICCreditObject`                                                                                                                                           | 10 min read + outbox write (when `credit_limit_target`/`credit_days_target` change) | Partners list/record, partner profile & credit targets, order party picker                             |
| `products`                 | `t_Item`, `t_ICItem`, unit, brand (class 2038) and category (class 2037) `t_Item`                                                                                                                                                              | 10 min                                                                              | Warehouse products, order line picker, price book, reports                                             |
| `warehouses`               | `t_Item`, `t_Stock`, parent `t_Item`                                                                                                                                                                                                           | 10 min                                                                              | Warehouse tab, order warehouse picker, price group                                                     |
| `stock_snapshots`          | `ICInventory`, `t_ICItem`, unit `t_Item`                                                                                                                                                                                                       | scheduled                                                                           | Warehouse → Stock; availability                                                                        |
| `credit_snapshots`         | `ICCreditOption` / `ICCreditField` / `ICCreditObject`, `ICSale`/`ICSaleEntry`, `t_Rp_BegData`, `t_RP_ARPBill`, `t_RP_NewReceiveBill`/`t_rp_ARBillOfSH`, `ICStockBill`/`ICStockBillEntry`, `v_IC_CreditPlan_AR`                                 | 10 min, opt-in `creditPolicy` + `creditAccount`                                     | Partner limit, used, available, hold and observation time                                              |
| `credit_releases`          | `ICCreditOption`/`ICCreditField`/`ICCreditObject`, unaudited `ICStockBill` (21), full KIS exposure & `v_IC_CreditPlan_AR`, `t_Log` (`XS100016` by `FLogID`); opt-in `ICCreditObject` bump/restore                                              | 10 min, opt-in `creditPolicy` + `creditAccount` (+ opt-in `directWriteCreditLimit`) | Partners → Credit release, the customer's Credit releases tab; formal release approvals & bypass trail |
| `source_lot_costs`         | `ICStockBill`, `ICStockBillEntry`, `t_ICItem`, `t_Item`                                                                                                                                                                                        | opt-in `stockLotCostAccount`                                                        | Quote FIFO estimate, stock cost evidence                                                               |
| `source_stock_commitments` | `SEOrder`, `SEOrderEntry`, `POOrder`, `POOrderEntry`, `t_ICItem`, `t_Item`                                                                                                                                                                     | 5 min, opt-in `stockAvailabilityAccount`                                            | Warehouse → Stock: promised out, promised in and projected per region                                  |
| `source_receivables`       | `t_RP_Contact`, `t_RP_NewCheckInfo`, `t_RP_Plan_Ar`, `ICSale`/`ICSaleEntry`, `ICStockBill`, `t_Settle`, `t_Organization`                                                                                                                       | 1 h, opt-in `receivablesAccount`                                                    | Analysis → AR aging                                                                                    |
| `source_payables`          | `t_RP_Contact` (FRP 0), `t_RP_NewCheckInfo`, `t_RP_Plan_Ap`, `ICPurchase`, `ICExpenses`, `ICStockBill`, `POOrder`, `t_Settle`, `t_Supplier`, `t_Balance`/`t_Account` (2202.03)                                                                 | 1 h, opt-in `payablesAccount`                                                       | Analysis → AP aging                                                                                    |
| `source_sales_lines`       | deliveries `ICStockBill`/`ICStockBillEntry`; invoices `ICSale`/`ICSaleEntry`; linked to owned orders                                                                                                                                           | scheduled, two syncs (`kingdee`, `invoice_only`)                                    | Sales analysis, partner agreement fulfilment, reports                                                  |
| `source_payments`          | `t_rp_CheckEntry`, `t_RP_NewCheckInfo`, `t_RP_Contact`, `t_RP_NewReceiveBill`, `ICSale`, `ICPurchase`                                                                                                                                          | 5 min; AR receipts and AP payments; invoice must exist first                        | Order payments, AR/AP aging                                                                            |
| `source_purchase_lines`    | receipts `ICStockBill`/`ICStockBillEntry` type 1; `ICPurchase`/`ICPurchaseEntry`; payable `t_RP_Contact` FRP 0 type 4, `t_RP_NewCheckInfo`; `t_Supplier`, `t_Item`, `t_Currency`                                                               | 5 min, two syncs (`receipts`, `invoices`), opt-in `purchaseAccount`                 | Sales analysis purchase chain                                                                          |
| `source_purchase_orders`   | `POOrder`/`POOrderEntry`, `ICStockBill`/`ICStockBillEntry` (1), `ICPurchase`/`ICPurchaseEntry`, `t_RP_Contact`/`t_RP_Plan_Ap`/`t_rp_CheckEntry`, `ICExpenses`/`ICHookRelations`                                                                | 1 h, opt-in `purchaseListingAccount`                                                | Analysis → Purchase listing                                                                            |
| `transactions`             | deliveries and receipts `ICStockBill`/`ICStockBillEntry` (unaudited `draft` and audited `issued`), invoices `ICSale`/`ICSaleEntry` and `ICPurchase`/`ICPurchaseEntry`, parent `SEOrder` or `POOrder`, live DO credit check (`credit-check.ts`) | 10 min; parent SO or PO must be issued                                              | Order Transactions (with deterministic DO `credit_check`), AR aging, reports                           |
| `contacts`                 | `t_Item`, `t_Organization` / `t_Supplier` (`FContact`, `FMobilePhone` or `FPhone`, `FEmail`)                                                                                                                                                   | 10 min                                                                              | Partner Contacts (the party's primary contact), order buyer contact                                    |
| `settlements`              | `t_Settle`                                                                                                                                                                                                                                     | 10 min; listed when its fingerprint moved                                           | Order payment terms, printed settlement name                                                           |
| `packagings`               | `t_Item` class 3001 (包装规格)                                                                                                                                                                                                                 | 10 min                                                                              | Order line packaging                                                                                   |
| `orders`                   | `SEOrder`/`POOrder` and entries, `ICOrderAlter`, `ICMaxNum`, `t_User`, `t_Item`, `t_ICItem`, `t_Organization`, `t_Supplier`, `t_Settle`, `t_Emp`, `t_Department`, `t_Currency`                                                                 | 10 min read + outbox write (opt-in `directApproveOrders`)                           | Orders list, order record (SO or PO header)                                                            |

`order_lines` is the SO's or PO's lines: its `kingdee` sync reads `SEOrderEntry` and `POOrderEntry` every 5 minutes,
and a line change writes the order's SO or PO.

Local-only tables (never written by Kingdee): `user_profiles`, `order_files`, `activities`, `commercial_settings`,
`document_templates`, `pricing_floors`, `commission_rules`, `commission_statements`. A party's workspace profile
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
Integration workers advance their durable cursors on their declared schedule, through a verified webhook,
or after an explicit operator request. A refresh of the browser never resets a cursor.

- **Pages, not per-row calls.** One SQL page returns up to 999 rows; one page is one local set-based upsert and
  one cursor compare-and-set. Work grows with changed pages, not with the number of rows in the local table.
- **Changes only.** A rowversion window reads just what moved since the last completed bookmark. A master feed
  lists its table once, when it begins, and never again. On cold start (`cursor = null`), `orders` pushes
  `FChangeMark=0`, non-empty correlation UUID (`FUUID`/`FTplOrderID`), and open-only (`FCancellation=0 AND FClosed=0 AND FStatus<>3`)
  directly into SQL instead of streaming historical closed orders; `order_lines`, `transactions`, `source_payments`,
  and linked `source_sales_lines` skip historical window scans (`skipInitialScan`), seeding their bookmark at
  `MIN_ACTIVE_ROWVERSION()` and reading only owned local orders. Incrementally, `order_lines` polls a joinless UUID
  window (`headerUuidWindow`). An idle poll costs each master, order, or document feed **one** small ceiling probe
  (`MIN_ACTIVE_ROWVERSION()`) — `orderWindow` skips its window query whenever `bookmark === upper` and no draft DOs
  are watched. A master feed verifies its tables' marker columns hourly, not on every poll.
- **Period-incremental Purchase Listing and 1-trip idle AR/AP.** `source_purchase_orders` includes per-period,
  masters, and expenses digests in its single checkpoint query: an idle poll costs one request, and a PO, receipt,
  invoice, or payment change re-queries only the affected `YYYY-MM` period(s) (`CONVERT(varchar(7), o.FDate, 23) IN (...)`)
  rather than all months since 2025-01. `source_receivables` and `source_payables` skip their `moved` delta query
  whenever `prior.bookmark === before.upper`, keeping idle polls to one checkpoint request.
- **One connection, kept.** The host keeps one logged-in, TLS-encrypted SQL connection pool per connection
  string while it is used and for 150 seconds after, so a request costs its statement and reply, not two
  logins and a TLS handshake (about 19 KB). A transaction returns its session at the default isolation level.
- **Measured.** On SQL Server 2017 over TLS, an idle minute of one sales ledger with no opt-in feeds costs
  about 8 requests and 18.5 KB (statement and reply bytes, both directions): about 27 MB a day, against about
  186 KB a minute with a new connection per request. Stock lists only lots with stock (the customer's account
  set had 212 of 3,265 `ICInventory` rows with stock), and only when the listing's SQL fingerprint moved:
  otherwise its 15-minute poll is one small request.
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
- **A quiet poll leaves the workspace asleep — even with waiting orders.** The engine keeps each feed's instances,
  cursor and the workspace's write count in memory. When nothing was written here since a feed's last read, its first
  page is told so (`local_unchanged`), and every feed (master, purchase, order, line, document, AR/AP, and snapshot)
  whose Kingdee probe is unchanged answers at once: **zero workspace Postgres queries**, no commit, no run record.
  Owned-order feeds persist any `attention` health on the `kingdee-owned-v1` cursor so quiet ticks short-circuit even
  while `cursor.waiting` is non-empty, preserving `attention` without waking the database. Even when another sync
  writes (`local_unchanged = false`), idle order/document/payment/sales/commitment feeds check single-row SQL
  aggregates (`count`, `max(updated_at)`) and narrow `in`-scoped projections rather than scanning full local tables.
  Snapshot feeds (stock; opt-in credit, commitments and lot cost) compare a SHA-256 of their payload in SQL and write
  only when it moves.
- **Freshness is the feed's health, not a stamp.** A quiet read writes nothing, so a row's `as_of` or
  `observed_at` is when it last changed. Fuselage lists each failing sync on the ledger with when it began failing
  (`sys_integration.status.failing`, written only when that set changes). Figures are current while the ledger is
  connected and verified and their feed is absent there; once listed, they are as old as the failure, and **Max
  age of stock data** (and the 30-minute lot-cost limit) count from it. A paused or
  unverified ledger confirms nothing.
- **Bounded windows.** `maxWindowMinutes` (default 15) surfaces a window that is taking too long; a slow source
  becomes visible instead of silently falling behind.
- **Opt-in feeds.** Purchase documents, stock availability, lot cost, booked delivery cost, receivables and
  invoice-only analysis need their own verified SQL account. A tenant that does not use them runs no query for
  them.

## 7. Failure states an operator will see

| State                         | Meaning                                                                          | Recovery                                                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `attention` / `parentPending` | A child feed arrived before its issued source order or invoice                   | Wait for the parent sync; no local row is written                                                                                            |
| `attention` / `windowLag`     | A source window is older than `maxWindowMinutes`                                 | Check the SQL route, locks and source load; the cursor is kept                                                                               |
| Connection error              | The SQL login, route or account set failed                                       | Fix the connection in Settings → Integrations. Queued writes wait.                                                                           |
| `dead` outbox row             | A write-back was refused by source verification (a SQL refusal is never retried) | The next read returns a refused line to the order's Kingdee terms and removes a line Kingdee never took; read the dead letter for the reason |
| SO removed outright from SQL  | KIS deleted an unaudited order; the order stays as last read                     | No write recreates the SO; the refused write names it                                                                                        |
| Stale cursor/account          | The verified account or source identity changed                                  | Review the snapshot before resetting; do not guess                                                                                           |

Fuselage tells workspace administrators of a failed read or connection; `source_health` tells them, once a
day, of an `attention` a read reports while it succeeds. The record's status is the source of truth; a notification is a prompt, not a second state.

## 8. Adding a feed

1. Add a model or a model sync under `src/data/model/`, with an `import_key` constraint and only the fields the business
   reads.
2. Put the SQL projection under `src/integration/kingdee/` and declare its tables, joins, rowversions, filters
   and typed columns. Fake nothing: a missing column is a refusal.
3. Decide whether it is a change feed or a complete listing; if it can be deleted in source, add reconciliation.
4. Add the model read/output and policy grants. Source mirrors stay read-only to members.
5. Add a test that decodes a changed page, a replay and a missing parent, plus the SQL integration test when the
   source shape is verified.
6. Document the new local table and source table here and in [the source reference](0003-source-reference.md).

Next: [source reference](0003-source-reference.md) · [Kingdee implementation runbook](0004-kingdee-implementation.md)

## Native KIS sales-out credit

Set `creditPolicy=kis-sales-out-v1` and `creditAccount=<database GUID>/<recovery fork GUID>` on one ledger per account, with `baseCurrency=CNY`. The login needs SELECT on the native credit, customer/currency, invoice, receivable, receipt and DO tables, plus the existing account-identity metadata permissions. No custom view, simulator schema, database name, or SQL write is required. Repointing to another account also requires its new verified account pin and mapped masters; an old pin is intentionally refused.

Use a fresh ledger or workspace for a different account. Existing ledgers retain account-bound cursors, source records and pending writes; changing only their connection and pins intentionally refuses a read across accounts. Keep the simulator ledger paused when retiring it.

`ICCreditOption` group 2 must contain one blocking option (`FCreditControl=2`). `FMainAmtCustom` selects `ICCreditField` bits by their measured names and signs. Known combinations are supported; missing/duplicate bits, unknown names and contradictory signs refuse the entire page. `ICCreditObject` supplies one CNY limit and credit days per customer. `t_Currency` confirms CNY/RMB. The current-document item is excluded from a customer snapshot: no proposed DO is being audited.

The selected terms use runtime feature detection (`credit-sql.ts`) to run the exact KIS `p_IC_InitCreditInstantData` and `v_IC_CreditPlan_AR` formula on full Kingdee KIS databases (partial DO hooking `FAllHookQty / FQty * FConsignAmount`, audited `t_RP_NewReceiveBill` + `t_rp_ARBillOfSH` receipts/advances/refunds with `FAdjustAmount`, `ICSaleEntry` + `ICSale.FAdjustAmount` + `t_Rp_BegData` + `t_RP_ARPBill`, and `v_IC_CreditPlan_AR` due dates), falling back cleanly to the 10-table `t_RP_Contact` formula only on minimal test/simulator schemas where those KIS tables are absent.

**Credit blocked** mirrors the configured amount/term controls (`FRangeCustom` 1/2/3). Amount control blocks when used exceeds the limit. Term control checks positive outstanding audited AR rows from `v_IC_CreditPlan_AR` (or `COALESCE(ICSale.FSettleDate,ICSale.FDate)` on minimal schemas) plus `ICCreditObject.FCreditDays`, against the SQL Server's local date. Exactly at the limit or credit-day boundary is not blocked. This is a derived native credit result, not a manual hold flag; `FIsCreditMgr` is not read under `kis-sales-out-v1`.

The feed reads one serializable position, validates the complete bounded payload (1,000 customers, 64 catalogue rows, 1 MB) and requires an active synchronized CNY customer for each native limit. Unknown settings, malformed values, missing mappings, changed account or failed reads publish nothing. An unchanged payload writes nothing; its freshness is the feed's health on the ledger, so `as_of` is when the
position last changed. Removing a native limit clears the prior local limit/used/blocked values. Available credit is limit minus used and stays unknown when no limit is set.

The connection test checks required tables/columns (including `t_Log` when `kis-sales-out-v1` is set), permissions, account identity, `dbo.t_User` lookup for `approverId` when `directApproveOrders` is on, and `HAS_PERMS_BY_NAME` (`SELECT, INSERT, UPDATE`) on `dbo.ICCreditObject` (and `UPDATE` on `dbo.t_Organization` under `kis-org-credit-v1`) when `directWriteCreditLimit` is on.

### Credit-blocked deliveries, DO credit verdicts, and direct `ICCreditObject` writes

When `creditPolicy` and `creditAccount` are set (base currency CNY), `transactions` evaluates deterministic `credit_check` (`passed | failed | released | bypassed | unchecked`) on every synced sales DO (`credit-check.ts`), and `credit_releases` runs a minute sync alongside `credit_snapshots` (dormant otherwise, issuing zero SQL):

- **Zero-skew single snapshot.** Reads `ICCreditOption` / `ICCreditField` (or `t_Organization.FIsCreditMgr` / `FCreditLimit` under `kis-org-credit-v1`), unaudited blue type-21 DOs (`FStatus=0`, `FCancellation=0`, `FROB<>-1`, both SO-linked and unlinked) of credit-managed customers, exposure aggregates and overdue AR items (`v_IC_CreditPlan_AR` / `ICSale`) _only_ for customers with an unaudited DO, and the watched open delivery IDs, hashed in SQL with `SHA2_256`. When no unaudited DOs exist, zero exposure aggregates run. Non-CNY or invalid customers are refused per customer without breaking valid CNY customers.
- **Incremental `t_Log` seek.** Reads `FFunctionID='XS100016'` release lines by primary key `FLogID > @last_log_id` (first poll bounded to the last 7 days), avoiding full scans of `t_Log`. Quiet ticks with no snapshot change and no new `XS100016` lines return the prior cursor unchanged so the database stays asleep.
- **Release & bypass confirmation.** Approvals bind `approved_content_hash` (SHA-256 over total and sorted line `[item, qty, amount]` tuples). Auditing in KIS with a matching `XS100016` line and hash closes as `released`; an edit after approval closes as `superseded` and re-opens a fresh `blocked` row if still blocked; an `XS100016` release without a matching approval closes or opens as `bypassed`; an approved DO audited without `XS100016` gets one grace tick (`audit_seen_at`) before closing as `cleared`.
- **Opt-in direct `ICCreditObject` writes (`directWriteCreditLimit: true`).** Requires `writeAccount`, `baseCurrency=CNY`, and `GRANT SELECT, INSERT, UPDATE ON dbo.ICCreditObject` on the SQL write login (verified up front by connection test). Permanent raises or reductions on `parties` (`credit_limit_target` / `credit_days_target`, dual-approved between Commercial Managers and Finance) and `permanent` `credit_releases` upsert `dbo.ICCreditObject` in a single `SERIALIZABLE` T-SQL batch (`changed`-field guards ensure non-credit profile edits never touch Kingdee). For `one_time` `credit_releases`, approval idempotently raises `FAmount` / `FCreditDays` by the exact deficit so Kingdee allows DO audit, marks `temp_bump_status=active` while unaudited, and automatically deducts the bump back to the customer's baseline once the DO is audited (preserving any concurrent permanent raise): the read records the restore on the closing release (`temp_bump_restore`) and `credit_releases/+kingdee_restore.sync.ts` writes it through the outbox, never inside the read. `ICStockBill` itself is never directly audited via SQL so Kingdee's own inventory, lot-cost, and AR-hook logic stays intact. Under `kis-org-credit-v1` the customer card's `t_Organization.FCreditLimit` is the limit Kingdee enforces: every read takes it, and every write starts from it and writes it, so a limit a Kingdee user changes by hand stands.
- **Single-trip `SERIALIZABLE` writes & immediate post-write readback.** `@norbital-ai/providers` executes `transaction: 'serializable'` SQL Server requests inside a single `BEGIN TRY ... BEGIN TRANSACTION ... COMMIT TRANSACTION; SET TRANSACTION ISOLATION LEVEL READ COMMITTED; END TRY BEGIN CATCH ... END CATCH` batch (1 TDS roundtrip instead of 4), and Fuselage immediately queues the sync readback after a committed outbox write instead of waiting for the next minute tick. On new unlinked orders, `orders.ts` skips pre-write `observe()` and post-write `observe()` (using the in-transaction verified `fid` and entry map) and `readKingdeeOrders` reuses the window headers directly, bringing a brand-new SO create + readback to 4 SQL trips total (and a direct `ICCreditObject` write to 1 SQL trip).
