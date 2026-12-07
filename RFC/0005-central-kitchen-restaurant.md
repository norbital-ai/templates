# RFC-0005: Central Kitchen & Restaurant Operations

- **Status:** Proposed (2 open decisions)
- **Mode:** Create new template from [`../blank/`](../blank/)
- **Target:** `templates/central-kitchen/` (`norbital-central-kitchen`, visibility: `public`)
- **Core Goal:** Build a simpler, higher-value, AI-first restaurant & central kitchen management workspace covering recipe cards, AP→EP yield costing, multi-outlet stock & central kitchen MRP, two-tier Actual-vs-Theoretical (AvT) variance, and Xero accounting integration.

---

## 1. Industry & Open-Source Benchmark Research

### Commercial Incumbents — What Works vs. Where Operators Bleed

| Platform                  | Best At                                                                                      | Structural Failure Mode (Operator Reality)                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Apicbase**              | Deep Central Production Unit (CPU) MRP, multi-level sub-recipes, batch traceability          | **Concept & setup bloat:** 15+ modules (HACCP, carbon, procurement, CPU, menu); weeks of admin mapping before day-1 value           |
| **MarginEdge**            | Invoice OCR, Xero/QBO sync, "Commissary as Vendor" order-guide model                         | **Rigid invoice friction & weak manufacturing:** rejected photos stall managers; lacks true CK batch-yield variance; \$350+/site/mo |
| **Food Market Hub (FMH)** | SEA Central Kitchen standard: outlet orders → CK production planning → transfers → Xero      | **Kitchen-floor & supplier adoption wall:** traditional suppliers & line staff won't log into portals; GRNI/Xero code mismatches    |
| **MarketMan**             | Multi-unit POs & vendor catalogs                                                             | **Maintenance treadmill:** supplier pack-size swaps silently break theoretical food cost; line cooks fudge stock counts             |
| **Supy**                  | Multi-branch variance & supplier price-creep alerts                                          | Complex permission hierarchies; heavy report latency on multi-site reconciliation                                                   |
| **meez**                  | Best-in-class culinary recipe cards (EP/AP yield %, non-destructive scaling, auto-allergens) | Culinary tool only — no CK MRP, no stock ledger, no accounting sync                                                                 |
| **Restaurant365**         | Full GL accounting + restaurant ops fusion                                                   | **"The Beast":** accounting-first UI that kitchen staff refuse to touch                                                             |

### Open-Source GitHub References

