# Treasury — Technical Documentation

For developers working on the `norbital-treasury` template. The [README](../README.md) ([中文](../README.zh.md)) describes
what the workspace does for its users.

| Document                                   | Read it for                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| [Architecture](architecture.md)            | Records, a line's life, advice approval, purchasing, month-end, hedging and access |
| [Domain reference](reference.md)           | Terms, the 37 products, and the rules behind every figure                          |
| [Coding-agent map](../src/agent/AGENTS.md) | What an edit must not break                                                        |
| [Norbius brief](../src/agent/+agent.md)    | What the workspace assistant is told                                               |

## Run it

From this template's directory. Installing reads `@norbital-ai/*` from GitHub Packages, which needs a `NODE_AUTH_TOKEN` with
`read:packages`.

```bash
bun install --frozen-lockfile   # install the locked dependencies
bunx fuselage check             # discovery, schema history, SQL/policy EXPLAIN plans, rules and types
bunx fuselage verify            # manifest laws and colocated src/service/**/+verify.tla.ts formal verification
bunx fuselage build             # write .norbital/ and the release artifact
```

`bun run dev` rebuilds while you edit.

## Set up a workspace

A new workspace starts with its four teams and no banks. An operator:

1. Puts each user in a team: Treasury, Finance, Purchasing or View.
2. Adds banks, facilities, sub-limits and fee rules, and business partners in **Configuration**.
3. Connects the official exchange rates in **Settings → Connections → Integrations** with a Monetary Authority of Singapore
   API key, or types rates in under **Configuration → Exchange rates**.

## Seeds and migrations

- Pure domain services live under `src/service/<domain>/+service.ts` with colocated `+verify.tla.ts` specs verified by `bunx fuselage verify`.
- After a model change, `bunx fuselage build` writes the next SQL file under `migrations/`. Commit it with
  `snapshot.json`, `migrations.lock.json` and `physical.json`. Never commit `.norbital/`.
