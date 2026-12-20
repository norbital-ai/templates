# CRM

![CRM application](docs/screenshots/application.webp)

CRM is a sales and client-delivery workspace that keeps leads, active clients, messages, meetings, proposals and signed agreements in one place. Most of the record fills itself in from the emails, chats, calendar invites and meeting recordings your team already works with.

[![Watch the CRM demo](https://img.youtube.com/vi/5VHe5NYPRqk/maxresdefault.jpg)](https://www.youtube.com/watch?v=5VHe5NYPRqk)

## What it does

### Messages and calendars file themselves

Your team keeps using WhatsApp, email and Google Calendar. Messages, voice notes, images and attachments from personal and shared accounts (Email, WhatsApp, Telegram, Slack and Discord) are matched to the right company and job on one shared timeline. Voice notes are transcribed automatically. A message that cannot be placed is tried again every few minutes; your team can also file it, alone or in bulk, with **File to job** under **Tasks → Messages**. Personal Google Calendar appointments sync two ways with the workspace and link to the client's active job.

### Meetings become notes, tasks and scope

Record a discovery call right in the browser or upload audio and video files. The workspace transcribes the call with speaker separation, writes structured meeting minutes and creates follow-up tasks. As messages, transcripts and files are filed to a project, its **Scope of Work** and customer profile update automatically with source links.

- Anything your team edits by hand is never overwritten when new messages or transcripts arrive.
- Contact voice recognition is optional and only runs after explicit consent is recorded.

### Lead research and outreach

Import leads from Excel, CSV or Apollo without creating duplicate companies. Once you have described what you sell, every new lead is researched once on its website and the public web, with clickable citations, and matched against your products. The research suggests **Potential projects** you can rank, keep or discard, and drafts a first outreach email from your template. Qualified leads always have a next follow-up, with reminders. Add prospects to an outreach **cohort** in bulk, launch it through Apollo, and track replies and meetings booked.

### Agreements and client handoff

Draft agreements from your approved company templates, preview or export formatted PDFs, send them from the company mailbox and archive the signed copy.

- A lead moves to an active client only after a signed commitment agreement is uploaded.
- The signed copy keeps the template version and commercial terms it was signed on, and the workspace says when either has changed since.

## The apps

### CRM

| Page                | What it is for                                                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**       | Counts of clients, leads, open and overdue tasks, and a calendar of your Google Calendar and task dates.                                                                                                        |
| **Leads & Clients** | Every company, with its contacts, research, jobs, activities, documents, potential projects and tasks, and the outreach **Cohorts**. Each job holds its scope of work, activities, documents, files and issues. |
| **Tasks**           | Sales follow-ups and meeting action items, with owners and due dates, and the **Messages** that can be filed to a job.                                                                                          |

### Configuration

| Page          | What it is for                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Products**  | Your catalogue of products and services, plus the **Seller & research focus** used to evaluate lead fit during research. |
| **Templates** | Reusable agreement, outreach email and research templates, A4 PDF previews and **Company signatory** legal details.      |
| **Sequences** | Multi-step email and call outreach sequences with live contact previews and Apollo **Outreach** campaign settings.       |

## Who can do what

- **Sales** manages leads, clients, contacts, jobs, meetings, tasks, products, sequences and outreach cohorts, and prepares and emails agreements. They cannot reopen a lost company, delete a signed copy, change your company's legal details or publish a template version.
- **Administrators** connect shared workspace channels and Apollo, maintain company legal and signatory details, publish new agreement templates, reopen lost accounts and remove mistaken signed uploads.

Each person connects their own WhatsApp, email and Google Calendar under **My connections**. Their calendar entries stay visible only to them. Personal accounts only bring messages in: replies and documents go out from the shared accounts an administrator connects under **Settings → Integrations → Connections**.

## Good to know

- **Human edits always win.** Automated scope and profile updates add new evidence without overwriting edits your team made by hand.
- **People start outreach and give consent.** A campaign goes out only when someone launches it, and Norbius asks before launching one. Voice recognition needs the speaker's recorded consent.
- **It manages sales and scope, not billing or e-signatures.** It prepares agreement PDFs, emails them and archives signed copies; external e-signature tools, invoicing and accounting stay separate.
- **You bring your own accounts and templates.** Your Google, WhatsApp, email and Apollo accounts stay yours. A new workspace has no templates or products: add yours first.

## Read more

- [Operator guide](docs/operator-guide.md): set it up, run it day to day, and fix what does not work.
- [Technical documentation](docs/README.md): install, check, test and build.
- [How it works](docs/architecture.md): the records, the main flows and where the code is.
