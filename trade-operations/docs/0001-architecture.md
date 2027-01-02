# Architecture

Status: normative for this template. The source tree is the final authority; this document explains how the
pieces fit and what an edit must not break. [The integration document](0002-integration.md) owns the Kingdee
boundary and its reliability rules.

## 1. System shape

```text
                 +------------------------------------------------------+
                 |                    Trade Operations                  |
                 |                                                      |
  Kingdee  <---->|  custom integration (SQL Server)                     |
  SQL Server     |      |                                               |
                 |      v                                               |
                 |  source mirrors  ->  order agreement  ->  reports     |
                 |                         |                            |
                 |                         v                            |
                 |                layouts -> PDF preview/download        |
                 +----------------------------+-------------------------+
                                              |
                                   Fuselage tenant database
                       (native history, approvals, files, runs, policies)
```

The workspace owns the commercial workflow. Kingdee owns source evidence and credit enforcement. The two meet
at the read mirrors and the two-way order sync (SO and PO).

## 2. Application surfaces

| App                         | Page(s)                                                                                                 | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard                   | Dashboard                                                                                               | What needs attention: drafts to sync, order approvals, every linked order that failed to sync or awaits its Kingdee audit, overdue receivables and blocked/bypassed credit releases; non-scrolling overview with internally scrolling drill-down table and a header **Kingdee profile** sheet for reviewing one's Kingdee IDs and editing one's notes                                                                                                                                                                                                                                             |
| Sales; Purchasing           | Sales orders; Purchase orders                                                                           | Draft, single-order and multi-select bulk **Link to Kingdee**, unified local + Kingdee **Status** column (`OrderStatusBadge`), change, print, archive and read one agreement, with its batches, Impact tab, transactions, payments and filed documents                                                                                                                                                                                                                                                                                                                                            |
| Partners                    | Partners                                                                                                | Parties, contacts, each customer's credit releases and snapshots, orders and agreement fulfilment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Logistics → Warehouse       | Delivery plan; Products; Warehouses                                                                     | The projection of each product in each warehouse, filtered to what is at risk or reserved; product master; warehouses with their address and price region                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Logistics → Delivery Orders | Delivery Orders                                                                                         | Kingdee's deliveries, receipts and returns without prices, with their items, lots and dates                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Finance → Credit release    | Credit release                                                                                          | Credit exceptions, and the approval of credit releases for blocked deliveries                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Reports                     | Reports                                                                                                 | Commercial Managers, Finance and administrators only: sales, purchases, contract settlement, AR and AP aging, credit report, and inventory aging — each report's scope reads label, pick, label, pick on its title's line, flush right (`ReportScope`), with explicit currency-/unit-safe matrix aggregations                                                                                                                                                                                                                                                                                     |
| Finance → Commission        | Commission                                                                                              | For Commercial Managers, Finance and administrators: the runs, everyone's month and statements, and the exceptions. **My Commission**, each salesperson's own month so far and what they were paid, opens in place on the Dashboard                                                                                                                                                                                                                                                                                                                                                               |
| Config                      | Documents, Products, Selling limits, Commission, Profiles, Payment terms, Logistics carriers, Reminders | Each document case's layout per language; under Products, the single unnested monthly price book board with floor rule and `.xlsx` matrix import/export, Kingdee's brands with who handles each, and the two rules for which products the order form folds away or marks as new; the most each team may sell in a day; code-first CEL commission rules catalog; centralized workspace member Kingdee profile bindings; which payment terms new orders may use; the carriers an order chooses from; what the morning alert looks for and when stock counts as out of date, each picked from a list |

The navigation is one shell; apps are capability-scoped: each names the policies it opens to.
`trade_configuration` is separate and grants no commercial records.

## 3. Core domain

### The order is the agreement

`orders` is one record for a quotation, sales agreement or supplier commitment. `direction` is fixed at
creation (`sales` or `purchasing`). `order_lines` are owned contract lines. Lines ship in dated batches
(`order_groups`: a sequence and an `estimated_delivery_date`); each line names its batch.

Editing an order is one save. The order, its batches and its lines are saved together, or not at all: a new batch and
its lines go in the same save (a line names an added batch by `batch_sequence`), a batch needs at least one line, and
**Cancel** drops everything. Nothing is written before **Save**.

