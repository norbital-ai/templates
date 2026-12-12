# Service Scheduling source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

Coding-agent map for this workspace. Norbius loads [`+agent.md`](./+agent.md); this file documents
where source lives and which invariants edits must preserve.

## Model ownership

`src/data/model/` mirrors ownership (`owned: true`). Owned child models live inside their owner's
folder; the leaf folder names the model.

```text
availability_requests/
booking_requests/
bookings/
  appointments/
  booking_providers/
customers/
  customer_notices/
drive_times/
providers/
  provider_time_off/
scheduling_settings/
services/
  openings/
```

## Surfaces

- Apps: `scheduling` (`schedule`, `bookings`, `customers`), `configuration` (`services`, `providers`, `settings`), `provider` (`today`), `portal` (`book`, `appointments`)
- Kiosks: none
- Automations: `appointments_accept_proposal`, `appointments_cancel`, `appointments_confirm_shift`,
  `appointments_decline_shift`, `appointments_mark_shift_confirmed`, `appointments_rebook`,
  `appointments_recommend`, `appointments_report_unavailable`, `booking_requests_convert`,
  `bookings_book`, `bookings_cancel`, `check_drives`, `deliver_notices`, `eta_check`, `eta_watch`,
  `portal_intake`, `portal_quote`, `providers_deactivate`, `publish_openings`, `shift_watch`
- Policies: `customer`, `dispatch_automation`, `notice_mail`, `operations`, `portal_visitor`,
  `provider`, `provider_shift`
- Custom fields: none
- Integrations: `google_routes` (plus built-in `whatsapp` and `email`)

## Gates

Run `fuselage check` to verify discovery, schema history, rules, and types; `fuselage test` for the
workspace test suite; `fuselage build` when changing schema or producing a release artifact. Commit
generated SQL files, `snapshot.json`, `migrations.lock.json`, and `physical.json` together.

## Invariants

- Every assigned provider must be active, hold the appointment's normalized skill tag, work that
  weekday and local hours, not be on time off, and satisfy driving + turnaround buffers (enforced
  on both `appointments.create` and `appointments.update`).
- No provider may hold overlapping non-cancelled appointments (enforced natively via `no_overlap`
  and in `appointments` write transforms).
- Booking creation, cancellation, recovery, shift confirmation, and live ETA checks execute via
  declared automations and callbacks — never chat prose.

## Read next

- [`+agent.md`](./+agent.md) — workspace assistant brief.
- `README.md` and `docs/` — product overview, architecture, and source reference.
