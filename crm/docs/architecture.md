# How the CRM works

Sales and delivery teams keep the same facts in email, chat, calendars and recordings, and then type them again into a CRM. Here, each captured message, meeting and file becomes an activity on the right company and job, and the research, scope of work and follow-ups are worked out from those activities. A person's edit always wins over a generated value.

## The records

```mermaid
flowchart LR
  companies["companies<br/>(lead → client)"]
  contacts["contacts<br/>(PICs)"]
  projects["projects<br/>(jobs)"]

  contacts --> companies
  projects --> companies
  potential_projects --> companies
  activities --> projects
  activities --> companies
  activities --> contacts
  activities --> meeting_recordings --> meeting_speakers
  meeting_speakers -->|who spoke| contacts
  tasks --> companies
  tasks --> projects
  issues --> projects
  project_documents --> projects
  signed_documents --> companies
  signed_documents --> projects
  signed_documents -->|signed on| template_documents
  cohort_members --> contacts
  cohort_members --> cohorts --> sequences
  calendar_entries -->|client events| activities
  apollo_contacts -->|import_leads| companies
```

| Model                | What one row is                                                                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `companies`          | A lead or a client: the same row at different stages. One per normalised name, web domain and registration number                                                           |
| `contacts`           | A person in charge (PIC) at a company, with the addresses and handles that identify their messages. One per email address                                                   |
| `projects`           | A job for a client: its scope of work, decisions and capture rules                                                                                                          |
| `activities`         | One thing that happened: a message, meeting, recording, call, note or milestone                                                                                             |
| `meeting_recordings` | An audio or video file on an activity, with its transcript. `meeting_speakers` holds each separated voice                                                                   |
| `tasks`              | Work to do. `kind: follow_up` is a sales follow-up, and only those send reminders                                                                                           |
| `issues`             | A delivery problem on a job                                                                                                                                                 |
| `project_documents`  | A file received for a job                                                                                                                                                   |
| `potential_projects` | An idea for a lead, which a person keeps, discards or ranks                                                                                                                 |
| `template_documents` | One version of an agreement, outreach email or research prompt. A change is a new version                                                                                   |
| `signed_documents`   | A signed copy, frozen with the template version and values it was signed on                                                                                                 |
| `sequences`          | The steps of an outreach campaign. `cohorts` is a batch of leads sent one sequence, and `cohort_members` each lead's progress in it                                         |
| `products`           | What you sell, and which leads it fits                                                                                                                                      |
| `calendar_entries`   | Every event read from a member's own Google Calendar, visible only to them                                                                                                  |
| `apollo_contacts`    | Apollo's saved contacts, as the hourly sync reads them                                                                                                                      |
| One-row settings     | `agreement_settings` (your legal details and signatory), `offering_settings` (what you sell and what to look for), `outreach_settings` (the project prompt and sender name) |
| `message_filing`     | How far captured message history has been filed                                                                                                                             |
| `notes`              | A read-only example note                                                                                                                                                    |

## Lead to client

```mermaid
stateDiagram-v2
  [*] --> lead
  lead --> qualified
  qualified --> lead
  lead --> lost
  qualified --> lost
  lost --> lead: administrator only
  lead --> client: signed commitment
  qualified --> client: signed commitment
  lost --> client: signed commitment
  client --> qualified: last commitment deleted
```

A company is a client exactly while it has a signed copy of a template marked `commitment`. Uploading one converts it in the same write; deleting the last one, which only an administrator may do, returns it to `qualified`. Any other move to or from `client` is refused.

## Where leads come from

- **Import.** `import_leads` reads a spreadsheet, or the Apollo contacts the hourly sync has just written. A company already on file by domain or name, and a contact already on file by email, is joined rather than created again.
- **Research.** A new company queues `research_lead`. With a research template, products or **Seller & research focus** set up, System 2 reads the company's site and the web once and writes cited findings, use cases, the PIC's angle and, when outreach settings exist, 3 to 5 potential projects. With an email template, a lead with no activity also gets a drafted first email as a follow-up task. Apollo fills in missing details when connected.
- **Follow-ups.** `remind_follow_ups` gives each qualified lead a follow-up, due `follow_up_days` after it was last touched. Owners are reminded the day before, on the day, one day late and three days late; the last also tells whoever created the task. Reminders go out at 09:00 in the owner's time zone, to the inbox and the workspace's connected channels.
- **Cohorts.** `launch_cohort` pushes a sequence to Apollo and enrols the cohort's members; `sync_cohort` reads back their progress. A contact or company is in at most one active cohort. Marking a cohort done releases its leads. A cohort holds at most 2,000 members, and Norbius asks before starting either run.

## Messages to activities

```mermaid
flowchart LR
  m[Captured message] --> s[sync_messages creates an activity<br/>and transcribes a voice note]
  s --> c[classify_messages asks System 1]
  c -->|a job, or the client in general| f[Filed to a company and job]
  c -->|unrelated| i[Ignored]
  c -->|unclear, but the job is evident| f
  c -->|unclear, or a stranger| p[Waits for review]
  p -->|a person files it| f
  f --> d[Scope and profile refreshed<br/>10 minutes later]
```

