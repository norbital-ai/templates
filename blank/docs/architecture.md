# Designing and building on Blank

Blank holds one read-only model (`notes`) and no app, policy, automation or integration. This page shows how to grow it
into a workspace people use. The full rules are the Fuselage skills
[product-ux](https://github.com/norbital-ai/oss/tree/main/skills/product-ux) (design),
[authoring-tenant-workspace](https://github.com/norbital-ai/oss/tree/main/skills/authoring-tenant-workspace) (mechanics) and
[workspace-eval](https://github.com/norbital-ai/oss/tree/main/skills/workspace-eval) (review).

## 1. Design before the first model

Answer these four for each person who will open the workspace:

1. **What do they work on?** A map, a roster, an order, a queue, a project. That object is the page. Tables store it; they are
   never the navigation.
2. **What is theirs to decide, and what can be worked out?** Anything the data already decides (a total, a route, a schedule, a
   match, a synced record) is computed or synced; the person reviews it and commits. They never retype it.
3. **What is one loop of their work?** Intake, review, act, recover. One loop stays on one page, through modes, panels and the
   record's own tabs. A different job, pace or person gets another page or app; rarely changed rules go to Configuration.
4. **What happens when thirty arrive, or one fails?** Entry comes in bulk (paste, a file, a matrix, a message), and a failure
   shows, with its way out, where the person already works.

```text
 person's job ──► the object they work on ──► one page for its loop ──► the models that store it
                                                     │
                                      a different job, pace or person
                                                     ▼
                                              another page or app
```

## 2. Then author in this order

| Step                  | Where                                                | Keep it small                                                                                            |
| --------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Models                | `src/data/model/<name>/+model.ts`                    | A model only for what has its own identity, lifecycle, permissions or history; else a field on its owner |
| Policies              | `src/access_control/policy/+<name>.policy.ts`        | One per kind of person; approvals are part of the grant                                                  |
| Starting teams        | `seed/public/sys_team.json`                          | Each names the policies its members hold; an administrator edits them in Settings                        |
| Automations and syncs | `src/automation/`, `+<sync>.sync.ts` by its model    | External systems sync in; deadlines are time triggers; nothing polls                                     |
| Record views          | `+representation.svelte` beside the model            | The record, its children and its evidence in one place                                                   |
| Integrations          | `src/integration/<name>/+integration.ts`             | Only for a system Norbital has no built-in connection to; accounts are connected in Settings             |
| Apps and pages        | `src/app/<app>/+app.ts`, `+<page>.page.svelte`       | One page per job, from native views (`Table`, `Board`, `Map`, `RecordShell`)                             |
| Words                 | `src/i18n/+messages.ts`, `+zh.messages.ts`           | The person's own terms, one name per thing                                                               |
| Services & proofs     | `src/service/<domain>/+service.ts`, `+verify.tla.ts` | Pure zero-dep domain services and colocated TLA+ formal verification                                     |

A child model sits inside its owner's folder, and only the last folder names the model. Delete `src/data/model/notes/` when the first real model exists. The declaration contract is in the
[`@norbital-ai/fuselage`](https://github.com/norbital-ai/oss/tree/main/packages/fuselage) package.

## 3. Review before publishing

A workspace is ready when each of these is true:

- **No page mirrors a table.** Each page is a job someone has.
- **No one does the machine's work.** Nothing the workspace could derive or sync is typed by hand.
- **One loop, one place.** A normal piece of work never hops between sidebar pages.
- **It holds up on a bad day.** Many at once, or one failing, is handled where the work is.
- **No residue.** Sources sit beside what was read from them; nothing unused or renamed from elsewhere is left.

## 4. What Blank declares

| Source                                       | What it holds                                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [`src/+workspace.ts`](../src/+workspace.ts)  | Time zone `Asia/Singapore`, locale `en-SG`, English and Simplified Chinese                        |
| [`notes`](../src/data/model/notes/+model.ts) | `title` and an optional `body`. No write verb and no policy, so only administrators read its rows |
| [`src/i18n/`](../src/i18n/)                  | The model's names in both languages                                                               |
| [`src/agent/`](../src/agent/)                | Norbius's brief and the coding-agent guide                                                        |
| [`seed/+seeder.ts`](../seed/+seeder.ts)      | No public rows                                                                                    |
| [`migrations/`](../migrations/)              | The schema's SQL history                                                                          |

![The empty workspace](screenshots/workspace-overview.webp)
