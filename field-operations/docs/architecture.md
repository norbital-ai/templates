# Field Operations — System Architecture & Inner Mechanisms

Technical architecture reference for the `field-operations` (`norbital-field-operations`) Fuselage
workspace. Every model, constraint, write callback, automation, formula, threshold, and policy
rule below is derived directly from `src/` and `migrations/physical.json`.

Workspace defaults (`src/+workspace.ts`):

- **Time zone / locale / languages / currency:** `Asia/Singapore`, `en-SG`, `['en', 'zh']`, `SGD`
- **Declared AI embedding models:** `['scene', 'default']`
- **Applications:** `field_ops_controller` (Dispatch), `field_ops_contractor` (Contractor Workspace)
- **Models:** 6 domain models in a single `sites`-rooted ownership hierarchy + 1 custom field (`photo_source`)
- **Automations:** 5 system-identity automations (0 cron declarations; event-effect, manual, and retry-scheduled)
- **Integrations:** none declared in source; WhatsApp uses Fuselage's built-in `whatsapp` channel paired to a runtime `sys_envoy` row holding `field_ops_whatsapp`

---

## 1. System Topology & Runtime Architecture

```text
+---------------------------------------------------------------------------------------------+
|                               CLIENT SURFACES & CHANNELS                                    |
+---------------------------------------+-----------------------------+-----------------------+
| Dispatch App (field_ops_controller)   | Contractor App              | Conversational Layer  |
| - +dispatch.page.svelte               | (field_ops_contractor)      | - Norbius (+agent.md) |
|   * Date-scoped Board (pending|done)  | - +jobs.page.svelte         |   uses signed-in      |
|   * Linked Board <-> Map Focus        |   * Role-scoped Table       |   member authority    |
|   * Live Site Map + Route Planner     |   * Keyword + /semantic     | - WhatsApp Channel    |
|   * Work-order Import Sheet           |     search (1536-dim)       |   sys_integration ->  |
|   * Suspicion Review                  |                             |   sys_envoy holding   |
| - +sites.page.svelte                  |                             |   field_ops_whatsapp  |
|   * Sites Table + Site Handover       |                             |                       |
|     action                            |                             |                       |
+---------------------------------------+-----------------------------+-----------------------+
| Record Hubs (+representation.svelte) & Shared UI (src/lib/*.svelte)                         |
| - sites: Form + single-site Handover + Upcoming Jobs + Activity History + Runs              |
| - job_assignments: Scope/Progress (unified member/contact picker)/Completion/Location       |
|   + multi-photo Upload Sheet + Conversation + SuspicionPanel (failed photos + RunStatus)    |
| - photo_evidence: Upload form + photo_source custom renderer (+renderer.svelte)             |
| - communication_logs (read-only) | suspicion_reviews (EvidenceBasis)                        |
| - suspicious_activity_logs: EvidenceBasis + Resolve Sheet (suspicious_activity_logs_resolve)|
+----------------------------------------------+----------------------------------------------+
                                               | PageFuselage queries, ctx.act, ctx.run
                                               v
+---------------------------------------------------------------------------------------------+
|                            FUSELAGE ENGINE & POLICY GATE (@norbital-ai/fuselage)                    |
|                                                                                             |
|  1. Rate Limiter (+workspace.ts limits: act / read / agent / envoys.receive)                |
|  2. Policy Gate: selects output (default | contractor), injects row WHERE predicates,       |
|     checks write field whitelist, runs custom policy verdicts                               |
|  3. Model Write Pipeline: transform() -> SQL commit + triggers -> post-commit effect()      |
|  4. Automation Runner (reserved system identity + declared policies + concurrency caps)     |
+------------------+-------------------------------------------+------------------------------+
                   |                                           |
                   v                                           v
+--------------------------------------------+  +---------------------------------------------+
|  POSTGRESQL + PGVECTOR + GIST + GIN        |  |  HOST FACILITIES (Host API Ports)           |
|  - 6 domain tables + system tables         |  |  - ctx.files.image  (decode, SHA-256, PDQ,  |
|  - HNSW vector(256) l2     (PDQ)           |  |                      EXIF, JPEG resize)     |
|  - HNSW vector(256) cosine (scene)         |  |  - ctx.files.meta   (byte size)             |
|  - HNSW vector(1536) cosine (job semantic) |  |  - ctx.files.put    (handover artifacts)    |
|  - GiST point              (sites, jobs)   |  |  - ctx.convert.ingest (CSV / XLS / XLSX)    |
|  - GIN tsvector + text[]   (search, flags) |  |  - ctx.ai.embed     (scene=256, default)    |
|  - Immutable fus_history + optimistic     |  |  - ctx.ai.sys_2.infer (multimodal 'default')|
|    revision checks                         |  |  - ctx.schedule / ctx.notify                |
+--------------------------------------------+  +---------------------------------------------+
```

### UI Capability Detection

Client pages adapt to the caller's policies and compiled catalog without duplicating routes:

