# Inner mechanisms diagrams

How the code carries out each mechanism, step by step, for an engineer changing it. Read
[the architecture](0001-architecture.md) first for what the parts are.

| #   | Mechanism                                                 | Primary source files                                                                                                                                                        |
| --- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | System topology and runtime architecture                  | `src/+workspace.ts`, `src/app/**`, `src/integration/kingdee/**`, `src/automation/**`                                                                                        |
| 2   | Data ownership and ER graph                               | `src/data/model/**/+model.ts`                                                                                                                                               |
| 3   | Order lifecycle, header ownership and cascade re-pricing  | `src/data/model/orders/+model.ts`, `src/data/model/orders/order_lines/+model.ts`                                                                                            |
| 4   | Two-way Kingdee SO/PO sync, create and audited amendment  | `src/integration/kingdee/orders.ts`, `submission.ts`, `amendment.ts`, `order-batch.ts`                                                                                      |
| 5   | Kingdee polling patterns, account pinning and health      | `src/integration/kingdee/polling.ts`, `changed-snapshot.ts`, `reconciliation.ts`, `sql.ts`                                                                                  |
| 6   | Pricing math, floor rules and price-book concurrency      | `src/service/commercial/+service.ts`, `src/service/order_review/{+service.ts,io.ts}`, `src/data/model/products/pricing_floors/`                                             |
| 7   | Credit exposure, release approvals and the DO audit       | `src/integration/kingdee/credit-source.ts`, `credit-release-source.ts`, `credit-limit-write.ts`                                                                             |
| 8   | Stock projection, reservation, warnings and lot cost      | `src/service/projection/+service.ts`, `src/service/reservation/{+service.ts,io.ts}`, `src/service/warnings/{+service.ts,io.ts}`, `src/service/lot_cost/{+service.ts,io.ts}` |
| 9   | Bilingual document publishing and on-demand PDF pipeline  | `src/data/model/commercial_settings/document_templates/`, `src/service/order_document/+service.ts`, `src/lib/order-document/`                                               |
| 10  | Commission: rule by date, CEL evaluation, last day to pay | `src/service/commission/{+service.ts,io.ts}`                                                                                                                                |
| 11  | Financial analysis, as-at balances and trade lines        | `src/service/trade_reports/`, `src/service/accounts/`, `src/lib/reports/`, `src/integration/kingdee/accounts.ts`, `trade-lines.ts`, `monthly.ts`                            |
| 12  | Access control, field masking and separation of duties    | `src/service/order_review/{+service.ts,io.ts}`, `src/access_control/policy/+*.policy.ts`                                                                                    |

---

## 1. System topology and runtime architecture

The workspace mounts eight flat top-level sidebar modules (`dashboard`, `sales`, `purchasing`, `logistics` group [`warehouse`, `delivery_orders`], `finance` group [`commission`, `credit`], `partners`, `reports`, and `trade_configuration`), its automations (`src/automation/`), workbook syncs (XLSX/CSV), and Kingdee KIS SQL Server syncs over TDS (`sqlserver`). No triggers, staging tables, or CDC jobs are installed in Kingdee.

```text
+----------------------------------------------------------------------------------------------+
|                                   BROWSER / PAGE SDK CLIENT                                  |
|                                                                                              |
|  +----------------------------------------------------+  +--------------------------------+  |
|  | 8 Flat Top-Level Modules                           |  | App: trade_configuration       |  |
|  |                                                    |  | (Config — configurators/admins)|  |
|  |  [dashboard]   Attention queue + in-place          |  |                                |  |
|  |                My Commission + Kingdee profile     |  |  [templates]                   |  |
|  |  [sales]       Sales Orders (shared OrdersView)    |  |   6 fixed (kind, locale) slots |  |
|  |  [purchasing]  Purchase Orders (shared OrdersView) |  |  [pricing_floors]              |  |
|  |  [logistics]   Warehouse (Delivery plan + Reserved |  |   Monthly price book & rules   |  |
|  |                filter on board, Products, Wareh.)  |  |  [commission] CEL rules        |  |
|  |                Delivery Orders (1 DO/GRN per row)  |  |  [profiles]   Kingdee user IDs |  |
|  |  [finance]     Commission (company/team runs)      |  |  [selling_limits], [carriers], |  |
|  |                Credit (credit_releases)            |  |  [settlements], [reminders]    |  |
|  |  [partners]    Business Partners directory         |  +--------------------------------+  |
|  |  [reports]     7 analytical tabs (XLSX exportable) |                                      |
|  +-------------------------+--------------------------+                                      |
+----------------------------|---------------------------------------------|-------------------+
                             | PageFuselage.query / ctx.run / ctx.preview_pdf  |
                             v                                             v
+----------------------------------------------------------------------------------------------+
|                            NORBITAL FUSELAGE WORKSPACE ENGINE (TENANT)                           |
|                                                                                              |
|  +-------------------------+  +-------------------------+  +------------------------------+  |
|  | Policy & Approval Gate  |  | Record Models + DDL     |  | Host Services & Converters   |  |
|  | - 8 team policies       |  | - Transforms & effects  |  | - Native $approval holds     |  |
|  | - the rest: automations |  | - Computed CEL columns  |  | - History & revision ledger  |  |
|  | - Output masking:       |  | - DB checks, uniques,   |  | - File store (20 MiB / 3 MiB)|  |
|  |   default | logistics | |  |   row locks             |  | - Chromium PDF (A4, offline, |  |
|  |   commercial            |  | - Sequence generators   |  |   no scripts, Noto CJK SC)   |  |
|  +------------+------------+  +------------+------------+  +---------------+--------------+  |
|               |                            |                               |                 |
|  +------------+----------------------------+-------------------------------+--------------+  |
|  | Background Execution Layer                                                             |  |
|  |                                                                                        |  |
|  |  [Automations]                    [Sheet Syncs (XLSX/CSV)]     [Kingdee SQL Syncs]     |  |
|  |   - warnings (08:00 + writes)      orders (sheet, lines)        4 write-capable        |  |
|  |   - commission_run                 pricing_floors (price_book)   (orders, order_groups,|  |
|  |   - order_followups              commission_rules (sheet)      order_lines, credit_  |  |
|  |   - give_targets, give_reserved, parties, warehouses (out)     releases); the rest   |  |
|  |     team_day, month_commission                                   read only             |  |
|  +----------------------------------------------------+-----------------------------------+  |
+-------------------------------------------------------|--------------------------------------+
                                                        | sqlserver (TDS, encrypted)
                                                        | per-ledger sys_integration rows
                                                        v
+----------------------------------------------------------------------------------------------+
|                       EXTERNAL KINGDEE KIS SQL SERVER LEDGER(S)                              |
|  - Dynamic runtime connections (Settings -> Connections -> Integrations, no seeded creds)    |
|  - Read-only projections on masters, stock, credit, DO/PO/invoices, payments, t_RP_Contact   |
|  - Transactional write path (SERIALIZABLE + sp_getapplock) for SEOrder/POOrder, order notes, |
|    void and close; opt-in credit limits and the audit of released DOs                        |
+----------------------------------------------------------------------------------------------+
```