| Repository                                                                                                        | Architecture & Scope                                                                                                          | What We Learn / Improve Upon                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[clawnify/OpenKitchen](https://github.com/clawnify/OpenKitchen)**                                               | React + Hono + Cloudflare D1; AI-agent-friendly BOH (ingredients, supplier invoices, nested sub-recipes, stock counts, HACCP) | Validates _"App as System of Record, AI as System of Action"_ over WhatsApp/email. **Gaps solved:** no multi-site CK MRP explosion, no site-isolated transfer ledger, no two-tier AvT, no Xero sync, no approval holds |
| **[ahmedali5530/restaurant-pos](https://github.com/ahmedali5530/restaurant-pos)**                                 | React + SurrealDB; multi-location stock transfers, UOM conversion, batch prep yields, TvA                                     | Validates location-scoped transfer ledgers and unit conversion. **Gaps solved:** tightly coupled to a monolithic POS; no invoice OCR, no accounting, no AI intake                                                      |
| **[MeroSayed27/sufracost](https://github.com/MeroSayed27/sufracost)**                                             | Python FastAPI; supplier price CSV/XLSX ingestion → recursive recipe cost & gross profit roll-up                              | Validates automated price-history → recipe cost cascade. **Gaps solved:** static costing tool only, no inventory or CK workflow                                                                                        |
| **[ishandutta2007/Awesome-Food-Cost-Management](https://github.com/ishandutta2007/Awesome-Food-Cost-Management)** | Curated index of open-source & SaaS food-cost, recipe, OCR, and TvA tools                                                     | Confirms the market splits into disconnected silos (recipe tools vs. invoice OCR vs. commissary MRP vs. accounting)                                                                                                    |

### The 3 Root Causes of Failure Across the Industry

1. **Concept Sprawl ("A Second Full-Time Job"):** Incumbents force 14–18 concepts (Ingredients, Sub-Recipes, Menu Items, Pack Units, Count Units, Recipe Units, Supplier Price Lists, Requisitions, Transfers, Prep Sheets, POs, GRNs, Invoices, Waste Logs, Stocktakes, GL Mappings). Setup takes 6–8 weeks and collapses the moment one supplier changes a pack size.
2. **The Kitchen Floor & Wet-Market Adoption Wall:** Line cooks, 4 AM central kitchen crews, and local wet-market suppliers will **not** operate ERP forms. When loose-produce deliveries, burnt batches, or late-night outlet orders stay in WhatsApp chats, inventory turns into "garbage in, garbage out."
3. **The Split-Brain Variance Blind Spot:** Healthy multi-unit food cost variance (AvT) is **≤ 1–2%**, yet most groups leak **4–8%** because incumbents mash two completely different leaks into one noisy month-end number:
   - **Central Kitchen Leak:** Supplier price creep, short-weight deliveries, and batch trim/cooking yield loss.
   - **Outlet Leak:** Over-portioning, unlogged waste, unrecorded transfers, and theft.
     _(Naive systems also commit a classic accounting bug: double-exploding a CK-supplied sub-recipe down to raw ingredients at the outlet on POS sales, creating phantom negative stock.)_

---

## 2. Winning on All 4 Metrics

### Metric 1 — Simpler: 5 Operator Concepts (Down from 15+)

Everything collapses into **5 mental concepts** backed by **7 root models** (+ 2 inline-edited owned line tables, 1 singleton `settings`):

| Operator Concept                 | Fuselage Model(s)                                                           | What It Eliminates                                                                    |
| -------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **1. Sites & Suppliers**         | `sites`, `suppliers`, `settings`                                            | Separate branch tables, warehouse trees, Xero tracking maps, cutoff calendars         |
| **2. Catalog & Recipe Cards**    | `items` (`kind: raw \| prep \| dish`) + owned `recipe_lines`                | Separate Ingredients, Sub-Recipes, Menu Items, Pack Conversion, Allergen & Par tables |
| **3. Unified Flow Orders**       | `orders` (`kind: transfer \| production \| purchase`) + owned `order_lines` | Separate Requisitions, Transfer Notes, CK Prep Sheets, POs, GRNs, and Supplier Bills  |
| **4. Stock & Two-Tier Variance** | `stock_movements` (append-only `locked` ledger) + `pos_sales`               | Manual stock sheets, shadow balance tables, separate waste/count/depletion logs       |
| **5. Accounting (Xero)**         | `accounting_journals` + Xero `ACCPAY` bills on `orders`                     | Manual month-end bookkeeping, duplicate invoice re-keying, broken outlet P&L splits   |

### Metric 2 — More Powerful: The Closed-Loop Central Kitchen Engine

```mermaid
flowchart LR
  O["Outlets (WhatsApp / 1-Tap)"] -->|"transfer orders"| MRP["CK MRP Explosion"]
  MRP -->|"net of CK stock"| P["CK Production Batches"]
  MRP -->|"grouped by supplier"| PO["Supplier POs"]
  PO -->|"Invoice Photo / PDF OCR + 3-Way Match"| L["Append-Only Stock Ledger"]
  P -->|"Raw Consume + Actual Batch Yield"| L
  O -->|"Transfer Dispatch & Receive"| L
  POS["POS Sales (CSV Sync / Webhook)"] -->|"Outlet-Level Depletion"| L
  L -->|"Two-Tier AvT Variance"| W["Weekly Margin Watchdog"]
  L -->|"ACCPAY Bills + Transfer/COGS Journals"| X["Xero (Per-Outlet Tracking)"]
```

- **Exact Two-Tier AvT Math (No Double-Depletion Bug):**
  - Every `prep` item declares `supply_mode: 'ck_central' | 'site_prep'`.
  - When an outlet logs POS sales, the engine explodes `dish` recipes recursively **and stops at `ck_central` prep items** (since the outlet stocks _Laksa Broth_, while the CK already consumed the raw _Dried Shrimp_ & _Galangal_ during batch production).
  - **CK Variance** = Raw Actual Usage − Theoretical Raw for Batches Produced + Batch Yield Loss (`expected_yield − actual_yield`).
  - **Outlet Variance** = Actual Usage (`Opening + Transfers In + Direct Purchases − Closing Count`) − Theoretical POS Depletion − Logged Waste.
  - Ranked by **dollar leakage**, not noisy percentages.
- **Recursive Cost, Yield & Allergen Cascade (`BigDecimal`):**
  - Moving weighted average cost per `(site, item)` updates on every `purchase_receipt` and `production_yield`.
  - AP→EP usable yield (`yield_pct`) automatically grosses up effective ingredient cost (`unit_cost / (yield_pct / 100)`).
  - Any raw cost change cascades topologically across the entire `raw → prep → dish` DAG (with cycle protection on `recipe_lines`), flagging every dish that breaches `target_fc_pct` weighted by trailing 30-day POS sales volume.
  - Allergens (`dairy`, `gluten`, `shellfish`, `nuts`, `soy`, `egg`, `sesame`, `fish`) auto-propagate upward from `raw` → `prep` → `dish`.
- **Automatic Price-Spike & Short-Delivery Guardrails (`ctx.approve`):**
  - Receiving a `purchase` order whose invoice unit price jumps above `settings.price_spike_pct` (default 5%) or whose delivered qty deviates from PO qty holds the receipt in native **`ctx.approve`** for Finance/Chef sign-off before posting to stock and Xero.
- **Real Xero Accounting Integration (`src/integration/xero/`):**
  - OAuth 2.0 Xero adapter + incremental syncs (`GET /TrackingCategories`, `GET /Accounts`, `GET /Contacts`).
  - **Supplier Bills (`POST /Invoices`, `Type: ACCPAY`):** Approved purchase receipts post directly to Xero with line-level Location Tracking and idempotent `InvoiceNumber` / external key.
  - **Manual Journals (`POST /ManualJournals`):**
    1. _CK → Outlet Internal Transfer Journal:_ `Dr. Outlet Inventory Asset (Tracking: Outlet)` / `Cr. CK Inventory Asset (Tracking: Central Kitchen)` (supports cost or optional configured markup mode).
    2. _Period COGS & Waste Close Journal:_ `Dr. Food COGS (Tracking: Site)` + `Dr. Spoilage/Waste Expense` / `Cr. Inventory Asset (Tracking: Site)` — strictly balanced (`SUM(debit) == SUM(credit)` in `BigDecimal`), locked per period.

### Metric 3 — Fuselage AI-First Edge

| Pain Point                                     | Traditional SaaS                                    | Our Fuselage Advantage                                                                                                                                                                                                               |
| ---------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Supplier wet-market & distributor invoices** | Manual typing or rigid \$350/mo human OCR queue     | Forward photo/PDF via **WhatsApp or Email** (or attach on Receiving) → `ctx.ai.sys_2.infer` extracts lines, resolves local pack aliases ("2 baskets chicken = 20 kg"), matches open PO, triggers `ctx.approve` on spikes             |
| **10 PM outlet order chaos & waste logging**   | Managers skip ERP; text CK supervisor on WhatsApp   | **Channel Intake + Envoy (`sys_envoy` + `on: sys_message`)**: outlet managers message natural orders or waste in WhatsApp → parsed into draft `transfer` orders & `waste` entries under their real `sys_user` policy                 |
| **Line cooks won't log into software**         | Printed binders go stale; batch yields never logged | **`shell: 'kiosk'` Kitchen Tablet App**: zero per-cook logins, non-destructive `0.5x / 1x / 2x / custom` recipe scaling, auto-allergens, 2-tap **Complete Batch (actual yield)** & **Log Waste**                                     |
| **Reactive month-end P&L surprises**           | Discover 6% food-cost bleed 35 days late            | **Scale-to-zero reactive watchdogs**: event triggers recalculate margins immediately on price changes; weekly `ctx.ai.sys_2.infer` Margin Brief pinpoints the top 3 dollar leaks (supplier spike vs. CK yield vs. outlet portioning) |
| **Ad-hoc what-if & planning**                  | Export 4 CSVs into Excel                            | **Norbius Copilot** under workspace ACLs: _"If chicken breast rises 12%, which dishes breach 32% food cost?"_ or _"Explode tomorrow's CK prep plan and supplier POs for all outlets."_                                               |

### Metric 4 — Proving Real Value (Verifiable & Seeded)

1. **Deterministic Financial & Operational Test Suite (`tests/*.test.ts`):**
   - Exact `BigDecimal` recursive costing across 3 levels (`raw → prep → prep → dish`) with AP→EP yield loss & cycle rejection.
   - Multi-outlet CK MRP explosion netting against CK on-hand stock & par levels, producing exact consolidated batches and supplier POs.
   - Two-tier AvT proof: proves CK batch yield loss appears **only** in CK variance, and outlet POS depletion stops cleanly at `ck_central` prep items (zero double-depletion), isolating outlet over-portioning to the exact gram and dollar.
   - Price-spike & short-weight invoice receiving triggers native `ctx.approve` hold, blocks premature ledger/Xero posting, and releases cleanly on approval.
   - Xero sync & journal balance tests (mocked via `t.fakes.links.answer`): `ACCPAY` bills carry site tracking options, `ManualJournals` strictly balance (`debits === credits`), and retries are idempotent.
   - Policy isolation tests: Outlet Manager sees/orders only their own site; CK Supervisor cannot approve supplier price-spike overrides; Finance sees bills/journals without editing master recipes; Kiosk cannot alter master recipes or costs.
2. **Realistic Demo Scenario (`seed/public/` + seeder):**
   - 1 Central Kitchen (_Central Kitchen — Shah Alam_) + 3 Outlets (_City Centre_, _Subang_, _Bangsar_) with realistic multi-tier menu (_Signature Laksa_, _Crispy Soy Chicken Rice_, _Mala Broth Bowl_), real sub-recipes, 2 suppliers, and seeded operational anomalies (1 live supplier price spike awaiting approval, 1 CK batch yield dip, 1 outlet with measurable AvT variance) so opening the workspace immediately proves dollar savings on screen 1.

---

## 3. Target Workspace Layout (`templates/central-kitchen/`)

- **Handle:** `norbital-central-kitchen` | **Directory:** `templates/central-kitchen` | **Visibility:** `public`
- **Models (7 root + 2 owned children + 1 singleton):**
  - `sites`, `suppliers`, `settings`
  - `items` (+ owned `recipe_lines`)
  - `orders` (+ owned `order_lines`)
  - `stock_movements` (`locked` append-only ledger)
  - `pos_sales` (+ `+csv.sync.ts`)
  - `accounting_journals`
- **Policies (4 clean teams + kiosk/automation scopes):** `kitchen_director` (full ops/recipes/approvals), `ck_supervisor` (CK production, dispatch, raw receiving), `outlet_manager` (site-scoped ordering, receiving, counts, waste, POS), `finance_controller` (invoice variance approval, Xero bills & journals, read-only costing/AvT).
- **Integrations:**
  - `src/integration/xero/+integration.ts` (OAuth 2.0 Xero REST: Contacts, Accounts, TrackingCategories, `ACCPAY` Bills, `ManualJournals`) + syncs
  - `src/integration/pos/+integration.ts` (Generic HMAC-verified POS daily sales webhook)
  - Built-in `+workspace.ts` opt-in connections: `whatsapp`, `email` (for supplier invoice intake & outlet ordering via Envoy)
- **Automations (scale-to-zero):**
  - `explode_ck_plan` (`mode: 'call'` + scheduled cutoff cron) — MRP explosion from outlet transfers + CK par → `production` + `purchase` orders
  - `receive_invoice_ocr` (`mode: 'call'` + `on: sys_message`) — Vision/OCR extraction & PO matching from WhatsApp/email/uploaded bills
  - `recalculate_recipe_costs` (`on: stock_movements` / `items`, `batch: '2s'`) — topological DAG cost & allergen roll-up + margin breach alerts
  - `post_pos_depletion` (`on: pos_sales`, `batch: '2s'`) — outlet-level theoretical stock depletion
  - `submit_stock_count` (`mode: 'call'`) — physical count → `count_adjustment` ledger rows + live two-tier AvT calculation
  - `post_to_xero` (`mode: 'call'`) — idempotent `ACCPAY` bill & balanced `ManualJournal` posting
  - `weekly_margin_brief` (weekly cron with `rest: '24h'`) — AI synthesis of top 3 dollar leaks
- **Apps (2 apps, 6 pages total):**
  1. **`kitchen` (Kitchen Ops):**
     - `Pulse` (live food cost %, margin alerts, pending approvals, top dollar leaks)
     - `Catalog & Recipes` (unified `raw`/`prep`/`dish` table + interactive Recipe Card representation with live cost tree & menu engineering matrix)
     - `Supply & MRP` (unified Orders board/table + 1-click CK MRP Explosion planner)
     - `Stock & Variance` (site-scoped stock on hand, fast stocktake sheet, two-tier CK vs. Outlet AvT variance breakdown)
     - `POS & Xero` (POS daily sales intake/CSV upload, Xero bill & journal queue, connection status)
  2. **`kiosk` (`shell: 'kiosk'` — Floor Tablet):**
     - `Prep & Scale` (touch-first Recipe Card scaler `0.5x/1x/2x/5x`, allergens, 2-tap Batch Yield Completion & Waste Logging)

---

## 4. Verification Plan

After scaffolding and authoring `templates/central-kitchen/`:

1. Run `bunx --cwd templates/central-kitchen fuselage check` (zero errors across models, policies, automations, migrations, i18n, layout, TypeScript).
2. Run `bunx --cwd templates/central-kitchen fuselage build` (generate migrations, `physical.json`, `snapshot.json`, `migrations.lock.json`, `norbital.template.json` counts).
3. Run `bun run --cwd templates/central-kitchen test` (all deterministic unit, policy, MRP, two-tier AvT, approval, OCR fake, and Xero sync tests passing).
4. Run `bun run check` from `templates/` and `bun run privacy` from realm root.

---

## 5. Norbius Evaluation Focus

- **Build:** Greenfield creation from `blank/` featuring topological DAG costing (`raw → prep → dish`) with cycle detection, `BigDecimal` weighted average cost & AP→EP yield math, CK MRP netting, OAuth 2.0 Xero REST + POS HMAC webhook, and multi-site row-level ACLs.
- **Preview:** 5-page Kitchen Ops cockpit (Pulse, Recipe Card cost tree, MRP board, AvT variance breakdown, Xero queue) plus touch-first `shell: 'kiosk'` Prep & Scale tablet UI.
- **Debug:** Verifying zero double-depletion across `ck_central` vs `site_prep` items, `BigDecimal` journal balance (`SUM(debit) === SUM(credit)`), idempotent Xero retries via `t.fakes.links.answer`, and `ctx.approve` price-spike holds blocking premature posting.

---

## 6. Open Decisions (Resolve Before Execution)

1. **Channel & Kiosk scope:** Include WhatsApp/Email Envoy + Floor Kiosk (`shell: 'kiosk'`) alongside Xero and POS CSV/webhook in the initial build?
2. **Locale & currency:** Default currency & region (`USD` generic vs. `MYR`/`SGD`) and message catalogs (`en` only vs. bilingual `en` + `zh`)?