- `+jobs.page.svelte` and `job_assignments/+representation.svelte` check `ctx.policies.includes('field_ops_controller')` to distinguish dispatchers/controllers from contractors (controlling the **New** job button, **Contractor** column, open-finding header badge, and **Suspicion logs** tab). Both contractors (on their own jobs) and controllers get the **Upload photo evidence** footer sheet whenever `ctx.catalog?.['photo_evidence']` grants `create` (`allow` or `conditional`), batching multi-file `FileInput` uploads into one `photo_evidence.create` act.
- `job_assignments/+representation.svelte` presents a unified **Contractor** field toggling between **Workspace member** (`Picker` on `sys_user`, writing `assignee_user_id` and clearing `assignee_contact`) and **Match by email or phone** (`Input` writing `assignee_contact` and clearing `assignee_user_id`, defaulting to contact mode when an existing record holds an unmatched `assignee_contact`).
- `+dispatch.page.svelte` links the **Board** and **Map** by one focus: a board card focuses its job and shows only its site on the map; a map pin focuses its site and shows only that site's jobs on the board. **Open** opens the focused record; clicking it again, **Show all**, or another day clears the focus. A job whose site is not on the map opens at once.
- The actions menus run `review_job_assignment_suspicion` and `site_handover` and follow the run under their toolbar; a site's handovers are on its record's **Runs** tab, and `suspicion-panel.svelte` follows the review it starts for its job.
- `src/lib/conversation.svelte` inspects `ctx.catalog?.['communication_logs']?.output === 'contractor'` and `ctx.catalog?.['photo_evidence']?.output === 'contractor'` so contractors query their named `contractor` output (with `source` provenance preserved and forensic flags omitted) while controllers query `default` with full provenance and flags.
- `src/lib/suspicion-panel.svelte` queries `or: [{ flags: { ne: [] } }, { inspection: { eq: 'failed' } }]` so unreadable photos (`inspection === 'failed'`) appear alongside flagged photos with a destructive **Unreadable** badge and their `inspection_failure_reason`.
- `conversation.svelte` merges `communication_logs` and `photo_evidence` chronologically, groups photo-only bursts from the same non-system sender within **2 minutes** on the same Singapore calendar day into one bubble, and uses `create_stick_to_bottom({ threshold: 24 })`.

---

## 2. Data Model, Ownership Hierarchy & Relational ER Diagram

Source folders under `src/data/model/` mirror logical ownership (`sites/job_assignments/...`). Physically, every parent-child foreign key enforces `ON DELETE RESTRICT` so historical evidence and reviews cannot be silently orphaned, while optional citations (`evidence_id`, `resolved_by`) use `ON DELETE SET NULL`.

```text
                       +--------------------------------------+
                       |               sys_user               |
                       |  (host member directory; email,      |
                       |   phone, phone_key, team, active)    |
                       +--------+--------------------+--------+
                                ^                    ^
                 ON DELETE      |                    | ON DELETE
                 RESTRICT       | assignee_user_id   | SET NULL (resolved_by)
                                | (optional)         |
+-------------------------------+------+             |
|                sites                 |             |
|--------------------------------------|             |
| PK  id : uuid                        |             |
| UQ  site_key : text (hidden)         |             |
| UQ  site_code : text?                |             |
|     name : text (derived)            |             |
| GiST location : point? (req on write)|             |
|     address, unit_number : text?     |             |
|     client_name : text?              |             |
|     house_type : enum?               |             |
|     floor_area_sqm : decimal(2)?     |             |
| GIN fus_search (name,addr,unit,     |             |
|     site_code,client_name)           |             |
+------------------+-------------------+             |
                   | 1                               |
                   | ON DELETE RESTRICT              |
                   v N                               |
+--------------------------------------+             |
|           job_assignments            |             |
|--------------------------------------|             |
| PK  id : uuid                        |             |
| FK  site_id -> sites (RESTRICT)      |             |
| FK  assignee_user_id -> sys_user?    |             |
| UQ  external_ref : text?             |             |
| UQ  source_message_id : text?(hidden)|             |
|     assignee_contact : text?         |             |
|     title, description : text        |             |
|     nature, summary : text?          |             |
| IDX scheduled_for : date             |             |
|     status : enum(pending|completed) |             |
|     dispatched_at, completed_at : ts?|             |
|     amount_charged : money?          |             |
| GiST location : point? + addr : text?|             |
| IDX suspicion_checked_at : ts?(hid)  |             |
| HNSW fus_embedding : vec(1536,cos)  |             |
+---+---------------+--------------+---+             |
    | 1             | 1            | 1               |
    | RESTRICT      | RESTRICT     | RESTRICT        |
    v N             v N            v N               |
+-------------------+  +-----------+----------+  +---+------------------------+
| communication_logs|  |    photo_evidence    |  |     suspicion_reviews      |
| (create-only)     |  | (provenance locked)  |  | (create-only audit ledger) |
|-------------------|  |----------------------|  |----------------------------|
| PK id : uuid      |  | PK id : uuid         |  | PK id : uuid               |
| FK job_assignment |  | FK job_assignment?   |  | FK job_assignment(RESTRICT)|
| UQ source_msg_id  |  |    (req on create)   |  | FK evidence_id -> photo    |
|    message : text |  | UQ source_key (hid)  |  |    (SET NULL, optional)    |
| IDX sent_at : ts  |  |    photo : file<=20M |  | UQ source_key (hid)        |
|    sender : text  |  |    source : custom   |  | UQ (job_assignment_id,     |
|    (hidden)       |  |      photo_source    |  |     basis_hash) NND        |
+-------------------+  | ST inspection (hid)  |  |    basis : json(REVIEW)    |
                       |    sha256? : text    |  |    suspicious : bool       |
                       | HNSW perceptual_emb  |  |    reason, model : text    |
                       |    vec(256, l2)      |  | IDX reviewed_at : ts       |
                       | HNSW scene_embedding |  +-------------+--------------+
                       |    vec(256, cos)?    |                | 1 (optional)
                       | GIN flags : enum[]   |                | ON DELETE RESTRICT
                       | GIN matched_ev_ids[] |                v N
                       +----------+-----------+  +-------------+--------------+
                                  ^              |  suspicious_activity_logs  |
                                  | SET NULL     |  (create + one-shot close) |
                                  +--------------+----------------------------|
                                    evidence_id  | PK id : uuid               |
                                                 | FK job_assignment(RESTRICT)|
                                                 | FK review_id? (RESTRICT)   |
                                                 | FK evidence_id? (SET NULL) |
                                                 | FK resolved_by? (SET NULL) +--+
                                                 | UQ source_key (hid)        |
                                                 |    origin: automation|human|
                                                 |    basis: json(SUSPICION)? |
                                                 |    reason : text           |
                                                 |    resolution : text?      |
                                                 | IDX resolved_at : ts?      |
                                                 +----------------------------+
```

