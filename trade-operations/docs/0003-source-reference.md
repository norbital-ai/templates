# Source reference

An inventory of this template's source, not a declaration that a deployed tenant runs these bytes.

## Applications and pages

| Source application                                              | Title               | Pages                                                                                                 | Purpose                                                                                                                                                              |
| --------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [operations/analysis](../src/app/operations/analysis/+app.ts)   | Analysis            | reports: Analysis                                                                                     | Sales, purchase listing, AR/AP aging, credit, inventory aging, and commission reports.                                                                               |
| [operations/dashboard](../src/app/operations/dashboard/+app.ts) | Dashboard           | dashboard: Dashboard                                                                                  | Attention queue across orders, every failed Kingdee sync and pending audit, approvals, receivables, and credit releases, plus each member's own **Kingdee profile**. |
| [operations/partners](../src/app/operations/partners/+app.ts)   | Partners            | `parties` (Partners), `credit` (Credit release)                                                       | Customers, suppliers, extra profile fields, each customer's credit releases and snapshots, credit-limit targets, and credit-release approvals.                       |
| [operations/trade](../src/app/operations/trade/+app.ts)         | Orders              | orders: Orders                                                                                        | Commercial work within each order, with single/bulk **Link to Kingdee** and unified local + Kingdee status / failed-sync badges.                                     |
| [operations/warehouse](../src/app/operations/warehouse/+app.ts) | Warehouse           | stock: Warehouse                                                                                      | Products, lots and stock.                                                                                                                                            |
| [trade_configuration](../src/app/trade_configuration/+app.ts)   | Trade configuration | `templates` (Documents), `pricing_floors` (Pricing), `commission` (Commission), `profiles` (Profiles) | Document layouts per language; dated price book and floor rule; CEL commission rules; workspace user Kingdee ID bindings.                                            |

## Models and exposed operations

Outputs fix field visibility. Policies select outputs and scope rows; write columns and checks constrain mutations. Each row links to its owning declaration.

| Model                                                                                    | Read outputs        | Writes                  | Syncs                    |
| ---------------------------------------------------------------------------------------- | ------------------- | ----------------------- | ------------------------ |
| [activities](../src/data/model/orders/activities/+model.ts)                              | default             | create, update          | none                     |
| [check_alerts](../src/data/model/check_alerts/+model.ts)                                 | default             | create, update, delete  | none                     |
| [commercial_settings](../src/data/model/commercial_settings/+model.ts)                   | default, logistics  | update                  | none                     |
| [commission_rules](../src/data/model/commercial_settings/commission_rules/+model.ts)     | default             | create, update          | sheet                    |
| [commission_statements](../src/data/model/commission_statements/+model.ts)               | default             | none (kept as a record) | none                     |
| [contacts](../src/data/model/parties/contacts/+model.ts)                                 | default             | create, update, delete  | kingdee                  |
| [credit_releases](../src/data/model/credit_releases/+model.ts)                           | default, logistics  | create, update          | kingdee, kingdee_restore |
| [credit_snapshots](../src/data/model/parties/credit_snapshots/+model.ts)                 | default             | create, update          | kingdee                  |
| [document_templates](../src/data/model/commercial_settings/document_templates/+model.ts) | default             | create, update          | none                     |
| [order_files](../src/data/model/orders/order_files/+model.ts)                            | default             | create                  | none                     |
| [order_lines](../src/data/model/orders/order_lines/+model.ts)                            | default, logistics  | create, update, delete  | kingdee                  |
| [orders](../src/data/model/orders/+model.ts)                                             | default, logistics  | create, update, delete  | lines, sheet, kingdee    |
| [packagings](../src/data/model/packagings/+model.ts)                                     | default             | create, update          | kingdee                  |
| [parties](../src/data/model/parties/+model.ts)                                           | default             | create, update          | kingdee, sheet           |
| [pricing_floors](../src/data/model/products/pricing_floors/+model.ts)                    | default             | create, update          | price_book               |
| [products](../src/data/model/products/+model.ts)                                         | default, logistics  | create, update          | kingdee                  |
| [settlements](../src/data/model/settlements/+model.ts)                                   | default             | create, update          | kingdee                  |
| [source_lot_costs](../src/data/model/source_lot_costs/+model.ts)                         | default             | create, update          | kingdee                  |
| [source_payables](../src/data/model/source_payables/+model.ts)                           | default             | create, update          | kingdee                  |
| [source_payments](../src/data/model/orders/source_payments/+model.ts)                    | default             | create, update          | kingdee                  |
| [source_purchase_lines](../src/data/model/source_purchase_lines/+model.ts)               | default             | create, update          | receipts, invoices       |
| [source_purchase_orders](../src/data/model/source_purchase_orders/+model.ts)             | default             | create, update          | kingdee                  |
| [source_receivables](../src/data/model/source_receivables/+model.ts)                     | default             | create, update          | kingdee                  |
| [source_sales_lines](../src/data/model/orders/source_sales_lines/+model.ts)              | default, commercial | create, update          | kingdee, invoice_only    |
| [source_stock_commitments](../src/data/model/source_stock_commitments/+model.ts)         | default             | create, update          | kingdee                  |
| [stock_balance_history](../src/data/model/products/stock_balance_history/+model.ts)      | default             | create, update          | days                     |
| [stock_snapshots](../src/data/model/products/stock_snapshots/+model.ts)                  | default, logistics  | create, update, delete  | kingdee                  |
| [transactions](../src/data/model/orders/transactions/+model.ts)                          | default, logistics  | create, update          | kingdee                  |
| [user_profiles](../src/data/model/user_profiles/+model.ts)                               | default             | create, update, delete  | none                     |
| [warehouses](../src/data/model/warehouses/+model.ts)                                     | default             | create, update          | kingdee, sheet           |

