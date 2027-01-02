# Workspace capabilities

Trade Operations manages customer and supplier relationships, commercial agreements, approvals, pricing and
commissions. It connects those records to ERP evidence through a
configured integration, without replacing the ERP's accounting and fulfillment ledgers.

## Commercial records

A draft quotation and the sales agreement synced to Kingdee keep one order identity. The order holds
its terms; a change to a synced order [follows to its Kingdee order](0005-kingdee-order-lifecycle.md), what Sales and
Procurement write waits for a Commercial Manager, and record history keeps every earlier value.
Supplier purchase orders use the same agreement model and editor. Supporting customer
POs and signed returns remain attached to the order.

Dated price floors guide pricing. Commission is worked out from the invoices, the receipts, and the rule and floor of each
order's date. Commission runs pay a month, close it, and pay later corrections with the next.

## Stock

An order is never refused for stock. The projection says of every delivery whether its warehouse will have the goods on
its date, product by product and warehouse by warehouse. A salesperson can reserve goods that are in stock now in the
warehouse the order ships from. Nobody else releases them by hand, and only a Commercial Manager over that salesperson or an
administrator can transfer them to another delivery from the same warehouse.
[Stock projection and reservation](0008-stock-projection-and-reservation.md) has the rules. Reports must keep date basis, currency and permission
scope explicit so a total can be reconciled with its underlying records.

## Documents

Each printed document (quotation, sales contract, purchase contract) has one layout per language. Its
structure, branding, legal wording and signing details are supplied by the adopting organization.
Previews and downloads render an order in its document's newest published layout, synced or not. Each order
prints in the language of its trade: domestic in Chinese, foreign in English, whatever its currency. A sales order's quotation and
contract may carry the seller's stamp; a purchase contract never does. A returned signed copy is evidence;
workflow state does not rewrite the generated commercial terms or apply somebody's signature automatically.

## ERP integration

Read mirrors carry source customer, stock, delivery, invoice, payment and receivable facts; members
read them only. Sales and purchase orders go out through an outbox and are read back. The ERP's own audit remains
distinct from local commercial approval. Mappings, permissions and account-set behavior are validated before use;
no organization's account names, database credentials or legal identity are template assumptions.

The workspace does not create a second ERP accounting ledger. An unsupported source operation must
remain unavailable rather than be presented as a completed write. Integration failures and pending
work remain visible for the operator to reconcile.

## Platform features

Fuselage supplies identity, teams and policies, record history, approvals, files, imports, search, agent
tools and durable job execution. Business models define only their domain-specific records and
rules. Configure provider connections on the host and business-specific mappings in the workspace.

## Acceptance

Verify the configured workspace under its actual roles. Check saved values after reload, duplicate requests, denied
operations, source write read-back, document output and report reconciliation. Provider-dependent
checks require an authorized disposable account set.
