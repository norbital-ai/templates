# RFC-0006: Freight Forwarding Management System (FMS)

- **Status:** Proposed (2 open decisions)
- **Mode:** Create new template from [`../blank/`](../blank/)
- **Target:** `templates/freight-forwarding/` (`norbital-freight-forwarding`, or `templates_private/freight-forwarding` — see Open Decisions)
- **Core Goal:** Build a simplified, non-rigid, omni-channel Freight Forwarding Management System covering the full global freight forwarding industry (Ocean FCL/LCL, Air, Cross-Border Road, Multimodal), a universal raw-record → canonical structured data funnel, and API-level CDC eventual consistency with major accounting and port/vessel systems.

---

## 1. Design Philosophy (Aligned with `trade-operations` & `construction`)

1. **Flexible, Non-Rigid Operations (No Artificial Immutability):**
   - Real freight operations are messy: vessels roll over, weights change after VGM, late depot/demurrage bills arrive weeks after delivery, and staff often start a job from a WhatsApp photo or emailed B/L without ever creating a quote.
   - **No forced linear step-locks:** Shipment stages (`quote`, `booked`, `in_transit`, `arrived`, `delivered`, `closed`, `cancelled`) move freely in any direction. Operators can edit any field, reassign a misfiled document, or reopen a closed job anytime — Fuselage's native `sys_history` already preserves the complete audit trail of every edit without needing rigid field locks.
   - **Non-blocking data funnel:** Incoming documents auto-fill empty canonical fields and surface **helpful, non-blocking mismatch banners** with 1-click "Accept" / "Keep" / "Open Issue" — never preventing an operator from saving or acting.
   - **Only 2 meaningful ERP states on billing (`draft` / `synced`):** Mirrors [`../trade-operations/`](../trade-operations/)'s `orders` model (`draft` ↔ `confirmed`), keeping local editing fluid while keeping accounting sync clean.
2. **Fewest Apps, Fewest Models:**
   - **2 workspace groups** (`operations` + `configuration`), mirroring [`../construction/`](../construction/) and [`../trade-operations/`](../trade-operations/).
   - **9 core models** (+ 2 owned children) covering the **entire global freight forwarding industry** without fragmentation.
3. **API-Level CDC-First Integrations (Eventual Consistency):**
   - Modeled directly on `trade-operations/src/integration/kingdee/` (`+<provider>.sync.ts` bidirectional `read` + `write`, quiet-guard `local_unchanged`, SHA-256 `changed-snapshot` fingerprinting, and incremental CDC cursors).
   - **Verified platform constraint:** DB-level CDC is disallowed on cloud SaaS accounting platforms and officially unsupported by SAP on SAP Business One (voids support/breaks upgrades). Eventual consistency therefore standardizes on **API-level CDC**: Webhooks/Business Events (push IDs) + Incremental Delta Pull + Periodic Reconcile.

> **Privacy Requirement:** All seeds, fixtures, UI mockups, docs, and tests must use strictly synthetic companies, contacts, booking/BL/container numbers, permits, and monetary figures and pass `bun run privacy`.

---

## 2. Full Freight Forwarding Industry Coverage

Grounded in **CargoWise One**, **Magaya**, **GoFreight**, **UN/CEFACT MMT RDM**, **DCSA**, **IATA ONE Record**, and Singapore hub operations (**TradeNet**, **PSA PORTNET**, **MPA SG-MDH**, **SATS/dnata**, **SG–MY Cross-Border**):

