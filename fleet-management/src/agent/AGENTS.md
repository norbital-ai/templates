# Fleet Management source

[`docs/architecture.md`](../../docs/architecture.md) documents records, workflows, and permissions.

## Invariants

- `fuselage check` must pass with 0 errors and 0 notes.
- Keep `deliveries` as the sole stop source for routes. Never reintroduce duplicate waypoint arrays on `routes`.
- Never add a raw GPS ping table. Fixes fold into the vehicle snapshot and a compressed route track of at most 60 points, rejecting stale timestamps and never overwriting `maintenance`.
- Store `Id<'geofences'>` in `vehicles.active_geofences` and prune deactivated or deleted zones from vehicles.
- Keep `gps_transponder`'s `check` probe and stationary write suppression intact so quiet gateways do not wake the database.
- Compute `planned_distance_km`, `service_due`, `pod_distance_m`, `pod_photo_sha256`, per-stop `eta_minutes`, `arrived_at`, and `pod_verification_status` server-side.
- Keep `vehicle_logs` effects convergent across `create`, `update`, `waive`, and `delete`: merge same-vehicle patches commutatively, recompute grounding from remaining blockers, and derive `km_per_liter` across ordered fuel logs.
- Keep `process_fleet_message` unbatched, in `mode: 'single'`, with readable attachment filtering, trivial chatter pre-filtering, and MIME-filtered POD photo appending.
- Keep public visitors isolated to `fleet_tracking` (`track_delivery` call only, no table reads).
