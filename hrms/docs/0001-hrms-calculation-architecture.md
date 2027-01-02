# Architecture

How the HR and payroll workspace is built: who owns what, how the records connect, and what the engine does. Section 0 is the owner's fixed design. The rest describes the source tree as it stands; the source tree is the final authority.

Related: [the mechanisms, run through](0008-mechanisms-walkthrough.md), [corrections and integrity](0007-corrections-and-integrity.md), [statutory coverage in the seed](0009-statutory-coverage.md).

## 0. The design is fixed

The owner's design. Every agent reads it first and wires around it. Only the owner's words change it, and where anything else here disagrees, it wins.

### How to work with it

- A requirement that seems not to fit is a misreading, not a gap. A limit of your code is not a limit of the design. "It doesn't fit" and "this needs a new field" are not findings.
- Add no model field, engine concept, context root, run input or helper module unless told to. Ship no approximation. If a requirement has no home, stop and ask the owner.
- Brief every subagent with this section.

### Catalogues, entries and corrections

- A **catalogue** row holds a family's behaviour: eligibility, conversion, target subtotal and lookup, plus its role fields. Allowance, overtime and statutory are definitions only. Leave, claim, ad hoc, loan, work event and workplace case take entries.
- A **catalogue entry** is one dated event against a catalogue item: what happened, never how it is priced.
- A mistake is corrected on the entry itself, with its real date: edited, moved or deleted, whether or not a run has paid it. The ledger posts the difference, or the inverse for a delete. There is no second entry that undoes a first.
- A statutory row may refund: where its statute has the employer repay, a result below zero pays a refund line and the balance falls; otherwise it stops at zero and the next run nets it. No payslip line and no ledger amount is negative: a difference that takes money back is a deduction line.
- A refund or charge decided outside the system is an ad hoc entry on the law's generic `STATUTORY_REFUND` or `STATUTORY_ADJUSTMENT` row.
- What a run's ad hoc entries post to a statutory account reaches the tax rows as `ctx.posted.<SCHEME>.<employee|employer>`: a benefit in kind the tax row counts.

### Corrections

