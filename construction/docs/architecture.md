# How Construction Operations works

A contractor's project facts arrive in many places: site chats and emails, an IFC model, a P6 or Microsoft Project programme, PDF invoices. This workspace files them all under one project, prices them from one rate card, and keeps the contract, the programme and the cash position in step.

## The records

`projects` is the root. Most other records belong to a project and are deleted with it.

```mermaid
flowchart LR
  contacts["contacts<br/>(Business Partners)"]
  item_matrix["item_matrix<br/>(rate card)"]
  asset_mappings
  project_messages
  activities

  subgraph project [owned by one project]
    direction TB
    projects --> contracts
    projects --> commercial_documents
    projects --> adhoc_costs
    projects --> tasks
    projects --> project_files
    projects --> sustainability_logs
    projects -->|one each| cost_estimates
    contracts -->|variation orders| contracts
    contracts --> commercial_documents
    commercial_documents -->|PO, DO, invoice| commercial_documents
  end

  projects -->|client| contacts
  contracts --> contacts
  adhoc_costs -->|must name an item| item_matrix
  asset_mappings -->|priced as| item_matrix
  project_messages -->|routed to| projects
  activities -->|about| projects
```

| Model                  | What one row is                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `projects`             | A job: its client, dates, site, zones, regulatory details and one IFC model with the takeoff, summary and compliance result made from it                                 |
| `contracts`            | An agreement with the client (`upstream`) or with a subcontractor or supplier (`downstream`), or a variation order under another contract. Contract terms live only here |
| `commercial_documents` | A purchase order, delivery order, invoice, progress claim or credit note, money in or money out                                                                          |
| `adhoc_costs`          | A cost the model does not show, such as a crane or a permit                                                                                                              |
| `tasks`                | A programme activity or milestone. A `bim` task builds elements of the model; an `adhoc` task is any other work                                                          |
| `project_files`        | A drawing, specification or handover document, and its version                                                                                                           |
| `cost_estimates`       | The project's one priced takeoff                                                                                                                                         |
| `sustainability_logs`  | A period's site energy, water, haulage and waste                                                                                                                         |
| `activities`           | A dated note about a project, task, contract or partner                                                                                                                  |
| `contacts`             | A business partner, with the phone and email that route its messages                                                                                                     |
| `item_matrix`          | A rate: unit, price, waste and carbon factor, and which model elements it covers                                                                                         |
| `asset_mappings`       | Which rate a kind of model element is priced at. It is remembered across projects                                                                                        |
| `project_messages`     | A WhatsApp or email message, where it was routed and what it changed                                                                                                     |
| `sop_rules`            | One check models and estimates must pass                                                                                                                                 |
| `bim_settings`         | The takeoff's tolerances, size bands, densities and AI limits                                                                                                            |
| `report_templates`     | A version of a printed report's layout, in English or Chinese                                                                                                            |

Four custom fields hold structured values: `priced_lines` (contract and document lines), `bim_takeoff` (an estimate's lines), `bim_pin` (the model element a contract points at) and `project_zones` (a project's storeys and grid zones).

## What is locked, and when

| Record                 | Status path                                                                              | Locked                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `contracts`            | draft → under review → active → completed or terminated; a rejected one returns to draft | Price and terms from `under_review` on. A change to an active contract is a variation order                             |
| `commercial_documents` | draft → issued → verified → certified → paid; also disputed or cancelled                 | Lines and amounts once issued, everything but payment once certified, everything but attachments once paid or cancelled |
| `cost_estimates`       | draft → reviewed → baselined; void when the model changes                                | Everything but status and notes while `baselined`                                                                       |
| `adhoc_costs`          | draft → approved → incurred, or cancelled                                                | Price and quantity once incurred or cancelled                                                                           |
| `report_templates`     | draft → published                                                                        | Everything once published. A revision is a new version                                                                  |

Dates follow the status: activating a contract stamps its signed date, paying a document its paid date, starting or finishing a task its actual dates.

## From model to priced estimate