| Dimension                                 | Full Industry Scope Supported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Modes**                                 | **Ocean FCL** (`20GP`/`40GP`/`40HC`/`Reefer`/`Flat Rack`/`Open Top`), **Ocean LCL** (Master Consol + CFS Deconsolidation), **Air Freight** (Direct & Consol, ULD, Chargeable Weight `max(Gross, L×W×H/6000)`, RCAR, SATS/dnata, IATA CASS), **Cross-Border Road** (FTL/LTL, CMR, SG–MY K1/TradeNet), **Multimodal / Project** (multi-leg routing)                                                                                                                                                                                                                                         |
| **Hierarchy**                             | **Optional Master Consolidation (`consolidations`) → House Shipments (`shipments`)** for LCL/Air/Co-load cost proration; **Direct FCL/Air/Road** works standalone with zero mandatory Master Consol step                                                                                                                                                                                                                                                                                                                                                                                  |
| **Commercial**                            | Single flexible `shipments` lifecycle from `quote` → `booked` → `in_transit` → `arrived` → `delivered` → `closed` (no separate quote-to-job re-keying); reusable `charge_codes` & lane tariff rates                                                                                                                                                                                                                                                                                                                                                                                       |
| **All Forms & Docs (30+ types + Custom)** | RFQ/Quote, PO, CI, PL, PLCI, LC, Booking Confirmation, SI/SLI, VGM, Warehouse Receipt, Loading Plan (`.xlsx`), Tally Sheet, MBL/HBL (Draft/Final/Orig/Telex/Seawaybill), MAWB/HAWB, FCR, CMR, TradeNet Permits (`IG`/`IN`/`XO`), Advance Security (`ISF 10+2`, `AMS`, `ENS/ICS2`, `AFR`, `ACI`), COO/FTA (`Form D/E/RCEP`), CA Licences (`SFA`/`HSA`/`NEA`), Fumigation/DG/MSDS, Consignee LOA, Carrier NOA, DO/e-DO, Storing Order (SO), Trucking Order, Outturn Report, POD, EIR, Survey/Claim docs, AP/AR Invoices, CASS, GST Debit Notes, Agent SOA, plus **`custom_form`** catch-all |
| **Tracking & Filings**                    | MPA SG-MDH (vessel ETA/ATA/berth), PSA PORTNET (discharge/yard/gate), DCSA / ShipsGo / Terminal49 (multi-carrier ocean & air milestones), external portal-fetcher bridge for non-API port/depot portals → automated pre/post-arrival filing checklists & Demurrage/Detention LFD alerts                                                                                                                                                                                                                                                                                                   |
| **Exceptions & Claims**                   | Doc/weight/seal mismatches, customs holds/exams, vessel rollovers, D&D waiver disputes, short/over-landed cargo, damage claims (Hague-Visby / Montreal / SLA STC deadlines), vendor overbilling, unanswered chases                                                                                                                                                                                                                                                                                                                                                                        |
| **Freight Accounting (SG SMEs)**          | Job P&L (WIP unbilled revenue + Cost accruals vs Actuals), Master→House cost proration (CBM / chargeable wt / TEU / equal), mixed SG IRAS GST (`SR9` 9%, `ZR` 0%, `OS` pass-through customs GST, `EX`), Overseas Agent profit-share & monthly SOA, InvoiceNow/Peppol fields                                                                                                                                                                                                                                                                                                               |
| **Accounting Connectors**                 | **Xero**, **QuickBooks Online**, **SAP Business One** (Service Layer OData v4 + optional read-only `ADOC`/`ADO1`), **SAP S/4HANA**, **Microsoft Dynamics 365 Business Central**, **AutoCount Cloud**, plus **Generic CDC/CSV/Webhook Bridge** (SQL Accounting, ABSS/MYOB, Zoho Books, bespoke ERPs)                                                                                                                                                                                                                                                                                       |

---

## 3. Universal Raw-Record → Structured-Data Funnel

Every form, file, email, WhatsApp/Telegram message, spreadsheet, portal scrape, or EDI/JSON payload is **kept as a queryable record** (`intake_records`) and **funneled into the canonical structured models** (`shipments`, `shipment_units`, `customs_filings`, `charge_lines`, `billing_documents`):

```text
  [Email]  [WhatsApp]  [Telegram]  [WeChat]  [Manual Upload]  [Portal/EDI/Web Form]
     │          │           │          │            │                   │
     └──────────┴───────────┴──────────┴────────────┴───────────────────┘
                                       │
                                       ▼
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ 1. RAW RECORD VAULT (`intake_records` — editable metadata, file preserved) │
  │  • Stores original attachment / text / `source_message` (`sys_message`)    │
  │  • Accepts ANY known freight doc OR arbitrary `custom_form`                │
  │  • Extracts typed canonical facts + extra key-value fields via AI / parser │
  └────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ 2. FUNNEL & CROSS-MATCH ENGINE (Helpful & Non-Blocking)                    │
  │  • Matches to Shipment / Consol (Job#, MBL/MAWB, HBL/HAWB, Bkg#, Unit#)    │
  │    Unmatched items wait in "Inbox / To File" for 1-click placement         │
  │  • Empty canonical field?     ──► Auto-fills + records `field_provenance`  │
  │  • Higher-authority source?   ──► Updates field (Port ATA > NOA > Booking; │
  │                                   Final BL > Draft BL > SI); native        │
  │                                   `sys_history` keeps every prior value    │
  │  • Mismatch / conflict?       ──► Surfaces non-blocking diff banner +      │
  │    (CI wt ≠ BL wt, seal diff,     optional `issues` row; 1-click Accept,   │
  │     AP bill ≠ tariff/quote)       Keep, or Edit — never locks the form     │
  └────────────────────────────────────┬───────────────────────────────────────┘
                                       │
                                       ▼
  ┌────────────────────────────────────────────────────────────────────────────┐
  │ 3. CANONICAL STRUCTURED FMS MODELS (UN/CEFACT MMT + DCSA + ONE Record)     │
  │  `shipments` (legs, cargo/HS, milestones, provenance)                      │
  │    ├── `shipment_units` (containers / ULDs / trucks + D&D clocks)          │
  │    ├── `customs_filings` (TradeNet / ISF / AMS / ENS / AFR / K1)           │
  │    ├── `charge_lines` ──► `billing_documents` ──► CDC Accounting Sync      │
  │    └── `issues` (mismatches, disputes, claims, chases)                     │
  └────────────────────────────────────────────────────────────────────────────┘
```

