# Treasury source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

This is the coding-agent map for this workspace. Norbius reads [`+agent.md`](./+agent.md); this file says where the source lives and what an edit must not break.

## Model ownership

`src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model.

```text
bank/
  letter_of_offer/
  watch_point/
drawdown/
  bank_document/
  drawdown_charge/
facility/
  facility_fee/
  sub_limit/
fx_deal/
  fx_document/
  fx_fixing/
fx_proposal/
fx_rate/
month_end/
  month_end_line/
purchase_order/
  facility_form/
    facility_attachment/
  invoice/
    invoice_line/
  po_document/
  po_financing/
  po_line/
business_partner/
  supplier_bank/
```

Keep a new model in the branch of the record that owns it. Moving a model folder does not rename it: its leaf folder name is the model name.

## Theme and layout

`src/+workspace.ts` owns the workspace-wide `theme.light` and `theme.dark` tokens. Use it for palette/accent changes; retain semantic UI classes and native app/record primitives. Reference images guide layout and palette separately. Inspect all images by their complete file IDs, preserve calculation helpers and approval policies, and verify both modes in the current change's preview before proposing a merge. Theme authoring: `oss/skills/authoring-tenant-workspace/references/apps-and-surfaces.md`.

Long forms use native `RecordShell sections` in create, edit and read modes. Group fields by the operator’s task, keep related short controls on one row, and collapse optional evidence or notes. Use native `TimeInput` for days and months and `TimeRangeInput` for periods; never substitute browser `input type="date"` or `type="month"` popups. A month-end selects one month; a cost report can select an inclusive month range.

### Responsibility boundaries

- `facility` stores agreed credit limits and reusable pricing/tenor terms. `facility_fee` is a fee rule; `sub_limit` partitions the existing limit rather than adding credit.
- `purchase_order` owns the current commercial order, items and invoice links. `business_partner` is the sole supplier/customer directory, with one role enum (supplier, customer or both); `supplier_bank` stores eligibility only.
- `facility_form`, displayed as **Financing request**, holds the application and its document facts. It can exist before a saved order and links one when available. Copied document facts are evidence, not an alternative current order or bank facility. Editing a request does not allocate credit or settle financing.
- `drawdown` owns the financing lifecycle and financial facts. `drawdown_charge` holds actual charges; fee rules only estimate charges until actuals exist.
- `bank_document` keeps the original evidence and extracted proposal. Native approval owns review and acceptance; no extra approval/status model or ledger is needed.
- `month_end` and `month_end_line` hold frozen closing snapshots. They are not a second editable financing ledger.
- Domain attachments name the business role of native files. The exported PDF pack’s signature spaces are paper content, not a second platform approval workflow.

## Surfaces

- Apps: `treasury` (`dashboard`, `drawdowns`, `costs`, `month_end`), `hedging` (`overview`, `book`), `purchasing` (`purchase_orders`, `facility_forms`), `configuration` (`banks`, `facilities`, `partners`, `fx_rates`)
- Syncs: files `month_end_line.sheet` (month-end export) and `purchase_order.import` (orders in and out), remote `fx_rate.mas_rates` (official rates)
- Kiosks: none
- Automations: `bank_document_read`, `daily_alerts`, `drawdown_allocate`, `drawdown_analysis`, `drawdown_cancel`, `drawdown_close_bill`, `drawdown_earmark_po`, `drawdown_record_advice`, `drawdown_settle`, `facility_form_pack`, `facility_form_read`, `fx_document_read`, `fx_proposal_read`, `hedging_snapshot`, `month_end_lock`, `month_end_preview`, `month_end_unlock`, `purchase_order_read`, `treasury_costs`, `treasury_overview`
- Policies: `bank_advices`, `bill_closing`, `facility_forms`, `finance`, `finance_system`, `fx_rates`, `fx_reader`, `month_end_closing`, `po_earmarks`, `purchase_orders`, `purchasing`, `reports`, `treasury`, `treasury_system`, `viewer`
- Custom fields: none
- Integrations: `mas_rates` (official daily exchange rates, read by the `fx_rate` `mas_rates` sync; the account is a tenant connection, never seeded)

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and direct-import `src/service/*/+verify.tla.ts` specs over pure `src/service/*/+service.ts` services. `fuselage build` writes `.norbital/` and the release artifact; run it only when a schema or release change is intended. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.

## Invariants

- A line's status only moves forward; a settled or cancelled line is sealed (`sealed_line`). Direct `drawdown.update` calls under `treasury` cannot move a line to `active` or `settled` or write settlement fields.
- Every figure comes from `src/service/calculations/+service.ts`, `src/service/treasury/+service.ts`, `src/service/purchasing/+service.ts` and `src/service/fx/+service.ts`; pages,
  automations and write callbacks share them. `usdOn` never falls back to future rates. Estimated charges are computed, never stored.
- Advice extraction and `bank_document.update.effect` schedule `drawdown_record_advice` or `drawdown_settle` directly under `bank_advices`; the line, charges
  and evidence share one native Treasury approval. Never add a direct allow to that automation policy.
- Automation-written discrepancy and reader notes use structured bilingual encoding via `src/service/notes/+service.ts` and append rather than overwrite.
- A locked month-end never changes (`locked_month`).
- Purchasing never writes treasury records and is scoped to its own purchase orders, financing requests (`facility_form`) and attachments (`facility_attachment`).

## Read next

- [`+agent.md`](./+agent.md) — the workspace brief Norbius loads.
- `README.md` and `docs/` — operator walkthrough and design detail.

Every titled form section uses a meaningful native section icon. Preserve the overview’s grouped total facilities, horizontal bank usage, funding-cost period, maturity, due-date and actionable Attention hierarchy. Reuse the existing financial helpers. The Overview's Attention tab and the daily notification share `src/service/attention/+service.ts` and `src/service/attention/io.ts`; change their rules together there, never duplicate a reminder model. A document's reading is its `read_status`; pages send one back to its reader through `src/lib/reading.ts`. Use `read` on `sys_workspace` / `sys_user` and `act` for personal display names and administrator workspace display names, not source edits.
