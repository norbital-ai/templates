# RFC-0001: Treasury & Finance Module — v2 Refactoring Plan

- **Status:** Proposed (4 open decisions)
- **Mode:** Enhance existing template
- **Target:** [`../treasury/`](../treasury/) (`norbital-treasury`)
- **Platform Target:** `@norbital-ai/fuselage 0.0.18` / `@norbital-ai/ui 0.0.14`
- **Core Goal:** Rebuild `templates/treasury` into a simpler, higher-value, genuinely **AI-first Corporate Treasury & Finance OS** improving on concept simplicity, real operator problem coverage, and native Fuselage leverage.

---

## 1. Executive Scorecard: Current v1 vs. Proposed v2

| Metric                            |                                                                                 Current (`treasury` v1) |                                                                                                                                                                                                                                                                                                                           Proposed (`treasury` v2) | Delta / Impact                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | ----------------------------------------------------------------------------------- |
| **Data Models**                   |                                                                                     26 models (9 roots) |                                                                                                                                                                                                                                                                                                                           **12 models (10 roots)** | **-54% models** while adding Cash Accounts, Bank Reconciliation & 13-Week Liquidity |
| **Document / Inbox Models**       | 5 separate models (`bank_document`, `po_document`, `facility_attachment`, `fx_document`, `fx_proposal`) |                                                                                                                                                                                                                                                                                                                         **1 unified `inbox_item`** | **-80% inbox sprawl**; zero manual bucket picking                                   |
| **Apps / Pages**                  |                                                                                       4 apps / 16 pages |                                                                                                                                                                                                                                                                                          **3 apps / 9 pages** (6 Treasury + 2 Setup + 1 Requester) | **-44% pages**; coherent operational cockpits                                       |
| **Automations**                   |                                        17 automations (6 trivial CRUD wrappers, 5 separate doc readers) |                                                                                                                                                                                                                                                                                                                    **6 high-leverage automations** | **-65% automations**; native model verbs + transforms do CRUD                       |
| **Policies**                      |                                                                    11 policies (4 human + 7 automation) |                                                                                                                                                                                                                                                                                                                **6 policies** (4 human + 2 system) | **-45% policies**; native `where` predicates + multi-gate approvals                 |
| **Core Operator Problems Solved** |                                                      Debt tracking, FX derivatives, bespoke Tue/Fri POs |                                                                                                                                                                                                      **Cash Position + Bank Reconciliation + 13-Week Liquidity + Credit/Trade Finance + FX Exposure Netting & Hedging + Complete Month-End Close** | Shifts from niche trade-credit tracker to full mid-market TMS                       |
| **AI & Fuselage Edge**            |           `sys_2.infer` on manual uploads only; 11-line `+agent.md`; 0 skills; 0 channels; polling cron | **Email/WhatsApp/Slack intake, `sys_1.decide` triage, Two-Tier `sys_2.infer` + CEL rules, steerable `sys_2.task`, `ctx.wake` zero-polling watchdog, `DateMatrix` 13-week workbench, `Table inline_edit`, `EventCalendar` timeline, multi-gate `ApprovalFlow`, semantic covenant search, 2 deterministic `run_js` skills, Envoy morning PDF brief** | Full AI-first operational edge                                                      |

---

## 2. Diagnosis of Current `templates/treasury`

Auditing [`../treasury/`](../treasury/) ([`docs/architecture.md`](../treasury/docs/architecture.md), [`docs/source-reference.md`](../treasury/docs/source-reference.md), and `src/`) reveals two simultaneous problems: **too many concepts** and **too narrow real-world value**.

### Where Complexity Leaks Today

