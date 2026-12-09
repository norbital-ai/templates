# Designing and building on Blank

Blank holds one read-only model (`notes`) and nothing else: no app, policy, automation or integration. This page is how to
grow it into a workspace people use. The full rules are the Fuselage skills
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

| Step                  | Where                                             | Keep it small                                                                                            |
| --------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Models                | `src/data/model/<name>/+model.ts`                 | A model only for what has its own identity, lifecycle, permissions or history; else a field on its owner |
| Policies              | `src/access_control/policy/+<name>.policy.ts`     | One per kind of person; approvals are part of the grant                                                  |
| Automations and syncs | `src/automation/`, `+<sync>.sync.ts` by its model | External systems sync in; deadlines are time triggers; nothing polls                                     |
| Record views          | `+representation.svelte` beside the model         | The record, its children and its evidence in one place                                                   |
| Apps and pages        | `src/app/<app>/+app.ts`, `+<page>.page.svelte`    | One page per job, from native views (`Table`, `Board`, `Map`, `RecordShell`)                             |
| Words                 | `src/i18n/+messages.ts`, `+zh.messages.ts`        | The person's own terms, one name per thing                                                               |
| Tests                 | `tests/*.test.ts`                                 | Every automation and every refusal                                                                       |

Delete `src/data/model/notes/` when the first real model exists.

## 3. Review before publishing

A workspace is ready when each of these is true:

- **No page mirrors a table.** Each page is a job someone has.
- **No one does the machine's work.** Nothing the workspace could derive or sync is typed by hand.
- **One loop, one place.** A normal piece of work never hops between sidebar pages.
- **It holds up on a bad day.** Many at once, or one failing, is handled where the work is.
- **No residue.** Sources sit beside what was read from them; nothing unused or renamed from elsewhere is left.