---

## 4. Simplified Data Model (9 Core Models + 2 Owned Children)

```mermaid
erDiagram
    parties ||--o{ shipments : "customer / shipper / consignee / carrier / agent"
    consolidations ||--o{ shipments : "optional master consol"
    shipments ||--o{ shipment_units : "owns containers / ULDs / trucks"
    shipments ||--o{ intake_records : "raw docs funnel into"
    shipments ||--o{ customs_filings : "permits & security filings"
    shipments ||--o{ issues : "mismatches, disputes & claims"
    charge_codes ||--o{ charge_lines : "GL, GST & tariff map"
    shipments ||--o{ charge_lines : "owns job P&L lines"
    billing_documents ||--o{ charge_lines : "groups billed / matched lines"
    parties ||--o{ billing_documents : "AR / AP / Agent SOA"
```

1. **`parties`** — Unified directory (`roles`: customer, shipper, consignee, carrier, co-loader, haulier, depot/CFS, overseas agent, customs authority). UEN/Tax ID, Customs CR/DA code, GST reg, Peppol/InvoiceNow ID, payment terms, credit limit, profit-share %, channel handles, inline contacts, and CDC external accounting IDs.
2. **`charge_codes`** — Canonical charge, GL & tariff catalogue (`code`, `name`, `external_aliases` for port/depot auto-matching, SG IRAS `gst_code`: `SR9 | ZR | OS | EX`, `ar_gl_account`, `ap_gl_account`, `calc_basis`, default buy/sell rates + inline lane rate entries).
3. **`consolidations`** _(Optional Master Consol)_ — Only used when grouping multiple House jobs (Ocean LCL, Air Consol, Co-load). `consol_no`, `mode`, `carrier`, `overseas_agent`, `master_doc_no`, `booking_no`, `origin`, `destination`, `etd`/`atd`/`eta`/`ata`, `proration_method` (`cbm | chargeable_weight | teu | equal`), `status` (flexible enum).
4. **`shipments`** _(Unified Quote → Booking → Job Record)_ — `job_no`, optional `consolidation` ref, `direction` (`import | export | transshipment | cross_trade`), `mode` (`sea_fcl | sea_lcl | air | road | multimodal`), `incoterm`, `stage` (`quote | booked | in_transit | arrived | delivered | closed | cancelled` — freely editable in any direction), party refs, doc refs (`booking_no`, `mbl_mawb`, `hbl_hawb`, `customer_po`, `bl_release_type`), inline **`routing_legs`** (multi-leg pre/main/T-S/on-carriage with vessel/flight/voyage/ETD/ATD/ETA/ATA/berth), inline **`cargo_lines`** (HS code, description, origin, pkgs, dims, gross/volumetric/chargeable weight, CBM, CIF/FOB value, CA/DG codes), inline **`checklist`** (auto-populated & editable filing/milestone tasks with due dates), `field_provenance` (winning `intake_record` per field), and computed P&L rollups from `charge_lines`.
   - Owned child **`shipment_units`**: `unit_no` (normalized, indexed for depot/port/tracking CDC matching), `kind` (`container | uld | trailer`), `iso_type`, `seal_no`, `gross_weight_kg`, `vgm_kg`, `temp_setpoint_c`, `empty_depot`, `demurrage_lfd`, `detention_lfd`, `discharged_at`, `gated_out_at`, `delivered_at`, `empty_returned_at`, `eir_status`, latest tracking status.
   - Owned child **`charge_lines`**: `charge_code` ref, `side` (`revenue_ar | cost_ap | disbursement | agent_share`), `party` ref, `description`, `qty`, `unit`, `unit_rate`, `currency`, `fx_rate`, `gst_code`, computed `subtotal_local` / `gst_local` / `total_local`, `stage` (`estimated | accrued_wip | actual`), `source_intake` ref, `billing_document` ref.
