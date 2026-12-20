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

| App                    | Page(s)                                  | Owns                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operations → Dashboard | Dashboard                                | What needs attention: drafts to sync, order approvals, every confirmed order that failed to sync or awaits its Kingdee audit, overdue receivables and blocked/bypassed credit releases; non-scrolling overview with internally scrolling drill-down table and a header **Kingdee profile** sheet for reviewing ERP bindings and editing contact information |
| Operations → Orders    | Sales orders; Purchase orders            | Draft, single-order and multi-select bulk **Link to Kingdee**, unified local + Kingdee **Status** column (`OrderStatusBadge` with inline sync-failure badges), change, approve exceptions, print, archive and read one agreement, with its transactions, payments and filed documents                                                                       |
| Operations → Partners  | Partners; Credit release                 | Parties, contacts, each customer's credit releases and snapshots, orders, agreement fulfilment, and dual-approved credit releases for blocked deliveries                                                                                                                                                                                                    |
| Operations → Warehouse | Products; Stock; Warehouses              | Product master, the projection and what can be reserved, warehouse regions                                                                                                                                                                                                                                                                                  |
| Operations → Analysis  | Reports                                  | Sales analysis, purchase listing, AR and AP aging, credit report, inventory aging, and commission board — each tab places its period/date controls inline in its table header RHS (`toolbar.trailing`) with explicit currency-/unit-safe matrix aggregations                                                                                                |
| Trade configuration    | Documents, Pricing, Commission, Profiles | Each document case's layout per language; single unnested monthly price book board with floor rule and `.xlsx` matrix import/export; code-first CEL commission rules catalog; centralized workspace member Kingdee profile bindings                                                                                                                         |

The navigation is one shell; apps are capability-scoped. `operations` is the commercial application family;
`trade_configuration` is separate and grants no commercial records.

## 3. Core domain

### The order is the agreement

`orders` is one record for a quotation, sales agreement or supplier commitment. `direction` is fixed at
creation (`sales` or `purchasing`). `order_lines` are owned contract lines.

The order and its lines hold the terms: header terms on `orders`, contract SKU, quantity, price, tax and floor
on `order_lines`. There are no contract versions; native record history is the
audit trail of every change. Linking to Kingdee (`status: confirmed`) stamps the commission rule in force on the
signing date (`ordered_on` → `commission`), the freight treatment (`freight_treatment`) and, for an order written to Kingdee, the
account set and branch (`write_target`); the order also keeps the SO or PO as last read (`kingdee`). The Orders list and Dashboard drill-down merge `status`, `$sync.kingdee`, and `kingdee` into one **Status** column (`OrderStatusBadge`): `Draft`, `Going to Kingdee`, `Pending Kingdee audit`, `Linked`, `Closed`, `Void`, or `Not accepted by Kingdee` with its reason. Both Sales and Purchase Orders tables also expose a multi-select bulk **Link to Kingdee** action that confirms the selected active drafts in one act; when some cannot go, the rest are linked and those are listed with why. A stamp is a record of the basis, not a lock.

A linked order is the shadow of its Kingdee SO or PO, and the `orders` and `order_lines` `kingdee` syncs keep the two
equal. Its currency is Kingdee's; its party, owner, date and payment terms can be changed here until Kingdee audits
it, and are Kingdee's after (`errors.kingdee_header`). Its lines stay editable, within Kingdee's own rules. Every other
term prints on the documents and is not sent. [The order lifecycle](0005-kingdee-order-lifecycle.md) has the rules.

### Lifecycle

```text
draft --(Link to Kingdee, once)--> confirmed --(saved change: follows to Kingdee)--> confirmed
  ^                                   |
  +-----------------------------------+ archive (reversible)
```

- Sales syncs its own orders and Procurement its purchase orders directly. An order with a line awaiting
  approval cannot sync (`errors.lines_pending`; Fuselage locks a held record). A sales rep's delete of an own draft
  waits for a Commercial Manager.