1. **5 siloed document pipelines:** Operators must manually save files from email and upload them into the right bucket (`bank_document`, `po_document`, `facility_attachment`, `fx_document`, `fx_proposal`), backed by 5 separate AI automations and 4 separate policies.
2. **A bolted-on mini-ERP for one company's quirks:** `purchase_order`, `po_line`, `invoice`, `invoice_line`, `po_document`, `po_financing`, `facility_form`, and `facility_attachment` (8 models) hardcode **Tuesday/Friday payment dates** ([`purchase_order/+model.ts`](../treasury/src/data/model/purchase_order/+model.ts)), **kilogram quantities (`0.001 kg`)**, and a **`pdf-lib` wet-ink 3-role signature sheet** ([`+facility_form_pack.automation.ts`](../treasury/src/automation/+facility_form_pack.automation.ts)) instead of native Fuselage approvals.
3. **Child-table bloat for inline metadata:** `watch_point`, `letter_of_offer`, `facility_fee`, `sub_limit`, `supplier_bank`, and `drawdown_charge` live as 6 separate tables despite having no independent lifecycle outside their parent (suited to inline typed JSON / `StructuredData`).
4. **37 cryptic bank product acronyms:** [`products.ts`](../treasury/src/lib/products.ts) hardcodes `fbep`, `dbep`, `psil`, `psbl`, `ofcl`, `mctf`, `badd`, `efs`, `lis`, `tbl`, etc. instead of 6 clean financial instrument classes + bank product label.
5. **Legacy Excel migration scars:** `drawdown.status = 'unclear'` and `month_end.source = 'excel'` complicate every query, state machine, and UI branch.
6. **17 automations doing model-layer work:** `drawdown_allocate`, `drawdown_cancel`, `drawdown_earmark_po`, `drawdown_record_advice`, and `drawdown_settle` exist as standalone automations rather than clean model transitions/transforms/approvals.

### Verified Defects & Governance Flaws Fixed in v2

Auditing the live source also surfaced concrete bugs in v1 that the refactor eliminates cleanly:

- **Self-approval friction vs. wide-open backdoor:** Manual clicks on `drawdown_record_advice`/`drawdown_settle` force Treasury to approve their own entry, while [`+treasury.policy.ts`](../treasury/src/access_control/policy/+treasury.policy.ts) grants unrestricted `drawdown: { update: {} }`, bypassing approval and discrepancy checks entirely.
- **Facility currency mismatch bug:** [`treasury.ts`](../treasury/src/lib/treasury.ts) ignores `facility.currency` and sums non-USD credit limits raw as USD; [`charges.ts`](../treasury/src/lib/charges.ts) hardcodes `currency: 'USD'` and drops non-USD bank fees.
- **Silent FX rate truncation after ~2.3 years:** [`fx.ts`](../treasury/src/lib/fx.ts) queries `fx_rate` ascending (`limit: 10000`), silently dropping the newest rates once history passes 10k rows; `+fx_rates_fetch` also misuses `rest: '7d'` on an external-poll cron (creating permanent rate holes).
- **Silent gaps & UX breaks:** [`attention.ts`](../treasury/src/lib/attention.ts) fetches `facility.expiry_date` but never alerts on it; `fx_document_read` never populates `fx_fixing.fixing_rate` from bank fixing notices; `facility/+representation.svelte` references a non-existent `notes` field; action buttons render unconditionally for read-only roles; and [`fx.ts`](../treasury/src/lib/fx.ts) leaks a hardcoded bespoke direction string (`'ops buys'`/`'ops sells'`) into public logic.

### Real Treasury & Finance Pain Points Missing Today

1. **No Cash Visibility or Bank Accounts:** Tracks _debt_ (`drawdown`) but not _cash_. Finance teams still open 3–6 bank portals every morning to copy closing balances into Excel and decide whether to pay from cash or draw a credit line.
2. **No Bank Statement Reconciliation:** No MT940 / CAMT.053 / CSV bank statement ingestion or matching against payables, receivables, loan repayments, or FX settlements.
3. **No Rolling 13-Week Liquidity Forecast:** No unified cash-in / cash-out projection combining opening cash, AR receipts, AP payables, recurring payroll/rent/tax, facility maturities, and FX settlements.
4. **No FX Exposure Netting:** FX hedges (`fx_deal`) sit isolated in a separate app with no connection to open foreign-currency payables/receivables/debt — operators cannot see **net unhedged exposure** or **hedge ratios** by currency and month.
5. **No Zero-Touch Channel Intake & Weak AI Posture:** [`src/agent/+agent.md`](../treasury/src/agent/+agent.md) is 11 lines with zero workspace skills, zero channel `connections`, zero Envoys, zero `sys_1.decide` triage, zero `sys_2.task` background workers, zero semantic search, and a daily polling cron (`0 8 * * *`) instead of reactive `ctx.wake` deadlines.
6. **Single-Region Lock-In:** Hardcoded Singapore `mas_rates` API key (broken out of the box without credentials), USD-only reporting, and April 1 financial year.

---

## 3. Reference Open-Source Systems on GitHub

Rather than inventing abstractions from scratch, v2 synthesizes proven domain patterns from leading open-source finance and treasury repositories on GitHub:

