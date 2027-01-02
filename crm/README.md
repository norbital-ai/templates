# CRM

![CRM application](docs/screenshots/application.webp)

CRM is a sales and client-delivery workspace that keeps leads, active clients, messages, meetings and Google Docs in one place. Most of the record fills itself in from the emails, chats, calendar invites and meeting recordings your team already works with.

[![Watch the CRM demo](https://img.youtube.com/vi/5VHe5NYPRqk/maxresdefault.jpg)](https://www.youtube.com/watch?v=5VHe5NYPRqk)

## What it does

### Messages and calendars file themselves

Your team keeps using WhatsApp, email and Google Calendar. Messages, voice notes, images and attachments from personal and shared accounts (Email, WhatsApp, Telegram, Slack and Discord) are matched to the right company and job on one shared timeline. Voice notes are transcribed automatically. Messages whose classifier was unavailable retry automatically; unclear messages wait under **Tasks → Messages** until someone files them, alone or in bulk, with **File to job** (or adds the missing contact or job). Personal Google Calendar appointments sync two ways with the workspace and link to the client's active job.

### Meetings become notes, tasks and scope

Record a discovery call right in the browser or upload audio and video files. The workspace transcribes the call with speaker separation, writes structured meeting minutes and creates follow-up tasks. When the job or company has a Google Doc for meeting notes, Norbius also adds the meeting to it. As messages, transcripts and files are filed to a project, its **Scope of Work** and customer profile update automatically with source links.

- Anything your team edits by hand is never overwritten when new messages or transcripts arrive.
- Contact voice recognition is optional and only runs after explicit consent is recorded.

### Lead research and outreach

Import leads from Excel, CSV or Apollo without creating duplicate companies. Every new lead is researched once on its website and the public web, with clickable citations, and matched against your products once you have added them. The research drafts a first outreach email from your guidance and, once outreach is set up, suggests **Potential projects** you can rank, keep or discard. Qualified leads always have a next follow-up, with reminders. Add prospects to an outreach **cohort** in bulk, launch it through Apollo, and track replies and meetings booked.

### Your Google Docs, inside the workspace

Link the Google Docs of a company or a job in its **Documents** tab, beside its files, and open any of them in place. It is Google's own editor, so you read and edit a document beside the client's record without leaving the workspace. On a phone or a tablet the document opens in Google Docs, with a preview in the record if you ask for it.

- After each recorded meeting, Norbius adds a dated section to the document you chose for meeting notes: who met, a summary, the decisions, the requirements heard and the next steps.
- When it could not, the meeting's owner gets a notice that says what to connect or check.
- The workspace keeps the link, not a copy. Google decides who may open and edit the document.

## The apps

### CRM

| Page                | What it is for                                                                                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**       | Counts of clients, leads, open and overdue tasks, and a calendar of your Google Calendar and task dates.                                                                                                 |
| **Leads & Clients** | Every company, with its contacts, research, jobs, activities, documents, potential projects and tasks, and the outreach **Cohorts**. Each job holds its scope of work, activities, documents and issues. |
| **Tasks**           | Sales follow-ups and meeting action items, with owners and due dates, and the **Messages** that can be filed to a job.                                                                                   |

### Configuration

| Page          | What it is for                                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Products**  | Your catalogue of products and services used to evaluate lead fit during research.                                                      |
| **Sequences** | Multi-step email and call outreach sequences with live contact previews.                                                                |
| **Settings**  | Workspace-wide seller profile, research focus, first-email guidance, potential project prompt, sender name and Apollo variable mapping. |

## Who can do what

- **Sales** manages leads, clients, contacts, jobs, meetings, tasks, products, sequences and outreach cohorts, links Google Docs, and makes a lead a client. They cannot reopen a lost company or turn a client back into a lead.
- **Administrators** connect shared workspace channels, Apollo and Norbius's Google Docs tools, reopen lost companies and correct a company made a client by mistake.

Each person connects their own WhatsApp, email and Google Calendar under **My connections**. Their calendar entries stay visible only to them. Personal accounts only bring messages in: replies go out from the shared accounts an administrator connects under **Settings → Connections**.

## Good to know

- **Human edits always win.** Automated scope and profile updates add new evidence without overwriting edits your team made by hand.
- **People start outreach and give consent.** A campaign goes out only when someone launches it, and Norbius asks before launching one. Voice recognition needs the speaker's recorded consent.
- **It manages sales and scope, not billing or e-signatures.** Documents are written in Google Docs; e-signature tools, invoicing and accounting stay separate.
- **You bring your own accounts.** Your Google, WhatsApp, email and Apollo accounts stay yours. A new workspace has no products: add yours first.

## Read more

- [Operator guide](docs/operator-guide.md): set it up, run it day to day, and fix what does not work.
- [Technical documentation](docs/README.md): install, check, test and build.
- [How it works](docs/architecture.md): the records, the main flows and where the code is.
