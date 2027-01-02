# Core mechanisms, run through

One invented example followed from setting up a company to an exit. Each step says what the HR user does, what the system writes, and where it shows. Structure is in [the architecture](0001-hrms-calculation-architecture.md); correcting any step is in [corrections and integrity](0007-corrections-and-integrity.md); each country's own figures are in [statutory coverage](0009-statutory-coverage.md).

**The example.** A company called "Example Co" has one monthly payroll. It hires "the employee" on 3,000 a month. Every name and figure here is invented. To keep the arithmetic visible, the example's law is assumed to say:

- proration by calendar days, rounding to 2 places;
- an annual leave row granting 14 days per service year, carrying one window, with a `payout`;
- a no-pay leave row, `NPL`, with `paid_share` 0;
- a medical claim row with a yearly limit of 500.

A real jurisdiction's rows differ; the mechanism does not.

```mermaid
flowchart LR
  setup[Company, pay group,<br/>pay methods] --> hire[Hire:<br/>stint and first terms]
  hire --> month[The month: roster, leave,<br/>claims, ad hoc, loans]
  month --> run[Payroll run<br/>a draft that follows the records]
  run --> closed[Closed: paid]
  closed --> month
  hire -- sync --> balance[Ledger and balance]
  month -- posting --> balance
  closed -- leave it gave or settled --> balance
  balance --> run
  closed -- what was paid --> run
  closed --> change[Change of terms]
  closed --> exit[Exit and final pay]
```

## 1. Set up the company

| HR does                                                                                                                                          | The system writes                                                                                                          | Where it shows        |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Creates the company and names its jurisdiction                                                                                                   | An `entity`. Once it has changes or stints its jurisdiction cannot change                                                  | Entities              |
| Fills the bank and the time zone, then adds a change from the company's first day with the employer details the law asks for and any pay methods | The entity's own fields and an `entity_change`. The law's rules check the change; its effects raise the registration tasks | Entities; Obligations |
| Creates the pay group: monthly, pay day 25, cutoff day 1                                                                                         | A `pay_group` with its `payment_schedule`                                                                                  | Entities              |
| Publishes the holiday calendar and defines shifts and shift patterns                                                                             | `holiday`, `shift_definition`, `shift_pattern` rows                                                                        | Entities              |

What to expect:

- **Pay group.** A pay group is one payroll: frequency (monthly, twice a month, every ten days), the pay day of each cycle, how a pay day on a non-working day moves, and the cutoff day.
- **Cutoff.** With cutoff day 1, a cycle's attendance is its own salary days. With a later mid-month cutoff (`from <= lastAttended < to`), a monthly cycle's attendance runs from last month's cutoff day to the day before this month's; approved unpaid-leave slots through month-end (`lastAttended..coverageEnd`) are also deducted in that cycle, and the next cycle skips them; one entered after the run is closed still counts in the month it was taken, and the next run carries it as that month's (each day priced at the calendar month it fell in). Pure-arrears schedules (`lastAttended < from`, such as semi-monthly payrolls attending the previous half) keep partial unpaid leave in its own attendance cycle unless the entire period is unpaid. How a closed month is worked out again: [corrections and integrity](0007-corrections-and-integrity.md) and [inner mechanisms](0012-inner-mechanisms-diagrams.md).

```text
  Example: monthly pay group, cutoff day 21
  Salary period (Apr):   |=========== 1 Apr .. 30 Apr ===========|
  Attendance window:     |21 Mar .. 20 Apr|
  Post-cutoff tail:                       |21 Apr .. 30 Apr|
    - Approved BEFORE Apr closes --> deducted in Apr (May skips; early return refunds Apr)
    - Approved AFTER Apr closed  --> still Apr's; May carries the difference (NPL, CPF/EPF, SDL)
    - Pricing divisor            --> each unpaid day uses its own calendar month's days/working-days
```

