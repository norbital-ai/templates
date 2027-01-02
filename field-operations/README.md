# Field Operations

![Field Operations application](docs/screenshots/application.webp)

Field Operations is a workspace for teams that send contractors to many sites: construction, installation, maintenance and similar work. Dispatchers plan each day's jobs on a board and a map. Contractors report from their phone or by WhatsApp. Every photo they send is checked before the site is handed over.

[![Watch the Field Operations demo](https://img.youtube.com/vi/fnxm9W4j2rI/maxresdefault.jpg)](https://www.youtube.com/watch?v=fnxm9W4j2rI)

## What it does

### Plan the day

Pick a date to see its jobs as **Pending** and **Completed**, beside a map of their sites. Click a job to see its site, or a site to see its jobs. A job with no contractor, or with an open finding, is marked on its card. Plan a route of up to five stops and open it in Google Maps.

Whole days arrive at once: import a CSV or Excel sheet of work orders. Sites are matched by code or address, jobs already filed are skipped, and any row that could not be filed is listed with the reason.

### Report from the field

A contractor is told when a job is theirs. They open it, send photos, write a summary, record what was charged and mark it completed. Or they send the same thing to the workspace's WhatsApp number, and the assistant files the message and photos on the right job.

### Check the photos

Each photo is checked as it arrives:

- the same or a very similar photo filed on another job
- a GPS position more than 500 metres from the site, or none at all
- traces of editing software, a wrong file type or date, and low resolution

These are facts for a reviewer, never an accusation. AI then weighs each job's photos, messages and scope, and raises a finding only when something concrete looks wrong. A dispatcher reads the evidence and closes the finding with a written conclusion.

### Hand over the site

Each site keeps its upcoming jobs and its full visit history. Choose one or more sites and export a handover pack: one data file and two spreadsheets a site.

## The apps

| App                      | Page                  | What it is for                                                                       |
| ------------------------ | --------------------- | ------------------------------------------------------------------------------------ |
| **Dispatch**             | **Dispatch schedule** | The day's board and map, route planning, work-order import and **Suspicion review**. |
|                          | **Sites**             | Every site, with its tenant, type, jobs and history, and **Site handover**.          |
|                          | **Findings**          | Open and resolved suspicion findings across all jobs, ready for controller triage.   |
| **Contractor Workspace** | **Dispatched jobs**   | A contractor's own jobs. Dispatchers see everyone's, including open-finding counts.  |

A job holds its scope, contractor, progress, photos and messages. Dispatchers also see its **Suspicion logs**.

## Who can do what

- **Field Operations Controllers** and **Contractor (Controller)** run sites, jobs, imports, photo reviews and handovers.
- **Contractor** sees only the jobs assigned to them and those sites. They update progress and send photos. They cannot create, delete or reassign a job, and never see photo checks or findings.
- **The WhatsApp assistant** answers questions about jobs, marks them completed and files reports. In a direct message it works on what the sender may see: a contractor's own jobs, or every job for a dispatcher. In a group you add it to, it works on every job that has a contractor, and never tells the charge or a finding. Only members get an answer.

Messages, reviews and closed findings can never be changed or deleted.

## Good to know

- **People decide.** A photo check or an AI finding supports a dispatcher's judgement. Follow-up with the contractor is yours.
- **New sites in a sheet need coordinates.** An import does not look up addresses. Adding a site in the app does.
- **It records what was charged, and does not invoice.** Billing, payroll, stock and vehicle tracking stay in their own systems.
- **It is set up for Singapore:** time zone, dollars, postal codes and unit numbers.

## Read more

- [Operator guide](docs/operator-guide.md): set it up and run it, step by step.
- [Work-order sheet](assets/job-assignments-import.README.md): its columns, and a [sample file](assets/job-assignments-import.template.csv).
- [Technical documentation](docs/README.md): install, check, test and build.
- [How it works](docs/architecture.md): the records, the main flows and where the code is.
