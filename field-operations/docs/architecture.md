# How Field Operations works

A dispatcher has to know who is going where today, and whether the work was really done there. Reports arrive as chat messages and photos, and a photo can be reused, edited or taken somewhere else. This workspace files every report on its job, establishes the facts about each photo, and has a person close anything that looks wrong.

## The records

```mermaid
flowchart TD
  sites --> job_assignments
  job_assignments --> photo_evidence
  job_assignments --> communication_logs
  job_assignments --> suspicion_reviews
  suspicion_reviews --> suspicious_activity_logs
  photo_evidence -.->|cited by| suspicion_reviews
  photo_evidence -.->|cited by| suspicious_activity_logs
  sys_user -.->|contractor| job_assignments
```

| Model                      | What one row is                                                                       | May it change?                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `sites`                    | A place of work: one per address and unit                                             | Yes                                                                                            |
| `job_assignments`          | One day's job at a site, native `status` state (`pending` ↔ `completed`), and holder  | Yes                                                                                            |
| `photo_evidence`           | One photo on one job, its source, inspection state (`pending` → `inspected`/`failed`) | File, job and source never. Facts are written once; scene embeddings backfill up to 3 attempts |
| `communication_logs`       | One message received about a job, with resolved `sender_user_id`                      | Never                                                                                          |
| `suspicion_reviews`        | One AI review of a job's evidence, clear or suspicious, with the facts it was shown   | Never                                                                                          |
| `suspicious_activity_logs` | A finding (shown as **Suspicion logs**), native `status` state (`open` → `resolved`)  | Closed once with a conclusion and locked at the database level; AI rows link to `review_id`    |

There is no contractor table. A contractor is a member of the workspace whose team holds the `field_ops_contractor` policy. A site or job with records under it cannot be deleted.

## Filing sites and jobs

- **One site per address.** Both interactive site writes and bulk imports share `normalizeSitePlace` and `siteKey` (`src/service/site_key/+service.ts`). A site's key comes from its postal code when present, otherwise its normalised address, preserving embedded and basement unit numbers (`#05-12`, `#B1-02`). A second site at the same key is refused with the first one's name. Every new site requires coordinates.
- **Dispatch is naming a contractor.** Choose a member, or enter an email or phone number. If exactly one member matches, the job is linked and its dispatch time stamped. Direct member assignment clears any stale `assignee_contact`. If no member matches yet, the job is filed unassigned and `link_contractor_assignments` links pending unassigned jobs automatically when a matching member is created or updates their email or phone.
- **Completion** is a native state transition (`pending` ↔ `completed`) that stamps `completed_at` and clears it on revert to `pending`. No policy grants callers direct writes to `completed_at`. A contractor cannot change `amount_charged` while the job stays `completed`: they reopen it first, or a controller changes it. A finding never changes a job's status.
- **Import.** `job_assignments_import_work_orders` validates the whole sheet through `src/service/work_orders/{+service.ts,io.ts}`, matches sites by code or key, skips jobs already filed, and commits valid rows in one act. Rows for new sites without coordinates are returned so controllers can complete and re-import them.

## From photo to finding

```mermaid
flowchart TD
  w[Photo create/delete, message create,<br/>or job update clears review stamp] --> r[review_job_assignment_suspicion<br/>batch 2s, concurrency max 1]
  r --> i[Inspect pending photos:<br/>hash, symmetric duplicates, GPS, EXIF, size]
  i --> b[Backfill missing scenes<br/>isolated per photo, max 3 attempts]
  b --> j[Resize >1 MiB / non-JPEG to 2048px JPEG;<br/>one AI turn + look-alike pair turns]
  j --> v[A review row, always]
  v -->|verdict supported| l[One open finding;<br/>controllers notified once]
  l --> c[A controller resolves and locks it]
```

