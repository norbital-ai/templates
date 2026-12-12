# Document Processing source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

Norbius reads [`+agent.md`](./+agent.md); this is the map for whoever edits the source. How it works:
[`docs/architecture.md`](../../docs/architecture.md).

## Where things are

- `src/data/model/`: `documents` (with `source_files`), `document_types`, `lookup_tables` (with
  `lookup_entries`). Each folder holds its model, its screens and its file syncs.
- `src/automation/`: `read_document` reads a document; `show_source` (a call) opens an Office or
  text file for the page.
- `src/lib/`: `document-type.ts` (what a type holds, and when it can be published), `values.ts`
  (values and corrections by path), `checks.ts` (the calculated checks), `reading.ts` (what the
  reader is asked and what is kept of its answer), `report.ts` (the printed report).

## Keep true

- **Generic.** No field, rule or word in the source belongs to one kind of document. Kinds are rows
  in `document_types`; the two in `seed/public` are examples.
- **The reader never checks itself.** Required values, rules and lookups are calculated in
  `documents`' `update.transform` whenever the values move. Only semantic checks are the reader's,
  and a "yes" with nothing quoted is a warning.
- **Nothing to look at is not a pass.** A missing value, an empty list or an unknown code says so.
- **People outlast readings.** `corrections` and places marked by a person survive a reading.
- **`extracted` is what was read**, never edited. Everything that shows or exports a value goes
  through `corrected()`.
