# Norbital Templates

Ready-made workspaces for [Norbital](https://norbital.ai). Each directory is a complete, standalone [Fuselage](https://github.com/norbital-ai/oss/tree/main/packages/fuselage) project: install it, change it and make it your own.

## Templates

| Template                                          | Handle                         | Industry                | What it is for                                                                                              |
| ------------------------------------------------- | ------------------------------ | ----------------------- | ----------------------------------------------------------------------------------------------------------- |
| [**Blank**](./blank/)                             | `norbital-blank`               | General                 | An empty workspace with one read-only example record                                                        |
| [**Construction Operations**](./construction/)    | `norbital-construction`        | Construction            | Projects priced from an IFC model, programmes, contracts and cashflow, filled in from WhatsApp and email    |
| [**CRM**](./crm/)                                 | `norbital-hq`                  | Professional Services   | Leads to clients: web research, outreach, message and meeting capture, scope of work and linked Google Docs |
| [**Document Processing**](./document-processing/) | `norbital-document-processing` | General                 | Any document read into checked data, each value shown on its page, reviewed and exported                    |
| [**Field Operations**](./field-operations/)       | `norbital-field-operations`    | Construction            | Daily dispatch of contractors to sites, reports by WhatsApp, and checks on every photo                      |
| [**Fleet Management**](./fleet-management/)       | `norbital-fleet-management`    | Logistics & Fleet       | Delivery routes planned and followed live, proof of delivery, geofences and vehicle records                 |
| [**HRMS**](./hrms/)                               | `norbital-hr`                  | Human Resources         | HR, attendance, leave, claims, loans and payroll for several countries, with the law kept as dated data     |
| [**Portfolio Manager**](./portfolio-manager/)     | `norbital-portfolio-manager`   | Finance                 | A family office's holdings, with researched daily reports                                                   |
| [**Service Scheduling**](./scheduling/)           | `norbital-scheduling`          | Field & Local Services  | Bookings from a customer portal, matched to providers by skill and travel                                   |
| [**Trade Operations**](./trade-operations/)       | `norbital-trade-operations`    | Trading & Manufacturing | Sales and purchase orders with price floors, approvals and contracts, synced with Kingdee KIS               |
| [**Treasury**](./treasury/)                       | `norbital-treasury`            | Finance                 | Bank facilities and drawdowns, bank advices read by AI, month-ends and FX hedging                           |

Each template's own README says what it does and who may do what, and its `docs/` how it works. The directory names the public page (`norbital.ai/templates/<directory>`). The handle is the `key` in `norbital.template.json` and may differ.

## What each one shows

Each manifest lists the Fuselage capabilities its template demonstrates, so you can start from working code:

| Capability               | What it shows                                                          | See it in                                                                                                        |
| ------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `data_modeling`          | Models, relations, computed fields, state locks and SQL migrations     | All of them                                                                                                      |
| `complex_business_logic` | Calculation across many records, such as payroll or credit accruals    | Document Processing, HRMS, Trade Operations, Treasury                                                            |
| `workflow_approvals`     | Writes held for another team's decision                                | Construction, HRMS, Trade Operations, Treasury                                                                   |
| `scheduled_automations`  | Work started by a schedule, a deadline or another write                | CRM, Field Operations, Fleet Management, HRMS, Portfolio Manager, Service Scheduling, Trade Operations, Treasury |
| `ai_classification`      | A model choosing between given answers, with limits on what it decides | Construction, CRM, Document Processing, Field Operations                                                         |
| `document_intelligence`  | Reading PDFs, pictures and sheets, and producing PDFs                  | CRM, Document Processing, HRMS, Trade Operations, Treasury                                                       |
| `browser_automation`     | Research on the web                                                    | HRMS, Portfolio Manager                                                                                          |
| `channel_integrations`   | WhatsApp, email and other channels, and envoys that answer on them     | Construction, CRM, Document Processing, Field Operations, Service Scheduling                                     |
| `third_party_saas`       | Custom integrations and syncs with other systems                       | Construction, CRM, Fleet Management, Service Scheduling, Trade Operations, Treasury                              |
| `gps_geospatial`         | Maps, positions, geofences and travel times                            | Field Operations, Fleet Management, Service Scheduling                                                           |
| `complex_files`          | IFC models, project schedules and photo forensics                      | Construction, Field Operations                                                                                   |
| `self_service_portal`    | Pages for customers and employees                                      | HRMS, Service Scheduling                                                                                         |

## Working with a template

You need [Bun](https://bun.sh) 1.5.0 or later (no separate Node.js installation required). The `@norbital-ai` packages are on GitHub Packages, so installing needs a token with `read:packages`. Put it in your `~/.npmrc`, never in a template:

```ini
@norbital-ai:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<your token>
```

Each template has its own `package.json` and `bun.lock` and takes nothing from this directory, so work inside it:

```bash
cd construction
bun install --frozen-lockfile
bunx fuselage check     # declarations, migration history, SQL/policy EXPLAIN proofs, rules and types
bunx fuselage verify    # manifest laws + colocated src/service/**/+verify.tla.ts formal verification
bunx fuselage build     # the release in .norbital/
```

`fuselage build` also updates `counts` in `norbital.template.json`, and writes the next file under `migrations/` when the schema changed. Commit that SQL with `snapshot.json` and `migrations.lock.json`. `.norbital/` is generated and never committed.

## Types in an editor

No file holds the workspace's names: `fuselage check` and Norbius have them from the type service, and an editor evaluates them from the models as they are saved (`.norbital/names.fuselage`; while a model is half written, the last ones stay). It needs an editor on TypeScript 7.1 that may run content mappers, in a workspace where `fuselage check` ran once. VS Code: the TypeScript 7 extension, with `"js/ts.experimental.useTsgo": true` and `"js/ts.tsdk.path": "./node_modules/tsrs/tsdk"` in its settings. Any other: the language server `node_modules/tsrs/bin/tsrs --lsp --stdio`, with `runExternalCode: true` in its `initializationOptions`.

## Checking a change

From this directory, after `bun install`:

```bash
bun run check                  # what CI checks; installs, checks, verifies, and builds each template changed since origin/main
bun run templates:lock         # only when moving a template's dependencies: rewrites its toolchain pins and lockfile
bun run templates:lock:check   # fails when a lockfile no longer matches its package.json
bun run format                 # bun fmt
```

These commands read the registry token from `NODE_AUTH_TOKEN`.

A push to `main` checks, verifies, and builds each changed template once and uploads its release, named by its digest. Nothing is deployed by that: Norbital's operators choose which release each environment serves, and a workspace keeps its own until it is updated. Changes to Markdown files and `docs/` alone do not start CI.

## Adding a template

Make a kebab-case directory with a private `package.json` that pins exact versions and has `build` and `verify` scripts, pure zero-dep domain services under `src/service/<domain>/+service.ts` verified by colocated `+verify.tla.ts` specs, its `bun.lock`, and a `norbital.template.json`:

```json
{
	"schema_version": 1,
	"key": "norbital-example",
	"name": "My Template",
	"industry": "Operations",
	"description": "What it is for.",
	"visibility": "public",
	"capabilities": ["data_modeling", "scheduled_automations"],
	"tags": ["Operations"]
}
```

`key` starts with `norbital-` and is unique. `fuselage build` fills in `counts`.

The [template gallery](https://norbital.ai/templates) builds its page from the manifest, `README.md`, `README.zh.md` and `docs/screenshots/application.webp`, so add those too, and describe how it works in `docs/`.

## License

See [LICENSE](./LICENSE).
