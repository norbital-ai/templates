# RFC 0010 — Query & Sync Efficiency, Invoicing & AP Aging Primitives, and Multi-PO Linking

- **Status:** Proposed
- **Scope:** `norbital-trade-operations` template + targeted `@norbital-ai/fuselage` / Colony live-runtime adjustments
- **Audience:** Product owners, operators, and engineers (accounting concepts are explained in plain language — no accounting background assumed)

This RFC consolidates five connected topics:

1. **Why app navigation lags, how Kingdee sync creates contention, and the target delta-first query architecture** (including resets and migrations).
2. **Invoicing 101 in Kingdee (plain-English guide + database ASCII diagrams):** how normal invoices, immediately settled / prepaid invoices, credit notes, and debit/expense notes actually work.
3. **Purchase Order per-item estimated payment dates & how AP Aging occurs** (why Kingdee does not store this on PO lines, and how to add pre-invoice cashflow visibility without breaking accounting reconciliation).
4. **Sales Order line ↔ Purchase Order linking (`1:N` multi-PO support):** verified Kingdee internals for `SEOrderEntry.FEntrySelfS0173` and how to support multiple POs per SO line without breaking legacy Kingdee reports.
5. **Commissions UI cleanup:** removing the redundant gap warning banner.

---

## 1. Navigation Lag, Sync Contention & Final Query Architecture

### 1.1 Why navigating the app feels slow today

There are **two separate problems** compounding each other:

1. **Periodic contention from the Kingdee integration sync (every 5 minutes).**
2. **Every-click heavy page queries** pulling thousands of rows into the browser on tab switches.

```text
TODAY (WHY NAVIGATION STALLS)

  [Kingdee Sync cron every 5 min]                 [User clicks Sales / Dashboard / Warehouse]
     |                                               |
     | 1) checkKingdee() probes 36 SQL Server        | Fires 9 parallel live queries on Sales
     |    tables (3–14 s even when idle).            | (several with limit: 10,000 rows!)
     | 2) If any SQL Server txn is open              | + deep nested PO/DO joins.
     |    (MIN_ACTIVE_ROWVERSION <= @@DBTS),         |
     |    check() returns {} -> ALL 23 feeds fire!   |
     | 3) Runs PASS_READS = 6 concurrent readers     |
     v                                               v
  +-----------------------------------------------------------------------------------+
  |           TENANT POSTGRES POOL: CONNECTIONS = 4  (inside 2-vCPU VM)               |
  |   6 sync readers + 4 sync writers compete with interactive user navigation reads  |
  +-----------------------------------------+-----------------------------------------+
                                            |
                                            | Sync writes even 1 row to orders / stock
                                            v
  +-----------------------------------------------------------------------------------+
  |  LiveHub.applyCaptured() EVICTS every snapshotCache entry touching that model.    |
  |  Any page left >30 s ago must re-run full 10,000-row Postgres queries from scratch|
  +-----------------------------------------------------------------------------------+
```

#### What is `<tenant>/live` in host logs?

Every tenant runs inside an isolated Colony runtime **cell** keyed `<tenant>/<environment>`. `<tenant>/live` is simply the tenant's live workspace cell (as opposed to a Studio preview branch). When logs show `cells: <tenant>/live: retired`, Colony is recycling the cell for a release cutover or maintenance. If a release includes a schema migration on a model that still has an open approval (for example, an unapproved order), PostgreSQL's history guard rejects the migration (`History schema change waits for open approvals of orders`), and the follow-up loop retries with backoff — each attempt briefly retiring and re-preparing the cell (1–3 s). That is a blocked release cutover, not a crash.

---

### 1.2 Exact inventory of unnecessary work happening today

