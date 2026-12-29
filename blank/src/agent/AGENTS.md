# Blank source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
notes/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Surfaces

- Apps: none
- Kiosks: none
- Automations: none
- Policies: none
- Custom fields: none
- Integrations: none

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and any direct-import `src/service/**/+verify.tla.ts` specs. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- The starter `notes` model is read-only; do not add models the person did not ask for.
- A page is a person's job, never a table's list: design by the `product-ux` skill before adding a model or page, and review by `workspace-eval`.

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- `README.md` and `docs/` — operator walkthrough and design detail.