- A synced order never returns to draft. A later change to it or its lines is direct, unless the floor rule
  sends a sales line to a Commercial Manager; a Kingdee change applies directly.
- A change to the warehouse, currency, tax basis, order date or party re-prices the order's lines through its
  lines layer. On create, and when the warehouse or party changes, a blank or still-default place of loading
  (sales) or delivery (purchases) takes the warehouse name, a sale's delivery address the party address, and a
  party change resets the buyer contact to the new party's primary contact.
- Archive is reversible and keeps the agreement, history, source evidence and sync. It never voids the source.

### Parties, products and warehouses

- `parties` holds customers and suppliers (`customer`, `supplier`, `both`), their Kingdee ID (`external_code`), Kingdee customer/supplier code (`source_number`), Kingdee region (`t_SubMessage` list 26), local profile fields (`related_party`, `tax_id`, `bank_name`, `bank_account`, `profile_notes`), dual-approved credit targets (`credit_limit_target`, `credit_days_target`), and source evidence.
- `user_profiles` stores each member's workspace profile and Kingdee identifiers (`kingdee_employee_id`, `kingdee_department_id`, `kingdee_biller_id`, `kingdee_customer_id`, phone, notes), with contact details editable by the member via **Dashboard → Kingdee profile**. Administrators, managers and configuration staff maintain ERP bindings under **Trade configuration → Profiles**. Orders take their Kingdee salesperson from it and give theirs back by it, so where the connection can write, an order links only once its owner has an employee and a department ID.
- `contacts` are many per party. The `contacts` `kingdee` sync keeps the one contact on the party's Kingdee
  customer or supplier master as its `primary` contact, listed first and read-only to members
  (`errors.kingdee_contact`); members add, edit and delete the others directly. An order's `buyer_contact` is
  one of its party's contacts.
- `settlements` mirrors Kingdee's settlement methods (`t_Settle`), read-only; an order's `payment_terms` names
  one.
- `packagings` mirrors Kingdee's packaging list (包装规格), read-only; an order line's `packaging` names one.
- `transactions` mirrors deliveries and receipts (`draft` until Kingdee audits them, then `issued`, or `void`) and invoices, with a `credit_check` verdict on each sales delivery.
- `source_payments` mirrors the receipts and payments against those invoices. An order's Payments tab lists them.
- `credit_snapshots` is read-only: each customer's limit, used and available credit in Kingdee. A sales order warns
  (`orderCreditAssessment`) when the customer is on hold or over the limit, or a draft would take it over.