---

## 2. Data ownership and ER graph

Models split cleanly into local commercial authority (orders, user profiles, configuration, approvals, statements)
and ERP mirrors populated under `kingdee_sync` (with workspace-owned profile fields on `parties`). Foreign keys are `restrict`
unless marked `owned` (cascade delete) or `opt` (optional reference). The diagram leaves out
`brands`, `brand_assignments`, `check_alerts`, `commission_closings`, `commission_overrides`, `credit_controls`,
`credit_release_orders`, `kingdee_directories`, `logistics_carriers`, `order_amendments`, `order_line_purchase_links`,
`selling_limits` and `stock_balance_history`.

```text
================================= COMMERCIAL GOVERNANCE & SETTINGS =============================

 +------------------------+   +---------------------------+   +------------------------------+
 | commercial_settings    |   | commission_rules          |   | document_templates           |
 | UK: code='default'     |   | UK: (code,currency,       |   | state: draft -> published    |
 | - floor_rule           |   |      effective_on)        |   | DB LOCK when published       |
 | - stock_fresh_minutes  |   | - eligibility_expression  |   | - kind x locale (6 slots)    |
 | - remind_days,         |   | - amount_expression       |   | - version (auto-increment)   |
 |   delivery_order_days, |   | - parameters[]            |   | - print_layout / letterhead  |
 |   prepayment_days,     |   |                           |   |                              |
 |   old_stock_days,      |   |                           |   |                              |
 |   overdue_days,        |   |                           |   |                              |
 |   validity_months      |   |                           |   |                              |
 +------------------------+   |                           |   |                              |
                              +---------------------------+   |   / contract_stamp           |
                                                              +------------------------------+

 +------------------------------+  +-------------------------+  +-----------------------------+
 | commission_runs              |  | user_profiles           |  | credit_releases             |
 | seq: CR-{yyyy}-{0000}        |  | UK: (user_id)           |  | UK: (source, external_code) |
 | preparing -> draft -> closed |  | -> user_id (sys_user)   |  | source_status: blocked ->   |
 | DB LOCK when closed          |  | kingdee_{employee,dept, |  |   released|cleared|         |
 | - commission_statements(own) |  |   biller}_id            |  |   withdrawn|bypassed        |
 |   - commission_lines (own)   |  | notes                   |  | UK: one blocked row a party |
 +------------------------------+  +-------------------------+  | DB LOCK released|bypassed   |
                                                                | approval_status: none|appr. |
                                                                | deliveries[]: every DO of it|
                                                                | -> party                    |
                                                                +-----------------------------+

================================= MASTER DATA & SNAPSHOTS (ERP) ================================

 +------------------------+       +------------------------+       +-------------------------+
 | parties                |       | products               |       | warehouses              |
 | UK:(source,ext_code)   |       | UK:(source,ext_code)   |       | UK:(source,ext_code)    |
 | local: related_party   |       |                        |       | - group_code (floors)   |
 |                        |       |                        |       | local: address_override |
 +-----+------------+-----+       +-----+------------+-----+       +------------+------------+
       |1           |1                  |1           |1                         |1
       |N           |N                  |N           |N                         |N
 +-----+------+ +---+-------------+ +---+----------+ +--------------------------+------------+
 | contacts   | | credit_snapshots| |pricing_floors| | stock_snapshots                       |
 | primary    | | UK:(src,ext)    | |UK:(prod,grp, | | UK:(source, external_code)            |
 | (Kingdee)  | | computed:       | | cur,eff)     | | -> product, warehouse                 |
 | + local    | | credit_available| |computed:     | | - lot_number, on_hand, unit           |
 | rows       | | = limit - used  | | floor_net    | | received_on, arrived_on, shipped_on   |
 |            | |                 | |              | +---------------------------------------+
 +------------+ +-----------------+ |CHECK:        |
                                    | floor>=0     |               +-------------------------+
                                    | import_rev   |               | settlements             |
                                    | IS NULL      |               | UK:(source,ext_code)    |
                                    +--------------+               | packagings: the same key|
                                                                   +-------------------------+

================================= UNIFIED COMMERCIAL AGREEMENTS ================================

                               +-----------------------------------+
                               | orders   seq: TR-{yyyy}-{0000}    |
                               | UK: source_order_key              |
                               | linked: false -> true (once)      |
                               | -> party, warehouse(opt), ledger, |
                               |    owner, payment_terms(opt),     |
                               |    contact(opt), handler          |
                               | rollups: net, tax, total, count   |
                               +-+--+--+---------+-----------+---+-+
                                 |  |  |         |           |   |
       owned (cascade)           |  |  |         |           |   +-----------------+
       +-------------------------+  |  |         |           +----+                |
       |                   +--------+  |         |                |                |
       v (1:N)             v           |         v                v                v (1:N)
 +-----------------+ +--------------+  | +-------------+ +-----------------+ +-----------------+
 | order_lines     | | activities   |  | | order_files | | transactions    | | source_payments |
 | UK:(order,      | | - call/email |  | | linked      | | UK:(src,erp_id) | | UK:(src,ext_cd) |
 |     line_key)   | |   /note/task |  | | unarchived  | | invoice|deliv.  | | rcpt|pay|refund|
 | CHECK:price>=0  | +--------------+  | | <= 20 MiB   | | draft|issd|void | | |offset         |
 | -> product,     |                   | +-------------+ +-----------------+ | allocations[]   |
 |    group (opt)  |                   |                                     +-----------------+
 | reserved        |                   v (1:N)
 +-----------------+         +-----------------------------+
                             | order_groups (batches)      |
                             | sequence,                   |
                             | estimated_delivery_date,    |
                             | source_key (Kingdee sync)   |
                             +-----------------------------+

================================= ERP REPORTING MIRRORS (READ-ONLY) ============================

 +-----------------------+ +------------------------+ +--------------------------------------+
 | source_lot_costs      | |source_stock_commitments| | account_entries                      |
 | UK: (source)          | | UK: (source)           | | UK: (source, external_code)          |
 | JSON lots[]           | | JSON commitments[]     | | one t_RP_Contact entry, both sides,  |
 +-----------------------+ +------------------------+ | or accrual:<month> (GL 2202.03)      |
                                                      | -> party (opt), order (opt)          |
 +-----------------------+ +------------------------+ | remaining, settlements[], offsets[]  |
 | source_purchase_orders| | trade_lines            | +--------------------------------------+
 | UK: (source, period)  | | UK: (source, ext_code) |
 | YYYY-MM PO progress,  | | delivery | invoice,    |
 | duty and import VAT   | | sales | purchasing,    |
 +-----------------------+ | net, tax, cost, margin |
                           +------------------------+
```