| Area                                         | What happens today                                                                                                                                                                                                                                                                                                                                                                                       | Why it is unnecessary / expensive                                                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sync concurrency vs. DB pool**             | `PASS_READS = 6` (`oss/packages/fuselage/src/engine/sync/read.ts`) and `DELIVERY_CONNECTIONS = 4` share a tenant pool capped at `CONNECTIONS = 4` (`norbital/apps/colony/src/lib/hosting/lifecycle/branches.ts`).                                                                                                                                                                                        | Background sync can occupy 100% of the tenant's Postgres connections, queuing every user click behind sync writes.                                                                                                           |
| **Kingdee change check (`check.ts`)**        | Every 5 minutes, `checkKingdee()` scans/checksums **36 SQL Server tables** in one query (3–14 s even when nothing changed). If _any_ SQL Server transaction is open (`settled = 0`), it returns `{}` and runs **all 23 feeds**. One `ICStockBill` or `SEOrder` change also triggers **12+ feeds at once**.                                                                                               | Slow historical/accounting feeds (`account_entries`, `source_purchase_orders`, `trade_lines`, `source_payments`) get polled as aggressively as real-time operational feeds (`orders`, `stock_snapshots`, `credit_releases`). |
| **Sales Orders page (`orders-view.svelte`)** | Calls `stockReadFor(ctx)` (`src/lib/cover.ts`) on every visit: **9 parallel live queries**, most with `limit: 10_000` (`products`, `warehouses`, `stock_snapshots`, all open `order_lines`, `stock_balance_history`, `othersRead`, `source_stock_commitments`), then runs `stockProjection()` in the browser across **every product × warehouse** just to compute the red `Short` badge on visible rows. | Only the SKUs appearing on the currently visible page of orders need shortage status. Pulling 10,000 rows for the entire catalog wastes DB I/O, JSON serialization, WS bandwidth, and browser CPU on every visit.            |
| **Sales Orders collapsed list include**      | `orderInclude` eagerly joins `lines.purchase_order.lines` (`limit: 50` _per SO line_) even on collapsed rows, alongside `lines.purchase_order_line`.                                                                                                                                                                                                                                                     | Multiplies JSON row payload unnecessarily when the specific linked PO line (`lines.purchase_order_line`) is already joined.                                                                                                  |
| **Dashboard (`+dashboard.page.svelte`)**     | Calls `accountsRead('sales', day.today)` with **`limit: 10_000`** rows + `commissionReport('mine')` (`limit: 5_000`) just to render a single `Overdue` KPI total.                                                                                                                                                                                                                                        | Streaming thousands of historical `account_entries` rows to the browser just to compute one sum.                                                                                                                             |
| **Dormant view re-reads (>30 s)**            | Client `linger` (`fuselage.ts`) unsubscribes a view 30 s after leaving a page, moving its snapshot into `retained_answers` (5 min TTL). Meanwhile, any 5-minute sync write evicts the server's `snapshotCache` for that model, forcing a full Postgres re-read when the user navigates back.                                                                                                             | Navigating `Sales → Dashboard → Sales` a minute later pays the full query cost again even if only 1 row changed.                                                                                                             |

---

### 1.3 How the current live engine works vs. "query once, then deltas"

Fuselage's live engine **is already delta-based** while a view is subscribed:

- One shared `EventSource` SSE connection serves all browser tabs (`oss/packages/fuselage/src/page/stream.ts`).
- When rows change in Postgres, `LiveHub` diffs the changed columns against subscribed views and pushes compact **JSON Patch `delta` frames** (not full re-queries).
- When a view unmounts, it **lingers subscribed for 30 s** (returning within 30 s = 0 queries), then drops the server subscription and keeps the snapshot in `retained_answers` for 5 minutes (sending `{ known: sha256 }` on return so unchanged views get a tiny `{ t: 'same' }` reply).

**Why not keep every view subscribed forever with zero limits?**
Unbounded lifetime subscriptions across every filter/search combination a user visits would grow server RAM toward the per-cell ceiling (`LIVE.cellBytes = 128 MiB`, `LIVE.perConnection = 500`) and force every database commit to run diff logic against hundreds of forgotten views.

**What _is_ feasible — and achieves "query once, then deltas" cleanly and safely:**

```text
TARGET ARCHITECTURE (ISOLATED POOLS + RIGHT-SIZED QUERIES + DELTA CATCH-UP)

  +--------------------------------------------------------------------------------+
  | BROWSER CLIENT                                                                 |
  |  Tier 1 (Session-scoped tiny lookups: warehouses, settlements, settings, etc.) |
  |    -> Mounted once at app layout: 1 initial query per session + live deltas.   |
  |  Tier 2 (Page views: Orders, Dashboard, Warehouse, Invoices)                   |
  |    -> Narrow queries (<1,000 rows, <100 KB).                                   |
  |    -> Extended linger (5 min under 4 MiB LRU cap): tab-hopping = 0 re-queries. |
  |    -> Re-entry after eviction sends { known, sinceV, epoch } for delta catchup.|
  +--------------------------------------+-----------------------------------------+
                                         | 1 shared SSE stream (JSON Patch deltas)
                                         v
  +--------------------------------------------------------------------------------+
  | LIVEHUB (INSIDE TENANT CELL)                                                   |
  |  - Bounded Commit Delta Ring Buffer (last 256–512 commits, tagged by epoch/v)  |
  |    * Same epoch & sinceV in ring buffer & <= threshold rows changed:           |
  |        -> Replay missed delta ops only (ZERO Postgres re-query!).              |
  |    * Migration / reset / release cutover / permission change / buffer overflow:|
  |        -> Emit { t: 'close', release } or full snapshot { t: 'answer' }.       |
  +-------------------------+-----------------------------------+------------------+
                            |                                   |
         [Interactive Lane: reserved permits]      [Background Sync Lane: max 2 permits]
                            |                                   |
                            v                                   v
  +--------------------------------------------------------------------------------+
  | TENANT POSTGRES POOL (CONNECTIONS = 6–8)                                       |
  |  - Interactive reads NEVER wait behind background sync or automations.         |
  |  - Sync capped at PASS_READS = 2 (below pool size).                            |
  +--------------------------------------------------------------------------------+
                                                                ^
                                                                |
  +--------------------------------------------------------------------------------+
  | TIERED KINGDEE POLLING                                                         |
  |  - Fast tier (every 5 min): orders, stock, credit_releases (versioned checks). |
  |  - Slow tier (every 15–30 min or on invoice/contact bump): account_entries,    |
  |    source_purchase_orders, trade_lines, source_payments.                       |
  |  - On open SQL Server txn (settled = 0): retry/skip instead of blasting all 23 |
  |    feeds at once.                                                              |
  +--------------------------------------------------------------------------------+
```