Import is available on a model with an `import_key` constraint; it matches by that key and names its conflict rule (`on_conflict`). Writes listed on a source mirror are the sync’s path (`kingdee_sync`), not a member permission: policies grant members read-only access, except a party's local profile fields (`related_party`, `tax_id`, `bank_name`, `bank_account`, `profile_notes`), dual-approved credit targets (`credit_limit_target`, `credit_days_target`), and its contacts other than its primary one.

## Automations

All named runs use the reserved system identity and the listed policies. A manual-start grant controls who may start a run; cron/webhook/schedules use their declared trigger path. Model effects run as their writer and are separate from these named automations.

| Automation                                                                    | Trigger                                                                                     | Policies                   | Purpose                                                                                                                                                                                             |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [source_health](../src/automation/+source_health.automation.ts)               | [{"model":"sys_integration","verbs":["update"]}]                                            | source_health              | Notifies workspace administrators when an accounting ledger's reads succeed but need attention.                                                                                                     |
| [stock_checks](../src/automation/+stock_checks.automation.ts)                 | 08:00 daily; `stock_snapshots`, `order_groups`, `order_lines`, `orders` writes (10 s batch) | reports, daily_checks      | Tells the people concerned about short deliveries, missing reserved goods, deliveries due, what was not fulfilled by its date, rows to fix and old lots; lets go of reservations whose date passed. |
| [receivable_checks](../src/automation/+receivable_checks.automation.ts)       | 08:00 daily                                                                                 | manager, daily_checks      | Tells order owners and finance which unpaid invoices have passed a late-payment limit.                                                                                                              |
| [kingdee_stock_locks](../src/automation/+kingdee_stock_locks.automation.ts)   | 00:10 daily; `order_lines`, `order_groups`, `orders`, `stock_snapshots` writes (10 s batch) | kingdee_sync, daily_checks | Keeps Kingdee's own stock locks equal to the reservations.                                                                                                                                          |
| [kingdee_order_status](../src/automation/+kingdee_order_status.automation.ts) | `mode: 'call'` (page RPC)                                                                   | kingdee_sync               | Audits, voids or closes an order in Kingdee for a Commercial Manager, Finance or an administrator, and mirrors the updated `kingdee` state.                                                         |

## Integrations and source roles

- Integration definitions: `kingdee`.
- Named connections: none; each Kingdee ledger is a `sys_integration` row an administrator adds at run time.
- Source policies: `configuration`, `daily_checks`, `finance`, `kingdee_sync`, `logistics`, `manager`, `procurement`, `sales`, `source_health`.
- Custom datatypes: none.

Pairing and credentials belong to the host's Connections surface; defining a connection does not mean it is paired.

## Screenshots

![Workspace](screenshots/workspace-overview.webp)

![Application](screenshots/application.webp)

Next: [Kingdee implementation](0004-kingdee-implementation.md)
