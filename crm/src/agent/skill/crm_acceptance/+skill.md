---
description: Verify a changed CRM workflow while preserving linked records, documents and conversations.
---

# CRM acceptance

Applies to the `crm` app, its customer representation and downstream models.

## Preserve existing records and attachments

- Extend what exists; never delete, truncate or overwrite records, transcripts, documents or
  uploaded files to make a change fit.
- Reuse the existing models and relations instead of a parallel model, and refer to a record
  by a human-readable field, never by its system `id`.
- Do not re-upload a meeting's audio or surface attachment storage keys.

## The running app is not your working tree

- The outline describes the current runtime artifact, which may be Live or Preview; never equate
  the running app with Live. `workspace_grep` reads your working tree, which is separate
  authored source.
- Confirm deployment status from the selected environment and its release/commit, not by assuming
  your edits are running, and say which one an edit is in.

## Report actual evidence

- Use authoring-test-suites to vary actor, ownership and operation order. Confirm the intended effect
  and preserved attachments after reopening. Include an unauthorized attempt and a retry.
- Name the interactions still untested, such as creating and reopening a record, uploading or
  downloading an attachment, importing leads, editing a linked Google Doc inside the record, recording and
  transcribing a meeting, and its section arriving in the Google Doc.
- Never claim a diagnosis or test you did not run. Label user- or tester-supplied acceptance as prior
  evidence, with its commit when known.
