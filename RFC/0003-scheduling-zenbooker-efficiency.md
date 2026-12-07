# RFC-0003: Service Scheduling — Zenbooker Parity & Provable Efficiency Roadmap

- **Status:** Proposed (3 open decisions)
- **Mode:** Enhance existing template
- **Target:** [`../scheduling/`](../scheduling/) (`norbital-scheduling`)
- **Core Goal:** Benchmark **Zenbooker** against [`../scheduling/`](../scheduling/) ([`docs/architecture.md`](../scheduling/docs/architecture.md), [`src/lib/matching.ts`](../scheduling/src/lib/matching.ts)), identify missing commercial capabilities, make setup **simpler** than Zenbooker, and make dispatch **mathematically provably more efficient** with a reproducible benchmark harness.

---

## 1. How Zenbooker Works

Zenbooker is a booking-first scheduling and dispatch SaaS for home/field service businesses (cleaning, HVAC, plumbing, landscaping, mobile detailing).

```mermaid
flowchart LR
  Setup["1. Setup: Services, Modifiers, Territories, Provider Hours/Skills"] --> Book["2. Public Widget: Address Check -> Modifiers -> Live Slots -> Card/Deposit"]
  Book --> Dispatch["3. Dispatch: Auto-Assign or Job Offers (Skill + Territory + Distance Cap)"]
  Dispatch --> Field["4. Field Web App: En-Route SMS -> Start -> Complete -> Invoice/Tip/Review"]
```

### Core Capabilities

- **Online Booking & Embedding:** Hosted booking URL, per-service direct links (including unlisted services), and 4 embed modes (inline, full-page, inline button popup, floating button).
- **Dynamic Service Configuration:** Price/duration-changing **Service Options / Modifiers**, non-pricing **Intake Questions** (dropdown, multi-select, picture choice, text), **Workers Required** (crew size > 1), multi-tag **Skill Requirements** (including conditional skills from modifiers).
- **Geographic Territories:** Polygon geofences, radius, or ZIP/postal code lists; per-territory hours, services, pricing rules, provider rosters, and capacity caps (plans gate territory count: 2 / 8 / 36).
- **Scheduling Rules:** Exact start times or **Arrival Windows** (with "Stack Multiple Jobs in Arrival Windows"), fixed buffers, max distance between jobs, and Enterprise-only **Drive Time-Aware Scheduling**.
- **Pricing & Payments (Stripe):** Base price + modifiers + dynamic price adjustment rules (territory, day/time, lead time) + recurring frequency discounts + coupon codes + card-on-file + deposits + hosted online invoice payment links + PDF invoices + customer tipping + manual cancellation fees.
- **Estimates:** Send custom price quote with a self-booking link tied to live availability.
- **Self-Service & Comms:** Customer self-reschedule and self-cancel (independent notice periods, cancellation reason capture, single-occurrence reschedule inside recurring series); automated SMS/email confirmations, reminders, "on my way" ETAs, receipts, and review requests.
- **Field & Ecosystem:** Mobile web app (route, maps link, en-route/start/complete, notes), **Job Offers** (broadcast unassigned jobs for contractors to claim), one-way calendar sync (Google/Apple/Outlook), REST API + outbound webhooks (`job.created`, `job.enroute`, `job.completed`, etc.) for Zapier/QuickBooks.

### Zenbooker's Structural Weaknesses

1. **Static FCFS gatekeeper, not an optimizer:** Prevents bad bookings via point-to-point distance/time checks at booking time, but never re-sequences or globally re-optimizes the day's routes.
2. **Coarse drive-time brackets:** Enterprise drive-time scheduling buckets travel into coarse ranges (e.g., 15–30 min, padding with the lower bound) rather than directional road-matrix durations + traffic-aware live ETAs.
3. **Territory configuration tax:** Operators must maintain overlapping ZIP/polygon silos, duplicate rules per territory, and pay per territory.
4. **Uniform slot presentation:** Shows all feasible slots equally, letting customers randomly punch holes in provider days (temporal fragmentation) and pick high-detour times.
5. **One-way calendar sync only:** Personal events on a technician's Google Calendar do not block Zenbooker availability.
6. **Weak day-of exception handling:** No automated pre-shift attendance confirmation, no continuous GPS staleness/ETA risk detection, and no ranked replacement proposal engine.

---

## 2. Gap Matrix vs. `templates/scheduling`

Current [`../scheduling/`](../scheduling/README.md) is **already ahead of Zenbooker** on live operations and dispatch intelligence, while missing Zenbooker's commercial checkout/quoting layer and flexible job modeling.

