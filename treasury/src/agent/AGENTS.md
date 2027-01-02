# Treasury source

## Responsibility boundaries

- `facility` stores agreed credit limits and reusable pricing/tenor terms. `facility_fee` is a fee rule; `sub_limit` partitions the existing limit rather than adding credit.
- `purchase_order` owns the current commercial order, items and invoice links. `business_partner` is the sole supplier/customer directory, with one role enum (supplier, customer or both); `supplier_bank` stores eligibility only.
- `facility_form`, displayed as **Financing request**, holds the application and its document facts. It can exist before a saved order and links one when available. Copied document facts are evidence, not an alternative current order or bank facility. Editing a request does not allocate credit or settle financing.
- `drawdown` owns the financing lifecycle and financial facts. `drawdown_charge` holds actual charges; fee rules only estimate charges until actuals exist.
- `bank_document` keeps the original evidence and extracted proposal. Native approval owns review and acceptance; no extra approval/status model or ledger is needed.
- `month_end` and `month_end_line` hold frozen closing snapshots. They are not a second editable financing ledger.
- Domain attachments name the business role of native files. The exported PDF pack’s signature spaces are paper content, not a second platform approval workflow.

## Invariants

- A line's status only moves forward; a settled or cancelled line is sealed (`sealed_line`). Direct `drawdown.update` calls under `treasury` cannot move a line to `active` or `settled` or write settlement fields.
- Every figure comes from `src/service/calculations/+service.ts`, `src/service/treasury/+service.ts`, `src/service/purchasing/+service.ts` and `src/service/fx/+service.ts`; pages,
  automations and write callbacks share them. `usdOn` never falls back to future rates. Estimated charges are computed, never stored.
- Advice extraction and `bank_document.update.effect` schedule `drawdown_record_advice` or `drawdown_settle` directly under `bank_advices`; the line, charges
  and evidence share one native Treasury approval. Never add a direct allow to that automation policy.
- Automation-written discrepancy and reader notes use structured bilingual encoding via `src/service/notes/+service.ts` and append rather than overwrite.
- A locked month-end never changes (`locked_month`).
- Purchasing never writes treasury records and is scoped to its own purchase orders, financing requests (`facility_form`) and attachments (`facility_attachment`).
- The starting theme is the `theme` row of `seed/public/sys_config.json`. A running workspace changes it in its settings, not in source.
- A month-end selects one month; a cost report can select an inclusive month range.
- Every titled form section uses a meaningful native section icon. Preserve the overview’s grouped total facilities, horizontal bank usage, funding-cost period, maturity, due-date and actionable Attention hierarchy. Reuse the existing financial helpers.
- The Overview's Attention tab and the daily notification share `src/service/attention/+service.ts` and `src/service/attention/io.ts`; change their rules together there, never duplicate a reminder model.
- A document's reading is its `read_status`; pages send one back to its reader through `src/lib/reading.ts`.
- A person's display name and the workspace's name are records: read them with `ctx.query.sys_user` and `ctx.query.sys_workspace`, change them with `ctx.update.sys_user` and `ctx.update.sys_workspace`, never in source.
