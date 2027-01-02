# Service Scheduling source

## Invariants

- Every assigned provider must be active, hold the appointment's normalized skill tag, work that
  weekday and local hours, not be on time off, and satisfy driving + turnaround buffers (enforced
  on both `appointments.create` and `appointments.update`).
- No provider may hold overlapping non-cancelled appointments (enforced natively via `no_overlap`
  and in `appointments` write transforms).
- `src/service/appointment_state/+service.ts` owns appointment `attention`, proposal-hold, ETA, and shift-check
  transitions across Board drags, direct edits, and automations, and enforces at most one shift
  prompt per provider per local day.
- Retiring an active provider with future scheduled appointments must go through
  `providers_deactivate`; direct `active` to `inactive` edits are refused by policy and model guard.
- `customers_erase` erases personal fields and purges history across `customers`, `bookings`,
  `appointments`, `customer_notices`, `booking_requests`, and `availability_requests`.
- Booking creation, cancellation, recovery, shift confirmation, and live ETA checks execute via
  declared automations and callbacks — never chat prose.