---

## 3. Order lifecycle, header ownership and cascade re-pricing

Quotations, sales orders, and purchase orders share `orders` + `order_lines`. Linking is a
one-way gate (`linked: false -> true`); archiving (`archived: true`) is reversible and freezes every
other edit and line delete a person makes until unarchived. What Kingdee changes still comes in.

```text
  [NEW DRAFT ORDER]  (orders create.transform)
   - Must start linked=false; cannot inject write_target / kingdee / ledger / party_name
   - Require a warehouse, active and unarchived payment_terms; a handler, if named, from Logistics
   - admitPartyCheck: active party, direction matches customer|supplier|both, same warehouse ledger
   - Auto-fill: ledger=party.source, party_name=party.name, source_order_key=UUID,
     delivery_address = the party's (sale) or the warehouse's (purchase, self-pickup sale),
     contact = primary contact of party, handler = who handles most of its brands
                                |
                                v
               +---------------------------------+       archived=true
               |        linked = false           | <-----------------------+
               |  (Quotation / Draft SO or PO)   |                         |
               +----------------+----------------+                         v
                                |                                 +-----------------+
        +-----------------------+-----------------------+         | archived = true |
        |                       |                       |         | All edits & line|
        v                       v                       v         | deletes refused |
  [Header edit]          [Line CRUD]             [Draft delete]   | (order_archived)|
  - pricing basis moved? - order_lines.priced()  - Sales: held    | except unarchive|
    (party, warehouse,     fills price/tax/unit    by policy for  +--------+--------+
     currency, tax_incl,   & computes net/tax/     commercial              |
     ordered_on)           total + floor_net       manager review          | archived=false
    --> re-prices ALL    - A write by Sales or   - Manager: direct         |
        existing lines     Procurement --> held    delete (cascade)        +--> back as it was
        via nested layer   ($approval) for a     - Linked: refused
                           Commercial Manager      (order_sealed)
                                |
                                |
                                | Link to Kingdee (linked: false -> true, once)
                                | Pre-confirm transform gates (orders/+model.ts):
                                |   1. No unsaved header term changes (save_before_confirm)
                                |   2. commercial_settings row exists (configuration_missing)
                                |   3. line_count > 0 (lines_required)
                                |   4. No line has pending $approval (lines_pending)
                                |   5. A warehouse, active, and active products on all lines
                                |   6. payment_terms present (errors.payment_terms)
                                |   7. If sales & floor_rule=='refuse': re-check ALL lines
                                |      against LIVE pricing_floors on ordered_on (errors.floor_below)
                                |   8. If the ledger takes writes: the owner's profile names a Kingdee
                                |      employee and department (errors.kingdee_owner_unbound), and its
                                |      handler's a document maker (errors.kingdee_logistics_unbound)
                                | Stamp once:
                                |   - source_order_key (preserve or UUID)
                                |   - party_name
                                |   - write_target (kingdeeWriteTarget of ledger)
                                v
               +---------------------------------+
               |        linked = true            |  (never reverts to draft)
               +----------------+----------------+
                                |
        +-----------------------+-----------------------------------+
        |                       |                                   |
        v                       v                                   v
  [Local edits]         [order_files upload]           [Two-way Kingdee sync]
  - party, currency,    - Refused on an archived       - Outbox pushes create/edit/amend
    ordered_on, owner,    order                          - Read-back mirrors Kingdee header
    terms, lines        - PDF/JPEG/PNG <= 20 MiB           changes & version/status/closed
    editable until                                     - Local delete refused (order_sealed)
    Kingdee voids or
    closes the order
    -> kingdee_ended
  - Order, batches and lines save together, or not at all; Cancel drops everything
  - Re-prices if the pricing basis moves, and pushes the amendment to Kingdee, which refuses
    another party or currency once it has deliveries or invoices of the order
```

---

## 4. Two-way Kingdee SO/PO sync, create and audited amendment

The rules are in [the order lifecycle](0005-kingdee-order-lifecycle.md).
`orders/+kingdee.sync.ts`, `order_groups/+kingdee.sync.ts` and `order_lines/+kingdee.sync.ts` read when the connection's 5-minute check says their tables
moved ([one timer, one question](0002-integration.md)), and push at once from the outbox, each push read back at once. Every SQL batch checks `writeAccount` (`database_guid/recovery_fork_guid`), runs
in a single-trip T-SQL `SERIALIZABLE` batch with `SET LOCK_TIMEOUT 5000`, and acquires an
exclusive transaction `sp_getapplock` keyed by the deterministic `FUUID`.

