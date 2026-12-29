# Document Processing source

For UI changes, plan the task with `product-ux`, follow its `references/ui-standard.md` and `references/interaction-craft.md`, and verify phone and desktop flows with `workspace-eval`.

Norbius reads [`+agent.md`](./+agent.md). This file maps the source for coding agents. See [`docs/architecture.md`](../../docs/architecture.md) for the full design and invariants table.

## Where things are

- `src/data/model/`: `documents` (with owned `source_files`), `document_types`, `lookup_tables` (with owned `lookup_entries`). Each folder holds its model, screens, transforms and file syncs.
- `src/automation/`: `read_document` reads files on create/delete and manual reruns, `recheck_documents` updates open documents when lookup entries change, and `show_source` (call) opens Office, CSV and text files for the viewer.
- `src/service/`: pure verified services with colocated `+verify.tla.ts` specs — `document_type` (schema keys, publish validation), `values` (path values, repeating-row corrections, finite/date validation, lookup comparisons), `checks` (deterministic checks and shared check explanations), `reading` (prompt, answer schema, sanitization, evidence grounding), `report` (deterministic HTML report), `source_file` (accepted MIME types, HTML escape, spreadsheet HTML).
- `src/service/cel_rules/io.ts`: thin server-only CEL compiler/evaluator wrapper over `@norbital-ai/fuselage`.

## Keep true

- **Generic.** No field, rule or label in source belongs to one kind of document. Document kinds live in `document_types`.
- **The reader never checks itself.** Required values, CEL rules and lookups run in `documents`' `update.transform` and `recheck_documents`. Semantic checks belong to the reader and pass only with grounded evidence on a valid, readable page.
- **Nothing to look at is not a pass.** Missing values, empty repeating lists and unknown lookup codes fail or warn.
- **Closed lookup loop.** Changing `lookup_entries` rechecks `needs_review` documents, moving to `approved` or reopening rechecks against live lookups, and `lookup_tables.delete` refuses tables referenced by any document type.
- **Closed decision lock.** Both `approved` and `rejected` documents lock `documents` and owned `source_files` via Postgres constraints until reopened. Live documents always keep at least one file.
- **People outlast readings.** `extracted` never mutates. Scalar edits, repeating-row list edits in `corrections`, and person-marked `places` survive re-reads. Everything shown or exported goes through `corrected()`.
