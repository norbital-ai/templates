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

Six teams come set up. All but Configurators read everything except other people's commission; the table is what each may do:

| Role                    | What it does                                                                                                                                                                                                                                                                                                                                                      | Limits                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Sales**               | Writes its own quotations and sales orders, links approved ones to Kingdee, reserves stock and prints customer PDFs. Sees its own commission, and what it was paid.                                                                                                                                                                                               | Every new order, edit and draft deletion waits for a Commercial Manager. Cannot change another salesperson's order. |
| **Procurement**         | Writes purchase orders, links approved ones to Kingdee and prints supplier contracts.                                                                                                                                                                                                                                                                             | Every new order and edit waits for a Commercial Manager. Cannot delete an order.                                    |
| **Commercial Managers** | The only approvers: of what Sales and Procurement write, and of credit releases. Close commission runs. The only team with Analysis. See everyone's commission. Write their own sales orders and any purchase order. See their team's sales orders, every purchase order, margins, costs, aging and credit holds. Audit, void and close linked orders in Kingdee. | Cannot change another salesperson's order.                                                                          |
| **Finance**             | Reads every order, invoice, payment and margin. Prepares commission runs and sees everyone's commission. Notes customers' aging. Marks related parties. Audits, voids and closes linked orders in Kingdee.                                                                                                                                                        | Cannot change orders.                                                                                               |
| **Logistics**           | Follows quantities, delivery dates, stock and credit releases, and records activities.                                                                                                                                                                                                                                                                            | Cannot change orders.                                                                                               |
| **Configurators**       | Maintain document layouts, price floors, commission rules, selling limits, member profiles and their brands.                                                                                                                                                                                                                                                      | See no orders, invoices or payments.                                                                                |

- **Nobody approves their own credit release.** A Commercial Manager approves it, and when a manager asks, another
  manager decides.
- **Kingdee owns the master data.** Customers, suppliers, products, brands, warehouses, payment terms and each partner's main contact
  change in Kingdee. Here you add other contacts and mark related parties.

## Apps & Functionality

Eight flat top-level sidebar modules organized by functional team:

| App / Module                    | Functionality                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Dashboard**                   | Personal workspace home: fixed, role-scoped daily attention queue surfacing drafts awaiting Kingdee linking, pending approvals, Kingdee sync failures/follow-ups, overdue receivables, credit releases, **My Commission** expandable in-place right on Dashboard, and each member's **Kingdee profile**.                                                                                                     |
| **Sales**                       | Dedicated Sales Orders workspace (`direction = 'sales'`) with domestic/foreign Incoterms, unified **Status** column, reserve-on-create, SO↔PO linking, per-line live fulfillment balance, outside `Short` at-risk badges, signing-date floor delta chevrons, single/bulk **Link to Kingdee**, PDF preview/zip, and live **Impact** review.                                                                   |
| **Purchasing**                  | Dedicated Purchase Orders workspace (`direction = 'purchasing'`) sharing the same order engine, unified status tracking, Kingdee linking, PDF contracts, and supplier arrival tracking.                                                                                                                                                                                                                      |
| **Logistics → Warehouse**       | Unified three-tab Virtual Warehouse: **Delivery plan** (`All stock / At risk / Reserved` filter directly on the same timeline board showing available/on-hand stock, reserved qty + earliest auto-release expiry, `Your reserved / Total reserved` KPI strip, daily balances, planned orders per date, and interactive `StockForecastDrawer` Release/Give/Ask management), **Products**, and **Warehouses**. |
| **Logistics → Delivery Orders** | Single read-only, strictly price-free Delivery Orders register (`1 row = 1 actual Kingdee DO/GRN`): `DO No.`, `Sales DO / Purchase GRN`, Order, Party, product/qty summary, Warehouse, Issued/POD dates, inline item/lot expansion, and `transactions` Detail Sheet with 1-click Order link.                                                                                                                 |
| **Finance → Invoices**          | Single read-only Invoices workspace (`1 row = 1 actual Kingdee invoice`): crisp 14-column invoice & settlement register, inline row expansion + `transactions` Invoice Detail Sheet (billed items, payment receipts, policy-gated linked PO, import duty & tax-paid date, logistics/other freight, acceptance discount, financing interest, commission, and Finance gross profit), plus full Excel export.   |
| **Finance → Commission**        | Company & team commission runs, closings, statements, and exceptions for Commercial Managers, Finance, and admins (personal **My Commission** expands in-place on Dashboard).                                                                                                                                                                                                                                |
| **Finance → Credit**            | Credit exceptions & credit-release approvals (`credit_releases`) opened from Kingdee sync when an unaudited delivery hits a credit limit or overdue hold.                                                                                                                                                                                                                                                    |
| **Business Partners**           | Synchronized customer & supplier directory (`parties`) with primary Kingdee contacts, locally created additional Buyer Contacts (`+`), related-party flags, credit exposure history, and linked orders.                                                                                                                                                                                                      |
| **Reports**                     | Purely analytical six-tab suite for Commercial Managers, Finance, and admins: **Sales**, **Purchases**, **Receivables Aging**, **Payables Aging**, **Credit**, and **Inventory Aging** (all XLSX exportable).                                                                                                                                                                                                |
| **Config**                      | Trade configuration for Configurators & admins: **Documents** (6 bilingual templates), **Pricing floors** (price book, brands, hidden/new product rules), **Selling limits**, **Commission rules**, **Profiles** (Kingdee user IDs), and **Reminders**.                                                                                                                                                      |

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
  which orders can no longer be fulfilled, or can again. Every morning they hear which orders are due soon without goods
  or without a delivery order, and which need putting right. Each person gets one notice of all their orders.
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
  tax filings stay inside the accounting ERP. Orders can be audited, voided and closed from here, and, opted in, the one
  delivery an approved credit release lets through is audited from here.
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
- [Stock projection and reservation](docs/0008-stock-projection-and-reservation.md): whether each delivery will have its
  goods, and how goods are reserved.
