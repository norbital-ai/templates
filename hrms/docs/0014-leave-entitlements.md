# Leave entitlements: how and when

What a person is owed of each leave row, how the figure is worked out, when it is worked out, how a leave request is checked against it, and why the balance is right on any day. The fixed rules are in [section 0 of the architecture](0001-hrms-calculation-architecture.md#leave-rows); the ledger's keys, measures and windows are in [section 6](0001-hrms-calculation-architecture.md#6-ledger-and-balance). The code is `src/data/model/employee_profile/employee_balance/service/`. Every figure in the examples below is what that code answers for Singapore's seeded law.

## 1. The whole picture

```text
  HR records a fact               the day turns to one         1 January
  (contract, terms, family,       on which a figure moves      (a yearly
   law, company, work event)      (found ahead of time)         safety net)
            |                              |                         |
            v                              v                         v
  +-----------------------------------------------------------------------+
  | ledger sync (one run at a time)                                       |
  |   for each person: their facts and the law, as they stand today       |
  |     -> what each leave row owes today               (the rule)        |
  |     -> less what the sync has posted for it before  (the difference)  |
  |     -> post only the difference                                       |
  |   then look ahead: the first day any answer would differ -> wake then |
  +-----------------------------------+-----------------------------------+
                                      |
                                      v
         ledger_entry (append-only)  -->  employee_balance, per window:
                                            entitled  carried  used
                                            left = entitled + carried - used
                                      ^
                                      |
  a leave entry posts its own days as `used`, in its own write, once the
  check passes; the leave form asks the server for that check before it saves
```

Three things write the balance and nothing else: a record's own posting (a leave entry's days; when a run is closed, its payslips' time off in lieu and an exit's cash-out), the sync (what is owed), and HR's manual adjustment on the Ledger tab.

## 2. The facts a figure reads

| Fact                                     | Where HR records it                                                                           | What it moves                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| When service started                     | Contract: the stint's first day, "Service credited from"; Contract terms: "Count every stint" | Service bands, months to qualify, the first-year share, service years |
| Full-time or part-time, hours and days   | Contract terms: engagement, normal hours and normal days a week                               | Who a row is for, a part-timer's share, a grant counted in weeks      |
| Class of work                            | Contract terms: statutory work category                                                       | Days `extra_days` adds                                                |
| Gender, date of birth                    | Profile particulars                                                                           | Who a row is for; a row whose rule reads age                          |
| Marital status and other statutory facts | Contract: Statutory parameters, dated                                                         | Who a row is for; facts `extra_days` or a row's own rule reads        |
| A child                                  | Family: a dependant, relation Child, with a date of birth                                     | Leave opened by a birth                                               |
| Any other dated event                    | Contract: Events (the kinds the law lists; On, Leave from, Ended on, Allocated days)          | Leave the row's `opened_by` names                                     |
| The employer                             | The company and its dated changes                                                             | Rows only a state-owned employer gives                                |
| Work events                              | The Work events app                                                                           | Rows whose own rule reads them                                        |
| The law                                  | Settings: the jurisdiction's leave rows and their dated changes                               | Every row                                                             |
| HR's own days                            | The person's Ledger tab: a manual row                                                         | Adds to `entitled` beside what the sync posts; the sync never undoes  |

A dated row (terms, statutory parameters, a law change, a company change) takes effect on its own date: written ahead, it changes nothing until that day begins.

## 3. How a figure is worked out

### 3.1 A row that counts in a window

Annual, sick and hospitalisation leave count in a window: a calendar or fiscal year, a service year from the hire day, a block of months, or the whole of service. Each window is its own balance key, so a new window starts again. The figure for a day (`entitlementOf`) is:

```text
  the row has its own rule (`entitlement`, an expression)?
    yes:  the person is not who the row is for                      -> 0
          else what the rule answers, rounded up to the half day
          (an hour row as answered; no answer = no limit)
    no:   no bands and no grant_days                                -> no figure: no limit
          the row opens only for events (window EVENT)              -> 0 (see 3.4)
          the person is not who the row is for                      -> 0
          a first year shared by completed months, before the first band:
              months served, the day itself counted, < months to qualify -> 0
              else round(first-year days x months served / months of the first band)
          a part-timer with a table by days a week                  -> that table's days
          months of service < months to qualify                     -> 0
          else  the band reached (or grant_days)
                + the largest extra_days a fact or class of work adds
                x a part-timer's hours / full-time hours, if the row says so
                  (rounded up to the half day, never above the full figure)
                x the share of the first calendar year left, if the row says so
```

