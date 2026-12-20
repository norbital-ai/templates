# How Fleet Management works

A dispatcher needs three answers all day: where the vehicles are, which one should take which stop, and whether the goods arrived. They usually live in a GPS vendor's portal, a spreadsheet and a chat group. Here positions, routes, deliveries and vehicle records are one set of data, and whatever needs a person becomes an alert.

## The records

```mermaid
flowchart LR
  drivers --> vehicles
  vehicles --> routes
  drivers --> routes
  routes -->|stops| deliveries
  vehicles --> vehicle_logs
  vehicles --> fleet_alerts
  routes --> fleet_alerts
  deliveries --> fleet_alerts
  geofences --> fleet_alerts
```

| Model          | What one row is                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vehicles`     | A vehicle, its papers and service dates, and its latest GPS fix. There is no table of pings                                                          |
| `drivers`      | A driver and their licence. The scorecard is calculated when it is shown                                                                             |
| `routes`       | One run: planned and dispatched, or an `unscheduled_trip` opened when a vehicle drives off without one. It keeps the driven track, at most 60 points |
| `deliveries`   | One stop. Without a `route_id` it waits in the unrouted queue                                                                                        |
| `vehicle_logs` | An inspection, maintenance job, fuel receipt or incident                                                                                             |
| `geofences`    | A circle or polygon, with optional speed and idling limits                                                                                           |
| `fleet_alerts` | Something a person must look at. Speeding and idling that go on count on the open alert                                                              |

Four custom fields hold structured values: `route_waypoints`, `route_track`, `geofence_boundary` and `vehicle_log_details` (one shape per kind of log).

## What each status means

| Record         | Status path                                                                        | Locked once closed, except for                          |
| -------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `routes`       | planned → dispatched → en route → arrived → completed; cancelled before it arrives | `cargo_notes`                                           |
| `deliveries`   | pending → en route → arrived → delivered, partial or failed                        | `notes` and `pod_verification_status`, once `delivered` |
| `vehicle_logs` | open → in progress → completed, or waived                                          | `notes` and `attachments`, once `completed`             |
| `fleet_alerts` | open ↔ acknowledged → resolved                                                     | `resolution_notes`                                      |

- **A route carries its stops and its vehicle.** Dispatching it sends its stops `en_route`. Cancelling it returns the stops not yet made to the queue. A route with stops on the road cannot be deleted.
- **Dispatch is gated.** Moving a planned route to `dispatched` or `en_route` checks the vehicle's state and papers, and the driver's status, licence date and class.
- **A failed stop goes back to `pending`,** without a route and without what the last attempt recorded. Its history keeps that.

## Planning

`plan_routes` takes the queue (up to 300 stops) and the free vehicles (up to 100) that have a qualified driver and a position, or a depot to leave from. `src/lib/planner.ts` starts each run with far-apart stops, adds every other stop where it costs least, and then moves stops between runs while that shortens the longest run and the total driving. A run has at most 100 stops.

Travel time is straight-line distance × 1.22 at 42 km/h, plus 10 minutes a stop. With Google Routes connected, the chosen routes are timed again in traffic. The result is draft routes, written in one act. **Re-plan drafts** takes the drafts' stops back and plans them again with the queue. Stops that do not fit stay in the queue.

## From a GPS fix to an alert

1. `vehicles.transponder` polls the gateway every 5 minutes, and at once when its signed webhook arrives. `vehicles.gps_csv` reads a sheet. A fix that changes nothing worth keeping is not written.
2. **The vehicle's write** refuses to go back in time, works out its status (moving, idle, stopped), and finds which active geofences it is in.
3. **After the write,** the route's track, distance, arrival time and waypoints are updated. A vehicle moving at over 10 km/h, 1.5 km from its last fix and with no open route, gets an `unscheduled_trip`, which closes when the ignition goes off.
4. **Alerts** are raised for speed over the tightest limit that applies, entering or leaving a zone, idling past the limit (20 minutes by default), and a fuel drop of 12 % or more while parked.

`check_fleet_health` watches what no fix reports: a vehicle driving or idling that has been silent for 30 minutes, vehicle papers and licences 30 days before they expire, and services 14 days or 500 km ahead. Time triggers start it, so nothing scans on a schedule. `refresh_route_eta` works out arrivals on request and raises an alert for a route 15 minutes late or more.

## Proof of delivery

When a stop is delivered or partly delivered, its proof is judged in this order, and the first that fails names the result: a photo already used on another delivery, more than 300 m from the address, a different quantity, no signature or name. Otherwise it is `verified`. Without a position of its own, a proof takes the vehicle's. Anything but `verified` raises an alert.

**Public tracking.** A visitor holds only `fleet_tracking`, which can read nothing and may call only `track_delivery`. That call looks up one token and answers the status, arrival, plate and proof, or nothing. Each address may ask 120 times an hour.

## Messages from drivers

`process_fleet_message` reads each inbound message on the workspace's WhatsApp and email connections once. System 2 reads the text and its pictures and PDFs, and files a proof on an open delivery or a log on a vehicle. Chatter is ignored. A message that names no known delivery or vehicle raises a `delivery_exception`. Messages the AI could not read share one `message_intake` alert.

Logs act on the vehicle. A critical defect or a started repair puts it in `maintenance`. A finished repair sets the next service, and returns the vehicle to service when nothing else holds it. Fuel receipts are checked against the tank size and the vehicle's position, and incidents are given to whoever was driving.

## Who may do what

The starting teams are in [`seed/public/sys_team.json`](../seed/public/sys_team.json). An administrator edits them in **Settings → Organization → Teams**.

| Policy                | Viewers | Dispatchers | Administrators | Allows                                                                                                                |
| --------------------- | :-----: | :---------: | :------------: | --------------------------------------------------------------------------------------------------------------------- |
| `fleet_read`          |    ✓    |      ✓      |       ✓        | Open both staff apps and read every record                                                                            |
| `fleet_operations`    |         |      ✓      |       ✓        | Write vehicles, routes, deliveries, logs and alerts; plan, refresh arrivals, check fleet health and sync transponders |
| `fleet_configuration` |         |             |       ✓        | Write drivers, geofences and connections                                                                              |

`fleet_automation` is the system's own, for the syncs and automations. `delivery_tracking` is what `track_delivery` reads with. `fleet_tracking` is the public visitor's.

## Where the code is

| Path                                                     | What is there                                                                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/app/operations/`                                    | The **Dispatch Board**: `live-panel.svelte`, `plan-panel.svelte`, and `bulk-stops.ts` (reading a pasted list)        |
| `src/app/configuration/`                                 | **Vehicles**, **Drivers**, **Geofences** and **Fleet Logs**                                                          |
| `src/app/tracking/`                                      | The public **Track Delivery** page                                                                                   |
| `src/data/model/vehicles/`                               | The snapshot rules, the two position syncs and `vehicle_logs/`                                                       |
| `src/data/model/routes/`                                 | Dispatch rules, and `deliveries/` with its sheet import and PDF receipt (`pod-pdf.ts`)                               |
| `src/data/model/drivers/`, `geofences/`, `fleet_alerts/` | The other three models                                                                                               |
| `src/automation/`                                        | `plan_routes`, `refresh_route_eta`, `check_fleet_health`, `process_fleet_message`, `track_delivery`                  |
| `src/integration/`                                       | `gps_transponder` and `google_routes`. WhatsApp and email are Norbital's own connections                             |
| `src/lib/geo.ts`                                         | Distance, zones, track simplification, licence classes and gateway formats                                           |
| `src/lib/planner.ts`, `analytics.ts`                     | Route planning; driver scores and running costs                                                                      |
| `tests/`                                                 | Telemetry and routes, planning and imports, zones, arrivals, unscheduled trips, messages and health, public tracking |
