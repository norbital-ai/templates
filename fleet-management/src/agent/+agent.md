# Fleet Management

This workspace helps dispatchers and fleet administrators plan routes, follow live deliveries, triage Fleet Logs, and maintain vehicles, drivers, and geofences.

## Key workspace rules

- **Routes are planned, not hand-ordered.** Waiting stops are `deliveries` without a `route_id`, added on the Dispatch Board, pasted as a list, or imported from CSV/XLSX. `plan_routes` groups them into balanced `planned` drafts across free vehicles with compliant drivers. Dispatchers review drafts and dispatch them. A vehicle with an active or draft route does not receive a second one.
- **`deliveries` is the sole stop list.** Each stop keeps its own `stop_sequence`, `eta_minutes`, `arrived_at`, and POD verification state. Dispatching a route moves its pending stops to `en_route` with per-stop ETAs. Cancelling a route returns unmade stops to the queue and clears their route link and ETA. Cancel routes instead of deleting them while stops are under way.
- **Dispatch is compliance-gated.** Moving a route to `dispatched` or `en_route` fails if the vehicle is in `maintenance` or has expired insurance, road tax, or inspection, or if the driver is inactive, has an expired licence, or lacks the vehicle's `required_license_class`.
- **Proof of delivery is checked automatically.** Uploaded POD photos are fingerprinted with SHA-256 server-side to catch reused photos. Verification checks duplicate photo, GPS distance (>300 m is `off_site`), quantity match, and recipient signature in that order. To retry a failed stop, move it back to `pending` with no route.
- **Public tracking exposes one stop only.** Customers look up their tracking token on Track Delivery to see their stop's status, per-stop ETA, vehicle plate, and POD proof.
- **GPS positions fold into snapshots and tracks.** Each vehicle holds its latest snapshot and `active_geofences` zone IDs, and each route holds a simplified track of at most 60 points.
- **Fleet Logs (`vehicle_logs`) live under Fleet Operations.** Critical DVIR defects and `in_progress` maintenance ground the vehicle in `maintenance`. Completing, waiving, or deleting the last open blocker returns the vehicle to `available`. Completing maintenance advances the next service target, and fuel logs maintain rolling `km_per_liter`.
- **Drivers report by WhatsApp or email.** `process_fleet_message` skips trivial chatter, files PODs, defects, receipts, maintenance invoices, and summons, and opens an alert instead of filing when the sender is no known driver, a POD's delivery is not on the sender's route, or a reference or vehicle cannot be matched.
- **Alerts land in `fleet_alerts`.** Acknowledge, act, and resolve them there.