#### Accounting for Resets, Schema Migrations, Deployments & Permission Changes

A long-lived delta cache is only safe if stale states are **impossible**. Every invalidation boundary is handled explicitly:

| Event                                                                    | What happens                                                                                                                                                                                               | Why state can never drift                                                                                                          |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Release cutover / schema migration**                                   | Server calls `LiveHub.close(release)` → emits `{ t: 'close', release }`. Client clears `retained_answers`, drops all `sinceV` cursors, reconnects to the new cell generation, and fetches fresh snapshots. | Already enforced in `hub.ts` and `fuselage.ts`; delta ring buffer is generation-scoped and wiped on cell close.                    |
| **Workspace / tenant data reset**                                        | Cell retires and starts a new generation/epoch (new branch/database).                                                                                                                                      | Client receives `close` / new `hello` with a different epoch; `sinceV` from the old epoch is ignored and a fresh snapshot is sent. |
| **User role / team / policy change or midnight date rollover (`today`)** | `LiveHub` detects `PRINCIPAL`, membership table, or `membershipDay !== today` changes and disconnects the stream.                                                                                          | Forces re-authorization and clean re-snapshotting with the new row-level security scope.                                           |
| **Bulk import or initial Kingdee backfill**                              | Commit count exceeds the ring buffer window (or touched rows exceed `decidePatchStrategy` threshold).                                                                                                      | `LiveHub` automatically falls back to a full `{ t: 'answer' }` snapshot instead of replaying huge deltas.                          |

#### Concrete implementation steps for Section 1

1. **Reduce sync reader concurrency (`oss` + `norbital`):** Lower `PASS_READS` from `6` → `2` in `oss/packages/fuselage/src/engine/sync/read.ts`; raise tenant `CONNECTIONS` from `4` → `6` (or `8`) in `norbital/apps/colony/src/lib/hosting/lifecycle/branches.ts` and cap background sync/automation DB usage below interactive capacity.
2. **Fix `checkKingdee()` fan-out (`trade-operations`):** Do not fall back to running all 23 feeds when `MIN_ACTIVE_ROWVERSION() <= @@DBTS` (skip that tick or compare per-table `FOperDate` / `FModifyTime`); separate fast operational feeds from slower analytical feeds.
3. **Eliminate unnecessary rows pulled on navigation (`trade-operations`):**
   - **Sales Orders (`orders-view.svelte`):** Scope `salesStockRead` to only the `product` IDs visible on the active order list page (instead of all 10,000 SKUs), and remove `lines.purchase_order.lines` (`limit: 50`) from collapsed list `orderInclude`.
   - **Dashboard (`+dashboard.page.svelte`):** Replace the `limit: 10_000` `account_entries` read with a narrow overdue/aggregate query.
   - Audit every page against Fuselage's built-in warning threshold (`<= 1,000 rows`, `<= 100 KB` per live query).
4. **Upgrade live client retention (`oss`):** Increase client view `linger` from `30 s` → `5 min` (under a strict per-connection byte LRU cap), keep small shared lookup queries alive at session scope, and add a bounded generation-scoped delta catch-up buffer in `LiveHub`.

---

## 2. Invoicing & Accounting 101 in Kingdee (Plain-English Guide)

If you don't come from an accounting background, ERP finance tables look intimidating because accounting separates **three moments that feel like one event in real life**:

1. **The Promise (Order):** You agree to buy or sell goods (`SEOrder` / `POOrder`). _No accounting debt exists yet._
2. **The Physical Move (Delivery / Receipt):** Goods leave or enter the warehouse (`ICStockBill`: Sales DO `21` or Purchase GRN `1`). _Inventory changes, and you now have un-invoiced goods, but the formal tax bill may not exist yet._
3. **The Legal Bill & Cash (Invoice + Payment):**
   - **Invoice (`ICSale` / `ICPurchase`):** The official bill saying "you owe money" (**Receivable / AR** when a customer owes us; **Payable / AP** when we owe a supplier).
   - **Cash Movement (`t_RP_NewReceiveBill`):** Money actually entering or leaving the bank — either **before** the invoice (**Prepayment**: `预收单` from a customer / `预付单` to a supplier) or **after** the invoice (**Receipt** `收款单` / **Payment** `付款单`).
   - **Settlement / Verification (`核销`, `t_RP_NewCheckInfo` + `t_rp_CheckEntry`):** The accounting step that **matches** a cash payment (or a credit note) against a specific invoice so that the invoice's remaining unpaid balance (`FRemainAmount`) drops to `0`.