```mermaid
flowchart TD
  ifc[IFC file uploaded] --> takeoff[Browser measures it and<br/>stores the takeoff and pictures]
  takeoff --> recall{Asset seen before?}
  recall -->|yes| price[Commercial runs pricing]
  recall -->|no| sys1[System 1 picks a rate]
  sys1 -->|match| price
  sys1 -->|nothing fits| sys2[System 2 proposes a rate]
  sys2 --> approve[Commercial approves or rejects it]
  approve -->|next pricing| price
  price --> estimate[Draft estimate, carbon total<br/>and compliance checks]
```

1. **The browser reads the model; the server never parses IFC.** A worker streams the file (up to 250 MiB), and a geometry pass measures each element, drops duplicates, merges identical assets and pictures each unique one. The result is stored on the project as `bim_takeoff` and `bim_takeoff_views`.
2. **Storing a takeoff starts `analyze_bim_file`, which classifies and checks it.** Assets already in `asset_mappings` take their remembered rate. System 1 chooses a rate for the rest from the active, in-date `item_matrix` items in the project's currency. A choice below the minimum confidence in `bim_settings` is not used: the asset stays unpriced and is flagged for a quantity surveyor.
3. **Nothing fits?** System 2 proposes a new item. It is written through an approval that the teams holding `construction_commercial` decide, and it prices nothing until approved.
4. **Pricing.** Each item prices on its own basis: count, length, area, volume or weight, plus waste. A `derived` item (unmodelled rebar, formwork, paint) follows another item's quantity storey by storey. Contingency is added at the end.
5. **Checks.** Every active `sop_rules` row runs against the model and the estimate. `semantic_check` rules are judged by System 2 from the pictures.

The run has two phases, `prepare` (classify, propose, check) and `cost` (price). A stored takeoff runs `prepare` only. Commercial members and administrators price it with **Re-run classification** in the **BIM** tab, which runs both for them and `prepare` alone for everyone else who may edit the project; a decision on a proposal prices an existing estimate again. A baselined estimate refuses to be repriced until it is unlocked.

Project BIM lifecycle is tracked explicitly by `projects.bim_status` (`idle`, `pending_takeoff`, `analyzing`, `awaiting_review`, `ready`, `failed`), `projects.bim_revision` (matched against `cost_estimates.bim_revision`), and `projects.bim_error` (enforced non-null if and only if `bim_status === 'failed'`). Uploading another IFC file advances `bim_revision`, sets `bim_status` to `pending_takeoff`, clears the takeoff, summary and checks, and voids the estimate. Tasks keep their elements, because each is also remembered by its IFC GlobalId.

**What people do with it.** The project's **BIM** tab shows one 3D viewer beside five views. **Classify** corrects an asset by tapping it, and approves or rejects proposals. **Costing** edits quantities and rates. **Tasks** links elements to tasks. **Checks** lists rule results. **Carbon** shows embodied carbon and site logs. A correction here becomes the remembered rate (`source: qs`) and wins from then on.

The viewer converts IFC to fragments once, in a worker, and keeps them in the browser's cache. Its 3D libraries load from a CDN at pinned versions.

## Contracts, documents and cash

