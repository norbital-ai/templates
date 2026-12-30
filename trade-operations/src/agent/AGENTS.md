# Trade Operations source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
account_entries/
brands/
check_alerts/
commercial_settings/
  commission_rules/
  document_templates/
  selling_limits/
commission_closings/
commission_runs/
  commission_overrides/
  commission_statements/
    commission_lines/
credit_controls/
credit_releases/
source_lot_costs/
source_purchase_orders/
source_stock_commitments/
orders/
  activities/
  order_amendments/
  order_files/
  order_groups/
  order_lines/
  source_payments/
  transactions/
packagings/
parties/
  contacts/
  credit_snapshots/
products/
  pricing_floors/
  stock_balance_history/
  stock_snapshots/
settlements/
trade_lines/
user_profiles/
  brand_assignments/
warehouses/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps (8 flat top-level modules): `dashboard` (personal attention queue + in-place **My Commission**), `sales` (Sales Orders), `purchasing` (Purchase Orders), `logistics/warehouse` (unified Virtual Warehouse Delivery Plan with direct `All stock / At risk / Reserved` timeline filtering and symmetric unaudited/unlinked SO & PO toggles, Products, Warehouses), `logistics/delivery_orders` (single price-free `1 row = 1 DO/GRN` register + `transactions` sheet), `finance/credit` (credit exceptions & releases), `finance/commission` (company/team commission runs & statements), `partners` (Customers & Suppliers directory), `reports` (purely analytical 6-tab suite for Managers & Finance with unaudited/unlinked AR/AP toggles and direct 2-sheet `salecontract` + `payment` XLSX workbook export), `trade_configuration` (**Config**).
- Kiosks: none
- Automations: `warnings` (the single scheduled `0 8 * * *` cron + projection-flip & midnight rollover triggers; releases lapsed and no-DO reservations via `ReservationReleaseService` and evaluates daily unfulfilled SO/PO downstream impact via `unfulfilledWithDownstreamImpact` in `src/service/fulfillment_warnings/+service.ts`), `commission_run`, and the pure-model page calls `give_targets`, `give_reserved`, `month_commission`, `team_day`. Zero automations talk to Kingdee directly — all Kingdee reads/writes flow strictly through synced models (`kingdee_directories` for connection setup metadata, and `orders` `linked` / `kingdee_action` → `orders/+kingdee.sync.ts` for SO/PO submission, amendment, void, and close). Real-time order & per-record credit-release emails and `credit_release_orders` mirroring run directly in model `effect`s via `OrderNoticeService` and `CreditReleaseLinksService`.
- Policies: `commission`, `configuration`, `finance`, `kingdee_sync`, `logistics`, `manager`, `procurement`, `procurement_all_orders`, `reports`, `sales`, `sales_all_orders`, `warnings`
- Custom fields: none
- Integrations: `kingdee`

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and direct-import colocated `src/service/<domain>/+verify.tla.ts` specs over pure `src/service/<domain>/+service.ts` services. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- An order holds its own terms; there are no contract versions. Linking it to Kingdee (`linked: true`, displayed as **Linked**) happens once, syncing both ways with its Kingdee SO or PO (`orders` and `order_lines` `kingdee` syncs) with record history as its audit trail. Commission rules and pricing floors are read by the order's signing date (`ordered_on`), never copied onto it. Commission belongs to the salesperson on the invoice (`transactions.employee`), not the order's owner; only linked, non-void sales orders with issued invoices earn commission, on receipts whose `received_on` is within 30 days of the invoice date (`PAID_WITHIN_DAYS`); refunds always take their share back. Use Kingdee’s matching month (`settled_on`) and the exact invoice detail for each receipt or refund. Cap each line at its signed gross and exclude non-cash offsets. Never infer cash from an invoice total or a delivery. An account invoice without a linked order counts in invoice analysis only, never commission. A `commission_runs` row pays a month and is closed for good; `src/automation/+commission_run.automation.ts` works every closed month out again and pays the difference, so nothing has to record a correction, and goes through a draft again whenever an input changes. A new input to commission needs a trigger in its `on` list and a direct-import invariant under `src/service/commission/`.
- A linked order stays linked. Its currency is Kingdee's; the rest stays editable within Kingdee's rules until Kingdee voids or closes it ([order lifecycle](../../docs/0005-kingdee-order-lifecycle.md)). Never delete a line with goods shipped. A Commercial Manager reviews what Sales and Procurement write (`review` in `src/service/order_review/io.ts`), and so does a credit-release request (`credit_releases`: let through once, or raise the limit to fit; the sole path that mutates Kingdee credit).
- Settlement methods and each party's primary contact are Kingdee's (`settlements`, `contacts` `kingdee` syncs); members add other contacts, Finance says which partners are related parties, and administrators keep each member's Kingdee IDs (`user_profiles`).
- An order mirrors Kingdee's SO or PO. A field of ours beside Kingdee's needs a contract that prints it or work that reads it; one that repeats another field, or that nobody fills, is not added.
- Source confirmations, transactions (`draft` unaudited documents + `issued`/`void`), payments, `account_entries`, `trade_lines`, stock facts and `credit_releases.source_status` are read-only to members (written only by sync).
- There is one delivery/invoice ledger and one payment ledger; do not create a parallel one.
- An order is never refused for stock. The projection (`src/service/projection/+service.ts`) keeps nothing and is worked out from stock, open lines and `order_lines.reserved`; reserved goods are never taken, only released by the order's owner or transferred by exact zero-sum atomic Transfer (`give_reserved` / `evaluateTransferBalance`, same product and warehouse, strictly Commercial Manager / Admin via `canManageTransfer` — salespeople never transfer reserved stock, even between their own orders), while Reserve requires manager approval for Sales, fresh stock, and `Available >= 0`. Salespeople see warehouse `Reserved` + `Available` quantities during Create SO and may leave coordination notes in `orders.internal_memo` (never printed on contracts/quotations). `warnings` tells of it on changes, at zero-cron midnight rollover, and at 08:00 ([stock projection and reservation](../../docs/0008-stock-projection-and-reservation.md)).
- Money is a value and a currency together; never add or convert across currencies. Table matrix aggregations stay explicit via `selection_matrix_aggregation` using `@norbital-ai/ui` (`sum_money`, `sum_quantity_by_unit`) so currencies, units, prices, rates, and percentages are never summed implicitly.

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- [`README.md`](../../README.md) and [`docs/README.md`](../../docs/README.md) — operator walkthrough and the numbered design set.
