# RFC-0002: Fleet Management, ePOD & Route Planning — v2 Refactoring Plan

- **Status:** Proposed (4 open decisions)
- **Mode:** Enhance existing template
- **Target:** [`../fleet-management/`](../fleet-management/) (`norbital-fleet-management`)
- **Core Goal:** Refactor `templates/fleet-management` into a simpler, higher-value, AI-first fleet, ePOD, and route-planning workspace that solves mid-day disruption, driver adoption, site-memory amnesia, POD fraud, and WISMO phone tag.

---

## 1. Market & Codebase Research Synthesis

### Where Online Systems Fail Operators

| Market Category (Examples)                   | Core Strength                          | Recurring Operator Failure Modes                                                                                |
| -------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **Telematics-Heavy** (Samsara, Geotab)       | Hardware telemetry, safety, ELD        | Overkill & expensive for last-mile; bloated driver app; rigid multi-stop dispatch.                              |
| **Last-Mile Dispatch** (Onfleet, Spoke)      | Fast courier UI, customer tracking     | Volume/seat pricing; zero vehicle maintenance/TCO; rigid mid-day constraint edits; slow comm/audit exports.     |
| **Route Optimizers** (OptimoRoute, Routific) | Strong morning VRP math                | **Domino-effect mid-day re-routing** breaks driver trust; poor mobile editing; weak/gated POD & maintenance.    |
| **Asset Maintenance** (Fleetio)              | DVIR, work orders, TCO                 | No native multi-stop route planning or customer ePOD — forces multi-tool silos.                                 |
| **ePOD Specialists** (Detrack, Track-POD)    | Load sizing, ERP sync, WhatsApp alerts | Heavy configuration sprawl; static plans ignore street-level site quirks (dock hours, height limits, bad pins). |

**Universal real-world failure modes across all of them:**

1. **Static 6 AM plan vs. 9 AM reality** — breakdowns, cancellations, and urgent add-ons break routes or reshuffle drivers mid-shift.
2. **Driver app fatigue** — 3PL/subcontractor drivers refuse to install/maintain clunky apps, leading to end-of-shift bulk status updates and missing PODs.
3. **Garbage-in address amnesia** — algorithms repeat the same bad pins, tight loading bays, and closed dock windows every week instead of learning from drivers.
4. **Slow POD-to-cash & POD fraud** — blurry photos, off-site drops, missing signatures, and manual invoice chasing.
5. **WISMO ("Where is my order?") phone tag** — dispatchers spend half their day answering status calls instead of managing exceptions.

### Audit of Current `fleet-management` Template

The current template already has strong bones (zero raw ping table bloat, compressed Ramer-Douglas-Peucker tracks, polymorphic `vehicle_logs`, compliance-gated dispatch, basic `deliveries` + `/track` portal, and WhatsApp/email intake), **but has major structural gaps and bugs**:

1. **Duplicate "Stop" concept (Critical):** [`routes/+model.ts`](../fleet-management/src/data/model/routes/+model.ts) stores `origin`, `destination`, and a `route_waypoints` custom field, **while** [`deliveries/+model.ts`](../fleet-management/src/data/model/routes/deliveries/+model.ts) separately models stops. Auto-arrival GPS logic in [`vehicles/+model.ts`](../fleet-management/src/data/model/vehicles/+model.ts) updates `waypoints` and ignores `deliveries`; `planned_distance_km` ignores `deliveries`.
2. **Zero route planning / optimization:** Dispatchers manually assign every vehicle and stop order with no capacity, time-window, or skill solver.
3. **Passive, incomplete POD:** `pod_photo_sha256` is never populated automatically (making `duplicate_photo` dead in practice); no drawn signature or Delivery PIN; AI verification only runs on WhatsApp/email (never UI uploads); anyone with `fleet_operations` can directly override a flagged POD to `verified` without approval.
4. **One-way communications:** Declares WhatsApp & Email in [`+workspace.ts`](../fleet-management/src/+workspace.ts), reads inbound, **never sends outbound** (no driver manifests, no intake confirmation replies, no proactive customer ETA/POD PDF notices, no `+agent.external.md` Envoy guidance).
5. **Under-used Fuselage primitives & concrete bugs:**
   - Uses manual `ctx.schedule` polling instead of native reactive `ctx.wake` deadlines ([`+check_fleet_health.automation.ts`](../fleet-management/src/automation/+check_fleet_health.automation.ts)).
   - [`+process_fleet_message.automation.ts`](../fleet-management/src/automation/+process_fleet_message.automation.ts) lacks `batch: '2s'` and ignores `ctx.trigger.records`, breaking multi-message WhatsApp bursts (photo + follow-up text).
   - [`+refresh_route_eta.automation.ts`](../fleet-management/src/automation/+refresh_route_eta.automation.ts) makes N sequential Google Routes calls instead of 1 batched matrix request.
   - [`+routes.page.svelte`](../fleet-management/src/app/operations/+routes.page.svelte) formats schedule times in `UTC` instead of workspace `ctx.tz`.
   - [`vehicles/+model.ts`](../fleet-management/src/data/model/vehicles/+model.ts) commits `ctx.act` in `update.effect` without an idempotency `{ key }`.
   - [`+check_fleet_health.automation.ts`](../fleet-management/src/automation/+check_fleet_health.automation.ts) attaches unassigned driver license alerts to `vehicles[0]` because `fleet_alerts.vehicle_id` is required.
   - `drivers` has no optional `user_id` ref to `sys_user` (blocking native `ctx.notify({ via })`, linked Driver Envoys, and scoped driver mobile access).
   - [`README.md`](../fleet-management/README.md) and [`docs/architecture.md`](../fleet-management/docs/architecture.md) are stale (still describe deleted `telemetry_pings`).