- **The rule for HR.** HR does two things: it keys records forward, and it corrects a record in place. If something in a closed month is wrong, correct it where it was recorded, with its real date. The closed payslip does not change. The next run works the month out again and pays the difference. HR sees every difference, month by month, in the draft before closing it.
- **One mechanism:** what a month should pay now, less what has been paid for it.
- Nothing marks a month as changed. Every run works out every closed month of everyone it pays again, oldest first, on the records as they stand now, in whichever tax year they fall (owner, 2026-12-23).
- Each difference goes on the run's payslip as a line tagged with its month. What was paid for a month is that month's lines on every closed payslip, whichever run paid them.
- **A draft holds nobody.** It is a calculation: it follows every change, locks nothing, posts nothing, and can be deleted at any time. Closing it makes it real (owner, 2026-12-23).
- A statutory scheme row says which month answers for carried pay (`assessed`). `EARNED`, the default: the scheme is worked out again for the earlier period and its difference is carried. `PAID`: the wages an earlier month was charged on stand, and the carried pay counts as wages of the month that pays it. The charge on those wages is still corrected, so a corrected birth date or rate reaches it (owner, 2026-12-23). Malaysia's SOCSO, EIS and SKBBK are `PAID`.
- **A run pays what is approved.** An edit waiting for approval neither stops a run nor changes it: the run reads the record as it stood before the request, and one the request created is not in it (owner, 2026-12-10). Approved later, it reaches a closed month like any correction.
- Net pay never goes below zero. What cannot be taken back is one line, "Recovery carried forward", and the next run takes the rest.
- A closed payslip is never rewritten. A priced entry may be deleted. A change to a person's terms or statutory parameters, to a company or to a law is a dated row from its real date; a wrong one is corrected, moved or deleted in place ([dated changes](0011-dated-changes.md)).
- **The employment, by date.** Facts (family, events, statutory parameters, pay group) are those in force on the date; a dated row is priced under the terms in force on its date. Agreed terms are the change rows signed by the period's pay date. What a later-signed row adds for earlier periods is back pay of the period it was signed in, carried line by line on each item's own catalogue row (`back_pay_period`) rather than collapsed onto a synthetic ad hoc arrears row (owner, 2026-11-25). `conversions.back_pay` enables this (`true` keeps every line's own subtotal so overtime arrears stay outside EPF/HRDF while basic arrears enter them; a subtotal code such as `ADDITIONAL_WAGES` posts all prior-period arrears there where the statute classifies all arrears as additional wages). Statutory schemes also see cumulative back pay by checkpoint in `ctx.back_pay`. A law that leaves `conversions.back_pay` out applies a row from its date. A hire signed after its first months follows the same rule.
- The full description is in [corrections and integrity](0007-corrections-and-integrity.md).

### Leave rows

- A leave row says two things. **`paid_share`**: the share of a normal day a day of this leave pays. Empty is 1, no pay is 0, half pay is 0.5, or an expression per half-day slot. It is 0 to 1 and the run refuses anything outside; more than a normal day is a `payout` or overtime, never leave. **`payout`**: what a day paid out pays (days × the statute's day value, so a prorated exit year works). Only cashable rows have one, and its presence makes a row encashable.
- Leave never prices a day off in money. The run factors the salary's unpaid part `(1 − paid_share)` by the jurisdiction's divisor and rest-day rules. Company leave policy goes on the row's `paid_share` or `payout`.
- The no-pay row is `NPL` in every jurisdiction. `paid_share` 0 declares it.
- `PUBLIC_HOLIDAY_IN_LIEU` is its own leave row: 0 by default, a yearly grant only if its rule says so, plus HR's manual adjustments. A public holiday on a rest day is a calendar row that `replaces` it, given only to those off on the replaced date. It is never a leave entry.
- Leave a dated fact opens (a birth, a marriage) follows the law on the fact's date: a later change of law leaves an earlier event as it was (owner, 2026-12-06).
- Where the law gives such leave a time to be taken in, its row says so (`opened_by.<KIND>.use_within_months`, from the fact's own day). A later day is refused, and the day after the last what was not taken lapses: the period then holds what was taken and no more (owner, 2026-12-06).
- A leave entry shows its slots: employment, catalogue item and every `leave_catalog_entry_day` slot. A day a run paid is changed or removed on the entry itself.
- An entry's `payroll_run_id` shows which run paid it. No calculation reads who paid a row (owner, 2026-12-23). On an ad hoc entry it also names the off-cycle run HR chose to pay it.
- A leave day is judged by what its leave year holds by that day, less what is taken of the year by then. A day ahead holds what the year holds now plus what its rule gives by that day over what it gives today; a year not opened yet holds its rule's figure alone, and days carried into it can be booked once it opens. A day booked later in the year is judged again, so an earlier day cannot leave it short (owner, 2026-12-06). Annual leave grants the full year's entitlement ahead of time when the leave year opens; if an employee leaves early in the year, the exit sync prorates the entitlement to completed service and the final payslip automatically takes back any over-taken days at the statutory payout rate (owner, 2026-12-08).
- A leave day may be dated in a closed month, no-pay leave included. It is that month's: the next run works the month out again and carries the difference.

### Work events

- A **work event** is a dated real-world condition affecting work, owned by no employee: heat, a storm, an earthquake, an epidemic, a suspension. A workplace case stays employee-specific.
- `work_event_catalog` is configuration: the row is the event type, with no category enum. `work_event` records period, entity, optional employment, location, description and evidence.
- It pays nothing. Allowance, ad hoc and leave rules read events through `ctx.work_events` and remain the rows that post. The run and the leave sync expose entity-wide and employment-specific events.

### Owed, used and manual adjustments

- **Owed** is a catalogue rule plus contract facts. Sync posts the difference per source and never wipes a balance. **Used or paid** comes from entries.
- **HR adjusts a balance by hand** on the employee profile: a manual ledger row, `source` `manual:<id>`, adding or removing signed days on a leave row's `entitled` (or money on a claim row's `limit`) for the window holding its date, with a `note` and no entry behind it. It is immutable; a mistake is an opposite row. Sync never touches it. Carry and settlement count it like any entitled day.
- A closing period settles once on its last day. A share by completed months counts that day as served, and a service band is the one the period started in.
- Service comes from the contracts. The contract terms in force carry `cumulative_service` (default false): on, every stint counts, rehires included; off, the current unbroken stint. `service_started_on` only credits service from elsewhere.

### Exits

- An **exit** is a stint HR ended by terminating it. The stint records how it ended: terminated, or transferred to the stint that continues it. Nothing reads dates or other stints to decide it. Service follows the same rule: a stint continues another only where a transfer says so.
- The stint's write raises `exit` for the law's exit duties and, in its own effect, keeps the exit's other tasks in step: it waives or reopens the exit's duty tasks and rebuilds a cancelled exit's loan schedule (owner, 2026-11-13). The last payslip settles the leave from `encash_leave` in the stint's `ending`, which the termination form asks, checked by default except on a dismissal for misconduct; nothing waits for approval.
- **The last payslip settles the leave.** Nothing is keyed, nothing waits for approval and no law effect raises a task for it. The stint's `ending` carries HR's decision `encash_leave` (default on), set in the termination sheet and changeable on the ended stint.
- The on-cycle run whose salary period holds the last day reads, for each leave row with a `payout`, what is left in its newest window as that period saw it. Days left are paid out unless HR switched it off, whatever the ground: on a dismissal for misconduct the termination sheet switches it off, and HR may switch it on again (owner, 2026-12-25). Days taken beyond what the last day earned are taken back at the same payout rate, whatever HR decided.
- The payslip lists them under `cash_out`. Closing the run moves the row's `used` days, so the balance ends at zero.
- Changing the decision, moving the last day or cancelling the exit after that run is closed is a correction like any other: the next run carries the difference and the days follow. Someone who has left is put right the same way, by the next on-cycle run of the pay group that paid them last (owner, 2026-12-23), or sooner by an off-cycle run that names them. Such a payslip takes nothing back; one task names what they would owe. HR recovers it outside payroll (a demand letter) and fulfils the task, which settles it: no run takes it again (owner, 2026-11-18).
- A cash-out for someone still employed is an ordinary leave entry HR keys (`encashment: true`): written directly, corrected or deleted in place like any entry.

### Company methods

- The employer's method applies where it pays at least the law, otherwise the law: "keep it to the company's calculated rates UNLESS it is not compliant".
- The methods are the company's `pay_methods`, by date, each floored at the statute per day or shift. With `CONTRACT_WEEKLY`, Malaysia's holiday-worked pay is the exact clocked shift hours × 2 × the company's hour, floored at the Act's two days at the ordinary rate of pay (owner, 2026-11-26):

| Method                       | Values                                | Meaning                                                                                                                                                                                   |
| ---------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overtime_hour_basis`        | `STATUTORY`, `CONTRACT_WEEKLY`        | `CONTRACT_WEEKLY`: monthly wage × 12 ÷ (52 × contract weekly hours)                                                                                                                       |
| `rest_day_hourly_multiplier` | a number, or empty                    | A multiple of the hour rate for every rest-day hour; empty pays the law                                                                                                                   |
| `night_differential_basis`   | `WORKED`, `CLOCK_SPAN`, `WHOLE_NIGHT` | `CLOCK_SPAN`: night premium on every clocked hour in the window at the ordinary hour rate, breaks included. `WHOLE_NIGHT`: a worked night shift earns eight full hours of premium         |
| `contribution_split`         | `EVEN`, `FIRST_RUN`                   | `EVEN`: half a month's contributions on each payslip of a twice-monthly group. `FIRST_RUN`: the whole month on the first, on an estimate, and the second settles the month's actual wages |
| `benefit_exclusion`          | `POOLED`, `EXCESS_TAXED`              | `EXCESS_TAXED`: a benefit paid past its own tax-free limit is taxed in the month, not pooled in the yearly exclusion. Withholding timing only; the year's tax is the same                 |
| `health_billing`             | `CURRENT`, `ARREARS`                  | `ARREARS`: a month's health insurance is charged on the next month's payslip. Over an employment the same contributions are paid                                                          |
| `paid_leave`                 | leave codes                           | Leave the employer pays in full by its own policy where the law's row leaves it unpaid (e.g. emergency leave). Not required by law (owner, 2026-11-13)                                    |

- Company leave policy that pays more than the law is `paid_leave`; the law's rows stay as the statute has them. An employee-borne income-tax share is a contract term. A company's rounding follows the same rule.
- A one-off month is a recorded difference, not a method.

### Attendance and roster

- Roster mapping is seed, not engine. Every employee with attendance gets a roster; the shift pattern supplies the plan. Office staff are not exempt.
- The roster is the cycle's source of truth: a planned shift or overtime pays only when the clock covers it.
- `ABS` is not a shift code and not a roster row. The engine reads a planned work day the roster leaves out (with no leave and no published holiday), or a planned `WORK` day with no clock, as an absence. A public holiday or a leave slot is not an absence.
- The engine does not infer the worker class. The presence of the person's roster for the cycle declares the roster the source of truth.
- Attendance stays as recorded. Pay with no attendance behind it is flagged, never invented.
- Contract hours and days come from the employee's contract, not from the shift.

### Basic checkpoints

- `BASIC` is the contract salary. `PRORATED` is `BASIC` less joiner and leaver proration and `ABS`. `PAID_BASIC` is `PRORATED` less the `NPL` catalogue lines and, when `contract_terms.dock_undertime` is enabled (default `false`), the proportional `UNDERTIME` deduction for exact unworked shift minutes floored to the currency minor unit (a term like any other: it holds from its row's day, and a change of it corrects closed months; owner, 2026-11-26 and 2026-12-24).
- Everything else (allowances, overtime, claims, ad hoc, loans) points after `PAID_BASIC`. `ORDINARY_WAGES` and every statutory base read the reduced amount.
- `NPL` is a catalogue line at `PAID_BASIC`, never a `NET` deduction and never folded into `BASIC`. `ABS` and contract-date proration are system adjustments with no catalogue.
- Day rate: Malaysia uses `YEAR` (monthly × 12 ÷ (52 × contract days a week)). A fixed divisor remains only where a jurisdiction names it.
- On `CALENDAR_DAYS` and `WORKING_DAYS` proration (all non-`DAY_RATE` bases), each unpaid-leave day is priced against its own calendar month's divisor (`ownMonthWeight`), so cross-cutoff unpaid leave priced in the next cycle uses the month the day fell in; on `CALENDAR_DAYS`, only the days actually absent are deducted for partial-month absences (a rest day inside a stretch stays paid). When every scheduled non-holiday working day of a salary period is 100% unpaid (zero worked days and zero paid-leave days), 100% of that period's basic salary is deducted (`PAID_BASIC = 0`, `paid_share = 0`), that run takes the period's unpaid leave slots past its cutoff, prior-window earned pay stands, and on non-exit runs prior-window unpaid leave slots defer to the next working month (owner, 2026-11-26). On an overlapping cutoff (`from <= lastAttended < to`), approved unpaid-leave slots already on record past the attendance cutoff through the end of the salary period (`lastAttended..coverageEnd`, capped at a leaver's exit day `lastDay` so post-exit days are never double-docked) are likewise deducted by that month, and the next month leaves them out (preventing double-deduction); pure-arrears schedules (`lastAttended < from`, such as semi-monthly payrolls attending the previous half) keep partial unpaid leave in its own attendance cycle unless the whole period is unpaid. A no-pay day counts in the month it was taken, however late it is keyed (owner, 2026-12-10): one keyed after its month is closed corrects that month, whose statutory schemes are worked out on it, and the next run carries the difference tagged with that month. Which month takes a day is worked out from the calendar and the months before it, never from who paid it, so working the months out in order takes each day once (owner, 2026-12-03, 2026-12-23).
- An "incentive (OT)" paid outside attendance is an ad hoc entry on the `INCENTIVE_OT` row. In Malaysia it is EPF, SOCSO and EIS wages, and PCB taxes it in the month as additional remuneration. Attendance overtime excludes incentive hours; the roster's planned overtime is cleared on those days.
- The salary listing export reads saved payslips: one column per catalogue item and party, in stable order along the subtotal chain, with signed corrections combined in that column. Gross, tax withheld (CP38 included), net and employer costs use saved totals. A line-details sheet keeps each line's own period, quantity, direction and subtotal. Exporting neither prices a line again nor changes the payroll engine. The export names no jurisdiction's catalogue codes (owner, 2026-11-16).

### Holidays

- A `holiday` is the company's day. With `employee_id` set it is that person's alone: the day they keep the holiday when their shift put it on another date (a night guard whose holiday shift starts as the holiday ends). The run reads it for that person only; company calendars leave it out.
- Contract normal hours come from the contract; where 7.5 hours a day is normal, a 9-hour shift has 1.5 hours beyond normal. In Malaysia, holiday work is two days' wages within normal hours plus 3× the hourly rate beyond. An employer on its own hour (`overtime_hour_basis` `CONTRACT_WEEKLY`) pays the clocked shift hours within normal hours × 2 × that hour where it is at least the Act's two days at monthly ÷ 26, otherwise the Act.

### Ledger and balance

- The ledger moves three ways only: **posting**, when a leave, claim or ad hoc entry declaring accounts is written, or when a run closes; **sync**, when an entitlement may have changed (a contract or fact, an entity, a new law, a period ending); and **HR's manual adjustment**. One service writes it.
- A ledger row is written only with its record, and for a record held for approval only in the approving decision's own statement. If the ledger cannot move, the approval does not pass.
- No write holds a lock across statements. No interactive transaction.
- Loans stay out: a loan and its repayments are their own record. Workplace cases never move a balance.
- Append-only. An amount is never negative. An edited record posts the difference and a deleted one the inverse.
- `employee_balance` is one row per person, the ledger's projection keyed by family, code, period and measure: accumulated values and entitlements only. No notes, flags, dates or guards.
- The balance holds leave and claims, and what an ad hoc row's own accounts declare. Pay is not in it: a run reads earlier months from the records and the closed payslips (owner, 2026-12-23). The period is in the key: a new year is a new key, nothing closes, and old periods leave through dated entries.
- The invariants and the way forward and back for each act are in [corrections and integrity](0007-corrections-and-integrity.md).

### Linear computation and subtotals

- One chain per law: no stages, phases or branches. The first subtotal opens with base pay; each later one is the previous plus its lines; statutory schemes run in `depends_on` order; checkpoints rebuild with the statutory lines and the last is net pay.
- A subtotal is a checkpoint used by catalogues and may be any figure. Separate pay with subtotals, never by inspecting lines.

### Jurisdiction settings and lookup

- A jurisdiction's law captures behaviour for the jurisdiction. A change of law is a dated patch: the first change holds the whole law, each later one only what changed from its date, and the law on a day is the changes dated on or before it, applied oldest first.
- Seed from **December 2025**, each change dated the day a change in law took effect. A change already enacted with a later date of effect is seeded in advance as its own change from that date (owner, 2026-11-13).
- Nothing in a law has an id: an entry names its catalogue row by code, a catalogue row its subtotal, a subtotal its predecessor. Pickers list the rows of the law in force on the day.
- `lookup` holds only shared tables and constants, each with a declared shape. A row's local lookup wins. A value read by one row lives on that row.
- One typed `conversions` block declares `day`, `hour`, `proration` and `rounding`, and `back_pay` where later-signed terms are assessed in the signing period (`true` keeps each item's own subtotal; a subtotal code posts them at that subtotal). The engine computes the day and hour rates once per run; a row never derives its own.
- A law that ties a contribution to a work pass reads `terms.work_authorisation_expires_on`, the day a foreign worker's pass ends, an extension included.
- One typed `deduction_cap` block holds the statutory cap on a month's deductions: `share` of the wages, `exempt_codes` that never count (statutory withholdings, deductions the statute leaves out, `PRORATED`, `RECOVERY_CARRIED`), and an optional `raised` share for the months that repay one of its `codes` (Malaysia's approved housing loan, 75%). It is the one place the cap is configured: the rule that blocks closing a run and the effect that raises its review task read it, and so does every input (owner, 2026-12-08). A loan instalment or an ad hoc deduction is refused, on the server and in its form by the same check (`firstBreach`), when it takes its stint's month past the cap of the monthly wage the contract in force agrees; a stint paid by the day or the hour agrees no month and meets the cap when its run is closed.

### Registered rules and effects

- A rule validates on an event. When a run is closed, a failing registered rule (such as the monthly deduction cap, `deduction_cap`) blocks it. HR changes the person's deductions or loan inputs for that month, the draft follows, and it is closed (owner, 2026-12-08). A correction of a closed month that takes back more than the cap stops the run the same way: HR spreads it by hand, never the run (owner, 2026-12-08). The cap counts what is deducted from the wages earned: the proration that sets those wages, and a recovery carried in from an exempt final month, are not deductions. An effect is a side effect of one, and a check on a finished payslip is an effect that raises an obligation.
- Reads happen once, up front, for the whole batch, never per payslip.
- A rule or effect states what it does in a human `description`; `references` stays the law, article and quote.

### Payroll run and pay groups

- Two kinds, and these are their names: **on-cycle payroll** and **off-cycle payroll**. `payroll_run` is thin: on-cycle takes the cycle, the entity from page scope; off-cycle takes who and what it is for.
- A `pay_group` is one payroll of a company: its name and its schedule (frequency, pay days, cutoff). Every schedule is a group; the company carries none. A person's terms name their group (a move is a terms row from the first of a month), and a run is for one group: company, group, cycle. Its attendance window, pay date and "a later cycle has run" are that group's. A company with one group needs none named. A group that has a closed run keeps its frequency: its name, pay day, cutoff and non-working days may be corrected, and the next run pays the difference (owner, 2026-12-24). A new frequency, or a schedule that changes from a day, is a new group, and people move to it by terms rows from the first of a month.
- Off-cycle pays named ad hoc entries and bonus runs, with one-off lump sums such as severance. Like every run it also carries what closed months owe the people it pays, which is how someone is put right before the next on-cycle run. Recurring items are on-cycle only: a tax instalment, zakat, rent, benefit in kind, allowance or overtime never runs off-cycle. Only ad hoc rows carry `off_cycle_eligible`; statutory schemes always apply.
- Everything else derives from the pay group's schedule, cutoff day and the law in force; none of it is typed. `pay_date` is the day the schedule pays, and the calculation reads it. The date people see is the moment the run was closed; it shows only then and is never typed.
- A run is `PREPARING` while it is worked out, `DRAFT` once it is, and `CLOSED` when HR closes it. Closing is per run, oldest month first. A payslip has no status, and is read-only once its run is closed (owner, 2026-12-23).
- A draft can be deleted at any time, and nothing is left of it. A closed run is never edited or deleted; what it priced is corrected at its source. The latest closed run of a pay group may be reopened while no task its close raised has been ticked off; reopened, it is worked out again and may be deleted.
- A skipped on-cycle period cannot run behind a closed one. A run waiting for approval to close stands still, and until it is decided no other run closes for the same people.

### Configuration ownership

- Every value has one owner. Read by one row, it lives on that row; settings hold shared rate tables only.
- No variable allowances. An allowance is the agreed flat amount on the contract or a catalogue rule that computes it, never typed per payslip. `conversion` and `eligibility` are the pricing rule. A conversion reading `terms.allowances.<CODE>.amount` is a flat agreed amount, and the contract editor offers only those rows. The run prices every row through eligibility; no flag.
- The row declares `include_in_rate` when the law counts it in the wage a day or hour rate divides.
- No constant hoisting: a constant read by one formula lives with that formula or on its row.
- A catalogue row keeps its program with a declared boundary: one input root set, one output type. Saving the law checks the roots and that every `lookup` value a formula reads exists; the run decodes the output. Expressions are JavaScript with one checker. `reads` values are explicit `{ var: ... }` or literals, never bare `ctx.` strings.
- Statutory parameter declarations are flat: no `facts`, `term_facts`, `exit_facts` or `elections`; `statutory.<SCHEME>` and `events[]` stay nested. A field exists only because a formula reads it or the salary listing shows it.
- The ledger period is a typed template and the measure a typed union; the write boundary refuses an unknown code.

### Screens

- A catalogue row's identity is `code` plus `description`. Saving a value of the law asks one question: was it always so, or does it change from a date?
- All top-level settings sections are tabs (general, lookup, catalog, registered rules, registered behaviour, change log) with `More` only for overflow. The sidebar highlights the active child, never the group.
- The catalog tab lists each family's rows, the subtotals last; a row opens its own editor.
- The profile is one screen with vertical sections. Face enrolment sits inside Profile; two columns where width allows; a nested vertical tab rail.
- Selection is visible. A leave half-day is filled when selected, dimmed and blocked when unavailable. The leave, claim, ad hoc, loan repayment, roster day and holiday forms, and a change to a person's terms, parameters, dependants or stint, ask before a save that reaches a closed month. The payslip groups carried lines under "Adjustments for earlier periods".

### Simplicity

- Thin and light: delete before adding, prefer the existing mechanism. About 80 people stay under 2 s of CPU, on the fewest round trips. A run goes through its people in steps of 240 months each, one person's months always together, and writes only what came out differently.
- A step reads once: everything its people's months need, before any payslip. Each payslip is one linear computation that reads and evaluates nothing twice.
- A late claim or ad hoc entry dated in a period that paid the person nothing is priced by the next run, as is a cash-out entry nobody has paid. One dated in a period the person was paid for is that period's: carried, and tagged with it. A roster day, a leave day or an instalment may be dated in a closed month; missed attendance and overtime found after its month is closed are keyed on their own roster day.
- Closing marks the entries it paid in one write: leave, claim, ad hoc and loan repayment (the repayment, not its loan). The mark says which run paid the entry; it does not lock it, and no calculation reads who paid a row. Effects work in bulk: one read per batch, one write per effect.
- Seed expressions are read by customers: statute citations, never working notes.
- Tests prove mechanisms with agnostic fixtures; they do not certify a country's figures.

## 1. The idea

Everything the system knows about the law lives in **catalogues**, inside the jurisdiction's law, which changes by date. Everything that is true of a person lives on their profile and their **employment**: one stint with one company, with what was agreed and what the law is told of the person in rows that change by date. Everything that happens once is an **entry** against a catalogue row. A payroll **run** reads these and works through one straight calculation, from pay down to net pay. The **ledger** records every movement of leave and claims, and the **balance** holds what they add up to. A **rule** checks a write, and can stop a run from closing; an **effect** raises a task after a write. A mistake is corrected where it was recorded; a closed payslip is never rewritten, and the next run pays the difference.

Three owners hold everything:

| Owner         | What it is                                                                                                    | Where it lives                                    | Who changes it                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| The law       | One law per jurisdiction, changed by dated changes: catalogues, subtotal chain, conversions, rules, effects   | `seed/public/jurisdiction/**`, then the workspace | HR, by editing the law or confirming a researched change |
| The company   | The entity, its dated changes and pay methods, its pay groups, holidays, shifts, and each person's employment | The workspace's records                           | HR                                                       |
| Template code | The models, the payroll engine, the ledger service, automations, policies and pages                           | `src/`                                            | Engineers, within section 0                              |

The template code holds no country's rate, threshold or formula. A country's behaviour is data in its law.

## 2. The data model

```mermaid
flowchart TD
  person[employee_profile<br/>the person] --> employment[employment<br/>one stint, its dated terms<br/>and statutory parameters]
  entity[entity<br/>the company] --> change[entity_change<br/>dated, pay methods]
  entity --> group[pay_group<br/>one payroll and its schedule]
  law[jurisdiction, jurisdiction_change<br/>the law on a day] --> rows[catalogue rows, subtotals,<br/>rules and effects]
  employment --> entries[entries<br/>leave, claim, ad hoc,<br/>loan repayment, roster day]
  rows --> entries
  employment --> run[payroll_run<br/>one pay group, one cycle]
  change --> run
  group --> run
  rows --> run
  entries --> run
  run --> payslip[payslip<br/>one per person]
  payslip -- closed: what was paid --> run
  payslip -- closed: leave it gave or settled --> ledger
  entries -- posting --> ledger[ledger_entry<br/>append-only]
  employment -- sync --> ledger
  rows -- sync --> ledger
  ledger --> balance[employee_balance<br/>one row per person]
  ledger -- HR's manual rows --> run
```

Every fact has one owner. A value is read from its owner; it is not copied into a second model.

| Owner                                 | Owns                                                                                                                                                                                               | Does not own                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `jurisdiction`, `jurisdiction_change` | Legal definitions, statutory schemes, conversions, rounding, the tax year                                                                                                                          | Employer operating hours, agreed pay                                     |
| `entity`, `entity_change`             | Name, representative, address, bank, time zone, the jurisdiction code, who hears of a late clock-in; by date, pay methods and the statutory data the law asks of a company, registrations among it | Employee pay terms, any pay schedule                                     |
| `pay_group`                           | One payroll of a company: payment schedule, non-working weekdays, cutoff day                                                                                                                       | Anything else about the company                                          |
| `employee_profile`                    | Name, contact, documents, login, face enrolment, date of birth, identity number, gender, birth city, bank                                                                                          | Anything that changes by date                                            |
| `employment`                          | One stint with one company: employee number, first and last day, credited service, how it ended, dated events                                                                                      | What was agreed, what the law is told                                    |
| `contract_terms`                      | By date, what was agreed: engagement, rate and its unit, normal hours and days, agreed allowances, shift pattern, pay group, whether every stint counts as service, and the day it was signed      | Statutory law                                                            |
| `statutory_parameters`                | By date, what the law is told of the person: residency, work pass, marital status, nationality and the fields the law's employee statutory parameters declares                                     | Agreed pay                                                               |
| `dependant`                           | One member of a person's family, true from its first day to its last                                                                                                                               | Counts and flags a scheme reads: they are worked out                     |
| Catalogue rows                        | Eligibility, conversion, target subtotal, lookup and the role fields its family declares                                                                                                           | Employee-specific amounts                                                |
| Catalogue entries, `roster_entry`     | Dated employee activity and its evidence                                                                                                                                                           | Pay calculation results                                                  |
| `ledger_entry`, `employee_balance`    | Posted movements of leave and claims, and what they add up to                                                                                                                                      | Pay and statutory totals: they are worked out from the months            |
| `payroll_run`, `payslip`              | Run state, coverage and pay date; each person's totals and the breakdown as calculated                                                                                                             | What a month should pay: every run works that out again from the records |
| `obligation`                          | A task or reminder raised by an event, with its state; on a yearly filing task, the year's tax figures as the server worked them out and the details HR gave                                       | Money or balances; what was filed, which is each `tax_filing` archive    |

A person, a company and a law have no lifecycle: a plain field is edited in place, and a dated row is added, edited, moved or deleted ([dated changes](0011-dated-changes.md)). Each model's fields and write rules are in [the model specification](0002-model-specification.md); stints, transfers and exits are in [transfer semantics](transfer-semantics.md).

### One owner per fact

Before a field is added, five questions decide whether it has a second owner. A "yes" is a design defect.

1. Can two models, two settings keys, or a model and a settings key answer for it?
2. Can it disagree with another field? Then one of them is derived.
3. Does one switch answer more than one independent question?
4. Would renaming the thing it names break it silently (a field named by a string)?
5. Can the type hold a combination that cannot run?

| Fact                                                   | Owner                                                       |
| ------------------------------------------------------ | ----------------------------------------------------------- |
| What was agreed: rate, hours, allowances               | `contract_terms`                                            |
| What the law is told of a person                       | `statutory_parameters`                                      |
| How this law converts: day, hour, proration, rounding  | The law's `conversions` block                               |
| Whether an allowance is in the rate a day or hour uses | That `allowance_catalog` row (`include_in_rate`)            |
| Whether an allowance line follows absence              | That row's `conversion`, by reading `ctx.paid_share`        |
| What one catalogue row pays or decides                 | That row's `lookup`                                         |
| A rate table read by many rows                         | The law's `lookup`, with a declared shape                   |
| Which period a checkpoint or scheme counts in          | That `subtotal` or statutory row (`balance_window`)         |
| What a month should pay                                | The records, worked out again by every run                  |
| What was paid for a month                              | The closed payslips                                         |
| Which run paid an entry                                | The entry's `payroll_run_id`: shown, read by no calculation |
| Which period a payslip line belongs to                 | The line's `period`; empty is the payslip's own             |
| How back pay from later-signed terms posts             | `conversions.back_pay` in the law (`true` or subtotal)      |

Write-time law validation (`src/data/model/jurisdiction/service/configuration.ts`, on the shape in `src/service/contracts/io.ts`) guards part of this: a law holds no key its shape does not name, and no formula reads a value, a subtotal or a statutory parameter that nothing holds. Whoever writes the law checks the rest: that every key has a reader, and that no value is held twice.

## 3. The law by date

A law is one `jurisdiction` row (`code` such as `MY` or `SG`, name, currency, time zone, tax year start) and its `jurisdiction_change` rows. A change has a `jurisdiction_code`, an `effective_from` and a `law` document keyed by family, then row code, then field.

- The first change holds the whole law: `conversions`, `ledger`, `deduction_cap` where the statute caps a month's deductions, `lookup`, `work_regions`, the two statutory parameter declarations, the subtotal chain, the nine catalogue families, registered rules and registered effects.
- Each later change is a patch: only what changes from its date. A field or a row set to `null` is removed. A row's `lookup` is patched key by key: a change names only the keys it changes, and a key set to `null` is removed. Anything else, a table inside a lookup key, a list of citations or an expression, is replaced whole.
- The law on a day is the fold: the changes dated on or before it, applied oldest first (`src/service/dated/+service.ts`, `src/data/model/jurisdiction/service/law.ts`). A day before the first change answers to the first change.
- Nothing in a law has an id. A catalogue row names its subtotal by code (`subtotal`), a subtotal its predecessor (`previous`), and an entry its catalogue row (`catalog_code`).
- The seed starts on 1 December 2025. Each later change is dated the day a change in law took effect.
- A change already enacted with a later date is seeded in advance, as its own change from that date. It is not in force until its day.
- A change may be edited, moved or deleted. A value wrong since it was set is corrected on the change that set it, and every later day follows.

```mermaid
flowchart LR
  c1[First change<br/>2025-12-01<br/>the whole law] --> c2[Change<br/>a patch from its date]
  c2 --> c3[Change<br/>enacted, dated ahead<br/>not yet in force]
  research[Research finds<br/>a new change] -. HR confirms the finding .-> c4[Change<br/>in force from its date]
```

### How the law is chosen for a date

| Reader                                | Law it uses                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A payroll run                         | The law of the entity's jurisdiction code on the run's pay date. It reads only that law's rows                                                                      |
| The pay date itself                   | On-cycle: the day the pay group's schedule pays that cycle. Off-cycle: today, until the run is closed                                                               |
| A terms or parameters row being saved | The law in force on the row's date and on each later change date of its stint (normal hours and days, work region, registered rules; the parameters a law declares) |
| An entry being keyed                  | The catalogue row picked, from the law in force on the day                                                                                                          |
| An entry in a later run               | The row of the entry's `catalog_code` in the law the run prices on                                                                                                  |
| An earlier month, worked out again    | The law as it stands now on that month's pay date, so a change corrected or dated back applies                                                                      |
| HR's manual balance row               | The law in force for the person on the row's date                                                                                                                   |
| The entitlement sync                  | The rows in force on the day it runs. A change dated later syncs on its day                                                                                         |

A run refuses when no law is in force on its pay date. A run and a payslip store no reference to the law: the pay date names it.

### How the law changes

1. HR edits a value in Settings. Saving asks one question: was it always so, or does it change from a date? "Always so" corrects the change that set the value. "From a date" writes a patch on that date.
2. The `statutory_research` automation reads official sources for every jurisdiction the workspace holds, whether or not a company uses it, and files what it finds as a `statutory_finding` in state `PROPOSED`, with its dated `jurisdiction_change` rows, each naming the finding. What still lacks a date, a figure or a text stays a memo until it is published: a proposed finding that names what is `missing`.
3. A person verifies the finding. Confirming it needs an official https source, its quoted text, and its changes drafted. A finding that needs the template extended cannot be confirmed as data.
4. A change that names a finding is in force only while that finding is `CONFIRMED`. Confirming puts its changes in force, each from its date. Rejecting takes them out.

Every write to `jurisdiction_change`, and every finding moved into or out of force, is checked on the folded law at the change's date and at every later change date:

- The law has its one shape, `LawBlocks` and `LawRows` in `src/service/contracts/io.ts`: a block, a family or a row field the shape does not name is refused, and so is a value outside a closed set. One refusal names every such problem on every day the write reaches, by row and key, so one edit clears them. A row's `lookup` stays open, but for the keys the code reads by name.
- Expressions hold only what a run can work out, and read only what their row is given: their family's context roots, the subtotals before them, the schemes they depend on and the reads they declare.
- The subtotal chain is linear, and every row posts to a subtotal of the law.
- Statutory dependencies are acyclic.
- Every value a row's formulas read from `ctx.lookup` is there, on the row or in the law's shared lookup; one read with `get` or tested for absence may be missing. A wrong type is not caught until a run reads it. A leave share is 0 to 1, and the conversion arms agree.
- Every statutory parameter a formula reads is one the law declares, and the marital status a leave row asks for is one the law's `marital_status` parameter lists. A row the write leaves as it was is not held for what the law already left undeclared.
- The first change stays the first.
- No catalogue code is removed while an entry dated in that span names it.
- Once a company under the law has a closed run, no subtotal that pay lines stand under is renamed, removed or moved in the chain. A subtotal only formulas read may move.

Only the laws a write touches are checked. A stored law that holds a key the shape does not name is named by its next edit, and an edit that takes the key away passes.

The entitlement sync follows the write: at once for a change in force today, otherwise on its day. The open payroll runs of the companies under that law are worked out again by themselves, and so is every closed month they go through.

A `jurisdiction` keeps its currency once a run is closed under it.

What each seeded jurisdiction holds, change by change, is in [statutory coverage](0009-statutory-coverage.md). How to author a law is in [the seed specification](0003-jurisdiction-seed-specification.md).

## 4. Catalogue rows

A catalogue row describes how one thing behaves: one leave type, one allowance, one statutory scheme. Every row carries `code`, `description`, a `lookup` (the statute's numbers), `references` (the law, article and quote) and, where it produces a pay line, the `subtotal` it lands on, named by code.

| Family         | Has entries           | What a row declares                                                                       | Pay line                                | Ledger                                       |
| -------------- | --------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------- |
| Allowance      | No                    | `eligibility`, `conversion`, `include_in_rate`                                            | Cash to the employee                    | None                                         |
| Overtime       | No (reads the roster) | `eligibility`, `conversion`, `direction`                                                  | Cash to the employee                    | None                                         |
| Statutory      | No                    | `kind`, `depends_on`, `eligibility`, `employee_amount`, `employer_amount`                 | Employee deduction and employer cost    | None                                         |
| Leave          | Yes, in half days     | Entitlement in `lookup`, `paid_share`, `payout`                                           | The unpaid part of a day; days paid out | `leave/<code>/…/used`, `entitled`, `carried` |
| Claim          | Yes                   | `conversion`, optional `eligibility`, optional `annual_limit`                             | Reimbursement                           | `claim/<code>/…/used`, `limit`               |
| Ad hoc         | Yes                   | `eligibility` (checked at save), `conversion`, `direction`, `party`, `off_cycle_eligible` | `ADD` or `DEDUCT`, employee or employer | Only what `lookup.accounts` names            |
| Loan           | Yes, with repayments  | Optional `eligibility`, checked when a loan is saved                                      | Recovery of each instalment             | None: loans stay out of the ledger           |
| Work event     | Yes (`work_event`)    | The event type                                                                            | None                                    | None                                         |
| Workplace case | Yes                   | The case type and the inputs it requires                                                  | None                                    | None                                         |

Notes:

- Only ad hoc rows state a `party`. They and overtime rows state a `direction`. `party EMPLOYER` is employer cost and never enters net pay. A `conversion` that answers below zero flips its entry's line.
- A leave entry is a list of dated half-day slots (`AM`, `PM`). Its quantity is the number of slots ÷ 2. A row that counts in hours takes half the agreed normal day for each slot.
- A claim on a row with a yearly limit pays what the limit leaves, in the order of the claims' own dates (on one day, by id). The ledger holds the whole claim.

Each family may read only its declared context roots, listed in [the model specification](0002-model-specification.md#10-expression-context). An expression is a deterministic JavaScript function body with an explicit return, run by a bounded interpreter. A missing value is unknown, never zero. There is no database access, no clock and no undeclared call.

## 5. What the engine computes and what catalogues declare

| The engine (template code)                                                                        | The catalogue (law data)                                          |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Which stints, entries and roster days a month takes                                               | Who a row applies to (`eligibility`)                              |
| `month_wage`, `day_rate`, `hour_rate`, calendar and working days, once per set of terms and month | Which basis converts a month to a day and an hour (`conversions`) |
| Joiner and leaver proration, absences, the unpaid part of leave                                   | The proration basis and each leave row's `paid_share`             |
| Walking the subtotal chain in order; adding each row's lines to its subtotal                      | The chain itself and each row's `subtotal`                        |
| Statutory order from `depends_on`; refusing a cycle                                               | Each scheme's amounts and what it depends on                      |
| Rounding by the law's mode and scale                                                              | The mode and scale                                                |
| Below zero: refund line or stop at zero                                                           | `lookup.below_zero: 'REFUND'` on the row whose statute repays     |
| Overtime awarded from the plan and the clock                                                      | The multiples, and how a day type is paid                         |
| Working each closed month out again and paying the difference                                     | Which period a checkpoint counts in (`balance_window`)            |

The engine is one pure pass per person and month. It reads nothing beyond its input and writes nothing. A closed month, a month still open and the run's own month go through the same pass.

What does not change within a run is worked out once: each expression is read once (`formulaOf`), each clock time of a zone once (`clockAt`), the law decoded once with its rows and their lookups, holidays indexed by date (`indexHolidays`), the day and hour rate of each set of terms once a month (`enrichWorkDays`), and the catalogue maps. A read's decimals become numbers in one pass that copies only what it changes (`jsonValues`). A roster day's intervals are counted in epoch milliseconds. `attended` reads a day's hours for payroll and for the overtime report alike; only payroll prices them.

### Conversions

Each law declares one typed block:

- `conversions.day`: `CALENDAR_DAYS` (the month's calendar days), `WORKING_DAYS` (its ordinary working days), `YEAR` (monthly × 12 ÷ (52 × contract days a week)), `YEAR_REST_DAYS` (× 12 ÷ (365 − 52 × rest days)), `HOUR` (the hour rate × contract hours a day), or `FIXED` with its `days`: a number, or a formula over `ctx.subject` and `ctx.lookup` where the law's figure depends on the person or the company.
- `conversions.hour`: `CONTRACT_HOURS` (day ÷ contract normal hours), `CONTRACT_WEEKLY` (monthly × 12 ÷ (52 × contract hours a week)), or `FIXED` with its `hours`, stated the same way.
- `conversions.proration`: `CALENDAR_DAYS`, `WORKING_DAYS` or `DAY_RATE`. `DAY_RATE` prices each missed day at `ctx.day_rate`, whether it is leave, an absence, a joiner's missing day or a leaver's.
- `conversions.rounding`: `{ mode, scale, day_rate }`. The mode is `HALF_UP`, `HALF_EVEN`, `UP`, `DOWN` or `TRUNCATE`; the scale is 0 to 12. `day_rate` is `RATE` (the default: the day rate is rounded before it multiplies the days) or `AMOUNT` (only the amount is rounded). Singapore and the Philippines use `AMOUNT`.
- `conversions.back_pay`: optional, `true` or a subtotal code of this law. Set, a terms row signed after periods it reaches pays what it adds for them as back pay of the period it was signed in, line by line on each item's own catalogue (`back_pay_period`): `true` keeps each item's own subtotal (Malaysia, the Philippines), while a subtotal code (e.g. `ADDITIONAL_WAGES` in Singapore and Indonesia) posts all prior-period arrears there. Left out, a row applies from its date.
- `conversions.paid_holidays_on_approved_unpaid_leave`: optional. `true` keeps the public holidays of a period wholly on approved unpaid leave paid, but for one beside an absence (Malaysia).
- `ledger.ytd_scope`: `JURISDICTION` or `EMPLOYER`. `EMPLOYER` restarts pay and statutory totals when a person changes employer.

The terms state the rate as `MONTHLY`, `DAILY` or `HOURLY`. A daily or hourly rate already is its day or hour. On an overtime row, `ctx.hour_rate` is the higher of the jurisdiction's hour and the employer's `overtime_hour_basis` hour.

### The chain

1. **`BASIC`** is base pay from the terms in force: the monthly salary, the daily rate × working days, or the hourly rate × ordinary hours.
2. **`PRORATED`** takes off days not employed and absences.
3. **`PAID_BASIC`** takes off the unpaid part of leave: each slot's `(1 − paid_share)`, posted as a line under the leave row's own code (`NPL`, or a row that pays part of a day). Paid leave creates no line. Where the terms set `dock_undertime`, unworked shift minutes come off here too, as one `UNDERTIME` line.
4. **Each later subtotal** is the one before it plus every line whose row points at it: allowances, overtime, claims, ad hoc entries, cash-outs, back pay.
5. **Statutory schemes** evaluate in `depends_on` order. Each sees only completed subtotals and earlier schemes.
6. **The last subtotal is net pay**, after deductions and loan recovery.
7. **Differences for earlier periods** are added last: each line tagged with its `period`, and "Recovery carried forward" where they would take net pay below zero.

An allowance takes the same share as the salary when its conversion reads `ctx.paid_share`; otherwise it pays whole.

### Month-to-date and year-to-date

A month reads the totals of the months before it. They are added up as the run works those months out again; no payslip posts them. Each payslip adds its checkpoints and its schemes to the tax year of its pay date, and also to the pay month where the row declares `balance_window: MONTH`. An ad hoc entry whose row names a statutory total in `lookup.accounts` adds to it on its own date. A formula reads them as:

| Read                                  | Holds                                                           |
| ------------------------------------- | --------------------------------------------------------------- |
| `ctx.balances.ytd`                    | This tax year's pay totals                                      |
| `ctx.balances.statutory_contribution` | This tax year's statutory totals                                |
| `ctx.balances.month`                  | The pay month and the twelve before it, as `<pay month>.<code>` |
| `ctx.balances.years`                  | Each tax year worked out, by the year it starts in              |

`jurisdiction.tax_year_start_month` sets the year. The first month of a new year, a new jurisdiction, or a new employer under `ytd_scope: EMPLOYER` reads an empty year.

Where a statute fixes an amount on the month's total, a month's runs are one month: the formula reads what earlier runs of the month paid and charges the rest. So a bonus owes the same inside the on-cycle run or off-cycle, before or after it.

## 6. Ledger and balance

`src/data/model/employee_profile/employee_balance/service/` is the only writer of `ledger_entry` and `employee_balance`.

Every value has a four-part key, `<family>/<code>/<period>/<measure>`:

```text
leave     / ANNUAL_LEAVE  / MY.S.2026-03-05 / used
claim     / MEDICAL_CLAIM / MY.Y.2026-01-01 / limit
statutory / SSS.employee  / PH.M.2026-06-01 / paid
```

The last one is posted only by an ad hoc entry whose row names that total. A run adds pay and statutory totals up under the same keys, in memory.

Measures are `entitled`, `carried`, `used`, `limit`, `total` and `paid`. A period is `<scope>.<letter>.<window start>`. Scope is the jurisdiction code, with the entity added for pay and statutory totals under `ytd_scope: EMPLOYER`.

| Window       | Letter | Used by                                                 |
| ------------ | ------ | ------------------------------------------------------- |
| Year         | `Y`    | Tax year, calendar-year leave, yearly claim limits      |
| Month        | `M`    | Month totals                                            |
| Service year | `S`    | Leave by anniversary, with an optional offset in months |
| Block        | `B`    | A fixed block of months of service                      |
| Event        | `E`    | Leave opened by a dated fact of the person              |
| Lifetime     | `L`    | A grant for the whole of service                        |

What is left is never stored: `entitled + carried + limit − used`. A row with no figure has no limit.

A ledger row is `balance_id`, `operation` (`ADD`, `DEDUCT`), `account`, `code`, `period`, `measure`, `amount` (never negative), `unit`, `effective_on`, `source` and an optional `note`. `source` is plain text such as `leave_catalog_entry:<id>`, so a movement outlives what caused it.

### Three ways in

| Way               | When                                              | Source                                    | Moves                                                                                                              |
| ----------------- | ------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Posting           | A record is written, or approved                  | Leave entry                               | `leave/<code>/<period>/used`, per half day                                                                         |
|                   |                                                   | Claim entry                               | `claim/<code>/<period>/used`, the whole claim                                                                      |
|                   |                                                   | Ad hoc entry with accounts                | What `lookup.accounts` names                                                                                       |
|                   | A payroll run is closed                           | Its payslips                              | `leave/<code>/<period>/entitled` for overtime taken as time off, `used` for days paid out or taken back at an exit |
| Sync              | An entitlement may have changed                   | The catalogue rule and the person's facts | `leave/<code>/<period>/entitled`, `carried`; `claim/…/limit`                                                       |
| Manual adjustment | The HR controller keys it on the employee profile | `manual:<id>`                             | `leave/<code>/<period>/entitled` or `claim/<code>/<period>/limit`                                                  |

Each source says what it should have posted, and the service writes only the difference from what it has posted. So repeating any posting or sync writes nothing, an edit writes the difference, and a deleted record's movements are inverted exactly. A movement and the balance it moves commit as one write. Every balance move is guarded by the balance's revision, so two writers cannot lose an update.

### Entitlement sync

The `ledger` automation works out what each person is owed for each leave or claim row and posts the difference from what it posted before. Days already taken stay taken:

```text
EVENT                         APPLIED   DIFF   TAKEN   LEFT
Joins, entitled to 14            14     +14      0      14
Takes 3 days                     14       –      3      11
The law raises it to 18          18      +4      3      15
The law lowers it to 16          16      −2      3      13
```

What starts it, how it wakes itself on the day a figure moves, each rule key, carry, leave a dated fact opens, and how a leave request is checked: [leave entitlements](0014-leave-entitlements.md).

### Old periods

Sync takes old periods off the balance through dated movements: a month's figure more than thirteen months back, and a year or service window that began before 1 January three years ago. Blocks, events and lifetime grants stay. The ledger keeps every row. A run reads only HR's manual rows of it and works the rest out from the records, so a closed month still comes out the same.

## 7. Rules, effects and tasks

- A **registered rule** validates a write. It names a target model, the events (`create`, `update`, `delete`), its declared reads and a validation expression. It runs inside the target model's write. Which failing rules warn and which refuse is below.
- A declared read (`reads`) names a model a rule may read and a key to find its rows by (`src/data/model/jurisdiction/service/rule_reads.ts` lists both): a stint, a person, a company, a run or an occurrence key, by `eq` or `in`. A law that declares a read with no key is refused when it is written. Every declared read of a batch is one typed request, and each rule's own `where` then picks its rows from the answer.
- Every other read in the source is a typed literal over a model's named query, and none filters through a relation its query does not declare. A calculation never works on a cut page: `queryRows` (`src/service/reads/io.ts`) refuses rows past a read's `limit`, and a read that may outgrow one goes page by page (`restOf`). A payroll run reads its companies in one request and everything on record about its people in another, a page of people at a time (`service/run_loader.ts`). The entitlement sync reads up to 40 people at a time.
- For now a registered rule warns and does not refuse (owner, 2026-11-15), except on a run being closed, where a failing rule such as the monthly deduction cap refuses (owner, 2026-12-08). Elsewhere the write stands, a roster day keeps the rule's code in its `findings` (the month board shows it), and any other model's warning is logged by the server only. Closing an on-cycle run before its cycle begins, a hire with no law in force and the ledger's own checks still refuse.
- A **registered effect** runs after a commit. It names a source model, the events (`create`, `update`, `delete`, `exit`), its reads, a condition and an expression that returns the `obligation` tasks to raise or change. It writes nothing else.
- An **obligation** is a task or reminder: entity, optional person and employment, title, `kind`, optional due date, an `occurrence_key` that keeps it to one, and a state. `OPEN → FULFILLED`, `WAIVED` or `SUPERSEDED`; HR may reopen a waived task, the server opens a superseded one again when its fact stands again, and a fulfilled one keeps its record. It posts nothing. A task for what someone who left still owes names the amount.
- **The employment in a rule.** A rule or effect on `employment` runs on a write to a stint, to its `contract_terms` or to its `statutory_parameters`. Its entry is the employment on the written row's day (the stint's first day for the stint itself): on the terms and parameters in force that day, with `effective_range` from the first day those terms stood to the stint's last day. `ctx.before` is the employment as it stood without the write, and is null for a hire. `exit` runs when a stint becomes an exit; its entry is the employment on the last day. A declared read of `employment` answers the stints as they stand on the reading row's own day.
- **The company in a rule.** A rule or effect on `entity_change` reads, as its entry, the folded company on the change's date, with an `effective_range` from that date to the day before the next change. One on `entity` reads an update of the company's own fields. Every other rule reads the company through `ctx.subject.employer`, as it stands on the row's own day.

The effects of a leave or claim entry, and of a profile, run in the `registered_effects` automation, under the system identity, once the record is not waiting for approval. A check with a deadline ahead, such as a permit or a retirement date, sits on the payslip and runs when its run is closed; its `occurrence_key` keeps it to one task. A run effect looks up its own task by `occurrence_key` before raising it, and what the payslips of a run raise for one duty is one task with the people in its `cases`. So a closed run raises one company task per duty, never one per payslip.

## 8. Automations

All run as the system identity under their declared policy. Each is safe to run again.

| Automation                  | Started by                                                                                                                                                                                                                                                  | What it is for                                                                                                                                                                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ledger`                    | A write to a stint, its dated rows, a dependant, a profile, a work event, a law or a company change; HR moving "Leave counted from"; a run closed or reopened; time triggers on dated rows; its own look-ahead (`ctx.schedule`); 1 January; the HR Manager  | Syncs entitlements, one run at a time. A full scan retires old periods. Each group of up to 40 people schedules its next change within a year. A targeted sync can advance the next full scan.                                                           |
| `payroll_calculation`       | A new run; a write to anything pay is worked out from (`payroll_run/service/inputs.ts`), gathered for 10 seconds; a run closed, reopened or deleted; a request to close or reopen turned down; a pass not heard of for 15 minutes. Nobody starts it by hand | Works out the runs that are not closed, one at a time, for the people the change can reach: a page of 240 person-months, a pause, the next page. Writes only the payslips that differ                                                                    |
| `payroll_day`               | Midnight in each company's time zone                                                                                                                                                                                                                        | Goes through the company's open runs again: a day that is over is read as it went and no longer as planned, and an off-cycle run pays today                                                                                                              |
| `payroll_closed`            | A run closed or reopened                                                                                                                                                                                                                                    | Looks again at the leave of the people the run paid: what carried from a year the run posted into, and service bands. Deletes the tasks a reopening took back. Its own step, so a law effect that fails stops none of it                                 |
| `registered_effects`        | A leave or claim entry written; a new profile, or its name or address changed                                                                                                                                                                               | Applies the law's effects for records whose writer cannot read the law                                                                                                                                                                                   |
| `late_notice`               | Batched writes (`batch: '0s'`) to a roster day's date, shift or clock, a company's late settings, a shift's hours, a leave day, a holiday; keyed `ctx.schedule` / `ctx.unschedule` deadline                                                                 | Zero-polling attendance alerts: notifies `late_notice_policies` once on late clock-in, reminds the employee and flags `late_notice_policies` once `late_notice_minutes` have passed after an unclocked shift's start today (excluding leave/holidays)    |
| `annual_particulars_notice` | 1 January at 09:00 in each company's time zone. HR can also start it manually for companies in scope.                                                                                                                                                       | Notifies each active linked staff member who has yet to confirm this year, with a link to Employee Self-Service. New starters confirm there during onboarding. Missing logins and addresses no mail reaches raise one HR task per company and year.      |
| `contract_renewal`          | A declarative time trigger on `contract_terms.signed_contract_period.to` (`-60d`, `09:00`, company zone); HR                                                                                                                                                | Raises a renewal task and notifies HR 60 days before a signed contract period ends                                                                                                                                                                       |
| `statutory_research`        | Every Saturday at 03:00 SGT; HR                                                                                                                                                                                                                             | One agent per family (settings, each catalogue, registered rules and effects) of every jurisdiction the workspace holds, all at once up to 16 runs; one agent per family a finding touches drafts its dated changes. Agents write nothing                |
| `statutory_filing`          | A research agent's answer                                                                                                                                                                                                                                   | Files findings, sources and drafted changes, one answer at a time. A change is not in force until a person confirms its finding                                                                                                                          |
| `invitation_profile`        | `sys_user` create/update writes                                                                                                                                                                                                                             | Links an accepted staff invitation to one matching profile or creates a new one. Conflicting matches stay unlinked and notify the HR Managers.                                                                                                           |
| `kiosk_punch`               | The attendance kiosk, once it matches a face or a name is chosen. A page call                                                                                                                                                                               | Records a punch. The kiosk says who and at which company; the server stamps the time, finds the work day in the company's zone and opens or closes the clock on that roster day. A rest day, a holiday or a whole day of leave is answered, not recorded |
| `leave_days`                | The leave form, for the person's own leave or for someone whose company's leave the asker reads. A page call                                                                                                                                                | Answers what leave the person may take and what is left of each, how each day of the month shown stands, what the half days asked take and whether they fit, by the leave entry's own checks. Writes nothing                                             |
| `tax_figures`               | A yearly filing task raised or given details; a run closed or reopened; a write to a profile, a stint or its dated rows, a dependant, a company or its changes, or a law; HR, with Review payroll or Refresh on the task                                    | Works out one employer's year from the closed runs' payslips, the records and HR's details, and stores it on the filing task (`tax_figures`), one run a task. Writes only what differs                                                                   |

`ledger`, `payroll_calculation`, `payroll_day`, `payroll_closed`, `registered_effects`, `late_notice`, `annual_particulars_notice`, `contract_renewal`, `kiosk_punch`, `leave_days` and `tax_figures` hold `payroll_execution`. `statutory_research` and `statutory_filing` hold `configuration_execution`. `invitation_profile` holds `invitation_profile_automation`, the only policy whose writes may link a profile to a sign-in or an invitation; it reads invitations, members and profiles, and writes only profiles. A sync that fails for good raises a task. A run that cannot be worked out stays `PREPARING` and says why on itself (`calculation`). `ledger`, `payroll_calculation`, `payroll_day`, `payroll_closed`, `tax_figures`, `statutory_research` and `statutory_filing` retry a transient failure; a drafting agent reads the official pages its finding cites ([the research pipeline](0012-inner-mechanisms-diagrams.md)).

## 9. Roles and approvals

| Team                                   | Policy (single per team)                         | Apps                              | May do                                                                                                                                                                                                      |
| -------------------------------------- | ------------------------------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Employee                               | `employee`                                       | Self-service                      | Read and update only the linked profile, upload documents and confirm details each year                                                                                                                     |
| Supervisor, Production Manager         | `supervisor` (`extends: ['employee']`)           | Self-service, Work                | Maintain their own profile, see the schedule of their current non-confidential companies and decide its roster changes and its people's leave and claim requests. No other employee profiles or pay records |
| L1 Manager                             | `manager` (`extends: ['employee']`)              | HR Controller, Self-service, Work | Read across all companies, including confidential payroll and obligations. May maintain their own profile. No payment or approval authority                                                                 |
| Team Leader                            | `team_leader` (`extends: ['employee']`)          | Self-service, Work                | The same as Employee, and plan their own company's roster in Work: each day added, changed or deleted waits for the Production Manager. A day of a closed month is HR's to correct                          |
| HQ Payroll HR, Manager (HR Controller) | `hr_controller` (`extends: ['employee']`)        | HR Controller, Self-service, Work | All HR records of non-confidential companies, configuration, loans and payroll runs. With the Entity HR Controller alone: manual balance rows                                                               |
| Entity HR Controller                   | `entity_hr_controller` (`extends: ['employee']`) | HR Controller, Self-service, Work | Operate only explicitly assigned companies, including a confidential company if assigned. Cannot create a company, change the law or assign access                                                          |
| HR Manager                             | `hr_manager`                                     | HR Controller, Self-service, Work | All HR records, configuration, loans and payroll runs. May decide a request in place of its steps                                                                                                           |
| Senior Management                      | None (`policies: []`)                            | None                              | Structural parent team of L1 Manager and HR Manager (grants no access of its own)                                                                                                                           |
| Attendance Kiosk                       | `kiosk` (`audience: 'kiosk'`)                    | Attendance Kiosk                  | Recognise the people of non-confidential companies and ask the server to record a punch (`kiosk_punch`). It writes nothing                                                                                  |

An HR controller or an Entity HR Controller may start `statutory_research`, `annual_particulars_notice` and `tax_figures` by hand. HR Manager may also start `ledger`, `contract_renewal` and `late_notice`. The leave form's `leave_days` may be asked by HR, an L1 Manager and a holder of `requester`, about the people [its own check](0014-leave-entitlements.md#5-taking-leave) allows; `kiosk_punch` by the kiosk alone.

Employee and Team Leader report to Production Manager. Supervisor and Production Manager report to HR Manager. The seeded `employee` policy grants no leave or claim submission. If a team is assigned `requester` (which extends `employee`), the approval route looks up eligible managers in its company. Confidential requests go to HR Manager. A member cannot approve their own request.

| Request                                        | Who asks                                                                        | Steps                                                                 | When it posts                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Leave or claim                                 | A requester or HR for themselves                                                | Eligible manager, or HR Manager for a confidential company            | On the approving decision                                   |
| A roster day added, changed or deleted in Work | A team leader                                                                   | Production Manager or Supervisor in the company, otherwise HR Manager | On the approving decision                                   |
| Closing a payroll run                          | An HR controller or an Entity HR Controller. The HR Manager closes one directly | HR Manager                                                            | On the approving decision                                   |
| Leave or claim keyed by HR for someone else    | HR                                                                              | None                                                                  | In the entry's own write                                    |
| A loan                                         | An HR Controller, an Entity HR Controller or the HR Manager                     | None. Nobody else creates a loan                                      | In the loan's own write                                     |
| A correction of a closed month                 | HR                                                                              | None                                                                  | In the record's own write. The next run pays the difference |

A requester whose team has no parent has no manager: the request is refused, and HR keys it. A requester cannot decide their own request. While a request is pending, nobody changes what it holds: not its approvers, its requester or an administrator. An approver who wants something changed requests changes. Then the requester alone may save, and that save starts the request again at its first step, with no signatures. Someone who is no party to a request sees only the held records they may read. A rejection takes back what the request wrote. The requester alone can withdraw. A payroll run pays only what is approved: an entry approved after its month closed is paid by the next run. A run waiting for approval to close stands still, and until it is decided no other run closes for the same people.

## 10. Code layout

```text
src/data/model/
  payroll_run/service/
    engine.ts               subtotal chain, statutory order, enrichWorkDays
    rates.ts                day/hour/proration basis, rounding, paid_share
    months.ts               every month again: what each should pay less what was paid
    run_calculation.ts      one month priced, full-unpaid detection, exit leave settlement
    run_loader.ts           the companies' and the people's records, and stint stitching
    inputs.ts               what pay is worked out from, and whom a write to it reaches
    closing.ts              what closing checks, marks and posts
    reopening.ts            what reopening checks and takes back
    payslip_breakdown.ts    the breakdown's shape and which lines are wages
    refusals.ts             refusals in a write's own words; whether a closed run answers a filter
    pay_cycle.ts            cycles, pay dates, attendance cutoffs
    exports/                salary listing, overtime report, bank files, shared xlsx_sheet.ts
  obligation/
    service/                tax forms: the year's figures by box, and each form's layout
  employee_profile/
    service/
      person.ts             employment on a day: dated fold, exits, service starts
      dependants.ts         exit task reconciliation & cancelled-exit loan rebuild
    employee_balance/service/
      core.ts               ledger diffs, four-part keys, windows, balance views
      entitlement.ts        leave entitlement rules
      ledger_store.ts       the only writer of ledger_entry + employee_balance (`carry`)
      posting_plans.ts      what a record, a closed run or a sync posts
      entry_postings.ts     entry postings, and a closed payslip's leave
      guards.ts             leave/claim admission checks
      entitlement_sync.ts   batched entitlement sync (`syncAnswer`) & retention
  jurisdiction/service/
    law.ts                  law on a day (cached per reader)
    configuration.ts        law write checks, and what each family's formulas may read (`ROOTS`)
    expressions.ts          bounded JS/BigDecimal expression interpreter & helpers
    registrations.ts        rule & effect dispatch
    registration_context.ts rule/effect subject & context builder
    rule_reads.ts           typed batch reads for declared `reads`
  entity/service/           company.ts (folded entity), holiday_kind.ts
  roster_entry/service/     attendance.ts (scheduled, leaveOffDay, attended), time_evidence.ts
                            (holidaysForDay, dayReading), roster_warnings.ts, roster_workbook.ts
  entry/service/            entries.ts, deduction_cap.ts (and loan_schedule.ts, loan_owed.ts,
                            loan_settlement.ts under loan_catalog_entry/)
  statutory_finding/service/ research.ts
  **/+<name>.sync.ts        file syncs: bank files on payroll_run; the sheets of the entries,
                            holidays and roster (0012, section 11)
src/service/                pure zero-dep services (`+service.ts` + colocated `+verify.tla.ts`):
                            contract_categories/, contracts/ (+ io.ts), dated/ (+ io.ts),
                            deduction_cap/, face_enrollment/, foundation/, hr_access/,
                            law_fold/, payroll_export/, policy_grants/ (+ io.ts),
                            reads/io.ts, workbook_rows/ (+ io.ts)
src/lib/ui/                 shared UI shells, runes stores, formatters and pickers
src/automation/             the automations (section 8)
src/access_control/         policies (backed by src/service/policy_grants/)
src/app/                    HR controller apps, Work, employee self-service, attendance kiosk
```

## 11. Screens

- HR Controller opens on its Dashboard: what waits on the person, being the requests they may approve and, for the chosen company, the runs to close, the open tasks and the proposed law changes. It also holds Entities, People, Events, Payroll runs, Obligations and Settings.
- Settings is one screen for a jurisdiction and a day. Its tabs: General (currency, calendar, conversions, ledger, work regions, statutory parameter declarations), Lookup (the shared tables), Catalog (each family's rows, the subtotals last), Registered rules, Registered behaviour and Change log (the open points research still looks for, and the timeline of the law's changes; research is started from there). Each shows the law in force on the chosen day. A change opens to show what it changed. Saving a value asks whether it was always so or changes from a date.
- Events has three pages: **Payroll entries** (`entries`: Leave, Claims, Ad hoc and Loans, a tab each), **Workplace cases** (`cases`) and **Work events** (`work_events`).
- A table imports and exports its own sheet from its toolbar: each Payroll entries tab (Loans has two, loans and repayments), Workplace cases, a company's Holidays, and the Work board (a plan sheet and a work entries sheet). An import that cannot take a row refuses the file and names the row.
- Payroll runs exports the salary listing and the overtime report, for the runs selected in the table or from the actions menu of an open run's payslips. Only HR and managers are offered them there, and only someone who may close the run, directly or by asking, sees that button. A run being worked out says so, and what is in its way when it cannot be. A payslip lists its own period's lines under the saved subtotal each names, in chain order, each group closed by that subtotal's saved figure, down to net pay.
- Work is its own app: the month board of a company's roster, one row per person and one cell per day. HR and L1 Managers choose among the companies they can read. Supervisors, Production Managers and Team Leaders see only the schedules of their current non-confidential companies. A team leader’s changes require review. A day is changed or deleted on its own record; a day waiting for a decision carries the native approval mark on its cell.
- An employee profile's vertical rail has five tabs: **Profile** (face enrolment first, then contact, particulars, documents, statutory parameters and the family, a table of dependants), **Contract** (the stints, newest first, each a line of time), **Entries** (the person's Leave, Claims, Ad hoc and Loans, a tab each), **Workplace cases** (the person's own), and **Balances** (a balance overview of what is left today, and the ledger where HR adds manual adjustments).
- Dated facts are a line of time, newest first: each change is a row with its day, and opens in place on the facts as they stand from that day, several to a row. A day is written once, on its row; only an edit shows it again, to move it. A change is stored as typed: the facts of one date are one change row, and an emptied value takes the fact away from its day. A stint is named by its company and employee number; the day the person joined is its first change, and holds the stint's own answers (number, credited service, life events); its last day is a row that opens on how the stint ended: the exit's answers, or that it was transferred. A company's pay methods are a fact each. The view has one Save. **Hire** or **Rehire**, **Transfer** and **End contract / Offboard** are single sheets on the Contract tab, each one write.
- A rule's or effect's `reads` show the record id as a variable chip and the rest of the filter in the shared filter editor; every expression is a read-only code block.
- Each page but the kiosk's declares in its `+app.ts` the controls a Norbius walkthrough may point at (its company picker, tabs, list, New and actions menu), each a `landmark` on the control itself.
- Self-service opens the linked profile for review, contact details, bank details, personal documents, tax statements, face enrolment and annual confirmation. Leave and claim submissions require a separate grant and are absent from this page.
