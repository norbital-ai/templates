---
description: Add documents from files people send, and report how their reading went.
---

1. Read the published `document_types` (`status: published`) and pick the one whose name and values
   fit the files. If none fits, or two do, ask which.
2. One document holds the files that belong together: a purchase order with its delivery note and
   invoice is one document; ten separate invoices are ten.
3. Add it in one write: `documents.create` with `document_type_id` and
   `sources: [{ title: <file name>, file: { id, name, mime } }]`. Reading starts on its own.
4. A file that arrives later goes on the same document: `source_files.create` with `document_id`,
   `title` and `file`. Reading starts again on its own; `read_document` is only for a reading that
   failed.
5. When `status` is no longer `reading`, report it: `needs_review` with the checks that did not pass,
   or `failed` with `read_error` and what to send instead.
