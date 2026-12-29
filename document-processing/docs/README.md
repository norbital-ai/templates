# Document Processing: technical documentation

| Document                                           | Read it for                                                          |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| [Overview](../README.md) ([中文](../README.zh.md)) | What the workspace does, in business terms                           |
| [How it works](architecture.md)                    | The records, how a document is read and checked, and who may do what |
| [Norbius's brief](../src/agent/+agent.md)          | What the assistant is told about this workspace                      |
| [Coding-agent guide](../src/agent/AGENTS.md)       | Where the code is, and the rules an edit must keep                   |

## Run it

From this directory:

```bash
bun install --frozen-lockfile   # the exact versions in bun.lock
bunx fuselage check             # declarations, migration history, SQL/policy EXPLAIN plans, rules and types
bunx fuselage verify            # manifest laws + colocated src/service/**/+verify.tla.ts formal verification
bunx fuselage build             # the release in .norbital/, and the next migration when the schema changed
```

Installing needs access to the `@norbital-ai` packages: see [Working with a template](../../README.md#working-with-a-template).

After a schema change, commit the new SQL under `migrations/` with `snapshot.json`, `migrations.lock.json` and `physical.json`. `.norbital/` is generated and never committed.
