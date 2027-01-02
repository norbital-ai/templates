# How Document Processing works

People copy values out of invoices, reports and certificates by hand, then check them by eye. Here a document type defines once what to read and what must hold. The workspace reads the files, calculates deterministic checks, links every value to its page and enforces review locks. See [AGENTS.md](../src/agent/AGENTS.md) for the source map.

## Models

| Model                                   | Holds                                                                                                                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documents`                             | One document: its type, state, values read (`extracted`), person edits (`corrections`), evidence coordinates (`places`), `checks`, open issue count (`issues`) and review decision.   |
| `source_files` (owned by `documents`)   | Its files: PDF, JPEG, PNG, Word, Excel, CSV or text, up to 20 MiB each.                                                                                                               |
| `document_types`                        | One version of a kind of document: groups of fields, naming fields, reader guidance, CEL rules, lookups and semantic questions. Locked once published; New version clones to a draft. |
| `lookup_tables`, owned `lookup_entries` | Reference lists checked against: code, name and typed figures (`attributes`).                                                                                                         |

A value path is `group.value`, or `group[line].value` in a repeating group. Replacing a repeating group's rows stores `{ path: 'group', value: [...] }` in `corrections` so added and removed lines survive re-reads without mutating `extracted`. Evidence for a semantic check uses `check:<question>`.

## From file to approval

1. **Create.** The create sheet picks a published document type and files, making one document from all files or one per file. `documents.create` requires a published type and at least one file.
2. **Read.** Adding or removing a `source_files` row starts `read_document` (batched over 1 s, up to 8 concurrent runs). It opens each file, caps pictured PDF pages per run, enforces a 400,000-character budget, and runs a bounded multi-step System 2 inference (`steps: 4`) for values, evidence places, semantic answers and unreadable pages.
3. **Check.** `documents`' `update.transform` validates and deduplicates `corrections` and recalculates required values, CEL rules and lookups in one pass whenever `extracted`, `corrections` or `checks` change, and again when a document moves to `approved` or reopens to `needs_review`.
4. **Lookup convergence.** Editing, importing or deleting `lookup_entries` triggers `recheck_documents` (batched over 2 s), which scans open `needs_review` documents whose type references that table and updates only rows whose calculated checks changed.
5. **Review.** Files sit beside checks, values, the live A4 PDF report preview (with English and Chinese switching) and details. Selecting a value focuses its box on the page and vice versa. Reviewers can correct scalar values, add or remove repeating table lines, or mark a value on the page by dragging a box or tapping two of its corners.
6. **Decide.** A reviewer approves or rejects. Approving with a failed check requires a review note. Approved and rejected documents stay locked on both `documents` and `source_files` until reopened.

PDF pages render through pdf.js from its public CDN and fall back to the browser's viewer when unavailable. Word, Excel and CSV files open via `show_source` through the host converter. Plain text files decode directly in `show_source` without calling the converter.

## Invariants

| Invariant                                                                                          | Enforced by                                                                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every live document has at least one file                                                          | `documents.create.transform` (`errors.no_files`) and `source_files.delete.transform` (`errors.last_file`).                                                                                                                                 |
| Decided documents (`approved` and `rejected`) and their files are immutable                        | Postgres `closed` lock on `documents` and owned-parent lock trigger on `source_files` (`errors.document_closed`).                                                                                                                          |
| Approval never commits against stale lookup tables                                                 | `recheck_documents` automation on `lookup_entries` writes plus live recheck inside `documents.update.transform` on move to `approved` or reopen to `needs_review`.                                                                         |
| Referenced lookup tables cannot be deleted                                                         | `lookup_tables.delete.transform` checks `document_types.lookups` (`errors.table_in_use`).                                                                                                                                                  |
| `extracted` never mutates; `corrections` holds only valid schema paths and finite/real-date values | `src/service/values/+service.ts` (`fits`, `invalidCorrection`, `dedupeCorrections`) called in `documents.update.transform` and `src/service/reading/+service.ts` (`sanitizeValues`).                                                       |
| No semantic check passes without grounded evidence on a valid readable page                        | `src/service/reading/+service.ts` (`placeOf`, `reading`) checks `1 <= page <= file.pages`, rejects unreadable pages, verifies quotes against page text on text-bearing pages, and requires a valid box for visual marks on pictured pages. |
| Published document types are immutable and internally consistent                                   | Postgres `published` lock on `document_types`, `KEY` format checks on `create`, and `problemOf` (unique non-empty names, valid CEL, valid paths and tables) on publish.                                                                    |

## When reading fails

A document with an unreadable, damaged or oversized file moves to `failed` with its files intact and notifies its creator. Transient host outages (`Unavailable` or non-input facility failures) mark `failed` with no user-blaming error and fail the run so administrators are alerted.

## Who may do what

| Policy                | Seeded team            | Grants                                                                                                |
| --------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `document_processing` | Document processing    | Add documents and files, correct values, mark places, read again, delete undecided documents, export. |
| `document_review`     | Document reviewers     | Approve, reject, reopen, preview sources (`extends: ['document_processing']`).                        |
| `configuration`       | Document configuration | Manage document types, lookup tables and lookup entries.                                              |
| `intake`              | None (for an envoy)    | Add documents and files from inbound channels and read their status.                                  |
| `reading`             | None (for automations) | Read files, lookup tables and entries, write reading results and recheck open documents.              |

## In and out

- `documents.values` exports selected documents as Excel or CSV, one row per value with file and page. Import refuses with `errors.export_only`.
- `documents.report` renders one document as PDF or Word in English or Chinese.
- `lookup_entries.entries` imports and exports lookup entries with figures written as `name=value; name=value`.

## Seed

`seed/public` seeds the three teams, three lookup tables, two published document types (a three-way match and a soil investigation report) and three sample documents with synthetic files and figures.