```text
  OUTBOUND WRITE PATH (orderWriter push -> submitOrder)
  =====================================================
  Confirmed order or line mutation in Fuselage (one held for approval stays here)
       |
       +---> only packaging / order numbers changed: writeOrderNotes writes that note alone, no version
       |
       v
  Compute deterministic FUUID:
   - Native Kingdee order: preserve UUID from source_order_key (kingdee:<acct>:<branch>:<uuid>)
   - Local order: UUIDv8 from SHA-256(['norbital-kingdee-order-v1', order.id, source_order_key])
       |
       v
  Validate pre-flight:
   - writeTarget matches ledger's configured writeAccount & branchNo
   - Resolve Kingdee FItemIDs (party, products, settlement, emp/dept)
   - Line count 1..200; verify writeAccount GUID inside SQL via sys.database_recovery_status
       |
       v
  Build the order: Kingdee's as just read (observe), with the header fields, lines, batch dates and
  deletes changed here over it; a brand-new order as saved here
       |
       +---> Kingdee already holds it (an earlier write of the same save took it): acknowledge, send nothing
       |
       v
  Acquire tx lock: sp_getapplock('norbital:trade:order:<FUUID>', 'Exclusive', 'Transaction')
  Lookup @remote = FInterID in SEOrder (FTranType=81) or POOrder (FTranType=71) by FUUID
       |
       +----------------------------+-----------------------------+
       |                            |                             |
       v (@remote IS NULL)          v (Unaudited:                 v (Audited: FCheckerID>0)
  +--------------------------+        FCheckerID=0, FStatus=0,    |
  | BRANCH 1: CREATE         |        FCancellation=0, FClosed=0) +-------------------+
  | - Allocate FInterID via  |      +--------------------------+  |                   |
  |   ICMaxNum (UPDLOCK,     |      | BRANCH 2: UNAUDITED EDIT |  v (Sales Order;     v (PO)
  |   ROWLOCK)               |      | - Compare live lines vs  |  FCheckDate >=     +----------+
  | - INSERT SEOrder or      |      |   expected lineBasis XML |  '19010102')       | BRANCH 4 |
  |   POOrder, written       |      |   (FEntryID,Item,Qty,Amt)| +----------------+ | AUDITED  |
  |   audited (FStatus=1,    |      | - Mismatch -> 'moved'    | | BRANCH 3:      | | PO: the  |
  |   FCheckerID)            |      |   (retry after read)     | | AUDITED SO     | | same     |
  | - Return $id             |      | - Match -> UPDATE header | | AMENDMENT      | | amendment|
  +--------------------------+      |   & lines in place, add  | | (sourceAmend-  | | (POOrder)|
                                    |   & remove entries       | |  mentSql)      | +----------+
                                    | - Move header rowversion | |                |
                                    +--------------------------+ | - FVersionNo   |
                                                                 |   000..998 ->+1|
                                                                 | - @previous XML|
                                                                 |   exact match  |
                                                                 | - Guard: qty >=|
                                                                 |   FStockQty &  |
                                                                 |   SEOutStock   |
                                                                 | - No delete of |
                                                                 |   shipped/linkd|
                                                                 |   (StockBill21,|
                                                                 |   SEOut,ICSale)|
                                                                 | - Archive old  |
                                                                 |   FInterID     |
                                                                 |   (Cancel=1,   |
                                                                 |   ChangeMark=1,|
                                                                 |   FUUID=NEWID) |
                                                                 | - Update live  |
                                                                 |   SEOrderEntry |
                                                                 |   & AwaitQty   |
                                                                 | - Bump version |
                                                                 | - INSERT       |
                                                                 |   ICOrderAlter |
                                                                 |   [hash16]     |
                                                                 +----------------+

  INBOUND READ-BACK & IMPORT PATH (readKingdeeOrders / readKingdeeOrderLines)
  ===========================================================================
  Rowversion [bookmark, upper) over SEOrder.FOperDate & POOrder.FOperDate (begun again when order
  writes or purchase documents are switched on)
       |
       +---> Matched existing local order (by FUUID / source_order_key / FInterID):
       |       - Overwrites Kingdee header fields (party, currency, ordered_on, owner, terms); an edit
       |         here not sent yet is left alone
       |       - Updates kingdee JSON { fid, reference, version, status, closed, exchange_rate }
       |       - Syncs order_groups by the entries' dates; an order with a batch date still to be sent waits
       |       - Syncs order_lines entries; removes local orphans
       |
       +---> Header, batch date or line Kingdee refused: read again though Kingdee never moved, and
       |       written back to what Kingdee holds
       |
       +---> Unaudited order gone from Kingdee (watched, at most 500): void here
       |
       +---> Held for approval: written all the same; the request stands over what Kingdee changed
       |
       +---> Unreadable in Kingdee: set aside; the rest of the page goes on
       |
       +---> Unmatched live open order created in Kingdee:
       |       - Pass 1: stage draft row (source_order_key='kingdee:...', user-edit locked)
       |       - Pass 2: link the draft (linked=true)
       |
       +---> Order waiting on missing master (party/product/settlement):
               - Queued in cursor waiting list (up to 500 UUIDs) with persisted cursor.attention;
                 quiet ticks make 0 DB queries while preserving health and retry only on token change
```

---

## 5. Kingdee polling patterns, account pinning and health

The Kingdee syncs use four bounded SQL patterns selected to match each table's mutability and
size. Ten optional `<database_guid>/<recovery_fork_guid>` configuration pins prevent cross-ledger
contamination when multiple Kingdee account sets are connected.

