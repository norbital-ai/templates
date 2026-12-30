# Field Operations source

For UI changes, plan the user's task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
sites/
  job_assignments/
    communication_logs/
    photo_evidence/
    suspicion_reviews/
      suspicious_activity_logs/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps: `field_ops_contractor` (`+jobs`), `field_ops_controller` (`+dispatch`, `+sites`, `+findings`)
- Automations: `job_assignments_import_work_orders`, `link_contractor_assignments`, `review_job_assignment_suspicion`, `site_handover`, `suspicious_activity_logs_resolve`
- Policies: `field_ops_contractor`, `field_ops_controller`, `field_ops_system`, `field_ops_whatsapp`, `suspicion_resolution_automation`, `suspicion_review_automation`
- Custom fields: `photo_source`
- Verified services (`src/service/`): `dispatch`, `handover`, `photo_integrity`, `site_key`, `suspicion`, `suspicion_evidence`, `suspicion_review`, `work_orders` (each with colocated `+verify.tla.ts` / `+*.verify.tla.ts` specs and thin `io.ts` adapters where shared `ctx`/Effect I/O is needed)
- Built-in connections: WhatsApp (`src/+workspace.ts`)

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types (must pass with 0 errors and 0 notes). `fuselage verify` proves manifest laws and direct-import `src/service/**/+*.verify.tla.ts` specs over pure `src/service/` services. `fuselage build` writes `.norbital/` and the release artifact; run it when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- A site is its normalised address and unit (`normalizeSitePlace` + `siteKey`). File one site per address, and every job under that site.
- A photo (up to 5 MiB) belongs to exactly one required job assignment; its file and parent never change. Both contractors (on their own jobs) and controllers can upload photo evidence in-app from a job record's footer sheet.
- Linking a contractor (directly via `assignee_user_id`, resolved from `assignee_contact`, or matched later by `link_contractor_assignments`) dispatches the job; direct member assignment clears stale `assignee_contact`.
- `job_assignments.status` (`pending` ↔ `completed`) and `suspicious_activity_logs.status` (`open` → `resolved`, DB-locked) are native `state` fields that own `completed_at` and `resolved_at`.
- Photo creates/deletes, message creates, and job scope/progress updates atomically clear `job_assignments.suspicion_checked_at` and queue the single serialized `review_job_assignment_suspicion` automation (`concurrency: { max: 1 }`, `batch: '2s'`). It stamps a job only while the job still holds what the AI saw; AI answers are carried out of the scan that asked for them, so keep AI calls and the writes that depend on them in separate batches.
- Scene-embedding failures are isolated per photo and capped at 3 attempts so one unembeddable photo never blocks unrelated jobs; oversized (> 1 MiB) and non-JPEG/PNG photos are downscaled to 2048 px JPEG before vision AI; message-only or unreadable-photo jobs can still raise findings without a photo citation.
- Bulk work-order import (`job_assignments_import_work_orders`) commits valid rows and returns structured `unlocated` rows when some new sites lack coordinates; it refuses only when structural errors exist or every row is unlocated.
- Suspicion findings are explanations of mechanical evidence, not an agent verdict. `suspicion-panel.svelte` surfaces flagged and `inspection: 'failed'` unreadable photos, raises manual findings via a sheet, resolves findings via a single sheet, and starts a review of its job. Dispatch board and map share one focus with mobile-reachable Open and Show all controls.

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- `README.md` and `docs/` — operator walkthrough and design detail.