"Who the row is for" is its `eligibility`: gender, marital status, part-time only or full-time only, and a state-owned employer.

### 3.2 Example: a newcomer's annual leave

Singapore's `ANNUAL_LEAVE` counts in service years from the hire day, needs 3 months to qualify, gives 7 days in the first year by completed months, then 8, 9, 10 up to 14 by year of service, is for full-timers, and carries one window. Hired on 5 March 2026:

```text
  day          months served   entitled   does the sync wake for this row?
  2026-03-05        0              0
  2026-06-04        3              2      yes   7 x 3/12 = 1.75 -> 2
  2026-07-04        4              2      no    2.33 -> 2: nothing moves, nothing runs
  2026-08-04        5              3      yes
  2026-09-04        6              4      yes   3.5 -> 4
  2026-10-04        7              4      no
  2026-11-04        8              5      yes
  2026-12-04        9              5      no
  2027-01-04       10              6      yes
  2027-02-04       11              6      no
  2027-03-04       12              7      yes   the first year's last day counts as served
  2027-03-05    new service year SG.S.2027-03-05: 8 days, plus what carries
  2028-03-05    new service year: 9 days
```

In the first-year share a month counts as served on the day before its anniversary, because that day is worked; a band, and a row that counts plain months of service such as sick leave, moves on the anniversary itself. The wake column is this row alone: the person's other rows (sick leave by months of service) add days of their own.

### 3.3 A new window: what carries

```text
  service year 1, SG.S.2026-03-05              service year 2, SG.S.2027-03-05
  entitled 7   used 4   left 3        --->     entitled 8   carried 3   left 11
       |                                              |
  its figure under the law and terms of         carried = the row's carry rule on
  its last day, 2027-03-04; HR's manual         what year 1 left and granted:
  days stand beside it                          carry { windows: 1 } -> min(3, 7) = 3
```

The closed window keeps its key and its rows, and stays open to correction: every sync works out each leave year again, from the day the person's leave is counted here until today, and posts what differs. A leave day later dated into a closed year, or its law corrected, moves that year, and the carry of every year since.

That day is the balance's "Leave counted from" (`kept_from`, set from the person's Ledger, under Balances). The first sync sets it to its own day; for a balance loaded with leave years a rule gave days in, to the last day of the earliest of them. The year holding it is worked out whole. In a year that ended before it the rule gives nothing: what was recorded in it is what it leaves, so HR enters what was left as an adjustment dated in it, or moves the day back where the earlier leave is on record here. An earlier employment's leave year counts by the same day.

A payroll run asks the same question of the same function (`heldOn`), for the last day of a stint that ended: what its newest leave year that holds any held by then is what the last payslip settles, so a day HR gave last year that does not carry is still paid to someone who leaves before this year gives any. It reads the records, the law and HR's manual rows, never what a sync posted. Someone employed again within a leave year has the year's new grant whole, and what the stint before it was granted stays with that stint's exit, HR's days dated up to its last day included; where that exit did not pay out what was left, the days HR gave by hand stay with the person, as far as they are left, and the rule's own grant does not. With no stint before it, a day HR dated ahead of the first day counts for this one.

| Rule on the row                      | Next window                                                       |
| ------------------------------------ | ----------------------------------------------------------------- |
| No `carry`                           | The new entitlement; unused days lapse                            |
| `carry: { windows: 1 }`              | New + the smaller of what was left and what was granted           |
| `carry: { windows: 1, max_days: n }` | As above, the carried part at most n                              |
| `carry.statutory_grant_carries`      | Statutory days carry in full; company days above them up to a cap |
| `per_months`                         | What was left + new; nothing lapses                               |

The contract's `annual_leave_carry_limit_days` caps what carries.

### 3.4 Leave a dated fact opens

A birth, an adoption, a marriage or a bereavement opens leave of its own. A child under Family with a date of birth is a `CHILD_BIRTH` event on that date; anything else is an event on the contract.

