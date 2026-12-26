# Service Scheduling — Architecture

How a booking becomes an appointment with a provider who can reach it, and how the day is kept on track. Paths are
relative to the template root; section 8 maps the files.

## 1. The problem and the shape

A field-service team has to know three things before it promises a time: who has the skill, who is working, and who can
drive there between two other jobs. This workspace answers all three with one set of rules, used by the desk, the customer
portal and every background job.

```mermaid
flowchart LR
  customer[Customer portal] -->|quote, then request| booking
  desk[Operations desk] --> booking[Booking]
  booking --> appointment[Appointments]
  rules[Matching rules<br/>src/lib/matching.ts] --- booking
  appointment --> day[Provider's My Day]
  day -->|GPS, start, complete| appointment
  watch[Background checks] -->|drives, shifts, arrivals| appointment
  appointment --> notices[Customer notices<br/>WhatsApp and email]
```

- **Four apps.** `scheduling` and `configuration` for operations, `provider` (**My Day**) for field staff, `portal` for
  customers. The portal is public and can be embedded in a website.
- **The rules are pure functions** in `src/lib/matching.ts`. Pages use them to preview open times; every write checks them
  again against stored records, so a stale preview cannot double-book.
- **Connections.** WhatsApp and email carry notices. Google Routes (`google_routes`) supplies driving times and is
  optional: without it, distances are estimated.

## 2. Records

```mermaid
erDiagram
  customers ||--o{ bookings : places
  services ||--o{ bookings : "is booked as"
  bookings ||--|{ appointments : owns
  bookings ||--o{ booking_providers : "prefers, in order"
  providers ||--o{ booking_providers : "is preferred in"
  providers |o--o{ appointments : holds
  providers ||--o{ provider_time_off : owns
  services ||--o{ openings : "publishes, per day"
  customers ||--o{ customer_notices : owns
  appointments |o--o{ customer_notices : "is about"
  availability_requests |o--o{ booking_requests : "quotes the start of"
  booking_requests |o--o| bookings : becomes
```

Two records stand alone: `scheduling_settings`, the single row of rules, and `drive_times`, cached driving minutes between
squares of about 1 km.

| Record             | States                                                                   |
| ------------------ | ------------------------------------------------------------------------ |
| `bookings`         | `active` → `cancelled`                                                   |
| `appointments`     | `scheduled` → `in_progress` → `completed`, or `scheduled` → `cancelled`  |
| `booking_requests` | `received` → `booked` or `follow_up`; `follow_up` → `booked` or `closed` |
| `providers`        | `active` ↔ `inactive`                                                    |

Starting and completing an appointment stamps its time. A completed or cancelled appointment is locked, except for the
customer's rating; one under way accepts only its completion, notes and alert.

An appointment also carries two signals for the desk:

- `shift_check`: whether its provider has confirmed the day (`not_due`, `asked`, `confirmed`, `no_response`, `declined`).
- `attention`: why someone should look (`none`, `unassigned`, `eta_risk`, `provider_inactive`, `awaiting_approval`).

A change of provider or local day runs through the pure transition kernel in `src/lib/appointment-state.ts`, keeping
`attention`, proposal holds, arrival estimates, and shift checks coherent across Board drags, direct edits, and
automations. Adding an appointment to a day the provider has already confirmed inherits `shift_check: 'confirmed'`.

## 3. Who can take an appointment

Every write that names a provider or moves a slot runs `verifyAssignments` in
`src/data/model/bookings/appointments/+model.ts`. It refuses unless the provider:

1. is active;
2. has the service's skill (compared in lower case, spaces as underscores);
3. works that weekday;
4. works those hours;
5. is not on time off that day;
6. can finish the previous job, drive, and settle in before the next one: driving time plus the turnaround buffer.

The database also refuses two overlapping appointments for one provider.

**Driving time** comes from `drive_times`, else from the straight-line distance at 25 km/h, else 30 minutes when a place has
no coordinates.

**Ranking.** Among providers who pass, `rank` prefers the least added driving and the least added weekly load. A recurring
booking gets a small bonus (worth 15 minutes of driving) for keeping its provider. Ties go to the provider whose other
skills are least scarce, which keeps specialists free.

**Open times** are the regular start interval plus the exact edges around existing jobs. A recurring booking (weekly,
fortnightly or monthly) is planned eight visits ahead. It is offered only when every visit has a provider, and is booked
whole or not at all.

## 4. Booking on the portal

1. **Browse.** A visitor sees active services and published open times. `publish_openings` writes these without naming a
   provider, and refreshes them when services, providers, time off, appointments or rules change.
2. **Verify.** The customer confirms a mobile number with a code. From then on they see only records under that number.
3. **Quote.** `portal_quote` finds the address, looks up driving times and answers the open starts. The quote is stored and
   lasts 15 minutes.
4. **Request.** A `booking_requests` row is accepted only for a start its quote offered.
5. **Intake.** `portal_intake` finds or creates the customer and books. If the time has gone, the request moves to
   `follow_up`, the customer is told, and operations are notified.

