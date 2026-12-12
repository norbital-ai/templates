# CRM

![CRM application](docs/screenshots/application.webp)

CRM is a sales and client-delivery workspace that keeps leads, active clients, messages, meetings, proposals and signed agreements in one place. Most of the record fills itself in from the emails, chats, calendar invites and meeting recordings your team already works with.

[![Watch the CRM demo](https://img.youtube.com/vi/5VHe5NYPRqk/maxresdefault.jpg)](https://www.youtube.com/watch?v=5VHe5NYPRqk)

## What it does

### Messages and calendars file themselves

Your team keeps using WhatsApp, email and Google Calendar. Messages, voice notes, images and attachments from personal and shared accounts (Email, WhatsApp, Telegram, Slack and Discord) are matched to the right company and job into one shared timeline; anything flagged for review waits under **Tasks → Messages**, to be filed one by one or in bulk with **File to job**. Voice notes are transcribed automatically. Personal Google Calendar appointments sync two ways with the workspace and link straight to active client jobs.

### Meetings become notes, tasks and scope

Record a discovery call right in the browser or upload audio and video files. The workspace transcribes the call with speaker separation, writes structured meeting minutes and creates follow-up tasks. As messages, transcripts and files are filed to a project, its **Scope of Work** and customer profile update automatically with source links.

- Anything your team edits by hand is never overwritten when new messages or transcripts arrive.
- Contact voice recognition is optional and only runs after explicit consent is recorded.

### Lead research and outreach

Import leads from Excel, CSV or Apollo without creating duplicate companies. Every new lead is researched once against its website and public web sources with clickable citations, matched against your product catalogue with suggested **Potential projects** you can rank, keep or discard, and given an initial follow-up task. Qualified leads follow an automatic reminder cadence, and prospects join an outreach **cohort** in bulk with **Add to cohort**, to launch campaigns in Apollo and track replies and meetings booked.

### Agreements and client handoff

Draft agreements from your approved company templates, preview or export formatted PDFs, send them from the company mailbox and archive the signed copy.

- A lead moves to an active client only after a signed commitment agreement is uploaded.
- Signing freezes the agreed template version and commercial terms, and flags any later changes automatically.

## The apps

Two apps organize daily sales and delivery (**CRM**) and runtime setup (**Configuration**):

### CRM

| Page                | What it is for                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**       | Live counts of clients, leads, open and overdue tasks, alongside a calendar combining Google Calendar and task dates.                                                                                                                                                                                                                                                                                                           |
| **Leads & Clients** | Two tabs. **Companies**: the full directory, with lead import, bulk **Add to cohort** and document export. **Cohorts**: outreach batches with their replies and meetings. Each company holds details, contacts, cited web research, profile, and five tabs: **Jobs** (each job with SOW tables, **Activities**, **Documents**, **Files** and **Issues**), **Activities**, **Documents**, **Potential projects**, and **Tasks**. |
| **Tasks**           | Two tabs. **Tasks**: open sales follow-ups and meeting action items with owners, due dates, links to clients and jobs, and reminders. **Messages**: captured messages waiting to be filed to a job.                                                                                                                                                                                                                             |

### Configuration

| Page          | What it is for                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Products**  | Your catalogue of products and services, plus the **Seller & research focus** used to evaluate lead fit during research. |
| **Templates** | Reusable agreement, outreach email and research templates, A4 PDF previews and **Company signatory** legal details.      |
| **Sequences** | Multi-step email and call outreach sequences with live contact previews and Apollo **Outreach** campaign settings.       |

## Who can do what

- **Sales team** manages leads, clients, contacts, projects, meetings, tasks, products, sequences and outreach cohorts, and prepares, previews or emails agreements. They cannot reopen lost accounts, delete archived signed copies, change company legal details or publish new legal template versions.
- **Administrators** connect shared workspace channels and Apollo, maintain company legal and signatory details, publish new agreement templates, reopen lost accounts and remove mistaken signed uploads.

Each person connects their own WhatsApp, email and Google Calendar privately. Personal calendar entries stay visible only to their owner, and personal messaging accounts only pull in messages — outbound replies and documents always go through shared workspace channels. Shared accounts are connected under **Settings → Integrations → Connections**.

## Good to know

- **Human edits always win.** Automated scope and profile updates add new evidence without overwriting edits your team made by hand.
- **People confirm outreach and consent.** Launching Apollo campaigns always requires explicit confirmation, and speaker voice recognition requires recorded participant consent.
- **It manages sales and scope, not billing or e-signatures.** It prepares agreement PDFs, emails them and archives signed copies; external e-signature tools, invoicing and accounting stay separate.
- **You bring your own accounts.** Your Google, WhatsApp, email and Apollo accounts stay yours.

## For technical teams

- [Technical documentation](docs/README.md)
- [Architecture](docs/architecture.md)
- [Operator guide](docs/operator-guide.md)
- [Source reference](docs/source-reference.md)

The company follow-up interval is expressed in days. The one-day interval reads “Every day” and a longer interval includes the day count.
