# How Document Processing works

People copy values out of invoices, reports and certificates by hand, and then check them by eye. Here a document type says once what to read and what must hold. The workspace reads the files, checks the values, and shows a person where each one came from. Where the code is: the [coding-agent guide](../src/agent/AGENTS.md).

## Models

| Model                                   | Holds                                                                                                                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `documents`                             | One document: its type, its state, the values read (`extracted`), what people changed (`corrections`), where each value stands (`places`), the `checks`, how many did not pass (`issues`), and the decision on it. |
| `source_files` (owned by `documents`)   | Its files: PDF, JPEG, PNG, Word, Excel, CSV or text, up to 20 MiB each.                                                                                                                                            |
| `document_types`                        | One version of a kind of document: the values to read in groups, what to name documents by, advice to the reader, rules, lookups and questions. Locked once published; `New version` copies it to a draft.         |
| `lookup_tables`, owned `lookup_entries` | Lists to check against: a code, a name, and the figures compared with.                                                                                                                                             |

A value's path is `group.value`, or `group[line].value` in a group that repeats. Rules, lookups,
corrections and places all name values by path; an evidence place is `check:<question>`.

## From file to approval

1. **Create.** The New sheet asks for a document type and files, and makes one document of them all or
   one of each. `documents.create` needs a published type and at least one file.
2. **Read.** Filing a file starts `read_document`, once per document, up to eight at a time. It opens
   each file through the host's converter (a PDF's words, and its pages as pictures while it is short
   or a page has no words), then asks System 2 for the values, each value's place, an answer to each
   question, and the pages it could not make out. The document shows how far it is.
3. **Check.** `documents`' `update.transform` calculates the rest whenever values move: required
   values, rules (CEL) and lookups. Nothing in the answer's schema is required, so the reader has no
   reason to invent a missing value; the check for it fails instead.
4. **Review.** Files on one side, checks and values on the other. Selecting a value shows its box on
   the page, and a box its value. A correction or a mark is the person's, and a later reading keeps
   it. The report is previewed beside them.
5. **Decide.** A reviewer approves or rejects; approving over a failed check needs a note. An approved
   document is locked until someone reopens it.

A box on a picture comes from the reader. On a PDF it is found by the words quoted, in the page's own
text. PDF pages are drawn by pdf.js from its public CDN; without it the browser's own viewer shows the
page, without boxes. Word, Excel and text files are shown as their words (`show_source`).

## When reading fails

The document stays, with its files, as **Not read** and the reason: a locked or damaged file, pages
the reader cannot make out, or a reader that did not answer. Whoever added it is notified. They remove
or replace the file, or read it again; nothing is uploaded twice. A service that is down or out of
budget also fails the run, so administrators hear of it.

## Who may do what

| Policy                | Seeded team            | May                                                                       |
| --------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `document_processing` | Document processing    | Add documents and files, correct values, mark places, read again, export  |
| `document_review`     | Document reviewers     | Approve, reject, reopen (the team also holds `document_processing`)       |
| `configuration`       | Document configuration | Document types and lookup tables                                          |
| `intake`              | none, for an envoy     | Add a document from the files someone sends, and say how its reading went |
| `reading`             | none, for automations  | Open files and write what was read                                        |

## In and out

- `documents.values` exports any documents as a sheet, one row a value with its file and page.
- `documents.report` prints one document as PDF or Word.
- `lookup_entries.entries` imports and exports a lookup table; its figures are `name=value; name=value`.

## Seed

`seed/public` sets up the three teams and two examples: a three-way match (purchase order, delivery order,
invoice) and a soil investigation report, with three sample documents. Their files, companies and figures are invented.