The desk settles a follow-up from **Bookings → Portal requests**: book the requested time, book another time, or dismiss.

## 5. Keeping the day on track

| Automation     | Wakes when                                                             | Does                                                                                                                                                                                                                                                         |
| -------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `check_drives` | Routes, rules or the Google Routes account change, or a route moves on | Fetches missing driving times, at most 25 origins a run, while keeping same-day finished stops when measuring mid-day legs. If a stop cannot be reached, reassigns it. Otherwise moves flexible future appointments to shorten driving and even out the week |
| `shift_watch`  | An appointment or the rules change, or an ask or reply falls due       | Prompts each provider at most once per local day before their first job and silently confirms later same-day additions. A decline, or no reply in time, records a day off and proposes a replacement for each job                                            |
| `eta_watch`    | An appointment, the rules or a provider's position changes             | Schedules an `eta_check` for each appointment entering its lead window                                                                                                                                                                                       |
| `eta_check`    | Scheduled by `eta_watch`, and when a position goes stale               | Estimates arrival from the provider's position; a position older than 15 minutes counts as unknown. Flags `eta_risk` and tells operations when the arrival is late or unknown                                                                                |

**What is never moved automatically:** appointments inside the free-change window, those with a preferred provider, and any
already flagged for attention. They move only when they have become unreachable.

**Position sharing.** While **My Day** is open and the provider is in working hours, `src/app/provider/+session.svelte`
reports a position at most every 2 minutes when moving and every 10 minutes when still. Sharing stops outside working
hours, on time off, or when the rule **Share GPS during work hours** is off; the server refuses a position then too.
**My Day** never blocks viewing stops, calling customers, or starting and completing work when location permission is
declined or GPS is unavailable.

**Recovery.** Operations approve a proposed replacement, assign another provider or choose another time through
`appointments_rebook`. The plan is checked again at that moment. Inside the free-change window a routine change of time
is refused, but an appointment that has lost its provider may still move. Deactivating a provider runs through
`providers_deactivate` (with an optional last working day; direct deactivation with future appointments is refused) and
reserves each proposed replacement so later proposals cannot double-book.

## 6. Notices

A `customer_notices` row goes out on both channels.

- **WhatsApp:** `deliver_notices` sends it once and records the message, or the reason it was not sent.
- **Email:** the `mail` sync sends it when the customer has an address, then records sent, delivered, opened, bounced and
  replied. A late report never moves the status backwards while still preserving its timestamp, and a reply always lands.

Both write to the same row. When they collide, `deliver_notices` retries the write, never the message. Outbound customer
notices and fallback messages for unlinked providers are localized in English and Chinese via `src/lib/notices.ts`.

Providers with a linked user receive in-app and WhatsApp notifications through `ctx.notify`; unlinked providers with a
phone number fall back to direct WhatsApp messaging.

## 7. Who may do what

| Policy                | Held by                      | May                                                                                                                                           |
| --------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations`          | Team **Operations**          | Use Scheduling, Configuration and My Day; maintain every record; run every desk action; erase a customer's personal data on request           |
| `provider`            | Team **Providers**           | Use My Day; read their own profile, time off, appointments and those customers; report their position; confirm or decline; start and complete |
| `customer`            | Anyone who verifies a number | Use the portal; read their own bookings, appointments and notices; get a quote; submit a request; rate a completed visit once                 |
| `portal_visitor`      | The public                   | Read active services and published open times                                                                                                 |
| `dispatch_automation` | Background jobs              | What the jobs in sections 4 to 6 need                                                                                                         |
| `provider_shift`      | `appointments_answer_shift`  | Set the shift check after the automation verifies operations membership or appointment ownership                                              |
| `notice_mail`         | The email sync               | Record delivery on a notice                                                                                                                   |

Each audience reads a named query of a model (`customer`, `provider`, `portal`), so private fields never reach it.
Operations cannot delete bookings, appointments or providers: they are cancelled or deactivated, and the history stays.
Request rates per policy are in `src/+workspace.ts`.

## 8. Where the code is

### Workspace

| File                             | Holds                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------ |
| `src/+workspace.ts`              | Time zone, languages, apps, WhatsApp and email connections, portal sign-up, request limits |
| `src/integration/google_routes/` | The Google Routes connection (an API key)                                                  |
| `src/i18n/+messages.ts`          | English text; `+zh.messages.ts` is the Chinese                                             |
| `src/agent/+agent.md`            | The brief Norbius reads; [`AGENTS.md`](../src/agent/AGENTS.md) is for coding agents        |
| `norbital.template.json`         | Name, description, counts and tags for the gallery                                         |

### Models (`src/data/model/`)

| Folder                         | Beside `+model.ts`                                                         |
| ------------------------------ | -------------------------------------------------------------------------- |
| `services/`                    | `+representation.svelte`                                                   |
| `services/openings/`           |                                                                            |
| `customers/`                   | `+representation.svelte`                                                   |
| `customers/customer_notices/`  | `+mail.sync.ts` (email out, delivery reports in), `+representation.svelte` |
| `bookings/`                    | `+representation.svelte` (the booking composer)                            |
| `bookings/appointments/`       | `+representation.svelte`, `Recovery.svelte` (the **Recovery** tab)         |
| `bookings/booking_providers/`  |                                                                            |
| `providers/`                   | `+representation.svelte`                                                   |
| `providers/provider_time_off/` | `+representation.svelte`                                                   |
| `availability_requests/`       |                                                                            |
| `booking_requests/`            |                                                                            |
| `scheduling_settings/`         |                                                                            |
| `drive_times/`                 |                                                                            |

### Apps (`src/app/`)

| App                                 | Pages                                                                                                                                            |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scheduling` (**Scheduling**)       | `schedule` (Schedule with Board/List switcher, Live map, Needs attention, Shift checks), `bookings` (All bookings, Portal requests), `customers` |
| `configuration` (**Configuration**) | `services`, `providers`, `settings` (**Scheduling rules**)                                                                                       |
| `provider` (**My Day**)             | `today`; `+session.svelte` shares the provider's position                                                                                        |
| `portal` (**Booking portal**)       | `book`, `appointments`                                                                                                                           |