The order and its lines hold the terms: header terms on `orders`, contract SKU, quantity, price, tax and floor
on `order_lines`. There are no contract versions; native record history is the
audit trail of every change. Linking to Kingdee (`linked: true`) stamps, for an order written to Kingdee, the
account set and branch (`write_target`); the order also keeps the SO or PO as last read (`kingdee`). The Orders list and Dashboard drill-down merge `linked`, `$sync.kingdee`, and `kingdee` into one **Status** column (`OrderStatusBadge`, `orderStateLook` in `src/service/order_state/+service.ts`): `Not linked`, `Going to Kingdee`, `Kingdee draft`, `Check owner`, `Audited in Kingdee`, `Closed`, `Void`, `Archived`, or `Confirmation unresolved` with Kingdee's reason. Both Sales and Purchase Orders tables also expose a multi-select bulk **Link to Kingdee** action that confirms the selected active drafts in one act; when some cannot go, the rest are linked and those are listed with why. A stamp is a record of the basis, not a lock.

A linked order is the shadow of its Kingdee SO or PO, and the `orders` and `order_lines` `kingdee` syncs keep the two
equal. Its party, currency, owner, date, payment terms and lines can be changed here until Kingdee voids or closes it, within
Kingdee's own rules: the party and the currency stand once it has deliveries or invoices. Every other term prints on the
documents and is not sent. A sales line names the purchase orders it is bought on, several if need be
(`order_line_purchase_links`); Kingdee's 采购订单号 on the SO line holds their numbers joined with `&`, and both sides keep
it in step (`src/service/purchase_link/+service.ts`). [The order lifecycle](0005-kingdee-order-lifecycle.md) has the rules.

### Lifecycle

```text
draft --(Link to Kingdee, once)--> linked --(saved change: follows to Kingdee)--> linked
  ^                                   |
  +-----------------------------------+ archive (reversible)
```