- `credit_releases` holds each delivery Kingdee's credit control blocks. Its sync owns `source_status` (`blocked`,
  `released`, `cleared`, `superseded`, `withdrawn`, `bypassed`); members own the request (`approval_status`, `route`,
  `proposed_limit`, `reason`), which a Commercial Manager and Finance both approve. Logistics reads it through the
  price-free `logistics` output. [Credit](0002-integration.md#9-credit) has the policies and what is written to Kingdee.
- `products` holds the SKU, code, category (`FComCategoryID`, class 2037), base unit, tax rate and optional price.
- `warehouses` holds warehouse rows, their `group_code` and `group_name`; a price floor is keyed by the region (`group_code`), not a single
  warehouse.
- `stock_snapshots` is the remaining-lot mirror. `source_stock_commitments` holds open source sales and purchase
  quantities, from which the Stock tab counts the orders only Kingdee holds; `source_lot_costs` holds audited purchase cost for a lot. They are read-only.

## 4. Pricing and commission

### Pricing floors

`pricing_floors` is a dated book keyed by:

```text
product · group_code · currency · effective_on
```

- A row is the single floor for that exact day, SKU and warehouse region (same-day revisions live in native record history). Blank days have no typed price.
- Orders anchor on their **Signing date** (`ordered_on`) and reference the newest `pricing_floors` row on or before that date in the order's currency and warehouse region. Compatible mass units (`kg` / `吨`) convert automatically via `unitRatio`. `floorFor` in
  `src/lib/commercial.ts` is the one lookup.
- Pricing floors are never frozen onto orders: `ordered_on` stays the reference anchor into the dated price book.
- **Monthly price book** is the single unnested view under **Trade configuration → Pricing**: one row per product and one column per day, edited like a spreadsheet (`DateMatrix`: fill, paste from a workbook, one Save; a day at a time on a phone), `+ New` floor entry, and `.xlsx` matrix download/upload (`每日基准价格汇总`). Individual product floor history charts remain on the **Products** record drawer.
- `commercial_settings.floor_rule` decides what happens to a sales line below its floor, or with none: `warn`
  (a hint; the default), `approve` (a sales rep's write waits for a Commercial Manager) or `refuse` (refused at
  write; linking also refuses a line below the floor in force then).
- Both the inline order lines grid and the line editor/viewer evaluate each sales line live against the
  pricing floor for the signing date (`evaluateSalesLineFloor` in `src/lib/commercial.ts`), displaying directional
  delta indicators (green up-chevron when at/above floor, red down-chevron when below floor) alongside
  the effective minimum price and floor date, plus per-line delivery fulfillment (`delivered / agreed` from issued Kingdee deliveries).
- The floor is a commercial warning/gate; cost-based margin warnings are separate.

### Commission

`commission_rules` are versioned CEL code expressions, presented in a catalog-style table (`+commission.page.svelte`) with syntax-highlighted CEL columns and a two-section drawer with open-by-default CEL code editors (`eligibility_expression`, `amount_expression`, `parameters`). At link time the order stamps the rule in force on its signing date: its expressions,
engine version, currency, basis unit, fixed rate and spread. Commission resolves each line's floor from `pricing_floors` by the order's signing date (`ordered_on`).

**Analysis → Commission** is one table: each salesperson's commission for a month, per currency. It is calculated live from
the records; nothing is approved, locked or marked as paid, so a corrected floor or a reassigned order changes past months
too. `commission_statements` and `commission_payouts` hold what was approved and paid before this and are read only.

### Choices

- **Commission follows money that comes in time.** Commission is earned on money that arrives within 30 days of the invoice date. Later money earns nothing. The day the money arrived decides (`source_payments.received_on`), not the day Kingdee matched it to the invoice (`settled_on`), because matching often takes weeks. The amount shows in the month it was matched, so a closed month does not gain late entries. Only receipts and refunds on issued invoices of linked, non-void sales orders count; offsets are not money. For each line, evaluate the order's rule and order-date floor on the full invoiced line, then take the share paid in time, capped at the invoice. A refund takes its share back whenever it happens. A line without a rule, floor or verified salesperson is counted beside the amount as not calculated.
- **Below-floor is a setting.** The floor rule chooses a hint, a Commercial Manager's approval or a refusal.
- **Kingdee mirrors store Kingdee's base unit (`KG`), while pricing and user surfaces present tonnes (`吨` / `MT`).** `pricing_floors` default to `吨` (`元/吨`), commission rules use `t`, and order lines, stock, pricing history and sales analysis convert `KG ↔ 吨` at the presentation/input boundary via `src/lib/unit-display.ts` and `unitRatio`.
- **Freight is not deducted by default.** No Kingdee feed carries it; a workspace that records freight chooses
  `deduct` in its commercial settings.

## 5. Documents and files

`document_templates` hold one numbered series of layouts per document case (quotation, sales contract, purchase
contract) and language. A layout carries:

- case, locale, version, title and status;
- the Markdown/HTML body and optional print CSS/HTML;
- document fields the order fills in, each free text or a fixed list of choices (`options`, one per line),
  labelled in the layout's language with a translation for the other;
- optional letterhead and company-stamp artwork.

An order stores its document language separately from currency. A sales order prints its quotation while draft and its sales contract once linked, a purchase order its purchase
contract, each in its case's newest published version. No version is kept per order: the signed copy the customer
returns, filed on the order (`order_files`), is the evidence of what was signed.
[Print layouts](0007-print-layouts.md) covers layouts, preview and download.

## 6. Access control

The starting teams are seed rows (`seed/public/sys_team.json`) an administrator edits; each holds one policy:

| Team                | Policy          | Scope                                                                                  |
| ------------------- | --------------- | -------------------------------------------------------------------------------------- |
| Sales               | `sales`         | Own sales orders, lines, activities and files; own commission                          |
| Procurement         | `procurement`   | Supplier commitments and their changes                                                 |
| Commercial Managers | `manager`       | Both directions, approvals, order audit/void/close in Kingdee                          |
| Finance             | `finance`       | Payments, invoices, credit, receivables and reports, order audit/void/close in Kingdee |
| Logistics           | `logistics`     | Operational quantities; commercial fields masked via an output                         |
| Configurators       | `configuration` | Business defaults, floors, rules and layouts                                           |

Policies filter rows and choose read outputs; they never reshape a model. The `logistics` output removes
commercial prices and totals while preserving quantities, dates and references. Direct permission executes; a
matching policy's approval flow holds a provisional write when direct permission is absent. What Kingdee keeps of a
linked order and the floor rule are enforced by the model and policies, not by a UI rule alone.

## 7. Automations and effects

| Name                   | Trigger                                              | Policy                         | What it does                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source_health`        | `sys_integration` updates                            | `source_health`                | Notifies workspace administrators when a ledger's reads succeed but need attention                                                                                                                                                   |
| `stock_checks`         | 08:00 daily, and stock or order writes               | `manager`, `daily_checks`      | Works out every projection again and tells the people concerned about short deliveries, missing reserved goods, deliveries due, what was not fulfilled by its date, rows to fix and old lots; `check_alerts` remembers what was told |
| `receivable_checks`    | 08:00 daily                                          | `manager`, `daily_checks`      | Tells order owners and finance which unpaid invoices have passed a late-payment limit                                                                                                                                                |
| `kingdee_stock_locks`  | reservation, order and stock writes, and 00:10 daily | `kingdee_sync`, `daily_checks` | Keeps Kingdee's own stock locks equal to the reservations, so Kingdee refuses a DO that would take reserved goods for another order                                                                                                  |
| `kingdee_order_status` | `mode: 'call'` (page RPC)                            | `kingdee_sync`                 | Audits, voids or closes an order in Kingdee for a Commercial Manager, Finance or an administrator, and mirrors the outcome                                                                                                           |

`credit_releases` declares `create.effect` and `update.effect` to emit deduped native `ctx.notify` alerts when
a blocked delivery is detected, approved for KIS release (to Finance, Logistics and the order owner),
superseded after an edit in KIS, or bypassed (either via an unapproved `XS100016` password release under
`kis-sales-out-v1` or an unapproved over-limit audit under `kis-org-credit-v1`). Other models declare no
post-commit effects; ordinary writes, approvals and syncs own their own follow-up.

## 8. Storage and runtime

- Each tenant has one Fuselage database. Local development and tests use PGlite; production uses PostgreSQL.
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

The output/write inventory is [the source reference](0003-source-reference.md); the workspace brief is
[`src/agent/+agent.md`](../src/agent/+agent.md).

## 10. Invariants

1. An order holds its own terms; a linked order never returns to draft, Kingdee keeps its currency and, once audited,
   its header, and its history is the audit trail.
2. Kingdee transactions, payments, receivables, credit, stock and cost facts are read-only.
3. There is one delivery/invoice ledger and one payment ledger; no parallel manual ledger.
4. A remaining source commitment cannot be released locally while its external order is active.
5. Missing source facts stay missing; never fill a price, cost, credit limit or exchange rate.
6. Money and currency travel together.
7. A price floor's unit must match the line unit; a missing compatible floor never becomes zero.
8. A linked order keeps the commission rule in force on its signing date, and its floors are that day's, not today's.

Next: [integration](0002-integration.md) · [source reference](0003-source-reference.md)