### Custom Field: `photo_source` (`src/data/custom_field/photo_source/+custom_field.ts`)

Tagged union discriminated by `kind`:

- `{ kind: 'workspace_upload' }` — stamped automatically on direct `photo_evidence.create`.
- `{ kind: 'message', integration, conversation_id, message_id, attachment_id, sender_id, sent_at? }` — accepted only via nested `job_assignments.update.photo_evidence`. The validator rejects any `message` arm where `integration`, `conversation_id`, `message_id`, `attachment_id`, or `sender_id` trims to empty.

### Stored JSON Basis Schemas (`src/lib/basis.ts`)

- `REVIEW_BASIS` (`suspicion_reviews.basis`): tagged union `{ kind: 'review', assignment, job, site, photos[], candidates[], communications[] }`.
- `SUSPICION_BASIS` (`suspicious_activity_logs.basis`): tagged union with arm `review` (same schema as `REVIEW_BASIS`) or arm `human_judgement` (`{ kind: 'human_judgement', reason, evidence_id }`).

---

## 3. Site Identity, Contractor Linking & Job Lifecycle

`sites` and `job_assignments` do not use Fuselage `state` lock machines; instead, they enforce strict invariants through synchronous `transform` callbacks and post-commit `effect` hooks.

### 3.1 Site Normalization & Duplicate Prevention (`sites/+model.ts`, `src/lib/site-key.ts`)

```text
  sites.create / sites.update (batch of rows)
        |
        v
  [sites.update only] Nested job_assignments verbs?
        |-- verb not in ('create', 'link') --> REFUSE errors.site_files_jobs_only
        |
        v
  placed(writes, ctx):
    1. Resolve location (set.location ?? before.location)
       |-- location == null --> REFUSE errors.site_location_required (field: location)
    2. If location coordinates changed and set.address omitted -> reset address = null
    3. Resolve unit_number: set.unit_number ?? before.unit_number ?? regex /#[0-9]+-[0-9A-Z]+/i
    4. Derive name = address.trim() || "<lat>, <lng>"
    5. Compute site_key = siteKey(name, unit_number):
         UPPERCASE -> strip apostrophes -> non-[A-Z0-9#-] to space -> compact '#' & '-'
         -> pad single-digit floor (#5-12 -> #05-12)
         -> abbreviate AVENUE->AVE, ROAD->RD, STREET->ST, BLOCK->BLK, DRIVE->DR
         -> strip standalone "SINGAPORE" -> collapse spaces
         -> extract 6-digit postal code (if present) else full normalized location
         -> append normalized "#<unit>" (if present)
         Example: "12 Sample Avenue #5-12, Singapore 100012" --> "100012#05-12"
    6. Batch uniqueness: Set(keys).size < keys.length --> REFUSE errors.sites_share_address
    7. DB uniqueness check (sites WHERE site_key IN keys):
       |-- existing holder.id != before.id --> REFUSE errors.site_address_exists (create)
       |                                           or errors.site_address_taken  (update)
        |
        v
  COMMIT (unique constraints on site_key and site_code)
```

### 3.2 Job Assignment Dispatch, Completion & Re-Review Reset (`job_assignments/+model.ts`, `src/lib/dispatch.ts`)

```text
                 +------------------------------------------+
                 | job_assignments.create / .update         |
                 +--------------------+---------------------+
                                      |
      +-------------------------------+-------------------------------+
      | CREATE                                                        | UPDATE
      v                                                               v
  fields: external_ref, source_message_id,           Guard nested child writes:
          + 14 progress fields                       only verb == 'create' allowed on
      |                                              photo_evidence & communication_logs
      v                                              else REFUSE errors.assignment_files_only
  contactKeys(assignee_contact)                                       |
  - contains '@': [lowercase email]                                   v
  - else digits only:                                If assignee_contact is non-empty:
      8 digits       -> [d, "65"+d]                    re-resolve assignee_user_id via
      10 starting 65 -> [d, d.slice(2)]                memberByContact(sys_user, contact)
      other          -> [d]                            (exact 1 match -> id; else -> null)
  memberByContact() -> unique sys_user.id | null                      |
      |                                                               v
      v                                              reviewStamp = (only suspicion_checked_at)
  Compute create stamps (inline):                    Compute automatic stamps:
  - status = set.status ?? 'pending'                 - assignee_user_id != null &&
  - dispatched_at = set.dispatched_at                  before.dispatched_at == null &&
      ?? (assignee_user_id != null ? now : null)       set.dispatched_at === undefined
      |                                                  --> dispatched_at = ctx.now
      v                                              - after.status === 'completed' &&
  COMMIT                                               after.completed_at == null
      |                                                  --> completed_at = ctx.now
      v                                              - !reviewStamp
  create.effect:                                         --> suspicion_checked_at = null
    ctx.schedule(                                                     |
      'review_job_assignment_suspicion',                              v
      {}, { key: 'suspicion_review' })                              COMMIT
                                                                      |
                                                                      v
                                                     update.effect:
                                                     if any row clears suspicion_checked_at
                                                        (after == null && before !== null):
                                                       ctx.schedule(
                                                         'review_job_assignment_suspicion',
                                                         {}, { key: 'suspicion_review' })
```

Key design invariants:

- **Status vs. findings separation:** `status` (`pending` | `completed`) tracks only field work completion. Raising a suspicion finding never rolls back `status` or erases `completed_at`.
- **Unmatched contractor contact:** If `assignee_contact` matches zero or multiple `sys_user` rows, `assignee_user_id` is stored as `null` (never refused). The dispatch board flags such cards with a warning icon (`No contractor linked`).
- **Automatic re-evaluation:** Any operational update clears `suspicion_checked_at = null`, triggering `update.effect` to queue a fresh review. The review automation's own stamp write (`{ suspicion_checked_at: ctx.now }`) is detected via `reviewStamp` and does not re-trigger itself.

---

## 4. Finding Lifecycle (`suspicious_activity_logs`) & Immutability Guards

```text
  +-----------------------------------+        +-----------------------------------+
  | AUTOMATED PATH                    |        | HUMAN CONTROLLER PATH             |
  | (review_job_assignment_suspicion) |        | (field_ops_controller direct act) |
  | origin = 'automation'             |        | origin = 'human' (default)        |
  | requires: basis.kind === 'review' |        | forbids:  review_id != null       |
  |           review_id != null       |        | composes: basis = {               |
  |           (same job_assignment)   |        |   kind: 'human_judgement',        |
  +-----------------+-----------------+        |   reason, evidence_id }           |
                    |                          +-----------------+-----------------+
                    +---------------------+----------------------+
                                          |
                                          v
              +-------------------------------------------------------+
              | suspicious_activity_logs.create.transform             |
              | - Reject blank reason (errors.finding_reason_empty)   |
              | - Verify review_id & evidence_id belong to same job   |
              | - Compute source_key =                                |
              |     "<origin>:<job_assignment_id>:<sha256(basis)>"    |
              |   (UNIQUE constraint prevents duplicate findings)     |
              +---------------------------+---------------------------+
                                          |
                                          v
              +-------------------------------------------------------+
              | STATE: OPEN (resolved_at IS NULL)                     |
              | create.effect -> ctx.notify("Suspicion raised",       |
              |   to: [policy: field_ops_controller])                 |
              +---------------------------+---------------------------+
                                          |
                                          | Controller runs automation:
                                          | suspicious_activity_logs_resolve
                                          |   (policy: suspicion_resolution_automation;
                                          |    controllers hold no update grant)
                                          |   input: { finding: rows, resolution: text }
                                          |   resolved_by = ctx.trigger.actor.id (if member)
                                          v
              +-------------------------------------------------------+
              | suspicious_activity_logs.update.transform             |
              | update.fields: [resolution, resolved_at, resolved_by] |
              | - If before.resolved_at != null                       |
              |     --> REFUSE errors.finding_resolved                |
              | - If resolution blank OR resolved_at/by null          |
              |     --> REFUSE errors.finding_resolution_incomplete   |
              +---------------------------+---------------------------+
                                          |
                                          v
              +-------------------------------------------------------+
              | STATE: RESOLVED (TERMINAL & IMMUTABLE)                |
              | - No delete verb declared on model                    |
              | - Judgement fields (origin, basis, reason, review_id) |
              |   are outside update.fields                           |
              +-------------------------------------------------------+
```

---

## 5. Photo Filing, Forensic Inspection & Scene Backfill Pipeline

### 5.1 Two Filing Paths & Deterministic Provenance Key

```text
  PATH A: Workspace Upload (Controller/Contractor)  PATH B: WhatsApp / Message Report
  photo_evidence.create                             job_assignments.update
  fields: [job_assignment_id, photo]                layer: photo_evidence.create([photo,source])
  (`source` is NOT a create field here)             (`source` checked by photo_source field)
                |                                                   |
                v                                                   v
  source = { kind: 'workspace_upload' }             source = { kind: 'message', integration,
  source_key = "workspace:<photo.id>"                 conversation_id, message_id,
                |                                     attachment_id, sender_id, sent_at? }
                |                                   source_key = "<int>:<conv>:<msg>:<att>"
                +-------------------------+-------------------------+
                                               |
                                               v
  photo_evidence.create.transform:
  - Refuse if job_assignment_id == null (errors.photo_needs_assignment)
  - Born `inspection = 'pending'` (the state field's initial): no sha256, no perceptual or
    scene embedding, flags = [], matched_evidence_ids = [] (the `inspection_facts` check holds
    each state to exactly its facts)
  - Unique constraint on source_key guarantees redelivered attachments never duplicate
                                               |
                                               v
  photo_evidence.create.effect:
    ctx.schedule('inspect_photo_evidence', {}, { key: 'inspect_photo_evidence' })
```

### 5.2 Lease-Claimed Forensic Inspection (`inspect_photo_evidence` & `inspectPendingPhotos`)

Runs under `policies: ['suspicion_review_automation']` with `concurrency: { max: 1 }` and processes up to `INSPECTIONS_PER_RUN = 50` photos in `inspection` `pending` or `claimed` per invocation. A photo's inspection is a state field: `pending -> claimed -> inspected | failed` (`claimed` stamps `inspection_claimed_at`, `failed` stamps `inspection_failed_at`); only this policy holds the moves.