```text
HOW AN ORDER BECOMES AN INVOICE AND GETS SETTLED (REAL-LIFE TIMELINE)

  Step 1: Agreement         Step 2: Warehouse           Step 3: Legal Bill          Step 4: Cash & Match (核销)
  +------------------+      +---------------------+     +---------------------+     +---------------------------+
  | Sales Order (SO) | ---> | Sales DO (Type 21)  | --> | Sales Invoice       | --> | AR Ledger (t_RP_Contact)  |
  | SEOrder (81)     |      | ICStockBill         |     | ICSale (80 VAT /    |     | Matched against:          |
  +------------------+      +---------------------+     |         86 Ord)     |     |  - Prepayment (预收单)    |
                                                        +---------------------+     |  - Receipt (收款单)       |
                                                                                    |  - Credit Note (红字发票) |
                                                                                    +---------------------------+

  +------------------+      +---------------------+     +---------------------+     +---------------------------+
  | Purchase Ord (PO)| ---> | Purchase GRN (Typ 1)| --> | Purchase Invoice    | --> | AP Ledger (t_RP_Contact)  |
  | POOrder (71)     |      | ICStockBill         |     | ICPurchase (75 VAT /|     | Matched against:          |
  +------------------+      +----------+----------+     |             76 Ord) |     |  - Prepayment (预付单)    |
                                       |                +---------------------+     |  - Payment (付款单)       |
                                       | (import duty/VAT/freight hooked here)      |  - Credit Note (红字发票) |
                                       v                                            +---------------------------+
                            +---------------------+                                              ^
                            | Expense Bill        | ---> t_RP_ARPBill (其他应付单) ---------------+
                            | ICExpenses (77)     |      (adds supplier debit/expense to AP)
                            +---------------------+
```

### 2.1 The 3 Invoice Variants — Plain-English Explanation & Where Each Lives

In Kingdee KIS, ledgers configured for credit/installment billing (`赊销` / `分期收款销售` / `赊购`, rather than cash-register `现销` / `现购`) post **every audited invoice** into the AR/AP ledger (`t_RP_Contact`). Here is how all three real-world variants appear:

#### Variant 1 — Immediately Settled Invoices (Paid Upfront or Same Day)

- **What it means in plain English:** Either the money was already paid _before_ the invoice existed (**Prepayment / Deposit**), or the money is paid on the **same day** the invoice is issued — so the bill is immediately cleared (`FRemainAmount = 0`).
- **How Kingdee stores it:**
  - The invoice is still a normal positive row in `ICSale` (`FROB = 1`) or `ICPurchase` (`FROB = 1`), creating a normal `t_RP_Contact` row (`FType = 3` AR or `4` AP).
  - The money lives in `t_RP_NewReceiveBill`:
    - **Prepayment (`FPre = 1`):** `预收单` (`FClassTypeID = 1000014`, customer paid upfront) or `预付单` (`FClassTypeID = 1000018`, we paid supplier upfront). _(In typical commodity trading workflows, the majority of invoices — often 75–90% — settle against prepayments!)_
    - **Same-day Receipt / Payment (`FPre = 0`):** `收款单` (`1000005`) or `付款单` (`1000016`) verified with `FCheckDate <= FFincDate`.
  - `t_RP_NewCheckInfo` + `t_rp_CheckEntry` links the invoice (`FType = 3` or `4`) to the payment bill (`FType_SRC = 5` or `6`), dropping `t_RP_Contact.FRemainAmount` to `0`.

#### Variant 2 — Credit Notes (`红字发票`, "Negative Invoices" / Reversals & Returns)

- **What it means in plain English:** A credit note **reduces or cancels** what is owed — for example, goods were returned, the wrong price/tax rate was billed, or a VAT invoice must be voided and re-issued in the next month. Instead of deleting an audited invoice (illegal in accounting), Finance issues a negative ("red-letter") invoice.
- **Where it lives in Kingdee:**
  - **In the exact same `ICSale` / `ICPurchase` tables**, flagged by **`FROB = -1`** (Red) with **negative `FQty` and negative `FAmount`**!
  - Its lines point back to the original invoice via `FSourceTranType IN (80, 86)` (sales) or `(75, 76)` (purchasing), or to a red return DO/GRN (`21`/`1`), or `0` if keyed in manually.
  - In `t_RP_Contact`, it creates a **`FType = 3` or `4` row with `FAmount < 0`**.
  - When Finance offsets the credit note against the original positive invoice, `t_rp_CheckEntry` records an **invoice-to-invoice match** (`FType = 3, FType_SRC = 3` for sales; `4 → 4` for purchasing) — reducing the unpaid balance without moving cash.
  - _(Note: if actual cash is refunded to/from a bank account, that is a **Refund Bill** in `t_RP_NewReceiveBill` with `FPre = -1`: `应收退款单` `1000015` / `应付退款单` `1000017`.)_

