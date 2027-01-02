# Trade Operations

![Trade Operations application](docs/screenshots/application.webp)

[![Watch the Trade Operations demo](https://img.youtube.com/vi/E3kYgHTcx2U/maxresdefault.jpg)](https://www.youtube.com/watch?v=E3kYgHTcx2U)

Trade Operations runs quotations, sales orders and purchase orders for trading, distribution and manufacturing
teams whose accounts are in **Kingdee KIS**. One order record holds the deal from draft to fulfilment. Linking it creates the
order in Kingdee, so nobody keys it twice; deliveries, invoices, payments and stock come back from Kingdee onto the same
order.

Sales, Procurement, Commercial Management, Finance and Logistics work from the same records. Kingdee stays the accounting ledger: the workspace adds no tables or triggers to it.

## Expected Business Impact

- **No re-keying:** A quotation becomes the Kingdee order, and a later change follows it there.
- **Margins protected before an order goes out:** Dated price floors per region warn about or refuse a price that is too low,
  and a manager approves what a salesperson writes.
- **Credit holds released properly:** A delivery Kingdee blocks needs a manager's approval. An approval lapses when what is on the
  delivery changes, a raised limit goes up by just enough, and an override without approval is reported to management.
- **A faster month-end:** Reports trace each lot sold back to its purchase order and duty, restate receivables and payables at
  any past date, and pay each salesperson's commission month by month. Currencies are never mixed.
- **Role-scoped by default:** Sales works on its own orders, Logistics sees quantities and deliveries without prices, Finance sees invoices, settlements and reports, and Commercial Managers approve orders and credit releases. Commission stays personal outside management and Finance, and **Reports** stays purely analytical for Managers and Finance.

## Roles & Access

Six teams come set up. Sales reads its own orders, and Logistics reads every order without prices. Procurement, Commercial
Managers and Finance read every order. An administrator can let Sales read every order by giving the team the policy
`sales_all_orders`. The table is what each may do:

| Role                    | What it does                                                                                                                                                                                                                                                                                                                                   | Limits                                                                                                              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Sales**               | Writes its own quotations and sales orders, links approved ones to Kingdee, reserves stock and prints customer PDFs. Sees its own commission, and what it was paid.                                                                                                                                                                            | Every new order, edit and draft deletion waits for a Commercial Manager. Cannot change another salesperson's order. |
| **Procurement**         | Writes purchase orders, links approved ones to Kingdee and prints supplier contracts.                                                                                                                                                                                                                                                          | Every new order and edit waits for a Commercial Manager. Cannot delete an order.                                    |
| **Commercial Managers** | The only approvers: of what Sales and Procurement write, and of credit releases. Close commission runs. See everyone's commission. Write their own sales orders and any purchase order. Transfer reserved stock between their team's orders. See every order, margins, costs, aging and credit holds. Void and close linked orders in Kingdee. | Cannot change another salesperson's order.                                                                          |
| **Finance**             | Reads every order, invoice, payment and margin. Prepares commission runs and sees everyone's commission. Records activities, arrival dates and an order's freight and settlement charges. Marks related parties. Voids and closes linked orders in Kingdee.                                                                                    | Cannot change anything else of an order.                                                                            |
| **Logistics**           | Follows quantities, delivery dates, stock and credit releases. Records activities, arrival dates, carriers and freight.                                                                                                                                                                                                                        | Cannot change anything else of an order.                                                                            |
| **Configurators**       | Maintain document layouts, price floors, commission rules, selling limits, payment terms, member profiles and brands.                                                                                                                                                                                                                          | See no orders, invoices or payments.                                                                                |

- **Nobody approves their own credit release.** A Commercial Manager approves it, and when a manager asks, another
  manager decides.
- **Kingdee owns the master data.** Customers, suppliers, products, brands, warehouses, payment terms and each partner's main contact
  change in Kingdee. Here you add other contacts, mark related parties, give a warehouse the address your documents use, and
  hide payment terms that new orders should no longer use.

## Apps & Functionality

Eight flat top-level sidebar modules organized by functional team:

| App / Module                    | Functionality                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**                   | Personal workspace home: fixed, role-scoped daily attention queue surfacing drafts awaiting Kingdee linking, pending approvals, Kingdee sync failures/follow-ups, overdue receivables, credit releases, **My Commission** expandable in-place right on Dashboard, and each member's **Kingdee profile**.                                                                                                              |
| **Sales**                       | Dedicated Sales Orders workspace (`direction = 'sales'`) with domestic/foreign Incoterms, unified **Status** column, reserve-on-create, SO↔PO linking, per-line live fulfillment balance, outside `Short` at-risk badges, signing-date floor delta chevrons, single/bulk **Link to Kingdee**, PDF preview/zip, and live **Impact** review.                                                                            |
| **Purchasing**                  | Dedicated Purchase Orders workspace (`direction = 'purchasing'`) sharing the same order engine, unified status tracking, Kingdee linking, PDF contracts, and supplier arrival tracking.                                                                                                                                                                                                                               |
| **Logistics → Warehouse**       | Unified three-tab Virtual Warehouse: **Delivery plan** (`All stock / At risk / Reserved` filter directly on the same timeline board with one row per product in each warehouse: available and on-hand stock, reserved quantity and when it is released by itself, daily balances and planned orders per date, and a product sheet to Reserve, Release and, for managers, Transfer), **Products**, and **Warehouses**. |
| **Logistics → Delivery Orders** | Single read-only, strictly price-free Delivery Orders register (`1 row = 1 actual Kingdee DO/GRN`): `DO No.`, `Sales DO / Purchase GRN`, Order, Party, product/qty summary, Warehouse, Issued/POD dates, inline item/lot expansion, and `transactions` Detail Sheet with 1-click Order link.                                                                                                                          |
| **Finance → Commission**        | Company & team commission runs, closings, statements, and exceptions for Commercial Managers, Finance, and admins (personal **My Commission** expands in-place on Dashboard).                                                                                                                                                                                                                                         |
| **Finance → Credit release**    | Credit exceptions & credit-release approvals (`credit_releases`): one open release per customer, with every unaudited delivery Kingdee would hold for its limit or an overdue invoice.                                                                                                                                                                                                                                |
| **Partners**                    | Synchronized customer & supplier directory (`parties`) with primary Kingdee contacts, locally created additional Buyer Contacts (`+`), related-party flags, credit exposure history, and linked orders.                                                                                                                                                                                                               |
| **Reports**                     | Purely analytical seven-tab suite for Commercial Managers, Finance, and admins: **Sales**, **Purchases**, **Contract settlement**, **Receivables aging**, **Payables aging**, **Credit**, and **Inventory aging** (all XLSX exportable).                                                                                                                                                                              |
| **Config**                      | Trade configuration for Configurators & admins: **Documents** (6 bilingual templates), **Products** (price book, brands, hidden/new product rules), **Selling limits**, **Commission**, **Profiles** (Kingdee user IDs), **Payment terms** (which ones new orders may use), **Logistics carriers**, and **Reminders**.                                                                                                |

## Automations & Connections

- **Multi-Ledger Kingdee KIS ERP Connection:** Administrators connect one or more Kingdee KIS
  accounting ledgers at runtime with automatic permission and mapping checks—without installing
  database triggers or altering ERP tables. Background pipelines continuously mirror masters,
  stock lots, open commitments, credit limits, deliveries, receipts, invoices, payments,
  customer and supplier balances, and purchase progress, and send linked sales and purchase orders, with their
  later changes, back to the ledger.
- **Order Notices:** Whatever is done to an order, here or in Kingdee, its salesperson, all managers and the whole
  logistics team hear of it once it stands, in the app and on the channels each has switched on, except who did it and,
  where it needed an approval, who asked for it and who approved it. The title says what was done and
  names the order: its type, logistics person, salesperson, customer and number. Several orders make one notice.
- **Order Alerts:** Within seconds of an approved order, edit, reservation or Kingdee stock change, the same people hear
  which orders can no longer be fulfilled, or can again. Stock is counted warehouse by warehouse: what one warehouse has
  to spare never covers another's shortage. Every morning they hear which orders are due soon without goods or without a
  delivery order, which reservations were released for want of one, and what needs putting right. Each person gets one
  notice of all their orders.
- **Automated Credit-Release Monitoring & Notifications:** Continuously monitors unaudited deliveries
  against ledger credit rules, tells Commercial Managers, Finance, Logistics and the order's owner when a
  delivery is blocked and once it is approved, takes an approval back if the delivery or the customer's credit no longer fits it, and
  tells them if an unapproved credit override occurs.
- **Ledger Health Alerting:** Automatically notifies workspace administrators whenever an
  accounting ledger connection falls behind, fails a coherence check, or requires operator
  attention.
- **On-Demand Bilingual PDF & Spreadsheet Exchange:** Generates print-ready English and Chinese
  A4 PDFs directly on demand (individually or as multi-order zip packages) and supports workbook
  import/export for orders, lines, regional price books, commission rules, directories, and
  analysis reports.

## Scope & Boundaries

- **Warehousing, billing, and statutory accounting remain in Kingdee KIS:** Delivery auditing,
  physical stock receipts and dispatches, billing issuance, general ledger posting, and statutory
  tax filings stay inside the accounting ERP. Orders can be voided and closed from here, and, opted in, the
  deliveries an approved credit release lets through are audited from here.
- **No banking or payment execution:** The workspace reconciles payment records, settlements, and
  overdue aging from the ERP but does not initiate bank transfers, letters of credit, or vendor
  disbursements.
- **Organization-owned legal wording and branding:** Starter English and Chinese contract layouts
  are generic templates only; adopting teams supply their own legal clauses, company letterhead,
  and contract stamp artwork and remain responsible for legal and regulatory review.
- **No synthetic cross-currency rollups:** Revenue, aging, credit, and commission totals remain
  strictly separated per currency rather than applying assumed exchange rates (only sales-margin
  analysis converts foreign sales net to inventory cost currency using the ERP order's recorded
  exchange rate).
- **External ERP connectivity and access provisioning:** Connecting live ledgers requires
  organization-managed network reachability, database permissions, and administrator-configured
  credentials; no ERP credentials or live ledger records ship with the template.

## Documentation

- [Technical documentation](docs/README.md): set up, run and test the template, and every other document.
- [Objective](docs/0000-objective.md): who it serves and what is in scope.
- [Architecture](docs/0001-architecture.md): orders, pricing, commission, documents and access.
- [Kingdee integration](docs/0002-integration.md): what is copied, what is written back, and how to recover a connection.
- [Stock projection and reservation](docs/0008-stock-projection-and-reservation.md): whether each delivery's
  warehouse will have its goods, and how goods are reserved and transferred.
