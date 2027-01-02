# HRMS — Technical Documentation

For developers and HR administrators working on the `norbital-hr` template. The [README](../README.md)
([中文](../README.zh.md)) describes what the workspace does for its users.

> **The design is fixed.** Read [section 0 of the architecture](0001-hrms-calculation-architecture.md#0-the-design-is-fixed)
> before changing anything here. It is the owner's design, and it wins over every other document.

## Read in this order

| Document                                                            | Read it for                                                                                          |
| ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [0001 Architecture](0001-hrms-calculation-architecture.md)          | The fixed design, the records, the dated law, the engine, the ledger, automations, roles and screens |
| [0008 Core mechanisms, run through](0008-mechanisms-walkthrough.md) | One invented employee from hire to exit: what HR does and what the system writes                     |

## Look up

| Document                                                                        | Read it for                                                                             |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [0011 Dated changes](0011-dated-changes.md)                                     | How a value that changes by date is stored, read and edited                             |
| [0007 Corrections and integrity](0007-corrections-and-integrity.md)             | Correcting a closed month, what the system refuses, and what must always hold           |
| [Transfer semantics](transfer-semantics.md)                                     | Transfers, rehires, service, loans and exits                                            |
| [0014 Leave entitlements](0014-leave-entitlements.md)                           | How each leave figure is worked out, when, and how a request is checked                 |
| [0013 Holidays](0013-holidays.md)                                               | HR's procedure for calendars, substitutes, holiday work and days in lieu                |
| [0002 Model specification](0002-model-specification.md)                         | Every model's fields and write rules, and what an expression may read                   |
| [0003 Jurisdiction seed specification](0003-jurisdiction-seed-specification.md) | How to author a country's law                                                           |
| [0009 Statutory coverage](0009-statutory-coverage.md)                           | What to know of each of the nine seeded laws, what none enforces, how they are verified |
| [0012 Inner mechanisms](0012-inner-mechanisms-diagrams.md)                      | Step-by-step diagrams of the code, for changing it                                      |
| [Coding-agent map](../src/agent/AGENTS.md)                                      | Where the source is                                                                     |
| [Norbius brief](../src/agent/+agent.md)                                         | What Norbius is told                                                                    |

## Run it

From this template's directory. Installing reads `@norbital-ai/*` from GitHub Packages, which needs a `NODE_AUTH_TOKEN` with
`read:packages`.

```bash
bun install --frozen-lockfile   # install the locked dependencies
bunx fuselage check             # declarations, schema history, SQL/policy EXPLAIN plans, rules and types
bunx fuselage verify            # manifest laws and colocated src/service/**/+verify.tla.ts formal verification
bunx fuselage build             # write .norbital/ and the release artifact
```

`bun run dev` rebuilds while you edit.

## Seeds, verification and migrations

- **Public law** is in `seed/public/jurisdiction/<CODE>/` for `CN`, `ID`, `JP`, `MY`, `PH`, `SG`, `TH`, `TW` and `VN`: the whole
  law on 1 December 2025, then each dated change. It ships in the release.
- **Verification** runs `bunx fuselage check` (declarations, migrations, SQL/policy `EXPLAIN` plans, seed schema, and pure service checks) and `bunx fuselage verify` (manifest laws + colocated `src/service/**/+verify.tla.ts` TLA+ specs). They prove mechanisms and invariants, never that a seeded rate is the law.
- **Migrations:** after a model change, `bunx fuselage build` writes the next SQL file under `migrations/`. Commit it with
  `snapshot.json` and `migrations.lock.json`. Never commit `.norbital/`.