#### Variant 3 — Debit Notes (Extra Charges, Customs/Freight Bills & Upward Adjustments)

- **What it means in plain English:** The opposite of a credit note — an extra charge that **increases** what is owed without shipping new inventory goods (for example: customs duty, import VAT, freight surcharges, or a fee billed separately from the goods invoice).
- **Where it lives in Kingdee:** Kingdee KIS does not have a single table literally named `DebitNote`; these live in three structures:
  1. **Supplier Expense / Debit Bills (actively used on the AP side):** **`ICExpenses` (`FTranType = 77`, `费用发票`)** for customs duty, import VAT, and freight. Auditing an `ICExpenses` bill creates a **`t_RP_ARPBill` (`其他应付单`, `FClassTypeID = 1000022`, `FBillType = 990` 费用分配)**, a **`t_RP_Contact` row (`FRP = 0, FType = 2`, linked via `FRPBillID = t_RP_ARPBill.FBillID`)**, and a **`t_RP_Plan_Ap`** due-date row — while **`ICHookRelations` (`FHookType = 0, FTranType = 1`)** attaches that cost to the corresponding Goods Receipt (`ICStockBillEntry`).
  2. **Other Receivable Debit Notes (`其他应收单`):** `t_RP_ARPBill` (`FRP = 1, FClassTypeID = 1000021`) → `t_RP_Contact` (`FType = 1`). _(Rarely used when all customer billing flows through `ICSale`.)_
  3. **Price-only (`FQty = 0, FAmount <> 0`) adjustment lines inside `ICSale` / `ICPurchase`:** Supported by the schema, though uncommon in practice.

---

### 2.2 Complete Kingdee Invoice & Settlement Database Structure (ASCII Diagram)

