# Fleet Management

![Fleet Management application](docs/screenshots/application.webp)

Fleet Management is a workspace for teams that run their own delivery vehicles. One Dispatch Board shows where every vehicle is, plans the day's routes, follows each delivery to its signature, and surfaces every operational alert. Fleet Logs sit in the same operations app for daily inspections, maintenance, fuel, and incidents. Customers follow their own delivery on a public tracking page.

[![Watch the Fleet Management demo](https://img.youtube.com/vi/JZaYLsmDZBg/maxresdefault.jpg)](https://www.youtube.com/watch?v=JZaYLsmDZBg)

## What it does

### Plan routes automatically

Add stops by clicking the map, pasting a list of addresses, or importing a sheet. Plan routes distributes waiting stops across every free vehicle with a qualified driver, keeping routes short and balanced. Dispatchers review the drafts and dispatch them without ordering stops by hand.

Dispatch refuses a vehicle in maintenance or with expired insurance, road tax, or inspection, and refuses a driver who is inactive, has an expired licence, or lacks the required licence class.

### Follow the fleet live

Vehicle positions arrive from a GPS gateway and update the live map, route tracks, stop arrivals, and per-stop arrival times. Alerts are raised for overspeeding, entering or leaving a geofence, excessive idling, a parked fuel drop, a silent transponder, a delayed route, and documents or services falling due.

### Prove each delivery

Every proof of delivery is checked when filed. The workspace computes SHA-256 fingerprints from uploaded POD photos to detect reused photos, checks whether capture occurred within 300 metres of the drop-off point, checks delivered quantity against ordered quantity, and checks recipient name and signature. Any exception raises an alert. Receipts print as localized PDFs. A customer opens their tracking link to see their stop's status, per-stop ETA, and proof without seeing anything else in the fleet.

### Keep vehicle records with no extra app

Drivers send a photo or message by WhatsApp or email for a signed delivery order, pre-trip inspection, fuel receipt, workshop invoice, or traffic summons. The workspace filters out trivial chatter and unsupported attachments, then files each record on the matching delivery or vehicle. A message from a number or address that is no driver's, or a signed delivery order from a driver who is not on that route, is not filed: it raises an alert for a dispatcher to read. A critical defect or started repair grounds the vehicle in maintenance, and completing, waiving, or deleting the last blocking record returns the vehicle to available.

## The apps

| App               | Page           | Purpose                                                                                             |
| ----------------- | -------------- | --------------------------------------------------------------------------------------------------- |
| Fleet Operations  | Dispatch Board | Live map with active routes, deliveries, and alerts. Plan mode queues stops and builds draft routes |
|                   | Fleet Logs     | Daily DVIR inspections, maintenance work orders, fuel receipts, and traffic incidents               |
| Configuration     | Vehicles       | Vehicle register, compliance dates, service schedule, TCO summary, live position, and history       |
|                   | Drivers        | Driver profiles, licence classes, expiry tracking, and safety scorecards                            |
|                   | Geofences      | Circle and polygon zones on the map with zone speed limits and maximum idle thresholds              |
| Delivery Tracking | Track Delivery | Public page showing one delivery to whoever holds its tracking token                                |

## Who can do what

- Fleet Administrators can do everything a dispatcher can, and manage drivers and geofences.
- A workspace administrator sets up the workspace's connections.
- Fleet Dispatchers operate the Dispatch Board, Fleet Logs, vehicles, routes, deliveries, and alerts. They can read drivers and geofences, not edit them.
- Fleet Viewers can read all staff records and change nothing.
- Customers can look up one delivery by its tracking token and read nothing else.

## Good to know

- Connect a Traccar server or another GPS gateway under Settings -> Connections -> Integrations, or import positions from a sheet. Trackers and their data plans remain yours.
- Google Routes is optional. Without it, travel times and multi-stop ETAs use distance and speed estimates. With it, route planning and live ETAs use traffic data.
- Each vehicle keeps its latest position snapshot, and each route keeps a simplified track of at most 60 points. Raw GPS pings are never stored.
- Drivers use WhatsApp, email, and their own navigation. Invoicing, payroll, and fuel-card billing stay in external systems.

## Read more

- [Technical documentation](docs/README.md) for install, check, test, and build steps.
- [How it works](docs/architecture.md) for records, invariants, workflows, and code layout.