```text
  Query up to 50 photos WHERE inspection IN ('pending', 'claimed'),
  each with its job's site location (one read, nested relation layers)
        |
        v
  +-----------------------------------------------------------------------------------+
  | 1. OPTIMISTIC CLAIM LEASE (INSPECTION_CLAIM_LEASE = 10 min), one act for all      |
  |    claimed AND inspection_claimed_at > (ctx.now - 10 min) -> job in `held`, skip  |
  |    Else at read `revision`: pending -> { inspection: 'claimed' } (stamped);       |
  |      an abandoned claim -> { inspection_claimed_at: ctx.now }                     |
  |    On ActConflict (another run claimed first) -> every job in `held`, stop        |
  +-----------------------------------------+-----------------------------------------+
                                            | claimed revisions obtained
                                            v
  Per claimed photo, INSPECTIONS_AT_ONCE = 8 in flight (steps 2 and 4's read):
    +-----------------------------------------------------------------------------------+
    | 2. HOST IMAGE EXTRACTION: ctx.files.image(photo.photo)                            |
    |    |-- Failure --> clip reason <= 500 chars; record in failures[]                 |
    |    |               write { inspection: 'failed',                                  |
    |    |                       inspection_failure_reason: reason } at claimed rev     |
    |    |               (durably settled: never re-inspected, never blocks review)     |
    +-----------------------------------------+-----------------------------------------+
                                              | ImageFacts { sha256, pdq, fmt, w, h, exif }
                                              v
    +-----------------------------------------------------------------------------------+
    | 3. DETERMINISTIC SELF-FLAGS: imageFlags(facts, mime, ctx.now, site.location)      |
    |    - metadata_anomaly    : declared MIME != decoded format (ignoring '' and       |
    |                            'application/octet-stream') OR exif.taken_at > now+1d  |
    |    - edited_metadata     : exif.software matches /photoshop|lightroom|gimp|       |
    |                                                   snapseed|pixelmator/i           |
    |    - low_quality         : width < 640 OR height < 480                            |
    |    - missing_geolocation : exif.gps == null                                       |
    |    - location_mismatch   : exif.gps != null AND site.location != null AND         |
    |                            haversineMeters(gps, site) > 500 m (R = 6,371,000 m)   |
    +-----------------------------------------+-----------------------------------------+
                                              |
                                              v
    +-----------------------------------------------------------------------------------+
    | 4. CROSS-ASSIGNMENT PDQ SEARCH (Meta PDQ 256-bit binary vector)                   |
    |    embedding = hexToBinaryEmbedding(facts.pdq)   (64 hex chars -> 256 x {0, 1})   |
    |    Query photo_evidence index `pdq` (L2, limit 50):                               |
    |      Keep hits where $distance <= sqrt(31) (~5.568, i.e. Hamming <= 31),          |
    |      id != photo.id, job_assignment_id != own (only inspected photos are indexed) |
    |    - any foreign hit with hit.sha256 == facts.sha256 --> add `exact_duplicate`    |
    |    - any foreign hit with hit.sha256 != facts.sha256 --> add `visual_duplicate`   |
    |    - matched_evidence_ids = foreign.map(h => h.id)                                |
    +-----------------------------------------+-----------------------------------------+
                                              |
                                              v
    +-----------------------------------------------------------------------------------+
    | 5. BEST-EFFORT SCENE EMBEDDING, SCENE_BATCH = 4 photos per call,                  |
    |    SCENE_BATCHES_AT_ONCE = 4 calls in flight                                      |
    |    file = visible(ctx, photo): pass through jpeg|png|webp|gif, else host-derive   |
    |           JPEG via ctx.files.image(ref, { jpeg: { max_edge: 2048 } })             |
    |    ctx.ai.embed(files, { model: 'scene', dimensions: 256 })                       |
    |    (on error: log warning, scene_embedding = null; backfilled before review)      |
    +-----------------------------------------+-----------------------------------------+
                                              |
                                              v
    +-----------------------------------------------------------------------------------+
    | 6. COMMIT FACTS AT CLAIMED REVISION & WAKE REVIEWS                                |
    |    Write inspection: 'inspected', sha256, perceptual_embedding, scene_embedding,  |
    |    flags, matched_evidence_ids (one act for the run)                              |
    |    After loop: query settled jobs with suspicion_checked_at IS NULL               |
    |    -> ctx.schedule('review_job_assignment_suspicion', { ids: waiting })           |
    +-----------------------------------------------------------------------------------+
```

### 5.3 Scene Embedding Backfill (`backfillScenes`)

Before `review_job_assignment_suspicion` evaluates any assignment, it calls `backfillScenes(ctx)`:

- Queries up to `SCENE_BACKFILL_PER_RUN = 1000` rows where `inspection = 'inspected' AND scene_embedding IS NULL` (covers seeded photos or transient embed failures during inspection).
- Splits into chunks of `SCENE_BATCH = 4` images and runs up to `SCENE_BATCHES_AT_ONCE = 4` concurrent uninterruptible batches (`ctx.ai.embed(files, { model: 'scene', dimensions: 256 })`).
- **Fail-closed guarantee:** If any batch fails or returns a dimension other than `256`, the review automation immediately schedules a retry at `nextRetrySlot(ctx.now)` and returns cleanly with `failure_count` and `failures[]` (so staged retry timers commit atomically) **before** stamping any assignment checked, preventing a missing scene vector from hiding cross-assignment photo reuse.

---

## 6. Multimodal AI Suspicion Review & Pairwise Verification Engine

`review_job_assignment_suspicion` (`policies: ['suspicion_review_automation']`, `concurrency: { max: 1 }`) orchestrates inspection, scene backfill, and concurrent per-assignment inference (`REVIEWS_AT_ONCE = 6` uninterruptible fibers).

