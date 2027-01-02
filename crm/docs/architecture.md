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
  cohort_members --> contacts
  cohort_members --> cohorts --> sequences
  calendar_entries -->|client events| activities
  apollo_contacts -->|import_leads| companies
```

| Model                | What one row is                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `companies`          | A lead or a client: the same row at different stages. One per normalised name, web domain and registration number                                       |
| `contacts`           | A person in charge (PIC) at a company, with the addresses and handles that identify their messages. One per email address                               |
| `projects`           | A job for a client: its scope of work, decisions and capture rules                                                                                      |
| `activities`         | One thing that happened: a message, meeting, recording, call, note or milestone                                                                         |
| `meeting_recordings` | An audio or video file on an activity, with its transcript. `meeting_speakers` holds each separated voice                                               |
| `tasks`              | Work to do. `kind: follow_up` is a sales follow-up, and only those send reminders                                                                       |
| `issues`             | A delivery problem on a job                                                                                                                             |
| `project_documents`  | A document of a company or a job: a linked Google Doc, a file or text                                                                                   |
| `potential_projects` | An idea for a lead, which a person keeps, discards or ranks                                                                                             |
| `sequences`          | The steps of an outreach campaign. `cohorts` is a batch of leads sent one sequence, and `cohort_members` each lead's progress in it                     |
| `products`           | What you sell, and which leads it fits                                                                                                                  |
| `calendar_entries`   | Every event read from a member's own Google Calendar, visible only to them                                                                              |
| `apollo_contacts`    | Apollo's saved contacts, as the hourly sync reads them                                                                                                  |
| `workspace_settings` | One-row workspace settings: seller profile, research focus, potential-project prompt, first-email guidance, sender name and Apollo custom-field mapping |
| `message_filing`     | How far captured message history has been filed                                                                                                         |

## Lead to client

```mermaid
stateDiagram-v2
  [*] --> lead
  lead --> qualified
  qualified --> lead
  lead --> lost
  qualified --> lost
  lost --> lead: administrator only
  lead --> client
  qualified --> client
  lost --> client
  client --> qualified: administrator only
```

A company becomes a client when a person says so: `stage` is an ordinary field, and nothing else moves a company to `client`. A new company always starts as a lead.

## Where leads come from

- **Import.** `import_leads` reads a spreadsheet, or the Apollo contacts the hourly sync has just written. A company already on file by domain or name, and a contact already on file by email, is joined rather than created again.
- **Research.** A new company queues `research_lead`. System 2 reads the company's site and the web once and writes cited findings, use cases, the PIC's angle and, when a project prompt is configured in **Settings**, 3 to 5 potential projects. **Products** and **Settings** say what to judge the fit against; neither is required. A lead with no activity also gets a drafted first email as a follow-up task, written from the **Settings** email guidance, or from a neutral default while none is saved. Apollo fills in missing details when connected.
- **Follow-ups.** `remind_follow_ups` gives each qualified lead a follow-up, due `follow_up_days` after it was last touched, and schedules the next one automatically when a qualified lead's open follow-up is closed. Owners are reminded the day before, on the day, one day late and three days late; the last also tells whoever created the task. Reminders go out at 09:00 in the owner's time zone, to the inbox and to the channels each person has switched on.
- **Cohorts.** `launch_cohort` pushes a sequence to Apollo and enrols the cohort's members; `sync_cohort` reads back their progress. A contact or company is in at most one active cohort. Marking a cohort done releases its leads. A cohort holds at most 2,000 members, and Norbius asks before starting either run.

## Messages to activities

```mermaid
flowchart LR
  m[Captured message] --> s[sync_messages creates an activity<br/>and attaches voice notes to meeting_recordings]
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
- **What follows.** When a filed message asks for a change to a record, one optional system agent (`key: 'intake'`) makes the updates for the whole batch: contacts, follow-ups and new project ideas. Under `hq_message_classifier` it can change nothing else: no company, job, cohort or setting. Classification stays committed even if system agents are disabled or capped; transient agent failures retry only the intake task with bounded backoff. A job's scope, dates, fees and decisions come only from `update_requirements`, with their sources.
- **Replays.** A new or changed contact, a new job, a changed classifier or capture rule routes the affected messages again. A message a person filed (`activities_file`) is never moved.
- **Order.** New messages are filed as they arrive. Older history is filed in batches of 25 that always leave room for fresh messages.

