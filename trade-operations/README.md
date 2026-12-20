# Trade Operations

![Trade Operations application](docs/screenshots/application.webp)

[![Watch the Trade Operations demo](https://img.youtube.com/vi/E3kYgHTcx2U/maxresdefault.jpg)](https://www.youtube.com/watch?v=E3kYgHTcx2U)

Trade Operations is a unified commercial workspace for B2B trading, distribution, and manufacturing
teams operating alongside **Kingdee KIS** accounting ledgers. It brings domestic and international
quotations, sales orders, and purchase orders into a single order lifecycle—so a draft quotation
confirms directly into an ERP order without re-keying, while downstream deliveries, receipts,
invoices, payments, stock lots, credit holds, and margins stay continuously reconciled back to the
original commercial agreement.

By replacing scattered quoting spreadsheets, disconnected contract Word files, ad-hoc chat
approvals for below-floor pricing or credit overrides, and manual month-end margin and commission
reconciliations, the workspace gives Sales, Procurement, Commercial Management, Finance, Logistics,
and Commercial Configuration one governed operational source of truth without altering the
underlying accounting ERP.

## Expected Business Impact

- **Eliminate commercial re-keying and handoff errors:** Quotations, sales orders, and purchase
  orders share one record from initial draft through confirmation and audited sales-order
  amendment, keeping commercial terms, contract documents, and ERP fulfillment aligned.
- **Protect margins before orders are confirmed:** Regional, date-effective price floors enforce
  configurable guardrails—warning sellers, routing exceptions for manager approval, or blocking
  confirmation—while surfacing live lot-level inventory costs during quoting.
- **Close credit-control leakage:** Credit-blocked deliveries follow a formal dual-party release
  process between Commercial Management and Finance, automatically invalidating approvals if a
  delivery changes before release and alerting leadership if an unapproved ERP override occurs.
- **Accelerate month-end financial and commission closing:** Real-time, currency-separated reports
  trace sold lots back to supplier purchase orders and landed duties, reconstruct historical
  receivables and payables aging without fabricating settlements, and show each salesperson's
  commission for the month.
- **Enforce strict commercial confidentiality:** Role-scoped visibility isolates individual sales
  portfolios, masks all commercial prices, margins, and credit amounts from Logistics staff, and
  separates rule and template administration from live customer orders.

## Roles & Access

Six dedicated business roles enforce clear operational ownership and separation of duties across
the workspace:

| Role                    | Operational Scope & Governance Boundaries                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Sales**               | Manages only their own domestic and international quotations and sales orders, generates customer PDFs, views their own commission and credit-release requests, and manages additional partner contacts. Below-floor sales lines (when approval mode is active) and sales draft deletions require Commercial Manager approval; credit-release requests require sequential Commercial Manager and Finance approval. |
| **Procurement**         | Creates, updates, and confirms purchase orders across the purchasing portfolio, tracks supplier receipts, invoices, and purchase progress, generates supplier contract PDFs, and manages additional partner contacts.                                                                                                                                                                                              |
| **Commercial Managers** | Sees the sales orders of their own team and of every team under it, and all purchasing orders, with margins, lot costs, aging, and credit exceptions. Directly creates and edits orders, audits, voids and closes linked orders in Kingdee, approves Sales pricing exceptions and draft deletions, and co-approves credit releases (Finance co-sign always required).                                              |
| **Finance**             | Read-only oversight of all commercial orders and filed signed contracts, with full access to sales margins, purchase progress, receivables/payables aging, and credit exceptions. Audits, voids and closes linked orders in Kingdee, maintains customer and supplier related-party flags, and co-approves credit releases (Commercial Manager co-sign always required).                                            |
| **Logistics**           | Views order quantities, delivery schedules, regional stock availability, credit-release status, and activity logs with all unit prices, totals, price floors, inventory costs, margins, and credit amounts completely hidden. Records delivery and coordination activities.                                                                                                                                        |
| **Configurators**       | Works exclusively inside Trade Configuration to publish versioned English and Chinese contract layouts, maintain the regional price book and floor policy, and configure commission rules and freight treatment—with no access to live orders, invoices, or financial statements.                                                                                                                                  |

Key governance boundaries enforced automatically across every role:

- **No self-approval on credit releases:** Whether initiated by Sales, a Commercial Manager, or
  Finance, every credit release requires independent sign-off from both Commercial Management and
  Finance.
- **ERP master ownership:** Core customer, supplier, product, warehouse, settlement, and primary
  contact records remain governed in Kingdee KIS; workspace teams can only add or edit supplemental
  contacts, partner profile details and related-party flags locally.

## Apps & Functionality

### Operations

| App / Module                     | Functionality                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**                    | Fixed, non-scrolling role-scoped daily attention queue surfacing drafts awaiting Kingdee linking, pending approval requests, every order that failed to sync or awaits its Kingdee audit, overdue receivables by currency, and blocked/bypassed credit releases (`credit_releases`), with an internally scrolling inline drill-down table, a **Kingdee profile** sheet for reviewing IDs and editing contact details, explicit currency-safe matrix aggregations, and direct report links.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Orders**                       | Unified Sales Orders and Purchase Orders workspace supporting domestic and international trade terms (including Incoterms), with a unified **Status** column (`Draft`, `Going to Kingdee`, `Pending Kingdee audit`, `Linked`, `Closed`, `Void`, `Not accepted by Kingdee`) and explicit per-currency matrix aggregations in the table footer. Features signing-date pricing-floor delta chevrons, single-order and multi-select bulk **Link to Kingdee** confirmation, audited sales-order amendments, live per-line delivery fulfillment progress (`delivered / agreed`), single-order PDF preview with optional seller stamp, bulk PDF zip download, signed contract filing, spreadsheet import/export, and each order's activities, deliveries and invoices, payments, and filed documents. A **Delivery plan** lists what might fail (shortages, overdue deliveries and purchases, missing details) and shows every product on one axis of days: before today Kingdee's stock and whether what was planned was fulfilled, from today on the projection. |
| **Partners**                     | Two-view workspace: **Partners** (synchronized customer and supplier directory showing primary ERP contacts alongside locally managed additional contacts, Finance-maintained related-party classification, customer credit releases, credit limit and exposure history, dual-approved credit targets, and linked orders) and **Credit release** (`credit_releases` — auto-generated from Kingdee sync when a delivery hits a credit limit or overdue hold, with dual Commercial Manager + Finance approval and opt-in `ICCreditObject` limit raise / one-time bump execution).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Warehouse**                    | Three-tab operational view: **Products** (catalog with historical price-floor charts, spreadsheet export, and commercial fields hidden from Logistics), **Stock** (per product: Kingdee's stock, what is reserved, what is due today and what is still Available to reserve, by region; and a sheet for each product with the projection of every delivery, where goods are reserved, released, given and asked for), and **Warehouses** (locations grouped by commercial region).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Analysis — Sales Analysis**    | Calendar-month range profitability report with inline table-header RHS toggles for **Date basis** (invoice date vs. delivery date) and **Period** range, plus explicit currency- and unit-safe matrix aggregations. Traces sold inventory lots back to supplier purchase orders, purchase prices, and supplier payment status, and forward to customer invoicing and collection status, with freight-adjusted net sales, cost, margin, margin rate, and salesperson breakdown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Analysis — Purchase Listing**  | Calendar-month range purchase-order progress with inline table-header RHS **Period** control and currency-safe matrix aggregations, covering ordered quantities, warehouse receipts, unreceived balances, supplier invoices, allocated customs duty and import VAT expenses, payment status, and related-party vs. third-party filtering.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| **Analysis — Receivables Aging** | Historical as-of-date customer aging (inline table-header RHS **As of** picker) across five overdue buckets plus unapplied receipts and credits, supporting both actual gross balances and estimated oldest-first offset views separated by currency with explicit per-currency matrix aggregations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Analysis — Payables Aging**    | Historical as-of-date supplier aging (inline table-header RHS **As of** picker) in gross or estimated views, with related-party vs. third-party separation, explicit per-currency matrix aggregations, and accrued-not-invoiced period notes alongside the report.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Analysis — Credit**            | Customer credit position and open-invoice drill-down combining Kingdee credit snapshots (`credit_limit`, `credit_used`, `credit_available`, hold flags) with open/overdue receivables and explicit per-currency matrix aggregations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Analysis — Inventory Aging**   | Every lot in stock, oldest first, with days held, first receipt, arrival in its warehouse and last shipment, totals for 0–30, 31–90, 91–180 and over 180 days, and value for people who may see costs. Excel export.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Analysis — Commission**        | One table of each salesperson's commission for the month. Commission is earned on money that arrives within 30 days of the invoice date. Later money earns nothing. Refunds take their share back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Trade Configuration

| App / Module            | Functionality                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Documents**           | Manages six fixed bilingual document slots (English and Chinese layouts for Quotations, Sales Contracts, and Purchase Contracts). Supports built-in structured templates or custom print layouts, company letterhead, and seller contract stamps (applied to sales documents only). Published versions lock permanently as historical contract evidence; revisions branch cleanly into new drafts.                                             |
| **Prices & Commission** | Governance hub: **Pricing** (single unnested **Monthly Price Book** product-by-day regional board with inline cell creation/editing, `+ New` floor entry, `.xlsx` matrix download/upload with conflict checks, and global floor-rule toggle: warn, require approval, or block) and **Commission Rules** (catalog-style table and drawer with inline syntax-highlighted CEL eligibility and amount code editors plus freight-treatment policy). |
| **Profiles**            | Centralized administrator register of workspace member profiles (`user_profiles`) carrying per-user Kingdee employee, department, biller, and customer ID bindings (members can review these IDs and maintain contact details under **Dashboard → Kingdee profile**).                                                                                                                                                                          |

## Automations & Connections

- **Multi-Ledger Kingdee KIS ERP Connection:** Administrators connect one or more Kingdee KIS
  accounting ledgers at runtime with automatic permission and mapping checks—without installing
  database triggers or altering ERP tables. Background pipelines continuously mirror masters,
  stock lots, open commitments, credit limits, deliveries, receipts, invoices, payments,
  receivables, payables, and purchase progress, while pushing confirmed sales orders, purchase
  orders, and audited sales-order amendments back to the ledger.
- **Automated Credit-Release Monitoring & Notifications:** Continuously monitors unaudited deliveries
  against ledger credit rules, alerts Commercial Managers, Finance, and order owners when a
  delivery is blocked, notifies Finance and Logistics once dual-party approval is granted,
  automatically supersedes approvals if a delivery is modified in the ERP before release, and
  alerts leadership immediately if an unapproved credit override occurs.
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
  tax filings stay inside the accounting ERP. Orders can be audited, voided and closed from here; an
  audited purchase order's lines and terms change only in Kingdee.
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

- [Documentation Index & Developer Quickstart](docs/README.md) — Ordered technical reading path,
  local setup commands, migration workflow, and seed structure.
- [Inner Mechanisms Diagrams](docs/0009-inner-mechanisms-diagrams.md) — Pure-ASCII architecture
  and mechanism diagrams covering topology, data ownership, order lifecycle, two-way Kingdee sync,
  polling reliability, pricing floors, credit releases, lot cost, PDF rendering,
  commissions, financial analysis, and access control.
- [Product Objective](docs/0000-objective.md) & [System Architecture](docs/0001-architecture.md)
- [Kingdee Integration Boundary](docs/0002-integration.md),
  [Kingdee Implementation Runbook](docs/0004-kingdee-implementation.md) &
  [Kingdee Order Lifecycle](docs/0005-kingdee-order-lifecycle.md)
- [Source Reference](docs/0003-source-reference.md),
  [Workspace Capabilities](docs/0006-workspace-capabilities.md) &
  [Print Layouts Guide](docs/0007-print-layouts.md)

## Set up and recover a ledger

Use Fuselage and its CLI 0.0.42 for this revision. Until that package is released and the workspace lockfile is updated, use the matching local overlay. Migrations 0011 and 0012 retain the document language and distinguish complete report shards.

Open each Kingdee instance and check reading, sales, purchasing and credit separately. Configured mappings do not establish that the remote account has permission. Check the ledger name and the feed's last successful observation. Resolve a flagged ledger independently of other connected ledgers.

If confirmation loses its reply, keep the original order and reconcile it before retrying. Do not enter a second order. An incomplete recent report falls back to history. Set printed language independently of pricing currency. See the [integration guide](docs/0002-integration.md) for recovery and setup.
