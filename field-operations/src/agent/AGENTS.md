# Field Operations source

## Invariants

- `fuselage check` must pass with 0 errors and 0 notes.
- A site is its normalised address and unit (`normalizeSitePlace` + `siteKey`). File one site per address, and every job under that site.
- A photo (up to 5 MiB) belongs to exactly one required job assignment; its file and parent never change. Both contractors (on their own jobs) and controllers can upload photo evidence in-app from a job record's footer sheet.
- Linking a contractor (directly via `assignee_user_id`, resolved from `assignee_contact`, or matched later by `link_contractor_assignments`) dispatches the job; direct member assignment clears stale `assignee_contact`.
- `job_assignments.status` (`pending` ↔ `completed`) and `suspicious_activity_logs.status` (`open` → `resolved`, DB-locked) are native `state` fields that own `completed_at` and `resolved_at`.
- Photo creates/deletes, message creates, and job scope/progress updates atomically clear `job_assignments.suspicion_checked_at` and queue the single serialized `review_job_assignment_suspicion` automation (`concurrency: { max: 1 }`, `batch: '2s'`). It stamps a job only while the job still holds what the AI saw; AI answers are carried out of the scan that asked for them, so keep AI calls and the writes that depend on them in separate batches.
- Scene-embedding failures are isolated per photo and capped at 3 attempts so one unembeddable photo never blocks unrelated jobs; oversized (> 1 MiB) and non-JPEG/PNG photos are downscaled to 2048 px JPEG before vision AI; message-only or unreadable-photo jobs can still raise findings without a photo citation.
- Bulk work-order import (`job_assignments_import_work_orders`) commits valid rows and returns structured `unlocated` rows when some new sites lack coordinates; it refuses only when structural errors exist or every row is unlocated.
- A WhatsApp envoy holds `field_ops_whatsapp` in direct messages (the sender's own jobs, by `actor.id`) and `field_ops_whatsapp_group` in groups, where `actor.id` names nobody. Keep what a group reads in the `group` query of `job_assignments`.
- Suspicion findings are explanations of mechanical evidence, not an agent verdict. `suspicion-panel.svelte` surfaces flagged and `inspection: 'failed'` unreadable photos, raises manual findings via a sheet, resolves findings via a single sheet, and starts a review of its job. Dispatch board and map share one focus with mobile-reachable Open and Show all controls.