## Meetings

1. A person records in the browser or uploads audio or video, up to 20 MiB a file. An unfinished recording is kept in the browser and survives a reload.
2. `transcribe_meeting` separates the speakers. `meeting_notes` writes the minutes (summary, decisions, requirements), creates a task for each action item and starts `write_meeting_document`.
3. **Voice identification runs only in the browser.** The speaker model loads from a public host at a pinned commit and compares each voice with the company's contacts who have consented (all contacts, when the meeting has no company). A strong match is assigned; a weaker one is suggested. The server checks every automatic match again. The background policy cannot read voice profiles.

**Google Calendar** syncs both ways. Every event in a member's calendars is kept as a private `calendar_entries` row. One whose guests include a known contact becomes a meeting activity, filed to the client's job when there is exactly one active job. Editing a synced meeting writes it back; guests are emailed only when the editor asks. If Google's copy changed first, Google's wins.

## Scope of work and customer profile

Filed evidence queues `update_requirements` for both the job (`{ project }`) and the customer (`{ company }`), 10 minutes after the first new item, so a busy thread is read once. System 2 rewrites the job's overview, definitions, scope, data migration, milestones, tests, fees and decisions, and the company's industry, description and preferences. Every item cites its sources. An item a person wrote or edited is marked `manual` and kept (`src/service/extracted/+service.ts`).

## Google Docs

The documents of a company and of its jobs are `project_documents` rows: a Google Doc by its link (`google_doc`), a file or text. Of a Google Doc only the link is stored, and a write is refused unless it names one (`src/service/google_doc/+service.ts`). The **Documents** tab lists them and opens each in place (`src/lib/Documents.svelte`); a Google Doc opens in its own editor (on a small or touch screen only when asked, beside a link to Google Docs), so Google decides who may read and edit it, by the Google account signed in to the browser.

After a meeting's minutes are written, `write_meeting_document` takes the job's Google Docs marked `meeting_notes`, or else the company's own, and ends there when none is. The page marks the first one linked. For each it starts one system agent that reads the document, adds a dated section for the meeting and reads it back. Source names no Google Docs tool: the agent uses the ones an administrator connected. An agent nobody attends can use only an MCP connection on the workspace's account whose **Allowed policies** name `meeting_document_writer`, and only its tools set to **Allow**. So the run first reads the connections: with none the agent could use, it starts no agent and sends one notice, once, to the meeting's owner or else to the holders of `sales`. An agent that cannot read or change the document leaves a follow-up on the meeting saying why. The minutes stay on the meeting either way.

## Who may do what

The base seed has one team, **Sales**, holding the single member policy `sales` (which `extends: ['crm']`). Administrators edit teams in **Settings → Organization → Teams**.

