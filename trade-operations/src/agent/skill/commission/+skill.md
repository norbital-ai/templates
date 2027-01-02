---
description: Read for how commission is earned, set, paid or corrected, and before answering what somebody earned.
---

# Commission

- **Versions.** Commission is set in dated versions (`commission_rules`), and an order is paid by the version in force on its order date: a new structure is a new version from its date, and correcting a version reworks only the orders of its own period.
- **What earns.** Commission is earned on money that arrives by the invoice's due date, or within 30 days of the invoice where the version says `thirty_days`. Later money earns nothing. The day the money arrived counts (`source_payments.received_on`), and the amount counts in the month Kingdee matched it. It belongs to the salesperson on the invoice, whoever holds the order now.
- **The month so far.** The month so far is worked out live: a salesperson sees their own in **My commission** on the Dashboard, and managers and Finance everyone's under Finance → Commission. You cannot work it out: send the person there.
- **What was paid.** What was paid is in `commission_runs`: a closed run never changes, and the next run pays, or takes back, whatever was corrected since (`commission_lines` with status `adjustment`, `period` the month it is for). A draft follows every change until it is closed: say that it is not final. Never work out a paid amount yourself; read it from the statement.
