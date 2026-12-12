# Document Processing

![A document's pages beside the values read from it and the checks made on them](docs/screenshots/application.webp)

Document Processing turns files into data you can trust. Say once what a kind of document holds and what should be true of it; after that, people add the files and review the result, with every value shown on the page it came from.

It works for any kind of document: invoices matched to their orders and deliveries, test reports, certificates, forms, statements. Two examples are set up to start from, a three-way match and a soil investigation report.

## What it does

### Reads files into values

Add a PDF, a photo, a scan, or a Word, Excel or text file. The workspace reads the values you asked for, finds where each one stands on the page, and names the document after them. Several files can be one document, or one document each.

### Checks them

- **Rules** are formulas: the invoice is within the purchase order.
- **Lookups** compare a value with a list you keep: the supplier is approved, the price is within the price list.
- **Questions** are for the things only reading can tell: is the delivery signed for? AI answers, and quotes what shows it.

Rules and lookups are calculated, so the same values always get the same answer. A value that is missing is a failed check, never a guess.

### Shows its evidence

The pages sit beside the values. Choose a value to see its box on the page; choose a box to see its value. Something wrong? Correct it, and the checks follow at once. Not found? Drag a box to mark it. Reading the document again keeps what people did.

### Ends in a decision

A reviewer approves or rejects. Approving over a failed check takes a note that says why. Approved documents are locked, and everything that happened to one is in its history.

### Exports

Values go out as Excel or CSV, one row each with the file and page it came from. A document prints as a PDF or Word report.

## The apps

| App               | What it is for                                                                                                  |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| **Documents**     | The documents to review, those not read yet, and those decided. Add, check, correct, approve and export.        |
| **Configuration** | **Document types**: what to read and what to check, in versions. **Lookup tables**: the lists to check against. |

## Who can do what

- **Document processing** adds documents, corrects values and exports.
- **Document reviewers** do that too, and approve, reject or reopen.
- **Document configuration** sets up document types and lookup tables.

## Good to know

- A file that is locked, damaged or unreadable does not disappear: the document waits under **Not read** with the reason, and whoever added it is told.
- A published document type never changes, so a document is always judged by the version it was read with. Make a new version instead.
- Reading PDF, Word and Excel files needs a host with a document converter, as Norbital has.
- An envoy with the **intake** policy takes files by WhatsApp or email and adds them as documents.

More: [documentation](docs/README.md).

A reported unreadable page cannot verify an affirmative check. Repeated gaps for the same file and page appear once with their distinct reasons. An image-only citation must name a supplied page. Open the source and review the evidence before accepting a field.