- **What is read.** Each connection's import start and **Auto-process messages** switch decide which messages are filed. Its **Guidance** tells the classifier what to keep.
- **How it is routed.** The sender is matched to a contact by email, phone, or Telegram, Slack or Discord handle. System 1 sees up to 30 earlier messages of the conversation, and a job's capture rules win over the connection's guidance. It also sees a group's name. A job or client it finds likely (0.6) is filed; what it is sure is unrelated (0.85) is ignored. Otherwise a job the message names, or the client's only open job, decides, and the rest waits for a person. While System 1 is unavailable, a message stays pending and is tried again every 5 minutes.
- **What follows.** When a filed message asks for a change to a record, one system agent makes the updates for the whole batch: contacts, deal stages, follow-ups and new project ideas. A job's scope, dates, fees and decisions come only from `update_requirements`, with their sources.
- **Replays.** A new or changed contact, a new job, a changed classifier or capture rule routes the affected messages again. A message a person filed (`activities_file`) is never moved.
- **Order.** New messages are filed as they arrive. Older history is filed in batches of 25 that always leave room for fresh messages.

## Meetings

1. A person records in the browser or uploads audio or video, up to 20 MiB a file. An unfinished recording is kept in the browser and survives a reload.
2. `transcribe_meeting` separates the speakers. `meeting_notes` writes the minutes and creates a task for each action item.
3. **Voice identification runs only in the browser.** The speaker model loads from a public host at a pinned commit and compares each voice with the company's contacts who have consented (all contacts, when the meeting has no company). A strong match is assigned; a weaker one is suggested. The server checks every automatic match again. The background policy cannot read voice profiles.

**Google Calendar** syncs both ways. Every event in a member's calendars is kept as a private `calendar_entries` row. One whose guests include a known contact becomes a meeting activity, filed to the client's job when there is exactly one active job. Editing a synced meeting writes it back; guests are emailed only when the editor asks. If Google's copy changed first, Google's wins.

## Scope of work and customer profile

Filed evidence queues `update_requirements` for the job and `research_lead` for the company, 10 minutes after the first new item, so a busy thread is read once. System 2 rewrites the job's overview, definitions, scope, data migration, milestones, tests, fees and decisions, and the company's industry, description and preferences. Every item cites its sources. An item a person wrote or edited is marked `manual` and kept (`src/lib/extracted.ts`).

## Agreements

No agreement text is stored. The preview, the PDF and the emailed copy are all rendered from the latest template version and the live records (`src/lib/documents.ts`). `send_message` refuses to send one while a required value is missing, and sends it from a workspace mailbox, never a personal one. Uploading the signed copy freezes the values. If a value or the template changes afterwards, the document says **Details changed since signing**.

## Who may do what

The base seed has one team, **Sales**, holding the `sales` and `crm` policies. Administrators edit teams in **Settings → Organization → Teams**.

| Policy                | Held by                     | Allows                                                                                                                                                                                                                                           |
| --------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `crm`                 | Sales, and some automations | Work every company, contact, job, activity, task, issue, product, sequence and cohort; upload signed copies; edit a template's drafting instructions. Not: reopen a lost company, delete a signed copy, change legal details, publish a template |
| `sales`               | Sales                       | Open both apps, read one's own calendar, connect personal WhatsApp, email and Google Calendar, and start 10 automations                                                                                                                          |
| `hq_automation`       | Background work             | Import, research, file, transcribe, extract, remind, send and run outreach. It reads contacts without their voice profiles                                                                                                                       |
| `calendar_import`     | The calendar read sync      | Write `calendar_entries`                                                                                                                                                                                                                         |
| `calendar_activities` | The calendar projection     | Create and cancel meeting activities                                                                                                                                                                                                             |
| `template_publishing` | Publishing a template       | Add a template version. Only an administrator may start it                                                                                                                                                                                       |

## Where the code is

| Path                              | What is there                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/crm/`                    | **Dashboard**, **Leads & clients** (Companies, Cohorts) and **Tasks** (Tasks, Messages)                                                                                                                                                                                                                                                                                                                                                                                                |
| `src/app/configuration/`          | **Products**, **Templates** and **Sequences**                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `src/data/model/companies/`       | The company record and everything under it: contacts, jobs, activities, meetings, documents, issues                                                                                                                                                                                                                                                                                                                                                                                    |
| `src/data/model/`                 | Tasks, cohorts, sequences, products, calendar, templates and settings                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/automation/`                 | 18 automations. Messages: `sync_messages`, `classify_messages`, `replay_message_routes`, `refresh_job_capture_rules`, `activities_file`, `send_message`. Meetings: `transcribe_meeting`, `meeting_notes`, `meeting_speakers_save_voice`. Calendar: `sync_calendar_activities`, `replay_calendar_activities`. Leads: `import_leads`, `research_lead`, `remind_follow_ups`, `launch_cohort`, `sync_cohort`. Scope and templates: `update_requirements`, `template_documents_new_version` |
| `src/integration/`                | `apollo` (the workspace's) and `google_calendar` (each member's own). Chat and email are Norbital's own connections                                                                                                                                                                                                                                                                                                                                                                    |
| `src/lib/ActivityTimeline.svelte` | The timeline on companies, contacts and jobs. Messages of one conversation and job at most 30 minutes apart show as one entry (`activity-timeline.ts`)                                                                                                                                                                                                                                                                                                                                 |
| `src/lib/MeetingActivity.svelte`  | The meeting screen, with `meeting-capture.ts` and `recording-store.ts` (recording) and `voice.ts` (voices)                                                                                                                                                                                                                                                                                                                                                                             |
| `src/lib/DocumentView.svelte`     | Agreement preview, PDF, sending and signed copies, with `documents.ts`, `document-layout.ts` and `DocumentPaper.svelte`                                                                                                                                                                                                                                                                                                                                                                |
| `src/lib/`                        | Also lead matching (`leads.ts`), reminders (`follow-ups.ts`), outreach (`outreach.ts`), and merging generated with manual values (`extracted.ts`)                                                                                                                                                                                                                                                                                                                                      |
| `tests/`                          | One suite per area, on the fixtures in `seed/test/`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
