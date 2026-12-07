# RFC-0004: Barcode & RAIN RFID Warehouse Management System (WMS)

- **Status:** Proposed — Scope Locked (ready to build)
- **Mode:** Create new template from [`../blank/`](../blank/)
- **Target:** `templates/wms/` (`norbital-wms`, visibility: `public`, bilingual `en` + `zh`)
- **Core Goal:** Build a full Barcode-ready and RAIN RFID-ready Warehouse Management System that is simpler (fewer floor concepts), more powerful on real warehouse failure modes, AI-first via native Fuselage primitives, and rigorously proven with conformance & workflow tests.

### Locked Decisions (Confirmed)

1. **Repository & handle:** Public starter in `templates/wms/` (`key: "norbital-wms"`).
2. **Primary vertical profile (seeds & demo proof):** General 3PL / Distribution (hybrid barcode + RAIN RFID + cold-chain FEFO zone).
3. **App surface:** 3 core apps (`operations`, `floor_kiosk`, `configuration`).

---

## 1. Industry Research: Where Warehouses Actually Bleed Money

Industry benchmarks across 3PL, e-commerce fulfillment, wholesale distribution, and cold-chain operations point to five hard realities:

| Operational Metric           | Industry Reality                                                                                                             | Root Cause & Financial Impact                                                                      |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| **Labor & Picking Share**    | Labor is **50–65%** of warehouse opex; **picking alone is 50–55% of labor**                                                  | Poor slotting, unsorted walk paths, and short-picks forcing supervisor hunts                       |
| **Inventory Accuracy**       | Manual **75–83%** → Barcode **85–95%** → RAIN RFID **95–99.5%+**                                                             | Scan fatigue & rigid multi-screen RF-gun menus trigger workarounds and phantom stock               |
| **Mis-Pick Cost**            | **3×–5×** original shipping cost (+ B2B chargebacks); 99% accuracy at 100k orders = **1,000 errors/yr**                      | Line-of-sight blind spots, manual lot/SKU re-entry, unverified dock exits                          |
| **Throughput (500 cartons)** | Barcode receiving: **2–3 hrs** (multi-worker) vs. RFID: **15–30 min** (1 worker); cycle counts **up to 75% faster**          | Sequential single-item scans vs. simultaneous non-line-of-sight bulk reads                         |
| **Dock-to-Stock & AI ROI**   | Standard **24–48 hrs**; AI ASN/BOL extraction cuts dock-to-stock **up to 80%**; dynamic slotting lifts pick speed **20–30%** | Clerks manually re-keying emailed PDF packing slips/ASNs and reconciling variances in spreadsheets |

### 2025–2027 Hardware & Standards Convergence

- **GS1 Sunrise 2027 & GS1 Digital Link:** Industry transition from 1D UPC/EAN (GTIN only) to 2D QR/DataMatrix carrying GTIN + Lot + Expiry + Serial in a single scan.
- **RAIN RFID Mandates & GS1 TDS 2.0:** EPC Gen2 UHF tags (`SGTIN-96` for items/cases, `SSCC-96` for pallets) and GS1-128 / 2D barcodes now encode the **exact same GS1 identity**.
- **Edge-Native Readers:** Modern fixed readers (**Impinj R700** IoT Device Interface, **Zebra FX9600** IoT Connector) push JSON telemetry directly over HTTPS webhooks or MQTT-to-HTTP bridges — removing legacy on-prem LLRP socket servers.
- **The #1 RFID Failure Mode:** **Ghost/stray reads** (adjacent aisles bleeding into dock portals) and **metal/liquid attenuation**. Without deterministic RSSI + dwell filtering and manifest reconciliation, RFID creates _more_ noise and erodes operator trust.

---

## 2. Open-Source GitHub WMS Benchmark Analysis

Six widely adopted open-source WMS/inventory repositories were benchmarked to identify what works and where incumbents fail:

| Repository                                     | Stack               | What It Does Well                                                             | Critical Gaps We Beat                                                                                                                        |
| :--------------------------------------------- | :------------------ | :---------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- |
| **`openboxes/openboxes`**                      | Groovy / Grails     | Strong FEFO/lot/cold-chain traceability; immutable `Transaction` stock ledger | Desktop keyboard-wedge only; rigid exact-string barcode match; **zero native RFID**; no AI intake                                            |
| **`inventree/InvenTree`**                      | Python / Django     | Clean recursive `StockLocation` tree; solid 1D/2D camera mobile scanning      | **Zero native RFID**; struggles with multi-AI vendor barcodes (GS1-128) & bulk sweeps                                                        |
| **`GreaterWMS/GreaterWMS`**                    | Python / Quasar     | 3PL multi-tenant orientation; mobile PDA focus                                | Rigid 4-tier location tables (Warehouse→Zone→Shelf→Bin); no GS1/EPC unification; no RFID portal engine or AI triage                          |
| **`fjykTec/ModernWMS`**                        | .NET / Vue          | Fast, uncluttered SMB inbound/outbound CRUD                                   | No nested LPN/SSCC pallets; no RFID anti-ghost gateway; no approval governance or reactive SLAs                                              |
| **`openwms/org.openwms`**                      | Java / Spring Cloud | Industrial WCS/PLC microservices & location-state locking                     | Massive Kubernetes/microservice ops overhead; inaccessible to SMB/mid-market teams                                                           |
| **`OCA/wms` (`odoo/odoo`) & `frappe/erpnext`** | Python ERP          | Broad ERP coverage, multi-step routes, serials/batches                        | **25–40+ concepts/screens**; RFID gated to paid Enterprise/vendor APKs or custom middleware; HID focus fragility; UI lag on bulk RFID bursts |

### Design Synthesis: What We Adopt vs. Eliminate

- **Adopt:** OpenBoxes' immutable stock ledger & FEFO discipline + InvenTree's single recursive location tree + OpenWMS's state-locked location/inventory invariants + ModernWMS's floor speed.
- **Eliminate:** Separate tables for Warehouse/Zone/Aisle/Rack/Bin/Portal, separate LPN/Pallet/Lot/Serial/Quant models, separate PO/ASN/SO/Wave/Transfer/RMA workflows, manual PDF re-typing, polling crons, and cursor-fragile RF screens.

---

## 3. Four Differentiators

### Metric 1 — Radically Simpler: 5 Floor Concepts (8 Models Total)

Traditional WMS platforms expose 25–40 concepts. Floor operators learn **only 5 concepts** (backed by 8 Fuselage models):

```mermaid
flowchart LR
    LOC["1. Locations (Recursive Tree + RFID Portals)"]
    ITEM["2. Items (SKU + GTIN + Aliases + Rules)"]
    STOCK["3. Stock Units (Bin Qty | Lot/FEFO | Serial/EPC | Nested LPN)"]
    ORDER["4. Orders + Lines (Inbound | Outbound | Transfer | Return)"]
    EXC["5. Exceptions (Cycle Count | Short-Pick | RFID | Expiry | Low Stock)"]
    LEDGER["Stock Moves (Append-Only Locked Ledger)"]
    CFG["Warehouse Settings (Runtime Thresholds & ZPL)"]

    ITEM --> STOCK
    LOC --> STOCK
    STOCK -. "nested parent_unit (LPN)" .-> STOCK
    ORDER --> LEDGER
    STOCK --> LEDGER
    LOC --> LEDGER
    STOCK --> EXC
    ORDER --> EXC
    CFG -. "governs" .-> EXC
```