5. **`intake_records`** _(Layer 1 Universal Raw Record Vault)_ — Mirrors `construction`'s `project_messages` unified with files: `channel` (`email | whatsapp | telegram | wechat | portal | manual | edi_api | web_form`), `source_message` (`sys_message` ref), `sender_name`, `handle`, `occurred_at`, `attachments` / `file`, `raw_text`, `doc_kind` (all 30+ types + `custom_form` + `other`), `doc_stage` (`draft | final | original | telex | revised`), `shipment` / `consolidation` ref (freely reassignable), `extraction_status` (`pending | extracted | failed`), `funnel_status` (`to_file | applied | has_conflicts | ignored`), `extracted_data` (canonical Schema + arbitrary `extra_fields`), `conflicts` (non-blocking diff list).
6. **`customs_filings`** — TradeNet permits (`IG`/`IN`/`XO`), Advance Security Filings (`ISF`/`AMS`/`ENS`/`AFR`/`ACI`), cross-border entries (`K1`/`K2`), and compliance certs (`COO`, `Fumigation`, `DG`, `LOA`): `shipment` ref, `filing_family`, `filing_type`, `permit_no`, `jurisdiction`, `validity_start`, `validity_end`, `declared_value_sgd`, `duty_sgd`, `gst_sgd`, `giro_status`, `condition_codes`, `status` (freely editable), `source_intake` ref.
7. **`issues`** — Lightweight unified tracker for funnel conflicts, customs holds, vessel rollovers, D&D waiver disputes, cargo damage/shortage claims (quantum, liability regime, statutory notice date), vendor billing disputes, and external chases. `shipment` ref, `category`, `severity`, `status` (`open | investigating | waiting_external | resolved | dismissed`), `field_diffs`, `source_intake` refs, `owner`.
8. **`billing_documents`** — AR Tax Invoices, GST/Duty Disbursement Debit Notes, Credit Notes, AP Vendor Bills / Payment Vouchers, and Overseas Agent SOAs: `doc_no`, `doc_type`, `shipment` / `consolidation` ref, `party` ref, `currency`, `fx_rate`, `issue_date`, `due_date`, `subtotal`, `gst_total`, `grand_total`, `paid_amount`, `status` (`draft | synced | void` — simple 2-state ERP boundary like `trade-operations`), plus CDC sync metadata (`accounting_instance` ref, `source_key`, `external_id`, `external_version`, `sync_error`, `synced_at`).
9. **`workspace_settings`** — Runtime-configurable operational defaults (company letterhead/UEN/GST reg/bank details for PDFs, default currency/GST rate, D&D warning thresholds, document authority precedence order, auto-proration defaults, and printable report templates).

---

## 5. CDC-First Integration Architecture

Inspired directly by `trade-operations/src/integration/kingdee/` (`polling.ts`, `changed-snapshot.ts`, `+kingdee.sync.ts`), every external accounting and tracking connector runs through a unified **API-Level CDC Sync Protocol** (`src/lib/cdc/`):

### 5.1 Shared CDC Cursor & Transport Strategy

- **Unified `CdcCursor` Schema:** `{ protocol, mode: 'snapshot' | 'delta' | 'reconcile', bookmark, fingerprint, continuation, checkedAt }` — guarantees incremental pulls, zero duplicate rows, and **zero DB writes when idle** (`local_unchanged` + quiet upstream probe).
- **Bidirectional Fuselage Syncs (`+<provider>.sync.ts`):**
  - **Inbound CDC (`read` + optional `webhook`):** Captures only deltas since `bookmark` and mirrors Contacts, GL Accounts, Tax Codes, Invoice/Bill statuses, and Payment Settlements into `parties` and `billing_documents` — never touching ERP tables or installing DB triggers.
  - **Outbound CDC (`write`):** Fuselage automatically streams local `billing_documents` / `parties` changes (`create | update | delete`) to the paired accounting connector using stable `source_key` idempotency and records returned `$id` / `$version`.

### 5.2 Connector Matrix (Verified Supported Eventual-Consistency Mechanisms)

All major cloud accounting platforms are **API-only** (no DB CDC), and **SAP Business One officially does not support SQL Server CDC / Change Tracking** (voids support/breaks upgrades). Eventual consistency across every provider therefore uses one unified **Hybrid Push (Webhook/Event) + Incremental Delta Pull + Periodic Reconcile** protocol over Fuselage's `webhook` + `sync(read, write)`:

| Category                | Connector (`src/integration/`)                  | Driver                                                  | Verified Supported Eventual-Consistency Mechanism                                                                                                                                               |
| ----------------------- | ----------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Omni-Channel**        | `email`, `whatsapp`, `telegram`, `wechat`       | Built-in (`+workspace.ts`)                              | Native `sys_integration.listen` + `classifier` → `on: sys_message` reactive automation                                                                                                          |
| **Accounting (Cloud)**  | `accounting_xero`                               | `http` (OAuth 2.0)                                      | **API-only:** Webhooks (IDs → fetch) + `If-Modified-Since` header (`304` when idle)                                                                                                             |
| **Accounting (Cloud)**  | `accounting_quickbooks`                         | `http` (OAuth 2.0)                                      | **API-only:** Webhooks + native QBO **`/cdc`** endpoint (`changedSince`, 30-day window)                                                                                                         |
| **Accounting (Cloud)**  | `accounting_dynamics_bc`                        | `http` (Entra OAuth 2.0)                                | **API-only:** Webhook `/subscriptions` + `$filter=systemModifiedAt gt ...` (`@odata.deltaLink` is deprecated)                                                                                   |
| **Accounting (ERP)**    | `accounting_sap_b1`                             | `http` (Service Layer) + optional read-only `sqlserver` | **No SQL CDC/triggers (unsupported by SAP):** Writes strictly via **Service Layer OData v4**; delta reads via `UpdateDate`/`UpdateTime` (or read-only query of native `ADOC`/`ADO1` Change Log) |
| **Accounting (ERP)**    | `accounting_sap_s4hana`                         | `http` (OData v2/v4)                                    | **API-only (Cloud):** **SAP Event Mesh** business events (push IDs) + OData `$filter=LastChangeDateTime` delta pull                                                                             |
| **Accounting (SG SME)** | `accounting_autocount`                          | `http` (REST)                                           | **Cloud (API-only):** Webhooks + `lastModified` delta cursor _(Desktop MSSQL: read-only timestamp poll + API writes)_                                                                           |
| **Accounting (Bridge)** | `accounting_generic_bridge`                     | `http` / CSV                                            | Webhook + delta REST or structured CSV/Peppol bridge for **SQL Accounting** (Firebird), **ABSS (MYOB)**, **Zoho Books**, or bespoke ERPs                                                        |
| **Vessel / Port / Air** | `mpa_sg_mdh`, `psa_portnet`, `carrier_tracking` | `http`                                                  | Webhook + incremental event cursor (DCSA / ShipsGo / Terminal49 / ONE Record); writes only on real ETA/ATA/status delta                                                                         |
| **Portal Automation**   | `portal_fetcher`                                | `http` (Webhook + Pull)                                 | External worker bridge for non-API carrier/depot/port portals pushing fetched PDFs/JSON into `intake_records`                                                                                   |

Adding a new accounting or tracking provider = **1 self-contained folder under `src/integration/` + 1 registry entry**, zero edits to FMS models or pages.

---

## 6. Simplified App Layout & ASCII UI Mockups

Just **2 clean app groups** (mirroring `construction` & `trade-operations`):

- **`operations`**: `Shipments` (primary home), `Inbox` (Messages & Docs to File), `Partners`, `Finance & Sync`
- **`configuration`**: `Charge Codes & Rates`, `Settings & Templates` _(Connections & Envoys live natively in Settings → Integrations)_

_(All company names, identifiers, and figures in the mockups below are synthetic placeholders.)_

### 6.1 Screen 1 — Shipments Workspace (`operations/shipments`)