1. **One serialized write-triggered runner.** Uploading a photo, deleting a photo, adding a message, or changing a job's scope or progress atomically clears `job_assignments.suspicion_checked_at` and queues `review_job_assignment_suspicion` (`on:` write trigger, `batch: '2s'`, `concurrency: { max: 1 }`). There is no separate inspection automation and no claim-lease race. When more than 50 photos arrive at once, the runner schedules a continuation. A verdict is written only while its job still holds exactly the fields, photos and messages the AI saw: they are read again right before each write. A job that changed meanwhile stays unchecked and the runner schedules another pass, which asks the AI about that job alone.
2. **Inspection is calculated.** Photos up to 5 MiB are decoded by the host and checked by `src/service/photo_integrity/+service.ts`: exact duplicates and near-duplicates (perceptual hash within 31 of 256 bits) matched symmetrically across each batch and stored history into typed `matched_evidence_ids` refs, GPS more than 500 m from the site (clamped Haversine), no GPS, editing software, bad MIME/date, or orientation-aware low resolution (`max(w, h) < 640` or `min(w, h) < 480`).
3. **Scene search and per-photo isolation.** Photos larger than 1 MiB or in HEIC/non-standard formats are resized to a 2048 px JPEG via `ctx.files.image` before embedding and vision AI, so smartphone photos stay inside model attachment budgets. If a multi-photo embedding batch fails, each photo is retried singly; a poison photo increments `scene_attempts` (up to 3) and defers only its own job so unrelated jobs still review immediately. After 3 failed attempts, its job reviews without a scene vector.
4. **The verdict is checked in pure code (`src/service/suspicion/+service.ts`).** A job with no photos or messages waits without a model call. When photos are attached for viewing, a suspicious verdict requires citing a shown photo or confirming a look-alike pair. When a job has only messages or unreadable photos (`representatives.length === 0`), a suspicious verdict is preserved without a photo citation.
5. **Loud failure on systemic outages.** Any transient read or model failure schedules one retry at the next even UTC hour (`nextRetrySlotIso`). If a scheduled retry fails inference again with zero progress, the run fails with `ReviewRunFailed` so native System failure alerts fire instead of looping `succeeded` silently.

A controller raises a manual finding from the job's **Suspicion logs** tab and closes any open finding via `suspicious_activity_logs_resolve`, which records `resolved_by` from the member trigger and transitions `status` to `resolved` (locked in the database).

## Closed-system invariants

| Invariant                                                    | Where enforced                                                                                                      |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| One site per normalised address and unit                     | `sites` unique `site_key`, shared `normalizeSitePlace` + `siteKey`                                                  |
| Any photo or message change invalidates review currency      | `photo_evidence` (`create`/`delete`), `communication_logs` (`create`), `job_assignments` (`update`) `CarriedWrites` |
| Inspected photo facts are written once and match state       | `photo_evidence` DB `check` (`inspection_facts`) + write transform                                                  |
| `completed_at` and `resolved_at` match their native states   | `job_assignments.status` + `suspicious_activity_logs.status` (`state` + `stamp` + `locked`)                         |
| Automation findings reference their immutable review row     | `suspicious_activity_logs` DB `check` (`origin_review`), no duplicate `basis` column                                |
| One poison photo never blocks unrelated job reviews          | `embedSceneBatch` single-photo fallback + `scene_attempts < 3` cap                                                  |
| Contractors never see review ledgers or photo forensic facts | Narrow `contractor` model queries + `field_ops_contractor` policy                                                   |

## Handover

`site_handover` builds three files per selected site through `src/service/handover/+service.ts`: a JSON bundle (`norbital.field_operations.interoperability.v2`) and headered CSVs for its jobs and photos (always emitting the header row even when a site has zero photos), with site-ID-disambiguated filenames so sites sharing an address never collide. In the CSVs, text that a spreadsheet would run as a formula starts with an apostrophe.

## Who may do what

The starting teams are in [`seed/public/sys_team.json`](../seed/public/sys_team.json). An administrator edits them in **Settings → Organization → Teams**. WhatsApp channel opt-in is declared in [`src/+workspace.ts`](../src/+workspace.ts).

