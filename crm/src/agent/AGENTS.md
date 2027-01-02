# CRM source

## Invariants

- The documents of a company and of its jobs are `project_documents`: Google Docs by their link alone (`google_doc`, checked by `service/google_doc/+service.ts`), files and text. `lib/Documents.svelte` lists them and opens each in place, a Google Doc in Google's own editor. `write_meeting_document` has a system agent add each meeting to the ones marked `meeting_notes`. Source never names a Google Docs tool: the agent sees the ones an administrator connected.
- A company is a lead (`stage`) until a person makes it a client; only clients show as clients. One company per domain, one PIC per email.
- Personal connections and calendar sources are private to their owner.
- An activity is routed from a source message or calendar entry by its source identity; manual notes survive a re-route.
- Never invent a signature, a signing date or a commercial term.
- Cold outreach is authored only here: a `sequences` row is the template `launch_cohort` pushes to Apollo; the seller profile, research focus, potential-project prompt and first email's guidance live in the one `workspace_settings` row. A lead (contact and company) holds at most one active `cohort_members` row (partial unique constraints); a cohort's `done` releases it.
- Apollo is reached only through the `apollo` integration and its one active account; its saved contacts arrive only through the `apollo_contacts` sync, which `import_leads` plans into leads.
- Keep downstream client work within the customer hub (`companies/+representation.svelte` mounts Contacts, Research, Jobs, Activities, Documents, Potential projects, and Tasks; `projects/+representation.svelte` mounts Activities, Documents, and Issues); keep internal sync/matching keys (`apollo_sequence_id`, `apollo_field_id`, `email_key`, `phone_key`, `telegram_key`, `slack_key`, `discord_key`, `company_key`, `uen_key`) hidden from user-facing forms; load the `crm_acceptance` skill (`src/agent/skill/crm_acceptance/`) before changing apps or models or reporting whether a change works.
