# Service Scheduling — Technical Documentation

For developers working on the `norbital-scheduling` template. The [README](../README.md)
([中文](../README.zh.md)) describes what the workspace does for its users.

| Document                                   | Read it for                                                                |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| [Architecture](architecture.md)            | Records, matching rules, the portal, background checks, notices and access |
| [Coding-agent map](../src/agent/AGENTS.md) | What an edit must not break                                                |
| [Norbius brief](../src/agent/+agent.md)    | What the workspace assistant is told                                       |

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

A new workspace starts with its two teams and nothing to book. An operator:

1. Adds services in **Configuration → Services**: the skill each needs, its duration (15 minutes to 12 hours) and its price.
2. Adds providers in **Configuration → Providers**: skills, working days and hours, base location, and the user account that
   opens **My Day**.
3. Reviews **Configuration → Scheduling rules**.
4. Connects accounts in **Settings → Connections**:

| Connection    | Without it                                                                       |
| ------------- | -------------------------------------------------------------------------------- |
| WhatsApp      | Customer notices go by email only; providers without a user account are not told |
| Email         | Customer notices go by WhatsApp only                                             |
| Google Routes | Driving times are estimated from distance at 25 km/h                             |

## Seeds and migrations

- After a model change, `bunx fuselage build` writes the next SQL file under `migrations/`. Commit it with
  `snapshot.json`, `migrations.lock.json` and `physical.json`. Never commit `.norbital/`.
