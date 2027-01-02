# Kingdee order lifecycle

How an order here and its Kingdee SO or PO stay in step. [The integration](0002-integration.md) covers the feeds
and [the implementation](0004-kingdee-implementation.md) the SQL.

## Linking

A quotation and the sale linked to Kingdee are one order. Linking happens once. It needs:

- saved lines, a warehouse, and payment terms;
- no line waiting for approval;
- the salesperson's Kingdee employee and department IDs, and the document maker ID of its logistics person, when the
  connection can write. A Configurator or an administrator sets them under **Config → Profiles**; each member sees their
  own in **Dashboard → Kingdee profile**, where a Commercial Manager can also set theirs.

It stamps the account set and branch to write (`write_target`). A manager first approves the SO or PO in Norbital. It stays unlinked until a user explicitly chooses **Link to Kingdee**. Each new order is audited in the same Kingdee transaction. Historical drafts remain unchanged. An order linked while the connection could not write stays here, and setting a write account later
does not send it. A PO is sent once the ledger's purchase documents are verified too.

An order entered in Kingdee arrives as a draft. The next read links it. Orders arrive only while the connection can write. An order already void or closed is skipped.

Trade keeps the employee and department from each Kingdee order. Exactly one active member must match the
employee ID to verify ownership. A new order without a match can be routed via `defaultEmployeeId` if it
identifies one active member. Otherwise it waits. Routing alone grants no personal sales access or commission
credit. Review flagged orders under **Config → Profiles**. Correct the binding only if the
employee identifies one person. A shared employee needs clarification in Kingdee. Changes to active members
or bindings trigger another check of linked orders even when no Kingdee order changed.

An unrelated edit preserves the department and employee on that particular order, even if the member has
since changed departments. If either ID is missing, correct the source before an unrelated edit.
The historical reader looks up batches with typed parameters matching the ledger columns and rechecks
header versions after reading lines so a concurrent edit cannot silently mix two revisions.

For a manual history replay, read orders before open stock commitments so the first snapshot can link
to every available local order. Scheduled reads run independently. When orders arrive later, the next
stock read refreshes the links even if Kingdee quantities are unchanged.

Kingdee's orders name no warehouse. One read in from there stands without one until someone chooses it here
(`errors.warehouse_required` asks for it on every order written here); until then its deliveries count as short and its
purchases bring nothing to any warehouse.

A sales order is never refused for stock: the projection says whether each delivery will have goods in its warehouse, and
a reservation keeps goods for it. The rules are in [stock projection and reservation](0008-stock-projection-and-reservation.md). What
Kingdee sends is always taken.

## Who owns what

