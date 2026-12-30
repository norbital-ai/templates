# Trade Operations — Technical Documentation

For developers and ledger administrators working on the `norbital-trade-operations` template. The [README](../README.md)
([中文](../README.zh.md)) describes what the workspace does for its users.

| #    | Document                                                                                      | Read it for                                                                                                       |
| ---- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 0000 | [Objective](0000-objective.md)                                                                | What it is for, who it serves, what is in and out of scope                                                        |
| 0001 | [Architecture](0001-architecture.md)                                                          | Orders, pricing, commission, documents, access and invariants                                                     |
| 0002 | [Integration](0002-integration.md)                                                            | What is copied from Kingdee, what is written back, and recovery                                                   |
| 0003 | [Source reference](0003-source-reference.md)                                                  | Every app, model, sync, automation and policy, with its file                                                      |
| 0004 | [Kingdee implementation](0004-kingdee-implementation.md)                                      | The SQL, connection settings and checks before connecting an account set                                          |
| 0005 | [Kingdee order lifecycle](0005-kingdee-order-lifecycle.md)                                    | Who owns each part of a linked order, and what happens when Kingdee refuses                                       |
| 0006 | [Workspace capabilities](0006-workspace-capabilities.md)                                      | What the workspace supports and how to accept a set-up                                                            |
| 0007 | [Print layouts](0007-print-layouts.md)                                                        | Making a document layout, and the fields it may print                                                             |
| 0008 | [Stock projection and reservation](0008-stock-projection-and-reservation.md)                  | Whether each delivery will have its goods, reserving them, and Kingdee's lock, with [its proofs](0008-proof.lean) |
| 0009 | [Inner mechanisms diagrams](0009-inner-mechanisms-diagrams.md)                                | Step-by-step diagrams of the code                                                                                 |
| 0010 | [RFC: Efficiency, invoicing, AP & PO links](0010-rfc-efficiency-invoicing-ap-and-po-links.md) | Query/sync contention plan, plain-English Kingdee invoicing & AP aging guide, PO payment dates and 1:N PO links   |
|      | [Coding-agent map](../src/agent/AGENTS.md)                                                    | What an edit must not break                                                                                       |
|      | [Norbius brief](../src/agent/+agent.md)                                                       | What the workspace assistant is told                                                                              |

## Run it

From this template's directory. Installing reads `@norbital-ai/*` from GitHub Packages, which needs a `NODE_AUTH_TOKEN` with
`read:packages`.

```bash
bun install --frozen-lockfile   # install the locked dependencies
bunx fuselage check             # discovery, schema history, SQL/policy EXPLAIN, rules and types
bunx fuselage verify            # manifest laws and colocated TLA+ specs (src/service/**/+verify.tla.ts)
bunx fuselage build             # write .norbital/ and the release artifact
```

`bun run dev` rebuilds while you edit. Verification runs no SQL Server: try a changed query on a Kingdee test account set.

## Seeds and migrations

- `seed/public/` ships the starting teams, commercial settings and document layouts. No credential and no ledger row ships with the template.
- Each Kingdee ledger is connected at run time in **Settings → Connections → Integrations**.
- After a model change, `bunx fuselage build` writes the next SQL file under `migrations/`. Commit it with
  `snapshot.json`, `migrations.lock.json` and `physical.json`. Never commit `.norbital/`.
