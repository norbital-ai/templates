# Corrections and integrity

How a mistake in a paid period is corrected, what must always be true of the ledger, and how the workspace checks it. Structure is in [the architecture](0001-hrms-calculation-architecture.md); the ordinary flow is in [the mechanisms, run through](0008-mechanisms-walkthrough.md).

## 1. The rule for HR

The rule is [section 0's](0001-hrms-calculation-architecture.md#corrections): three simple rules govern the entire payroll lifecycle.

1. **Correct in place on the real date.** Edit, move, or delete the original record where it was recorded; never key a second offsetting entry. Paid payslips never change — the next run works the period out again and carries the exact line-by-line difference.
2. **One active draft at a time per pay group.** Mark every `UNPAID` run (`ON_CYCLE` or `OFF_CYCLE`) `PAID` — or delete it — before starting the next `ON_CYCLE` run or `OFF_CYCLE` amendment carrier, and mark runs `PAID` in chronological order.
3. **Pure off-cycle runs.** An `OFF_CYCLE` run is either a standalone payout (`adhoc`/`claim`) or an amendment carrier (`amendments`), never both in the same run.

**Example: missed overtime.** Two hours of overtime on 10 March were not keyed, and March is paid. HR opens the roster day, adds the hours and saves. The March payslip does not change. The April payslip shows, under "Adjustments for earlier periods", the overtime for March and what it moves in contributions and tax, each tagged March. HR works out nothing and keys no amount.

**Example: a backdated raise.** In September the company signs a raise from 1 June. HR adds a terms row from 1 June with the new rate and its signed date. September's payslip shows the new salary plus line-by-line back-pay deltas for June to August on each item's own catalogue (`BASIC`, `OVERTIME`, `NPL`, etc., tagged with `back_pay_period`), with September's contributions and tax worked out on them by each item's subtotal and the law's rule for back pay (so overtime arrears stay outside EPF and HRDF while basic arrears enter them). June to August do not change.

A record of a period nobody has been paid for is simply edited or deleted. Nothing below applies to it.

## 2. How it works

One mechanism: **what a period should pay now, less what has been paid for it.**

1. **HR corrects the record.** The save writes one **amendment row** (`pay_amendment`): this person, this pay group, this pay period. The record and the row commit together or not at all. A change held for approval writes its row when it is approved (section 6).
2. **The next on-cycle run that pays the person reads their open rows.** They say exactly where to start. Nothing is guessed from dates or seals.
3. **From a person's earliest amended period it works out every paid period through the last paid one of that tax year,** oldest first. Each is worked out on the records as they stand now, with the coverage and pay date its own run stored, the law in force on that pay date, its own pay group's schedule, and the balance that period saw.
4. **For each it takes the remainder:** what the period should pay now, less its payslip's own lines and anything a later payslip already carried for it. Every line: earnings, deductions, contributions, tax.
5. **The remainders go on this payslip as lines tagged with their period** (`period` on the line), and are posted to that period's ledger keys. The payslip's breakdown lists where each carried difference posts (`carried`). The run takes the rows it carried, so no other run can.
   A statutory scheme says which month answers for carried pay (`assessed` on its row). `EARNED`, the default: the scheme is worked out again for the earlier period and its difference is carried. `PAID`: the earlier period's charge stands, and the carried pay counts as this month's wages for that scheme (Malaysia's SOCSO, EIS and SKBBK, which are charged on wages paid in the month).
6. **A later tax year is not worked out again.** The year so far is keyed by its tax year, so a later year reads nothing of it.
7. **Net pay never goes below zero.** If taking money back would push it below, one line, "Recovery carried forward" (`RECOVERY_CARRIED`), brings it to exactly zero, and the run writes an amendment row for its own period so the next run takes the rest.

The remainder is a state, not a history. Any number of edits, deletes and changes back to the old value come out the same: one difference, or none.

Where it shows:

- **The leave, claim, ad hoc, loan repayment, roster day and holiday forms, and a change to a person's terms, parameters, dependants or stint,** ask before a save that reaches a paid period: "This period is already paid", with what happens to the pay. The question is the form's (`src/lib/ui/payroll/paid_period.svelte.ts`). The server writes the row for every record, whatever a form asked.
- **The payslip** groups the tagged lines under "Adjustments for earlier periods", by period.
- **An off-cycle run** may name waiting periods to carry ("Earlier periods to carry"). It works them out the same way and takes their rows. Someone it pays nothing else gets a payslip of the carried lines alone. This is how someone no on-cycle run pays any more is paid what they are owed. Someone who moved to a sister company is paid the same way: the old company's off-cycle run names their waiting periods, and its payslip holds only the carried lines (the new company's runs carry only its own periods). A row is taken only by a run that worked its period out. Where the carried periods would take money back from someone who has left, the run takes nothing: their payslip ends at zero with the "Recovery carried forward" line, and one task (`recovery:…`) names the amount for HR to recover outside payroll. No row waits for them. When the money is back, HR fulfils the task: a later run that works the period out again (a rehire, an exit withdrawn) does not take it a second time.

## 3. How a period reads the employment

Three rules.

1. **Facts are those in force on the date.** Dependants, the person's particulars, events, statutory parameters, pay group. A dated row (roster day, leave, claim, ad hoc entry) is priced under the terms in force on its date.
2. **Agreed terms are the terms rows signed by the period's pay date.** Rate, hours, days, agreed allowances: each `contract_terms` row, by its `signed_on`. A row with no signed date counts as signed in time. So a raise signed later changes nothing in the periods before it.
3. **What a later-signed row adds for earlier periods is back pay of the period it was signed in.** The run works it out line by line (each earlier period's own earning lines with the row, less its lines without), emits each delta on its own original catalogue (`back_pay_period`) rather than collapsing onto a synthetic ad hoc row, feeds each line into the subtotal chain (at its own subtotal when `conversions.back_pay` is `true`, or at the named subtotal such as `ADDITIONAL_WAGES`), and exposes cumulative back pay by checkpoint as `ctx.back_pay` so that period's schemes price it by statute (e.g. Malaysia EPF/HRDF exclude overtime arrears while PCB taxes all arrears as additional remuneration). It is never keyed and never stored. A law that leaves `conversions.back_pay` out has no such case: a row there applies from its date.

What follows:

- A raise signed this month is paid by the ordinary run. No amendment row exists.
- A raise signed in a period already paid (keyed late, or later edited, moved or deleted) amends that period like any other correction. Its back pay is worked out again from the rows as they stand, and the difference, contributions included, is carried.
- A raise that was signed in time and only keyed late was due all along: its paid periods are worked out again, each under its own ceiling.
- A baby registered late is a fact: the months since the birth are worked out again as they were due, whatever raise was signed later.
- A hire signed after its first months has no terms signed in time, so those months pay nothing of their own and all of it is back pay of the signing month. HR who mean it was due all along enter the true earlier signed date, or leave it empty.
- **Previous period must be marked `PAID` before back-pay or amendments carry.** `amendedRun` (`amended.ts`) builds `orderedPeriods` and `lastPayDate` strictly from `ON_CYCLE` runs in state `PAID`. While an earlier month's run is still `UNPAID`, it is a mutable draft (HR can still delete and re-run it directly), so a following month will **not** compute `signedLately` back-pay or carry amendments against an `UNPAID` prior run. Mark each month `PAID` before creating the next month's run.
- A term payroll does not read (job title, department, worksite, notice period) reaches no paid period.

## 4. What writes an amendment row

| What HR does, dated in a period the person has a payslip for                                                       | Rows written                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adds, changes or deletes a roster day, leave day, claim, ad hoc entry or loan repayment                            | That person, that period                                                                                                                                                                            |
| Moves one of those to another date                                                                                 | The period it left and the period it joined                                                                                                                                                         |
| Adds, edits, moves or deletes a terms row, a parameters row or a dependant                                         | Every paid period it reaches: from its date to the next row that sets the same field. A period before a terms row's signed date works out to no difference; the signing period carries the back pay |
| Corrects a job title, department, worksite or notice period                                                        | None: payroll does not read them                                                                                                                                                                    |
| Creates a stint, moves its first or last day, or changes its exit answers, credited service or events              | The paid periods those days reach                                                                                                                                                                   |
| Publishes or corrects a holiday or a work event, or writes, edits, moves or deletes a company change, in paid time | Every person and paid period it reaches                                                                                                                                                             |
| Writes, corrects, moves or deletes a change of law, or confirms or rejects its finding, in paid time               | Every person and paid period the change reaches: from its date to the next change that sets the same value                                                                                          |
| Corrects a person's date of birth or gender, or how their service counts (`cumulative_service`)                    | Every period that person was paid for                                                                                                                                                               |
| The entitlement sync or a manual adjustment moves leave an exit's paid last payslip settled                        | That person, the period of their last day                                                                                                                                                           |
| The run defers a recovery                                                                                          | That person, the run's own period                                                                                                                                                                   |
| Anything in a period not yet paid; a raise from next month                                                         | None                                                                                                                                                                                                |

- One open row serves a person and period, however many corrections.
- An entry a paid payslip priced may be changed or deleted: the write carries its row. A deleted roster day is not a day off; the shift pattern takes over.
- Unpaid and partial-pay leave touches the full salary period (`from..coverage.to`) on overlapping mid-month cutoffs so keying, editing, converting, or deleting a post-cutoff unpaid leave of a paid period amends that period, and the next run carries the difference: a no-pay day counts in the month it was taken, however late it is keyed. When a later edit replays a carrier run that previously carried an earlier amended period (for example, May carried April after post-`PAID` `22–30 Apr` completed a full unpaid April), the engine transitively replays April first so `claimedLeaveDays` keeps shared-seal ownership exact without double-deducting `22–30 Apr` or dropping deferred prior-month slots.

```text
  OVERLAPPING MID-MONTH CUTOFF (example: attendance 21st..20th, salary 1st..end)
  ==============================================================================
  March (21 Feb..20 Mar)        April (21 Mar..20 Apr)        May (21 Apr..20 May)
  |---------20 Mar|             |21 Mar---20 Apr|             |21 Apr---20 May|
                  |<-- post-cutoff Apr: 21..30 Apr -->|       |<-- post-cutoff May -->|

  1) Pre-approved 21..30 Apr (before Apr runs):
       Apr run deducts & seals 21..30 Apr (payroll_run_id = Apr) --> May skips them.
       Early return / delete on 28..30 Apr --> amends Apr --> May refunds 28..30 Apr.

  2) Late 22..25 Apr (keyed AFTER Apr is PAID):
       22..25 Apr amends Apr --> May carries them ONCE as Apr's (NPL, CPF/EPF, SDL) & seals them to May.
       May's own pay prices none of them; a later Apr or May edit replays Apr first, which still owns them.

  3) Full-month completion (1..21 Apr pre-approved; 22..30 Apr approved AFTER Apr is PAID):
       22..30 Apr amends Apr -> Apr turns 100% unpaid -> May carries Apr delta & seals 22..30 Apr
       with payroll_run_id = May (shared seal).
       Later May-only edit (e.g. May bonus/raise):
         expandCarried(May) pulls Apr in FIRST -> Apr replays & adds 22..30 Apr to claimedLeaveDays
         -> May skips claimed 22..30 Apr (0 double-deduction) and keeps deferred 23..31 Mar!
```

- A record whose date moves loses its run seal (`payroll_run_id`), so the period it joins prices it. For nested `leave_catalog_entry_day.update`, moving a sealed slot's date rewrites into `delete + create` so the moved slot lands unsealed (`payroll_run_id: null`) and is re-validated against the working calendar.
- A `contract_terms` write (create, edit, move, or delete) also touches its `signed_on` date(s) (`signedTouches`), so editing or deleting a raise whose back-pay was paid in the next tax year amends that signing period and claws the back-pay back cleanly.
- A late claim or ad hoc entry dated in a period the person was paid for is that period's: it is carried and tagged. One dated in a period that paid the person nothing is priced by the next run as an ordinary line.
- A stint or its terms keyed over a period the person's pay group has already paid without them leaves a row for that period too, though no payslip stands for it: a hire or a rehire keyed late, a first day moved earlier, an exit withdrawn after later runs. The next run works the period out and carries all of it.
- A stint keyed by mistake is deleted if it was never paid; one that was paid has its terms rows deleted ([dated changes, decision 2](0011-dated-changes.md#5-decisions)).
- An edit to a company's own fields writes no rows. Nor does a change to a law row's `references`, `description` or `name`, or to a statutory parameter declaration.
- **A change of pay schedule writes no rows.** A pay group that has a paid run keeps its schedule. A company that starts paying monthly makes a monthly group and moves people to it by terms rows from the first of a month. Old periods keep their group and are worked out on its schedule; the run that pays the person now carries the difference.

## 5. The constraints

1. **A paid payslip is never rewritten.**
2. **No write reaches a paid period's inputs without its row in the same write.** One helper does it (`src/data/model/payroll_run/service/amendments.ts`). `RUN_INPUTS` there lists every model a run reads with its rule: its write carries rows, it refuses a change paid periods were worked out on, or it prices nothing. A test fails when a run reads a model with no rule.
3. **Nothing of a person moves while an unpaid run holds them.** An unpaid `ON_CYCLE` run holds what it priced and everything dated on or before its window; an unpaid `OFF_CYCLE` run holds its employee against all non-soft edits regardless of entry date (and refuses carrying a `pay_amendment` from a period after its own). A `PAID` `OFF_CYCLE` run is permanently locked: entries it sealed cannot be edited, moved, or deleted (record a separate adjustment instead).
4. **A row is carried by one run.** A run takes a row only while no run holds it; deleting an unpaid run frees its rows.
5. **Net pay never goes below zero.**
6. **A run works out a bounded number of earlier person-periods:** 240 beyond the people it pays. People are taken whole, the earliest amended first. The rest wait and are shown as waiting.
7. **A pay group with a paid run keeps its schedule.** Its name and pay day may change; what moves pay may not. A shift pattern paid periods follow and a shift paid days use may be edited: the edit amends the paid periods of the people who used them.
8. **A run stays one write:** it reads, prices everyone, and writes the run, its payslips, seals, postings and the rows it took together. It links each row at the revision it read, so a row changed in between is a conflict. Batch `payroll_run.create` rejects cross-run link or employee overlaps within the same batch.
9. **Mutable seals are guarded on all 9 sealable models (`guardSeal`).** `payroll_run_id` stays mutable so `on_delete: 'set_null'` releases drafts cleanly and date-moves clear stale seals, while a single-pass app-layer guard (`guardSeal` in `entries.ts`) refuses any direct call attempting to clear `payroll_run_id`, stamp an already-committed run, or mix `payroll_run_id` with business edits. All amending models surface guard and holding failures as clean `code: 'refused'` (`refusing(ctx)`).
10. **Strict chronological pay order across all runs (R15).** `payroll_run.create` refuses starting an `ON_CYCLE` run or an `OFF_CYCLE` amendment carrier while ANY run (`ON_CYCLE` or `OFF_CYCLE`) of that pay group is still `UNPAID`; `payroll_run.update` (`UNPAID -> PAID`) refuses paying a run while any earlier-period run (`ON_CYCLE` or `OFF_CYCLE`) — or same-period `ON_CYCLE` run when paying an `OFF_CYCLE` run — of that pay group is still `UNPAID`.
11. **Pure off-cycle runs (R16), early off-cycle ordering & same-month statutory cap conservation (R17).** An `OFF_CYCLE` run is strictly either a standalone payout (`adhoc`/`claim`) or an amendment carrier (`amendments`), never both (`errors.payroll_run_mix_off_cycle`). Amendment replay (`later` and `accountsAt`) orders runs by both `pay_date` and `run_number` (and `loadSpan` always includes off-cycle carrier payslips even when their `pay_date` precedes the earliest amended period) so an early off-cycle carry is never double-paid. When replaying a paid month's last `ON_CYCLE` run, `accountsAt` retains any standalone `OFF_CYCLE` payout paid in that same `paidMonth` so monthly statutory ceilings (e.g., SG CPF OW cap) and employer rate tiers (e.g., MY EPF 13%→12% at RM5,000) remain exact across `ON_CYCLE` + `OFF_CYCLE` + later amendments. `signedLately` checks prior pay dates across all pay groups so a mid-year pay-group transfer never drops back-pay.

## 6. Approvals

Three things are held for approval: a person's own claim or leave request, HR's included (their direct manager via `sys_team.parent`); a team leader's roster change; and a payroll run being marked paid ([who decides](0001-hrms-calculation-architecture.md#9-roles-and-approvals)). HR's other writes are direct. On approval of a routed update (`leave_catalog_entry.update` or `claim_catalog_entry.update`), the transform runs with `ctx.approving === true` and recovers pre-request paid periods (`approval_request` + `as_of` for claims; parent seal + `ledger_entry` + `payslip` lines for leaves) so moving a paid entry through approval always creates the prior period's `pay_amendment` while rejection restores the original record and its `payroll_run_id` seal.

| Case                                                          | What happens                                                                                                                   |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A held change reaches a paid period                           | Its row is written by the approving decision, beside its ledger posting, on the records as they then stand. Not at the request |
| The request is rejected                                       | No row was ever written. Nothing to undo                                                                                       |
| The period is paid between the request and the decision       | The decision sees it paid and writes the row                                                                                   |
| The request is dated under an unpaid run                      | Refused at once: the run holds the person                                                                                      |
| A run covers a record under approval                          | The run pays the record as approved: as it stood before the request, or not at all if the request created it                   |
| The decision comes while an unpaid run holds the person       | The decision is refused and the request stays pending. Decide it after the run is paid or deleted                              |
| A period worked out again holds a record still under approval | The same: it is worked out on the record as approved                                                                           |
| An employee dates a request in a paid period                  | The manager's approval confirms the paid-period warning; HR sees the difference in the next run before marking it paid         |

One open row serves a person and period however many edits, which is why the row is written at approval: a rejected request then has nothing to take back.

A run reads its roster days, leave, claims and ad hoc entries `as_of: 'approved'`. A record under approval is changed only by its request, so the run prices it and cannot seal it: it leaves the period's amendment row open, and the next run works the period out again, finds the same or the decided figure, and seals it. Two such entries wait for their decision instead, since pricing them unsealed could pay them twice: one paid late, and a leave cash-out. An off-cycle run refuses an entry under approval: HR named it.

## 7. What it guarantees

- A paid payslip is never changed.
- After the run, what has been paid for an amended period equals what it should pay now, line by line.
- Any number of edits, deletes and changes back come out as one difference or none.
- A delete and a date move take back and give exactly what was paid.
- Contributions land in the period earned, under that period's ceiling.
- A cumulative tax, a yearly ceiling and a figure a later period worked out once from the year so far all end exact, also when the correction comes after the year has closed.
- A set-up wrong over several months is collected month by month, with no lump and no double.
- A raise keyed late pays each month's difference on every line, each month under the law of its own pay date.
- A raise signed later is back pay of the signing month, preserved line by line on each item's own catalogue and subtotal; editing, moving or deleting it afterwards returns the contributions too.
- A change of pay schedule leaves old periods exact.
- A late-registered child corrects the tax of the months since, and the leave opens on the real birth date.
- Balances end where a never-wrong history would have left them.
- Net pay is never below zero; a deferred recovery is taken back exactly once.
- A deleted run leaves its rows open, and making it again gives the same payslip.

What stays with HR:

- **Someone who has left and still owes.** Their last payslip ends at zero, and the run raises one task (`recovery:<employment>:<period>`) naming the amount to recover outside payroll. An off-cycle run refuses to carry what would take money back from someone it pays too little. What they are owed is paid by an off-cycle run that carries their waiting periods.
- **Closed years.** The run computes amounts. Late interest to a fund, amended yearly filings and any legal limit on recovering an old overpayment stay with HR.
- **A refund or charge decided outside the system.** HR keys it on the law's generic `STATUTORY_REFUND` or `STATUTORY_ADJUSTMENT` row.

## 8. What it refuses

| Attempt                                                                                   | The screen says                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Start a new on-cycle run or off-cycle carrier while any run of the group is unpaid        | "{prior} is still unpaid. Mark it paid or delete it before running {period}."                                                                                                                    |
| Mark a run paid while an earlier run (or same-period on-cycle run) of the group is unpaid | "{prior} is still unpaid. Mark it paid before paying {period}."                                                                                                                                  |
| Mix payout entries (`adhoc`/`claim`) and carried `amendments` in one off-cycle run        | "An off-cycle run pays either entries or amended periods, not both. Create two separate off-cycle runs."                                                                                         |
| Edit, move or delete an entry already paid by a paid off-cycle run                        | "Run 14 is a paid off-cycle run and is locked. Record a separate adjustment entry instead of changing an entry it paid."                                                                         |
| Directly set or clear `payroll_run_id` outside a payroll run                              | "Only a payroll run may set or release payroll_run_id."                                                                                                                                          |
| Correct anything of a person an unpaid run holds                                          | "Run 14 holds this person and is not paid yet. Pay that run or delete it first, then make this change."                                                                                          |
| Change what moves pay on a pay group with a paid run                                      | "This group has paid runs. Make a new group for the new schedule, and move people to it from the first of a month."                                                                              |
| Delete a paid run                                                                         | Refused: a paid run is locked. Correct the record where it was recorded                                                                                                                          |
| Date a terms or parameters row inside a month, or outside its stint                       | "A change to terms or statutory parameters is dated the first of a month, or the stint's first day, and lies inside the stint. A stint's first terms start on its first day: move them with it." |
| An off-cycle run naming an entry or period another run already took                       | "An entry or amended period it names is already attached to another payroll run."                                                                                                                |
| An off-cycle run that would take someone below zero                                       | "This run would take someone below zero. Leave the deduction for the next on-cycle run."                                                                                                         |
| An off-cycle run whose carried periods take back more than it pays someone still employed | "What this run carries would take money back from someone it pays too little. Leave it for their next on-cycle run, or recover it from them directly."                                           |
| A correction reaching more than 10,000 person-periods                                     | "This reaches too many paid periods for one save. Correct it by pay group or by year."                                                                                                           |
| Key an amendment row by hand                                                              | "A correction leaves this row itself. Correct the record where it was recorded."                                                                                                                 |
| Change a paid payslip                                                                     | No such action exists                                                                                                                                                                            |

Four more refusals stand until the owner rules on them (the screen names each): a law's currency, time zone or tax year once it has paid periods; deleting a shift definition a paid roster day used, or a shift pattern of a company with a paid run; and a stint's person or company, which is another stint (a transfer). Nothing else is refused. An entry's type (its catalogue row) may be changed where it stands: a leave's days move to the other balance and the period is worked out again. A loan a run has deducted may be deleted: it goes with its instalments, and each period that took one is worked out again without it. A shift's hours and a shift pattern's days may be edited after periods were paid on them: they carry no date, so the edit amends the paid periods of the people who used them: the roster days on that shift, and everyone whose terms name the pattern (deleting one that paid periods used is still refused). A record a run priced may be changed or deleted, a no-pay day may be dated in a paid period, and a terms or parameters row may be written, edited, moved or deleted over paid periods. Each leaves its amendment row.

## 9. The `pay_amendment` row

One paid pay period of one person to work out again. Its fields are in [the model specification](0002-model-specification.md#8-payroll-and-output).

- Unique on (`employee_id`, `pay_group_id`, `period`) while `payroll_run_id` is empty. `pay_group_id` with `period` names the one paid run to work out again.
- Nobody keys a row. Only the write that corrects a paid period, or a run deferring a recovery, leaves one.
- A run takes its rows through its `amendments` link layer, in its own write, only while they are still empty. Deleting an unpaid run sets them back to empty. A row a paid run holds is done, and is kept.
- The run's ledger plan posts the carried differences under its own source, `payroll_run:<id>`.

The balance a period saw is rebuilt, not stored: pay and contribution totals from the payslips before it and what this run has already carried for earlier periods; leave and claims from today's balance less what was recorded after the period closed.

## 10. The ledger moves only with its record

Every ledger row is written with the record that caused it, and only once that record stands. If the ledger cannot move, the write does not pass.

- **One writer.** Only `src/data/model/employee_profile/employee_balance/service/` writes `ledger_entry` and `employee_balance`. An administrator's direct write is refused too.
- **A record carries its postings.** A leave, claim or ad hoc entry, a payroll run and HR's manual adjustment each carry their ledger rows in their own write. The rows commit in the same statement as the record. A correction's amendment row rides the same way.
- **An edit posts the difference; a delete posts the inverse.** The ledger keeps every row.
- **Held for approval, nothing posts.** While a request waits, nothing is on the ledger. On the final approving decision the request's state change, the postings and any amendment row commit as one statement. A refusal, a conflict or a failure leaves the request waiting and the ledger untouched.
- **A waiting request still holds its days.** The balance does not show it, but the check before a second leave entry counts it, so the same days cannot be asked for twice.
- **No balance row, no entry.** An entry or a payslip for a person whose balance row is not open is refused, in the approving decision too.
- **A run is not a decision.** A run refuses when an entry it would pay still waits for its decision, whoever runs it, including the reviewer whose step it is.
- **Sync.** Entitlements owed by rule are settled by the `ledger` automation: its reads take three round trips for named people and five for everyone, then one write per 50 balances. It writes the difference between what is owed and what is posted, so a retry writes nothing twice.
- **A late posting syncs its people.** A leave posting or a manual row in a window that has closed (one that began a year ago or more, whatever day of the year it opens on) syncs its people again, so what carried into the next window follows. A carry is settled from the window before it only: a posting two windows back does not settle the window between again.
- **A work event syncs everyone**, when it is written and again on its day if dated ahead: an entitlement rule may read it.
- **The law's effects on an entry** run under the system identity, whoever keyed the entry, and only once it stands. A request still waiting raises nothing; its posting on approval raises them.
- **No locks.** No write holds a lock across statements, and nothing here uses a transaction that spans statements. Every write above is one short statement.

HR's manual balance row is immutable. A mistake in one is a second row the other way.

## 11. When an exit is cancelled or its date moves

An exit's tasks name its stint and last day in their `occurrence_key`: `…:<employment id>:exit:<last day>`. A moved last day is another fact, so its key changes.

The leave is not a dependant: the last payslip settles it ([section 0](0001-hrms-calculation-architecture.md#exits)). Changing `encash_leave`, moving the last day or cancelling the exit after that run is paid amends the period, and the next run's posting moves the days back. Under an unpaid run nothing moves; delete the run first. A sync or a manual adjustment that moves that leave after the run is paid amends the period the same way (`exitsReached` in `employee_balance/service/ledger_store.ts`).

The rest follows in the same write. The stint's effect, for every exit raised, moved or cancelled, runs the routine in `src/data/model/employee_profile/service/dependants.ts`: a cancelled exit's loan back on its instalments, then the exit's tasks. It is safe to repeat; it schedules `ledger` for the people's entitlements.

What the routine does to each dependant of an exit that no longer stands:

| Dependant                     | In no run                                          | Under an unpaid run  | In a paid run                                          |
| ----------------------------- | -------------------------------------------------- | -------------------- | ------------------------------------------------------ |
| Exit tasks (the law's duties) | Open ones are waived                               | Open ones are waived | Open ones are waived; a fulfilled one keeps its record |
| Loan final settlement         | Back to monthly instalments over the loan's period | Untouched            | Stands                                                 |

Then, for an exit that stands (the new last day of a moved exit, or an exit raised again), the tasks the routine waived are opened again. None is raised twice.

No law carries a waiving effect. Exit tasks are waived by this routine, the same way for every jurisdiction.

## 12. Invariants

A hard invariant must always hold. A watch can be reached by a legitimate act and is only reported.

| #   | Invariant                                                                                      | Enforced by                                                                     |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| H1  | A balance figure equals the signed sum of its ledger rows per account, code, period, measure   | The one writer; proved by the tests' oracle                                     |
| H2  | Every ledger row names its source, period, measure and amount                                  | A database check on `ledger_entry`                                              |
| H3  | A ledger source that still holds something exists                                              | Deletes carry inverse postings; proved by the tests' oracle                     |
| H4  | Only posting, sync and HR's manual row write the ledger and the balance                        | The model write rules and the one writer                                        |
| H5  | One open amendment row per person, pay group and period; a row is carried by one run           | Database uniqueness on `pay_amendment`; the run's link layer                    |
| H6  | An entry sealed by a run has that run's payslip for its person                                 | The run's own write; checked for unpaid runs and runs paid in the last 2 months |
| H7  | Stints of one person never overlap; states move one way; one on-cycle run per group and period | Database constraints and state rules; the run's coverage check                  |
| H9  | No open exit task on a stint that is not an exit, or for a last day that moved                 | The routine in section 11; proved by the tests' oracle                          |
| W1  | An entitlement, or what is left of it, below zero                                              | Watched by the tests' oracle                                                    |

A manual deduction may take a window below zero: days taken stay taken, and HR's row is HR's decision. The tests' oracle watches it as W1.

## 13. No integrity check in the product

The invariants hold by design: one writer, database constraints, and every correction carried in the write that makes it. The product runs no check over the workspace and raises no integrity task (owner, 2026-11-15).

`tests/integrity_oracle.ts` is the tests' own oracle for H1, H3, H6, H9 and W1: it reads a test workspace whole and returns findings. Nothing in `src` imports it.

## 14. How it is tested

Every case goes through the models' own acts. A law pack is only the fixture, and a figure is compared with a history in which the record was never wrong.

| File                                                                        | Proves                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/corrections/paid_period.test.ts`                                     | One open row and tagged lines on the next run; a delete and a date move take back and pay exactly; many edits and back carry nothing; an unpaid run holds its people; a deleted run frees its rows; net pay stops at zero; recalculation stops at the tax year's end                                                                                                                                                                            |
| `tests/corrections/reach.test.ts`                                           | A raise keyed late with no signed date is due from its date, on every line                                                                                                                                                                                                                                                                                                                                                                      |
| `tests/corrections/back_pay.test.ts`                                        | A later-signed raise is back pay of the signing period; one signed in time and keyed late amends its paid periods; editing or deleting a carried raise returns the back pay and its contributions                                                                                                                                                                                                                                               |
| `tests/corrections/parity.test.ts`                                          | A fact is read as it stands on the date                                                                                                                                                                                                                                                                                                                                                                                                         |
| `tests/corrections/company_and_approvals.test.ts`                           | A company-wide correction amends everyone it reaches; a shift paid days used is edited and the paid period is worked out again; a held change writes its row at approval; a rejection leaves nothing; a request under an unpaid run is refused                                                                                                                                                                                                  |
| `tests/corrections/amendment_gate.test.ts`                                  | Every model a run reads has a rule for a paid period and carries it in its own write                                                                                                                                                                                                                                                                                                                                                            |
| `tests/dated_changes/dated_row_under_a_run.test.ts`                         | A term payroll does not read writes no amendment row                                                                                                                                                                                                                                                                                                                                                                                            |
| `tests/runs/pay_group_corrections.test.ts`, `tests/runs/pay_groups.test.ts` | An old period is worked out on the group that paid it; a paid group keeps its schedule                                                                                                                                                                                                                                                                                                                                                          |
| `tests/calculation/post_cutoff_unpaid_leave.test.ts`                        | Zero-flag post-cutoff unpaid-leave sealing & transitive carrier-run replay (30 tests): pre-approved sealing, late days carried as their own month's, early-return refunds, full-month completion (`1–21` + post-`PAID` `22–30`), carrier-only replay with bonuses/backdated raises/deferred prior-month slots, retroactive exits, half-day splits, cross-tax-year & multi-month edits, pending approvals, and 8-seed 5-month PRNG chaos fuzzing |
| `tests/calculation/abs_leave_cutoff_fuzz.test.ts`                           | Assumed-worked → post-cutoff `ABS` (own-month divisor & pre-raise salary version `nplUnitOn`), late clock-in fixes, pre-approved & walk-in `MEDICAL_LEAVE`, `ABS ↔ MC ↔ NPL` conversions, single-row office-worker roster behaviour, full-month split `ABS`, and 4-seed PRNG chaos fuzzing (13 tests)                                                                                                                                           |
| `tests/calculation/backpay_assessable_chaos_fuzz.test.ts`                   | Backdated raises signed later + post-cutoff `NPL`/`ABS` + draft delete/re-run idempotence, `RECOVERY_CARRIED` net-zero floor & recovery, and retroactive exit with pre-approved post-exit `NPL` (3 tests)                                                                                                                                                                                                                                       |
| `tests/runs/gaps_and_lifecycle_invariants.test.ts`                          | Direct-manager `sys_team.parent` approval routing, employee past-`PAID` leave edits, SG `SHARED_PARENTAL_LEAVE_EXHAUSTED` MSF obligation effect, `contract_renewal` 60-day notice automation, and payroll-run unpaid-prior/pay-order/newcomer back-pay invariants (5 tests)                                                                                                                                                                     |
| `tests/runs/red_team_state_and_correction_fuzz.test.ts`                     | Adversarial red-team suite (6 tests): early off-cycle amendment ordering (`run_number` vs `pay_date`), locked `PAID` off-cycle entry protection, direct `payroll_run_id` tamper refusal, pay-group transfer back-pay (`signedLately`), batch-create dedup & same-period off-cycle pay order, and nested `leave_catalog_entry_day.update` date moves                                                                                             |
| `tests/runs/unified_chaos_property_fuzz.test.ts`                            | Unified multi-verb stateful property fuzzer & edge regressions (5 tests): unpaid `OFF_CYCLE` holding & future-period carry refusal (`R7`), cross-tax-year deleted `signed_on` back-pay clawback (`R8`), and 3-seed 4-month chaotic runs mixing `ON_CYCLE`, early `OFF_CYCLE`, draft delete/rerun, claims, adhoc, leave child updates, roster ABS/OT, and late raises conserved vs clean-slate oracle (`UF-901..903`)                            |
| `tests/runs/round3_adversarial_intersections_fuzz.test.ts`                  | Round 3 adversarial intersections (4 tests): cross-cutoff dated-entry ping-pong + post-carry edit (`R10`), loan post-cutoff instalment `attendance: true` & delete/edit conservation (`R11`), approval-flow past-leave & past-claim moves (pending block, reject seal preservation, approve amendment recovery — `R12`), and far-future unpaid `OFF_CYCLE` holds + uniform `code: 'refused'` across amending models (`R13`/`R14`)               |
| `tests/calculation/working_day_cross_cutoff.test.ts`                        | Prorate a cross-cutoff absence using working days in its own month.                                                                                                                                                                                                                                                                                                                                                                             |
| `tests/calculation/dated_pass_contributions.test.ts`                        | A dated authorization selects the applicable contribution using fictional rates.                                                                                                                                                                                                                                                                                                                                                                |

The ledger and the exit routine:

- `tests/ledger/integrity.test.ts`: a workspace worked through its real acts has no finding; each invariant, broken on purpose, yields exactly its finding; the oracle raises each finding once.
- `tests/ledger/integrity_random.test.ts`: seeded random sequences of real acts, with the acts that try to break the ledger. `HR_SEED` replays one sequence and `HR_STEPS` lengthens it.
- `tests/ledger/entitlement_fuzz.test.ts`: seeded random facts for one person under each test-owned rule shape, through the pure path the sync takes: every leave row answers, with a figure that can be taken; a repeat moves nothing; the open window holds what its rule says; an event's days do not move with the sync day. `HR_SEED` replays, `HR_PEOPLE` soaks.
- `tests/ledger/entitlement_every_day_newcomer.test.ts`, `tests/ledger/entitlement_every_day_long_server.test.ts` (`every_day_kit.ts`): one person under a law, 400 days one by one through the real sync, with facts HR records along the way. Each day, and after each fact, a sync started by hand must write nothing: the balance already held it. `HR_LAWS=all` walks all nine laws, `HR_DAYS` soaks.
- `tests/ledger/day_start.test.ts`: the instant a day begins in every time zone the platform knows, checked against the platform's own calendar.
- `tests/corrections/mistakes.test.ts`, `tests/ledger/cash_out.test.ts`, `tests/dated_changes/dated_row_writes.test.ts`, `tests/dated_changes/dated_row_under_a_run.test.ts`, `tests/dated_changes/changes_dated_ahead.test.ts`, `tests/dated_changes/exits.test.ts`, `tests/dated_changes/company_change_in_force.test.ts`, `tests/dated_changes/law_change_writes.test.ts`, `tests/dated_changes/law_change_by_mistake.test.ts`, `tests/loans/loan_lifecycle.test.ts`, `tests/runs/approvals.test.ts`, `tests/ledger/usage_limits.test.ts`: each act and its way back.

## 15. States with no automatic way back

Each has its manual way out.

| State                                                    | Manual way out                                           |
| -------------------------------------------------------- | -------------------------------------------------------- |
| Someone who has left still owes after their last payslip | One task names the amount; it is settled outside payroll |
| A paid loan final settlement, and the exit was cancelled | It stands. Nothing is rescheduled                        |
| A fulfilled task whose cause was cancelled               | It keeps its record                                      |
| More amended periods than one run works out              | They wait, shown as waiting, and the next run takes them |
