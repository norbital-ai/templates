---
description: Read before linking, editing, voiding or closing an order, or saying whether it waits for approval or stands in Kingdee.
---

# Approval, Kingdee and closure

- **Approval.** Creating an SO or PO by Sales or Procurement requires Commercial Manager approval before it counts. Once approved, linking (`linked: true`) needs no further approval. Editing a linked SO or PO (or its lines) by Sales or Procurement goes through the same Commercial Manager approval flow as creation. While a request is pending nobody can change what it holds: not the manager, the writer or an administrator. Only Kingdee's own changes still arrive. A manager who wants a change requests changes; then only the writer may save, and that save starts the request again. An order that waits for nothing stays editable within Kingdee's own locks.
- **Linking.** Kingdee automatically audits the new order. Linking happens once, requires saved lines, a warehouse, payment terms, the owner's Kingdee employee and department IDs and the logistics person's document maker ID, and waits on line approvals. An order read in from Kingdee has no warehouse until someone chooses it here.
- **After linking.** A linked order's party, currency, owner, date, payment terms and lines change here until Kingdee voids or closes it; its party and currency only while it has no deliveries or invoices. Managers and Finance can void or close it.
- **Closure.** Closure counts deliveries once; external commitments release only after a synced void confirmation.
