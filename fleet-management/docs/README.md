# Fleet Management: technical documentation

| Document                                           | Read it for                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------- |
| [Overview](../README.md) ([中文](../README.zh.md)) | What the workspace does, in business terms                          |
| [How it works](architecture.md)                    | The records, the main flows, who may do what, and where the code is |
| [Norbius's brief](../src/agent/+agent.md)          | What the assistant is told about this workspace                     |
| [Coding-agent guide](../src/agent/AGENTS.md)       | The rules an edit must keep                                         |

## Run it

From this directory:

```bash
bun install --frozen-lockfile   # the exact versions in bun.lock
bunx fuselage check             # declarations, migration history and types
bun run test                    # the workspace's tests
bunx fuselage build             # the release in .norbital/, and the next migration when the schema changed
```

Installing needs access to the `@norbital-ai` packages: see [Working with a template](../../README.md#working-with-a-template).

After a schema change, commit the new SQL under `migrations/` with `snapshot.json`, `migrations.lock.json` and `physical.json`. `.norbital/` is generated and never committed.

## Set it up

A new workspace starts with its three teams and nothing else.

1. Add vehicles, each with its **Transponder ID**, and drivers under **Configuration**.
2. Connect `gps_transponder` in **Settings → Connections → Integrations**: the gateway's address, the path positions are read from (Traccar's `/api/positions` by default), its API key, and the secret that signs its webhooks. Or import positions on **Vehicles**.
3. Add a **depot** geofence: a vehicle with no position yet starts its route there.
4. Optionally connect Google Routes, WhatsApp and email.