| Policy                            | Held by                                                  | Allows                                                                                                                                |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `field_ops_controller`            | Field Operations Controllers and Contractor (Controller) | Both apps, every site, job and photo, imports, reviews, handovers; raise and resolve findings                                         |
| `field_ops_contractor`            | Contractor                                               | Contractor Workspace, only their own jobs and those sites; move status `pending ↔ completed`, summary, charge, location; add photos   |
| `field_ops_system`                | Import, link & handover automations (`system`)           | Run `job_assignments_import_work_orders`, `link_contractor_assignments`, and `site_handover` under system authority                   |
| `field_ops_whatsapp`              | A WhatsApp envoy in direct messages                      | Read the sender's own jobs and those sites; move them `pending → completed` with summary, filing nested photos and messages           |
| `field_ops_whatsapp_group`        | A WhatsApp envoy in groups (`system`)                    | Read every job that has a contractor and those sites; move them `pending → completed` with summary, filing nested photos and messages |
| `suspicion_review_automation`     | Review and contractor-link automations (`system`)        | Write photo facts once, backfill scenes, stamp an unchecked job once, link unassigned contractors, add reviews/findings               |
| `suspicion_resolution_automation` | The resolve automation (`system`)                        | Move an open finding `open → resolved` with `resolved_by` and `resolution`                                                            |

- **Contractors read a narrower `contractor` query** of each model. It omits the dispatch contact, photo facts, flags, review stamps and open-finding counts. Contractors have no grant on reviews, findings, or controller automations.
- **An envoy can file a photo only through a job update**, so each one keeps the message it came from.
- **In a direct message an envoy acts for the sender.** Under `field_ops_whatsapp` it reaches the jobs assigned to them, and their own policies join it: a controller reaches every job. An administrator's rights never join, so an administrator finds only jobs assigned to them. `field_ops_whatsapp` is a member policy because it names the sender; no team needs it.
- **In a group an envoy acts for nobody**, so `field_ops_whatsapp` finds nothing there. `field_ops_whatsapp_group` reads the `group` query of a job: the work order and its progress, without the charge, the contact it was sent to or any finding. A job with no contractor stays with the controllers.
- Rate limits per policy and the workspace theme live in [`src/+workspace.ts`](../src/+workspace.ts).

## Where the code is

| Path                                                              | What is there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/field_ops_controller/`                                   | **Dispatch**: the day's board and map (`+dispatch`), **Sites** (`+sites`), **Findings** triage queue (`+findings`), and lazy import sheet                                                                                                                                                                                                                                                                                                                                                      |
| `src/app/field_ops_contractor/`                                   | **Contractor Workspace**: **Dispatched jobs** (`+jobs`)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/data/model/sites/`                                           | The six models, each in its owner's folder with its record screen                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `src/data/custom_field/photo_source/`                             | Where a photo came from: an upload, or a message and its attachment                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/automation/`                                                 | `review_job_assignment_suspicion`, `link_contractor_assignments`, `suspicious_activity_logs_resolve`, `job_assignments_import_work_orders`, `site_handover`                                                                                                                                                                                                                                                                                                                                    |
| `src/service/<domain>/`                                           | Pure zero-dep domain services (`+service.ts`) with colocated TLA+ formal verification (`+verify.tla.ts`, `+<aspect>.verify.tla.ts`) run by `fuselage verify` and optional thin `ctx` I/O companions (`io.ts`): `dispatch` (`io.ts`, member resolution), `handover`, `photo_integrity`, `site_key`, `suspicion`, `suspicion_evidence`, `suspicion_review` (`io.ts`, inspection, JPEG downscaling, isolated scene backfill, batched AI turns, settlement), `work_orders` (`io.ts`, sheet import) |
| `src/data/model/sites/job_assignments/suspicion_reviews/basis.ts` | Review basis schema (without redundant `job` copy)                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/lib/`                                                        | UI-only components and formatting: `suspicion-panel.svelte` (job **Suspicion logs** with manual **Raise finding** and resolve sheets), `conversation.svelte` (**Conversation** tab), `evidence-basis.svelte`, `photo-dialog.svelte`, `format.ts`                                                                                                                                                                                                                                               |
