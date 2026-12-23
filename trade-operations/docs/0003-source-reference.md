# Source reference

Every app, model, sync, automation and policy, with its file. [Architecture](0001-architecture.md) explains how they work
together.

## Applications and pages

| Source application                                              | Title               | Pages                                                                                                                                                                                            | Purpose                                                                                                                                                                     |
| --------------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [analysis](../src/app/analysis/+app.ts)                         | Analysis            | `reports`                                                                                                                                                                                        | Managers only: sales, purchases, receivables, payables, credit and inventory aging.                                                                                         |
| [commission](../src/app/commission/+app.ts)                     | Commission          | `statements`                                                                                                                                                                                     | Each salesperson's own commission; everyone's, the runs and the exceptions for managers and Finance.                                                                        |
| [operations/dashboard](../src/app/operations/dashboard/+app.ts) | Dashboard           | dashboard: Dashboard                                                                                                                                                                             | Attention queue across orders, every failed Kingdee sync and pending audit, approvals, receivables, and credit releases, plus each member's own **Kingdee profile**.        |
| [operations/partners](../src/app/operations/partners/+app.ts)   | Partners            | `parties` (Partners), `credit` (Credit release)                                                                                                                                                  | Customers, suppliers, extra profile fields, credit positions, and credit-release approvals.                                                                                 |
| [operations/trade](../src/app/operations/trade/+app.ts)         | Orders              | orders: Orders                                                                                                                                                                                   | Commercial work within each order, with single/bulk **Link to Kingdee**, unified local + Kingdee status / failed-sync badges, and the Delivery plan.                        |
| [operations/warehouse](../src/app/operations/warehouse/+app.ts) | Warehouse           | `stock`                                                                                                                                                                                          | Products, stock (what can be reserved, and each product's sheet) and warehouses.                                                                                            |
| [trade_configuration](../src/app/trade_configuration/+app.ts)   | Trade configuration | `templates` (Documents), `pricing_floors` (Pricing), `selling_limits` (Selling limits), `commission` (Commission), `logistics` (Brand logistics), `profiles` (Profiles), `reminders` (Reminders) | Document layouts per language; price book and floor rule; each team's daily selling limit; commission rules; who handles each brand; members' Kingdee IDs; reminder limits. |

## Models and exposed operations

Outputs fix field visibility. Policies select outputs and scope rows; write columns and checks constrain mutations. Each row links to its owning declaration.

| Model                                                                                                  | Read outputs                 | Writes                 | Syncs                 |
| ------------------------------------------------------------------------------------------------------ | ---------------------------- | ---------------------- | --------------------- |
| [account_entries](../src/data/model/account_entries/+model.ts)                                         | default                      | create, update, delete | kingdee               |
| [activities](../src/data/model/orders/activities/+model.ts)                                            | default                      | create, update         | none                  |
| [brand_logistics](../src/data/model/brand_logistics/+model.ts)                                         | default                      | create, update, delete | none                  |
| [check_alerts](../src/data/model/check_alerts/+model.ts)                                               | default                      | create, update, delete | none                  |
| [commercial_settings](../src/data/model/commercial_settings/+model.ts)                                 | default, logistics           | update                 | none                  |
| [commission_rules](../src/data/model/commercial_settings/commission_rules/+model.ts)                   | default                      | create, update         | sheet                 |
| [commission_runs](../src/data/model/commission_runs/+model.ts)                                         | default                      | create, update, delete | none                  |
| [commission_statements](../src/data/model/commission_runs/commission_statements/+model.ts)             | default                      | with its run           | none                  |
| [commission_lines](../src/data/model/commission_runs/commission_statements/commission_lines/+model.ts) | default                      | with its run           | none                  |
| [commission_overrides](../src/data/model/commission_runs/commission_overrides/+model.ts)               | default                      | create, update, delete | none                  |
| [commission_closings](../src/data/model/commission_closings/+model.ts)                                 | default                      | with its run's closing | none                  |
| [contacts](../src/data/model/parties/contacts/+model.ts)                                               | default                      | create, update, delete | kingdee               |
| [credit_controls](../src/data/model/credit_controls/+model.ts)                                         | default                      | create, update         | kingdee               |
| [credit_releases](../src/data/model/credit_releases/+model.ts)                                         | default, logistics           | create, update         | kingdee               |
| [credit_snapshots](../src/data/model/parties/credit_snapshots/+model.ts)                               | default                      | create, update         | kingdee               |
| [document_templates](../src/data/model/commercial_settings/document_templates/+model.ts)               | default                      | create, update         | none                  |
| [order_amendments](../src/data/model/orders/order_amendments/+model.ts)                                | default, logistics           | create, update         | kingdee               |
| [order_files](../src/data/model/orders/order_files/+model.ts)                                          | default                      | create                 | none                  |
| [order_groups](../src/data/model/orders/order_groups/+model.ts)                                        | default, logistics, schedule | create, update, delete | kingdee               |
| [order_lines](../src/data/model/orders/order_lines/+model.ts)                                          | default, logistics, schedule | create, update, delete | kingdee               |
| [order_changes](../src/data/model/order_changes/+model.ts)                                             | default                      | create, delete         | none                  |
| [orders](../src/data/model/orders/+model.ts)                                                           | default, logistics           | create, update, delete | lines, sheet, kingdee |
| [packagings](../src/data/model/packagings/+model.ts)                                                   | default                      | create, update         | kingdee               |
| [parties](../src/data/model/parties/+model.ts)                                                         | default, logistics           | create, update         | kingdee, sheet        |
| [pricing_floors](../src/data/model/products/pricing_floors/+model.ts)                                  | default                      | create, update         | price_book            |
| [products](../src/data/model/products/+model.ts)                                                       | default, logistics           | create, update         | kingdee               |
| [settlements](../src/data/model/settlements/+model.ts)                                                 | default                      | create, update         | kingdee               |
| [selling_limits](../src/data/model/commercial_settings/selling_limits/+model.ts)                       | default                      | create, update, delete | none                  |
| [source_lot_costs](../src/data/model/source_lot_costs/+model.ts)                                       | default                      | create, update         | kingdee               |
| [source_payments](../src/data/model/orders/source_payments/+model.ts)                                  | default                      | create, update         | kingdee               |
| [source_purchase_orders](../src/data/model/source_purchase_orders/+model.ts)                           | default                      | create, update         | kingdee               |
| [source_stock_commitments](../src/data/model/source_stock_commitments/+model.ts)                       | default                      | create, update         | kingdee               |
| [stock_balance_history](../src/data/model/products/stock_balance_history/+model.ts)                    | default                      | create, update         | days                  |
| [stock_snapshots](../src/data/model/products/stock_snapshots/+model.ts)                                | default, logistics           | create, update, delete | kingdee               |
| [trade_lines](../src/data/model/trade_lines/+model.ts)                                                 | default, commercial          | create, update, delete | kingdee               |
| [transactions](../src/data/model/orders/transactions/+model.ts)                                        | default, logistics           | create, update         | kingdee               |
| [user_profiles](../src/data/model/user_profiles/+model.ts)                                             | default                      | create, update, delete | none                  |
| [warehouses](../src/data/model/warehouses/+model.ts)                                                   | default                      | create, update         | kingdee, sheet        |

Import is available on a model with an `import_key` constraint; it matches by that key and names its conflict rule (`on_conflict`). Writes listed on a source mirror are the sync’s path (`kingdee_sync`), not a member permission: policies grant members read-only access, except whether a party is a related one (`related_party`, Finance's), and its contacts other than its primary one.

## Automations

All named runs use the reserved system identity and the listed policies. A manual-start grant controls who may start a run; cron/webhook/schedules use their declared trigger path. Model effects run as their writer and are separate from these named automations.

| Automation                                                                    | Trigger                                                                                     | Policies            | Purpose                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [warnings](../src/automation/+warnings.automation.ts)                         | 08:00 daily; `stock_snapshots`, `order_groups`, `order_lines`, `orders` writes (10 s batch) | reports, warnings   | The alerts. On a change, the orders that can no longer be fulfilled, or can again, and missing reserved goods; every morning, orders due soon without goods or a delivery order, what was not fulfilled by its date, rows to fix, unpaid invoices and old lots; clears reservations whose date passed; tells administrators what a ledger's reads ask for. |
| [note_order_changes](../src/automation/+note_order_changes.automation.ts)     | scheduled by a save of an order, a batch, a line or a credit release                        | order_notices       | Puts what the save did on the list of what has not been told.                                                                                                                                                                                                                                                                                              |
| [order_notices](../src/automation/+order_notices.automation.ts)               | `order_changes` created (30 s batch)                                                        | order_notices       | Takes the changes off the list, which tells the salesperson, managers and Logistics of them.                                                                                                                                                                                                                                                               |
| [month_commission](../src/automation/+month_commission.automation.ts)         | `mode: 'call'` (page RPC)                                                                   | reports, commission | A month's commission as it stands: the caller's own, or everyone's for managers, Finance and administrators.                                                                                                                                                                                                                                               |
| [kingdee_order_status](../src/automation/+kingdee_order_status.automation.ts) | `mode: 'call'` (page RPC)                                                                   | kingdee_sync        | Audits, voids or closes an order in Kingdee for a Commercial Manager, Finance or an administrator, and mirrors the updated `kingdee` state.                                                                                                                                                                                                                |
| [ask_for_goods](../src/automation/+ask_for_goods.automation.ts)               | `mode: 'call'` (page RPC)                                                                   | kingdee_sync        | Asks the salesperson who reserved goods to give some to another order.                                                                                                                                                                                                                                                                                     |
| [team_day](../src/automation/+team_day.automation.ts)                         | `mode: 'call'` (page RPC)                                                                   | reports             | Tells the order form how much a salesperson's team has sold on a day, for its selling limit.                                                                                                                                                                                                                                                               |
| [kingdee_choices](../src/automation/+kingdee_choices.automation.ts)           | `mode: 'call'` (page RPC)                                                                   | kingdee_sync        | Lists the users, employees, currencies and terms a connection's settings are picked from.                                                                                                                                                                                                                                                                  |

## Integrations and source roles

- Integration definitions: `kingdee`.
- Named connections: none; each Kingdee ledger is a `sys_integration` row an administrator adds at run time.
- Source policies: `all_orders`, `commission`, `configuration`, `finance`, `kingdee_sync`, `logistics`, `manager`, `order_notices`, `procurement`, `reports`, `sales`, `warnings`.
- Custom datatypes: none.

Pairing and credentials belong to the host's Connections surface; defining a connection does not mean it is paired.

## Screenshots

![Workspace](screenshots/workspace-overview.webp)

![Application](screenshots/application.webp)

Next: [Kingdee implementation](0004-kingdee-implementation.md)