- **Pay methods.** The employer's optional methods are [section 0's](0001-hrms-calculation-architecture.md#company-methods). Each applies only where it pays at least the law. Which rows read them in each country is in [statutory coverage](0009-statutory-coverage.md).
- **The company screen** shows the company's own fields and its dated facts as one list (fact, value, from), edited in place and saved with the company.

## 2. Hire

| HR does                                                                                                                                                                               | The system writes                                                                                                                                                                                                                                                                                                                                                         | Where it shows                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Creates the person, or invites them and lets the accepted invitation create the profile                                                                                               | An `employee_profile`, with the particulars that never change: date of birth, identity number, gender, bank                                                                                                                                                                                                                                                               | People                         |
| On the profile's Contract tab chooses Hire: first day 16 June, 3,000 monthly, normal hours and days, shift pattern, agreed allowances, and what the law asks to be told of the person | In one write: an `employment` from 16 June with its first `contract_terms` and `statutory_parameters` rows, both dated 16 June. The write checks the terms against the law in force that day: hours and work region refuse, and its rules (minimum wage, category) warn. The law's effects raise the new-hire tasks. The `ledger` automation is scheduled for this person | People; Obligations            |
| In the profile's Family section adds a spouse, and a child with a date of birth                                                                                                       | `dependant` rows. Every count a scheme reads comes from them                                                                                                                                                                                                                                                                                                              | People                         |
| Nothing                                                                                                                                                                               | The sync opens the person's `employee_balance` and posts each leave row's `entitled` and each limited claim row's `limit` for the current window. A child's birth date opens the leave rows that name `CHILD_BIRTH`                                                                                                                                                       | The employee profile's balance |

What to expect:

- **Entitlement is a rule, not a number HR types.** The balance shows `entitled 14` because the row says 14 for this person in this window. If the row prorates a first year or counts service bands, the figure follows that rule.
- **A change known ahead**, such as a raise from next month, is a terms row dated ahead. An expected birth is a dependant with its expected date.

## 3. Roster, attendance and overtime

| HR or the employee does                                                         | The system writes                                                                   | Where it shows |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------------- |
| Nothing, for an office worker                                                   | Nothing. A day with no roster row is a day worked as the agreed shift pattern plans | —              |
| Plans a shift worker's month, by hand or by importing the plan sheet            | One `roster_entry` per person and day: the shift, and any planned overtime          | Work           |
| Clocks in and out at the kiosk                                                  | `actual_worked_intervals` on the work day's `roster_entry`, at the server's time    | Work           |
| Marks planned overtime as time off instead of pay, where the law has such a row | `overtime_as_time_off` on the day                                                   | Work           |

What the run will do with it:

- **A supplied roster is the source of truth for that person's cycle.** A planned work day the roster leaves out, with no leave and no published holiday, is an absence. So is a planned work day with no clock. An absence comes off the basic at `PRORATED`; it has no line of its own.
- **Overtime is paid only from the plan.** The clock verifies it and never creates it. A clock on a rest day with no planned overtime pays nothing. The clocked time inside the plan is paid to the minute: the law pays overtime worked and sets no rounding unit.
- **Overtime taken as time off** pays nothing; closing the run posts the awarded hours to the law's hour-counted leave row.
- **A holiday** applies by its date. Work on it pays the law's holiday row; on a rest day the law says which row. A holiday that replaces one that fell on a rest day is given only to those off on the replaced date. Whether someone was off reads their roster for that date, or their agreed week where the roster has no row. HR's procedure is in [holidays](0013-holidays.md).
- **The roster's day type sets the overtime band**, not the weekday: a weekday rostered as a rest day and worked pays the rest-day row, and a Saturday rostered as a work day pays its planned overtime at the workday row.
- **The law's roster rules and warnings** (daily hours, overtime caps, consecutive days, weekly rest) are worked out when the day is written and kept on the day as findings; for now none refuses the day. A day outside the stint, a shift of another company or intervals that overlap are refused.
- **Days rostered past a person's last day** are neither absences nor pay.

## 4. Leave

The employee asks for two days of annual leave, 8 and 9 July. No seeded team lets staff submit leave or claims: give the team the `requester` policy, or HR keys the entry and it posts at once.

| Step                             | The system writes                                                                                                                               | Where it shows                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| The employee submits the request | A `leave_catalog_entry` with four half-day slots, held for approval. Nothing on the ledger                                                      | The reviewer's approvals                      |
| While it waits                   | The four slots are held: a second request for the same days is refused, and the days count against what is left when another request is checked | —                                             |
| Their manager approves           | On the decision, in one statement: the request is approved and `leave/ANNUAL_LEAVE/<window>/used +2` posts                                      | Events → Payroll entries → Leave; the balance |
| Nothing                          | The law's effects on the entry run now, under the system identity                                                                               | Obligations                                   |

What to expect:

- **A request is refused at once** when the window does not hold the days, or when leave already covers a half day. A payroll draft never stops one: it is worked out again with the leave once that is approved.
- **Rejected or withdrawn**, the record is taken back and nothing was posted. Only the requester can withdraw; a reviewer rejects.
- **Nobody changes a waiting request**, HR and the reviewer included. A reviewer who wants other days requests changes; the employee alone then saves the entry, and the review starts again.
- **Paid leave makes no payslip line.** A day of `NPL` does: see the run below.
- **A half day is taken once** across all of a person's leave, until the slot is removed from its entry.

## 5. Claims and ad hoc entries

| HR or the employee does                                              | The system writes                                                                                                    | Where it shows                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| The employee claims 400 of medical costs                             | A `claim_catalog_entry`, held for their manager the same way. On approval: `claim/MEDICAL_CLAIM/<year>/used +400`    | Events → Payroll entries → Claims |
| Later the same year, claims 300                                      | The whole 300 posts. The row's limit is 500 and the earlier claim took 400, so the run pays 100. The entry keeps 300 | Events → Payroll entries → Claims |
| HR keys a bonus of 1,000 on the bonus row                            | An `adhoc_catalog_entry`. It posts to the ledger only if its row declares accounts                                   | Events → Payroll entries → Ad hoc |
| HR keys a refund a fund decided, on the generic statutory refund row | An ad hoc entry. It posts to the account its row names; the next run pays it                                         | Events → Payroll entries → Ad hoc |

What to expect:

- **A yearly limit is used in the order of the claims' own dates** (on one day, by id), whichever was keyed first. An earlier claim keyed late takes its share, and the next run takes back what the later one was paid beyond the limit.
- **A tax instalment the authority directs** (Malaysia's CP38) is an ad hoc entry. It is deducted and counted as tax withheld. It posts to its own account, so the PCB year-to-date the next months read leaves it out.

## 6. Loans

| HR does                                       | The system writes                                                                                                                                                        | Where it shows                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| Creates a loan of 1,200 repaid over 12 months | A `loan_catalog_entry` and, in the same write, twelve `loan_catalog_entry_repayment` rows of 100, one a month. The row's eligibility rule, if it has one, is checked now | Events → Payroll entries → Loans |

What to expect:

- **Loans never touch the ledger.** What is outstanding is the principal less the repayments. A loan, its principal and an instalment a closed run took stay editable; deleting the loan deletes its instalments, and the next run gives back what closed months took.
- **Each run recovers the instalment dated in its attendance.** A later month's stays open. Recovery is on-cycle only.
- **An instalment is held to the law's monthly deduction cap** when it is keyed and again when the run is closed. What a month's pay cannot cover is carried forward to the next run.

## 7. The payroll run

HR creates the on-cycle run for July, for Example Co's one pay group.

```mermaid
flowchart TD
  create[HR creates the run] --> checks{A cycle of the group,<br/>not covered, law in force?}
  checks -- no --> refused[Refused, nothing written]
  checks -- yes --> preparing[PREPARING<br/>payslips being worked out]
  preparing --> months[Every closed month again, oldest first,<br/>then July: one pass per person and month]
  months --> draft[DRAFT<br/>holds nobody, posts nothing,<br/>may be deleted]
  draft -- a record changes --> preparing
  draft -- HR closes it --> closed[CLOSED: paid, locked<br/>marks, leave postings, tasks]
  closed -- the last one, reopened --> preparing
```

**How it is worked out.** The run is saved at once, as `PREPARING`, and the `payroll_calculation` automation fills its payslips, a page of people at a time. When everyone is done it is a `DRAFT`. Whatever pay is worked out from changes after that (a clock, a claim, a raise, the law), the draft is worked out again for the people the change can reach: within seconds, with nothing to press.

**What a month takes.** The same rule for July and for every closed month before it. What waits for approval is not taken.

| Source                      | Taken when                                                                                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stints                      | Of this company, covering days of the period, whose terms name this pay group on the period's last day. One payslip per person                                                          |
| Roster days and leave slots | Dated in the month's attendance window, plus approved unpaid-leave slots through the salary period's end (`coverageEnd`, capped at an exit's last day) on overlapping mid-month cutoffs |
| Claims and ad hoc entries   | By their own date: the first month whose attendance reaches it. One dated before the first closed month goes to that month                                                              |
| Loan repayments             | Dated in the attendance window                                                                                                                                                          |
| Leave cash-outs             | Whole, in the first month whose attendance reaches their first day. An exit's leave is no entry: the last payslip settles it, worked out from the law and the records                   |
| Totals so far               | The tax year's and the last twelve months', added up from the months before it as they are worked out again                                                                             |

A day is attended once: a month goes on from the last day an earlier one attended of the stint, whichever pay group had it.

**What is paid for earlier months.** Each closed month is worked out on the records as they stand now, less what closed payslips paid for it. The difference is on July's payslip, each line tagged with its month. Nothing says which months changed, and nothing needs to.

**The subtotals, in order.** Suppose July has 31 days and the employee took one day of `NPL`.

```text
BASIC        3,000.00   the agreed salary
PRORATED     3,000.00   less days not employed and absences (none in July)
PAID_BASIC   2,903.23   less the NPL line: 3,000 ÷ 31 for one day
...          + allowances, overtime, the 100 claim, the 1,000 bonus, each at the subtotal its row names
statutory    each scheme in dependency order, on the subtotal its law names
NET          after employee contributions, tax and the 100 loan instalment
...          then any difference for an earlier period, each line tagged with its period
```

In June, the joining month, `PRORATED` was 1,500.00: 15 of 30 calendar days from 16 June.

**What it writes.** As a draft, only the run and its payslips.

| Written                  | Detail                                                                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `payroll_run`        | Company, pay group, period, salary coverage, pay date and state. The coverage and the pay date come from the group's schedule. The run prices on the law in force on its pay date |
| One `payslip` per person | Totals and the breakdown as calculated: checkpoints, lines, statutory amounts. Only a payslip whose figures differ is written again                                               |

**Creating it refuses** when: the period is no cycle of the group, a later one is closed, or its days are already covered; the group already has a run for the period; its schedule has no day to pay on; or no law is in force on its pay date. What waits for approval does not stop it. A loan recovery past someone's pay is carried forward, never refused ("Recovery carried forward").

**When it cannot be worked out**, because a record is missing or two disagree, the run stays `PREPARING` and says on itself what is in the way (`calculation`: `stuck`, with the reason); the run screen shows those words. Correct the record and it goes on by itself. A pass that died is started again after fifteen minutes; one still not through after thirty is marked stuck.

**Off-cycle.** An off-cycle run is for what cannot wait: a bonus, a severance, or a closed month to be put right now. HR names the ad hoc entries it pays, the people whose closed months it settles, or both. The run holds both lists, and only it can change them while it is open. Only they get a payslip, and it pays no salary of its own. Only rows marked `off_cycle_eligible` may be named; a recurring item is refused, and so is an entry already paid or named by another run. Statutory schemes still apply, on the month's total, so the month owes the same as if the entry had gone on-cycle. A leaver's off-cycle run goes on the period of their last day, for their own pay group. It never takes money back from someone still employed: closing it refuses, and the next on-cycle run takes it back.

## 8. Payslip, salary listing and bank file

| HR does                                       | The system writes                                                | Where it shows                                |
| --------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------- |
| Opens the run and reads each payslip          | Nothing                                                          | Payroll                                       |
| Exports the salary listing or overtime report | A spreadsheet built from the run's saved payslips                | Payroll runs table, or an open run's payslips |
| Exports a bank file                           | A bank payment file in one of the template's layouts             | Payroll                                       |
| Reviews annual tax reporting                  | A report of the year's paid items and checks for missing details | The closing run's task under Obligations      |

### Annual tax reporting

Payroll groups findings by source run and duty. The task lists the cases and uses the earliest deadline. A monthly remittance keeps its original company and period key even if there are several runs. A hire or departure recorded independently of payroll still has its own duties. For a grouped recovery, check every final slip and collect all listed amounts before closing the task.

Each qualifying closing run creates one annual tax task. It shows the deadlines for the employer filing and individual statements. Several tasks for the same registered employer and year share a filing history. Where two payroll groups have reciprocal `annual_filing_partner` codes, open the standard group with access to both. A reviewer with access to just one group can review only its figures.

The server works the year out and stores it on the task (`tax_figures`, by the automation of that name): from the closed runs' saved payslips, the records as they stand and the details HR gave. The task's screen lays the stored year out and works nothing out. The stored year follows the records, on an open task and on a completed one:

| What happens                                                           | Worked out again                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------- |
| The task is raised, or HR imports its details                          | That task                                                |
| A run of the company is closed or reopened                             | Every task of the company                                |
| Something the forms print of a person, a company or the law is written | Every open task; a completed one when HR chooses Refresh |

What was filed is each archived version, which never changes. A year stays amendable after its task is done: where the stored year differs from the latest archive, the task says so and offers **Create revision**.

1. Read the figures on the task; **Refresh** asks for them again (**Review payroll** on a task that holds none yet). The **Detailed report** shows each employee's items and amounts by month. The dated jurisdiction's registered effect maps items to boxes. Unmapped items and incomplete closing runs block generation. For a period-based return, a correction tagged to a past year revises that year. For a cash-based return, the pay date determines the year.
2. Enter benefits, identifiers or prior-employer figures in **Additional details**. Import the workbook and resolve the checks. The task keeps what was imported (`tax_inputs`).
3. **Generate package** stores a restricted ZIP version of the year the task holds; figures worked out again meanwhile are reviewed again first. Singapore includes an IR8A workbook and employee drafts with supported appendices. Malaysia includes EA and CP8D. Indonesia includes BPA1 XML. The Philippines includes 2316 and a 1604-C draft. Japan and Thailand include employee drafts. China, Taiwan and Vietnam include schedules and income summaries. Review the portal instructions in the archive.
4. To issue approved PDFs, name each file with its employee number, check the displayed matches and choose **Issue privately**. Each linked employee can download their own copy in **My tax statements**. Prior versions stay available. For Coretax, use the certificates returned by the authority.
5. After filing outside HRMS, attach the acknowledgement to the archived version, enter its reference and date, and mark the task as done. The receipt locks on save. A revision creates a new archive and requires its own receipt. Check the authority's correction procedure before submitting revised records.

The salary listing is one main sheet per run, plus a shared **Line details** sheet. Every figure is a payslip's own line or total, so each can be traced. An export reads the run; it changes nothing.

- **Who.** Position, department, employee code, name, ID number, date joined, last day. Frozen through the name.
- **Catalogue columns.** One column per catalogue item and party, ordered by saved subtotal, then catalogue identity. Amounts do not change the column order. What adds is positive; what takes off is negative. Earlier-period corrections add to the same catalogue column. Employer refunds stay negative, separate from employee deductions. A subtotal with lines may close its coloured band, labelled **PERIOD ONLY**: it is the saved checkpoint for that run's own period, while catalogue columns also include carried differences. Unused internal checkpoints are omitted.
- **GROSS PAY** stands before the first band that holds a statutory deduction.
- **TOTAL TAX WITHHELD** comes right after the band that holds calculated tax, or before net pay if there is no calculated-tax line. It counts every tax the payslip withholds: the tax scheme and any instalment the authority directs (Malaysia's PCB and CP38).
- **NET PAY**, then the **employer's portion**, one column per scheme.
- **COST TO COMPANY** = saved net pay + saved employee statutory contributions + saved tax withheld + saved employer cost. This is the listing's cash-outlay summary; it does not reprice catalogue items.
- A `TOTAL` row sums each column.
- **Line details** names the run sheet, employee, run period, line period, source, catalogue code, description, party, subtotal, direction, quantity, unit, signed amount, currency and company. PCB and CP38 remain separate catalogue columns; tax withheld is a summary, never a second deduction. Intermediate tax-formula steps not saved on the payslip are not invented by the export.
- All selected rows are read. A missing employment, unreadable breakdown or invalid saved total refuses the export instead of silently dropping a person or substituting zero. Financial values come from the saved payslip; identity and job columns come from linked employment records.

The overtime report is one sheet per run: each person's overtime hours, what the run's payslips paid for each overtime item, and any hours banked as time off. Two shared sheets follow.

- **Daily details** lists each day with overtime, banked hours, or work on a rest day or a holiday.
- **Line details** lists every overtime line under the period it belongs to, so what a run carried for an earlier month shows there.
- **The pay is the saved payslips'**; nothing is priced again. **The hours are the approved roster as it stands today**, read as payroll reads a day. So a closed run's hours can differ from what it paid, and the difference is the next run's carried line.

A bank file, the listing and the overtime report can each be made from a draft too: a file is what the payslips say when it is made, and making it changes nothing.

## 9. Closing the run

A draft holds nobody: records change under it and it follows, and it can be deleted at any time. HR checks the payslips, makes the payment and closes the run. An HR controller asks; the HR Manager approves, or closes it directly.

| HR does        | The system writes                                                                                                                                                                                                                                                                                                                                                                                    | Where it shows       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Closes the run | In one write: the run moves to `CLOSED`; the leave, claim, ad hoc and loan repayment entries it paid show it (`payroll_run_id`); overtime taken as time off and the leave an exit settled post to the ledger; one task names what leavers still owe. Then the entitlement sync runs for the people paid, and the law's run effects raise the period's tasks: remittances, filings and yearly returns | Payroll; Obligations |

Closing calculates nothing: the run closes at the figures HR saw. It refuses, and says why, when:

- the cycle has not begun, or an earlier month of the group is still open;
- another run was closed for someone it pays since it was worked out. It is worked out again, and can then be closed;
- another run of the same people is waiting for approval to close. A waiting run stands still until it is decided;
- a rule of the law fails, such as the monthly deduction cap;
- it is off-cycle and would take money back from someone still employed.

A closed run cannot be deleted and its payslips stand. What it paid can still be corrected at its source: see the next section. A run closed by mistake, before anyone was paid, is taken back with **Reopen run** on its screen: the last one closed, while none of the tasks its closing raised is done. Its payslips stop counting as paid, employees no longer see them, and it is worked out again like any draft. HR marks a task as done on its own screen, or several at once with Edit on the list; a done task is dated that day unless HR gives another, and locked.

## 10. Correcting a closed month

July is closed and August is a draft. HR finds that two hours of planned overtime on 14 July were never keyed.

| HR does                                                   | The system writes                                                                                                                                                                | Where it shows           |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Opens the roster day of 14 July, adds the hours and saves | The roster day. The July payslip does not change                                                                                                                                 | Work                     |
| Nothing                                                   | The August draft is worked out again: July on the records as they stand, less what July paid, as lines tagged July. With no August run yet, the same happens when HR creates one | Payroll → the August run |
| Reads the August payslip                                  | Under "Adjustments for earlier periods": the overtime for July, and what it moves in contributions and tax                                                                       | The payslip              |
| Closes August                                             | July is now settled: worked out again, it owes nothing more                                                                                                                      | Payroll                  |

HR keys no amount and picks no period: the correction is the record itself, with its real date. The whole rule, with what is carried, what is refused and how approvals fit, is in [corrections and integrity](0007-corrections-and-integrity.md).

## 11. Balances and the ledger

Each person has one balance:

| Shown    | Comes from                                                             |
| -------- | ---------------------------------------------------------------------- |
| Entitled | The sync, from the row's rule and the person's facts; HR's manual rows |
| Carried  | The sync, from the window before                                       |
| Used     | Leave entries, and claim entries up to the limit                       |
| Left     | `entitled + carried + limit − used`, worked out, never stored          |

Pay and statutory totals are not balances: a run adds them up from the months. HR reads the balance and the ledger on the employee profile, where it adds manual adjustments. How the ledger is keyed and written is in [the architecture](0001-hrms-calculation-architecture.md#6-ledger-and-balance). How each figure is worked out and when, and how a leave request is checked against it, is in [leave entitlements](0014-leave-entitlements.md).

When the law changes an entitlement, the balance moves by the difference. If the law raises the example's 14 days to 18, the sync posts `entitled +4`. Days already taken stay taken.

## 12. Year or window turnover

Nothing is closed and nothing is typed.

| When                                                                                                       | The system writes                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The employee's service year turns (16 June next year)                                                      | The closing window settles once, under the law and the terms of its last day. A new window opens with a new key: `entitled 14`, and `carried` by the row's carry rule |
| A calendar-year row turns on 1 January                                                                     | The same, for everyone on that row                                                                                                                                    |
| A day comes on which a figure moves: a band or a qualifying month reached, a child's age, a row's own rule | The sync woke itself for that day when it last ran. It posts only what differs; days taken stay taken                                                                 |
| The first pay date of a new tax year                                                                       | Nothing. That month reads an empty year: pay and statutory totals start again                                                                                         |
| A year or service window began before 1 January three years ago                                            | It leaves the balance through a dated ledger row. The ledger keeps every row                                                                                          |

In the example, with 5 of 14 days left at the turn and a carry of one window, the new window shows `entitled 14, carried 5`. Without a carry rule the 5 days lapse.

A tax row settles the year by its own law, inside the ordinary run: there is no year-end step.

## 13. A change of terms

The employee is promoted to 3,500 from 1 October.

| HR does                                                                                                     | The system writes                                                                                                                                                                         | Where it shows |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| On the Contract tab adds a change from 1 October: the new rate, the new job title and the day it was signed | One `contract_terms` row dated 1 October, holding only what changed. The write checks the employment as it stands from that day against the law. Dated ahead, the row is not yet in force | People         |
| Nothing                                                                                                     | The sync runs for this person: at once for a row in force today, otherwise on its day. The stint, the balance, the service start and any loan carry on                                    | The balance    |

What to expect:

- **A change may start in a closed month.** The row takes its real date, and the next run pays what it adds for those months. Where the law counts back pay in the month it was agreed, the signed date puts it there ([corrections and integrity](0007-corrections-and-integrity.md)).
- **A wrong change** is edited, moved or deleted on its own row ([dated changes](0011-dated-changes.md#3-writing)).
- **What the law is told of the person**, such as a new residency or marital status, is a `statutory_parameters` row from the first of a month, in the profile's Statutory parameters section.
- **A transfer** to another company is one sheet: see [transfer semantics](transfer-semantics.md).
- **A life event** keeps its real date: a birth is a dependant, and a marriage or a long illness an event on the stint. The leave it opens appears on the balance after the save.

## 14. An exit

The employee resigns; the last day is 20 November.

| HR does                                                                                                                                 | The system writes                                                                                                                                                                                                 | Where it shows                                |
| --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| On the Contract tab chooses **End contract / Offboard**: last day, exit ground, whether to pay out leave, when final pay is due, reason | The stint's last day, 20 November, and its exit with these answers                                                                                                                                                | People                                        |
| Nothing                                                                                                                                 | In that same write, one final settlement repayment of all each loan still owes, on the last day. What final pay cannot cover is carried, and the final run names it in one task for HR to recover outside payroll | Events → Payroll entries → Loans; Obligations |
| Nothing                                                                                                                                 | The law's exit effects raise the exit duties, each keyed to this exit                                                                                                                                             | Obligations                                   |
| Nothing                                                                                                                                 | The sync prorates the leaving year's entitlement by the row's rule                                                                                                                                                | The balance                                   |
| Keys any notice pay or severance as ad hoc entries                                                                                      | Ad hoc entries on the law's rows                                                                                                                                                                                  | Events → Payroll entries → Ad hoc             |
| Runs November                                                                                                                           | The final payslip: salary for 1 to 20 November, the leave left paid out at the row's `payout`, the loan settlement, the entries. Closing it takes the days off the balance, which ends at zero                    | Payroll                                       |

What to expect:

- **The final run is the one covering the last day.** It pays everything up to that day, and no later run pays a salary on this stint. A rehire is a new stint and leaves the exit as it was. What a later correction owes someone who has left is on the next run of the pay group that paid them last, or of the company where that group has none open, or sooner on an off-cycle run that names them.
- **The leave is settled by the final payslip,** as [section 0](0001-hrms-calculation-architecture.md#exits) says. What follows a changed decision, a moved last day or a cancelled exit is in [corrections and integrity](0007-corrections-and-integrity.md).
