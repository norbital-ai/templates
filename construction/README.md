# Construction Operations

![Construction Operations application](docs/screenshots/application.webp)

Construction Operations is a project workspace for main contractors and subcontractors. Each project keeps its site updates, 3D model, programme, contracts and cashflow in one place, and most of it is filled in for you from the messages, models and documents your team already sends.

[![Watch the Construction Operations demo](https://img.youtube.com/vi/h6kofYYxh9A/maxresdefault.jpg)](https://www.youtube.com/watch?v=h6kofYYxh9A)

## What it does

### Site updates file themselves

Your team keeps using WhatsApp and email. Messages, photos, voice notes and attachments from connected accounts are matched to the right project and turned into task updates, activity notes, and draft variation orders, invoices and other documents. Voice notes are transcribed. Each message is read with up to 30 earlier ones from the same conversation, so a short reply still makes sense. Messages that fit no project, or could not be transcribed or read, wait under **Messages needing attention**, where your team assigns a project, retries several at once, or ignores them.

### Tenders priced from the model

Upload an IFC model and every element is counted, repeated elements are grouped into unique items, and each item is classified the way an estimator would. Your **Item matrix** (your rate card) then prices the quantities with waste and contingency, and works out the embodied carbon. Fixed and smart rules check the model, and the compliance and carbon results export as PDF reports.

- When a quantity surveyor corrects how an item is priced, later takeoffs and projects remember it.
- Items your rate card does not cover come back as proposed new rates, and they price nothing until your commercial team approves them, one by one or several at once, in the project's **BIM** tab.
- A new model is classified and checked as soon as it is uploaded. Your commercial team prices it with **Re-run classification** in the **BIM** tab.
- Uploading a revised model voids the old estimate until the new model is priced.

### Contracts and cashflow stay current

Client contracts, subcontracts, variation orders, purchase orders, delivery orders and invoices sit on each project. An invoice emailed as a PDF is read and drafted against the right contract, with its tax and net amount worked out. Purchase orders, delivery orders and invoices are matched, so billing differences show before you pay: **Finance → Overview** warns of them, and **Commercial Documents** lists them across every contract. A progress claim is drafted in one click. The project's **Finance** tab shows money in, money out, projected cashflow and margin.

Signed contracts, issued invoices, certified claims and baselined estimates are locked against later edits.

### Programme and documents

Plan the work as a breakdown of tasks and view it as a timeline, table or board. Link tasks to model elements to see them in 3D, and scrub through the dates to watch the build. Schedules import from Primavera P6, Microsoft Project, Excel and CSV, export to a spreadsheet, and stay in sync with Autodesk Construction Cloud. Drawings, specifications and handover records are kept with their earlier versions.

## The pages

| Page                  | What it is for                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Projects**          | Every project, each with its programme, BIM model, finance, documents and activity, plus **Messages needing attention**. |
| **Business Partners** | Clients, vendors and subcontractors across 16 trades, with their contacts, payment terms, contracts and invoices.        |
| **Item matrix**       | Your rates, carbon factors and waste factors, with Excel and CSV import.                                                 |
| **BIM Compliance**    | The rules models are checked against (CORENET X, BCA, SCDF, PUB, URA and your own tender rules).                         |
| **Report Templates**  | The English and Chinese letterheads, declarations and stamps on your PDF reports.                                        |

## Who can do what

- **Construction Administrators** can do everything below. A workspace administrator also looks after setup and the company's shared connections.
- **Project Delivery** (project managers and site supervisors) runs projects, programmes, models, documents and messages. They cannot change contracts, invoices or rates.
- **Commercial & QS** runs contracts, variations, orders, invoices, claims, costs, rates and estimates. They cannot change the programme or the models.
- **Client & Consultant** can view projects but change nothing.

Each person in the first three teams connects their own WhatsApp and email under **My connections**. An administrator connects the company's shared accounts under **Settings → Connections → Channels**.

## Good to know

- **AI drafts, people approve.** Variation orders, invoices, claims and estimates are drafted, and your commercial team reviews them.
- **It tracks project money, not your company accounts.** It does not replace your general ledger, make bank transfers or file taxes.
- **It reads models, it does not draw them.** Models come as IFC files from Revit, ArchiCAD, Tekla or similar tools.
- **You bring your own accounts.** Your Autodesk Construction Cloud, WhatsApp and email accounts stay yours. A new workspace has no rates or compliance rules: import or add your own.

## Read more

- [Technical documentation](docs/README.md): set up, check, test and build.
- [How it works](docs/architecture.md): the records, the main flows and where the code is.
