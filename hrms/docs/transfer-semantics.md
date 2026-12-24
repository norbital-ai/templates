# Transfer semantics

Reference: the rules for stints, transfers, service, loans and exits. The source tree is the final authority. [The architecture](0001-hrms-calculation-architecture.md) holds the structure, [dated changes](0011-dated-changes.md) a change inside a stint, and [corrections and integrity](0007-corrections-and-integrity.md) what a write over a closed month does and what follows a cancelled or moved exit.

## 1. Terms

- **Stint** — one `employment`: a person with one company, from a first day to a last day. A person has a list of stints and one `employee_balance`, not a balance per stint.
- **Ending** — how a stint ended, as HR recorded it with the last day (`employment.ending`): an exit, or a transfer to the stint that continues it. Nothing reads dates or other stints to decide it.
- **Same-jurisdiction transfer** — the next stint's jurisdiction code (its company's `settings_code`) equals the one before. The company changes; the law does not. The old stint's ending is a transfer.
- **Cross-jurisdiction transfer** — the next stint's jurisdiction code differs. The employment under the old law ends, so the old stint's ending is an exit; a new one under the new law begins.
- **Rehire** — a new stint after an exit, however soon.
- **Change of terms** — a `contract_terms` row inside the stint: a raise, a promotion, a new pay group. The stint goes on.
- **Life event** — a `dependant` or an item in the stint's `events`, with its real date. The stint goes on.
- **Termination** — HR ends the stint: its last day, and the ground it ends on. This is an exit.

The comparison is always by **jurisdiction code**, never by entity id: a law is one jurisdiction whatever changes it has had.

## 2. Stints

```mermaid
flowchart LR
  hire[Hire<br/>stint from its first day] --> open[Open stint<br/>terms and parameters<br/>change by date]
  open -- transfer --> next[Last day set;<br/>its ending names<br/>the next stint]
  open -- terminate --> exit[Last day set;<br/>its ending is an exit]
  exit -- rehire --> hire
```