```text
  a child born 2026-05-10 (Family)  or  a CHILD_BIRTH event on the contract
  (both on one day are one birth; twins are one birth)
              |
              v   each leave row whose `opened_by` names CHILD_BIRTH
  +-------------------------------------------------------------------+
  | its own period:  SG.E.2026-05-10  ("Leave from" moves the key)    |
  | days:            the row as its law stood on 2026-05-10           |
  |                  (a later change of law leaves this birth as it   |
  |                  was; a correction of that day's law reaches it)  |
  | use by:          12 months from the birth: last day 2027-05-09    |
  +-------------------------------------------------------------------+
              |
              v
  2026-05-10 .. 2027-05-09   the days may be taken; the balance shows them
  2027-05-10                 what was not taken lapses: entitled falls to
                             what was taken; a later day is refused
```

A second birth is a new period: days left from the first do not stack onto it. The use-by date comes from `opened_by.<KIND>.use_within_months`; a row without it never lapses. A child with only an expected date opens nothing until its date of birth is recorded; for leave before the birth, record a `CHILD_BIRTH` event on the contract with "Leave from" set earlier.

A fact keeps its real date: a child registered late opens its leave on the birth date. The law lists the kinds of event a contract may record (`lookup.event_kinds`); the contract offers only those, and the sync raises a task for any other kind, which would open nothing. The person's own facts (their share of a pool, their working days a week) are read as they stand today. An event older than its row reads the row as it stands.

What Singapore's rows give for a birth on 10 May 2026, on a five-day week, after 3 months' service:

| Row                     | For         | Days                               |
| ----------------------- | ----------- | ---------------------------------- |
| `MATERNITY_LEAVE`       | The mother  | 16 weeks x 5 = 80                  |
| `PATERNITY_LEAVE`       | The father  | 4 weeks x 5 = 20                   |
| `SHARED_PARENTAL_LEAVE` | Each parent | half of a 10-week pool: 5 x 5 = 25 |

Shared parental leave is a pool both parents share. Its size depends on the child's date, so the law on that date decides it:

```text
  pool_weeks:  from 2025-04-01: 6 weeks      from 2026-04-01: 10 weeks
  the date that picks the pool: the birth, or the expected date if that is later

  born 2026-03-20                          6-week pool  -> 3 weeks x 5 = 15 days
  born 2026-03-20, expected 2026-04-03     10-week pool -> 5 weeks x 5 = 25 days
  born 2026-05-10                          10-week pool -> 5 weeks x 5 = 25 days
  joined 2026-03-15, born 2026-05-10       under 3 months' service      ->  0
  weeks recorded under Statutory parameters (shared parental leave weeks):
                                           those weeks, at most the pool
```

### 3.5 Half days, part-timers and hours

Leave is taken in half days. A row's own rule and a part-timer's share are rounded up to the half day, so no part of them is left that cannot be taken. A first-year share by completed months rounds to the nearest day (1.75 gives 2, 3.5 gives 4); a share of the first calendar year rounds down. A part-timer's share is never more than the full-time figure. A row counted in hours (`unit: HOUR`) takes half the contract's normal day for each half day.

### 3.6 The keys of a row's rule

A leave row's `lookup` holds its rule:

| Key                                             | Effect                                                                                        |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `grant_days`, `service_bands`                   | The figure: flat, or by completed months of service                                           |
| `window`, `rolling_months`, `per_months`        | Which window it counts in. `window`: `SERVICE_YEAR`, `LIFETIME`, `EVENT`; left out, the year  |
| `eligibility`                                   | Gender, marital status, part-time only or full-time only                                      |
| `proration: COMPLETED_MONTHS`                   | Before the first band, a share of the first year by completed months                          |
| `part_time_pro_rata`, `part_time_service_bands` | A part-timer's share, or their own bands                                                      |
| `extra_days`                                    | Days a class of work or a fact of the person adds                                             |
| `opened_by`                                     | The dated facts that open the row, each as its own event window, and the months to take it in |
| `entitlement`                                   | The row's own statutory test, as an expression                                                |
| `accounts`                                      | The entry draws on another row's account instead of its own                                   |
| `pay_steps`                                     | The share each month of an event loses, read by `paid_share`                                  |

## 4. When it is worked out

### 4.1 What starts a sync