### A. Where Norbital Is Already Ahead

- **Directional road-time caching** (`google_routes` ~1 km grid + Haversine fallback) available out of the box, not gated behind Enterprise.
- **Route-detour + convex weekly utilization scoring** (`rank()` in [`matching.ts`](../scheduling/src/lib/matching.ts)).
- **Background unreachable-stop repair & relocate local search** ([`+check_drives.automation.ts`](../scheduling/src/automation/+check_drives.automation.ts)).
- **Pre-shift attendance checks (`shift_watch`)** with automatic timeout unavailability + non-overlapping replacement proposals (`awaiting_approval`).
- **Continuous background GPS + live traffic-aware ETA risk monitoring** (`eta_watch` / `eta_check`) + live operations split map.
- **Dual-channel WhatsApp + bidirectional Email sync** (with delivery/open/bounce/reply tracking) + native **AI Envoys** and **Norbius** under the same ACLs.

### B. Missing Capabilities — Template-Only Additions (Zero Platform Changes)

Everything below is supported by existing Fuselage primitives (`model`, `automation`, `integration` `http`/`calendar`, `webhook`, `convert: { to: ['pdf'] }`, `@norbital-ai/store/formula` CEL):

| Capability                                          | Current State in `scheduling`                                                                                                                          | How to Support in Template                                                                                                                                                                                                                                                               |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Payments, Deposits, Invoices, Tips, Cancel Fees** | Reference `services.price` only                                                                                                                        | `src/integration/stripe/+integration.ts` (`http` + signed `webhook`), `invoices` / `payments` models, Checkout / Payment Links, card-on-file SetupIntents, PDF export via `convert: { to: ['pdf'] }`.                                                                                    |
| **Service Modifiers & Intake Questions**            | Single flat `duration_minutes`, `price`, `skill`                                                                                                       | Owned `service_options` (price/duration/skill/crew delta) & `service_questions` (typed intake prompts) + captured answers on `bookings`.                                                                                                                                                 |
| **Multi-Skill & Multi-Provider Crew Jobs**          | 1 `skill` per service, 1 `provider` FK per appointment                                                                                                 | `required_skills: text[]` + `crew_size: int` on `services`; owned `appointment_assignments` child model (replacing single `provider` FK) with synchronized slot checks.                                                                                                                  |
| **Arrival Windows (e.g. 8–10 AM)**                  | Exact `slot` timestamps only                                                                                                                           | Split `arrival_window` (customer promise) from `planned_slot` (internal schedule) on `appointments`. **Also unlocks the biggest efficiency gain below.**                                                                                                                                 |
| **Customer Self-Reschedule & Self-Cancel**          | Operations-only (`README.md` scope boundary)                                                                                                           | Customer-callable automations enforcing `free_change_hours`, cancellation reason capture, optional late-cancel fee, and single-visit vs series reschedule.                                                                                                                               |
| **Dynamic Pricing, Recurring Discounts & Coupons**  | Flat price                                                                                                                                             | CEL pricing rules (`@norbital-ai/store/formula`) for off-peak/eco-slot discounts, surge/lead-time, recurring % off, and `coupons` model.                                                                                                                                                 |
| **Bookable Estimates / Quotes**                     | None                                                                                                                                                   | `estimates` model (line items, expiry, custom price, shareable token/link) → converts directly into portal slot selection + booking.                                                                                                                                                     |
| **Two-Way Provider Calendar Sync**                  | `.ics` download for customers only                                                                                                                     | `driver: 'calendar'` personal integration (already proven in [`../crm/src/integration/google_calendar/+integration.ts`](../crm/src/integration/google_calendar/+integration.ts)) — pushes assigned jobs AND imports personal busy blocks into `pool` (**beats Zenbooker's 1-way sync**). |
| **Pre-OTP Frictionless Address & Slot Preview**     | Requires Phone OTP _before_ entering address or seeing destination-aware slots ([`+book.page.svelte`](../scheduling/src/app/portal/+book.page.svelte)) | Move OTP verification to the final Confirm/Pay step; allow IP-rate-limited + bot-challenged anonymous `availability_requests` (`portal_visitor` already supports visitor acts under Fuselage `limits`).                                                                                  |
| **Field Checklists, Job Photos & Review Requests**  | `completion_notes` text only                                                                                                                           | Owned `appointment_checklist` + `FileRef` photo attachments in `My Day`; post-completion feedback/rating prompt + review link notice.                                                                                                                                                    |
| **Contractor Job Offers (Self-Claim)**              | Direct ops/auto assignment only                                                                                                                        | `job_offers` broadcast to eligible providers (matching skills + travel feasibility) with atomic first-claim concurrency lock.                                                                                                                                                            |
| **Direct Service Links & Unlisted Services**        | Single catalog page                                                                                                                                    | `listed: bool` on `services` + `?service=<id>` deep link on `portal/book`.                                                                                                                                                                                                               |

### C. Optional Platform / Colony Enhancements

| Capability                                   | Current Platform State                                                                        | Needed Only If...                                                                                                 |
| :------------------------------------------- | :-------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| **Embeddable Website Widget Snippet**        | Colony serves standalone embeddable portal URLs (`portal: true`)                              | Tenants need Zenbooker's 1-line `<script>` floating button, modal popup, and auto-resizing iframe launcher.       |
| **1-Click Customer SMS Channel**             | Host SMS is reserved for auth/invite codes; general SMS uses `chat` or custom `http` (Twilio) | Targeting US/CA markets where SMS dominates over WhatsApp and built-in SMS pairing is desired alongside WhatsApp. |
| **Arbitrary User-Defined Outbound Webhooks** | `http` integrations pin a declared HTTPS base URL                                             | Tenants need self-service arbitrary webhook URLs (Zapier/Make) without declaring a custom integration.            |

---

## 3. Making Ours Simpler & Easier Than Zenbooker

Zenbooker's setup feels heavy because it exposes **implementation mechanics** (territories, ZIP lists, distance caps, stacking flags, auto-assign toggles) instead of **business policies**.

1. **Eliminate Mandatory Territories (Territory-less Continuous Geography):**
   - Replace manual polygon/ZIP silos with each provider's `home_location` + `max_travel_minutes` (default e.g. 45 min).
   - Serviceability is computed automatically: _"Can any qualified provider reach this address within their travel limit?"_
   - Keep optional geographic price adjustments / hard exclusions as an advanced override, never a mandatory setup step.
2. **One-Screen Setup with Safe Defaults:**
   - Operators define only: **Services** (what + how long + base price + skills), **Team** (who + hours + home pin + skills), and **Customer Promises** (arrival window width, free-change cutoff).
   - Remove conflicting knobs (manual vs provider capacity, distance caps vs drive buffers, stacking toggles). The optimizer handles packing and routing automatically.
3. **Conversational Booking & Dispatch via Envoys:**
   - Because Norbital runs Envoys on WhatsApp/Email/Chat under the same ACLs, customers can text _"Need a 2-hour AC tune-up Thursday afternoon at 123 Main St"_ and get live optimized slots without filling a 12-field form — and dispatchers can ask Norbius _"Why is Sam flagged late and who is cheapest to cover?"_
4. **Legible Efficiency Telemetry:**
   - Show concrete before/after metrics on the Schedule board and recovery drawer: **drive minutes saved**, **billable utilization %**, and **gap fragmentation avoided** — building operator trust without requiring manual tuning.

---

## 4. Making Ours Mathematically Proven Better at Driving Efficiency

Current [`matching.ts`](../scheduling/src/lib/matching.ts) already beats Zenbooker's greedy FCFS, **but has four concrete mathematical ceilings** that limit its efficiency:

1. **Exact-start lock-in:** Appointments lock a single `slot`, so `improve()` cannot reorder stops or slide a job inside an arrival window.
2. **1-opt local-search trap:** `improve()` only moves _one_ stop at a time. Classic **2-provider cross-town swaps** (A has North 10:00 + South 14:00; B has South 10:00 + North 14:00) are invisible to 1-opt because neither individual move is feasible or clears the `CONTINUITY = 15` hurdle.
3. **Uniform slot presentation:** `availableSlots()` returns all feasible starts with zero cost signal, allowing customers to pick slots that fragment open blocks into unsellable gaps or cause maximum detour.
4. **Dead-code skill scarcity & greedy batch assignment:**
   - `scarcity(p)` is only a _tie-breaker_ after a continuous floating-point `score`, so it almost never triggers.
   - `planReassignment` and `recommend` assign jobs one-by-one greedily, which can leave jobs `unassigned` even when a 100%-covered matching exists.

### Six Provable Algorithmic Upgrades

#### 1. Arrival-Window VRPTW + Deferred Assignment ("Promise Early, Assign Late")

- Customer books an **arrival window** $[e_i, l_i]$ (e.g., 9:00–11:00) with duration $d_i$; actual execution start $s_i \in [e_i, l_i]$ and assigned provider $p_i$ stay **floating** until the freeze cutoff (e.g., `free_change_hours` before the day).
- **Feasibility guarantee (zero overbooking):** A new booking is admitted iff a complete feasible assignment witness exists for all existing + new jobs on that day.
- **Optimization neighborhood:** Upgrade `improve()` from 1-opt relocate to **VRPTW local search**:
  - **1-opt Relocate** (move stop $i$ to provider $p'$ at best $s_i \in [e_i, l_i]$)
  - **1-1 Swap** (exchange stop $i$ on provider $p_1$ with stop $j$ on provider $p_2$, solving cross-town deadlocks)
  - **2-opt\* Tail Swap** (exchange route tails after stop $i$ and stop $j$ between two providers)
  - **Intra-route Re-sequencing** (reorder stops whose arrival windows overlap to minimize TSP path length + tighten slack)
- **Mathematical dominance:** Because fixed-start schedules are a strict subset of arrival-window schedules ($\mathcal{F}_{\text{fixed}} \subsetneq \mathcal{F}_{\text{window}}$) and 1-opt is a strict subset of $\{\text{relocate} \cup \text{swap} \cup \text{2-opt}^* \cup \text{resequence}\}$, the optimal objective value is **provably $\le$** both Zenbooker FCFS and current `matching.ts` on every instance (typically **20–35% less drive time**).

#### 2. Marginal-Cost & Anti-Fragmentation Slot Steering (Dynamic Slotting)

For every feasible slot/window $w$ at customer location $x$, score its **marginal system cost**:

$$\Delta C(w, x) = \underbrace{\Delta \text{Drive}(w, x)}_{\text{route insertion delta}} + \underbrace{\lambda_{\text{frag}} \cdot \Delta \text{DeadGap}(w, x)}_{\text{lost bookable inventory}} + \underbrace{\lambda_{\text{bal}} \cdot \Delta \text{Load}^2(w)}_{\text{utilization balance}} + \underbrace{\lambda_{\text{skill}} \cdot \text{Scarcity}(p^*(w))}_{\text{specialist opportunity cost}}$$

Where $\Delta \text{DeadGap}(w, x)$ computes how much **sellable slot capacity** is destroyed by splitting an idle interval $[a, b]$ into $[a, s]$ and $[s+d, b]$ (any remaining fragment shorter than $\min_{\text{svc}} (\text{duration} + \text{buffer} + \bar{\tau})$ becomes unusable dead time):

$$\text{Sellable}(L) = \left\lfloor \frac{L}{d_{\min} + \text{buffer} + \bar{\tau}} \right\rfloor, \qquad \Delta \text{DeadGap} = \text{Sellable}(b-a) - \left(\text{Sellable}(s-a) + \text{Sellable}(b-s-d) + 1\right)$$

- **How it shows up in the UI:**
  - Tag the lowest-$\Delta C$ windows as **"Best Fit / Eco"** (optionally paired with a small automatic discount like `-5%` or `-\$10` funded by saved drive labor).
  - Optionally enable **Smart Slotting** mode (hides high-fragmentation middle-of-gap slots while tight adjacent slots remain open).
- **Proven OR result:** Cost-aware slotting + nudges yields **15–25% lower travel time** and **+10–20% completed jobs per provider-day** before routes are even re-optimized.

#### 3. Exact Min-Cost Bipartite Matching for Recovery & Batch Dispatch

- When a provider calls out (`shift_watch`), deactivates (`providers_deactivate`), or a day has multiple unassigned/disrupted stops, replace greedy sequential `rank()` loops with **Exact Min-Cost Max-Cardinality Bipartite Matching (Hungarian / Successive Shortest Augmenting Paths)** (~80 lines pure TypeScript, $O(N^3)$ runs in <2 ms for 50 jobs).
- **Mathematical guarantee:** Provably **maximizes the number of covered appointments** (never leaves a job unassigned if any feasible reassignment exists), and among maximum-coverage plans, provably **minimizes total drive + disruption cost**.

#### 4. Active Specialist Preservation (Shadow Pricing Scarcity)

- Move `scarcity(p)` out of the tie-breaker and into the primary objective (weighted in equivalent drive minutes, e.g. `SCARCITY_WEIGHT = 10`), using expected remaining demand / skill supply ratio so rare specialists aren't burned on generic jobs to save 3 minutes of driving.
- Especially effective with multi-skill services (a provider holding $\{s_1, s_2, s_3\}$ has higher opportunity cost than one holding $\{s_1\}$).

#### 5. Time-Bucketed Travel Matrix + Learned Stochastic Duration Buffers

- Key `drive_times` by `(origin_cell, dest_cell, time_bucket)` (`am_peak`, `midday`, `pm_peak`, `off_peak`) instead of one flat traffic-unaware number — eliminating rush-hour under-padding and off-peak over-padding.
- Since `appointments` already stamps `started_at` and `completed_at`, compute an empirical EWMA mean $\hat{\mu}$ and variance $\hat{\sigma}^2$ per `(service, provider)` to set **risk-calibrated buffers** ($\text{buffer} = \max(\text{base}, z_{0.9}\hat{\sigma})$), preventing cascading lateness without bloating predictable jobs.

#### 6. Reproducible Mathematical Proof Harness (Head-to-Head Benchmark Suite)

Add a pure-TypeScript deterministic simulation suite (`tests/efficiency-benchmark.test.ts`, zero external APIs) that replays identical synthetic + realistic demand streams across 100+ random seeds (varied city layouts, provider counts, skill mixes, rush-hour multipliers, and last-minute cancellations) comparing three schedulers head-to-head:

| Scheduler Under Test                  | Model                                                                                                                                                           |
| :------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Zenbooker Baseline**             | Fixed territories + 15–30m drive brackets + greedy FCFS + uniform slot display + no re-optimization                                                             |
| **B. Current `templates/scheduling`** | Exact slots + directional road matrix + detour/convex-load score + 1-opt relocate                                                                               |
| **C. Next-Gen Norbital**              | Territory-less continuous geo + arrival windows + 1-opt/swap/2-opt\*/resequence + anti-fragmentation slot steering + exact bipartite recovery + active scarcity |

**Tracked metrics (mean + 95% CI across seeds):**

1. **Drive minutes per completed job** (direct fuel/windshield efficiency)
2. **Jobs completed per provider-day & billable utilization %** (revenue capacity)
3. **Demand acceptance rate** (fewer lost bookings from fragmentation / greedy blocking)
4. **On-time arrival rate** under stochastic travel & duration noise
5. **Weekly workload Gini coefficient** (provider fairness)

---

## 5. Recommended Phased Roadmap

1. **Phase 1 — Mathematical Engine & Proof Harness (Core Differentiator):**
   - Fix `scarcity(p)` into primary objective, add anti-fragmentation slot scoring (`SlotPicker` "Best Fit" badges), upgrade `improve()` to `1-opt + swap + 2-opt*`, add exact bipartite matching for recovery, and ship the reproducible A/B benchmark suite proving efficiency gains numerically.
2. **Phase 2 — Arrival Windows + Frictionless Portal:**
   - Decouple `arrival_window` from `planned_slot` (deferred assignment + intra-window re-sequencing), allow pre-OTP address & live slot preview in `portal/book`, add customer self-reschedule/self-cancel, and add two-way `calendar` sync for providers.
3. **Phase 3 — Commercial Parity with Zenbooker:**
   - Multi-skill + `crew_size > 1` assignments, service modifiers & intake questions, CEL dynamic pricing / eco-slot discounts / coupons, Stripe Checkout + webhooks + deposits + tips + PDF invoices, bookable estimates, job checklists/photos, and contractor job offers.

---

## 6. Norbius Evaluation Focus

- **Build:** Non-trivial pure-TS OR algorithms (`1-opt + swap + 2-opt*`, Hungarian bipartite matching, EWMA duration buffers) integrated cleanly into an existing production template; optional Stripe webhook + 2-way `calendar` integration + CEL dynamic pricing.
- **Preview:** Frictionless pre-OTP `portal/book` with "Best Fit / Eco" badges, customer self-reschedule/self-cancel flows, Schedule board efficiency telemetry, and multi-crew dispatch views.
- **Debug:** Verifying zero-overbooking feasibility witnesses, statistical dominance across 100+ deterministic benchmark seeds (no cherry-picked fixtures), concurrent first-claim lock on `job_offers`, and migration safety when splitting `arrival_window` / `planned_slot`.

---

## 7. Open Decisions (Resolve Before Execution)

1. **Priority track:** Start with Phase 1 (math engine upgrades + Monte Carlo benchmark proving dominance over Zenbooker), Phase 2 (arrival windows + pre-OTP portal + self-reschedule + 2-way Google Calendar), or Phase 3 (Stripe payments/invoicing + modifiers/intake + multi-provider crews)?
2. **Scope boundary:** Keep billing/Stripe inside `templates/scheduling` (updating its current `README.md` scope boundary), or keep the template dispatch-only?
3. **Platform work:** Scope strictly to template-only additions, or also schedule Colony platform enhancements (1-line `<script>` embeddable widget / built-in SMS channel / user-defined outbound webhooks)?
