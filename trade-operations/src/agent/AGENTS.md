# Trade Operations source

## Model ownership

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
  credit_release_orders/
kingdee_directories/
logistics_carriers/
source_lot_costs/
source_purchase_orders/
source_stock_commitments/
orders/
  activities/
  order_amendments/
  order_files/
  order_groups/
  order_lines/
    order_line_purchase_links/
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

## Invariants

- Zero automations talk to Kingdee directly — all Kingdee reads/writes flow strictly through synced models (`kingdee_directories` for connection setup metadata, and `orders` `linked` / `kingdee_action` → `orders/+kingdee.sync.ts` for SO/PO submission, amendment, void, and close).
- `warnings` holds the single scheduled cron (`0 8 * * *`). Real-time order & per-record credit-release notices and `credit_release_orders` mirroring run in model `effect`s, or in `order_followups` where the writer lacks the grants, via `OrderNoticeService` and `CreditReleaseLinksService`.
- An order holds its own terms; there are no contract versions. Linking it to Kingdee (`linked: true`) happens once, syncing both ways with its Kingdee SO or PO (`orders` and `order_lines` `kingdee` syncs) with record history as its audit trail. Commission rules and pricing floors are read by the order's signing date (`ordered_on`), never copied onto it. Commission belongs to the salesperson on the invoice (`transactions.employee`), not the order's owner; only linked, non-void sales orders with issued invoices earn commission, on receipts whose `received_on` is no later than `lastDayToPay` (the invoice's due date, or 30 days after the invoice where the version says `thirty_days`); refunds always take their share back. Use Kingdee’s matching month (`settled_on`) and the exact invoice detail for each receipt or refund. Cap each line at its signed gross and exclude non-cash offsets. Never infer cash from an invoice total or a delivery. An account invoice without a linked order counts in invoice analysis only, never commission. A `commission_runs` row pays a month and is closed for good; `src/automation/+commission_run.automation.ts` works every closed month out again and pays the difference, so nothing has to record a correction, and goes through a draft again whenever an input changes. A new input to commission needs a trigger in its `on` list and a direct-import invariant under `src/service/commission/`.
- A linked order stays linked. Its terms and lines stay editable within Kingdee's rules until Kingdee voids or closes it; Kingdee refuses another party or currency once the order has deliveries or invoices ([order lifecycle](../../docs/0005-kingdee-order-lifecycle.md)). Never delete a line with goods shipped. A Commercial Manager reviews what Sales and Procurement write (`review` in `src/service/order_review/io.ts`), and so does a credit-release request (`credit_releases`, one open row per customer: let its deliveries through once, or raise the limit to fit; the sole path that mutates Kingdee credit). While a request is pending only the Kingdee syncs may write what it holds.
- Settlement methods and each party's primary contact are Kingdee's (`settlements`, `contacts` `kingdee` syncs); members add other contacts, Finance says which partners are related parties, `settlements.archived` and `warehouses.address_override` are the workspace's own, and Configurators and administrators keep each member's Kingdee IDs (`user_profiles`).
- An order mirrors Kingdee's SO or PO. A field of ours beside Kingdee's needs a contract that prints it or work that reads it; one that repeats another field, or that nobody fills, is not added.
- Source confirmations, transactions (`draft` unaudited documents + `issued`/`void`), payments, `account_entries`, `trade_lines`, stock facts and `credit_releases.source_status` are read-only to members (written only by sync).
- There is one delivery/invoice ledger and one payment ledger; do not create a parallel one.
- An order is never refused for stock. The projection (`src/service/projection/+service.ts`) keeps nothing and is worked out per product and per warehouse (`regionKeyOf`) from stock, open lines and `order_lines.reserved`: a surplus in one warehouse never covers a shortage in another, and an order with no warehouse has no stock. `group_code` keys price floors only. Reserved goods are only released by the order's owner, by rule (past their date, or at 08:00 without a delivery order), or transferred by exact zero-sum atomic Transfer (`give_reserved` / `evaluateTransferBalance`, same product and warehouse, strictly Commercial Manager / Admin via `canManageTransfer` — salespeople never transfer reserved stock, even between their own orders), while Reserve requires manager approval for Sales, fresh stock, and `Available >= 0`. Salespeople see warehouse `Reserved` + `Available` quantities during Create SO and may leave coordination notes in `orders.internal_memo` (never printed on contracts/quotations). `warnings` tells of it on changes, at zero-cron midnight rollover, and at 08:00 ([stock projection and reservation](../../docs/0008-stock-projection-and-reservation.md)).
- Money is a value and a currency together; never add or convert across currencies. Table matrix aggregations stay explicit via `selection_matrix_aggregation` using `@norbital-ai/ui` (`sum_money`, `sum_quantity_by_unit`) so currencies, units, prices, rates, and percentages are never summed implicitly.