| When                                                                                   | Who is synced |
| -------------------------------------------------------------------------------------- | ------------- |
| A stint or a dependant is written; a terms or parameters row in force today is written | That person   |
| A terms or parameters row dated ahead: as its day begins                               | Everyone      |
| The profile's date of birth or gender, or "Leave counted from", changes                | That person   |
| A leave day or manual row is dated in a window that began a year or more ago           | That person   |
| A work event, a change of law or a company change is written, or its day begins        | Everyone      |
| A statutory finding is confirmed or rejected                                           | Everyone      |
| A payroll run is closed                                                                | Those it paid |
| The first day a person's answer would differ (the look-ahead wake)                     | Their batch   |
| 1 January                                                                              | Everyone      |
| HR starts the `ledger` automation by hand                                              | Everyone      |

A leave entry needs no sync: its own write posts its days.

### 4.2 The look-ahead wake

A figure moves with the passing of days by rules no one can list ahead: a month of service, a window turning, a child's age in a row's own rule. So the sync does not guess the day. It asks itself.

```text
  any sync runs, say on 2026-06-04, for the newcomer of section 3.2
     |
     |  for each person, ask "what would I answer on day d?", d = tomorrow, ...
     |    - days a fact is known to change are taken as they are: a later
     |      stint, a terms or parameters row, a company change, the law's
     |      next change, the day after an event's leave runs out
     |    - between those only the day moves a figure: each day is asked
     |    - stop at the earliest day found so far (anyone's), and at most
     |      367 days ahead, so every yearly window turn is in reach
     v
  their rows next move on:  SICK_LEAVE 2026-06-05 (0 -> 5 days)
                            ANNUAL_LEAVE 2026-08-04 (2 -> 3 days)
  the earliest change in this small workspace falls on 2026-06-05
     |
     v
  ctx.schedule('ledger', {}, { at: { day: 2026-06-05, time: '00:00' }, key: 'ledger:next' })
     ... nothing runs on the days between ...
  2026-06-05 00:00 local: the sync runs for everyone, posts what moved,
                          and looks ahead again (next: 2026-07-05)
```

The workspace keeps Singapore time (`src/+workspace.ts`), so "today" and the wake turn at midnight in Singapore, which is also midnight in Malaysia, the Philippines, China and Taiwan, 23:00 the evening before in western Indonesia, Thailand and Vietnam, and 01:00 in Japan. A full scan schedules groups of up to 40 people. Each group has one timer for its earliest change and schedules its own next check. A targeted update can bring forward a full scan. A new scan replaces the groups by position. This keeps a calendar change from repeatedly starting another round of jobs for everyone.

### 4.3 One sync, step by step

```text
  ledger { employees? }                          none named: everyone with a stint
     |
     +-- read up to 40 people at a time: their stints, dated rows and family,
     |   balances, leave days and HR's manual rows; each company and
     |   its law once
     +-- for each person, each row, on today's date (a row that fails
     |   stops no other row and no other person); and on the last day of
     |   each stint that ended, however late the exit was keyed:
     |     what the row owes in today's window
     |     + each window before it, since their leave is counted here,
     |       on its own last day
     |     + what each carries into the next
     |     a row that cannot be worked out  -> a task naming person and row
     |                                         (once a month while it stands)
     |     an event of a kind the law does not list -> a task
     +-- for each source: owed - already posted -> ADD or DEDUCT rows;
     |   ledger and balance in one write, guarded by the balance's revision
     +-- everyone: old periods leave the balance (the ledger keeps them)
     +-- arm the wake at the day found ahead
     |
  a failure: 8 tries, the wait doubling from 10 s; then a task "Ledger sync failed"
```

## 5. Taking leave

The leave form checks nothing itself. It asks the server (the `leave_days` call), which runs the leave entry's own checks on the entry's own read and answers what the request takes, what is left before and after it, and the refusal in the save's words. So the form shows a refusal before Save, and the save cannot be talked past it. The same call tells the form what leave is on offer and, for each day of the month shown, whether it is a rest day or a holiday, whether leave may fall on it and which halves other leave covers. It writes nothing.

A person may ask about their own leave. So may whoever already reads all of that company's leave: an administrator, an HR Manager or an L1 Manager for every company, an HR controller for non-confidential companies, an Entity HR Controller for the companies assigned to them. Nobody else is answered.

