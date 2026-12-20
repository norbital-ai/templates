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

| Model                      | What one row is                                                                | May it change?                                                                |
| -------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `sites`                    | A place of work: one per address and unit                                      | Yes                                                                           |
| `job_assignments`          | One day's job at a site, `pending` or `completed`, and the member who holds it | Yes                                                                           |
| `photo_evidence`           | One photo on one job, where it came from, and what was found in it             | The file, job and source never. The facts are written once, by the inspection |
| `communication_logs`       | One message received about a job                                               | Never                                                                         |
| `suspicion_reviews`        | One AI review of a job's evidence, clear or not, with the facts it was shown   | Never                                                                         |
| `suspicious_activity_logs` | A finding (shown as **Suspicion logs**), raised by a review or a controller    | Closed once, with a conclusion                                                |

There is no contractor table. A contractor is a member of the workspace whose team holds the `field_ops_contractor` policy. A site or job with records under it cannot be deleted.

## Filing sites and jobs

- **One site per address.** A site's key comes from its address and unit: the postal code when there is one, otherwise the normalised address (`src/lib/site-key.ts`). A second site at the same key is refused with the first one's name. Every site needs a location.
- **Dispatch is naming a contractor.** Choose a member, or enter an email or phone number. If exactly one member matches, the job is linked and its dispatch time stamped. If none does, the job is still filed, and the board shows **No contractor linked**.
- **Completion** stamps its own time. A finding never changes a job's status.
- **Import.** `job_assignments_import_work_orders` checks the whole sheet, matches sites by code or key, skips jobs already filed, and writes the rest in one act. Rows for new sites without coordinates are returned, not written.

## From photo to finding

```mermaid
flowchart TD
  p[Photo filed in the app<br/>or through WhatsApp] --> i[inspect_photo_evidence]
  i -->|the host reads it| f[Facts: hash, duplicates, GPS distance,<br/>editing traces, quality]
  i -->|it cannot| u[Unreadable, with the reason]
  f --> r[review_job_assignment_suspicion]
  u --> r
  r --> j[One AI turn on the job,<br/>one for each look-alike pair]
  j --> v[A review row, always]
  j -->|something concrete| l[An open finding;<br/>every controller is told]
  l --> c[A controller resolves it]
```

1. **Inspection is calculated.** The host decodes each photo, and the template's rules set its flags: the same file on another job, a near-identical picture (a perceptual hash within 31 of 256 bits), GPS more than 500 m from the site, no GPS, editing software, a type or date that cannot be right, or under 640 × 480. A photo is claimed before it is inspected, so two runs never inspect it twice.
2. **Scene search finds re-shot photos** that a pixel hash cannot. An embedding of each photo is compared with those of other jobs, and at most two clear look-alikes are put forward.
3. **A review starts by itself** when a job or its evidence changes. A job with no photo or message waits without a model call. The model sees up to three photos, the job, the site, the photo facts and recent messages. Each look-alike pair gets its own turn with only those two pictures.
4. **The verdict is checked in code.** A suspicion counts only if it names a photo the model was shown, or a pair was judged to be the same scene. Anything else is recorded as clear.
5. **The review is stamped on the job.** Any later change clears the stamp, and the job is reviewed again. A review that failed is retried at the next even hour, UTC.

A controller closes a finding through `suspicious_activity_logs_resolve`, which records who started it. No policy lets a person write that field.

## Handover

`site_handover` writes three files for each selected site: a JSON bundle (`norbital.field_operations.interoperability.v2`) and a CSV each for its jobs and photos. They stay on the run, under the table, on the site's **Runs** and in **Command center → Queue**.

## Who may do what

The starting teams are in [`seed/public/sys_team.json`](../seed/public/sys_team.json). An administrator edits them in **Settings → Organization → Teams**.

| Policy                            | Held by                                                  | Allows                                                                                                             |
| --------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `field_ops_controller`            | Field Operations Controllers and Contractor (Controller) | Both apps, every site, job and photo, imports, reviews, handovers; raise and resolve findings                      |
| `field_ops_contractor`            | Contractor                                               | Contractor Workspace, only their own jobs and those sites; update status, charge, summary and location; add photos |
| `field_ops_whatsapp`              | The WhatsApp envoy                                       | Read sites and jobs; update any job's status and summary, filing the photos and messages it came with              |
| `suspicion_review_automation`     | The inspection and the review                            | Write photo facts once, stamp an unchecked job once, add reviews and findings                                      |
| `suspicion_resolution_automation` | The resolve automation                                   | Close an open finding                                                                                              |

- **Contractors read a narrower `contractor` output** of each model. It has no photo facts, flags, review stamp or open-finding count. They have no grant on reviews or findings.
- **The envoy can file a photo only through a job update**, so each one keeps the message it came from. In a group it acts under its own policy alone; in a direct message it also has the member's own rights.
- Rate limits per policy are in [`src/+workspace.ts`](../src/+workspace.ts).

## Where the code is

| Path                                                    | What is there                                                                                                                                          |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/app/field_ops_controller/`                         | **Dispatch**: the day's board and map, the import sheet, and **Sites**                                                                                 |
| `src/app/field_ops_contractor/`                         | **Contractor Workspace**: **Dispatched jobs**                                                                                                          |
| `src/data/model/sites/`                                 | The six models, each in its owner's folder with its record screen                                                                                      |
| `src/data/custom_field/photo_source/`                   | Where a photo came from: an upload, or a message and its attachment                                                                                    |
| `src/automation/`                                       | `inspect_photo_evidence`, `review_job_assignment_suspicion`, `suspicious_activity_logs_resolve`, `job_assignments_import_work_orders`, `site_handover` |
| `src/lib/photo-integrity.ts`                            | The rules that set a photo's flags                                                                                                                     |
| `src/lib/suspicion-review.ts`                           | Inspection, scene search, the AI turns and the verdict, with their limits as named constants                                                           |
| `src/lib/basis.ts`, `suspicion-evidence.ts`             | The facts stored with each review, and the look-alike photos read back from them                                                                       |
| `src/lib/dispatch.ts`, `site-key.ts`                    | Matching a contact to a member, and an address to a site                                                                                               |
| `src/lib/work-order-sheet.ts`                           | Reading an imported sheet                                                                                                                              |
| `src/lib/suspicion-panel.svelte`, `conversation.svelte` | A job's **Suspicion logs** and **Conversation** tabs                                                                                                   |
| `tests/`                                                | Access, import, handover, rules, review and its retry after a failed read                                                                              |