```text
=========================== 1. ORDERS & STOCK MOVEMENTS ===========================

  SALES SIDE                                    PURCHASING SIDE
  +-------------------------+                   +-------------------------+
  | SEOrder  (FTranType=81) |                   | POOrder  (FTranType=71) |
  | PK: FInterID            |                   | PK: FInterID            |
  | FBillNo, FCustID,       |                   | FBillNo, FSupplyID,     |
  | FSettleID, FSettleDate  |                   | FSettleID, FSettleDate  |
  +------------+------------+                   +------------+------------+
               | 1:N                                         | 1:N
               v                                             v
  +-------------------------+                   +-------------------------+
  | SEOrderEntry            | (free-text col)   | POOrderEntry            |
  | PK: (FInterID,FEntryID) |- FEntrySelfS0173->| PK: (FInterID,FEntryID) |
  | FItemID, FQty, FPrice   |                   | FItemID, FQty, FDate    |
  +------------+------------+                   +------------+------------+
               | FOrderInterID / FOrderEntryID               | FOrderInterID / FOrderEntryID
               v                                             v
  +-----------------------------------------------------------------------+
  | ICStockBill (Header) 1:N ICStockBillEntry (Lines)                     |
  |   FTranType = 21 : Sales Delivery Order (DO)                          |
  |   FTranType = 1  : Purchase Goods Receipt Note (GRN)                  |
  |   PK: FInterID / (FInterID, FEntryID) | FItemID, FBatchNo, FQty       |
  +------------+---------------------------------------------+------------+
               |                                             |
               | FSourceTranType = 21                        | FSourceTranType = 1
               v                                             v (also ICHookRelations
                                                                -> ICExpenses [77]
=========================== 2. INVOICE HEADERS & LINES ==========  for Duty/VAT/Freight)

  +-------------------------------+             +-------------------------------+
  | ICSale (Sales Invoice)        |             | ICPurchase (Purchase Invoice) |
  | PK: FInterID                  |             | PK: FInterID                  |
  | FBillNo, FDate, FFincDate     |             | FBillNo, FDate, FFincDate     |
  | FTranType: 80=VAT, 86=Ord     |             | FTranType: 75=VAT, 76=Ord     |
  | FROB:  1 = Normal (Blue)      |             | FROB:  1 = Normal (Blue)      |
  |       -1 = Credit Note (Red)  |             |       -1 = Credit Note (Red)  |
  | FCustID, FEmpID, FSettleID    |             | FSupplyID, FEmpID, FSettleID  |
  +---------------+---------------+             +---------------+---------------+
                  | 1:N                                         | 1:N
                  v                                             v
  +-------------------------------+             +-------------------------------+
  | ICSaleEntry                   |             | ICPurchaseEntry               |
  | FQty, FAmount, FTaxAmount     |             | FQty, FAmount, FTaxAmount     |
  | FAllAmount = gross (net+tax)  |             | FAllAmount = 0 (use net+tax!) |
  | FSourceTranType:              |             | FSourceTranType:              |
  |   21    -> Sales DO           |             |   1     -> Purchase GRN       |
  |   80/86 -> Credit Note target |             |   75/76 -> Credit Note target |
  |   0     -> Keyed-in (FNote)   |             +---------------+---------------+
  +---------------+---------------+                             |
                  +----------------------+----------------------+
                                         |
          +------------------------------+------------------------------+
          | 1:N (due-date schedule)                                     | 1:1 (sub-ledger row)
          v                                                             v

======================= 3. DUE-DATE PLANS, AR/AP LEDGER & SETTLEMENT ===============

  +-------------------------------+             +-------------------------------+
  | t_RP_Plan_Ar  (FRP = 1, AR)   |             | t_RP_Contact  (AR/AP Ledger)  |
  | t_RP_Plan_Ap  (FRP = 0, AP)   |             | PK: FID                       |
  | FK: FInterID = Invoice ID     |             | FRP: 1 = AR, 0 = AP           |
  | FDate (scheduled due date)    |             | FType:                        |
  | FAmount, FRemainAmount        |             |   3 = Sales Inv / Credit Note |
  +-------------------------------+             |   4 = Purch Inv / Credit Note |
                                                |   2 = Expense/Debit (ARPBill) |
  Un-invoiced GRN accrual (GL):                 |   5 = Receipt / 6 = Payment   |
   t_Balance + t_Account '2202.03'              | FInvoiceID = Invoice FInterID |
                                                | FRPBillID  = ARPBill FBillID  |
                                                | FFincDate, FRPDate,           |
                                                | FAmount (<0 on Credit Note),  |
                                                | FRemainAmount (0 = settled)   |
                                                +---------------+---------------+
                                                                | 1:N (FContactID = FID)
                                                                v
                                                +-------------------------------+
                                                | t_RP_NewCheckInfo (Match Hdr) |
                                                | PK: FInterID, FCheckDate      |
                                                +---------------+---------------+
                                                                | 1:N
                                                                v
                                                +-------------------------------+
                                                | t_rp_CheckEntry (*2 rows!)    |
                                                | Read invoice side ONLY:       |
                                                |   FType, FBillID, FEntryID    |
                                                | Counterpart:                  |
                                                |   FType_SRC, FBillID_SRC      |
                                                +---------------+---------------+
                                                                |
                         +--------------------------------------+--------------------+
                         | FType_SRC IN (5, 6)                                       | FType_SRC IN (3, 4)
                         v                                                           v
         +-----------------------------------+                       +-------------------------------+
         | t_RP_NewReceiveBill (Bank Cash)   |                       | Credit Note Offset            |
         | FPre =  1 : 预收单 / 预付单 (Prepay)|                       | (Red Invoice <-> Blue Invoice)|
         | FPre =  0 : 收款单 / 付款单 (Cash)  |                       +-------------------------------+
         | FPre = -1 : 退款单 (Cash Refund)   |
         +-----------------------------------+
```

**Three Kingdee quirks worth remembering:**

1. **`ICPurchaseEntry.FAllAmount` stays `0`:** Gross purchase invoice amount is `FAmount + FTaxAmount` (whereas `ICSaleEntry.FAllAmount` stores gross).
2. **`t_rp_CheckEntry` writes every match twice** (once under the invoice's `t_RP_NewCheckInfo`, once under the payment's): always query only the invoice side (`t_RP_Contact.FInvoiceID = ce.FBillID`) to avoid double counting.
3. **Keyed-in replacement sales invoices (`FSourceTranType = 0`):** After a red-letter reversal in a later month, a hand-typed replacement VAT invoice carries no FK to the DO or SO — `src/integration/kingdee/noted-invoices.ts` links it back by parsing `ICSaleEntry.FNote`.

---

## 3. Purchase Order Per-Item Estimated Payment Date & How AP Aging Occurs

### 3.1 Plain-English walkthrough: How AP Aging occurs step-by-step

"AP Aging" (**Accounts Payable Aging**) answers one question: **Of the money we currently owe suppliers, how overdue is each unpaid dollar (`Not due`, `1–30 days`, `31–60`, `61–90`, `90+`)?**

Here is what happens at each stage of a Purchase Order in Kingdee — and why there is a **blind spot before the supplier invoice arrives**:

| Stage                          | Business Event                                                                                                                      | Where it appears in Kingdee                                                            | Shows in AP Aging buckets?                                                                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. PO Placed**               | Buyer issues a Purchase Order (`POOrder` / `POOrderEntry`).                                                                         | `POOrder` (`FSettleID`, `FSettleDate`), `POOrderEntry` (`FDate` = delivery date).      | **No.** A PO is a purchase commitment, not an accounting liability yet.                                                                                                                             |
| **2. Prepayment Paid Early**   | Finance wires a deposit/prepayment before receiving the supplier invoice.                                                           | `t_RP_NewReceiveBill` (`预付单`, `FPre = 1`) → `t_RP_Contact` (`FRP = 0, FType = 6`).  | Shown in the **Prepaid** column (negative / supplier credit), not as an overdue payable.                                                                                                            |
| **3. Goods Received (GRN)**    | Warehouse receives goods (`ICStockBill`, `FTranType = 1`), supplier VAT invoice has not arrived yet.                                | General Ledger account `2202.03` (`t_Balance`).                                        | Shown only as one lump-sum headline (**Not yet invoiced**), with **no per-PO due date**.                                                                                                            |
| **4. Supplier Invoice Posted** | Supplier VAT invoice (`ICPurchase`) is generated from the GRN (~99.8% of purchase invoices come from GRNs, not directly from POs!). | `ICPurchase` → `t_RP_Contact` (`FRP = 0, FType = 4`) + **`t_RP_Plan_Ap`** (due date!). | **Yes!** Enters aging buckets using `t_RP_Plan_Ap.FDate` (which Kingdee defaults on ~99% of bills to the **GRN receipt date `ICStockBill.FDate`**, often _earlier_ than the invoice posting date!). |
| **5. Settled (`核销`)**        | Prepayment (`预付单`) or Payment (`付款单`) is matched to the invoice (`t_rp_CheckEntry`).                                          | `t_RP_Contact.FRemainAmount` drops to `0`.                                             | **Leaves AP Aging** (debt is cleared).                                                                                                                                                              |

### 3.2 Does Kingdee already have a per-PO-item estimated payment date?

**Verified directly against Kingdee's schema (`INFORMATION_SCHEMA.COLUMNS`, `ICTemplate`, `ICTemplateEntry`): No.**

- `POOrder` (header) has `FDate` (order date), `FArriveDate` (arrival date), `FSettleID` (payment terms), and a single header `FSettleDate` — plus custom fields `FHeadSelfP0255` (`供应商订单编号`), `FHeadSelfP0256` (`地址`), `FHeadSelfP0257` (`联系方式`).
- `POOrderEntry` (line item) has `FDate` (expected delivery/arrival date) — plus custom fields `FEntrySelfP0262` (`已入库数量`), `FEntrySelfP0263` (`包装规格备注`), `FEntrySelfP0264` (`产地`), `FEntrySelfP0265` (`含关税单价(本位币)`).
- `t_rp_PayApplyBill` (`付款申请单`) is unused (`0` rows).
- `t_RP_Plan_Ap` only exists at **invoice (`ICPurchase`) / expense (`ICExpenses`) level**, never on un-invoiced PO lines.

### 3.3 Proposed Design: Two-Layer AP Visibility (Accounting + Planned PO Cashflow)

To let Finance and Procurement track **when un-invoiced PO items will need to be paid** _without_ corrupting Kingdee-reconciled accounting balances:

1. **Add a Norbital-local field on purchasing `order_lines` (or per delivery batch `order_groups`):**
   - `estimated_payment_date` (`date`, optional, purchasing direction only).
   - Default suggestion on creation: derived automatically from delivery date (`estimated_delivery_date`) + supplier payment terms (`settlements`), editable per item/batch as a direct date picker.
2. **Keep Payables Aging cleanly separated into two explicit views/sections:**
   - **Posted AP Aging (default, reconciled to Kingdee):** Strictly reflects `t_RP_Contact` (`FRP = 0`) + GL `2202.03` accrual so every cent matches Kingdee's books.
   - **Planned PO Payments (Un-invoiced Forecast) toggle / companion tab:** Lists active, un-invoiced purchasing `order_lines` bucketed by `estimated_payment_date` (minus any linked prepayments), showing upcoming cash outflows **before** supplier invoices ever arrive in Kingdee.

---

## 4. Sales Order Line ↔ Purchase Order Linking (1:N Multi-PO Support)

### 4.1 100% Verified Kingdee Internals

Direct inspection of Kingdee's schema (`INFORMATION_SCHEMA.COLUMNS`, `ICTemplateEntry`, `vwICBill_32`, and SQL modules) confirms **both** halves of how SO → PO tracking works in Kingdee:

1. **What `SEOrderEntry.FEntrySelfS0173` actually is:**
   - Strictly a **plain free-text `varchar(255)` custom column** (`FHeadCaption = '采购订单号'`, `FCtlType = 30`, `FLookUpCls = -1`, `FValueType = 0`, `FRelateOutTbl = false`, no foreign key, no table join in `vwICBill_32`).
   - Populated on >95% of SO lines.
