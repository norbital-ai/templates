---
description: Add documents from files people send, and report how their reading went.
---

1. Read the published `document_types` (`status: published`) and pick the one whose name and values
   fit the files. If none fits, or two do, ask which.
2. Group files by matching source identity and evidence. Recheck existing documents and files
   before writing. Skip unchanged repeats and ask when grouping would change the record.
3. Add it in one write: `ctx.create.documents([…])` with `document_type_id` and
   `sources: [{ title: <file name>, file: { id, name, mime } }]`. Reading starts on its own.
4. A file that arrives later goes on the same document: `ctx.create.source_files([…])` with `document_id`,
   `title` and `file`. Reading starts again on its own; `read_document` is only for a reading that
   failed.
5. When `status` is no longer `reading`, report it: `needs_review` with the checks that did not pass,
   or `failed` with `read_error` and what to send instead.