```text
  START review_job_assignment_suspicion(input: { ids?, assignment_id? })
    |
    +-> Step 1: inspectPendingPhotos(ctx)           [ratio 0.02]
    +-> Step 2: backfillScenes(ctx)                 [ratio 0.03]
    |           |-- failure -> schedule retry ('suspicion_retry') & return failures[] early
    +-> Step 3: keyset scan of unchecked assignments [ratio 0.05]
    |           (2-arg ctx.query, REVIEW_BATCH = 60 per batch, tally in sys_run.progress)
    |           Per batch: filter out assignments in inspection.held (another run is
    |           inspecting them); withEvidence(): one aggregate read keeps those with a
    |           photo or a message; a bare work order stays unchecked with no model call
    |
    v
  PARALLEL FAN-OUT per batch (concurrency = REVIEWS_AT_ONCE = 6, Effect.uninterruptible)
  Per unchecked assignment with evidence:
    +---------------------------------------------------------------------------------------+
    | A. LOAD FACTS (loadFacts)                                                             |
    |    - One read: site (name, location, house_type) + communication_logs + photo_evidence|
    |    - If any photo's inspection is still pending or claimed:                           |
    |        fail with AwaitingInspection -> increment counts.awaiting_inspection (no stamp)|
    |    - Fetch byte sizes via ctx.files.meta (bytes = -1 on failure -> no visual slot)    |
    +-------------------------------------------+-------------------------------------------+
                                                |
                                                v
    +---------------------------------------------------------------------------------------+
    | B. SCENE REUSE CANDIDATE NOMINATION (sceneCandidates + nominate)                      |
    |    - Uniformly sample up to MAX_PROBES = 64 chronological photos                      |
    |    - For each probe with scene_embedding (PROBES_AT_ONCE = 8 reads in flight):        |
    |        Query photo_evidence index `scene` (cosine, limit 12)                          |
    |        Keep foreign-job hits with $distance <= SCENE_MAX_COSINE (0.35)                |
    |    - nominate(): per probe, sort by distance; accept winner ONLY IF                   |
    |        (runnerUp.distance - winner.distance) >= SCENE_MIN_DISTINCTIVENESS (0.02)      |
    |        (filters out dense clusters of generic fixtures/doors)                         |
    |      Round distance to 3 decimals (BigDecimal, mode: 'half-ceil')                     |
    |      Keep closest MAX_CANDIDATES = 2 unique foreign photos                            |
    +-------------------------------------------+-------------------------------------------+
                                                |
                                                v
    +---------------------------------------------------------------------------------------+
    | C. VISUAL SAMPLE SELECTION (selectInferencePhotos)                                    |
    |    Exclude inspection = 'failed' and bytes === null.                                  |
    |    Budget: MAX_INFERENCE_IMAGES = 3 AND total bytes <= 4 MiB.                         |
    |    Priority order (deduplicated, then re-sorted chronologically):                     |
    |      1. preferred: own photos matched by nominated scene candidates                   |
    |      2. signalled: top MAX_SIGNAL_IMAGES = 2 photos with photoSignal > 0, where       |
    |           photoSignal = matched_evidence_ids.length * 8 + sum(SIGNAL_WEIGHT[flag])    |
    |           Weights: exact_duplicate=7, visual_duplicate=6, location_mismatch=5,        |
    |                    edited_metadata=4, metadata_anomaly=3, low_quality=2,              |
    |                    missing_geolocation=0                                              |
    |      3. temporal : [first, middle, last] chronological photos                         |
    |      4. remaining chronological photos                                                |
    +-------------------------------------------+-------------------------------------------+
                                                |
                                                v
    +---------------------------------------------------------------------------------------+
    | D. CANONICAL BASIS & PARALLEL MULTIMODAL INFERENCE (model: 'default')                 |
    |    basis = reviewBasis(facts); basisHash = sha256_hex(JSON.stringify(basis))          |
    |    attachedPairs = pairs where own in representatives & candidate.bytes <= 1 MiB      |
    |                                                                                       |
    |    Effect.all (concurrency: unbounded, mode: result):                                 |
    |      [1] MAIN JOB-SITE TURN                                                           |
    |          Prompt: job, site, attached photo list+flags, unattached flag counts,        |
    |                  <= 24 most recent messages (<= 800 chars each, total <= 48 KiB)      |
    |          Files : up to 3 representatives (host JPEG fallback <= 2048px if needed)     |
    |          Output: DECISION { suspicious: bool, reason: text, evidence_asset_name }     |
    |      [2..k] ISOLATED TWO-IMAGE PAIR TURNS (1 per attachedPair, prevents cross-wiring) |
    |          Prompt: PAIR_PROMPT (permanent landmark geometry only; ignore overlays/tools)|
    |          Files : [own.photo, candidate.photo]                                         |
    |          Output: PAIR_DECISION { same_scene: bool, reason: text }                     |
    +-------------------------------------------+-------------------------------------------+
                                                |
                                                v
    +---------------------------------------------------------------------------------------+
    | E. DETERMINISTIC VERDICT GATE (judge in suspicion-review.ts)                            |
    |    - Any failed pairTurn logs warning & propagates failure (assignment retried later)   |
    |    - Blank decision.reason -> fail with ReviewDecisionInvalid                           |
    |    - cited = representatives.find(p => assetName(p) === decision.evidence_asset_name) |
    |    - supported = decision.suspicious && cited != null                                 |
    |    - reused    = attachedPairs where pairTurn returned same_scene === true            |
    |    - suspicious = supported || reused.length > 0                                      |
    |      (Unsupported job-site suspicion without valid attached asset name is downgraded  |
    |       to suspicious=false with explicit audit note; pair prose is replaced with       |
    |       standardized reuse sentence; final reason clipped to 600 chars)                 |
    +-------------------------------------------+-------------------------------------------+
                                                |
                                                v
    +---------------------------------------------------------------------------------------+
    | F. IDEMPOTENT AUDIT & ATOMIC COMMIT                                                   |
    |    1. suspicion_reviews.create (source_key = "suspicion-review:<job>:<basisHash>")    |
    |       If ActRefused(code: 'unique'), ignore and query existing row by (job,basisHash) |
    |    2. If review.suspicious: query suspicious_activity_logs for same review_id OR any  |
    |       unresolved log on job -> status: 'suspicious' | 'suspicious_log_exists' |       |
    |       'suspicious_open_exists' (else 'clear' | 'clear_existing')                      |
    |    3. Single atomic ctx.act:                                                          |
    |       - [if status === 'suspicious'] suspicious_activity_logs.create (origin: auto)   |
    |       - job_assignments.update at read `revision`: { suspicion_checked_at: ctx.now }  |
    +---------------------------------------------------------------------------------------+
                                                |
                                                v
  POST-LOOP RETRY POLICY:
    If failures.length > 0 OR counts.awaiting_inspection > 0:
      ctx.schedule('review_job_assignment_suspicion', {},
                   { at: nextRetrySlot(ctx.now), key: 'suspicion_retry' })
      where nextRetrySlot = next even UTC hour (00:00, 02:00, ..., 22:00 UTC)
    Return { assignment_count, inference_count, failure_count: failures.length,
             counts, ...(failures.length > 0 ? { failures } : {}) }
    (Returning cleanly preserves staged retry schedules atomically.)
```