1. **`locations`** — One recursive `parent` tree (`warehouse` \| `zone` \| `dock` \| `bin` \| `staging` \| `quarantine` \| `mobile_cart`) with scannable `code`, serpentine `pick_sequence`, `temperature_class`, `capacity_units`, and optional fixed RFID portal fields (`rfid_reader_id`, `rfid_antenna_ports`, `rssi_threshold_dbm`). _Replaces 9 location + reader tables._
2. **`items`** — Master catalog: `sku`, `gtin` (maps directly to GS1-128 `(01)` & SGTIN-96), vendor `aliases` (`text` many), `uom`, `pack_size`, `tracking_mode` (`quantity` \| `lot_expiry` \| `serial_rfid`), `velocity_class` (`A` \| `B` \| `C`), `temperature_class`, `preferred_zone`, `reorder_point`, `unit_cost` (`money`). _Replaces SKU, barcode alias, slotting, and reorder tables._
3. **`stock_units`** — **Single unified physical stock entity.** Represents bulk bin stock, a FEFO lot/expiry case (`lot_code`, `expires_at`), a serialized RAIN RFID item (`serial_no`, `epc`, `last_seen_at`, `last_rssi`), OR a License Plate / Pallet (`lpn` / SSCC, with `parent_unit` self-ref so moving 1 pallet moves all nested cartons atomically). Native `state`: `receiving` → `available` ↔ `quarantine` → `allocated` → `picked` → `shipped` \| `consumed` \| `lost`. `qty_available` computed via CEL. _Replaces LPN, Pallet, Tote, Lot, Serial, Quant, and RFID Tag tables._
4. **`stock_moves`** — Append-only `locked` stock ledger (`receive`, `putaway`, `transfer`, `pick`, `pack`, `ship`, `adjust`, `return`, `rfid_transit`) storing `capture_method` (`barcode` \| `rfid_handheld` \| `rfid_portal` \| `camera` \| `ai_document` \| `manual`) and raw scan evidence for instant lot/recall genealogy.
5. **`orders`** + owned child **`order_lines`** (`data/model/orders/order_lines/+model.ts`) — One polymorphic flow (`kind`: `inbound` \| `outbound` \| `transfer` \| `return`) with `wave_group` (batch/wave picking without a separate Waves model), `priority`, `due_at` (reactive SLA deadline), `dock_location`, `source_document` (ASN/BOL PDF), and `source_message` (`ref` to `sys_message`). Native `state`: `draft` → `open` → `in_progress` → `staged` → `completed` \| `cancelled` (locked on close).
6. **`exceptions`** — One unified action queue (`kind`: `cycle_count` \| `short_pick` \| `receiving_variance` \| `rfid_anomaly` \| `expiry_risk` \| `low_stock`) with native `state` (`open` → `investigating` → `resolved` \| `dismissed`), evidence photo, variance qty/value, `ai_diagnosis`, and `recommended_action`.
7. **`warehouse_settings`** — Singleton runtime configuration (`gs1_company_prefix`, `rfid_default_rssi_min_dbm`, `rfid_min_read_count`, `rfid_dwell_window_sec`, `pick_strategy`, `adjustment_approval_threshold_amount`, `expiry_warning_days`, `label_dpi`, `ai_triage_guidance`).

### Metric 2 — Way More Powerful on Real Floor Problems

