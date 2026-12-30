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
- Automations: `appointments_answer_shift`, `appointments_cancel`, `appointments_rebook`,
  `appointments_recommend`, `booking_requests_convert`, `bookings_book`, `bookings_cancel`,
  `check_drives`, `customers_erase`, `deliver_notices`, `eta_check`, `eta_watch`, `portal_intake`,
  `portal_quote`, `providers_deactivate`, `publish_openings`, `shift_watch`
- Policies: `customer`, `dispatch_automation`, `notice_mail`, `operations`, `operations_automation`,
  `portal_visitor`, `provider`, `provider_shift`
- Custom fields: none
- Integrations: `google_routes` (plus built-in `whatsapp` and `email`)

## Gates

Run `fuselage check` to verify discovery, schema history, SQL/policy EXPLAIN plans, rules, and types; `fuselage verify` for manifest laws and colocated direct-import `src/service/*/+verify.tla.ts` specs; `fuselage build` when changing schema or producing a release artifact. Commit generated SQL files, `snapshot.json`, `migrations.lock.json`, and `physical.json` together.

## Invariants

- Every assigned provider must be active, hold the appointment's normalized skill tag, work that
  weekday and local hours, not be on time off, and satisfy driving + turnaround buffers (enforced
  on both `appointments.create` and `appointments.update`).
- No provider may hold overlapping non-cancelled appointments (enforced natively via `no_overlap`
  and in `appointments` write transforms).
- `src/service/appointment_state/+service.ts` owns appointment `attention`, proposal-hold, ETA, and shift-check
  transitions across Board drags, direct edits, and automations, and enforces at most one shift
  prompt per provider per local day. Pure booking, recovery, dispatch, matching, pool, notices, and
  notice-delivery rules live under `src/service/<domain>/+service.ts` with colocated `+verify.tla.ts`
  specs and thin `src/service/<domain>/io.ts` adapters.
- Retiring an active provider with future scheduled appointments must go through
  `providers_deactivate`; direct `active` to `inactive` edits are refused by policy and model guard.
- `customers_erase` erases personal fields and purges history across `customers`, `bookings`,
  `appointments`, `customer_notices`, `booking_requests`, and `availability_requests`.
- Booking creation, cancellation, recovery, shift confirmation, and live ETA checks execute via
  declared automations and callbacks — never chat prose.

## Read next

- [`+agent.md`](./+agent.md) — workspace assistant brief.
- `README.md` and `docs/` — product overview and architecture.