```text
+--------------------------------------------------------------------------------------------------------+
| [≡] NORBITAL FMS     Operations: [Shipments]  [Inbox (5)]  [Partners]  [Finance]   |  [Configuration]  |
+--------------------------------------------------------------------------------------------------------+
| Active: 64   |  Arriving <=48h: 9   |  D&D Watch: 3   |  Open Issues: 4   |  Unfiled Docs: 5           |
+--------------------------------------------------------------------------------------------------------+
| View: [Table] [Board]   Mode: [All v]   Stage: [Active v]   [Search Job / MBL / Ctnr / PO...]  [+ New] |
+--------------------------------------------------------------------------------------------------------+
| JOB / CONSOL   | MODE     | ROUTE & VESSEL / FLT   | PARTY              | STAGE        | WATCH / LFD   |
+----------------+----------+------------------------+--------------------+--------------+---------------+
| v CON-2612-008 | SEA LCL  | CNSHA -> SGSIN         | MBL EXBL991 (3 HBL)| in_transit   | ETA 08 Dec    |
|   ├─ JOB-0412  |  └─ HBL  | Shanghai -> Singapore  | Apex Electronics   | booked       | Missing LOA   |
|   ├─ JOB-0413  |  └─ HBL  | Shanghai -> Singapore  | Meridian Foods SG  | booked       | Permit OK ✓   |
|   └─ JOB-0414  |  └─ HBL  | Shanghai -> Singapore  | Vertex Machinery   | booked       | ! Wt Diff 40k |
|   JOB-2612-019 | SEA FCL  | MYPKG -> SGSIN (1x40HC)| Harbor Foods Pte   | arrived      | Demurrage 1d! |
|   JOB-2612-031 | SEA FCL  | SGSIN -> JPHKT (5 ctnr)| Kestrel Semi SG    | booked       | VGM Cut 6h!   |
|   JOB-2612-055 | AIR      | SIN -> FRA (EX 7900)   | BioMed Labs SG     | arrived      | ChgWt 420 kg  |
|   JOB-2612-061 | ROAD FTL | SGSIN -> MYKUL (Tuas)  | Straits Chem Pte   | delivered    | Ready to Bill |
|   JOB-2612-070 | SEA FCL  | SGSIN -> NLRTM (2x20GP)| Pacific Polymer SG | quote        | Valid 14 Dec  |
+--------------------------------------------------------------------------------------------------------+
```

### 6.2 Screen 2 — Inbox / Universal Document Funnel (`operations/inbox`)

```text
+--------------------------------------------------------------------------------------------------------+
| INBOX — DOCUMENTS & MESSAGES TO FILE    [To File (5)] [Conflicts (2)] [All Intake]    [+ Upload Files] |
+-------------------------+-----------------------------------+------------------------------------------+
| OMNI-CHANNEL STREAM     | RAW RECORD (ALWAYS PRESERVED)     | STRUCTURED FUNNEL PREVIEW (NON-BLOCKING) |
|                         |                                   |                                          |
| > [EMAIL] 02:14         | File: BL_FINAL_EXBL991.pdf (2pg)  | Linked Job: [JOB-0414 · Vertex Mach v]   |
|   BL_FINAL_EXBL991.pdf  | From: ops@carrier-example.com     | Doc Kind:   [Master B/L (MBL) v] [Final] |
|   ! 1 field mismatch    | Message: sys_message #98412       |                                          |
|                         |                                   | FUNNEL INTO STRUCTURED MODEL:            |
|   [WHATSAPP] 01:48      | +-------------------------------+ | Field        | Current    | Extracted    |
|   Photo: Signed POD     | | BILL OF LADING — FINAL        | | -------------+------------+------------- |
|   ✓ Auto-filed #019     | | MBL: EXBL99104421             | | MBL No       | (empty)    | EXBL99104421 |
|                         | | VESSEL: MV PACIFIC STAR V.24W | |  -> Auto-fill ✓                        |
|   [TELEGRAM] 00:35      | | CTNR: EXPU1000401 / SL:S00954 | | Seal No      | S00954     | S00954       |
|   Haulier EIR Slip      | | PKGS: 240 CTNS                | |  -> Matches ✓                          |
|   ✓ Auto-filed #011     | | G.WT: 12,440.00 KG            | | ETA POD      | 07 Dec     | 08 Dec       |
|                         | | CBM:  32.400                  | |  -> Update (Final BL > Booking)        |
|   [PORTAL] 23:10        | +-------------------------------+ | Gross Weight | 12,400 kg  | 12,440 kg    |
|   Port Charges PDF      |                                   |  -> ! Mismatch vs CI_881 (12,400 kg)     |
|   To File (4 charge ln) | EXTRA / CUSTOM FIELDS CAPTURED:   |     [Use 12,440] [Keep 12,400] [+ Issue] |
|                         | • detention_free_days: 14         |                                          |
|   [UPLOAD] 21:05        | • stowage_note: Under Deck        |                                          |
|   Loading_Plan.xlsx     |                                   | [Apply Selected to Job]  [Reassign Job]  |
|   ✓ Auto-filed #031     | [Open Raw File] [Edit Raw JSON]   | [Create New Job from Doc]                |
+-------------------------+-----------------------------------+------------------------------------------+
```

### 6.3 Screen 3 — Shipment Record Workspace (`operations/shipments/[id]`)

_Single unified record — freely editable at every stage, zero rigid wizards:_