### Automations (`src/automation/`)

| Started by                    | Automations                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A record change or a deadline | `publish_openings`, `check_drives`, `shift_watch`, `eta_watch`                                                                                                                    |
| Another part of the workspace | `portal_intake`, `deliver_notices`, `eta_check`                                                                                                                                   |
| A customer                    | `portal_quote`                                                                                                                                                                    |
| A provider or operations      | `appointments_answer_shift`                                                                                                                                                       |
| Operations                    | `bookings_book`, `bookings_cancel`, `booking_requests_convert`, `appointments_cancel`, `appointments_rebook`, `appointments_recommend`, `providers_deactivate`, `customers_erase` |

### Shared code (`src/lib/`)

| File                                                                             | Holds                                                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `matching.ts`                                                                    | Who can take an appointment, ranking, open times, recurring plans, route improvement, UI slot helpers |
| `appointment-state.ts`                                                           | Closed-system appointment create/update transition kernel and per-(provider, day) shift_watch planner |
| `dispatch.ts`                                                                    | Loading providers and holds, Google Routes calls, reassignment, proposals, provider alerts            |
| `booking.ts`                                                                     | Creating a booking with its appointments and confirmation; booking portal requests                    |
| `appointment-recovery.ts`                                                        | Rebooking, proposal approval, shift answers and appointment ownership checks                          |
| `notices.ts`                                                                     | Localized EN/ZH customer notice and unlinked-provider message templates                               |
| `notice-delivery.ts`                                                             | Sending a notice once; monotonic email status filter preserving timestamps                            |
| `pool.svelte.ts`, `SlotPicker.svelte`, `DeactivateProviderDialog.svelte`         | Live open times, slot picker, and provider deactivation modal                                         |
| `every-row.svelte.ts`                                                            | Every row of a page's read, the pages after its first included                                        |
| `provider-location.svelte.ts`, `Countdown.svelte`, `row-actions.ts`, `format.ts` | Page state, the start countdown, table actions and memoized date formats                              |

### Access, seeds, tests and migrations

| Path                                                             | Holds                                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `src/access_control/policy/`                                     | `operations`, `provider`, `customer`, `portal_visitor`, `dispatch_automation`, `provider_shift`, `notice_mail` |
| `seed/public/sys_team.json`                                      | The two starting teams                                                                                         |
| `seed/test/`                                                     | Synthetic rows the tests load                                                                                  |
| `seed/+seeder.ts`                                                | Names the demo's external data; none of it is in this repository                                               |
| `tests/matching.test.ts`                                         | Matching rules and seeded property invariants                                                                  |
| `tests/appointment-state.test.ts`                                | Seeded property tests for state transitions, per-day shift watch, and localized notices                        |
| `tests/workflow.test.ts`                                         | Booking, portal, access and dispatch, end to end                                                               |
| `tests/*-deadline.test.ts`                                       | When `check_drives`, `publish_openings` and `shift_watch` wake again; per-day shift prompts, midday route legs |
| `tests/dispatch-recovery.test.ts`, `tests/recovery-pool.test.ts` | Recovery, Board drags, deactivation hold reservation, and proposal approval                                    |
| `tests/customer-erasure.test.ts`                                 | PDPA customer erasure across profile, bookings, appointments, quotes, and history                              |
| `tests/sibling-writes.test.ts`                                   | Concurrent automation drains and sibling settings edits                                                        |
| `tests/notice-conflict.test.ts`                                  | Both channels writing one notice and monotonic delivery updates                                                |
| `tests/every-row.test.ts`                                        | A page's read past its first page                                                                              |
| `migrations/`                                                    | SQL history with its generated `snapshot.json`, `migrations.lock.json`, `physical.json`                        |
