# Objective

Trade Operations is a public Fuselage starter for a trading, distribution or manufacturing business. Its job is
to keep one commercial agreement, from quotation to fulfilment, without splitting the same deal across
separate quote, sales-order and contract systems.

The workspace is deliberately **order-centred**:

```text
customer need
   -> quotation / draft agreement
   -> sync to Kingdee
   -> Kingdee order
   -> deliveries, invoices and payments
   -> commission and analysis
```

A supplier purchase order uses the same agreement model with `direction = purchasing` and syncs both ways
with its Kingdee PO, as a sales order does with its SO.

## Who it serves

| Team                | What they own                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| Sales               | Customer quotations, agreements, activities, own financial facts                                   |
| Procurement         | Supplier purchase orders and their changes                                                         |
| Commercial Managers | Approval of orders, edits, draft deletions and credit releases; order audit, void and close        |
| Credit Risk Control | First approval of a credit release; credit and aging notes                                         |
| Finance             | Payments, invoices and reports; order audit, void and close                                        |
| Logistics           | Operational quantities, delivery evidence and credit-release status, with commercial values masked |
| Configurators       | Pricing floors, commission rules, document layouts and commercial settings                         |

## What the product must do

1. **One agreement per deal.** A quote, a confirmed sales contract and a supplier purchase order are states of
   one order record. The order holds its terms; native history keeps every earlier value.
2. **Sync once, then stay in step.** Syncing an order to Kingdee happens once. A synced order never returns to draft; what can still change here
   [follows to its Kingdee order](0005-kingdee-order-lifecycle.md), and a change there comes back. A Commercial Manager
   approves what Sales and Procurement write; linking an approved order needs no second approval.
3. **Use the ERP as evidence, not as the workflow.** Kingdee supplies observed
   deliveries, receipts, invoices, payments, stock and AR facts, read-only here. Staff work in Trade
   Operations; the source system remains the authority for what it issued and for credit enforcement.
4. **Price with a dated floor book.** Pricing floors are per product, warehouse region, currency and effective
   day. The floor rule warns about a sales line below its floor or with none,
   or refuses it.
5. **Commission is a closed system.** It is worked out from the records alone: invoices, receipts, the salesperson on
   each invoice, and the rule and floor of the order's date. The same records always give the same commission. A month is
   paid by a run that a manager closes; whatever changes later, the next run pays or takes back the difference.
6. **Generate the document from the order.** The order's terms in its document case's newest published layout
   (quotation, sales contract or purchase contract) and language produce the PDF. The signed copy the customer
   returns, filed on the order, is the evidence of what was signed. Preview and download use the same generated
   file.
7. **Never invent source facts.** A missing cost, credit limit, stock quantity, delivery or payment remains
   missing. It is not zero, and it is not replaced by a local guess.
8. **Keep money and currency together.** Values are never added or compared across currencies. The one
   conversion is a foreign-currency sale's margin, at the exchange rate Kingdee recorded on its order.

## Scope

In scope:

- customer and supplier masters, contacts, credit evidence and credit-release approvals/audit trail;
- quotations, sales agreements and supplier purchase orders;
- native approval, archive and history;
- price floors and commission rules;
- document layouts per case and language, previews and PDFs;
- Kingdee SQL Server read mirrors and the verified sales- and purchase-order write path;
- the stock projection of every delivery, and reservations;
- stock and its age, AR/AP aging, sales, purchases and commission reports;
- English and Chinese workspace copy.

Out of scope for the starter:

- replacing Kingdee accounting, credit enforcement or statutory invoicing;
- a second payment, delivery, invoice or stock ledger;
- automatic source repair when a Kingdee mapping is incomplete;
- customer-specific legal wording, letterhead or stamp artwork in the public seed;
- hosted LLM or large model execution (integrations reach third-party providers).

## Design principles

- **One owner per fact.** A value is read from its owner; it is not copied into a second model or JSON bag.
- **Synced is one-way.** A synced order never returns to draft. A later change is a recorded edit of the
  order; Kingdee evidence is never edited.
- **Source mirrors are read-only.** Only the sync writes them; policies grant members read access.
- **Native Fuselage controls first.** Use approvals, history, files, runs, policies, kinds and grants before
  adding a parallel mechanism.
- **Fewer, clearer screens.** One Orders table with direction views; configuration lives in one app.
- **The source tree is the final authority.** These documents describe its contracts and gates.

## Success

A salesperson can quote, revise and sync an agreement to Kingdee; a procurement user can sync a supplier purchase
order; a manager can approve what they wrote; finance can see the invoice, payment and commission evidence; logistics
can see what to ship without seeing commercial values; and an auditor can name the floor and rule behind every
synced figure. The ERP can pause, reconnect or replay without creating duplicate local records or losing
the place it reached.

Next: [architecture](0001-architecture.md) · [integration](0002-integration.md)
