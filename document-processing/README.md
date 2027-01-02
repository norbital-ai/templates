# Document Processing

![A document's pages beside the values read from it and the checks made on them](docs/screenshots/application.webp)

Document Processing turns files into checked data. Define once what each kind of document holds and what must be true of it. After that, people upload files and review results beside the pages they came from.

It fits any structured or semi-structured document, including invoices matched to orders and deliveries, test reports, certificates, forms and statements. Two examples come seeded: a three-way match and a soil investigation report.

## What it does

### Reads files into values

Add a PDF, photo, scan, Word file, spreadsheet, CSV or text file. The workspace extracts the configured fields, links each value to its page and names the document from chosen fields. Multiple files can form one document or one document each.

### Checks them

- **Rules** evaluate CEL formulas over extracted values, such as `invoice.total <= order.total`.
- **Lookups** compare values against maintained tables, such as approved suppliers or price limits. Editing a lookup table automatically rechecks open documents in review.
- **Questions** ask the reader for judgement calls (such as whether a delivery is signed) and accept "yes" only when grounded on a valid readable page.

Rules and lookups are deterministic, so identical values always give the same result. Missing values fail instead of being guessed, and unreadable pages raise warnings and cannot ground a "yes".

### Shows its evidence

Source pages sit beside checks and values. Selecting a value focuses its box on the page, and selecting a box focuses its value. Reviewers can correct scalar values, add missing table lines, remove extra lines, or mark a value on the page by dragging a box or tapping two of its corners. Re-reading preserves person edits and marks.

### Ends in a decision

Reviewers approve or reject. Approving over a failed check requires a review note, and approval always rechecks live lookup tables. Both approved and rejected documents stay locked until reopened, with full revision history.

### Exports

Values export as Excel or CSV with one row per value, file and page. Individual documents preview and export as English or Chinese PDF and Word reports.

## The apps

| App               | What it is for                                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Documents**     | Documents **To review**, **In progress**, **Approved** and **Rejected**. Add, review, correct, decide and export. |
| **Configuration** | **Document types** (versioned extraction and check rules) and **Lookup tables** (reference lists and figures).    |

## Who can do what

- **Document processing** adds documents and files, corrects values, marks places and exports.
- **Document reviewers** do the same and approve, reject or reopen documents.
- **Document configuration** manages document types and lookup tables.

## Good to know

- Unreadable, locked or oversized files keep the document under **In progress** with status **Not read** and notify the uploader.
- Published document types never change, so existing documents keep the version they were read with. Use **New version** to iterate.
- Reading PDF, Word and Excel files uses the host document converter.
- An envoy holding the **intake** policy accepts files over WhatsApp or email and files them as documents.

## Read more

- [Technical documentation](docs/README.md): install, check, test and build.
- [How it works](docs/architecture.md): models, invariants, reading flow and access control.
