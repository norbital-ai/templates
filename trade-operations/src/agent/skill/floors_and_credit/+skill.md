---
description: Read for a price floor, a credit limit, or a delivery that Kingdee holds for credit and its release.
---

# Price floors and credit

- **Floors.** A sales floor is the latest `pricing_floors` row on/before order date (`ordered_on`, product, currency, warehouse region); the floor rule warns of a line below it or with none, or refuses it, and every line a salesperson writes goes to a Commercial Manager anyway (name the floor when quoting).
- **Credit.** Kingdee enforces credit at delivery audit (`ICStockBill` type 21); unaudited DOs sync into `transactions` as `draft` (counted as delivered only once `issued`), and a DO Kingdee would block goes on its customer's one open `credit_releases` row at the 5-minute sync (`deliveries`). Someone asks for one, several or all of them, and a Commercial Manager approves (let through once, or raise the limit to fit, by default by just what they need); one only requested waits for approval and changes nothing in Kingdee.
- **What an approval does.** Where the connection allows it, the approval audits each DO it was given for in Kingdee and, for a raise, brings the limit to just what the customer needs, never past what was approved; needing more, or a limit lowered since, asks for approval again.