| Part of a linked order                                                   | Changed here                                       |
| ------------------------------------------------------------------------ | -------------------------------------------------- |
| Party, currency                                                          | Until it has deliveries or invoices, or is ended   |
| Owner, date, payment terms                                               | Until it is void or closed                         |
| Lines, and the delivery date they share                                  | Until it is void or closed                         |
| Packaging; a sale's purchase order numbers and customer order number     | Until it is void or closed, audited or not         |
| Shipped quantities, closed lines, audit, void and close, document number | By Kingdee; see [Void and close](#void-and-close)  |
| Every other term                                                         | Always: it prints on the documents and is not sent |

A refused first link can be mended the same way. A quantity never goes below what shipped, and a line with goods shipped is not removed.

## What a write sends

- **A header edit** sends only the fields that changed here. Every other one, the department included, stays as Kingdee
  holds it.
- **A line edit** takes the SO or PO as Kingdee holds it now, with the lines edited, added and deleted here over it. A
  line nobody changed here goes back as it was. An unaudited order changes in place; an audited SO or PO is amended into
  a new version, its header and its lines, with Kingdee's own change log (`ICOrderAlter`).
- **A batch's delivery date** goes to every line of that batch.
- **One save goes as one change.** The first write of an order takes its terms, lines, new batches and batch dates
  together, so an audited order gets one new version; the writes after it find Kingdee the same and send nothing. A line
  moved to another existing batch, or deleted, goes with the lines' own write: saved together with new terms, that makes
  a second version.
- **A packaging or order-number edit** (包装规格备注, 采购订单号, 客户订单号) sends only that note, with no new version: the
  line's quantity and price stay as Kingdee has them.
- **Every write**, notes included, needs the write account. It also moves the Kingdee header's rowversion, so the next
  read confirms what Kingdee holds.

A line or order waiting for approval never reaches Kingdee; the rest of its order still does. Kingdee unreachable
leaves the writes queued, and a lost reply never makes a second order or a second version.

## What a read brings

- A change made in Kingdee applies directly. A line, header or batch date edited here and not sent yet is left alone.
- A batch stays the same batch whichever side moves its date. Its order's batches are read again once a date edited here
  has been sent.
- A customer changed there moves the order to that customer, and a salesperson to the member bound to that employee.
- A record that waits for approval is written all the same. The fields its writer changed here keep their new values, and
  a rejection returns them to what Kingdee holds by then.
- An unaudited SO or PO deleted in Kingdee becomes void here. The feed watches at most 500 of them.
- Switching on order writes or purchase documents begins the orders feed again, so open orders already in Kingdee
  arrive.

## The purchase orders behind a sales line

Kingdee has one field for them: 采购订单号 on the SO line (`SEOrderEntry.FEntrySelfS0173`), plain text of 255 characters.
Here a sales line has a link for each purchase order it is bought on (`order_line_purchase_links`), with the PO, its line,
and, where it is known, how much of the sales line it covers (`allocated_qty`).

- **Written to Kingdee.** One PO goes as its exact Kingdee number, which Kingdee's own reports look up. Several go joined
  with `&`, such as `PO1&PO2`, and those reports then find none of them. Numbers past 255 characters are left off.
- **Read from Kingdee.** The text is split at `&`, `+`, `;`, commas and `、`, and each part is matched to a purchase order here
  by its number, and to its line of the same product where only one fits. A number no order here has is kept as it is
  (`external_po_no`).
- **A link** names an unarchived purchase order of the same ledger, and a line of it with the same product
  (`validatePurchaseLinkBatch` in `src/service/purchase_link/+service.ts`).

## What the quantities mean

| Question                           | Source and rule                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| How much stock moved?              | Use the signed quantity posted on the Kingdee order line. Linked delivery or receipt items provide a fallback only when the posting is unavailable. Never add them to the posted quantity.                                                                                                                                                                                                         |
| What is still open?                | Start with active, confirmed orders. Exclude archived, void and closed headers even when a line stayed open. A header Kingdee closed because all of it is on saved deliveries counts as open until one of them is audited. A closed line has no work left. Otherwise subtract posted from ordered and floor at zero. The stored line remainder on its own cannot tell whether the order is active. |
| Why might Transactions be empty?   | A delivery notice can lead to an other stock-out. The order reflects that movement even though the linked sales stock-out feed has no matching sales document. Check notices, stock-out details, order line, item and unit in Kingdee before acting.                                                                                                                                               |
| How much is due or commissionable? | Read posted AR or AP for the whole bill. Attribute only supported line portions to an order. Preserve header balances without detail. Stock movement alone cannot establish a sale, invoice, collection or commission.                                                                                                                                                                             |

Closing ends work. Voiding cancels a document. Neither action supplies evidence of shipment.

## When Kingdee refuses

- The order, batch or line shows Kingdee's reason. A refused line, header or batch date returns to what Kingdee holds at
  the next read, audited or not and though nothing moved there. A new line Kingdee never took leaves, and a line whose
  delete it refused comes back.
- A batch date counts as sent only when every line of the batch has it in Kingdee. While one of them waits for approval,
  the batch waits too.
- A write that waits or is refused stops its own order alone.
- An SO or PO gone from Kingdee is never created again.
- An order Kingdee holds in an unreadable way (amended, renumbered and then deleted, say) is set aside with a reason.
  Every other order goes on.

## Void and close

Finance and administrators void or close a linked order here, and Commercial Managers a purchase order or a sales order of
their own, while the connection can write. The order holds the request (`kingdee_action`) and its next write carries it to
Kingdee. Void takes an order not yet audited, close an audited one; an order with deliveries or invoices cannot be voided,
nor one closed whose goods are on a delivery not yet audited. The order shows that it is being sent until Kingdee
confirms. Archiving is local: it voids nothing in Kingdee.

Local approval and Kingdee's audit are separate. Deliveries are audited in Kingdee, but for the DOs an approved
credit release lets through where the connection allows it ([credit](0002-integration.md#limits-written-to-kingdee-and-the-do-audited)).

## Verify a connection

1. Validate schema and read permissions before enabling a mapping.
2. Rehearse a source write in a disposable account set, then read it back.
3. Repeat the request and verify that it does not create a second order.
4. Exercise amendment, refusal, connection loss and a replayed acknowledgement.
5. Confirm that local approval and Kingdee's audit remain distinguishable throughout.

Next: [workspace capabilities](0006-workspace-capabilities.md)