| Operator Problem                          | Built-In Solution                                                                                                                                                                                                                                                                                                     |
| :---------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hybrid Barcode + RFID Mode Switching**  | **Universal Scan Input** auto-classifies 1D/2D barcodes, GS1-128 multi-AI strings, GS1 Digital Link URLs, 96-bit RAIN RFID hex EPCs, and bulk handheld RFID sled bursts in one input — works with USB/BT HID wedge scanners, built-in camera (`BarcodeDetector` + lightweight fallback), or rugged Android handhelds. |
| **Multi-Screen RF Gun Scan Fatigue**      | Scanning a single GS1-128 barcode `(01)GTIN(10)LOT(17)EXP(21)SER` or `SGTIN-96` RFID tag extracts SKU + Lot + Expiry + Serial in **1 scan** instead of 4 screens. Scanning a pallet `SSCC` moves all nested units atomically.                                                                                         |
| **RFID Ghost Reads & Shrinkage**          | Signed `rfid_gateway` webhook applies deterministic **RSSI floor + min read count + dwell hysteresis** before touching DB (zero raw ping bloat). Auto-verifies staged outbound loads at dock portals; fires immediate `rfid_anomaly` + supervisor alert if an unallocated tag exits a dock.                           |
| **Short-Picks Halting the Shift**         | **Self-Healing Short-Pick:** 1 tap on the Floor Kiosk opens a `short_pick` exception (flagging the bin for recount) AND instantaneously re-allocates the order line to the next FEFO-valid `available` bin — picker keeps moving with zero supervisor wait.                                                           |
| **Slow Cycle Counting**                   | **30-Second RFID Rapid Audit:** Scan bin/zone barcode → sweep handheld RFID sled (50–200 tags) → instant 3-way diff (**Matched**, **Missing**, **Misplaced** showing each misplaced tag's prior bin) with 1-click relocate & reconcile.                                                                               |
| **Thermal RFID + Barcode Label Printing** | Built-in **ZPL II encoder** (`src/lib/zpl.ts`) emits synchronized GS1-128 + `^RFW` EPC Gen2 RFID inlay commands (via optional `print_bridge` HTTP integration or `.zpl` download) **plus** native browser PDF labels/slips (`ctx.preview_pdf`) with inline SVG barcodes for standard office printers.                 |
| **Unauthorized Write-Offs / Shrinkage**   | Native Fuselage **Policy Approval Flow** (`ctx.approve`): adjustments exceeding `warehouse_settings.adjustment_approval_threshold_amount` automatically hold for `warehouse_manager` decision — no custom approval tables, rollback on reject.                                                                        |

### Metric 3 — Unfair AI-First Fuselage Edge

Every AI touchpoint follows Fuselage's **AI economy & accuracy** discipline (deterministic parsing/math first; cheapest accurate tier; strict schemas; zero polling crons; full ACL enforcement):

1. **Zero-App Multimodal Inbound Intake (`+process_warehouse_message.automation.ts`):**
   - Suppliers/drivers email PDF packing slips/BOLs or WhatsApp photos of damaged pallets to native Fuselage `email`/`whatsapp` connections.
   - `on: [{ model: 'sys_message', verbs: ['create'] }]` + `batch: '2s'` runs `ctx.ai.sys_2.infer` with strict union schema → deterministically matches `items` by SKU/GTIN/alias → creates a pre-filled `draft` `inbound` Order or `receiving_variance` Exception with the attached photo. Clerks scan to verify instead of re-keying 40 lines.
2. **Autonomous Variance Detective (`+investigate_exception.automation.ts`):**
   - Uses a keyed steerable System Agent (`ctx.ai.sys_2.task({ key: 'wms-investigate' })`) under read-only/triage policies.
   - Traces recent `stock_moves`, overlapping wave picks, RFID portal sightings, and `sys_message` floor chatter, then writes a concise `ai_diagnosis` + `recommended_action` directly onto the `exceptions` row.
3. **AI Slotting & Wave Advisor (`+optimize_slotting.automation.ts`):**
   - Deterministic SQL/code computes SKU pick velocity, co-pick affinity pairs, and distance (`pick_sequence`) from shipping docks first; `ctx.ai.sys_2.infer` produces ranked, actionable re-slotting transfer proposals (requiring human confirmation to execute).
4. **Scale-to-Zero Reactive SLA Watchdog (`+monitor_warehouse_health.automation.ts`):**
   - Uses `on: [{ model: 'orders', ... }, { model: 'stock_units', ... }]` + `batch: '2s'` + **`ctx.wake(nextAt)`** horizon cursor (zero `*/5` polling crons).
   - Fires exact alerts for at-risk carrier cutoffs, approaching FEFO expiries, and low-stock reorder breaches via `ctx.notify(..., { via })`.
5. **Norbius Warehouse Copilot (`src/agent/+agent.md` + Workspace Skills):**
   - Natural-language queries & actions under caller ACLs: lot recall genealogy (_"Every customer who received Lot L-2026-04"_), cutoff triage (_"What's blocking 4pm shipments?"_), wave creation, and ZPL/PDF regeneration.
6. **Hardware-Agnostic Floor Kiosk (`shell: 'kiosk'`, `requires: ['camera']`):**
   - Dedicated `/kiosk/floor/scan` app locked strictly to `warehouse_floor_kiosk` policy — runs identically on phones, tablets, rugged Zebra/Honeywell Android browsers, and dock PCs with USB wedge scanners.

---

## 4. Technical Architecture & File Layout

Proposed template path: `templates/wms/` (`key: "norbital-wms"`, bilingual `en` + `zh`).

```text
templates/wms/
├── norbital.template.json
├── package.json                       # Only exact @norbital-ai/fuselage, @norbital-ai/ui, effect, svelte
├── src/
│   ├── +workspace.ts                  # Connections (whatsapp, email), convert: { to: ['pdf'] }, ai: {}, theme, limits
│   ├── data/model/
│   │   ├── locations/+model.ts (+representation.svelte)
│   │   ├── items/+model.ts (+representation.svelte, +catalog_csv.sync.ts)
│   │   ├── stock_units/+model.ts (+representation.svelte)
│   │   ├── stock_moves/+model.ts      # Append-only locked ledger
│   │   ├── orders/
│   │   │   ├── +model.ts (+representation.svelte, +orders_csv.sync.ts)
│   │   │   └── order_lines/+model.ts  # Owned child with FK to items & suggested_location
│   │   ├── exceptions/+model.ts (+representation.svelte)
│   │   └── warehouse_settings/+model.ts
│   ├── access_control/policy/
│   │   ├── +warehouse_manager.policy.ts     # Full ops + write-off approvals + config
│   │   ├── +warehouse_operator.policy.ts    # Floor scan/move/pick/count; high-value write-offs require manager approval
│   │   ├── +warehouse_floor_kiosk.policy.ts # Locked kiosk policy (scan RPC + read assigned orders/locations, zero delete)
│   │   ├── +rfid_ingest.policy.ts           # Scoped strictly to rfid_gateway webhook
│   │   └── +wms_automation.policy.ts        # Scoped policies for reactive/AI automations
│   ├── integration/
│   │   ├── rfid_gateway/+integration.ts     # Signed hmac-sha256 webhook (Impinj R700 / Zebra FX9600 / generic) + anti-ghost filter
│   │   └── print_bridge/+integration.ts     # Optional HTTP ZPL thermal printer relay
│   ├── automation/
│   │   ├── +scan_commit.automation.ts       # mode: 'call' universal barcode/GS1/EPC/bulk-RFID engine
│   │   ├── +allocate_order.automation.ts    # mode: 'call' FEFO + walk-path allocation, directed putaway & wave builder
│   │   ├── +resolve_exception.automation.ts # Variance reconciliation & approval-gated stock adjustment
│   │   ├── +process_warehouse_message.automation.ts # Multimodal WhatsApp/Email ASN & damage photo intake
│   │   ├── +investigate_exception.automation.ts     # Autonomous sys_2.task Variance Detective
│   │   ├── +optimize_slotting.automation.ts         # Deterministic velocity/affinity + AI re-slot proposals
│   │   └── +monitor_warehouse_health.automation.ts  # Reactive ctx.wake SLA, FEFO expiry & reorder watchdog
│   ├── app/
│   │   ├── operations/ (+app.ts, +overview.page.svelte, +orders.page.svelte, +inventory.page.svelte, +exceptions.page.svelte)
│   │   ├── floor_kiosk/ (+app.ts [shell:'kiosk'], +scan.page.svelte)
│   │   └── configuration/ (+app.ts, +locations.page.svelte, +settings.page.svelte)
│   ├── agent/ (+agent.md, AGENTS.md)
│   ├── i18n/ (+messages.ts, +zh.messages.ts)
│   └── lib/
│       ├── gs1.ts          # GS1-128 & GS1 Digital Link parser/builder + check-digit validator
│       ├── epc.ts          # GS1 EPC Gen2 / TDS 2.0 SGTIN-96 & SSCC-96 hex encoder/decoder
│       ├── zpl.ts          # ZPL II GS1-128 + ^RFW RFID smart label generator
│       ├── barcode-svg.ts  # Pure-TS Code 128 & QR SVG generator for PDF/browser printing
│       ├── allocation.ts   # Pure FEFO, directed putaway, serpentine walk-path & wave sorting
│       └── rfid-filter.ts  # Pure RSSI/dwell/hysteresis anti-ghost gate & cycle-count diff engine
├── seed/ (+seeder.ts, public/, test/)
├── migrations/             # Generated & verified via fuselage build / check
└── tests/                  # 6 end-to-end @effect/vitest scenario & proof suites
```

---

## 5. Metric 4 — Rigorous Value-Proof Gates

Value is verified across **four concrete gates**:

1. **Standards Conformance Tests (`tests/codecs.test.ts`):**
   - Verified against official GS1-128 AI test strings (`(00)`, `(01)`, `(10)`, `(17)`, `(21)`, `(37)`, FNC1 separators), GS1 Digital Link URIs, GS1 TDS 2.0 `SGTIN-96` / `SSCC-96` binary-hex round-trips, and ZPL II output structure.
2. **Quantified Workflow & Physics Proof (`tests/workflows.test.ts` & `tests/rfid_gateway.test.ts`):**
   - **Inbound-to-Outbound 1-Scan Efficiency:** Assert a single GS1-128 scan receives SKU + Lot + Expiry + Serial atomically; moving 1 SSCC pallet moves nested child units in 1 `act`; FEFO allocation selects earliest non-expired lot & orders picks by `pick_sequence`.
   - **Ghost-Read Immunity & Shrinkage Defense:** Feed mixed Impinj/Zebra webhook payload (valid `-52 dBm` staged pallet + `-86 dBm` stray aisle tag + unallocated `-55 dBm` tag exiting Dock 2) → prove ghost tag is ignored (0 DB writes), staged pallet auto-verifies, and unallocated exit triggers high-severity `rfid_anomaly` + supervisor notice.
   - **30-Second RFID Rapid Cycle Count:** Feed 50-tag handheld sweep against a zone → assert instantaneous Matched / Missing / Misplaced classification with exact prior bin pointers.
   - **Self-Healing Short-Pick & Zero-Polling SLA:** Assert 1-tap short-pick logs exception + reallocates to alternate bin atomically; advance `TestClock` to cutoff/expiry thresholds to prove exact `ctx.wake` firing.
3. **AI & Governance Proof (`tests/ai_and_security.test.ts`):**
   - Scripted cassettes prove multimodal ASN PDF / damage photo extraction creates draft inbound orders / variance exceptions without hallucinating SKUs.
   - Proves `warehouse_operator` cannot self-approve high-value write-offs (held in native `approval_request`), `warehouse_manager` approves/rejects cleanly, `warehouse_floor_kiosk` cannot delete or access settings, `stock_moves` rejects any mutation (`locked`), and invalid RFID webhook signatures are refused.
4. **Live Interactive Hardware Simulator & UI Verification:**
   - The Floor Kiosk includes an opt-in **Hardware Simulator** panel (inject sample GS1-128 scans, 25-tag RFID sled sweeps, dock portal passes, and stray ghost reads) so any evaluator can test full barcode + RFID flows in a live browser in under 60 seconds without physical readers.
   - Full `fuselage check`, `fuselage test`, `fuselage build`, and live browser verification across desktop Operations, Floor Kiosk (mobile viewport), PDF Label/Slip preview, and Norbius Copilot queries.

---

## 6. Phased Implementation Plan

1. **Phase 1 — Pure Domain Engines & Standards (`src/lib/` + unit tests):** GS1-128 / Digital Link parser, EPC Gen2 SGTIN-96 / SSCC-96 codec, ZPL II + SVG barcode renderer, RFID anti-ghost filter, FEFO / putaway / walk-path allocator.
2. **Phase 2 — Schema, Policies & Migrations (`src/data/model/`, `src/access_control/`):** 8 Fuselage models with native state machines, `locked` ledger, CEL computed fields, policy grants, and manager approval flows; generate and verify SQL migrations.
3. **Phase 3 — Hardware Integrations & AI Automations (`src/integration/`, `src/automation/`):** `rfid_gateway`, `print_bridge`, `scan_commit`, `allocate_order`, `resolve_exception`, `process_warehouse_message`, `investigate_exception`, `optimize_slotting`, `monitor_warehouse_health`.
4. **Phase 4 — Operational Apps, Floor Kiosk & Labels (`src/app/`, `src/i18n/`, `src/agent/`):** Operations Hub (with visual zone/bin floor overview), Camera + HID + RFID Bulk Floor Kiosk (with live Hardware Simulator), Configuration & ZPL/PDF Label Center, bilingual `en`/`zh` messages, and Norbius brief.
5. **Phase 5 — Realistic Synthetic Seed & Value-Proof Suite (`seed/`, `tests/`):** Multi-zone warehouse seed (ambient, fast-pick, cold-chain, RFID docks), full 6-scenario `@effect/vitest` verification suite, `fuselage check`/`test`/`build`, and `bun run privacy` check.

---

## 7. Norbius Evaluation Focus

- **Build:** Greenfield creation from `blank/` with zero hand-holding — recursive `locations` tree, nested LPN self-ref on `stock_units`, `locked` `stock_moves`, bit-exact GS1/EPC Gen2 codecs, ZPL II + SVG barcode generators, HMAC-signed webhook, and 5 role/system policies.
- **Preview:** Desktop Operations Hub + mobile `shell: 'kiosk'` Floor Kiosk with interactive **Hardware Simulator** + PDF label/slip preview with inline SVG barcodes.
- **Debug:** Bit-level GS1/SGTIN-96/SSCC-96 codec verification, ghost-read zero-write proof, `TestClock` SLA firing, `locked` ledger mutation refusal, and approval/kiosk ACL boundary tests.