```text
+----------------------------------------------------------------------------------------------+
| PATTERN A: ROWVERSION [bookmark, upper) KEYSET PAGING (readSource, polling.ts)               |
|  Syncs: parties, products, warehouses, packagings, contacts                                  |
|                                                                                              |
|  1. Hourly SCHEMA_CHECK_MS (1h): verify rowversion columns have SQL system_type_id = 189     |
|  2. Freeze upper = MIN_ACTIVE_ROWVERSION(); when upper == bookmark, skip page query (1-trip  |
|     idle)                                                                                    |
|  3. Page 999 rows (+1 lookahead) in Latin1_General_BIN2 order; commit rows + cursor together |
|  4. Master feeds run preserveSource 2-phase absence check (sourceKeys) -> active=false       |
|  5. If window duration > maxWindowMinutes (default 15m) -> set health { state:'attention',   |
|     code:'windowLag' } on sys_integration                                                    |
+----------------------------------------------------------------------------------------------+

+----------------------------------------------------------------------------------------------+
| PATTERN B: SERVER-SIDE SHA-256 FINGERPRINTED SNAPSHOTS (readChangedSnapshot)                 |
|  Syncs: settlements, stock_snapshots, stock_balance_history, credit_snapshots,               |
|         credit_controls, source_lot_costs, source_stock_commitments, credit_releases         |
|                                                                                              |
|  SQL computes HASHBYTES('SHA2_256', @data) over canonical JSON/rows on SQL Server            |
|   +-- Hash == cursor.hash --> return 0 rows (zero payload transfer, zero tenant wake)        |
|   +-- stock_commitments gates full orders load on !local_unchanged via orders aggregate      |
|   +-- credit_snapshots skips credit_snapshots/parties reads when Kingdee hash is unchanged   |
|   +-- Hash != cursor.hash --> fetch full snapshot (1 MiB transfer bound) & update cursor     |
+----------------------------------------------------------------------------------------------+

+----------------------------------------------------------------------------------------------+
| PATTERN C: OWNED ORDER WINDOWS (orderWindow, kingdee-owned-v1)                               |
|  Syncs: orders, order_groups, order_lines                                                    |
|                                                                                              |
|  1. Idle 1-trip Kingdee + 0-query DB: orderWindow skips movedSql when bookmark == upper      |
|     and no unaudited orders are watched; when local_unchanged = true, quietOwnedPage returns |
|     0 DB queries even with cursor.waiting non-empty (preserving cursor.attention health)     |
|  2. Cold start (cursor=null): orders pushes FChangeMark=0 + open-only into SQL;              |
|     order_lines sets skipInitialScan=true, bookmarking in 1 query                            |
|  3. readSourceOrderFamilies double-read coherence check; an unreadable order is set aside   |
|     with its reason (`orderSource` health), and every other order goes on                    |
+----------------------------------------------------------------------------------------------+

+----------------------------------------------------------------------------------------------+
| PATTERN D: MONTH BY MONTH (readMonths, monthly.ts)                                           |
|  Syncs: transactions, source_payments, account_entries, trade_lines, source_purchase_orders  |
|  An order's documents start at the lowest FInterID held here (orderFloors)                   |
|                                                                                              |
|  1. One checkpoint: for every month of the book, its count and a digest of its sums          |
|     (ids, amounts, due dates, latest change), computed in SQL                                |
|  2. Months whose digest differs from the cursor's, newest first, as many whole months as     |
|     fit one page -> read whole; rows held here that Kingdee no longer has go (void/inactive) |
|  3. A month whose rows name an order or party not here yet is not marked read: it is read    |
|     again, and the feed answers attention 'monthsWaiting' naming up to three months          |
|  4. Idle: one checkpoint request, nothing written                                            |
+----------------------------------------------------------------------------------------------+

  ACCOUNT PINNING & HEALTH ALERTING
  =================================
  10 optional pins (<database_guid>/<recovery_fork_guid>):
   writeAccount | creditAccount | purchaseAccount | purchaseListingAccount | receivablesAccount
   payablesAccount | stockAvailabilityAccount | stockLotCostAccount | deliveryCostAccount |
   invoiceAnalysisAccount  (account-wide feeds enforce 1 ledger per account set)

  sys_integration: connected, status.health.state == 'attention', status.failing empty
  (a failed read or connection is Fuselage's own alert)
       |
       v (read at every run of the warnings job: 08:00 and every write it listens to)
  Automation: warnings  (policies: reports, warnings) -> tellAttention
       |
       +--> Query active admin sys_user rows
       +--> ctx.notify({ to: admins, title: '<ledger> needs attention',
                         once: '<sys_integration.id>:attention:<day>:<message>' })
```

---

## 6. Pricing math, floor rules and price-book concurrency

All monetary and floor arithmetic uses Effect `BigDecimal` without IEEE-754 floating-point
rounding drift. The `refuse` floor rule is enforced in the model
transforms.

```text
  LINE PRICING PIPELINE (price() in src/service/commercial/+service.ts)
  =====================================================================
  Inputs: quantity, unit_price, discount_pct (0..100), tax_rate (0..100), tax_inclusive, ccy
       |
       v
  base   = round(quantity * unit_price * (100 - discount_pct) / 100, scale=12)
  factor = 1 + round(tax_rate / 100, scale=6)
  gross  = round(base, currencyDigits)
       |
       +-- tax_inclusive == true  --> net = round(gross / factor, currencyDigits)
       |                              tax = gross - net
       |                              total = net + tax  (= gross)
       |
       +-- tax_inclusive == false --> net = gross
                                      tax = round(net * tax_rate / 100, currencyDigits)
                                      total = net + tax

  FLOOR LOOKUP & UNIT CONVERSION (floorFor / floorNetInUnit / quoteBelowFloor)
  ============================================================================
  Sales lines only; requires warehouse.group_code (region)
       |
       v
  Filter pricing_floors:
   product == line.product  AND  currency == order.currency  AND  group_code == wh.group_code
   AND effective_on <= order.ordered_on
       |
       v
  Rank candidates: latest effective_on DESC (one row per product/group_code/currency/day)
       |
       v
  Convert winner.floor_net (computed: round(tax_incl ? price/(1+tax_rate/100) : price, 8))
  into line.unit via floorNetInUnit (scale=8); incompatible unit -> refuse errors.unit_mismatch
       |
       v
  net price = round(unit_price * (100 - discount_pct) / (tax_inclusive ? 100+tax_rate : 100),
                    floor_net.scale)
  below the floor when there is no floor, or the net price is less than floor_net

  THREE FLOOR_RULE MODES (commercial_settings.floor_rule)
  =======================================================
                    +---> 'warn'    --> UI displays a floor warning when a line is
                    |                   below its floor
  Sales write on    |
  orders /          +---> 'approve' --> UI says a manager decides. No extra server rule:
  order_lines ------+                    every order or line Sales writes is held for a
                    |                    Commercial Manager under any floor_rule, and linking
                    |                    is refused while a line waits (errors.lines_pending)
                    |
                    +---> 'refuse'  --> order_lines transform refuses non-system writes:
                                         - missing floor -> errors.floor_missing
                                         - below floor   -> errors.floor_below
                                        AND linking an order re-checks LIVE floors on ordered_on
                                         (ordered_on is the anchor reference)

  PRICE-BOOK XLSX/CSV OPTIMISTIC CONCURRENCY (+price_book.sync.ts & pricing_floors/+model.ts)
  ===========================================================================================
  Export workbook: writes current row.revision into hidden column `import_revision`
  Import workbook:
   - Create row: import_revision must be null or 0        (else refuse errors.price_book_stale)
   - Update row: unit must equal before.unit AND
                 (values unchanged OR import_revision == before.revision)
                                                          (else refuse errors.price_book_stale)
   - Transform strips import_revision before write; DB CHECK enforces import_revision IS NULL
```

