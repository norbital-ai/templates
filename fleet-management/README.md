# Fleet Management

![Fleet Management application](docs/screenshots/application.webp)

Fleet Management is an end-to-end operational workspace for real-time GPS vehicle tracking, algorithmic multi-driver route planning, multi-stop delivery Proof of Delivery (POD), circle and polygon geofence governance, unified fleet logs (DVIR inspections, maintenance, fuel, and incidents), public customer tracking, and exception management. It brings live vehicle locations, route trajectories, stop planning, POD verification, and alerts onto a single **Dispatch Board** while keeping fleet registers, geofences, and vehicle logs in a separate **Configuration** app.

Built to replace scattered GPS vendor portals, manual routing spreadsheets, WhatsApp photo threads, and disconnected maintenance or compliance trackers, the workspace gives dispatch teams one live operational picture, gives customers self-service delivery tracking, and gives fleet administrators strict control over compliance rules, connectivity, and audit history.

[![Watch the Fleet Management demo](https://img.youtube.com/vi/JZaYLsmDZBg/maxresdefault.jpg)](https://www.youtube.com/watch?v=JZaYLsmDZBg)

## Expected Business Impact

- **One Dispatch Board, live and planning:** **Live** follows the routes on the road, the deliveries and the alerts beside the map; **Plan** turns a click on the map, a pasted list or a CSV/XLSX file into stops, and the stops into routes.
- **Routes planned for you, within compliance:** Plan the unrouted stops across every free vehicle with a qualified driver, either the **shortest, balanced** routes or the stops **in their own order**, review the drafts and dispatch them. Dispatch refuses vehicles in maintenance or with expired insurance, road tax, or inspection, and drivers who are inactive, have expired licenses, or lack the required license class.
- **GPS-verified POD & customer self-service tracking:** File signed PODs on the delivery or automatically from WhatsApp/Email, validate GPS distance (300 m radius), quantities, and duplicate photo SHA-256 hashes, export A4 PDF POD receipts, and let consignees check live ETA and delivery status on the public **Delivery Tracking** portal by token without exposing internal fleet records.
- **Zero-bloat telemetry & proactive safety/compliance governance:** Fold live Traccar and generic GPS gateway fixes directly onto vehicle snapshots and Ramer-Douglas-Peucker compressed trip tracks (no raw ping table bloat). Automatically detect overspeeding, circle/polygon geofence breaches, excessive idling, parked fuel drops, stale transponders (>30 min), expiring compliance documents, and overdue preventive service.
- **Unified TCO logs & zero-app field intake:** Record pre-trip DVIR inspections (critical defects automatically ground vehicles), maintenance work orders (completion advances next service targets), fuel receipts (auto `km/L` and tank overfill/GPS checks), and traffic incidents (auto-attributed to the active route's driver), fed both from the UI and automatically from inbound WhatsApp and Email messages.

## Roles & Access

Three workspace teams plus an anonymous public tracking audience separate daily dispatch operations from system configuration, read-only oversight, and external customer lookups:

| Role / Audience            | Workspace Access                             | Key Responsibilities & Boundaries                                                                                                                                                                                        |
| -------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Fleet Administrators**   | Fleet Operations + Configuration             | Full operational and administrative authority. Connect GPS gateways, Google Routes, and WhatsApp/Email; maintain drivers and circle/polygon geofences; everything a dispatcher does.                                     |
| **Fleet Dispatchers**      | Fleet Operations + Configuration             | Run the Dispatch Board: add or import stops, plan and dispatch routes, file PODs, refresh ETAs, check fleet health, sync transponders, and resolve alerts. Maintain vehicles and fleet logs; read drivers and geofences. |
| **Fleet Viewers**          | Fleet Operations + Configuration (Read-Only) | Follow the live map, routes, deliveries, and alerts, and read the vehicle, driver, geofence, and log registers, without changing or starting anything.                                                                   |
| **Public Tracking Portal** | Delivery Tracking (Token Lookup)             | Anyone holding a delivery's tracking token sees that delivery's status, ETA, carrier plate, and proof of delivery. The page asks one question of the server (`track_delivery`) and can read or list nothing itself.      |

Key governance safeguards apply across all roles:

- **Isolated configuration:** Only `fleet_configuration` changes **Drivers** and **Geofences**; telematics gateway, Google Routes, and WhatsApp/Email credentials live in **Settings → Integrations → Connections**.
- **Nothing gets lost:** A route takes its stops out with it. Called off, it returns the ones not yet made to the unrouted queue, and it cannot be deleted from under stops that are on the road.
- **Compliance-gated dispatch & terminal locks:** Completed or cancelled routes lock core fields (except `cargo_notes`), delivered PODs lock core evidence (except `notes` and `pod_verification_status`), completed logs lock core entries (except `notes` and `attachments`), and resolved alerts stamp `resolved_at` and lock classification details (except `resolution_notes`).

## Apps & Functionality

The workspace is organized into three purpose-built apps — **Fleet Operations** for live dispatch and route planning, **Configuration** for fleet master data and logs, and **Delivery Tracking** for public consignee lookups — supported by a built-in **Fleet Operations Assistant**.

### Fleet Operations

| Page / Module      | Functionality                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dispatch Board** | The live fleet map beside one panel; selecting a route, stop, or alert in either focuses both. **Live**: **Routes** on the road with their stops and progress, **Deliveries** (search any delivery, open ones first), and **Alerts** to acknowledge, resolve, or report, with a failed stop sent back to the queue in one action. **Plan**: **Stops**, the unrouted queue (click the map, paste a list, or import CSV/XLSX); **Plan** turns them into **Draft Routes** to review and dispatch. The planning is the algorithm's: nobody orders stops or assigns vehicles by hand. |

### Configuration

| Page / Module  | Functionality                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vehicles**   | Central register of fleet assets (`van`, `lorry`, `tipper`, `crane_truck`, `trailer`, `pickup`, `tanker`, `car`) showing plate, transponder ID, status, assigned driver, speed, odometer, next service km, fuel %, and last ping. Opening a vehicle reveals a 5-tab **Vehicle Hub** (**Record** with compliance/service dates & live SQL-aggregated TCO summary, **Live Position** map with active destination overlay, **Fleet Logs**, **Routes**, and **Alerts**). |
| **Drivers**    | Master directory of commercial drivers (`employee_code`, license number/class `class_3`–`class_5`, `hazmat`, `crane`, license expiry, phone/email, status) with a live SQL-aggregated **Driver Scorecard** (safety score out of 100, completed routes, total distance, overspeed count, incidents, and average `km/L`).                                                                                                                                              |
| **Geofences**  | Split-screen register and interactive map with linked row ↔ map focus for defining **circle** and **polygon** GPS zones (`depot`, `job_site`, `customer`, `corridor`, `restricted`), zone speed-limit overrides, max idle thresholds (`max_idle_minutes`), and enter/exit alert toggles.                                                                                                                                                                             |
| **Fleet Logs** | Unified polymorphic operational ledger (`vehicle_logs`) filterable by **Inspection** (pre-trip DVIR), **Maintenance** (work orders), **Fuel** (receipts & `km/L`), and **Incident** (traffic summons, accidents, breakdowns, cargo damage) with unified TCO cost tracking and attachments.                                                                                                                                                                           |

### Delivery Tracking (Public Portal)

| Page / Module      | Functionality                                                                                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Track Delivery** | Public consignee page (a `?token=` link or manual entry) that asks `track_delivery` about one token. Shows delivery status, live ETA, address, cargo summary, delivered/ordered quantities, carrier plate, and POD details. |

External workspace connections (**GPS Transponder Gateway**, optional **Google Routes**, **Driver & Dispatch WhatsApp**, and **Fleet Operations Email**) are configured in **Settings → Integrations → Connections**.

## Automations & Connections

- **Route Planner (`plan_routes`):** Plans the unrouted stops across free vehicles with qualified drivers, at most one draft route each: it groups stops by place and weighs the longest run against all the driving. Takes up to 300 stops and 100 vehicles at a time, 100 stops a route, and leaves the rest queued. Re-planning takes the drafts' stops back and plans them again. Routes are chosen by road distance at 42 km/h; where Google Routes is connected, each chosen route is then timed in traffic, in one request per 26 stops.
- **GPS Transponder Gateway & Bulk GPS Import (`vehicles.transponder`, `vehicles.gps_csv`):** Connects to Traccar (`/api/positions` and `{ position, device }` webhooks, auto-converting knots and `totalDistance`) or generic telematics gateways via HMAC-SHA256 verified webhooks and 5-minute scheduled polling (with stationary-write suppression and idle-friendly DB-free polling), plus bulk CSV/XLSX upload. Updates live snapshots directly on `vehicles`, appends Ramer-Douglas-Peucker compressed trails onto active `routes.track` (or opens an `unscheduled_trip`), and maintains deduplicated `fleet_alerts`.
- **Bulk Stop Import (`deliveries.stops_csv`):** CSV/XLSX import with a downloadable template that checks coordinates and quantities, skips a stop whose DO is already waiting or on the road, and adds the rest to the unrouted queue.
- **Live Route ETA Refresh (`refresh_route_eta`):** On-demand RPC recalculating live ETAs for all `dispatched` and `en_route` routes via Google Routes (8 concurrent lookups) or GPS-speed fallback, opening deduplicated `route_delay` alerts when projected arrival slips 15+ minutes (`>= 45 min` = `critical`, else `warning`).
- **Declarative Fleet Health & Compliance Monitoring (`check_fleet_health`):** Zero-polling PostgreSQL time triggers on `vehicles.last_ping_at` (+30 min, `5min` grain), `next_service_date` (`-14d`, `+1d`), `insurance_expiry` / `road_tax_expiry` / `inspection_expiry` (`-30d`, `+1d`), and `drivers.license_expiry` (`-30d`, `+1d`), plus an instant write trigger (`enters: true`) the moment a vehicle enters stored `service_due` (within 500 km of `next_service_km`). Marks stale vehicles offline, opens deduplicated alerts, and notifies `fleet_operations` holders.
- **Zero-App WhatsApp & Email Intake (`process_fleet_message`):** Triggered on inbound `sys_message` creation across active `whatsapp` and `email` connections. Classifies messages and image/PDF attachments via AI into POD updates or `vehicle_logs` (`inspection`, `maintenance`, `fuel`, `incident`), ignores casual chatter, and raises warning alerts on the Dispatch Board: a `delivery_exception` for each message that matches no open delivery or vehicle, and one `message_intake` for all the messages the AI could not read, until it is resolved.

## Scope & Boundaries

**Included out of the box:**

- Dispatch Board with live routes, deliveries, and alerts, and stop planning (map, pasted list, CSV/XLSX import, and shortest or fixed-order route planning).
- Real-time GPS snapshot tracking (Traccar and generic gateways), Ramer-Douglas-Peucker compressed trip tracks, automatic unscheduled-trip capture, and CSV/XLSX telemetry import.
- Circle and polygon geofences, zone speed-limit and max-idle overrides, live ETA refresh (with optional Google Routes traffic), and deduplicated alerting across 12 exception types.
- Multi-stop delivery orders, GPS/hash-verified POD, A4 PDF POD receipts, public token-based customer tracking portal, and compliance-gated dispatch.
- Unified vehicle logs (pre-trip DVIR, maintenance work orders, fuel efficiency & anomaly checks, traffic incidents), vehicle TCO summaries, driver safety scorecards, and automated WhatsApp/Email intake.
- Role-based access control, bilingual English and Simplified Chinese interface, and isolated administrative configuration.

**Outside the workspace boundary:**

- **GPS hardware, cellular SIMs, and telematics hosting:** Physical in-vehicle transponders, cellular data plans, and upstream telematics servers (e.g. Traccar) are procured and operated outside this workspace.
- **In-cab turn-by-turn navigation and native driver mobile apps:** Dispatchers plan and monitor centrally while drivers file PODs, inspections, and receipts over standard WhatsApp/Email and use separate in-cab navigation tools.
- **Financial general ledger, payroll, and fuel-card billing:** The workspace tracks log costs, vehicle TCO, and driver efficiency, while invoicing, driver payroll, fuel-card settlement, and statutory accounting belong in dedicated finance or HR systems.
- **Statutory transport authority filings:** Recorded telemetry, DVIR logs, and compliance expiries support internal governance; regulatory filings remain the fleet operator's responsibility.

## Documentation

- [Technical Documentation & Developer Quickstart](docs/README.md) — Local setup, validation commands, migration workflow, and documentation map.
- [Architecture & Inner Mechanisms](docs/architecture.md) — Detailed system topology, 7-model ER diagram, state machines, snapshot telemetry & compressed track pipeline, route planner algorithms, POD verification, automations, and RBAC matrix.
- [Source Reference](docs/source-reference.md) — Exact file-by-file inventory of models, syncs, integrations, apps, automations, custom fields, shared libraries, and policies.

## Run route checks

The test workspace owns its dispatch and driver roles. Route planning, last-known telemetry and public tracking can be checked without installing another workspace or loading public team records.
