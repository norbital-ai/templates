# CRM source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
apollo_contacts/
calendar_entries/
cohorts/
  cohort_members/
companies/
  contacts/
  potential_projects/
  projects/
    activities/
      meeting_recordings/
      meeting_speakers/
    issues/
    project_documents/
message_filing/
products/
sequences/
tasks/
workspace_settings/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps: `configuration`, `crm`
- Automations: `activities_file`, `classify_messages`, `import_leads`, `launch_cohort`, `meeting_notes`, `meeting_speakers_save_voice`, `refresh_job_capture_rules`, `remind_follow_ups`, `replay_calendar_activities`, `replay_message_routes`, `research_lead`, `send_message`, `sync_calendar_activities`, `sync_cohort`, `sync_messages`, `transcribe_meeting`, `update_requirements`, `write_meeting_document`
- Policies: `calendar_activities`, `calendar_import`, `crm`, `crm_system`, `front_desk`, `hq_automation`, `sales`
- Custom fields: none
- Integrations: `apollo`, `google_calendar` (and Fuselage's own workspace whatsapp, email, telegram, slack, discord, and members' own personal_whatsapp, personal_email)

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and direct-import `src/service/**/+verify.tla.ts` specs over pure `src/service/` services. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- The documents of a company and of its jobs are `project_documents`: Google Docs by their link alone (`google_doc`, checked by `service/google_doc/+service.ts`), files and text. `lib/Documents.svelte` lists them and opens each in place, a Google Doc in Google's own editor. `write_meeting_document` has a system agent add each meeting to the ones marked `meeting_notes`. Source never names a Google Docs tool: the agent sees the ones an administrator connected.
- A company is a lead (`stage`) until a person makes it a client; only clients show as clients. One company per domain, one PIC per email.
- Personal connections and calendar sources are private to their owner.
- An activity is routed from a source message or calendar entry by its source identity; manual notes survive a re-route.
- Never invent a signature, a signing date or a commercial term.
- Cold outreach is authored only here: a `sequences` row is the template `launch_cohort` pushes to Apollo; the seller profile, research focus, potential-project prompt and first email's guidance live in the one `workspace_settings` row. A lead (contact and company) holds at most one active `cohort_members` row (partial unique constraints); a cohort's `done` releases it.
- Apollo is reached only through the `apollo` integration and its one active account; its saved contacts arrive only through the `apollo_contacts` sync, which `import_leads` plans into leads. Pure outreach and lead-import planning logic is formally verified via `fuselage verify` (`src/service/outreach/+verify.tla.ts`, `src/service/leads/+verify.tla.ts`).
- Keep every visible string in both `src/i18n/+messages.ts` and `src/i18n/+zh.messages.ts`.
- Keep downstream client work within the customer hub (`companies/+representation.svelte` mounts Contacts, Research, Jobs, Activities, Documents, Potential projects, and Tasks; `projects/+representation.svelte` mounts Activities, Documents, and Issues); keep internal sync/matching keys (`apollo_sequence_id`, `apollo_field_id`, `email_key`, `phone_key`, `telegram_key`, `slack_key`, `discord_key`, `company_key`, `uen_key`) hidden from user-facing forms; load the `crm_acceptance` skill (`src/agent/skill/crm_acceptance/`) before changing apps or models or reporting whether a change works.

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- `README.md` and `docs/` — operator walkthrough and design detail.
