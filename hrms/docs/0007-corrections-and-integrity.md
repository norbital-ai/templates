# Corrections and integrity

How a mistake in a closed month is corrected, what must always be true, and how that is proven and attacked. Structure is in [the architecture](0001-hrms-calculation-architecture.md); the ordinary flow is in [the mechanisms, run through](0008-mechanisms-walkthrough.md).

## 1. The rule for HR

The rule is [section 0's](0001-hrms-calculation-architecture.md#corrections):

1. **Correct in place, on the real date.** Edit, move or delete the record where it was recorded; never key a second entry that offsets the first. A closed payslip stands as it was paid: the next run works its month out again and carries the exact difference, line by line. Reopening the run is for one that was not paid out.
2. **Draft freely, close oldest first.** A draft is a calculation. It follows every change, holds nobody and can be deleted at any time.
3. **Who cannot wait is paid off-cycle.** An off-cycle run names ad hoc entries, people whose closed months are to be put right, or both. The month's own run counts what it paid.

**Example: missed overtime.** Two hours of overtime on 10 March were not keyed, and March is closed. HR opens the roster day, adds the hours and saves. The March payslip does not change. The April payslip shows, under "Adjustments for earlier periods", the overtime for March and what it moves in contributions and tax, each tagged March. HR works out nothing and keys no amount.

**Example: a backdated raise.** In September the company signs a raise from 1 June. HR adds a terms row from 1 June with the new rate and its signed date. September's payslip shows the new salary plus line-by-line back pay for June to August on each item's own catalogue row (`BASIC`, `OVERTIME`, `NPL`, tagged with `back_pay_period`), with September's contributions and tax worked out on them by each item's subtotal and the law's rule for back pay (so overtime arrears stay outside EPF and HRDF while basic arrears enter them). June to August do not change.

## 2. How it works

One mechanism: **what a month should pay now, less what has been paid for it.** It is `workOut` in `src/data/model/payroll_run/service/months.ts`.

1. **Every run works out every closed month of everyone it pays again,** oldest first, in whichever tax year it falls, on the records as they stand now. Nothing marks a month as changed, so no change can be missed.
2. **One function works out a month** (`calculateRun` in `run_calculation.ts`), whether it is closed, still open, or the run's own. Each month uses the law in force on its pay date, its own pay group's schedule, and the balances the months before it leave.
3. **What was paid for a month** is that month's lines on every closed payslip, whichever run paid them.
4. **The difference goes on this payslip as lines tagged with their month** (`period` on the line): earnings, deductions, contributions, tax.
5. **An open month before the run's own** counts towards the year so far and pays nothing here. Its own run will.
6. **A scheme says which month answers for carried pay** (`assessed` on its row). `EARNED`, the default: the scheme is worked out again on the earlier month's wages. `PAID` (Malaysia's SOCSO, EIS and SKBBK, and the income tax withheld in China, Indonesia, Malaysia, the Philippines, Taiwan, Thailand and Vietnam, with Taiwan's supplementary health premium: charged on what is paid in the month): the wages the earlier month was charged on stand, and the carried pay counts as wages of the month that pays it. The charge on those wages is still corrected. Its formula reads the whole month as paid: the year's totals, what the other schemes took, and in `ctx.back_pay` the part that was another month's. Someone the month pays nothing of its own, such as a leaver whose last month is put right, is charged on what was carried to them (`chargeHandedOver`), on the last terms they had.

The difference is a state, not a history. Any number of edits, deletes and changes back to the old value come out the same: one difference, or none.

**A draft follows.** Every write of something pay is worked out from starts `src/automation/+payroll_calculation.automation.ts`, which goes through each open run again for the people the write can reach. The day itself is one of them: in a month still open a day not over yet counts as planned, and as each company's day turns (`payroll_day`) its open runs are gone through again. What pay is worked out from is one list, `payroll_run/service/inputs.ts`: each input with the fields read of it, the day that places it in a month and whom a write to it reaches. A run's reads, what starts a pass and the test that changes every input after its month is closed (`tests/lives/every_input.test.ts`) are made from it. It writes only the payslips that come out differently. The run is `PREPARING` while a pass writes and `DRAFT` on its last page. A formula with no answer leaves the run `PREPARING` and one task says why; once it is put right, the run is a draft again and the task is done.

**Closing makes it real.** `service/closing.ts` calculates nothing, so a run closes at what HR saw. In the same write it posts the leave its payslips gave or settled, marks the entries it paid (`payroll_run_id`) and raises a task for what a leaver still owes. Every other draft that holds one of these people is worked out again.

Where it shows:

- **The leave, claim, ad hoc, loan repayment, roster day and holiday forms, and a change to a person's particulars, terms, parameters, dependants or stint, to a company, a pay group or a law's own fields,** ask before a save that reaches a closed month, from its day on where the fact holds from a day: "This month is closed", with what happens to the pay (`src/lib/ui/payroll/paid_period.svelte.ts`). The question only informs: the next run carries the difference whatever a form asked.
- **The payslip** groups the tagged lines under "Adjustments for earlier periods", by period.

## 3. How a period reads the employment

Three rules.

1. **Facts are those in force on the date.** Dependants, the person's particulars, events, statutory parameters, pay group. A dated row (roster day, leave, claim, ad hoc entry) is priced under the terms in force on its date.
2. **Agreed terms are the terms rows signed by the period's pay date.** Rate, hours, days, agreed allowances: each `contract_terms` row, by its `signed_on`. A row with no signed date counts as signed in time. So a raise signed later changes nothing in the periods before it.
3. **What a later-signed row adds for earlier periods is back pay of the period it was signed in.** The run works it out line by line (each earlier period on the terms signed by this pay date, less the same period on those signed by the last), puts each line on its own catalogue row (`back_pay_period`), and feeds it into the subtotal chain: at its own subtotal when `conversions.back_pay` is `true`, or at the subtotal it names, such as `ADDITIONAL_WAGES`. Schemes read back pay by checkpoint as `ctx.back_pay`, so they charge it as their statute says (Malaysia's EPF and HRDF leave out overtime arrears while PCB taxes all arrears as additional remuneration). It is never keyed. A law that leaves `conversions.back_pay` out has no such case: a row there applies from its date.

What follows:

- A raise signed this month is paid by this month's run.
- A raise signed in a closed month (keyed late, or later edited, moved or deleted) is corrected like anything else. That month's back pay is worked out again from the rows as they stand, and the difference, contributions included, is carried.
- A raise that was signed in time and only keyed late was due all along: its closed months are worked out again, each under its own ceiling.
- A baby registered late is a fact: the months since the birth are worked out again as they were due, whatever raise was signed later.
- A stint that has ended has no later month to pay it back in. The month it ended in counts whatever was signed, whenever, and the next run carries the difference: a raise or a final contract signed after someone left is paid like any other correction.
- A hire signed after its first months has no terms signed in time, so those months pay nothing of their own and all of it is back pay of the signing month. HR who mean it was due all along enter the true earlier signed date, or leave it empty.
- A term payroll does not read (job title, department, worksite, notice period) changes no payslip.

## 4. Which month a thing belongs to

It depends on the thing's own date, never on when it was keyed or which run paid it.

| Thing                                                                       | Month                                                                                                                           |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Roster day, leave day, claim, ad hoc entry, loan instalment                 | The first whose attendance period has its date. A leaver's last month also takes what falls between its cutoff and the last day |
| No-pay day                                                                  | The salary month it was taken in, also past a mid-month cutoff and however late it is keyed                                     |
| No-pay days a wholly unpaid month cannot take                               | The next month with pay                                                                                                         |
| Claim, ad hoc entry or cash-out dated before any month that pays the person | The first month that does                                                                                                       |
| Claims on a row with a yearly limit                                         | Their own months. They are paid in the order of their dates (one day: by id) until the limit is used up                         |
| Back pay of a later-signed row                                              | The first that pays the stint on or after the signature; the month it ended in, for one signed after it                         |
| Leave an exit settles                                                       | The month that holds the last day                                                                                               |
| Entries an off-cycle run names                                              | The month the run is for                                                                                                        |

- **An overlapping cutoff,** for example attendance 21st to 20th. No-pay leave on 22 to 25 April belongs to April. On record before April closes, April deducts it. Keyed after, May's payslip carries it once, tagged April. Either way May prices none of it as its own.
- An entry whose date moves leaves one month and joins another: both are worked out again. Its type (its catalogue row) may change where it stands.
- A deleted roster day is not a day off; the shift pattern takes over.
- A stint or terms keyed over a closed month that ran without the person make that month due: a hire or rehire keyed late, a first day moved earlier, an exit withdrawn after later runs. The next run carries all of it.
- A stint keyed by mistake is deleted if it has no payslip and no entry; one that was paid has its terms rows deleted, and the next run of the group that paid it takes back what it was paid ([dated changes, decision 2](0011-dated-changes.md#5-decisions)).
- A person who changes pay group is still corrected: an old month is worked out on the group that ran it, and the run that pays them now carries the difference.

## 5. What must always hold

The method is proven by machine ([`0007-proof.lean`](0007-proof.lean)) for any law, rate or ceiling and any history of edits, drafts, deletions and closes. The proof takes the right-hand column for granted, so the code must keep it true.

| Always true                                                                                                 | What makes it true                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| After a run closes, every closed month of everyone it paid has been paid what the records say, line by line | The list of months is the list of closed runs, with nothing filtered out (`monthsOf`)                                                     |
| A history with mistakes ends the same as one never wrong                                                    | A month whose days are over depends on the records alone: never on today's date, on which run paid something, or on when it was keyed     |
| A month comes to the same as "this month" and as "an old month"                                             | One function works it out. There is no second version for corrections                                                                     |
| A draft pays nothing, and next month's can be made before this month is closed                              | It posts nothing, and only closed payslips count as paid                                                                                  |
| What was paid does not change                                                                               | A closed run is locked by the database (`closed_run`); only the last one may be reopened, and then nothing was paid by it                 |
| No difference is paid twice                                                                                 | One close at a time for the same people: a draft worked out before another run closed for one of them cannot close until it has caught up |
| No payslip is below zero, and nothing left to take back is lost                                             | One line carries it, and it counts as paid until a later run takes it back (section 8)                                                    |
| No wage is charged in two months                                                                            | What a run handed over is a fact of its month; only the charge on it is corrected                                                         |

From these it follows:

- Contributions land in the period earned, under that period's ceiling.
- A cumulative tax, a yearly ceiling and a figure a later period worked out from the year so far all end exact, also when the correction comes after the year has closed.
- A set-up wrong over several months is collected month by month, with no lump and no double.
- A late-registered child corrects the tax of the months since, and the leave opens on the real birth date.
- A draft deleted and made again is the same payslip.

## 6. Approvals

Three things are held for approval: a person's own claim or leave request, HR's included (their direct manager via `sys_team.parent`); a team leader's roster change; and an HR controller's closing of a run, which an HR manager decides ([who decides](0001-hrms-calculation-architecture.md#9-roles-and-approvals)). HR's other writes are direct.

A run reads roster days, leave, claims and ad hoc entries `as_of: 'approved'`.

| Case                                           | What happens                                                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A record is under approval                     | Every month pays it as approved: as it stood before the request, or not at all if the request created it   |
| The request is approved                        | It reaches its month like any change: an open draft follows, and a closed month is carried by the next run |
| The request is rejected                        | Nothing was posted or paid. Nothing to undo                                                                |
| An off-cycle run names an entry under approval | Refused: HR named it, so it has to be approved first                                                       |
| Two requests ask for the same leave days       | The second is refused: a waiting request holds its days                                                    |
| A run's closing waits for approval             | The run stands still. Until it is decided, no other run closes for the same people                         |
| The closing is approved                        | It closes at what was asked for. What changed meanwhile is the next run's                                  |
| The closing is rejected                        | The run is a draft again and catches up                                                                    |

## 7. What it refuses

| Attempt                                                                    | The screen says                                                                                                                                                                                  |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Close a month before an earlier one                                        | "{prior} is not closed yet. Close it before {period}."                                                                                                                                           |
| Close a month that has not begun                                           | "{period} begins on {from}: it can be closed once it has begun."                                                                                                                                 |
| Draft a month behind a closed one                                          | "{later} is closed, so {period} can no longer have a run. Its changes are paid by the next run."                                                                                                 |
| Close beside a run waiting for approval                                    | "A run for the same people ({period}) is waiting for approval. Try again once that is decided."                                                                                                  |
| Close a draft another run has overtaken, or two at once for one person     | "Another run for the same people closed since this one was worked out. It is being worked out again: check it and close it then."                                                                |
| Close a run a registered rule fails, such as the deduction cap             | The rule's own message                                                                                                                                                                           |
| Close an off-cycle run that would leave someone still employed below zero  | "This run would take money back from someone it pays too little. Leave it to their next on-cycle run, or recover it from them directly."                                                         |
| Name an entry off-cycle that is paid, named by another run or not approved | "Choose what this run pays: entries that are approved and not paid yet, or people whose closed months are to be put right."                                                                      |
| Name a recurring item off-cycle                                            | "“{item}” is paid on the on-cycle run only. Take it off this run."                                                                                                                               |
| Change the frequency of a pay group with a closed run                      | "This group has closed runs, and its frequency names their periods. Make a new group for the new frequency, and move people to it from the first of a month."                                    |
| Reopen a run with a later one closed for its group or its people           | "The payroll run for {period} was closed after this one. Reopen that run first."                                                                                                                 |
| Reopen a run after a task its closing raised is done                       | "“{task}” is already marked as done, so this run stays closed. Correct the record instead: the next run pays, or takes back, the difference."                                                    |
| Reopen a run after a task of its own is waived                             | "“{task}” was waived for this run. Reopen that task first, then the run."                                                                                                                        |
| Date a terms or parameters row inside a month, or outside its stint        | "A change to terms or statutory parameters is dated the first of a month, or the stint’s first day, and lies inside the stint. A stint’s first terms start on its first day: move them with it." |
| Change a day of a closed month as a team leader                            | "Payroll for this day is closed. Ask HR to correct it."                                                                                                                                          |

A run that is still `PREPARING` cannot be closed, and a closed run or its payslips can be neither edited nor deleted until the run is reopened.

Four more refusals keep what closed months stand on: a law's currency once a company under it has a closed run; deleting a shift pattern a terms row names; deleting a shift definition a roster day uses; and changing a stint's person or company, which is another stint (a transfer). Nothing else is refused because a month is closed: a shift's hours, a pattern's days, a pay group's cutoff, a company's or a law's time zone, a loan with its instalments, a holiday, a company change or a change of law are corrected where they stand.

## 8. Taking pay back

- **Net pay never goes below zero.** What cannot be taken back is one line, "Recovery carried forward" (`RECOVERY_CARRIED`), that brings the payslip to exactly zero. The next run takes the rest, tagged with that month.
- **The deduction cap** ([section 0](0001-hrms-calculation-architecture.md#jurisdiction-settings-and-lookup)) counts what a correction takes back. Past it the run cannot be closed: HR spreads the deduction by hand, and the draft follows.
- **Someone who has left and still owes.** Their last payslip ends at zero, and closing raises one task (`recovery:<employment>:<period>`, with the run's id when it was off-cycle) naming the amount to recover outside payroll. Several leavers on one run share one task (`recovery:RUN:<run>`) that lists each. While they are gone no run takes it; once HR fulfils or waives the task it is settled. If they are paid again first (a rehire, an exit withdrawn), the next run takes it back, and the task can no longer be fulfilled.
- **Someone who has left and is owed.** The next on-cycle run of the pay group that paid them last, or of the company where that group has none open, gives them a payslip of the corrections alone. An off-cycle run that names them does it sooner. The old company does the same for someone who moved to a sister company.

What stays with HR:

- **Closed years.** The run computes amounts. Late interest to a fund, amended yearly filings and any legal limit on recovering an old overpayment stay with HR.
- **A refund or charge decided outside the system.** HR keys it on the law's generic `STATUTORY_REFUND` or `STATUTORY_ADJUSTMENT` row.

## 9. Each act, forward and back

| Act                                           | Forward                                                                                         | Back                                                                           |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Draft a run                                   | Works itself out and follows every change                                                       | Delete it. Only its payslips go; an entry an off-cycle run named is free again |
| Close a run                                   | Pays, posts its leave, marks its entries                                                        | Never. Correct the records; the next run carries the difference                |
| Key, edit, move or delete an entry            | Its month is worked out again; the ledger posts the difference, or the inverse for a delete     | The same, the other way                                                        |
| Write a terms, parameters, company or law row | Every month it reaches is worked out again                                                      | Edit, move or delete the row                                                   |
| Record an exit                                | The last payslip settles the leave; the law's duties become tasks; loans settle on the last day | Clear or move the last day (section 11)                                        |
| Approve a request                             | The decision's own write posts it                                                               | HR corrects or deletes the entry                                               |
| Fulfil a leaver's recovery task               | No run takes the amount again                                                                   | None: a fulfilled task is locked                                               |
| Adjust a balance by hand                      | One immutable row on the ledger                                                                 | A second row the other way                                                     |

## 10. The ledger moves only with its record

Every ledger row is written with the record that caused it, and only once that record stands. If the ledger cannot move, the write does not pass.

- **One writer.** Only `src/data/model/employee_profile/employee_balance/service/` writes `ledger_entry` and `employee_balance`. An administrator's direct write is refused too.
- **It holds leave, claims and what an ad hoc row's own accounts declare.** Pay is not in it: a run reads earlier months from the records and the closed payslips.
- **A run reads HR's manual rows and nothing else of it.** What a window holds is worked out for the day asked (`heldOn` in `posting_plans.ts`), by the sync and by a run alike: the law and the terms of that day, what the window before left on its own last day, the days taken, and what earlier months gave or settled. So a law, a birth date or a leave day corrected years back reaches the month that settled an exit.
- **A record carries its postings.** A leave, claim or ad hoc entry and HR's manual adjustment each carry their ledger rows in their own write. A run posts when it closes, and only leave: overtime taken as time off, and the days an exit settled.
- **An edit posts the difference; a delete posts the inverse.** The ledger keeps every row.
- **Held for approval, nothing posts.** On the final approving decision the request's state change and its postings commit as one statement. A refusal, a conflict or a failure leaves the request waiting and the ledger untouched.
- **A waiting request still holds its days.** The balance does not show it, but the check before a second leave entry counts it.
- **No balance row, no entry.** An entry for a person whose balance row is not open is refused, in the approving decision too, and so is closing a run that settles their leave.
- **Sync.** Entitlements owed by rule are settled by the `ledger` automation, one write per 50 balances. It writes the difference between what is owed and what is posted, so a retry writes nothing twice.
- **A late posting syncs its people.** A leave posting or a manual row in a window that began a year ago or more syncs its people again, so what carried into the next window follows. Every leave year since the person's leave is counted here (`employee_balance.kept_from`) is worked out again, each carrying into the next.
- **A work event syncs everyone** on its day, and again when one that has begun is changed or deleted: an entitlement rule may read it.
- **The law's effects on an entry** run under the system identity, whoever keyed the entry, and only once it stands. A request still waiting raises nothing; its approval raises them.
- **No locks.** No write holds a lock across statements, and nothing here uses a transaction that spans statements.

## 11. When an exit is cancelled or its date moves

An exit's tasks name its stint and last day in their `occurrence_key`: `…:<employment id>:exit:<last day>`. A moved last day is another fact, so its key changes. A law writes only the key: its `:exit:` makes the task an `EXIT_DUTY` where the law's tasks are taken in (`registrations.ts`).

The leave is not a dependant: the last payslip settles it ([section 0](0001-hrms-calculation-architecture.md#exits)). Under a draft, changing the exit's `encash_leave`, moving the last day or cancelling the exit changes the draft. After that run is closed the next run carries the difference, and closing it moves the days back. A manual adjustment, a leave day or a change of law that moves that leave is followed the same way. Each exit settles what its own stint was granted and took, also where the person came back within the leave year.

A moved last day takes along a loan's final settlement that no closed run took, in the stint's own write.

The rest is the stint's effect, which runs the routine in `src/data/model/employee_profile/service/dependants.ts`: a cancelled exit's loan back on its instalments, then the exit's tasks. It is safe to repeat.

What the routine does to each dependant of an exit that no longer stands:

| Dependant                     | No closed run paid it                              | A closed run paid it                                       |
| ----------------------------- | -------------------------------------------------- | ---------------------------------------------------------- |
| Exit tasks (the law's duties) | Open ones are superseded                           | Open ones are superseded; a fulfilled one keeps its record |
| Loan final settlement         | Back to monthly instalments over the loan's period | Stands                                                     |

Then, for an exit that stands (the new last day of a moved exit, or an exit raised again), its superseded tasks are opened again. None is raised twice, and one HR waived stays waived.

No law supersedes an exit's tasks. This routine does, the same way for every jurisdiction.

## 12. Invariants of the ledger and its tasks

A hard invariant (H) must always hold. A watch (W) can be reached by a legitimate act and is only reported.

| #   | Invariant                                                                                      | Enforced by                                                                    |
| --- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| H1  | A balance figure equals the signed sum of its ledger rows per account, code, period, measure   | The one writer; proved by the tests' oracle                                    |
| H2  | Every ledger row names its source, period, measure and amount                                  | A database check on `ledger_entry`                                             |
| H3  | A ledger source that still holds something exists, and a run is one only once it is closed     | Deletes carry inverse postings; proved by the tests' oracle                    |
| H4  | Only posting, sync and HR's manual row write the ledger and the balance                        | The model write rules and the one writer                                       |
| H6  | An entry shown as paid by a closed run has that run's payslip for its person                   | The closing's own write; checked for runs with a pay date in the last 2 months |
| H7  | Stints of one person never overlap; one on-cycle run per group and period; a closed run stands | Database constraints and state rules                                           |
| H9  | No open exit task on a stint that is not an exit, or for a last day that moved                 | The routine in section 11; proved by the tests' oracle                         |
| W1  | A leave entitlement, or what is left of it, below zero                                         | Watched by the tests' oracle                                                   |

A manual deduction may take a window below zero: days taken stay taken, and HR's row is HR's decision. Claims past their yearly limit are not a finding: payroll pays them up to it.

## 13. No integrity check in the product

The invariants hold by design: one writer, database constraints, and runs that look at every closed month each time. The product runs no check over the workspace and raises no integrity task (owner, 2026-11-15).

`tests/integrity_oracle.ts` is the tests' own oracle for H1, H3, H6, H9 and W1: it reads a test workspace whole and returns findings. Nothing in `src` imports it.

## 14. How it is attacked and tested

Every figure is compared with a history in which the record was never wrong. A law pack is only the fixture.

**Random lives** (`tests/lives/`). A life is a few people in two companies and three pay groups to whom anything may happen, in any order: hires, exits, rehires, late signatures, edits and deletes of every kind of record, drafts made and deleted, runs closed and reopened. After every close, all closed months must equal a company that never had anything wrong, to the cent. Bonuses and instalments are also counted from their dates alone, so a day two months both took, or neither did, is noticed. `HR_SEED` replays one life and `HR_LIVES` runs more; a failure prints its seed and the few acts that still make it fail.

| File                                 | Proves                                                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `tests/lives/payroll_lives.test.ts`  | New random lives on each run, on the calculation itself                                                                    |
| `tests/lives/database_lives.test.ts` | The same lives on the real workspace: real writes, drafts kept by the automation, real closes and reopenings               |
| `tests/lives/faults.test.ts`         | Payroll broken on purpose, one fault at a time: the lives must notice each one. A fault they miss could be in the real one |

**The acts, one by one,** through the models' own writes:

| File                                                                                                                    | Proves                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `tests/runs/drafts.test.ts`                                                                                             | A draft changed before it is worked out; one a formula stops; one whose closing waits; no entry paid twice      |
| `tests/runs/run_deletes_and_order.test.ts`                                                                              | Drafts go in any order; closed runs are locked; months close oldest first; what an off-cycle run may name       |
| `tests/runs/reopening.test.ts`                                                                                          | Runs reopened from the last one back, closed again or deleted: as if closed once; what keeps one closed         |
| `tests/runs/approvals.test.ts`                                                                                          | Who decides; what a waiting, rejected or approved request does to the balance and the runs; closing by approval |
| `tests/runs/off_cycle_admission.test.ts`, `tests/runs/deduction_ceiling_validation.test.ts`                             | Off-cycle runs of deductions, transfers and leavers; whom and what one names; the deduction cap                 |
| `tests/runs/pay_groups.test.ts`, `tests/runs/pay_group_corrections.test.ts`                                             | One group a run; a draft holds nobody; an old month is worked out on the group that ran it                      |
| `tests/corrections/paid_period.test.ts`                                                                                 | A draft that carried, made again; a recovery past the deduction cap; net pay at zero                            |
| `tests/corrections/back_pay.test.ts`                                                                                    | A later-signed raise, one keyed late, and either edited, moved or deleted afterwards                            |
| `tests/corrections/company_and_approvals.test.ts`                                                                       | Holidays and events of one company, two or one person; a change dated in a closed month, decided later          |
| `tests/corrections/mistakes.test.ts`, `tests/corrections/mistaken_stint.test.ts`                                        | What HR keys wrongly beside its figures: a stint, a dependant, an entry of another person; a closed run         |
| `tests/calculation/post_cutoff_unpaid_leave.test.ts`, `tests/calculation/full_month_unpaid_leave.test.ts`               | Each no-pay day is taken once, in its own month, over cutoffs, wholly unpaid months and random edits            |
| `tests/calculation/month_runs_parity.test.ts`                                                                           | A month owes the same whether paid by one run or several                                                        |
| `tests/calculation/dated_pass_contributions.test.ts`                                                                    | A scheme that depends on a dated work pass, moved before and after its month closes                             |
| `tests/dated_changes/exits.test.ts`, `tests/ledger/exit_leave_settlement.test.ts`, `tests/loans/loan_lifecycle.test.ts` | An exit, its leave and its loans, forward and back                                                              |

**The ledger:**

- `tests/ledger/integrity.test.ts`: a workspace worked through its real acts has no finding; each invariant, broken on purpose, yields exactly its finding.
- `tests/ledger/postings_once.test.ts`: a posting that runs again adds nothing.
- `tests/ledger/usage_limits.test.ts`: limited claims are paid in the order of their dates, whichever was keyed or deleted first.
- `tests/ledger/entitlement_fuzz.test.ts`: random facts for one person under each rule shape: every leave row answers, a repeat moves nothing, and the open window holds what its rule says. `HR_SEED` replays, `HR_PEOPLE` raises the number of people.
- `tests/ledger/entitlement_every_day_newcomer.test.ts`, `tests/ledger/entitlement_every_day_long_server.test.ts`: one person through a year and more of the real sync; on every day looked at, a sync started by hand must write nothing.

## 15. States with no automatic way back

Each has its manual way out.

| State                                                                   | Manual way out                                           |
| ----------------------------------------------------------------------- | -------------------------------------------------------- |
| Someone who has left still owes after their last payslip                | One task names the amount; it is settled outside payroll |
| A closed run paid a loan's final settlement, and the exit was cancelled | It stands. Nothing is rescheduled                        |
| A fulfilled task whose cause was cancelled                              | It keeps its record                                      |
