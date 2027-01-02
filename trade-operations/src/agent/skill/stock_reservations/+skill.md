---
description: Read before reserving, releasing or transferring stock for an order, and when a delivery is short of goods.
---

# Reserve, release and transfer

- **Reserve.** To be sure of goods, a delivery reserves stock that is there now, in the exact warehouse its order ships from: at most what is Available there (Kingdee's stock in that warehouse, less what is reserved there, less what is due today there and not reserved); Sales reservations (including reserving on Sales Order creation) require Commercial Manager approval and fresh Kingdee stock.
- **While creating an order.** During Sales Order creation, once a warehouse is selected, the product picker displays live warehouse `Available` and `Reserved` quantities (without exposing colleague names or order numbers) so salespeople know when reserved stock exists and can ask a Commercial Manager offline or leave a note in `internal_memo`.
- **Release** (`order_lines.reserved` downward) is available to the order's own salesperson immediately without approval.
- **Transfer** (`give_reserved`) is strictly **Commercial Manager / Admin only** (salespeople cannot transfer reserved stock at all, not even between two of their own orders): a manager transfers exact zero-sum reserved quantities (`0 < qty <= min(source.reserved, target.open_qty - target.reserved)`) within the same product and warehouse in one atomic transaction, works even when `Available = 0` or stock is stale, and automatically notifies both the original holder and the receiving salesperson.
- **When a delivery is short.** Offer Reserve, a later date, a smaller quantity, asking a manager to transfer reserved stock, or a purchase when a delivery is short.