---

## 7. Credit exposure, release approvals and the DO audit

Kingdee credit control runs under two supported KIS policies (`kis-sales-out-v1` and
`kis-org-credit-v1`). Under both policies, unaudited blue delivery orders (SO-linked and unlinked)
blocked by credit limits or overdue AR enter `credit_releases` for approval by a Commercial Manager. Kingdee
never says that it refused an audit, so each unaudited DO is judged here as Kingdee would judge it.

```text
  CREDIT EXPOSURE FORMULA (computeCreditExposure, src/integration/kingdee/credit-source.ts)
  =========================================================================================
  kis-sales-out-v1: reads ICCreditOption (FGroupID=2, FCreditControl 2 or 3, FRangeCustom in {1,2,3})
                    + decodes FMainAmtCustom bitmask against 8 ICCreditField catalogue items
                    + loads per-customer limits & overdue days from ICCreditObject
  kis-org-credit-v1: reads t_Organization.FIsCreditMgr / FCreditLimit + fixed 7-term exposure
                     + overdue AR items (v_IC_CreditPlan_AR / ICSale)

  exposure = + invoices_audited     - invoices_paid
             + refunds_unsettled    - receipts_unsettled    - advances_unsettled
             + stock_out_audited    - stock_out_hooked     [+ current_bill when testing a DO]

  credit_snapshots: computed credit_available = credit_limit - credit_used

  CREDIT RELEASE STATE MACHINE & SEPARATION OF DUTIES (credit_releases/+model.ts, releaseMove)
  ==============================================================================================
  Sync judges every unaudited blue DO (ICStockBill type 21) as Kingdee would; one it would refuse:
  Computes content_hash = SHA-256(customer + sorted [item_id, qty, amount]), in SQL
  Opens the customer's row, or joins the open one (one blocked row a party):
   external_code = 'party:<code>' (':2' and on for later rows), deliveries[] = every blocked DO
  Effect notes it: manager + finance + logistics + order.owner are told
       |
       v
  +-------------------------------------------------------------------+
  |  source_status = 'blocked', approval_status = 'none'              |
  |  computed status = 'blocked'                                      |
  +--+-----------------------------------+----------------------------+
     |                                   |
     | Member requests release           | Kingdee state changes before approval:
     | (sets route: one_time|permanent,  |  - DO deleted/cancelled   --> 'withdrawn'
     |  reason; which of the customer's  |  - no longer blocked      --> 'cleared'
     |  blocked DOs: approved_fids)      |  - audited without an     --> 'bypassed'
     | permanent: raise_from = the limit |    approval here              told likewise
     |  now, raise_to = owed + the DOs   |
     |  asked for, or a ceiling set      |  While held, the read keeps the row in step;
     | One approval, a manager's:        |  the approval checks the DOs are still as asked
     |  - Sales, Finance -> a manager    |
     |  - A manager -> another manager   |
     | (Nobody approves their own)       |
     | While held: 'Waiting for approval'|
     |   and nothing changes in Kingdee  |
     v
  +-------------------------------------------------------------------+
  |  source_status = 'blocked', approval_status = 'approved'          |
  |  computed status = 'approved'                                     |
  |  approved_hashes = each chosen DO's content_hash when asked       |
  |  Told likewise: manager + finance + logistics + order.owner       |
  |  With directWriteCreditLimit (credit_releases kingdee write):     |
  |   one transaction under the customer's lock:                      |
  |   - permanent -> limit = max(limit, owed + approved DOs not yet   |
  |     audited that fit), within raise_to, never from below          |
  |     raise_from                                                    |
  |   - one_time  -> limit untouched                                  |
  |   - and audit each DO as Kingdee does (credit-limit-write.ts)     |
  |   or write nothing and say why (gone, void, changed, return,      |
  |   closed period, no stock, kept for others, no user, no limit,    |
  |   limit lowered, more needed)                                     |
  |  Without it: someone audits the DO in Kingdee                     |
  +--+---------------------------+-----------------------+------------+
     |                           |                       |
     v                           v                       v
  [DO changed, or more        [DO audited, hash        [DO audited, hash
   needed than agreed]         matches approval]        differs]
     |                           |                       |
     v                           v                       v
  source_status stays         'released' (locked)     'bypassed' (locked)
  'blocked', approval_status
  back to 'none': it needs     What is still blocked, or blocked later, opens the customer's
  another approval             next row (party:<code>:<n>); closed rows stay locked.
```

---

## 8. Stock projection, reservation, warnings and lot cost

The rules, states and guarantees are in [stock projection and reservation](0008-stock-projection-and-reservation.md).
The projection combines lot balances (`stock_snapshots`) with open order lines, what they reserve, and the orders only
Kingdee holds (`source_stock_commitments`). The pricing floor editor compares a floor with the weighted average cost of
the lots in stock.