```text
+--------------------------------------------------------------------------------------------------------+
| < Shipments  /  JOB-2612-019   [Stage: arrived v]   [SEA FCL · IMPORT · CIF]   [+ Upload] [Print PDF v]|
+--------------------------------------------------------------------------------------------------------+
| MBL: EXBL26120019  |  MV EXAMPLE HORIZON V.08S  |  ATA: 05 Dec 14:20 (MPA CDC)  |  GP: S$ 320 (21.3%)  |
+--------------------------------------------------------------------------------------------------------+
| [Overview]  [Cargo & Units (1)]  [Documents (11)]  [Customs (1)]  [Finance & Billing]  [Issues (1)]    |
+--------------------------------------------------------------------------------------------------------+
| ROUTING LEGS (inline editable + auto-enriched by MPA / PSA / Carrier CDC)     | CHECKLIST (flexible)   |
| 1. MAIN SEA   MYPKG -> SGSIN · MV EXAMPLE HORIZON V.08S                       | [x] Pre-Alert Received |
|    ETD 28 Nov  ATD 28 Nov  |  ETA 05 Dec  ATA 05 Dec 14:20  (Berth T3-01)     | [x] Consignee LOA      |
| 2. ON-CARR    Port Terminal -> West Warehouse (Metro Haulage Pte)             | [x] TradeNet IG Permit |
|    Window: 06 Dec < 12:00  |  Gate Pass Ready                                 | [x] Carrier NOA Paid   |
|                                                                               | [ ] Collect e-DO       |
| UNITS / CONTAINERS / ULDs (inline + CDC tracking)                             | [ ] Deliver + POD      |
| Unit No     | Type | Seal      | Discharged | Demurrage LFD | Detention LFD   | [ ] Return Empty + EIR |
| EXPU1000402 | 40HC | SL/100903 | 05 Dec 18h | 08 Dec (2d!)  | 19 Dec (SO #12) | [+ Add Item]           |
+-------------------------------------------------------------------------------+------------------------+
| CARGO & HS LINES (funneled from CI / PL / Permit — freely editable inline)                 [+ Add Row] |
| #  | HS Code  | Description           | Orig | Qty / Unit  | Gross kg | CIF (SGD) | GST 9% | Source    |
| 01 | 20098999 | Packaged Beverages    | MY   | 2,000.0 LTR | 3,000.0  |  2,000.00 | 180.00 | Permit #1 |
| 02 | 19052000 | Packaged Dry Snacks   | MY   | 1,500.0 KGM | 1,800.0  |  3,000.00 | 270.00 | Permit #1 |
| Totals: 2,000 CTNS · 15,000.00 KG · 60.00 CBM · Customs GST: S$ 450.00                     [Save]      |
+--------------------------------------------------------------------------------------------------------+
```

### 6.4 Screen 4 — Finance, Job Costing & CDC Accounting Sync (`operations/finance`)

```text
+--------------------------------------------------------------------------------------------------------+
| FINANCE & ACCOUNTING CDC     [Job P&L & WIP]   [Billing Docs]   [Agent SOA]   [CDC Connections]        |
+--------------------------------------------------------------------------------------------------------+
| CDC CONNECTIONS (API delta sync — zero ERP triggers)         | THIS MONTH SUMMARY (SGD)                |
| [●] Xero (SG Main)        If-Modified-Since · 3m ago (OK)    | Billed AR:  S$ 148,000  | WIP: S$ 22,000 |
| [●] SAP B1 (Service Lyr)  OData UpdateDate · 5m ago  (OK)    | Actual AP:  S$ 114,000  | Acc: S$ 16,000 |
| [○] AutoCount Cloud       Configured · Paused                | Est GP   :  S$  40,000  (23.5% Margin)   |
| [○] QuickBooks / D365 BC / SAP S/4HANA / Generic CDC Bridge  | Overdue AR: S$  18,500  (3 invoices)     |
+--------------------------------------------------------------+-----------------------------------------+
| BILLING DOCUMENTS (2-state: draft <-> synced / void)                [+ AR Invoice] [+ AP] [+ Agent SOA]|
| DOC NO       | TYPE        | JOB          | PARTY            | CURR | SUBTOTAL | GST   | STATUS / CDC  |
| INV-2612-091 | AR Tax Inv  | JOB-2612-019 | Harbor Foods Pte | SGD  | 1,500.00 | 90.00 | synced (Xero) |
| DN-2612-028  | GST Disb DN | JOB-2612-019 | Harbor Foods Pte | SGD  |   450.00 |  0.00 | synced (Xero) |
| PV-2612-561  | AP Voucher  | JOB-2612-019 | Ocean Line Pte   | SGD  |   600.00 |  0.00 | draft [Sync]  |
| AP-2612-171  | AP Vendor   | JOB-2612-019 | Metro Haulage    | SGD  |   380.00 | 34.20 | ! retry(1)    |
| SOA-2612-004 | Agent SOA   | CON-2612-008 | Taipei Partner   | USD  |14,800.00 |  0.00 | draft (50/50) |
+--------------------------------------------------------------------------------------------------------+
```

