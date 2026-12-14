# Trade Operations source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
commercial_settings/
  commission_rules/
  document_templates/
commission_statements/
  commission_payouts/
credit_releases/
source_lot_costs/
source_payables/
source_purchase_lines/
source_purchase_orders/
source_receivables/
source_stock_commitments/
orders/
  activities/
  order_files/
  order_lines/
  source_payments/
  source_sales_lines/
  transactions/
packagings/
parties/
  contacts/
  credit_snapshots/
products/
  pricing_floors/
  stock_snapshots/
settlements/
user_profiles/
warehouses/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps: `operations/analysis`, `operations/dashboard`, `operations/partners`, `operations/trade`, `operations/warehouse`, `trade_configuration`
- Kiosks: none
- Automations: `kingdee_order_status`, `source_health`
- Policies: `configuration`, `finance`, `kingdee_sync`, `logistics`, `manager`, `procurement`, `sales`, `source_health`
- Custom fields: none
- Integrations: `kingdee`

## Gates

`fuselage check` proves discovery, schema history, rules and types. `fuselage test` runs the workspace tests. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- An order holds its own terms; there are no contract versions. Linking it to Kingdee (`status: confirmed`, displayed as **Linked**) happens once — stamping its signing-date (`ordered_on`) commission rule and syncing both ways with its Kingdee SO or PO (`orders` and `order_lines` `kingdee` syncs) with record history as its audit trail. Pricing floors are referenced live by the order's signing date (`ordered_on`); estimates use the order month. Only linked, non-void sales orders with issued invoices earn commission. Use Kingdee’s cash allocation month and the exact invoice detail for each receipt or refund. Cap each line at its signed gross and exclude non-cash offsets. Never infer cash from an invoice total or a delivery. An account invoice without a linked order counts in invoice analysis only, never commission. Check actual cost separately before approving. Draft estimates never enter a statement. Acknowledged `commission_statements` are immutable. A separate payment records one `commission_payouts` row for every SO in the current approved statement, atomically. Paid receipt allocations stay with the original beneficiary across reassignment. New receipts can earn only the remaining share of each invoice detail.
- A synced order never returns to draft. Its currency is Kingdee's, and its party, owner, date and payment terms are Kingdee's once it audits the order; the rest stays editable within Kingdee's rules ([order lifecycle](../../docs/0005-kingdee-order-lifecycle.md)). Submit each SO or PO for manager review first. Approval leaves it unlinked. Only an explicit link sends it to Kingdee for automatic audit. Never delete linked SO lines. Separate reviews cover the floor rule's `approve` mode, sales draft deletes, credit-release requests (`credit_releases`: `commercial_managers` → `finance`), and customer credit-limit target changes (`parties.credit_limit_target` / `credit_days_target`, dual-approved between Commercial Managers and Finance).
- Settlement methods and each party's primary contact are Kingdee's (`settlements`, `contacts` `kingdee` syncs); members add other contacts, manage partner profile metadata (`tax_id`, `bank_name`, `bank_account`, `profile_notes`), and maintain their own `user_profiles` Kingdee IDs.
- Source confirmations, transactions (`draft` unaudited DOs + `issued`/`void`, with deterministic `credit_check`), payments, receivables/payables snapshots, stock facts and `credit_releases.source_status` are read-only to members (written only by sync).
- There is one delivery/invoice ledger and one payment ledger; do not create a parallel one.
- Money is a value and a currency together; never add or convert across currencies. Table matrix aggregations stay explicit via `selection_matrix_aggregation` using `@norbital-ai/ui` (`sum_money`, `sum_quantity_by_unit`) so currencies, units, prices, rates, and percentages are never summed implicitly.

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- [`README.md`](../../README.md) and [`docs/README.md`](../../docs/README.md) — operator walkthrough and the numbered design set.
