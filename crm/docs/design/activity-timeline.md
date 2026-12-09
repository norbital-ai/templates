# Customer Activity Timeline & Document Surface Design

Mode: Operate. Scope: the company/contact/project record's **Activities** tab, typed activity creation, conversation slicing, meeting recordings, and A4 document rendering. This describes the current components in `src/`; the shared platform remains the visual authority.

## Behavior

### Activity Timeline & Conversation Slicing

Each company, contact, or project hub mounts a scoped `ActivityTimeline`, resetting its local expanded/archive state when scope changes. Timeline entries appear newest first, with timestamps, subjects, and activity kinds. The initial live query loads 50 activities (retaining evicted rows until a full page confirms removal); **Load older activities** fetches cursor-paginated pages of 50. Loading, empty, failed-first-page, and failed-pagination states display explicit text; read failures use an `alert` role.

`activitySlices` (`src/lib/activity-timeline.ts`) deduplicates activity IDs and processes records oldest first before ordering the resulting slices newest first. Messages with a `thread_key` share a slice only when `source_user`, `source_key`, and `thread_key` match, `project_id` matches the previous message in that conversation, and the gap between consecutive timestamps is at most 30 minutes. Project changes split the conversation; messages without `thread_key` remain individual entries. Non-message activities do not interrupt per-conversation grouping. The slice timestamp follows its latest message.

Conversation summaries show the first message subject, project name when present, and message count. Expanding a slice mounts `ConversationSlice`, showing messages oldest first with sender handle or subject, **Incoming** / **Outgoing** labels, local timestamp, **Details**, and **Reassign job** (which opens `FileActivitySheet`, backed by `activities_file`, to file manually). The same `FileActivitySheet` files messages from **CRM → Tasks → Messages**, one or many at once. Message bodies load individually as read-only Markdown. The first 20 messages render initially; **Show more messages** reveals 20 more from the loaded slice.

### Typed Activity Creation & Meeting Hub

Clicking **New activity** opens `ActivityCreate`, which prompts for one of three tailored creation flows:

1. **Recording:** Record locally via `MediaRecorder` (`meeting-capture.ts`, 32 kbps, 2 s chunks, 19.5 MiB cap) with **Pause**, **Resume**, and crash-safe IndexedDB draft persistence (`recording-store.ts`), or queue multiple audio/video files (≤ 20 MiB each), the first of which names an activity still without a subject. Unfinished drafts also surface an alert banner directly on the timeline. Saving creates the activity plus child `meeting_recordings` rows and automatically queues diarized transcription.
2. **Manual notes:** Lightweight form for call notes, observations, or summaries.
3. **Scheduled meeting:** Schedules a meeting with start/end timestamps or all-day dates, location, attendees, and opt-in **Email guests about this change**, syncing bidirectionally with the member's Google Calendar.

Non-message entries open their activity record; `meeting` and `recording` rows mount `MeetingActivity`. Once there is a recording or minutes, the record shows what was said beside what was made of it (one pane at a time on a phone); before that, its fields below the capture and upload controls:

- **Recordings** (left): capture and upload, then each recording's audio, transcription status, retry and delete, speaker contact pickers, `MeetingVoices` in-browser CAM++ voice identification, and speaker-labelled transcript.
- **Minutes** (right): written once transcription finishes (`meeting_notes`), with **Refresh minutes** in the header after naming speakers, above the activity's own fields. **Edit** opens those fields alone.
- **Action items** (a tab): linked `tasks` rows ordered by due date.

### Company, Job & Configuration Surfaces

A company record (`companies/+representation.svelte`) acts as the full customer hub: customer details, contacts, uploaded files, cited research, profile, and notes sit above five tabs — **Jobs** (`projects`), **Activities** (`ActivityTimeline`), **Documents** (`DocumentTab`), **Potential projects** (rank-reorderable with inline **Keep** / **Discard**), and **Tasks** (open by default) — each with inline creation sheets. A job record (`projects/+representation.svelte`) presents Scope of Work tables and capture rules above four tabs — **Activities**, **Documents**, **Files** (`project_documents`), and **Issues** (`issues` ordered by `raised_on: 'desc'`, with inline creation).

Configuration has three flat pages: **Products**, **Templates**, and **Sequences**. Related singletons open in sheets from their owning page: **Seller & research focus** from Products, **Company signatory** from Templates, and **Outreach** settings from Sequences. Personal and shared connections and per-connection classifier rules live in Fuselage's native `/connections` and **Settings → Integrations → Connections** views. **CRM → Leads & clients** holds **Companies** and **Cohorts** as tabs; **CRM → Tasks** holds **Tasks** and **Messages**.

## Visual Treatment

The timeline uses shared platform buttons, dialogs, record shells, and Markdown rendering. Section headings and summaries use compact 14px text; timestamps, kinds, and summary metadata use muted 12px text. Expanded messages use quiet top borders (`1px solid var(--color-border)`) and 14px body text with 1.6 leading.

`DocumentPaper` (mounted by `DocumentView`, which both hubs' **Documents** tabs and the export sheet of **Leads & clients** show, and by `template_documents/+representation.svelte`) separates standard `C&A:` cover blocks and two-column signature blocks from clauses, keeping controls outside the paper. A4 pages use 210mm × 297mm geometry with 25.4mm margins, 10pt Calibri/Carlito/Arial, 1.2 line spacing, and solid black table borders. At 640px and below the cover scales proportionately and body padding narrows. Custom documents without standard cover/signature markers render intact.

## Verification and Limits

- This document records inspected source only; see [Source Reference](../source-reference.md) for browser screenshots.
- The timeline slices currently loaded pages; fetching older pages can extend or regroup a slice. Conversation disclosure pagination reveals loaded messages rather than fetching full server threads; individual message bodies use separate reads.
- `DocumentPaper` is an A4 reading surface with `@media print` styling; faithful PDF export uses `documentForPdf()` + Pandoc/Typst via `ctx.preview_pdf` (`DocumentView`'s PDF) or `ctx.convert.document` (`send_message`).

## Source References

- `src/data/model/companies/+representation.svelte` and `src/data/model/companies/projects/+representation.svelte`
- `src/app/crm/+companies.page.svelte` and `src/app/crm/+tasks.page.svelte`
- `src/lib/ActivityTimeline.svelte` and `src/lib/activity-timeline.ts`
- `src/lib/ActivityCreate.svelte` and `src/lib/activity-create.ts`
- `src/lib/ConversationSlice.svelte` and `src/lib/FileActivitySheet.svelte`
- `src/data/model/companies/projects/activities/+representation.svelte` and `+model.ts`
- `src/lib/MeetingActivity.svelte`, `src/lib/MeetingVoices.svelte`, `src/lib/meeting-capture.ts`, and `src/lib/recording-store.ts`
- `src/lib/DocumentTab.svelte`, `src/lib/DocumentView.svelte`, `src/lib/DocumentPaper.svelte`, and `src/lib/document-layout.ts`
- `src/app/configuration/+app.ts`