| Open-Source Reference (GitHub)                                                                                                                                                                                                                                                                  | Architectural Pattern Borrowed                                                                                                                                                                                                                                                           | How It Maps to Fuselage `0.0.18`                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Modern-Treasury/modern-treasury-openapi](https://github.com/Modern-Treasury/modern-treasury-openapi)**                                                                                                                                                                                       | **4-primitive money-movement ontology:** `internal_accounts` (cash & facilities), `expected_payments` (planned inflows/outflows with reconciliation bounds), `payment_orders` (executed disbursements/drawdowns), and `transactions` / `ledger` (bank lines + immutable audit records).  | Replaces 26 fragmented tables with 4 core transactional primitives: `account`, `cashflow`, `financing`, `bank_transaction` (+ `period_close`).                                                     |
| **[midday-ai/midday](https://github.com/midday-ai/midday)**                                                                                                                                                                                                                                     | **Unified "Magic Inbox" (`packages/db/src/queries/inbox-matching.ts`):** Single inbox fed by email/uploads + fast LLM enrichment + multi-dimensional confidence scoring (amount, currency, date proximity, counterparty/semantic similarity) → auto-match vs suggested match vs pending. | Replaces 5 document models with one `inbox_item` fed by Fuselage `connections` (`email`/`whatsapp`/`slack`) + `sys_1.decide` + Two-Tier `sys_2.infer`.                                             |
| **[OCA/account-financial-reporting](https://github.com/OCA/account-financial-reporting)** (`mis_builder_cash_flow`, `account_liquidity_forecast`) & **[OCA/bank-statement-import](https://github.com/OCA/bank-statement-import)** / **[OCA/bank-payment](https://github.com/OCA/bank-payment)** | Direct-method rolling liquidity forecast combining **due-date obligations** + **recurring cash plans** + **manual overrides**; standard **MT940 / CAMT.053 / CSV** bank imports and **ISO 20022 `pain.001`** payment batch exports.                                                      | Rendered in **`DateMatrix`** (13-week editable grid with Excel TSV paste) + `bank_transaction` **`+statement.sync.ts`** (`CustomParser` for MT940/CAMT.053/CSV) + streaming `pain.001`/CSV export. |
| **[WoLpH/mt940](https://github.com/WoLpH/mt940)** & **[svenstaro/mt940-rs](https://github.com/svenstaro/mt940-rs)**                                                                                                                                                                             | Strict SWIFT MT940 (`:60F:`, `:61:`, `:86:`, `:62F:`) parsing into typed opening/closing balances and statement entries.                                                                                                                                                                 | Implemented as a zero-dependency pure-TS `CustomParser` in `bank_transaction/+statement.sync.ts` (isolate-safe).                                                                                   |
| **[frappe/erpnext](https://github.com/frappe/erpnext)** (`bank_reconciliation_tool`, `Bank Transaction`) & **[frappe/lending](https://github.com/frappe/lending)**                                                                                                                              | Clean separation between Bank Account / Credit Facility terms and individual Loan / Drawdown lifecycles, plus standalone Bank Transaction matching decoupled from heavy ERP PO/inventory schemas.                                                                                        | `account` (`cash` \| `credit_line` \| `term_loan`) vs `financing` (drawdowns/LCs/loans) + `bank_transaction` polymorphic matching.                                                                 |
| **[formancehq/ledger](https://github.com/formancehq/ledger)**                                                                                                                                                                                                                                   | Immutable multi-currency balance snapshots and period-close integrity (never rewriting closed periods).                                                                                                                                                                                  | `period_close` + `period_close_line` with native `locked` constraints covering Cash + Debt + FX MTM.                                                                                               |
| **[OneWave-AI/claude-skills](https://github.com/OneWave-AI/claude-skills)** (Cash Flow Forecaster) & **[chrisshayan/agentic-tlm](https://github.com/chrisshayan/agentic-tlm)**                                                                                                                  | Pure-code deterministic financial skills (13-week cash forecast, liquidity crunch detection, FX VaR/stress tests) run by AI agents instead of error-prone LLM arithmetic.                                                                                                                | Shipped as Fuselage workspace skills under `src/agent/skill/` executed via Norbius `run_js { file }` with `BigDecimal` precision.                                                                  |

---

## 4. Target Data Architecture (26 Models → 10 Concepts / 12 Models)

```mermaid
flowchart LR
    S["treasury_settings (Singleton Policy & Thresholds)"]
    CP["counterparty (Banks, Suppliers, Customers, Brokers)"]
    ACC["account (Cash Accounts & Credit Facilities + inline fee_rules, sub_limits, covenants)"]
    CF["cashflow (Expected AR/AP, POs, Recurring, Financing Requests + inline lines)"]
    FIN["financing (Drawdowns, LCs, Bills, Loans + inline charges)"]
    BTX["bank_transaction (MT940 / CAMT.053 / CSV Lines + AI Reconciliation)"]
    FXC["fx_contract + fx_fixing (Forwards, TRFs, KO/KI, DCIs, Proposals & Exposure Netting)"]
    FXR["fx_rate (Zero-Config ECB/Public + MAS)"]
    INB["inbox_item (Unified Email/Chat/Upload AI Document & Quote Inbox)"]
    CLS["period_close + period_close_line (Immutable Cash + Debt + FX MTM Close)"]

    CP --> ACC
    CP --> CF
    CP --> FIN
    CP --> FXC
    ACC --> FIN
    ACC --> BTX
    CF -.->|funded by| FIN
    BTX -.->|reconciles| CF
    BTX -.->|reconciles| FIN
    BTX -.->|reconciles| FXC
    INB -.->|stages updates via approval| FIN
    INB -.->|extracts & matches| CF
    INB -.->|extracts & matches| FXC
    INB -.->|syncs review/covenants| ACC
    FXR -.->|revalues| CLS
    ACC -.-> CLS
    FIN -.-> CLS
    FXC -.-> CLS
```

### Model-by-Model Blueprint

| #   | Model                                              | Replaces (v1)                                                                                                                 | Key Fields & Fuselage `0.0.18` Primitives                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **`treasury_settings`**                            | Hardcoded constants across `src/lib/*`                                                                                        | Singleton (`reporting_currency`, `entities[]` legal-entity list for group roll-ups without a separate entity table, `fiscal_year_start_month`, `payment_weekdays[]`, `cash_floor`, `dual_approval_threshold`, `executive_approval_threshold`, `hedge_target_min_pct`, `hedge_target_max_pct`, `brief_channel` ref → `sys_integration`).                                                                                                                                                                                                                                                                                                                                                                               |
| 2   | **`counterparty`**                                 | `business_partner`, `supplier_bank`, `bank` (partial), `watch_point`                                                          | `code` (`import_key`), `name`, `roles` (`enum` many: `bank \| supplier \| customer \| broker`), `aliases[]`, `country`, `payment_terms`, `cut_off_time`, `contacts[]` (typed JSON), `eligible_banks` (`ref` many → `counterparty`), `watch_points[]` (typed JSON, **semantic index**).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3   | **`account`**                                      | `facility`, `facility_fee`, `sub_limit`, `letter_of_offer` + **NEW Cash Accounts**                                            | Polymorphic `kind: 'cash' \| 'credit_line' \| 'term_loan'` (variant UI via `create_toggle_group`). `bank` (`ref`), `currency`, `status` (`active \| closed`), `opening_balance`, `opening_date`, `credit_limit`, `margin_pct`, `day_count_basis`, `interest_rounding`, `max_tenor_days`, `review_date`, `expiry_date`, `offer_document` (`file`), `covenants` (`text` markdown, **semantic index**), inline typed JSON `fee_rules[]` & `sub_limits[]`.                                                                                                                                                                                                                                                                |
| 4   | **`cashflow`**                                     | `purchase_order`, `po_line`, `invoice`, `invoice_line`, `facility_form`, `facility_attachment`, `po_financing` (7 models → 1) | `direction: 'outflow' \| 'inflow'`, `category: 'supplier_order' \| 'supplier_invoice' \| 'customer_receipt' \| 'payroll' \| 'tax' \| 'opex' \| 'financing_request' \| 'other'`, `state`: `draft → submitted → scheduled → settled \| cancelled`, `counterparty`, `reference`, `currency`, `amount`, `fx_rate`, `amount_base` (CEL `computed`), `due_date`, `recurrence` (`none \| weekly \| monthly \| quarterly`), `funding_method` (`cash \| tt \| lc \| credit_line`), `pay_from_account` (`ref` → `account`), `financing` (`ref` → `financing`), inline typed JSON `lines[]` (qty, unit, unit_price, amount — supports 5-point invoice verification without 2 extra line tables), `verification_findings` (JSON). |
| 5   | **`financing`**                                    | `drawdown`, `drawdown_charge`                                                                                                 | Clean 6-class `instrument: 'invoice_finance' \| 'letter_of_credit' \| 'trust_receipt' \| 'revolving_loan' \| 'term_loan' \| 'guarantee'` + optional `bank_product_label`. `state`: `earmarked → applied → active → settled \| cancelled` (no legacy `unclear`). Preserves exact `BigDecimal` interest/accrual, `converted_from` self-ref (zero double-counting bill conversions), inline typed JSON `charges[]` (preserving actual-suppresses-estimate stage rules), and `locked` `sealed_line` constraint.                                                                                                                                                                                                           |
| 6   | **`bank_transaction`**                             | **NEW**                                                                                                                       | Imported via `+statement.sync.ts` (**MT940 / CAMT.053 / CSV / XLSX** `CustomParser`). `account` (`ref`), `external_id` (`unique` per account for idempotent imports), `value_date`, `direction: 'credit' \| 'debit'`, `currency`, `amount`, `balance_after`, `raw_description`, `counterparty` (AI-enriched `ref`), `reference`, `reconciliation_state: 'unmatched' \| 'suggested' \| 'matched' \| 'excluded'`, polymorphic `matched_to` (`ref` to `['cashflow', 'financing', 'fx_contract']`), `match_confidence`, `match_reason`.                                                                                                                                                                                   |
| 7   | **`fx_contract`** + child **`fx_fixing`**          | `fx_deal`, `fx_fixing`, `fx_proposal`                                                                                         | Preserves v1's derivative engine (11 structures, sequential payoff engine, 3,000-path bootstrap simulator, spot scenarios, barrier watch, plus DCI valuation). Eliminates separate `fx_proposal` root by using `state: 'proposal' \| 'draft' \| 'live' \| 'closed'` + `proposal_group` label. Adds live **Exposure & Hedge Ratio** linkage against open `cashflow` + `financing` obligations by currency & month, and **auto-populates `fx_fixing.fixing_rate`** from ingested bank fixing notices (via `inbox_item` → approval). Keeps `fx_fixing` as owned child for date-indexed `EventCalendar` & inline-editable fixing tables.                                                                                  |
| 8   | **`fx_rate`**                                      | `fx_rate`                                                                                                                     | `(currency, rate_date)` unique, 12-scale `rate_to_base`, `source`, `preliminary`. Works out of the box via public central-bank feed (`ctx.web.read`) + optional authenticated `mas_rates` upgrade.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 9   | **`inbox_item`**                                   | `bank_document`, `po_document`, `facility_attachment`, `fx_document`, `fx_proposal` (5 models → 1)                            | Unified AI intake from **Email / WhatsApp / Slack / Telegram** (`source_message` → `sys_message`) or manual dropzone (`file` / `raw_text`). `doc_kind` (`drawdown_advice \| settlement_advice \| supplier_invoice \| purchase_order \| fx_confirmation \| fx_proposal \| letter_of_offer \| bank_statement \| other`), `state: 'pending' \| 'extracted' \| 'matched' \| 'applied' \| 'dismissed' \| 'failed'`, `confidence`, `extracted` (typed JSON), `checks` (arithmetic/discrepancy findings), polymorphic `target` (`ref` to `['financing', 'cashflow', 'fx_contract', 'account']`). `locked` once `applied`.                                                                                                    |
| 10  | **`period_close`** + child **`period_close_line`** | `month_end`, `month_end_line`                                                                                                 | Immutable month-end close capturing **all three books** (`line_kind: 'cash_balance' \| 'financing_obligation' \| 'fx_mtm'`) revalued at month-end `fx_rate` (including unrealized FX revaluation gain/loss vs. booking rate), with native `locked` constraints and streaming `emit(rows)` XLSX/CSV journal-ready export (`+sheet.sync.ts`). Drops `source: 'excel'` legacy hack.                                                                                                                                                                                                                                                                                                                                      |

---

## 5. Leveraging Fuselage `0.0.18` for an AI-First Unfair Edge

### A. Unified Channel Intake & Autonomous Triage (`connections` + `sys_1.decide` + Two-Tier `sys_2.infer` + Keyed `sys_2.task`)

- Opt into built-in workspace channels in `src/+workspace.ts`:
  ```ts
  connections: [
  	{
  		type: 'email',
  		title: 'Treasury Inbox',
  		description:
  			'Ingests bank advices, FX confirmations, quotes, and supplier invoices automatically.'
  	},
  	{
  		type: 'whatsapp',
  		title: 'Treasury Desk WhatsApp',
  		description: 'Captures banker FX quotes and delivers executive liquidity briefs via Envoy.'
  	},
  	{
  		type: 'slack',
  		title: 'Finance Slack',
  		description: 'Routes approval alerts, discrepancy notices, and morning treasury briefs.'
  	}
  ];
  ```
- **Zero-touch document flow (`intake_triage`, `on: [{ model: 'sys_message', verbs: ['create'] }, { model: 'inbox_item', verbs: ['create'] }]`, `batch: '2s'`):**
  1. **Fast cheap triage (`ctx.ai.sys_1.decide`):** 3-second bounded call classifies incoming email/chat/upload into `doc_kind` + `is_actionable` (`noul`) + `urgency` (`score`). Drops noise before spending System 2 tokens.
  2. **Universal parsing (`ctx.convert.ingest`):** Parses PDFs (including password-protected bank advices & scanned page images), XLSX/CSV, and images.
  3. **Verified structured extraction + 3-way matching (Two-Tier `ctx.ai.sys_2.infer`):** Uses `tools: ['read']` + **CEL `rules`** (e.g. `lines.sum() == total`, `due_date > start_date`, currency matches account) + `refuse()` on unreadable scans to extract exact bank figures, match against open `financing` / `cashflow` / `fx_contract` / `account` rows, compute live arithmetic checks, and stage a **native `ctx.approve` update** — never silently mutating money.
  4. **Autonomous Discrepancy Investigator (`ctx.ai.sys_2.task({ key: 'discrepancy:<id>', files })`):** When a bank advice overcharges interest/fees (exceeding facility rounding/fee rules) or an invoice fails 5-point tolerance checks, a keyed steerable system agent reads the facility's `letter_of_offer` / `covenants` + `sys_message` thread history, files a cited discrepancy breakdown on the record, and drafts a ready-to-send query email to the bank RM.

### B. Institutional Multi-Gate Governance (`ApprovalFlow` `0.0.18`)

Replace the legacy `pdf-lib` paper sign-off sheet and single-step approvals with real corporate treasury controls directly in policy verdicts:

- **Bank advice mutations (`treasury_automation`):** Always held via `ctx.approve` for Treasury review (preserved invariant).
- **Tiered Payment / Financing / FX Execution Approvals:** Read thresholds from `treasury_settings` inside policy verdicts:
  - `< dual_approval_threshold`: Direct Treasury execution (single-step review if initiated by Finance/AI).
  - `>= dual_approval_threshold`: **2-of-N Quorum** (`required: 2`, `distinct_approvers: true`) so no single person can initiate and approve.
  - `>= executive_approval_threshold`: **Parallel-AND Gates** (`all: [{ teams: [treasuryTeam] }, { teams: [executiveTeam] }]`, `distinct_approvers: true`, `superseded_by: [executiveTeam]`).
- **`on_approved` `CarriedWrites`:** Facility utilization, bill conversions, and `inbox_item.state = 'applied'` commit atomically only when final sign-off clears; rejection rolls back cleanly.

### C. Zero-Polling Reactive Treasury Watchdog (`ctx.wake`)

Replace the polling `0 8 * * *` `daily_alerts` cron with **`treasury_watchdog`** (`on: [financing, cashflow, fx_contract, account]`, `batch: '2s'`, **`ctx.wake` horizon cursor**):

- Computes the exact earliest upcoming deadline across all active records (T-7d loan maturity, T-14d LC expiry, T-1d FX fixing, T-60d facility review, overdue AP/AR, cash floor breach).
- Arms `yield* ctx.wake(nextDeadline ?? null)` — fires with **1-second precision** when a deadline hits, and sleeps at zero compute when idle (`null`).

### D. Spreadsheet-Native Operational Surfaces (`@norbital-ai/ui 0.0.14`)

1. **13-Week Liquidity Workbench (`DateMatrix`):** Accounts & Cash Categories × Rolling 13 Weeks/Days with live opening cash, inflows, outflows, financing maturities, FX settlements, **inline forecast editing, Excel TSV copy/paste**, locked closed-period cells, and cash-floor breach highlights.
2. **Rapid Reconciliation & Fixing Grids (`Table inline_edit`):** Inline editing + range fill for `bank_transaction` reconciliation overrides, `fx_fixing` bank rate entry, and `financing` earmark allocations without modal hopping.
3. **Maturity & Fixing Wall (`EventCalendar` `view="timeline"`, `resources` = Banks/Facilities):** Visual horizontal swimlanes showing every bank's upcoming maturities, LC expiries, facility review dates, and FX settlement dates.
4. **Interactive Cross-Filtered Cockpit (`Chart` `on_select`):** Clicking a currency or bank bar filters the underlying cash/debt/hedge breakdown live.

### E. Executive Morning Brief via Envoy (`ctx.convert.record` + `ctx.notify`)

Modeled after [`../portfolio-manager/src/automation/+portfolio_agent.automation.ts`](../portfolio-manager/src/automation/+portfolio_agent.automation.ts):

- Weekday morning automation (`rest: '7d'`) computes exact `BigDecimal` consolidated cash, facility headroom, 13-week cash trough, net FX exposure & barrier alerts, and 7-day maturities.
- Runs **one** cited `ctx.ai.sys_2.infer` executive commentary, renders the brief record to PDF via `ctx.convert.record`, and pushes it via `ctx.notify({ via: ['email', envoyChannelId], attachments: [pdf] })` to CFO/Treasury subscribers on WhatsApp/Slack/Telegram/Email.
- Replying to the WhatsApp/Slack message continues directly with the **Treasury Envoy** (e.g., _"What if EUR drops 4%?"_ or _"Which bank is cheapest for a \$500k 60-day IF?"_).

### F. Deterministic AI Skills & Semantic Covenant Search

- **`src/agent/skill/liquidity_simulator/+skill.md`:** Pure-JS `BigDecimal` 13-week stress tester (AR delay shocks, rate hikes, optimal cash-vs-credit-line funding plan) outputting downloadable `/out` CSV/Markdown reports.
- **`src/agent/skill/fx_quant/+skill.md`:** Pure-JS exposure netting, hedge ratio gap analysis, bank FX proposal comparison, and 3,000-path historical bootstrap simulation via `run_js { file }`.
- **Semantic Indexes (`indexes: { semantic }` + `ctx.ai.embed`):** Indexed over `account.covenants`, `counterparty.watch_points`, and `inbox_item.extracted` so Norbius answers natural-language banking-clause questions accurately.

---

## 6. Surface Simplification (4 Apps / 16 Pages → 3 Apps / 9 Pages)

| App                      | Pages                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Audience                                                                        | Replaces (v1)                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **`treasury`** (6 pages) | 1. **`command`** (Overview: Cash + Credit + FX Exposure + Action Queue)<br>2. **`liquidity`** (13-Week `DateMatrix` + Maturity `EventCalendar` Timeline)<br>3. **`inbox`** (AI Document Inbox + Bank Reconciliation `Table inline_edit`)<br>4. **`financing`** (Financing Ledger + Cash Flows/Requests + Borrowing Cost Optimizer)<br>5. **`hedging`** (FX Exposure & Hedges/Proposals + Fixings `Table inline_edit`)<br>6. **`close`** (Month-End Cash/Debt/FX Close + Streaming Export) | Treasury, Finance, Executives/Viewers                                           | `treasury` (6 pages) + `hedging` (4 pages) + `purchasing` (3 pages) |
| **`requests`** (1 page)  | 7. **`my_requests`** (Own `cashflow` PO/invoice/financing requests with PDF upload, native approval status & `ctx.preview_pdf` pack)                                                                                                                                                                                                                                                                                                                                                      | Requesters / Purchasing (isolated via native `where: { created_by: actor.id }`) | `purchasing` (3 pages, without exposing bank/treasury data)         |
| **`setup`** (2 pages)    | 8. **`banking`** (Tabbed Accounts/Facilities + Counterparties)<br>9. **`settings`** (Singleton `treasury_settings` + `fx_rate` table & live refresh)                                                                                                                                                                                                                                                                                                                                      | Treasury, Finance (RO on banking terms), Viewers                                | `configuration` (3 pages) + `purchasing/partners`                   |

---

## 7. Phased Implementation & Verification Plan

### Phase 1 — Foundation & Core Schema (Models + Policies + Pure Engine)

1. Pin `package.json` to `@norbital-ai/fuselage 0.0.18` and `@norbital-ai/ui 0.0.14`; simplify `src/+workspace.ts` (crisp preset `theme`, `connections`, `ai: { embeddings }`, `convert: { to: ['pdf'] }`).
2. Author the 12 clean models (`treasury_settings`, `counterparty`, `account`, `cashflow`, `financing`, `bank_transaction`, `fx_contract` + `fx_fixing`, `fx_rate`, `inbox_item`, `period_close` + `period_close_line`) with CEL `computed` fields, native `locked` constraints, and `{ semantic }` indexes.
3. Author the 6 policies (`treasury`, `finance`, `requester`, `viewer`, `treasury_automation`, `period_closing`) with declarative `where` grants and multi-gate `ApprovalFlow` verdicts (`required`, `all`, `distinct_approvers`).
4. Refactor `src/lib/` pure `BigDecimal` engines:
   - Keep & clean `calculations.ts`, `treasury.ts` (all-in cost optimizer, headroom, accruals, fixing currency mismatch), and `fx.ts` (11 structures + 3,000-path bootstrap + **new** `exposureNetting()`, fixing rate truncation).
   - Add `liquidity.ts` (13-week direct-method cash flow matrix + cash-floor alerts), `reconcile.ts` (multi-dimensional confidence scorer), and `mt940.ts` / `camt053.ts` (pure-TS isolate-safe parsers).
   - Co-locate single-model services under `src/data/model/<name>/service/`.
5. **Checkpoint:** `fuselage check` + unit tests (`calculations`, `liquidity`, `reconcile`, `mt940`, `fx`, `exposure`).

### Phase 2 — Syncs, Automations & AI Layer

1. Author `bank_transaction/+statement.sync.ts` (MT940 / CAMT.053 / CSV / XLSX import) and `period_close/period_close_line/+sheet.sync.ts` (streaming `emit(rows)` XLSX/CSV export) + optional `cashflow/+payment_batch.sync.ts` (ISO 20022 `pain.001` / CSV export).
2. Author the 6 automations: `intake_triage`, `bank_reconcile`, `treasury_watchdog` (`ctx.wake`), `executive_brief` (`ctx.convert.record` + `ctx.notify`), `fx_rates_sync` (zero-config public + `mas_rates`), and `financing_ops` (`convert_bill` + `period_close_run`).
3. Author rich `src/agent/+agent.md`, `src/agent/+agent.external.md`, `src/agent/AGENTS.md`, and the 2 deterministic skills (`liquidity_simulator`, `fx_quant`).
4. **Checkpoint:** Scoped `@effect/vitest` tests covering all 6 policies, multi-gate approvals & rollback, `intake_triage` with scripted AI cassettes, MT940/CAMT.053 import + reconciliation scoring, atomic bill conversion, `ctx.wake` horizon scheduling, and immutable period close.

### Phase 3 — Operational Surfaces & Representations

1. Build the 3 apps / 9 pages using `@norbital-ai/ui 0.0.14` primitives (`DateMatrix`, `Table inline_edit`, `EventCalendar` timeline, `Chart` `on_select`, `async_action`, `reactive_query.state`) and focused `+representation.svelte` hubs.
2. Add walkthrough `landmarks`, bilingual `en` + `zh` message catalogs (`messages(..., { partial: true })`), and `ctx.preview_pdf` for requisition packs and morning briefs.
3. Update `seed/public/sys_team.json`, `seed/+seeder.ts`, synthetic demo fixtures (cash + debt + FX + MT940 + inbox dataset), and generate fresh migrations (`fuselage build`).
4. **Checkpoint:** `fuselage check`, `fuselage test`, `fuselage build`, and live UI walkthrough across all roles (Treasury, Finance, Requester, Viewer).

---

## 8. Norbius Evaluation Focus

- **Build:** Aggressive destructive refactor (26 → 12 models) without leaving legacy shims; isolate-safe MT940/CAMT.053 parsers; multi-gate `ApprovalFlow` (`required`, `all`, `distinct_approvers`, `CarriedWrites`).
- **Preview:** `DateMatrix` 13-week editable grid with TSV paste, `Table inline_edit`, `EventCalendar` bank timeline, cross-filtered `Chart`, PDF morning brief & requisition preview, strict role-based button/page visibility.
- **Debug:** Eliminating all 4 verified v1 defects (approval bypass, currency summation bug, 10k FX rate truncation, missing expiry/fixing alerts), replaying clean migrations, and passing scripted AI + `TestClock` suites.

---

## 9. Open Decisions (Resolve Before Execution)

1. **In-place refactor vs. staged template:** Refactor `templates/treasury` directly (regenerating migrations & demo seed fixtures) or stage alongside as a new template first?
2. **FX derivative depth:** Keep v1's full 11-structure derivative engine (TRF, KO/KI, Accumulator, DCI + 3,000-path bootstrap simulator) paired with the new Exposure Netting view, or simplify to standard Forwards/Swaps/Options?
3. **Procurement / PO boundary:** Collapse POs, invoices, and financing requests into the unified `cashflow` model (with inline `lines[]` for 5-point invoice cross-checking), or retain a dedicated standalone `purchase_order` model for heavy commodity-trading buyers?
4. **Payment batch export:** Include ISO 20022 `pain.001` XML + CSV bank payment-run file export on `cashflow`, or keep `period_close` XLSX/CSV + MT940/CAMT.053 statement import as the initial file syncs?
