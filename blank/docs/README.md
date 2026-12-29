# Blank: technical documentation

`norbital-blank` is the smallest Norbital workspace: one read-only example model, `notes`, and nothing else. Use it to start a workspace of your own.

| Document                                           | Read it for                                                                                    |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Overview](../README.md) ([中文](../README.zh.md)) | What Blank gives a team, in business terms                                                     |
| [Designing and building on Blank](architecture.md) | Designing a workspace around people's work, the order to author it in, and what Blank declares |
| [Norbius's brief](../src/agent/+agent.md)          | What the assistant is told about this workspace                                                |
| [Coding-agent guide](../src/agent/AGENTS.md)       | The rules an edit must keep                                                                    |

## Run it

From this directory:

```bash
bun install --frozen-lockfile   # the exact versions in bun.lock
bunx fuselage check             # declarations, migration history, SQL/policy EXPLAIN plans, rules and types
bunx fuselage verify            # manifest laws + colocated src/service/**/+verify.tla.ts formal verification
bunx fuselage build             # the release in .norbital/, and the next migration when the schema changed
bun run dev                     # rebuild .norbital/ on every save, for the host serving it
bun run format                  # bun fmt
```

Installing needs access to the `@norbital-ai` packages: see [Working with a template](../../README.md#working-with-a-template).

## Change the schema

Edit a model, then run `fuselage build`. It writes the next SQL file under `migrations/` and replays the whole history on a scratch database. Commit the SQL with `snapshot.json`, `migrations.lock.json` and `physical.json`. To rename a model or a field, declare its old name in `was` so its data is kept.

`.norbital/` is generated and never committed. [`tsconfig.json`](../tsconfig.json) extends a file inside it, so run `fuselage check` once after installing.

## Seed data

Blank ships no rows. Rows every copy should start with go in `seed/public/`. [`seed/+seeder.ts`](../seed/+seeder.ts) lets an operator load private demo members with `fuselage seed --bank=<path>`.