---

## 7. Work-Order Import & Site Handover Export Pipelines

### 7.1 Resilient Work-Order Import (`job_assignments_import_work_orders`)

Runs under `policies: ['field_ops_controller']`. Accepts CSV, XLS, or XLSX files up to **5 MiB** and **1 to 5,000 data rows**. Structural sheet errors refuse the whole sheet before writing; missing coordinates on some new-site rows are reported in `unlocated[]` while valid rows commit.

```text
  Upload file (CSV / XLS / XLSX <= 5 MiB)
        |
        v
  ctx.convert.ingest(file) --> decode IngestSheets --> take sheets[0]
        |
        v
  sheetRecords(sheet):
    - Lower-case & trim headers; trim cell values; drop blank cells & empty rows
    - Check row count in [1, 5000] else REFUSE errors.sheet_size
        |
        v
  decodeWorkOrders(records) [src/lib/work-order-sheet.ts]:
    - Verify required headers: ['site', 'scheduled_for', 'title']
    - Convert 1..6-digit Excel date serials -> ISO date (1899-12-30 + N days)
    - Decode every row against WORK_ORDER_ROW Schema (accumulating all errors)
    - Any decode error --> REFUSE errors.sheet_invalid (lists every faulty row/column)
        |
        v
  Structural Sheet Validation (before writing):
    - Check non-empty title, non-empty address/siteKey, no duplicate external_ref in sheet
    - If ANY structural problem recorded --> sort by row index and REFUSE first problem (0 rows written)
        |
        v
  Site Matching, Deduplication & Coordinate Partitioning:
    - Single batch ctx.query:
        * sites WHERE site_key IN keys OR site_code IN codes
        * job_assignments WHERE (site_id IN matched sites AND scheduled_for IN days)
                            OR external_ref IN refs
    - Pre-collect first valid WGS84 point per new site_key across the sheet
    - For each row:
        * Match site: byCode(row.site) ?? byKey(siteKey(addressOf(row), unitOf(row)))
          (explicit unit_number overrides embedded /#[0-9]+-[0-9A-Z]+/i; postal_code folded in)
        * Identity key = external_ref || sameWork(siteId | "new:"+key, day, normalizedTitle)
        * If identity already in `filed` set --> increment `skipped`, continue
        * If existing site: add identity to `filed`, queue in `onSites`
        * If new site: look up finite latitude in [-90, 90] & longitude in [-180, 180]
          - Missing/invalid -> append { row, title, site, scheduled_for } to `unlocated`
          - Valid -> add identity to `filed`, group job under `fresh.get(key)`
    - If created === 0 && skipped === 0 && unlocated.length > 0:
        * 1 row  -> REFUSE errors.sheet_site_unlocated
        * N rows -> REFUSE errors.sheet_all_sites_unlocated
        |
        v
  Single Atomic ctx.act (when newSites.length > 0 || onSites.length > 0):
    {
      'sites.create': newSites (each carrying nested `job_assignments`),
      'job_assignments.create': onSites
    }
    (Triggers sites.create.transform, job_assignments.create.transform [contractor linking],
     and job_assignments.create.effect [schedules suspicion review])
        |
        v
  Return { created, sites: fresh.size, skipped, unlocated }
  (import-work-orders.svelte, in the board's Import sheet, follows the run and lists the
   unlocated rows of the latest import.)
```

### 7.2 Site Handover Export (`site_handover`)

Runs under `policies: ['field_ops_controller']` for `ids: ref<sites>[]` (`min_items: 1`):

```text
  input: { ids: [site_id, ...] }
        |
        v
  ctx.query: sites            WHERE id IN ids (limit: ids.length)
  Batched ctx.query scans (durable accumulator, any number of rows):
    - job_assignments WHERE site_id IN ids
    - photo_evidence  WHERE job_assignment_id.site_id IN ids
                      fields: [job_assignment_id, photo, sha256 (none if unreadable),
                               flags, matched_evidence_ids]
        |
        v
  For each site (sanitized code = (site.name || site.id).replace(/[^a-z0-9_-]/gi, '_')):
    Transform points to WGS84 interoperability object:
      { geometry: { lat, lon }, formatted_address, type: 'Point', srid: 4326 }
    Emit 3 files via ctx.files.put(..., { for: 'site_handover' }):
      1. field_ops_<code>.json
           { schema: 'norbital.field_operations.interoperability.v2',
             site, job_assignments, photo_evidence }
      2. field_ops_<code>_job_assignments.csv   (RFC 4180, CRLF)
      3. field_ops_<code>_photo_evidence.csv    (RFC 4180, pipe-joined flags & matched IDs)
        |
        v
  Return { files } (downloadable from automation run output)
```

---

## 8. Access Control, Output Isolation & Rate-Limit Boundary

### 8.1 Teams-to-Policies & Authority Matrix

