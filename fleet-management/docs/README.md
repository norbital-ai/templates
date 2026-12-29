# Fleet Management technical documentation

| Document                                           | Contents                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| [Overview](../README.md) ([中文](../README.zh.md)) | Product capabilities, apps, and roles                               |
| [How it works](architecture.md)                    | Data models, invariants, workflows, permissions, and code structure |
| [Norbius's brief](../src/agent/+agent.md)          | Workspace rules loaded by the assistant                             |
| [Coding-agent guide](../src/agent/AGENTS.md)       | Ownership, invariants, and edit constraints                         |

## Run it

From this directory:

```bash
bun install --frozen-lockfile   # install the exact versions locked in bun.lock
bunx fuselage check             # validate declarations, migrations, SQL/policy EXPLAIN plans, rules, and types
bunx fuselage verify            # prove manifest laws and colocated src/service/**/+verify.tla.ts specs
bunx fuselage build             # build .norbital/ and generate the next migration after schema changes
```

Installing requires access to the `@norbital-ai` packages. See [Working with a template](../../README.md#working-with-a-template).

After a schema change, commit the new SQL file under `migrations/` together with `snapshot.json`, `migrations.lock.json`, and `physical.json`. `.norbital/` is generated and never committed.

## Set it up

A fresh workspace starts with three teams (`seed/public/sys_team.json`) and no operational records.

1. Add vehicles with their Transponder ID and drivers under Configuration.
2. Connect `gps_transponder` under Settings -> Connections -> Integrations with the gateway URL, positions endpoint path (`/api/positions` by default for Traccar), API key, and webhook signing secret. You can also import positions from CSV on Vehicles.
3. Add a depot geofence so vehicles without a GPS fix yet start planned routes from the depot.
4. Optionally connect Google Routes, WhatsApp, and email.
