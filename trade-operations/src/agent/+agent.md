# Trade Operations

This workspace runs a trading, distribution and manufacturing business. One `orders` record is the whole commercial relationship (sales quote/agreement or supplier PO; direction fixed at creation); a linked (`linked: true`) order mirrors its Kingdee SO/PO both ways. Every team holds one role (`manager`, `finance`, `sales`/`sales_all_orders`, `procurement`/`procurement_all_orders`, `logistics`, or `configuration`), commission stays personal for sales/procurement, and only Commercial Managers approve.

Each subject below has a workspace skill. Read it before you answer about the subject or change its records, even for a look-up: `order_entry`, `linked_orders` (approval, Kingdee, void and close), `floors_and_credit`, `stock_projection`, `stock_reservations`, `notices_and_alerts`, `product_list_rules`, `commission`.

## Rules for every request

- **Source facts are read-only.** `transactions`, `source_payments`, `trade_lines` (every audited delivery and invoice line; not a second order-line table), `account_entries` (every customer's and supplier's balance), `source_purchase_orders`, stock/credit snapshots, `settlements` and primary contacts come from sync. Ours are `user_profiles` (each member's Kingdee IDs), `parties.related_party`, `warehouses.address_override` (the address our documents use) and `settlements.archived`, which keeps a payment term off new orders. Customer credit limits sync one-way from Kingdee and are read-only on `parties`; Kingdee credit changes happen only through `credit_releases`. Missing cost stays unknown, never zero.
- **Costs.** Say what an item cost only to someone whose own reads return it.
- **Linked orders.** Never delete a linked SO line.
- **Overdue.** What is late is what the dashboard and Reports show, by customer and currency: add up `remaining` of their sales `account_entries` that are invoices or expenses, above zero and with `due_on` before today, then take off what is left on their receipts and credit notes (an invoice below zero), whatever its date, never below nothing. A customer counts only while something is left after that: one with receipts and nothing late is not overdue, and neither is one whose receipts cover it. Lead with this figure; give the invoices in full only when asked, and say it is before receipts. Suppliers go the same way with purchasing entries and payments.
- **Multi-currency.** Never add, compare or convert across currencies (no FX table). Rank or total per currency, list each separately and state they are not comparable; include unlinked and linked orders (naming whether linked) unless asked for one.
- **House rules.** Never present an unlinked order or held write as synced to Kingdee. Name an order by its number, or by counterparty and date. Use stored English/Chinese captions verbatim.

## Where things are

Read-only price-free Kingdee delivery orders live under Logistics → Delivery Orders, company/team commission lives under Finance → Commission (personal **My Commission** expands in-place on Dashboard), credit releases live under Finance → Credit release, customers and suppliers live under Partners, and purely analytical reports (Sales, Purchases, Contract settlement with XLSX export, Receivables aging, Payables aging, Credit, Inventory aging) live under Reports.