```text
  TEAMS (sys_team rows, seed/public/sys_team.json)      POLICIES (src/access_control/policy/)
  ------------------------------------------------      -------------------------------------
  field_ops_controllers  ("Field Operations Controllers") --+--> field_ops_controller
  contractor_controllers ("Contractor (Controller)")     ---+
  contractors            ("Contractor")                  ------> field_ops_contractor
  [runtime sys_envoy]    (WhatsApp Envoy)                ------> field_ops_whatsapp
  [system automations]   (inspect / review)              ------> suspicion_review_automation
  [system automation]    (resolve a finding)             ------> suspicion_resolution_automation

+---------------------+------------------+----------------+----------------+------------------+
| Resource            | field_ops_       | field_ops_     | field_ops_     | suspicion_review |
| / Capability        | controller       | contractor     | whatsapp       | _automation      |
+---------------------+------------------+----------------+----------------+------------------+
| Apps                | controller,      | contractor     | (none)         | (none)           |
|                     | contractor       |                |                |                  |
| Manual Automations  | review, handover | (none)         | (none)         | (none)           |
|                     | import, resolve  |                |                |                  |
+---------------------+------------------+----------------+----------------+------------------+
| sites               | R(default) C U D | R(contractor)  | R(default)     | R(default)       |
|                     |                  | own-job sites  |                |                  |
| job_assignments     | R(default) C U*D | R(contractor)  | R(default)     | R(default)       |
|                     | *all excl. stamp | OWN; U(6 prog  | U(status,comp, | U(checked_at     |
|                     | +nested photo/msg| flds,OWN verd) | summary+nested)|  once verdict)   |
| photo_evidence      | R(default) C U D | R(contractor)  | (via nested    | R(default)       |
|                     |                  | OWN_JOB;C(2fld,| job upd only)  | U(uninspected or |
|                     |                  | OWN_JOB)       |                | sceneless; moves)|
| communication_logs  | R(default) C     | R(contractor)  | C (direct &    | R(default)       |
|                     | (append-only)    | OWN_JOB        |  nested upd)   | UNCHECKED_JOB    |
| suspicion_reviews   | R(default)       | (NO ACCESS)    | (NO ACCESS)    | R(default) C     |
|                     |                  |                |                | UNCHECKED verd.  |
| suspicious_activity | R(default) C     | (NO ACCESS)    | (NO ACCESS)    | R(default) C     |
| _logs               | (resolve: own    |                |                | auto+UNCHECKED   |
|                     |  automation)     |                |                |                  |
| sys_user            | R(default)       | (dir via host) | R(directory)   | (none)           |
+---------------------+------------------+----------------+----------------+------------------+
| Rate Limits         | act:   600/min   | act:   600/min | act: 60/min    | act:   600/min   |
| (+workspace.ts)     | read:  600/min   | read:  600/min | envoys.receive:| read:  600/min   |
|                     | agent: 100/h     | agent: 100/h   |  30/min sender | agent: 500/h     |
|                     |                  |                | 300/min subj.  |                  |
+---------------------+------------------+----------------+----------------+------------------+
```

### 8.2 Structural Confidentiality & Single-Transition Verdicts

1. **Named Output Firewall (`contractor` vs. `default`):**
   - `sites.contractor` hides `site_key` and filters nested `job_assignments` to `OWN` (`assignee_user_id = actor.id`), so a contractor at a shared site never sees another contractor's visits.
   - `job_assignments.contractor` hides `external_ref`, `assignee_contact`, `source_message_id`, `suspicion_checked_at` and `open_findings`.
   - `photo_evidence.contractor` exposes only `['job_assignment_id', 'photo', 'source']` — hiding `inspection`, `sha256`, `perceptual_embedding`, `scene_embedding`, `flags`, `matched_evidence_ids`, and `inspection_*` fields structurally at the database/API boundary.
   - `communication_logs.contractor` hides `source_message_id`.
   - `suspicion_reviews` and `suspicious_activity_logs` declare only a `default` output and grant zero access to `field_ops_contractor` and `field_ops_whatsapp`.
2. **Custom Policy Verdicts:**
   - `field_ops_contractor` on `job_assignments.update` and `photo_evidence.create`: verifies the job is theirs (`assignee_user_id = actor.id`, `errors.job_not_yours`); a contractor files no messages.
   - `suspicion_review_automation` on `job_assignments.update`: permits only `suspicion_checked_at` and only when `before.suspicion_checked_at === null && set.suspicion_checked_at != null` (`errors.assignment_stamped_once`).
   - `suspicion_review_automation` on `photo_evidence.update`: admits only photos in `inspection` `pending`/`claimed`, or `inspected` without a scene (`errors.photo_already_inspected`), and holds the state's moves; the model's update transform lets a pending photo only be claimed, a claimed one only be reclaimed or settled, an inspected one take only its missing scene, and a failed one nothing, so facts and scene embeddings are each filled at most once.
   - `suspicion_resolution_automation` alone updates `suspicious_activity_logs`: `resolved_by` comes from the run's trigger, never from a typed value.
   - `suspicion_review_automation` on `suspicion_reviews.create` and `suspicious_activity_logs.create`: verifies every target assignment is still unchecked (`suspicion_checked_at IS NULL`), and on `suspicious_activity_logs.create` additionally enforces `origin === 'automation'` (`errors.review_automated_only`).
3. **WhatsApp Envoy Turn Authority:**
   - Configured at runtime as a private `sys_envoy` holding `field_ops_whatsapp`.
   - Group chats execute under `field_ops_whatsapp` alone (can update any existing assignment's `status`, `completed_at`, `summary`, and append nested `photo_evidence` + `communication_logs`).
   - Direct messages union `field_ops_whatsapp` with the linked member's team policies; unknown senders are refused.
   - Because `field_ops_whatsapp` grants no direct `photo_evidence.create`, photos can only enter through nested `job_assignments.update.photo_evidence`, ensuring message provenance (`source.kind = 'message'`) is always preserved.