---

## 2. Target Architecture Across the 3 Metrics

```mermaid
flowchart LR
    subgraph Ingress["Zero-Friction Edge & Feeds"]
        WA["WhatsApp / Email (Zero-App Drivers & Customers)"]
        DP["Driver Pocket App (Mobile GPS + Camera + Sign)"]
        TP["Customer Tracking Portal (Live Map + POD + Reschedule)"]
        GPS["GPS Gateway / CSV (Live Snapshots)"]
        ORD["Messy Manifests (CSV / PDF / Email / Chat)"]
    end

    subgraph Fuselage["AI-First Fuselage Core"]
        AI1["sys_1.decide (Fast Triage & POD Vision Gate)"]
        AI2["sys_2.infer & sys_2.task (OCR, Burst Intake, Rescue Briefs)"]
        VRP["Deterministic VRPTW Solver (Capacity + Windows + Mid-Day Rescue)"]
        WAKE["Reactive Deadlines ctx.wake (Offline, Late Start, SLA Breach)"]
        APP["Inline Policy Approvals (POD Override, High-Cost Repair)"]
    end

    subgraph Core["4 Unified Mental Concepts"]
        PL["Places (Depots, Sites, Geofences & Site Memory)"]
        FL["Fleet (Vehicles + Drivers + Vehicle Logs)"]
        RS["Runs & Stops (Routes + Deliveries/Pickups + ePOD)"]
        EX["Exceptions (Actionable Alert Queue)"]
    end

    WA & ORD --> AI1 --> AI2 --> RS & FL & PL
    DP --> RS & FL
    GPS --> FL --> RS & EX
    RS --> VRP --> RS
    FL & RS --> WAKE --> EX
    RS & FL --> APP
    RS & EX -->|"ctx.send / ctx.notify"| WA & TP
```

### Metric 1: Simpler — Fewer Concepts, Single Source of Truth

