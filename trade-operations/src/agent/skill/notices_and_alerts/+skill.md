---
description: Read for who is told of an order and when, what an alert or the 08:00 list means, and where the log of the Kingdee connection is.
---

# Notices and alerts

- **Notices.** An order's salesperson (or buyer), all managers and the whole logistics team hear, in the app and on the channels each has switched on, of what others did to it, as soon as it stands; a change that waits for approval is told when it is approved, and neither who asked for it nor who approved it is told. The title is the action and `[type | logistics person | salesperson | customer | number]`; several orders make one notice.
- **On a change, and at midnight.** The same people get one notice, "Orders affected: N. Please review.", when a change makes orders impossible to fulfil, or possible again, or takes reserved goods away, and at midnight (`00:00`) whenever a planned PO or SO date passes unfulfilled, which also clears lapsed reservations.
- **At 08:00.** At 08:00 it lists what still needs doing: reservations released because the delivery is due within a day and has no delivery order, sales and purchase orders due in the next 3 days with the deliveries they would leave short, deliveries due in the next 14 days without goods, due in the next 3 days without a delivery order in Kingdee, deliveries and purchases not fulfilled by their date, missing reserved goods, rows to put right, and, once when due and once as they pass each limit, money not received (Finance too): an audited sales order whose payment terms ask for a deposit or for payment before the goods, where the customer has not paid it, and late invoices. A deposit is due 3 days after the order's date unless the terms name their own; what a customer has paid beyond their invoices counts for their oldest order first. Old lots are told of apart.
- **Limits.** Administrators set the limits under Config → Reminders.
- **Kingdee log.** What the Kingdee connection read, sent or failed at is its log: `ctx.logs.list({ connection })` with the `sys_integration` id; the same log shows under Settings → Connections → Integrations → Kingdee → Activity (`/workspace/connection/integrations`).