```text
  THE PROJECTION, ONE LIST PER PRODUCT AND WAREHOUSE (src/service/projection/+service.ts)
  =======================================================================================
  +------------------+   +--------------------------+   +--------------------------+
  | stock_snapshots  |   | order_lines on the date  |   | source_stock_commitments |
  | = Kingdee stock  |   | of their batch, in their |   | (order not held here)    |
  | by warehouse     |   | order's warehouse, and   |   |                          |
  |                  |   | what each reserves       |   |                          |
  +--------+---------+   +------------+-------------+   +------------+-------------+
           |                          |                              |
           +--------------------------+------------------------------+
                                      v
        In each warehouse alone: its stock less what is reserved there, then every
        delivery from it from today on, by day:
          goods there by that day  =  that stock + purchases due by then
          wanted so far            =  this delivery and all before it
          left >= 0  -> OK (leans on stock, or on a named purchase)
          left <  0  -> SHORT by that much, until the purchase that covers it
          what another warehouse has left is never counted; no warehouse -> SHORT by all
                                      |
              +-----------------------+------------------------+
              v                       v                        v
        Delivery plan, an       warnings job: orders     Reserve: only out of
        order's Impact tab      that flip, or are due    Available in the warehouse
        (project, impact)       and have no goods        (stock - reserved - due)
                                                         (checkReserve)

  THE ALERTS (src/automation/+warnings.automation.ts, src/service/warnings/{+service.ts,io.ts})
  =============================================================================================
  on: 08:00 | 00:00 after a planned date | stock_snapshots.on_hand | order_groups date | order_lines
      | orders | source_stock_commitments   (batch 10 s)
       |
       v
  stockAvailability(book as_of 'approved') --> every product's approved projection
       |
       +--> tellAttention: ledgers asking for attention -> administrators, once a day
       +--> a change:   short, again (can be fulfilled again), reserved_short: each when it flips
       |
       +--> 00:00:      clear order_lines.reserved where the planned date has passed
       |
       +--> 08:00:      reservations_released   due within reservation_release_days, no DO: released
       |                unfulfilled_so   due within unfulfilled_so_days, with whom it leaves short
       |                unfulfilled_po   due within unfulfilled_po_days, with whom it leaves short
       |                short            due within remind_days, no goods
       |                undelivered      due within delivery_order_days, no DO in Kingdee
       |                late             deliveries past their date
       |                late_purchase    purchases past their date
       |                reserved_short   reserved goods missing
       |                details          rows to put right (what nobody can place -> admins)
       |                unprepaid        audited sales orders whose terms ask for money before the goods
       |                                 and whose customer has not paid it (-> finance too)
       |                unpaid           invoices as they pass overdue_days (-> finance too)
       |                old_stock        lots as they pass old_stock_days, a notice of its own
       v
  one notice a person: "Orders affected: N. Please review."  -> order.owner + managers + logistics
  check_alerts remembers what was told of flips and limits; what no longer holds is forgotten

  WEIGHTED-AVERAGE LOT COST UNDER A PRICING FLOOR (averageLotCost, src/service/lot_cost/+service.ts)
  ==================================================================================================
  positive stock_snapshots of the product, in a unit and currency that fit
       |
       v
  Cost of each lot: what was paid for it over what came (source_lot_costs)
  Any lot without a cost -> null, and no warning is shown
       |
       v
  sum(quantity x cost) / sum(quantity)  ->  the floor warns when it is below this
```

---

## 9. Bilingual document publishing and on-demand PDF pipeline

Six fixed document slots (`{quotation, sales_contract, purchase_contract}` x `{en, zh}`) live in
`document_templates`. Published versions are DB-locked as historical evidence; PDFs render on
demand in memory without creating stored file rows unless a user files a signed copy in
`order_files`.

```text
  SLOT & LANGUAGE RESOLUTION (src/lib/order-document/order-document.ts)
  ===============================================================
  Order { direction, trade } + what the person asks for (quotation | contract)
       |
       +--> kind:   direction=='sales', quotation              --> 'quotation'
       |            direction=='sales', contract               --> 'sales_contract'
       |            direction=='purchasing'                    --> 'purchase_contract'
       |
       +--> locale: trade.kind == 'domestic'                   --> 'zh'
       |            trade.kind == 'foreign'                    --> 'en'
       |
       +--> select NEWEST document_templates row where
            (kind, locale, status == 'published')

  TEMPLATE VERSION LIFECYCLE (document_templates/+model.ts)
  =========================================================
  [draft (v1)] --edit/validate--> [published (v1)]  (DB constraint LOCKED)
                                        |
                                        +--- "Revise" clones fields ---> [draft (v2)] -> ...

  RENDERING & STAMP PIPELINE
  ==========================
  Resolved template + Order + Lines + Party + Contact + Logistics Handler
       |
       +--> Seller contract_stamp gate:
       |      - sales (quotation / sales_contract): ON unless a clean copy is asked for
       |      - purchasing (purchase_contract):     ALWAYS null (never stamps a supplier PO)
       |
       +--> Render mode dispatch:
              |
              +-- 1. print_layout attached (HTML <= 3 MiB, UTF-8)
              |       Replace {{field}}, {{#lines}}...{{/lines}},
              |       {{letterhead}} & {{stamp}} (PNG <= 512 KiB data URIs),
              |       cnyInWords, kg->tonne & KGS/MT helpers (all values HTML-escaped)
              |       --> { layout_html }
              |
              +-- 2. no print_layout (built-in A4 HTML)
                      the layout's body, with commercialDocument()'s terms and lines table
                      where it says {agreement}, + letterhead/stamp injection --> { html }
       |
       v
  ctx.preview_pdf(source, { page: 'A4' })
   - Chromium headless converter: scripts BLOCKED, external network BLOCKED, Noto Sans CJK SC
   - Single order: displayed in browser PDF preview modal (in-memory only)
   - Multi-order:  bundled client-side into .zip archive (buildZipArchive, src/service/zip/+service.ts)
   - Signed copy returned by customer/supplier: manually uploaded to order_files
     (unarchived orders only; PDF/JPEG/PNG <= 20 MiB)
```

---

## 10. Commission: the rule of the order's date, CEL evaluation and the last day to pay

Commission is a closed system: it is worked out from the records as they stand and from nothing else. The month's table
is calculated live; a commission run keeps what was paid, and the next one pays the difference to what the records say by then.