```text
  a leave request, in half days
     |
     +-- a half day other leave already covers?                -> refused
     +-- add up the half days per window drawn on:
     |     this request
     |   + requests waiting for approval (not on the balance yet)
     |   - the entry this edit replaces
     +-- for each window of a row with a limit:

  the day falls in ...                    judged against
  --------------------------------------  -------------------------------------------
  an event's period                       what it holds: entitled - used
  a row only events open, and no          refused: "no recorded event covers <day>"
    event covers the day (or the day        (a day after the use-by date too)
    is after its use-by date)
  any other leave year, a day today       what the year holds now: entitled + carried
    or before                               "<CODE>: insufficient balance."
  any other leave year, a day ahead       what the year holds now, plus what its rule
                                            gives by that day over what it gives today;
                                            a year not opened yet holds its rule's
                                            figure alone (its carry is known once it
                                            opens)
                                            "<CODE>: the leave year of <day> holds <n>
                                             by that day, and <m> are asked of it."

  "asked" is what is taken of the year up to that day. Days booked later in
  the year do not count against it; each is judged again on its own day, so
  an earlier day cannot leave a later one short.
```

Passing, the entry's own write posts its days as `used` (for a request held for approval, in the approving decision's write).

A newcomer hired 2 November 2026 under Singapore's law. Their first year earns 7 days by completed months (section 3.2), so it holds 2 by February, 4 by May and 5 by July:

```text
  on 2026-12-06, nothing earned yet
    book 2027-07-12 .. 07-16 (5 days)   holds 5 by 07-16; 5 asked                 ok
    book 2027-07-19 (one more)          holds 5 by 07-19; 6 asked                 refused:
      "ANNUAL_LEAVE: the leave year of 2027-07-19 holds 5 by that day, and 6 are
       asked of it."

  on 2027-02-01, 2 earned, the 5 July days booked
    book 2027-03-01                     holds 2 by 03-01; 1 asked                 ok there,
                                        but July: holds 5 by 07-16; 6 asked       refused:
      "ANNUAL_LEAVE: the leave year of 2027-07-16 holds 5 by that day, and 6 are
       asked of it."

  their balance, SG.S.2026-11-02:
    2027-02-01   entitled 2   used 5   left -3    days booked ahead, not yet earned
    2027-05-01   entitled 4   used 5   left -1
    2027-07-01   entitled 5   used 5   left  0    no day is taken before it is earned
```

Days booked ahead count as `used` at once, so a first year can show less than nothing left until they are earned.

A change that would take a fact from under leave already taken is refused: deleting the child or moving the birth date of a birth whose leave is in use ("days taken stand on a fact this change removes or moves. Where only its date moved, give the old date as Leave from.").

## 6. Checking a balance

The person's balance reads `employee_balance` as stored: one line per leave and claim row, the window in force today first and earlier windows under History. `left` is `entitled + carried - used`, added up on the page and never stored. No figure is worked out when the page opens: it shows what the last sync and postings left.

Requests waiting for approval are not on the balance; the check in section 5 counts them.

The "Nothing owed" tab lists each row that gives the person nothing today, and why, so HR knows what to record:

| Reason shown                                                     | What changes it                         |
| ---------------------------------------------------------------- | --------------------------------------- |
| Gender is not recorded on the profile                            | Record it                               |
| Marital status is not recorded under Statutory parameters        | Record it                               |
| For male/female, married/single, full-time or part-time only     | Nothing: the row is for someone else    |
| For state-owned employers only                                   | Nothing: the row is for someone else    |
| Opens when a child with a date of birth is recorded under Family | Record the child                        |
| Opens when one of these events is recorded on the contract       | Record the event                        |
| Lapsed: it had to be taken by a date                             | Nothing: the use-by date passed         |
| From a date, when the service it asks for is reached             | Nothing: it opens on that day by itself |
| Holds only what an adjustment on the Ledger tab adds             | HR's manual row                         |
| Its rule gives this person nothing today                         | The row's own rule; check its facts     |

## 7. Why it is right on any day

The figure can change in only five ways, and each has its answer:

```text
  the figure changes because ...           and so ...
  ---------------------------------------  ----------------------------------------------
  a fact is written                        its write starts a sync (that person, or all)
  a fact dated ahead comes into force      a sync is set for the instant its day begins
  the day alone moves a rule's answer      the look-ahead found that day; the sync wakes
  a leave day is booked or changed         its own write posts it; a correction in an
                                           old window syncs that person's carry again
  nothing for a year                       1 January runs everyone anyway
```

And whatever ran before, a sync leaves the balance at what the rules say today: it posts the difference between what is owed and what it has posted, so a missed or repeated sync is put right by the next one, and a repeat writes nothing.

The tests that hold it, all under `tests/ledger/`:

| Test                                                                                  | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entitlement_every_day_newcomer.test.ts`, `entitlement_every_day_long_server.test.ts` | One person, 400 days through the real sync: every day their balance can move and a few where nothing should, with facts HR records at random (children, gender, events, terms and parameters dated ahead, leave today or up to 400 days ahead). As each of these days begins and after each fact, a sync started by hand writes nothing: the balance already held it. No leave year ever has more taken of it by a day than it holds. `HR_SEED` replays a walk; `HR_RECORDS` and `HR_QUIET` set how many days HR records on and how many quiet ones are looked at |
| `entitlement_fuzz.test.ts`                                                            | Random facts against every leave row of synthetic laws: every row answers, with a figure that can be taken; a repeat moves nothing; the open window holds what the rule says; an event's days do not move with the day they are synced on                                                                                                                                                                                                                                                                                                                         |
| `entitlement_sync.test.ts`                                                            | The wake on a band's day and on a day only a row's own rule knows, failure tasks, unknown event kinds, booking ahead in a year not opened yet and in one already open, an earlier day that would leave a later one short, the months a row asks to qualify                                                                                                                                                                                                                                                                                                        |
| `entitlement_plans.test.ts`                                                           | Bands, part-timers, first-year shares, settling and carrying, the law on an event's date, the use-by lapse, why a row gives nothing                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `event_periods.test.ts`                                                               | Births and events open their own periods, leave before the date, a day no fact covers is refused, a fact under taken leave cannot be moved                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `leave_days.test.ts`                                                                  | What the leave form asks the server: a request that fits says what it takes and what is left; one that does not is refused in the words its save is refused with, for the employee as for HR; a day a closed run paid inside the dates asked is counted once; each day of the month shown says why no leave falls on it; the call answers a person about themselves and whoever already reads their leave, and nobody else                                                                                                                                        |

## 8. Why it is cheap

| Work                 | What it costs                                                                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Checking a balance   | One stored row per person; `left` is a sum                                                                                                                                  |
| Booking leave        | One batched read of the people's stints, balances, laws and entries; the rule is plain code; no sync                                                                        |
| A fact written       | One sync, for that person (for everyone after a law or company change)                                                                                                      |
| A day nothing moves  | Nothing runs                                                                                                                                                                |
| A day a figure moves | A sync for each affected group as the day begins                                                                                                                            |
| One sync             | Up to 40 people per job. Each job reads each company and law once and writes only differences.                                                                              |
| The look-ahead       | In memory, from what the sync already read; the law's next change found by halving (about nine looks in a year); each person asked only up to the earliest day found so far |

## 9. What is not exact yet

- **A day turns at midnight in Singapore.** In Jakarta, Bangkok and Ho Chi Minh City the balance and the leave check read the next day from 23:00, and in Tokyo the day before until 01:00: a figure that moves on a person's anniversary moves within an hour of their own midnight.
- **Seconds after a save.** A fact's sync runs in the background just after the write; until it has, the balance shows the old figure, and a request is judged against it.
- **A sync that keeps failing.** The balance stays as last posted and a task says so.
- **Days booked ahead count as used at once**, so a first year earned by the month can show less than nothing left until the booked days are earned (the example in section 5). No day is taken before it is earned.
- **Days ahead assume today's facts.** A day ahead is judged by the rule with the person's facts as they stand, with the law and terms dated ahead included. A fact recorded later (a move to part-time) does not undo days already booked; the balance then shows what is short.
- **An event of a kind the law does not list** raises a task; the write is not refused.
- **Japan's postnatal, paternity and family care leave** have no limit: the statutory length is in calendar days and an entry holds working days, so the row's description says it and HR checks it. Prenatal leave is held to its window by `JP_PRENATAL_WINDOW`.