| Before                                                                                     | After                                                                                                                                                                                                                                                                                                                                                      | Why It Is Simpler                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routes` (origin + destination + `route_waypoints` CF) **AND** `deliveries`                | **`routes` (Runs) + `deliveries` (Stops)** — **delete `route_waypoints` completely**                                                                                                                                                                                                                                                                       | One stop concept. Every stop is a delivery or pickup (`stop_kind: 'delivery' \| 'pickup'`). Route geometry, distance, stop ETAs, auto-arrival geofencing, and map polylines derive directly from ordered stops.            |
| `geofences` (isolated admin circles) + repeated raw addresses on `deliveries`              | **`places` (evolved `geofences`)** — Depots, Customer Sites, Restricted Zones & Corridors                                                                                                                                                                                                                                                                  | One spatial concept. Holds boundary + speed/idle rules **and** reusable site memory (`access_notes`, `loading_window`, `max_vehicle_type`, `default_service_minutes`, learned pin). Stops optionally reference `place_id`. |
| 6 separate Operations pages (`Live`, `Vehicles`, `Routes`, `Deliveries`, `Logs`, `Alerts`) | **4 workflow-aligned Operations pages:**<br>1. `live` (**Control Tower** — Map + Actionable Exceptions)<br>2. `dispatch` (**Route Planner** — Unassigned Backlog + Runs + Map + Auto-Plan)<br>3. `deliveries` (**Orders & POD** — Stops, POD verification inbox, bulk import)<br>4. `fleet` (**Fleet & TCO** — Vehicles tab + Unified Logs tab + TCO KPIs) | Matches how dispatchers actually work: **Plan → Monitor Exceptions → Verify POD → Maintain Fleet** (2 fewer top-level pages, zero tab-hopping).                                                                            |
| Disconnected `drivers` table                                                               | **`drivers` with optional `user_id` (`ref` → `sys_user`)**                                                                                                                                                                                                                                                                                                 | Supports both staff drivers (login, push, Driver Pocket, linked Envoy) and 3PL contractors (phone-only WhatsApp) in one model.                                                                                             |
| 11 fragmented alert types with hacky required `vehicle_id`                                 | **Actionable `fleet_alerts`** with optional `vehicle_id` (check: ≥1 entity ref) + `sla_risk`                                                                                                                                                                                                                                                               | Clean attribution for driver-only or stop-only exceptions; no fake vehicle attachment.                                                                                                                                     |

**Total model count stays lean (6 root models + owned `vehicle_logs` & `deliveries`, down from 4 custom fields to 3 — deleting `route_waypoints`, adding lightweight signature support):**
`vehicles`, `vehicle_logs` (owned), `drivers`, `places` (renamed from `geofences` via `was` or upgraded in place), `routes`, `deliveries`, `fleet_alerts`.

### Metric 2: More Powerful — Solving Operators' Highest-Value Problems

#### A. Deterministic Capacitated VRPTW Route Planner + Zero-Disruption Mid-Day Rescue

New pure-TS solver in `src/lib/planner.ts` + two automations (`plan_routes` and `rebalance_route`):

- **Schema additions (minimal & strictly typed):**
  - `vehicles`: `max_weight_kg`, `max_volume_m3` (or `max_units`), `capabilities` (`enum` `many`: `tail_lift`, `cold_chain`, `crane`, `hazmat`, `enclosed`), `home_place_id` (depot ref).
  - `drivers`: `user_id` (`ref` → `sys_user`, optional), `shift_start` / `shift_end` (`time`, optional).
  - `places` (`geofences`): `address`, `access_notes`, `default_service_minutes` (default 10), `loading_start` / `loading_end` (`time`, optional), `max_vehicle_type` (`enum`, optional).
  - `deliveries`: `stop_kind` (`delivery` \| `pickup`, default `delivery`), `place_id` (optional ref), `window_start` / `window_end` (`instant`, optional), `service_minutes` (`int`, default 10), `weight_kg` (`decimal`, optional), `volume_m3` (`decimal`, optional), `required_capabilities` (`enum` `many`, default `[]`), `priority` (`standard` \| `urgent`), `sequence_locked` (`bool`, default `false`), `planned_eta` (`instant`, optional), `cod_amount` (`money`, optional), `cod_collected` (`money`, optional), `delivery_pin` (`text`, optional — 4-digit contactless OTP).
- **`plan_routes` automation (supports `dry_run: true` preview):**
  1. Filters eligible vehicles (available/idle, not in maintenance, compliant insurance/road tax/inspection, active driver with valid license class).
  2. Builds distance/duration matrix (single batched Google Routes `computeRouteMatrix` call when connected, else road-adjusted Haversine).
  3. Runs **Regret-2 Insertion + 2-opt / Or-opt Local Search** respecting weight/volume capacity, required capabilities, Place `max_vehicle_type`, stop time windows, and driver shift hours.
  4. Outputs planned routes, stop sequences, per-stop `planned_eta`, total km/time, utilization %, and explicit reasons for any unassignable stops (never silently drops an order).
- **`rebalance_route` automation ("Zero-Domino Mid-Day Rescue"):**
  - Triggered manually, by AI assistant, or suggested automatically on vehicle breakdown / critical DVIR / >20 min delay.
  - Takes either `stranded_route_id` (rescue all remaining `pending` stops) or `urgent_delivery_ids` (insert urgent same-day stops).
  - **Never reorders stops where `status !== 'pending'` or `sequence_locked === true`**, finding minimum-regret insertion across active/available vehicles and reporting exact ETA delta per affected stop before committing.

#### B. Fraud-Proof, Dual-Mode ePOD (Zero-App WhatsApp + 1-Tap Driver Pocket)

- **Driver Pocket (`src/app/driver/+app.ts`, mobile-first):**
  - Scoped strictly via `fleet_driver` policy to routes/deliveries where `driver_id.user_id === actor.id` (zero visibility into other drivers or fleet financials).
  - **Today's Stops view:** Next stop card, site `access_notes` warning banner, 1-tap Google Maps / Waze navigation deep link (`ctx.device.navigation.open_external`), 1-tap `Arrived` / `Deliver` / `Failed` flow.
  - **1-tap POD capture:** Uses `ctx.device.geolocation` (live GPS fix), `ctx.device.camera` / `FileInput` (photo), drawn finger signature (`pod_signature` image file), optional 4-digit **Delivery PIN** verification, COD amount check, and 1-tap Pre-trip DVIR checklist.
- **Real Duplicate Photo & Multimodal AI POD Audit (`verify_pod` automation):**
  - Triggered on `deliveries` updates/creates with `batch: '2s'` whenever `pod_photos` changes or status enters `delivered`/`partial`/`failed`.
  - Computes real **SHA-256** of uploaded `pod_photos` bytes (via `ctx.files.get` + pure-JS SHA-256 in isolate) to populate `pod_photo_sha256` and catch recycled-photo fraud across deliveries.
  - Runs fast **System 1 vision gate (`ctx.ai.sys_1.decide`)** on POD images:
    1. Is this a genuine delivery photo or signed DO (not blank/blurry/floor/dashboard)?
    2. Is visible cargo damage present?
    3. Is a handwritten signature or company stamp visible?
  - Only invokes **System 2 (`ctx.ai.sys_2.infer`)** when paper DO OCR is needed (extracting missing recipient name, delivered qty, or handwritten remarks).
  - Stamps `pod_verification_status` (`verified`, `off_site`, `unsigned`, `quantity_mismatch`, `duplicate_photo`, `photo_invalid`) and **auto-attaches/sends the A4 PDF POD receipt** via WhatsApp/Email once verified.
- **Governance with Inline Approvals:**
  - In `+fleet_operations.policy.ts`, overriding a flagged `pod_verification_status` (`off_site`, `duplicate_photo`, `photo_invalid`, `quantity_mismatch`) to `verified` — or completing/approving a `vehicle_logs` maintenance repair above a threshold (e.g., \$1,500) — routes through a **Fuselage native inline `approval` flow** requiring `fleet_configuration` (Fleet Administrator) approval.

#### C. Closed-Loop Site Memory ("Driver Knowledge Loop")

- When a `delivery` linked to a `place_id` completes with `pod_verification_status === 'verified'`:
  - Records actual dwell duration (arrival → POD) and refines `places.default_service_minutes` via bounded rolling average (when ≥3 verified drops).
  - If `pod_distance_m` is consistently 80–250m in the same cluster (bad geocode at a large industrial park), flags a suggested pin refinement for admin approval.
- When a driver reports a site quirk via WhatsApp or delivery notes (_"Loading bay closes 4:30pm, max 10ft lorry, use Gate 2"_), the intake agent files/updates `places.access_notes` so every future driver and route plan sees it immediately.

#### D. Two-Way Zero-WISMO Communications & Upgraded Customer Portal

- **Auto-Dispatch Brief (`send_dispatch_brief` / route `dispatched` effect):** Sends the driver's WhatsApp manifest (ordered stops, time windows, site access notes, Google Maps multi-stop URL, Driver Pocket link) via `ctx.send` (or `ctx.notify({ via })` for linked staff drivers).
- **Driver WhatsApp Feedback Loop:** After filing a WhatsApp POD / DVIR / fuel receipt, replies immediately on the same thread with confirmation (_"Filed DEL-2026-014 — Verified, 14m from site"_) or exact correction (_"Photo too blurry / missing signature — please resend"_).
- **Proactive Customer Updates:** Notifies consignee (when WhatsApp/email is configured and `consignee_phone`/`consignee_email` is present) on: Dispatched (with live `/track?token=...` link + 4-digit Delivery PIN), Delayed >15 min (revised ETA), and Delivered (with PDF POD receipt).
- **Upgraded Public Tracking Portal (`src/app/tracking/+status.page.svelte`):**
  - Live `<Map>` showing drop pin + vehicle live location when route is `en_route` (using narrow `tracking` output).
  - Stop queue progress (_"2 stops ahead of you · ETA 18 min"_).
  - Downloadable POD receipt PDF & verification seal once delivered.
  - **Self-service delivery note / reschedule request** (`challenge: true`, narrow public write to `customer_note` / `reschedule_requested_window` when `status` is `pending` or `failed`) — triggers dispatcher alert + AI rebalance suggestion.

### Metric 3: Maximum Fuselage Leverage (AI-First Edge)

| Fuselage Primitive                                                                | How We Use It                                                                                                                                                                                                                                          | Why Competitors Can't Match It Easily                                                                                                     |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Reactive Deadlines (`ctx.wake`)**                                               | Replace polling crons & manual `ctx.schedule` with `monitor_fleet_deadlines` (`on` + `batch: '2s'` + `ctx.wake(nextAt ?? null)`) tracking: (1) 30m offline heartbeat, (2) 15m late route departure, (3) 30m pre-breach stop time-window SLA risk.      | 1-second deadline precision while idle tenants scale to zero DB wakeups.                                                                  |
| **Two-Tier AI (`sys_1.decide` + `sys_2.infer`)**                                  | Cheap 3s `sys_1.decide` for POD image quality/damage/signature gates and inbound message relevance; `sys_2.infer` only for structured OCR, messy PDF/text order manifest parsing (`ingest_orders`), and exception rescue plans.                        | 5–10× lower AI spend, deterministic fail-closed gates, zero hallucinated capacities.                                                      |
| **Batched `sys_message` + Steerable System Agent (`ctx.ai.sys_2.task({ key })`)** | `process_fleet_message` uses `batch: '2s'` + `ctx.trigger.records` + conversation window so multi-message WhatsApp bursts (photo + caption + follow-up) resolve as one unit and reply back on thread.                                                  | Solves real-world WhatsApp driver chatter without brittle regex bots.                                                                     |
| **Native Envoys (`+agent.external.md`)**                                          | Add `+agent.external.md` + narrow `driver_envoy` & `customer_envoy` policies so tenants pair WhatsApp/Email Envoys in Settings for 24/7 natural-language driver Q&A (_"Gate code for stop 3?"_) and customer WISMO deflection (_"Where is DO-8821?"_). | Zero custom chatbot code; runtime-governed under strict policy scopes.                                                                    |
| **Agent-Invocable Automations + Skill**                                           | Expose `plan_routes`, `rebalance_route`, `ingest_orders`, `verify_pod`, `send_dispatch_brief`, `refresh_route_eta` + `src/agent/skill/dispatch_assistant/+skill.md`.                                                                                   | Staff Norbius becomes an **AI Chief Dispatcher**: _"Plan tomorrow's 30 orders, rescue truck 2's stops, audit this week's off-site PODs."_ |
| **Inline Policy `approval`**                                                      | Gate POD fraud-flag waivers and high-cost maintenance approvals directly in `+fleet_operations.policy.ts`.                                                                                                                                             | Zero custom approval UI (`RecordShell` renders `ApprovalPanel` + audit trail automatically).                                              |
| **`ctx.device` + Native `@norbital-ai/ui`**                                       | `ctx.device.geolocation`, `ctx.device.camera`, `ctx.device.navigation.open_external`, `Map`, `Split`, `Board`, `Table`, `Timeline`, `Chart`, `RecordShell` (`auto_save`), `ctx.convert.record`.                                                        | One bundle serves Desktop Control Tower, Mobile Driver Pocket, and Public Customer Portal.                                                |

---

## 3. Exact Refactoring Scope (File-by-File Plan)

### Phase 1 — Schema, Models & Bug Fixes (Clean Cut)

1. **Delete `src/data/custom_field/route_waypoints/`** — remove duplicate waypoint concept completely.
2. **Upgrade `geofences` (or rename to `places` — see Open Decision #1):**
   - Add `address`, `access_notes`, `default_service_minutes`, `loading_start`, `loading_end`, `max_vehicle_type`.
3. **Upgrade `drivers/+model.ts`:**
   - Add optional `user_id` (`ref` → `sys_user`, `on_delete: 'set_null'`), `shift_start` (`time`), `shift_end` (`time`).
4. **Upgrade `vehicles/+model.ts`:**
   - Add `max_weight_kg`, `max_volume_m3`, `capabilities` (`enum` `many`), `home_place_id` (ref → `geofences`/`places`).
   - Update `update.effect`:
     - Replace `waypoints` auto-arrival with **live `deliveries` auto-arrival** (within 250m of stop `location` → moves `en_route`/`pending` stop to `arrived`, stamps arrival).
     - Add idempotency `{ key: \`veh-effect:${...}\` }`on`ctx.act`.
     - Remove manual `ctx.schedule('check_fleet_health', ...)` (handled natively by `monitor_fleet_deadlines` `on: [{ model: 'vehicles', verbs: ['create', 'update'] }]`).
5. **Upgrade `routes/+model.ts`:**
   - Remove `waypoints` field; make `origin_name`/`origin_location`/`destination_name`/`destination_location` optional or auto-derived from depot (`vehicle.home_place_id`) + first/last ordered `deliveries`.
   - Add roll-ups (`stop_count`, `completed_stop_count` via `count` over `deliveries` inverse).
   - Keep compliance-gated dispatch transform + add capacity/shift summary derivation.
6. **Upgrade `routes/deliveries/+model.ts`:**
   - Add `stop_kind` (`delivery` \| `pickup`), `place_id` (optional ref), `consignee_email`, `window_start`, `window_end`, `service_minutes`, `weight_kg`, `volume_m3`, `required_capabilities`, `priority`, `sequence_locked`, `planned_eta`, `arrived_at`, `cod_amount`, `cod_collected`, `delivery_pin`, `pod_signature` (file `image/*`, max `1MiB`), `ai_pod_notes`, `customer_note`, `reschedule_requested_window`.
   - Extend `pod_verification_status` with `photo_invalid`.
   - Auto-generate 4-digit `delivery_pin` on create.
   - Expose narrow `customer_portal` write fields for public reschedule/note (`customer_note`, `reschedule_requested_window`) and narrow `driver` output/write fields.
   - Update `routes.planned_distance_km` automatically when route stops change.
7. **Upgrade `fleet_alerts/+model.ts`:**
   - Make `vehicle_id` optional + add check constraint requiring at least one of `vehicle_id`, `driver_id`, `route_id`, `delivery_id`, `geofence_id`.
   - Add `sla_risk` to `alert_type`.
8. **Run `fuselage build`** to generate the clean SQL migration, `snapshot.json`, `physical.json`, and `migrations.lock.json`.

### Phase 2 — Deterministic VRPTW Planner, Batched Google Routes & Automations

1. **`src/lib/planner.ts` (Pure TS + Effect `BigDecimal`/`DateTime`):**
   - Capacitated VRPTW solver: eligibility filter → distance/time matrix → Regret-2 insertion → 2-opt / Or-opt refinement.
   - Mid-day incremental rescue/insert respecting `sequence_locked` and non-pending stops.
   - Pure-JS SHA-256 helper (`src/lib/hash.ts` or in `src/lib/geo.ts`) for `pod_photos` deduplication inside the V8 isolate.
2. **Upgrade `src/integration/google_routes/+integration.ts`:**
   - Allowlist `/distanceMatrix/**` and `/directions/**`.
3. **Automations:**
   - **`+plan_routes.automation.ts`** (`mode: 'call'`): Plans unassigned stops into optimal compliance-checked routes (supports `dry_run: true`, date filter, optional vehicle subset).
   - **`+rebalance_route.automation.ts`** (`mode: 'call'`): Zero-disruption mid-day rescue for a broken-down/delayed route OR urgent stop insertion (supports `dry_run: true`).
   - **`+ingest_orders.automation.ts`** (`mode: 'call'`): Turns raw pasted text, CSV, or uploaded PDF manifest into structured `deliveries` matched against `places` via `ctx.ai.sys_2.infer`, ready for 1-click `plan_routes`.
   - **`+verify_pod.automation.ts`** (`on: [{ model: 'deliveries', verbs: ['create', 'update'] }]`, `batch: '2s'`): Hashes `pod_photos` for real duplicate detection, runs `ctx.ai.sys_1.decide` visual quality/damage/signature gate + conditional `ctx.ai.sys_2.infer` DO OCR, updates `places` site memory on verified drops, and auto-sends verified POD PDF receipt.
   - **`+send_dispatch_brief.automation.ts`** (`on: [{ model: 'routes', verbs: ['update'] }]`, `batch: '2s'` + manual callable): Sends WhatsApp/Email driver manifest on `dispatched` and proactive customer tracking/delay/delivered notices.
   - **`+monitor_fleet_deadlines.automation.ts`** (replaces heartbeat hack in `check_fleet_health` using **`on` + `batch: '2s'` + `ctx.wake`**): 1-second reactive monitoring for 30m offline transponders, 15m late route departures, and approaching stop time-window SLA breaches; keeps daily `cron: '0 7 * * *', rest: '24h'` sweep for compliance expiries & preventive maintenance.
   - **Upgrade `+process_fleet_message.automation.ts`:** Add `batch: '2s'`, read `ctx.trigger.records` + recent conversation window (handling multi-message bursts), run cheap `sys_1.decide` relevance pre-filter before `sys_2.infer`, file PODs / DVIR / fuel / maintenance / incidents / **site memory notes**, and **reply back on WhatsApp/email** with instant confirmation or correction.
   - **Upgrade `+refresh_route_eta.automation.ts`:** Single batched Google Routes `computeRouteMatrix` call across all active stops + per-stop `planned_eta` update + proactive customer delay notice when slipping ≥15 min.

### Phase 3 — Policies, Approvals, Envoys & AI Chief Dispatcher

1. **Policies (`src/access_control/policy/`):**
   - Update `+fleet_operations.policy.ts`: grant new automations (`plan_routes`, `rebalance_route`, `ingest_orders`, `send_dispatch_brief`, `refresh_route_eta`, `monitor_fleet_deadlines`); add **inline `approval`** for overriding flagged `pod_verification_status` → `verified` and approving high-cost `vehicle_logs` maintenance (`cost >= 1500`).
   - Add `+fleet_driver.policy.ts`: scoped to `actor.id` (`drivers.user_id`) for Driver Pocket app + private Driver Envoy (read own active routes/stops/vehicle/places; update own stop status/POD; create own pre-trip DVIR/fuel/incident logs; zero delete).
   - Update `+fleet_tracking.policy.ts`: allow narrow public tracking reads + customer self-service note/reschedule update on pending/failed stops.
2. **AI Briefs & Skills (`src/agent/`):**
   - Update `+agent.md`: concise Chief Dispatcher workflows (auto-plan, mid-day rescue, manifest intake, POD audit, TCO anomalies).
   - Create `+agent.external.md`: safe external rules for Driver & Customer Envoys (strictly scoped, never leak other customers/drivers, escalate disputes).
   - Create `src/agent/skill/dispatch_assistant/+skill.md`: focused runbook for multi-constraint dispatch planning, breakdown rescue, and POD fraud audits.

### Phase 4 — Streamlined Surfaces & UI

1. **Operations App (`src/app/operations/` — 4 screens instead of 6):**
   - `+live.page.svelte` (**Control Tower**): Live `Map` (vehicles + active stop polylines + geofences) | Live Exception Queue (with 1-click _Rescue Route_ on breakdown/delay alerts).
   - `+dispatch.page.svelte` (**Route Planner**, replaces `+routes.page.svelte`): Fixes UTC → `ctx.tz` bug; `Split` view with Unassigned Stops Backlog + Daily Runs on left and interactive Route Map on right; 1-click **Auto-Plan Routes**, **Import Manifest (AI)**, and **Rebalance** toolbar actions.
   - `+deliveries.page.svelte` (**Orders & POD**): Orders & POD verification queue (`Tabs`: All Stops | POD Exceptions | Unassigned), A4 POD PDF preview/export with embedded signature & verification badge.
   - `+fleet.page.svelte` (**Fleet & TCO**, merges `+vehicles.page.svelte` + `+logs.page.svelte`): `Tabs` for Vehicles | Fleet Logs (DVIR / Maintenance / Fuel / Incidents) | Fleet TCO & Driver Scorecards (`Chart`).
2. **Configuration App (`src/app/configuration/`):**
   - `+places.page.svelte` (or `+geofences.page.svelte`): Depots, Customer Sites & Geofences with site memory fields.
   - `+drivers.page.svelte`: Driver directory with optional `user_id` link & shift hours.
3. **New Driver Pocket App (`src/app/driver/+app.ts`, `+today.page.svelte`):**
   - Mobile-first today's stop list, site access alerts, external Maps/Waze launch, 1-tap GPS + camera + finger signature canvas + Delivery PIN POD capture, and 1-tap Pre-trip DVIR.
4. **Upgraded Customer Tracking Portal (`src/app/tracking/+status.page.svelte`):**
   - Live map pin + stop queue count + ETA + POD PDF download + self-service delivery note / reschedule form (`challenge: true`).
5. **Bilingual i18n (`+messages.ts`, `+zh.messages.ts`) & Docs (`README.md`, `docs/architecture.md`, `docs/source-reference.md`)** fully synced.

### Phase 5 — Verification & Demo Alignment

- Comprehensive `@effect/vitest` suites covering:
  - VRPTW capacity/window/capability/compliance planning & dry-run
  - Zero-disruption mid-day rescue preserving locked/started stops
  - Real SHA-256 duplicate photo detection + scripted cassette `sys_1`/`sys_2` POD vision verification
  - Inline approval holds on flagged POD waivers & high-cost maintenance
  - `ctx.wake` reactive offline / late-start / SLA-risk deadlines (using `TestClock`)
  - Batched WhatsApp burst intake + outbound confirmation/dispatch/customer sends
  - Driver Pocket row-scoping & Customer Tracking self-service isolation
- Run `fuselage check`, `fuselage test`, `fuselage build`, and `bun run privacy` from realm root.

---

## 4. Before vs. After Summary

| Metric                  | Online Leaders                                         | Current `fleet-management`                       | Refactored `fleet-management`                                                                                                             |
| ----------------------- | ------------------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Simplicity**          | 2–3 separate SaaS tools (Fleetio + Routific + Detrack) | 6 Ops pages + duplicate `waypoints`/`deliveries` | **4 Ops pages, 0 duplicate stop concepts, unified Places + Runs/Stops + Fleet + Exceptions**                                              |
| **Route Planning**      | Good morning math; mid-day re-opt scrambles drivers    | None (manual only)                               | **Capacitated VRPTW + zero-domino mid-day rescue + optional Google traffic**                                                              |
| **Driver Adoption**     | Heavy mandatory app OR basic SMS                       | Inbound WhatsApp only (no replies, no UI)        | **Zero-app 2-way WhatsApp Envoy + optional 1-tap Mobile Driver Pocket**                                                                   |
| **POD Quality & Speed** | Manual review; slow billing handoff                    | Dead photo-hash field; unapproved overrides      | **Real SHA-256 dedupe + `sys_1`/`sys_2` vision audit + Signature/PIN + approval-gated waivers + auto-emailed PDF**                        |
| **Site Intelligence**   | Address amnesia (repeats bad pins/dock quirks)         | Static admin geofences only                      | **Closed-loop Site Memory (auto-learns dwell time, access notes & pin drift)**                                                            |
| **AI-First Edge**       | Bolted-on chat sidebar                                 | Single inbound extraction automation             | **End-to-end Fuselage AI: `ctx.wake` deadlines, two-tier `sys_1`/`sys_2`, steerable bursts, Driver/Customer Envoys, AI Chief Dispatcher** |

---

## 5. Norbius Evaluation Focus

- **Build:** Cleanly removing a committed custom field (`route_waypoints`) with valid SQL migration; writing a deterministic VRPTW + rescue solver and isolate-safe SHA-256 photo hash; wiring 2-way batched WhatsApp bursts and inline approval policies.
- **Preview:** Multi-surface visual inspection across Desktop Control Tower (`Map` + `Split` planner), Mobile Driver Pocket (`ctx.device` GPS/camera/signature), Public `/track` portal with `challenge`, and A4 POD PDF export.
- **Debug:** Fixing all 7 verified v1 bugs (UTC formatting, effect idempotency, nullable `vehicle_id` alert constraint, stale docs, sequential Google Routes calls) and verifying `TestClock` deadline wakes + policy isolation.

---

## 6. Open Decisions (Resolve Before Implementation)

1. **Rename `geofences` → `places` vs. keep `geofences` key:**
   - **Recommended:** Rename to `places` (with `was: 'geofences'` where supported) so the noun covers Depots, Customer Sites, and Geofences. Alternatively, keep the model key `geofences` and label it **"Places & Geofences"** in i18n to leave external demo seed filenames untouched.
2. **Driver Pocket (`src/app/driver/`) scope:**
   - **Recommended:** Include it as a lightweight, mobile-first app (using `ctx.device.geolocation`, camera, and a minimal canvas signature custom field) alongside zero-app WhatsApp so operators can choose either or both. Alternatively, omit Driver Pocket and make WhatsApp + Envoy the sole driver interface.
3. **Public Tracking self-service reschedule:**
   - **Recommended:** Allow consignees on `/track?token=...` (with `challenge: true`) to submit a `customer_note` or `reschedule_requested_window` on `pending`/`failed` stops (never directly mutating route status). Confirm if `/track` should stay strictly read-only instead.
4. **Demo seed enrichment:**
   - New fields (`max_weight_kg`, `window_start`, `capabilities`, etc.) will have safe defaults/optionals so existing seed rows remain valid — confirm whether to also enrich demo fixtures to showcase multi-stop planning, POD verification, and site memory.