```text
  1. WHAT GOES IN
  ===============
  invoice line    trade_lines (net, quantity, date)
  whose it is     transactions.employee -> user_profiles.kingdee_employee_id -> member
  money           source_payments (received_on, settled_on, allocations)
  rule            commissionRule(commission_rules, order.currency, order.ordered_on)
                    the active rule whose window covers ordered_on
  floor           pricing_floors on ordered_on, for the order's warehouse group

  2. MONTHLY COMMISSION EVALUATION (src/service/commission/{+service.ts,io.ts})
  =============================================================================
  What counts:
   - Active receipts and refunds matched to an issued invoice of a linked, non-void sales order.
   - A receipt counts when received_on <= the last day its order's version sets: the invoice's due
     date (payment_terms), or invoice date + 30 days (thirty_days). Later money earns nothing.
   - A refund always takes its share back. Offsets are not money.
   - The month is the one Kingdee matched the payment in (settled_on).
   - Each receipt earns its share of the full commission below, capped at 100% of the line: what is
     earned up to it, rounded, less what was earned before it. No cent is lost or paid twice.
       |
       v
  For each invoiced line (trade_lines, with what source_payments.allocations settled of it),
  build CEL context (exact decimals, min/max):
   - quantity       = abs(fact.quantity)
   - net            = abs(fact.net_amount)
   - floor_net      = floorFor(order, warehouse.group_code, line, pricing_floors) on ordered_on
   - ratio          = unitRatio(line.unit, rule.basis_unit)  (SI mass: kg <-> t)
   - basis_quantity = quantity * ratio
   - spread         = (net / quantity - floor_net) / ratio    (scale=18)
   - Default amount_expression:
       basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)
   - Negative credit invoice / return --> BigDecimal.negate(amount)
       |
       v
  Line status classification:
   - resolved | ineligible (0)
   - Unresolved blockers: rule_missing | floor_missing |
                          unit_mismatch | expression_error | owner_unverified | due_missing |
                          receipt_unmatched (its invoice lines have not arrived)
   - no_rule_gap: no version covers the order's date, which earns 0
       |
       v
  Aggregate per (owner, currency):
   - amount     = the resolved lines added up
   - unresolved = how many lines could not be calculated, shown beside the amount

  3. WHAT A RUN PAYS (+commission_run.automation.ts & src/service/commission/+service.ts)
  =======================================================================================
  any input changes -> a minute later the open run is gone through again; only differences are written
  each closed month M, oldest first, a few months an automation run:
     due(M, line)  = the calculation above, today          e.g. INV-2 in October    52.50
     paid(M, line) = closed runs' lines for M added up                               0.00
     adjustment    = due - paid, where it is not zero                               52.50
     a line that cannot be worked out moves no money and is named again
  then the run's own month, line by line, and the exceptions agreed to for it

  statement = earned + adjustments + carried in
     >= 0 : paid
     <  0 : pays nothing; carried to the next run, or to recover if the salesperson has left
```

---

## 11. Financial analysis, as-at balances and trade lines

All financial reports keep every currency separate (no fabricated FX rollups). The sole FX
conversion in the workspace converts foreign sales net to inventory cost currency using the
Kingdee exchange rate so a sale's margin is computed accurately.

```text
  A. SALES AND PURCHASES (trade-report.svelte + src/service/trade_reports/{+service.ts,io.ts})
  ============================================================================================
  One report seen from either side, added up by the database.

  Dated by           Sales and purchases alike
  order              orders, order_lines here (linked, not void)
  delivery/receipt   trade_lines kind=delivery
  invoice            trade_lines kind=invoice
       |
       +--- unpaid: what is left on the invoices of the period's orders (account_entries),
       |    by the order's currency, in the ledger currency
       +--- cost, margin: on trade_lines where Kingdee costed it ('commercial' leaves them out)
       +--- purchases only: duty, import VAT (source_purchase_orders)
       v
  a currency and a unit at a time; by party, model, person or day, or line by line

  B. AS-AT RECEIVABLES / PAYABLES (aging-report.svelte + src/service/accounts/+service.ts)
  ========================================================================================
  Inputs: direction (sales | purchasing), as_of (from 2024-12-31), basis ('left' | 'invoiced')
       |
       v
  accountsRead: account_entries of that direction with something left at the end of as_of
       |
       v
  As-at balance:
   left(as_of) = remaining now + SUM(settlements.amount WHERE settlement.on > as_of)
       |
       +-- basis == 'invoiced' (not taken off): each invoice as billed
       |
       +-- basis == 'left' (agedEntries): per (ledger, party, currency) take each credit
       |     note off the invoice it belongs to: Kingdee's offsets; the invoice it reverses
       |     (not a month-end estimate); the one standalone VAT invoice of the same amount
       |     within 45 days, else several that add up exactly; the reversed invoice; the
       |     same order. Leftover credits + unapplied receipts pay the oldest due first,
       |     undated last
       v
  Buckets by (as_of - due_on): not_due | 1_30 | 31_60 | 61_90 | over_90 | undated
  Concerns: over limit, or overdue past 30 / 60 / 90; "Unaged" = owed with no open invoice
  Payables: related parties apart; the month's accrual (GL 2202.03) as "Not yet invoiced"
  Credit (credit-report.svelte, src/service/accounts/+service.ts): the same read and buckets beside each limit;
   a row opens the customer's open invoices (openInvoices), each with what was taken off it

  C. CUSTOMS CHARGES OF A PURCHASE (src/service/purchase_listing/+service.ts)
  ===========================================================================
  Expenses from Kingdee ICExpenses: code '005' (customs duty), code '002' (import VAT)
       |
       v
  allocateExpenses(): weight by ICHookRelations (fallback: quantity)
   - Round each line share half-up to currency digits
   - Assign rounding remainder to the LAST line so SUM(allocated) == exact expense invoice total
   - Expenses without matching PO or dated before start surface as explicit side notices
```

---

## 12. Access control, field masking and separation of duties

The teams, their policies and what each may do are in [the architecture](0001-architecture.md#6-access-control). Source names
policies, never teams, and an approval step goes to the teams holding its policy. Two rules hold it together:

- **`review`** (`src/service/order_review/io.ts`) holds a write by Sales or Procurement for the `manager` policy. Linking an approved
  order and releasing reserved goods are direct. While the request is pending nobody changes what it holds, its approver
  and an administrator included; the Kingdee feeds still write. A manager who wants a change requests changes, and the
  writer's next save starts the request again with no signatures.
- **Named queries** hide fields: `logistics` removes prices, totals, floors, costs, margins and credit amounts; `commercial`
  removes the booked cost of a sales line.

The policies of background work:

```text
+-------------------+--------------------+-----------------------------------------------------+
| (System)          | (none - syncs/RPC) | kingdee_sync: writes every ERP mirror + orders      |
| -> kingdee_sync   |                    |   (linking, void, close) + order_lines; on          |
|                   |                    |   credit_releases writes sync fields only (never    |
|                   |                    |   approve; it takes a lapsed approval back).        |
+-------------------+--------------------+-----------------------------------------------------+
| (System)          | (none - auto)      | reports + warnings: read what the projection and    |
| -> warnings job   |                    |   the morning checks need, and the members to tell; |
|                   |                    |   write check_alerts; release lapsed and no-DO      |
|                   |                    |   reservations via ReservationReleaseService.       |
+-------------------+--------------------+-----------------------------------------------------+
| (System)          | (none - RPC)       | reports + commission: read every invoice, receipt   |
| -> month_         |                    |   and rule, and answer the caller with their own    |
|    commission     |                    |   month, or everyone's for managers and finance.    |
+-------------------+--------------------+-----------------------------------------------------+
```

---

Back to [Documentation index](README.md)