1. A stint has no state. It is open while it has no last day. A last day and an ending are saved only together, and clearing the last day clears the ending.
2. Stints of one person never overlap. The rule is the person's, so it covers a stint with another company. A new stint waits until the open one has its last day.
3. A transfer ends one stint and starts the next the day after, in one write. The next stint starts on the first of a month, so a run never prices a month on two employers. The stint an ending names is a later one of the same person; anything else is refused.
4. The next stint keeps the employee number. It creates no new employee profile and no new balance.
5. A hire, a rehire and an exit keep their real dates, and a run pays those days by the period's proration. Each company pays only the days of its own stint.
6. A stint's dates, credited service, events and exit answers are edited on the stint. A first day moves with the rows dated on it.
7. A stint with a payslip or an entry is never deleted ([a stint keyed by mistake](0011-dated-changes.md#5-decisions)). Deleting a stint a transfer started undoes the transfer: the stint before it is open again.

## 3. Balance semantics

`employee_balance` is one row per employee. Payroll reads the row by `employee_id`.

| Scenario                               | Leave                                                              | Loans                                                     | Ledger history      |
| -------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------- | ------------------- |
| Change of terms, same stint            | Carry unchanged                                                    | Carry unchanged                                           | Keep                |
| Transfer, same jurisdiction            | Carry unchanged                                                    | Carry, moved to the next stint                            | Keep                |
| Cross-jurisdiction, row has a `payout` | Settled by the old last payslip: paid out, the days post as used   | Opened again under the new law, or settled from final pay | Keep; old rows stay |
| Cross-jurisdiction, no `payout`        | Nothing moves: the old days stay under the old jurisdiction's keys | Opened again under the new law, or settled from final pay | Keep; old rows stay |
| Termination                            | Settled by the last payslip where the row has a `payout`           | Settled from final pay; a task for what it cannot cover   | Keep                |

### 3.1 Leave

Leave is jurisdiction law, not a portable company currency. Periods are keyed by jurisdiction, so the new law's keys start empty and sync opens them from the new stint.

A move to a company under another jurisdiction is an exit from the old law, and the old jurisdiction's last payslip settles its leave as [section 0](0001-hrms-calculation-architecture.md#exits) says. The misconduct ground is `MISCONDUCT_DISMISSAL`.

### 3.2 Loans

A loan is a receivable of the old employer. It does not disappear because the person changes jurisdiction, and it never touches the ledger.

The write that sets or moves a stint's last day, or changes its ending, takes along each loan the stint still owes, as the ending says (`loansOnLastDay` in `src/data/model/entry/loan_catalog_entry/service/loan_settlement.ts`). What is owed is the principal less the repayments closed months took; those keep their original company and stint.

- **Transfer** — carry. The loan and its open schedule move to the next stint and its company. A month takes the repayments of the stint it pays, by `paid_on`.
- **Exit to another jurisdiction, the loans going on** — the exit names the next stint in `loans_to`. A loan whose code the target law has a row of moves to that stint, and what is owed is spread by the month from the stint's first day to the end of the loan's period, or to a year after that day where the period has run out. A loan the target law has no row of is settled.
- **Any other exit** — final pay settles each loan's whole balance: one repayment on the last day (`kind` `FINAL_SETTLEMENT`) in place of the open ones. The statute leaves final pay out of the monthly deduction cap in Malaysia and Singapore. What final pay cannot cover is carried on the last payslip, and the final run names it in one task for HR to recover outside payroll (`recovery:<employment>:<period>`). If the exit is cancelled, a final settlement no closed run took goes back to monthly instalments over the loan's period; one a closed run took stands.

Silent carry is unsafe across jurisdictions: the new jurisdiction's payroll reads its own loan catalogue, so the old loan's `catalog_code` may name no row there and the deduction silently stops.

### 3.3 Service continuity

Service for leave bands is a property of the person's stints, not of the latest one. A change of terms or a transfer must not reset annual-leave service.

- Service is worked out from the person's stints, never stored as a second date (`startsOf` in `src/data/model/employee_profile/service/person.ts`).
- A stint continues another only where that one's ending is a transfer to it. A hire or a rehire starts a new employment.
- With `employee_profile.cumulative_service` on, every stint under the same jurisdiction code counts, rehires included (an employer's practice, giving at least the statutory continuous service); off (the default), only the current unbroken employment counts.
- A cross-jurisdiction transfer starts new statutory service.
- `employment.service_started_on` is only an override for service credited from elsewhere.
- Sync and the payroll engine hand the worked-out starts to expressions as `service_started_on` and `employment_started_on`, so leave formulas read one field.

### 3.4 Exit

- An exit is a stint whose ending says so (`isExit` in `src/data/model/employee_profile/service/person.ts`). It holds HR's answers: the `ground`, which every exit is recorded with, `encash_leave`, `final_pay_due_on` and `reason`.
- A rehire leaves an earlier exit as it was: its duties stand and its leave stays settled.
- The stint's write raises the `exit` event when a save records an exit, moves its last day or cancels it. The law's exit duties are effects on that event; their entry is the employment on the last day. The write's own effect keeps the exit's other tasks and loan in step.
- Each task names the stint and its last day (`…:<employment id>:exit:<last day>`), so a repeat is a no-op.
- A moved or cancelled exit is followed by one routine for every jurisdiction ([corrections and integrity](0007-corrections-and-integrity.md)).

## 4. Payroll consequences

- **Same-jurisdiction transfer** — no final pay and no leave paid out. The next company's payroll continues the same balance.
- **Cross-jurisdiction transfer** — the old entity runs its final payroll for the exit period. Leave settlement (if any) is paid there. The new entity starts under its own law; its first run reads nothing of the old stint, law or company.
- **No double payment** — an entry belongs to one month by its own date, and a run pays each month less what closed payslips already paid for it. So no claim, ad hoc entry, instalment or leave day is paid twice, whichever run comes next.

## 5. Operator sequence

1. Open the person's profile, Contract tab. An open stint offers **Transfer** and **Terminate**; with none open, the tab offers **Hire** or **Rehire**.
2. **Transfer** is one sheet: the first of the month the next stint starts, the company, and the terms and statutory parameters carried over. For a company under another law it says that the employment ends as an exit, and asks the ground, whether to pay out leave, the day final pay is due and, where a loan is owed, whether to settle it from final pay instead of opening it again there. Confirming ends the stint the day before, starts the next and takes the loans along, all in one write: it commits whole or not at all.
3. **Terminate** is one sheet: the last day, the ground, whether to pay out leave, the day final pay is due and the reason. It shows what each loan still owes. Confirming records the exit and settles the loans in one write.
4. Run the old entity's final payroll for the exit period; then run the new entity.