- What Sales and Procurement write (a new order, an edit, a sales draft's delete) waits for a Commercial Manager.
  Linking an approved order does not. An order cannot be linked while one of its lines waits (`errors.lines_pending`).
- While a request is pending, nobody here changes the order or lines it holds: not its approver, its writer or an
  administrator. A manager who wants a change requests changes. Then only the writer may save, and that save starts the
  request again with no signatures. Someone who is no party to the request sees only the held rows they may read.
- A synced order never returns to draft. A later change to it or its lines is approved the same way. A Kingdee change
  applies directly, also to an order that waits: the request keeps standing over what Kingdee changed.
- Every new order names its warehouse and its payment terms. An order read in from Kingdee has no warehouse until someone
  chooses one here.
- A change to the warehouse, currency, tax basis, order date or party re-prices the order's lines through its
  lines layer. A blank or still-default delivery address follows the party, the warehouse and the payment terms: a sale
  takes the party's address, and a purchase or a self-pickup sale the warehouse's (`defaultDeliveryAddress` in
  `src/service/order_trade/+service.ts`). A new party also brings its primary contact.
- Archive is reversible and keeps the agreement, history, source evidence and sync. It never voids the source.

### Parties, products and warehouses

- `parties` holds customers and suppliers (`customer`, `supplier`, `both`), their Kingdee ID (`external_code`), Kingdee customer/supplier code (`source_number`), Kingdee region (`t_SubMessage` list 26), whether Finance counts it a related party (`related_party`, ours), and source evidence.
- `user_profiles` stores each member's Kingdee identifiers (`kingdee_employee_id`, `kingdee_department_id`, `kingdee_biller_id`), the brands they handle (`brand_assignments`) and notes; their name is their account's. Each member reads their own and edits its notes. Configurators and administrators maintain the Kingdee IDs under **Config → Profiles**. Orders take their Kingdee salesperson from it and give theirs back by it, so where the connection can write, an order links only once its owner has an employee and a department ID, and its logistics person, if it names one, a document maker ID.
- `brands` mirrors Kingdee's brand list (商品品牌, item class 2038), and a product names one. Anyone may be given brands on their profile, and a brand may have several people. An order's logistics person is chosen from the logistics members who handle its products' brands, whoever handles most of them first; where nobody does, from everyone in logistics. A new order that names nobody takes that first person, unless others handle as many of its brands: then the writer picks.
- `contacts` are many per party. The `contacts` `kingdee` sync keeps the one contact on the party's Kingdee
  customer or supplier master as its `primary` contact, listed first and read-only to members
  (`errors.kingdee_contact`); members add, edit and delete the others directly. An order's `contact` is
  one of its party's contacts: the buyer's on a sale, the supplier's on a purchase. `party_order_no` is that side's own
  number for the order.
- `settlements` mirrors Kingdee's settlement methods (`t_Settle`), read-only but for `archived`, which is the workspace's
  own. An order's `payment_terms` names one. A new order, or a change of terms, takes only one that is active in Kingdee and
  not archived (`errors.payment_terms_archived`); an order that already names an archived one keeps it. Configurators,
  Commercial Managers and Finance archive one.
- `packagings` mirrors Kingdee's packaging list (包装规格), read-only; an order line's `packaging` names one.
- `transactions` mirrors each order's deliveries, receipts and returns (`kind: delivery`) and its invoices and credit
  notes (`kind: invoice`): `draft` until Kingdee audits them, then `issued`, or `void`. A document that names several
  orders is each order's own share.
- `source_payments` mirrors the receipts, payments, refunds and offsets Kingdee matched to those invoices, with what
  each settled of every invoice line (`allocations`). An order's Payments tab lists them.
- `account_entries` is each customer's and supplier's account as Kingdee keeps it (`t_RP_Contact`): every audited
  invoice, expense, receipt and payment with something left on it or settled since the history starts, and the
  month-end accrual of goods received and not yet invoiced. The receivables and payables reports, credit, the Dashboard
  and the morning check of unpaid invoices read it.
- `trade_lines` is every audited delivery and invoice line of the account set, sales and purchases alike, with cost and
  margin where Kingdee has costed it. The sales and purchases reports and commission read it.
- `credit_snapshots` is read-only: each customer's limit, used and available credit in Kingdee. A sales order warns
  (`orderCreditAssessment`) when the customer is on hold or over the limit, or a draft would take it over.
- `credit_releases` holds the deliveries Kingdee's credit control blocks, one open row for a customer with all of its blocked
  deliveries in it (`deliveries`). Its sync owns `source_status` (`blocked`, `released`, `cleared`, `withdrawn`,
  `bypassed`; `released` and `bypassed` rows are permanently locked, and a delivery blocked later opens a new row). Members
  own the request: which deliveries it is for, `route` and `reason`, which a Commercial Manager approves, and what a raise
  may come to (`raise_from`, `raise_to`). The `logistics` policy alone reads it through the price-free `logistics` query. [Credit](0002-integration.md#9-credit) has the policies and what is written to Kingdee.
- `products` holds the SKU, code, category (`FComCategoryID`, class 2037), base unit and tax rate.
- `warehouses` holds warehouse rows, their `group_code` and `group_name`. A price floor is keyed by that region, not a single
  warehouse; stock, the projection and reservations go by the single warehouse. `address_override` is the workspace's own
  address for a warehouse, used on orders and documents in place of Kingdee's (`address`) and never overwritten by the
  sync. Commercial Managers and Logistics set it on the warehouse, under **Logistics → Warehouse → Warehouses**.
- `stock_snapshots` is the remaining-lot mirror: each lot's quantity, first receipt, arrival in its warehouse and last
  shipment. `stock_balance_history` holds what each warehouse had in stock at the end of each past day, and around each
  document dated ahead. `source_stock_commitments`
  holds open source sales and purchase quantities, from which the projection counts the orders only Kingdee holds;
  `source_lot_costs` holds audited purchase cost for a lot; `source_purchase_orders` is a purchase ledger's own list,
  with the duty and import VAT it shares out. They are read-only.

### Stock, projection and reservation

An order is never refused for stock. For each product in each warehouse the projection says of every delivery whether
goods will be there on its date, from Kingdee's stock there, the open order lines of that warehouse and what is reserved;
it keeps nothing, and a surplus in one warehouse never covers a shortage in another. A sales line reserves goods in stock
now in the warehouse its order ships from (`order_lines.reserved`), within what is Available there. The unified **Delivery plan** in Warehouse, each product's sheet, an order's Impact tab and the `warnings` job all read the same
calculation. [Stock projection and reservation](0008-stock-projection-and-reservation.md) has the rules, the states and
what is guaranteed.

## 4. Pricing and commission

### Pricing floors

`pricing_floors` is a dated book keyed by:

```text
product · group_code · currency · effective_on
```

- A row is the single floor for that exact day, SKU and warehouse region (same-day revisions live in native record history). Blank days have no typed price.
- Orders anchor on their **Signing date** (`ordered_on`) and reference the newest `pricing_floors` row on or before that date in the order's currency and warehouse region. Compatible mass units (`kg` / `吨`) convert automatically via `unitRatio`. `floorFor` in
  `src/service/commercial/+service.ts` is the one lookup.
- Pricing floors are never frozen onto orders: `ordered_on` stays the reference anchor into the dated price book.
- **Monthly price book** is the single unnested view under **Config → Products**: one row per product and one column per day, edited like a spreadsheet (`DateMatrix`: fill, paste from a workbook, one Save; a day at a time on a phone), `+ New` floor entry, and `.xlsx` matrix download/upload (`每日基准价格汇总`). Individual product floor history charts remain on the **Products** record drawer.
- `commercial_settings.floor_rule` decides what happens to a sales line below its floor, or with none: `warn`
  (a hint; the default) or `refuse` (refused at write; linking also refuses a line below the floor in force then).
  `approve` shows that a manager decides; every line a salesperson writes goes to one under any rule.
- Both the inline order lines grid and the line editor/viewer evaluate each sales line live against the
  pricing floor for the signing date (`evaluateSalesLineFloor` in `src/service/commercial/+service.ts`), displaying directional
  delta indicators (green up-chevron when at/above floor, red down-chevron when below floor) alongside
  the effective minimum price and floor date, plus per-line delivery fulfillment (`delivered / agreed` from issued Kingdee deliveries).
  The orders list and the order form read an order's floors the same way (`src/lib/order-floors.svelte.ts`): the newest
  row of each of its products on or before its date, however long ago.
- The floor is a commercial warning/gate; cost-based margin warnings are separate.

### Selling limits

`selling_limits` holds the most a team may sell in a day, in tonnes: one row a team, and a team without one sells freely.
A day's sales are the full agreed quantity of every sales order the team's members own with that `ordered_on`, approved or
waiting for approval, whatever has shipped; archived and void orders, goods not sold by weight and teams below it count
nothing.

The server refuses a save that leaves a team's day over its limit and higher than it found it
(`overSellingLimit` in `src/service/reservation/io.ts` and `evaluateSellingLimits` in `src/service/reservation/+service.ts`): a line added or raised, an order moved to another day or salesperson, or one taken back from
the archive. So a lowered limit still lets a price change or a smaller quantity through. Managers and administrators are
held to it too. What Kingdee brings in counts and is never refused, and an approval is not checked again. The order form
says it before the save: `team_day` tells it the team's total for the day, since a salesperson may not read a colleague's
orders.

### Commission

`commission_rules` are dated versions, shown as a timeline for each currency (`+commission.page.svelte`): what each pays, from when until when, and which is in force. A version is a rate, a share of the margin, or a formula of its own (CEL: `eligibility_expression`, `amount_expression`, `parameters`), and says until when money counts (`paid_by`).

An order is paid by the active version of its currency whose window (`effective_on` to `effective_until`, or open-ended when `effective_until` is unset) covers its signing date (`ordered_on`), and each line's floor is the `pricing_floors` price of that date. Active rules for a currency cannot overlap chronologically (`CommissionRuleService`), while intentional gaps between windows are permitted, displayed on the timeline, and earn zero commission (`no_rule_gap`). A new structure is a new version from its date. Correcting a version works out the orders of its own days again, closed months included, and leaves every other order as it was paid.

It is shown as payslips are shown. **My commission** is a salesperson's own, and opens in place on the Dashboard: the month as
it stands, and what closed runs paid them. The **Commission** app is for Commercial Managers, Finance, which prepares and
pays the runs, and administrators: the runs, everyone's month and statements, and the exceptions a manager agreed to.

Who sees what is held by the server, not by the page. A closed statement is a row its salesperson may read. The month so
far is no row: `month_commission` works it out when a page asks, so a corrected floor or a reassigned order changes it,
and answers a salesperson with their own alone. It refuses everyone's to anyone else, and nobody but managers, Finance,
Configurators and administrators can read `commission_rules`.

`commission_runs` pay it, one open at a time:

```text
 Finance: Prepare November           commission_run works every closed month out again,
          |                          then November, then adds it up
          v
   preparing ----> draft ----------> closed        a commercial manager closes it, or agrees
          ^          |                             to Finance's request to (commission_closings)
          +----------+
     any input changed                             closed never changes; salespeople see it from here
```

- A **monthly** run pays the month after the last one, once that month has ended. Finance picks the first month; no earlier
  month is ever paid here. An **off-cycle** run pays only corrections, between two months.
- A run holds one `commission_statements` row per salesperson and currency, and its `commission_lines` say why: each
  receipt on an invoice line with what it earned, that it came too late (with the days it took), or why it cannot be worked out yet.
- **A draft keeps itself right.** A change to anything commission is counted from starts `commission_run` a minute later. It
  goes through the open run again and writes only what comes out differently, and the run cannot be closed until its
  statements add up again. While a closing waits for a manager the run stays as it was asked for; sent back, it catches up
  within five minutes.
- **Nothing records a correction.** Each run works every closed month out again and compares it with what closed runs
  paid for that month, an invoice line at a time. The difference is one adjustment line with the month it is for, however
  often the order, price, salesperson or receipt changed. A line that could not be worked out is paid this way once it can be.
- **A statement never pays less than nothing.** What is left is carried into the next run, or shown as to recover
  outside commission when the salesperson has left.
- **Exceptions** (`commission_overrides`) add an amount to, or take it from, one salesperson's month. Finance enters
  one and a commercial manager agrees to it; one for a closed month is paid by the next run.

### Choices

- **Commission is a closed system.** What goes in: invoices and their lines, receipts and refunds, the salesperson on each
  invoice, the order's date, currency and warehouse, the rules, the floors and the agreed exceptions. What comes out follows
  from those alone, so nothing is stored on the order and nothing has to be pressed. `bunx fuselage check` and
  `bunx fuselage verify` check the pure commission kernel (`src/service/commission/+service.ts`) exhaustively against
  colocated TLA+ invariants (`src/service/commission/+verify.tla.ts`).
  The method itself is proven for any rule, rate or history: one
  [proof](https://github.com/norbital-ai/templates/blob/main/hrms/docs/0007-proof.lean), shared with payroll.
- **The salesperson is the one on the invoice** (`transactions.employee`, matched to `user_profiles.kingdee_employee_id`).
  Whoever takes over a customer or an order earns on invoices issued in their name. Earlier invoices stay with whoever sold them.
  A deactivated login gives way to the active one with the same employee, and still counts when it is the only one.
  While two active members hold the same employee ID, nobody is paid for it: the lines wait, and the run says so.
- **Commission follows money that comes in time.** Commission is earned on money that arrives by the day the order's version sets (`lastDayToPay`): the invoice's due date under `payment_terms`, or 30 days after the invoice under `thirty_days`, which is what versions from before December 2026 say. Later money earns nothing, one receipt at a time. The due date is Kingdee's (`transactions.due_on`): the invoice's payment plan, else its settlement method's rule. A line whose invoice has none waits. The day the money arrived decides (`source_payments.received_on`), not the day Kingdee matched it to the invoice (`settled_on`), because matching often takes weeks. The amount counts in the month it was matched: money received in November and matched in December is December's, so a closed month does not gain late entries. Only receipts and refunds on issued invoices of linked, non-void sales orders count; offsets are not money. For each line, evaluate the order's rule and order-date floor on the full invoiced line, then take the share paid in time, capped at the invoice. A refund takes its share back whenever it happens. A line without a rule, floor or verified salesperson is counted beside the amount as not calculated.
- **Below-floor is a setting.** The floor rule chooses a hint or a refusal.
- **Kingdee mirrors store Kingdee's base unit (`KG`), while pricing and user surfaces present tonnes (`吨` / `MT`).** `pricing_floors` default to `吨` (`元/吨`), commission rules use `t`, and order lines, stock, pricing history and sales analysis convert `KG ↔ 吨` at the presentation/input boundary via `src/service/quantities/+service.ts` (`displayUnit`, `qtyToDisplay`, `unitRatio`).

### Reports

**Reports** (`src/app/reports/`) is a purely analytical app for Commercial Managers (`manager`), Finance (`finance`), and administrators. Read-only **Delivery Orders** sit under **Logistics**, and the **Delivery plan** inside **Logistics → Warehouse**. Reports reads what the syncs
keep; nothing in it is stored a second time. The records behind it stay readable to Commercial Managers (`manager`), Finance (`finance`), and teams assigned `sales_all_orders` or `procurement_all_orders`.

- **Sales** and **Purchases** count a period (a day, week, month or year, or a range of dates) by the order, the delivery (or receipt) or the invoice, by party, model,
  person or day, a currency at a time. Orders come from the orders here; goods and invoices from `trade_lines`. Cost and
  margin show to those who may see costs. **Unpaid** is what is left on the invoices of the period's orders, as their
  accounts stand now.
- **Receivables** and **Payables** are one report in two directions over `account_entries`, on any day: a past day's
  balance is what is left now plus what was settled after that day. Each credit note is taken off the invoice it belongs
  to, the surest sign first (Kingdee's own offsets, the invoice it reverses, the one standalone VAT invoice of the same
  amount within 45 days, the same order); what is left over, with receipts no invoice names, pays the oldest due first.
  **Receipts and credits: Not taken off** shows the invoices as billed. Two switches, off at first, add Kingdee's unaudited
  entries and what is ordered here and not yet invoiced. An order not yet invoiced falls due by its delivery date and its
  payment terms (`buildUnbilledOrderEntries` in `src/service/accounts/+service.ts`). **Shown** lists the accounts, or the invoices and
  payments of all of them; an account's row opens its own. Buckets: not due, 1–30, 31–60, 61–90, over 90 and undated days past
  due.
- **Credit** sets each customer's Kingdee limit beside what it owes, from the same read: what is overdue splits into the
  same 1–30, 31–60, 61–90 and over 90 days, with how many invoices that is. The held come first, then the most overdue.
  **Shown** switches to the open invoices of every customer listed, and a customer's row to its own, the oldest due
  first: order, salesperson, days overdue, what is left, and the credit notes and receipts taken off each.
- Every entry names its salesperson or buyer: its order's, or where no one order says, the one Kingdee has on the entry.
- **Contract settlement** shows a row for each sales order item, as the sales contract with its delivery, linked purchase order
  and gross profit, or as its payment and settlement.
- **Inventory aging** lists every lot oldest first. Age counts from the lot's first receipt into the company, not its
  arrival in its current warehouse, which shows beside it. **Shown** adds the same lots up by product or by warehouse, a
  unit at a time; a row opens its lots.
- Every report and operational list compacts vertically: report title, inline view tools (`(i) 🔍 🎛️ ⚡`) and right-aligned auto-compacting scope controls share one non-wrapping toolbar row, with roll-up totals directly beneath in the table's `summary` strip and the table grid directly below that.
- **Commission** is described above.

## 5. Documents and files

`document_templates` hold one numbered series of layouts per document case (quotation, sales contract, purchase
contract) and language. A layout carries:

- case, locale, version, title and status;
- the body text around the order's terms, and an optional HTML print layout that replaces it;
- optional letterhead and company-stamp artwork.

A domestic order prints in Chinese and a foreign one in English (`orderLocale`), whatever its currency. A sales order prints its quotation or its sales contract, as the person chooses, and a purchase order its purchase
contract, each in its case's newest published version. No version is kept per order: the signed copy the customer
returns, filed on the order (`order_files`), is the evidence of what was signed.
[Print layouts](0007-print-layouts.md) covers layouts, preview and download.

## 6. Access control

The starting teams are seed rows (`seed/public/sys_team.json`) an administrator edits; each team holds a single member policy:

| Team                | Policy                   | Scope                                                                                                                                          |
| ------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Sales               | `sales`                  | Own sales orders, lines, activities and files; own commission (switch team to `sales_all_orders` — `extends: ['sales']` — to read every order) |
| Procurement         | `procurement_all_orders` | Supplier commitments and their changes (`extends: ['procurement']`) plus read-only visibility across all orders and balances                   |
| Commercial Managers | `manager`                | Every sales and purchase order, approvals, Reports, order void/close in Kingdee                                                                |
| Finance             | `finance`                | Payments, invoices, credit and aging notes, receivables, commission runs, every order read-only, order void/close in Kingdee                   |
| Logistics           | `logistics`              | Operational quantities; commercial fields masked via narrow `logistics` / `unpriced` queries                                                   |
| Configurators       | `configuration`          | Business defaults, floors, rules, selling limits, layouts, member profiles and the brands they handle                                          |

Composed policies (`sales_all_orders` extending `sales`, `procurement_all_orders` extending `procurement`) replace multi-policy team stacking: an administrator swaps a team's single policy in **Settings → Organization → Teams** to widen or narrow order visibility. Commission is pay and stays personal: a salesperson reads their own; managers and Finance read everyone's. Every approval is a Commercial Manager's, and never the requester's own.

Policies filter rows and choose queries; they never reshape a model. The `logistics` query removes
commercial prices and totals while preserving quantities, dates and references. Direct permission executes; a
matching policy's approval flow holds a provisional write when direct permission is absent. What Kingdee keeps of a
linked order and the floor rule are enforced by the model and policies, not by a UI rule alone.

## 7. Automations and effects

`warnings` is the single scheduled background automation (`0 8 * * *` plus projection-flip triggers); `commission_run`
recalculates commission runs; `order_followups` does what a model's `effect` leaves to it; the remaining automations are
page RPCs (`mode: 'call'`). Real-time order notifications, per-record credit-release notifications, and
`credit_release_orders` mirroring run from model `effect`s, directly or through `order_followups`, via Effect services
(`OrderNoticeService`, `CreditReleaseLinksService`).

| Name               | Trigger                                                                                          | Policy                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warnings`         | 08:00 daily; 00:00 after a planned date; writes to stock, batches, lines and orders (10 s batch) | `reports`, `warnings`     | The alerts. Works out every projection again. On a change: the orders that can no longer be fulfilled, or can again, and those whose reserved goods are missing. Every morning: releases lapsed reservations and reservations within the configured window that have no draft delivery order (`ReservationReleaseService`), evaluates unfulfilled SOs and POs with their simulated downstream impact (`unfulfilledWithDownstreamImpact` in `src/service/fulfillment_warnings/+service.ts`), warns on orders due soon without goods or a delivery order, rows to put right, signed orders whose deposit or payment has not come in as their terms ask, unpaid invoices past a limit, and old lots. It also tells administrators what a ledger's reads ask for. `check_alerts` remembers what was told |
| `month_commission` | `mode: 'call'` (page RPC)                                                                        | `reports`, `commission`   | Works out a month's commission as it stands: the caller's own, or everyone's for managers, Finance and administrators                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `commission_run`   | Finance; a change to what commission is counted from; then itself a month at a time              | `reports`, `commission`   | Works out what a commission run pays, and keeps a draft right until it is closed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `order_followups`  | The effects of `orders`, `order_groups`, `order_lines` and `credit_releases`                     | `kingdee_sync`, `reports` | What a write leads to past its writer's own grants: an order's notices, the purchase orders behind a sales line as Kingdee's numbers name them, reservations lowered to what is still to ship, and the orders a credit release touches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `give_targets`     | `mode: 'call'` (page RPC)                                                                        | `kingdee_sync`, `reports` | Lists open sales order lines within a Commercial Manager's / Admin's team scope that can receive a reserved stock transfer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `give_reserved`    | `mode: 'call'` (page RPC)                                                                        | `kingdee_sync`, `reports` | Executes an exact zero-sum atomic transfer of reserved goods between two sales order lines in the same product and warehouse (Commercial Manager / Admin only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `team_day`         | `mode: 'call'` (page RPC)                                                                        | `reports`                 | Tells the order form how much the salesperson's team has sold on a day, as a total, for its selling limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Who is told, and how

Every notice about an order goes to the same people: its salesperson, or its buyer, all managers and the whole logistics
team, excluding the person who performed the action. Unpaid invoices, and deposits or payments not received, go to
Finance as well. Old stock, which is about no order, goes to managers, Procurement and Logistics. Every notice lands in
the app; each person also gets it on the channels switched on in their notification settings.

```text
 a save, or a read of Kingdee            the projection moved, or it is 08:00
        |                                          |
   models' effects -> OrderNoticeService        warnings
        |                                          |
        +--> immediate notice per write /          one notice a person:
             per credit_releases record            "Orders affected: 3. Please review."
             in the app + own channels             |
                                                   v
                                               in the app + own channels
```

- **Order and credit-release changes.** `orders`, `order_groups`, `order_lines` and `credit_releases` tell what was done once
  a write stands or an approval executes, through `OrderNoticeService` in their post-commit `effect`s or in
  `order_followups`: created, edited, sent to Kingdee, voided or closed, archived, restored, deleted, and shipped more than
  ordered. A credit release tells of deliveries blocked, approved, let through without an approval, and of an approval
  taken back, one notice per `credit_releases` record.
- **Alerts** always carry the same title, how many orders are affected, whatever the reason; the reasons and the orders
  are inside.
- **Approvals** keep Fuselage's own notices: whoever may decide is asked, and who asked hears the decision.

`credit_releases` effects also mirror `credit_release_orders` links via `CreditReleaseLinksService`, and `order_lines`
effects lower a reservation as its goods ship. `order_line_purchase_links` writes the linked purchase orders' numbers onto
its sales line. No other model declares a post-commit effect.

## 8. Storage and runtime

- Each tenant has one Fuselage database. Local development uses the `norbital-local-hangar` PostgreSQL 18 container (matching staging and production Hangar); `fuselage check` and `fuselage verify` validate schema history, SQL/policy plans, manifest laws, and pure `src/service/**/+verify.tla.ts` specs.
- Reads are live queries; a committed write invalidates the mounted reads. Materialize `ctx.clock` values before
  using them as query inputs.
- Native history records who changed which fields; approvals, files, runs, notifications and audit are Fuselage's,
  not a second local mechanism.
- Money is stored as a decimal value plus its currency. A read never adds across currencies; sales margin
  converts a foreign-currency sale only at the exchange rate Kingdee recorded on its order.
- Source mirrors are ordinary tables. "Hidden" means they have no standalone app page, not that they are absent
  from the database. [The integration document](0002-integration.md#5-local-tables-the-sync-writes) lists them.

## 9. Model ownership

The model folder mirrors the owner. A child sits under its parent; only the leaf folder names the model. A sync sits
beside its model. The tree is in [`src/agent/AGENTS.md`](../src/agent/AGENTS.md).

The query/write inventory is [the source reference](0003-source-reference.md); the workspace brief is
[`src/agent/+agent.md`](../src/agent/+agent.md), with a skill for each subject under `src/agent/skill/`.

## 10. Invariants

1. An order holds its own terms; a linked order never returns to draft, its changes reach Kingdee as a new version once it
   is audited, and its history is the audit trail.
2. Kingdee transactions, payments, account entries, trade lines, credit, stock and cost facts are read-only.
3. There is one delivery/invoice ledger and one payment ledger; no parallel manual ledger.
4. A remaining source commitment cannot be released locally while its external order is active.
5. Missing source facts stay missing; never fill a price, cost, credit limit or exchange rate.
6. Money and currency travel together.
7. A price floor's unit must match the line unit; a missing compatible floor never becomes zero.
8. An order's commission rule and floors are its signing date's, not today's. A closed commission run never changes.
9. No order is refused for stock, and stock is counted warehouse by warehouse. Only the order's own salesperson releases
   reserved goods, and only a Commercial Manager over that salesperson or an administrator transfers them
   ([0008](0008-stock-projection-and-reservation.md)).

Next: [integration](0002-integration.md) · [source reference](0003-source-reference.md)