---

## 7. Phased Implementation Plan

| Phase                                                 | Deliverables                                                                                                                                                                                                                                                                                                                                                                    | Verification                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Lean Models & Scaffold**                         | Template manifest, `+workspace.ts` (opt-in `email`, `whatsapp`, `telegram`, `wechat`), i18n `en`/`zh`, 9 core models + 2 owned children, flexible non-rigid schemas, policies, synthetic seeds, SQL migration                                                                                                                                                                   | `fuselage check` + migration replay                                                                                                                                     |
| **2. Omni-Channel Funnel & Cross-Match**              | `+doc_intake.automation.ts` (`on: sys_message` + manual upload + portal webhook), AI extraction Schema (known docs + `custom_form`), non-blocking Authority Funnel & Cross-Match Engine, 1-click conflict resolution & issue creation                                                                                                                                           | `@effect/vitest` tests for Email/WA/Telegram/Upload/Custom forms, auto-fill, precedence, and conflict banners                                                           |
| **3. API-Level CDC Accounting & Tracking Connectors** | Shared `src/lib/cdc/` cursor + snapshot fingerprint engine; pluggable API-level CDC accounting connectors (`xero`, `quickbooks`, `sap_b1` [Service Layer OData v4 + optional read-only `ADOC`/`ADO1`], `sap_s4hana`, `dynamics_bc`, `autocount`, `generic_cdc`); tracking CDC (`mpa_sg_mdh`, `psa_portnet`, `carrier_tracking`, `portal_fetcher`) + milestone/D&D alert watcher | Mocked link tests (`t.fakes.links.answer`) proving zero idle writes (`304` / `local_unchanged`), delta resume, outbound idempotency & retry, and `TestClock` D&D alerts |
| **4. Billing, Proration & Agent SOA**                 | Job P&L (WIP/Accrual vs Actual), Master→House cost proration, mixed SG GST (`SR9`/`ZR`/`OS`/`EX`) + tiered permit fee calculation, Agent Profit-Share SOA                                                                                                                                                                                                                       | `@effect/vitest` financial & proration tests                                                                                                                            |
| **5. Simplified Apps & Printables**                   | `operations` (`Shipments`, `Inbox`, `Partners`, `Finance`) + `configuration` (`Charge Codes & Rates`, `Settings`) matching ASCII mockups using `@norbital-ai/ui`, printable PDFs (Jobsheet/Trucking Order, HBL/HAWB, Tax Invoice, GST Debit Note, Agent SOA), agent briefs                                                                                                      | `fuselage check`, `fuselage test`, `fuselage build`, `bun run privacy`                                                                                                  |

---

## 8. Norbius Evaluation Focus

- **Build:** Greenfield creation from `blank/` with non-rigid bidirectional stage transitions (avoiding over-engineered locks), universal `intake_records` → canonical authority precedence & non-blocking diff engine, shared API-level CDC cursor + SHA-256 snapshot fingerprint protocol across heterogeneous connectors, and Master→House proration + mixed SG GST math.
- **Preview:** High-density operational UI faithful to the 4 ASCII mockups (consolidated Master/House tree + Board toggle, 3-pane Inbox diff funnel, tabbed Shipment workspace with inline legs/units/cargo/checklist, Finance CDC health & billing ledger) plus multi-document PDF previews.
- **Debug:** Zero-idle-write CDC proof (`304` / `local_unchanged`), outbound idempotency + retry recovery, authority-precedence conflict tests (never blocking saves), `TestClock` D&D LFD alerts, and strict synthetic-data privacy compliance.

---

## 9. Open Decisions (Resolve Before Execution)

1. **Repository visibility:** Public starter (`templates/freight-forwarding`) or private (`templates_private/freight-forwarding`)?
2. **Initial connector scope:** Implement all 7 accounting + 4 tracking CDC connectors in Phase 3, or start with `xero` + `sap_b1` + `generic_cdc` + `mpa_sg_mdh` / `carrier_tracking` and add the remaining connectors in a follow-up pass?