2. **Why operators know "it can be tracked there":**
   - **After shipment (actual cost):** Custom Kingdee profit reports trace `SEOrderEntry` → Sales DO (`ICStockBill` 21) → Purchase GRN (`ICStockBill` 1) via **`(FItemID, FBatchNo)`** → `POOrderEntry`.
   - **Before shipment (estimated PO):** Those Kingdee reports literally run an **exact string equality match** against `FEntrySelfS0173`:
     ```sql
     SELECT TOP 1 ...
     FROM POOrderEntry d INNER JOIN POOrder m ON d.FInterID = m.FInterID
     WHERE m.FCheckerID <> 0 AND m.FChangeMark = 0
       AND m.FBillNo = ISNULL(@FEntrySelfS0173, '')
       AND d.FItemID = @FItemID
     ```
   - **Why multi-PO breaks in Kingdee's legacy report:** Because that query uses `= @FEntrySelfS0173` with `SELECT TOP 1`, it only matches when `FEntrySelfS0173` holds **one exact PO number**. Whenever staff manually type multiple POs joined with `&` (e.g., `PO1&PO2` or `PO1&PO2&PO3`), Kingdee's legacy report fails to match either PO.
   - _(Kingdee also supports pushing an SO line directly to a PO line via `POOrderEntry.FSourceTranType = 81`, used on a small subset of orders, where up to 2 PO lines reference one SO line — though operators still type into `FEntrySelfS0173` alongside it.)_

### 4.2 Proposed Norbital Data Model & Bidirectional Sync

Today `order_lines` holds only one scalar `purchase_order` ref + one `purchase_order_line` ref (limit: **1 PO per SO line**).

1. **Add child link model `order_line_purchase_links`** (owned by `order_lines`):
   - `sales_line` (`ref -> order_lines`, owned/cascade)
   - `purchase_order` (`ref -> orders`, optional — set when linked to a mirrored PO)
   - `purchase_order_line` (`ref -> order_lines`, optional — specific PO SKU line)
   - `external_po_no` (`text`, optional — fallback when referencing an unmirrored/external PO)
   - `allocated_qty` (`decimal`, optional — how much of the SO line is sourced from this PO)
2. **Bidirectional Kingdee sync with `SEOrderEntry.FEntrySelfS0173`:**
   - **Workspace → Kingdee:**
     - **1 linked PO:** Write the exact `POOrder.FBillNo` → preserves 100% compatibility with Kingdee's legacy exact-match reports.
     - **Multiple linked POs (2..N):** Join PO numbers with `&` (e.g. `PO1&PO2`, matching operators' existing convention, bounded to 255 chars).
   - **Kingdee → Workspace:**
     - Split `FEntrySelfS0173` on `&`, `+`, `,`, `，`, `;`, `、` and resolve each token against mirrored purchasing orders (preserving unresolved tokens as `external_po_no`).
3. **Order UI & Reports:**
   - Show all linked POs (PO No., PO unit price / weighted-average cost, PO date) cleanly on the SO line and Orders list, with one-click linking of 1..N PO lines.

---

## 5. Commissions UI Cleanup

- **Remove the gap warning banner** in `src/app/trade_configuration/+commission.page.svelte` (lines 174–180: `{#if gapCount > 0} <Alert.Root variant="warning" ...>`) along with the unused `gapCount`, `Alert` import, and `commission.gaps_banner` keys in `src/i18n/+messages.ts` and `+zh.messages.ts`.
- **Open decision before implementation:** Confirm whether to keep or also remove the inline `"Gap"` entries rendered directly inside the timeline list (`commission.gap_badge` / `commission.gap_hint`).

---

## 6. Phased Implementation Plan

| Phase                                             | Owner Repo(s)                                   | Changes                                                                                                                                                                                                                                                             | Verification                                                                                         |
| ------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Phase 1 — Quick wins & UI cleanup**             | `templates/trade-operations`                    | Remove Commissions gap banner; scope `orders-view.svelte` `salesStockRead` to visible product IDs & trim `lines.purchase_order.lines`; slim Dashboard `overdue` read.                                                                                               | `fuselage check`, `fuselage verify`, `fuselage build`, per-view latency/payload profiling.           |
| **Phase 2 — Sync contention & live retention**    | `oss`, `norbital`, `templates/trade-operations` | Lower `PASS_READS` (`6 → 2`); raise tenant `CONNECTIONS` (`4 → 6–8`) with background permit cap; stop 23-feed blast on `settled = 0` & tier Kingdee feeds; extend live view `linger` + add generation-scoped delta catch-up ring buffer with reset/migration tests. | `oss` test suite + TLA+ live patch/ring-buffer proofs + live staging sync contention benchmark.      |
| **Phase 3 — Multi-PO linking & PO payment dates** | `templates/trade-operations`                    | Add `order_line_purchase_links` (1:N SO line ↔ PO lines + `&`-joined Kingdee sync); add `estimated_payment_date` on purchasing `order_lines` + un-invoiced PO payables forecast view in Reports → Payables aging.                                                   | Colocated `src/service/**/+verify.tla.ts` proofs + single clean migration + live Kingdee TEST probe. |
