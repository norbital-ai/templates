# Portfolio Manager — Technical Documentation

For developers working on the `norbital-portfolio-manager` template. The [README](../README.md)
([中文](../README.zh.md)) describes what the workspace does for its users.

| Document                                   | Read it for                                                            |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| [Architecture](architecture.md)            | The records, how a line is valued, the daily run, citations and access |
| [Coding-agent map](../src/agent/AGENTS.md) | What an edit must not break                                            |
| [Norbius brief](../src/agent/+agent.md)    | What the workspace assistant is told                                   |

## Run it

From this template's directory. Installing reads `@norbital-ai/*` from GitHub Packages, which needs a `NODE_AUTH_TOKEN` with
`read:packages`.

```bash
bun install --frozen-lockfile   # install the locked dependencies
bunx fuselage check             # discovery, schema history, rules and types
bun run test                    # unit and workspace tests, on PGlite
bunx fuselage build             # write .norbital/ and the release artifact
```

`bun run dev` rebuilds while you edit.

## Configure it

Most settings are records, so a workspace changes them without touching source.

| What                                             | Where                                                                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Base currency, benchmarks, report focus, channel | **Configuration → Settings → Book and report** (`portfolio_settings`)                                                      |
| Who receives the report                          | **Configuration → Settings → Subscribers**, or **Portfolio → Reports** for yourself                                        |
| Chat delivery                                    | Deploy an active envoy on a WhatsApp, Telegram, Slack or Discord account, then choose that account as the delivery channel |
| Time zone, locale, languages                     | `src/+workspace.ts`                                                                                                        |

## Seeds and migrations

- A new workspace starts with its two teams and no holdings.
- Tests load a four-line synthetic book from `seed/test/holding.json`.
- After a model change, `bunx fuselage build` writes the next SQL file under `migrations/`. Commit it with
  `snapshot.json`, `migrations.lock.json` and `physical.json`. Never commit `.norbital/`.