- **Every priced line names an `item_matrix` code.** `resolveCatalogLines` takes the unit and description from the rate card and refuses an unknown code. Money uses exact `BigDecimal` values, never floats. Clearing a contract's `lines` resets `contract_value` to `0.00` unless an explicit lump sum is provided.
- **Project boundaries and invariants.** Owned child records (`contracts`, `commercial_documents`, `tasks`, `adhoc_costs`, `cost_estimates`, `project_files`, `sustainability_logs`) cannot change `project_id` after creation. Foreign keys (`contracts.parent_contract_id`, `commercial_documents.contract_id`, `commercial_documents.parent_document_id`, `tasks.contract_id`) reject cross-project links and self-references. `sustainability_logs` enforces part-whole DB checks (`newater_m3 <= water_m3`, `waste_diverted_t <= waste_generated_t`, `waste_hazardous_t <= waste_generated_t`), `report_templates` enforces unique `(kind, locale, version)`, and `sop_rules`, `item_matrix`, and `bim_settings` validate rule compatibility, catalog links, and non-negative tolerances on write.
- **Convergent three-way matching.** `reconcileThreeWayMatchGroups` (`src/service/commercial_match/+service.ts`) computes one order-independent verdict for every active sibling sharing `(parent_document_id, doc_type)`: below the parent total is `partial`, equal is `matched`, above is `variance`, and unlinked or cancelled rows are `unmatched`. Every create, update, cancellation, batch edit, parent total change, or parent cancellation atomically updates all affected siblings in the same transaction. **Finance → Overview** warns when a project has any variance.
- **Due dates** come from the contract's payment terms, else the partner's.
- **Progress claims (tax-exclusive basis).** **Draft progress claim** runs `generate_payment_claim`: revised contract sum × leaf-task physical progress (excluding WBS summary parents whose `wbs_path` prefixes child tasks), less capped retention, less prior claims normalized strictly to tax-exclusive basis (`subtotal` for issued/verified claims and `certifiedNetOfTax(certified_amount, tax_rate)` for tax-inclusive certified/paid claims so GST is never double-deducted). When multiple active upstream base contracts diverge on retention or tax terms, callers must supply `contract_id`, which scopes both contract value and prior claims to that contract and its variations.
- **Cashflow & Budget** reconciles each rate-card code across client contract value, budget, commitment, delivery, invoicing and payment. Standalone purchase orders enter `po_committed`; approved and incurred ad-hoc costs remain committed (`draft` ad-hoc costs are excluded from committed and budget totals); lump-sum contracts and line-free documents aggregate into an explicit `UNALLOCATED` row so ledger totals reconcile to Finance Overview. Only standing documents (issued, verified, certified, paid) count.

## Messages to records

```mermaid
flowchart LR
  in[WhatsApp or email message] --> sync[sync_messages copies it]
  sync --> file[file_project_messages]
  file --> t[transcribe a voice note]
  t --> r{route}
  r -->|project found| x[System 2 extracts task updates, notes,<br/>draft variations and documents]
  r -->|unrelated| ig[ignored]
  r -->|unsure| att[Messages needing attention]
  x -->|failed| att
```

- A connection's classifier turns filing on or off and may carry guidance. Its import start decides how far back messages are read.
- Routing gives System 1 the message and up to 30 earlier messages of the same conversation. When it is unsure, a project named in the text, the partner's only project or the only active project decides.
- System 2 then reads each message once, with the same earlier messages, its PDFs, pictures and text files, and the project's open tasks and contracts. It answers in a fixed form, and code writes the answer in one transaction. An id it was not given is dropped.
- Filing runs under `construction_intake`. It can update tasks and add tasks, notes, draft variations and draft documents. It cannot change a project, an estimate, or a contract or document on file.
- When System 2 is unavailable or a write is refused, nothing of that message is filed and it waits under **Messages needing attention** with the reason.
- What was filed carries `source_message_id`, so a message's record lists what it changed.
- A message is filed again when someone assigns its project, retries it under **Messages needing attention**, adds its sender as a partner, or changes the connection's classifier. A person's own decision is never overridden.
- An extraction still unfinished after an hour is marked failed.

## Programme and Autodesk

Tasks nest by `wbs_path`: `3.1.2` sits under `3.1`. They come from three places:

| Source                                             | Sync                           | Direction                                                    |
| -------------------------------------------------- | ------------------------------ | ------------------------------------------------------------ |
| Primavera P6 `.xer`, MS Project `.xml`, Excel, CSV | `tasks.schedule_file`          | Import; export as a spreadsheet                              |
| Autodesk Construction Cloud schedule               | `tasks.autodesk_schedule`      | Reads every 30 minutes; sends back progress and actual dates |
| Autodesk Construction Cloud sheets                 | `project_files.autodesk_files` | Reads every 30 minutes; sends back title changes             |