| Policy                    | Held by                                             | Allows                                                                                                                                                                       |
| ------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crm`                     | Inherited by `sales` via `extends`                  | Work every company, contact, job, activity, task, issue, product, sequence and cohort; move a company to client. Not: reopen a lost company, move a client back to qualified |
| `sales`                   | Sales (`extends: ['crm']`)                          | Admitted to both apps, reads own calendar, connects personal WhatsApp, email and Google Calendar, and starts the desk automations                                            |
| `crm_system`              | Filing & meeting automations (`system`)             | System-audience counterpart for `activities_file`, `meeting_notes` and `meeting_speakers_save_voice`                                                                         |
| `hq_automation`           | Background work (`system`)                          | Import, research, capture, transcribe, extract, remind, send and run outreach. It reads contacts without their voice profiles                                                |
| `hq_message_classifier`   | `classify_messages` and its intake agent (`system`) | File a message. Add and update contacts, follow-ups and project ideas. It reads companies, jobs, cohorts and settings, and changes none                                      |
| `meeting_document_writer` | `write_meeting_document` and its agent (`system`)   | Read a meeting's minutes and its linked Google Docs, use the Google Docs connection that names it, and add one follow-up when a document cannot be written                   |
| `calendar_import`         | The calendar read sync (`system`)                   | Write `calendar_entries`                                                                                                                                                     |
| `calendar_activities`     | The calendar projection (`system`)                  | Create and cancel meeting activities                                                                                                                                         |
| `front_desk`              | A customer-facing envoy (`system`)                  | Answer people outside the team. It reads no records                                                                                                                          |

## Where the code is

| Path                              | What is there                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/app/crm/`                    | **Dashboard**, **Leads & clients** (Companies, Cohorts) and **Tasks** (Tasks, Messages)                                                                                                                                                                                                                                                                                                                                                                            |
| `src/app/configuration/`          | **Products**, **Sequences** and **Settings**                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `src/data/model/companies/`       | The company record and everything under it: contacts, jobs, activities, meetings, files, issues                                                                                                                                                                                                                                                                                                                                                                    |
| `src/data/model/`                 | Tasks, cohorts, sequences, products, calendar and settings                                                                                                                                                                                                                                                                                                                                                                                                         |
| `src/automation/`                 | 18 automations. Messages: `sync_messages`, `classify_messages`, `replay_message_routes`, `refresh_job_capture_rules`, `activities_file`, `send_message`. Meetings: `transcribe_meeting`, `meeting_notes`, `write_meeting_document`, `meeting_speakers_save_voice`. Calendar: `sync_calendar_activities`, `replay_calendar_activities`. Leads: `import_leads`, `research_lead`, `remind_follow_ups`, `launch_cohort`, `sync_cohort`. Scope: `update_requirements`   |
| `src/integration/`                | `apollo` (the workspace's) and `google_calendar` (each member's own). Chat and email are Norbital's own connections                                                                                                                                                                                                                                                                                                                                                |
| `src/lib/ActivityTimeline.svelte` | The timeline on companies, contacts and jobs. Messages of one conversation and job at most 30 minutes apart show as one entry (`src/service/activity_timeline/+service.ts`)                                                                                                                                                                                                                                                                                        |
| `src/lib/MeetingActivity.svelte`  | The meeting screen, with `recording-capture.svelte.ts` and `recording-store.ts` (recording) and `voice.ts` (voices)                                                                                                                                                                                                                                                                                                                                                |
| `src/lib/Documents.svelte`        | The **Documents** tab of companies and jobs, with `GoogleDoc.svelte` (Google's own editor)                                                                                                                                                                                                                                                                                                                                                                         |
| `src/lib/`                        | UI-only components (`ActivityCreate.svelte`, `CalendarSchedule.svelte`, `ConversationSlice.svelte`, `FileActivitySheet.svelte`, `MeetingVoices.svelte`, `ResearchView.svelte`, `RunProgress.svelte`) and browser capture/voice adapters (`recording-capture.svelte.ts`, `recording-store.ts`, `voice.ts`)                                                                                                                                                          |
| `src/service/<domain>/`           | Pure zero-dep domain services (`+service.ts`) with colocated TLA+ formal verification (`+verify.tla.ts`) run by `fuselage verify` and optional thin `ctx` I/O companions (`io.ts`): `activity_timeline`, `ai`, `calendar` (`io.ts`), `conversations` (`io.ts`), `customer` (`io.ts`), `evidence` (`io.ts`), `extracted`, `follow_ups` (`io.ts`), `google_doc`, `leads` (`io.ts`), `message_import` (`io.ts`), `outreach` (`io.ts`), `research`, `routing`, `voice` |