A project takes part in the Autodesk syncs when its Autodesk project ID is filled in. Both `tasks.schedule_file` and `tasks.autodesk_schedule` preserve existing `baseline_range` on re-import, and `tasks.schedule_file` reports out-of-range `progress_pct` values as row findings. Autodesk reads deduplicate same-timestamp watermark siblings (`seenAtSince`) and skip local project queries when `local_unchanged` is true; outbound schedule writes send `If-Match` and reconcile via `GET`. **Programme & Tasks** shows the tasks as a timeline, table or board. Drag the timeline to a date, and its **BIM** button isolates the elements being built that day.

## Who may do what

Policies are in [`src/access_control/policy/`](../src/access_control/policy/). The starting teams are in [`seed/public/sys_team.json`](../seed/public/sys_team.json), and an administrator edits them under **Settings → Organization → Teams**.

| Policy                    | Extends                                            | Seeded team                 | Allows                                                                                                                                                                                                                                                                            |
| ------------------------- | -------------------------------------------------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `construction_read`       | —                                                  | Client & Consultant         | Open Operations and read every record                                                                                                                                                                                                                                             |
| `construction_delivery`   | `construction_read`                                | Delivery                    | Write projects, tasks, documents on file, activities, partners, site logs and messages; void an estimate by replacing the model, but write no price and none of the analysis results on a project; run the Autodesk syncs; open Configuration and connect personal WhatsApp/email |
| `construction_commercial` | `construction_read`                                | Commercial & QS             | Write contracts, commercial documents, ad-hoc costs, estimates, rates, rules, settings, report templates, partners and site logs; correct asset mappings; draft a claim; price the model; open Configuration and connect personal WhatsApp/email                                  |
| `construction_admin`      | `construction_delivery`, `construction_commercial` | Construction Administrators | Combines Delivery and Commercial & QS rights through `extends` under a single team policy                                                                                                                                                                                         |

Each team holds one member policy. Two more belong to the system (`audience: 'system'`): `file_project_messages` runs under `construction_intake`, and the other three automations and both Autodesk syncs under `construction_automation`.

## Where the code is

| Path                            | What is there                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/operations/`           | Pages **Projects** (with **Messages needing attention**) and **Business Partners**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/app/configuration/`        | Pages **Item matrix**, **BIM Compliance** (rules, takeoff profile) and **Report Templates**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/data/model/<model>/`       | Each model (`+model.ts`), its record screen (`+representation.svelte`) and its syncs. Project-owned models sit in `projects/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `src/data/model/projects/`      | Project tabs (`ProjectBimTab.svelte`, `BimAddItemSheet.svelte`, `BimTapActionCard.svelte`, `BimWorkbenchEmpty.svelte`, `ProjectFinanceTab.svelte`, `ProjectProgrammeTab.svelte`), download helper (`download.ts`) and IFC streaming Web Worker (`takeoff.worker.ts`)                                                                                                                                                                                                                                                                                                                                                                                                 |
| `src/data/custom_field/`        | The four custom fields and their editors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `src/automation/`               | `sync_messages`, `file_project_messages`, `analyze_bim_file`, `generate_payment_claim`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `src/integration/autodesk_acc/` | The Autodesk connection and watermark-deduplicating paginator (`paging.ts`). Its OAuth client is set in **Settings → Secrets** (`src/+secrets.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `src/lib/viewer/`               | The 3D viewer, fragment cache, browser WebGL geometry pass (`geometry-pass.ts`) and browser takeoff runner (`takeoff.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `src/service/<domain>/`         | Pure zero-dep domain services (`+service.ts`) with colocated TLA+ formal verification (`+verify.tla.ts`) run by `fuselage verify` and optional thin `io.ts` server adapters (`ai`, `bim_analysis`, `bim_classifier`, `bim_cleanup`, `bim_compliance`, `bim_config`, `bim_geometry`, `bim_organizer`, `bim_pricing`, `bim_reclassify`, `bim_remediation`, `bim_schema`, `bim_step`, `bim_takeoff`, `commercial_analytics`, `commercial_lines`, `commercial_match`, `conversations`, `dates`, `decimal`, `message_import`, `message_intake`, `project_cashflow`, `project_guards`, `project_zones`, `report_document`, `report_template`, `schedule_import`, `trades`) |
