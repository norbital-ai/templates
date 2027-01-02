# HRMS model specification

Reference: every model, its fields and its write rules. [The architecture](0001-hrms-calculation-architecture.md) explains how they fit together and [the seed specification](0003-jurisdiction-seed-specification.md) how a law is authored.

## 1. Source tree

```text
src/data/model/
  employee_profile/
    dependant/
    employee_balance/
      ledger_entry/
    employment/
      contract_terms/
      statutory_parameters/
  entity/
    entity_change/
    entity_hr_controller/
    holiday/
    pay_group/
    shift_pattern/
      shift_definition/
  entry/
    adhoc_catalog_entry/
    claim_catalog_entry/
    leave_catalog_entry/
      leave_catalog_entry_day/
    loan_catalog_entry/
      loan_catalog_entry_repayment/
    workplace_case_catalog_entry/
  jurisdiction/
    jurisdiction_change/
  obligation/
    tax_certificate/
    tax_filing/
  payroll_run/
    payslip/
  roster_entry/
  statutory_finding/
  statutory_source/
  work_event/
    work_event/
```

The automations are in [the architecture](0001-hrms-calculation-architecture.md#8-automations). A retired concept gets no compatibility model, alias or JSON bag.

Custom fields live beside models:

```text
src/data/custom_field/
  bank/
  reads/
  references/
```

## 2. Invariants

1. One append-only ledger and one rebuildable balance projection, written only through the ledger service: posting rides in the write of the record that posts, sync in the `ledger` automation.
2. One linear, cycle-free `subtotal` chain per law on any day; producers name their `subtotal` by code; a subtotal holds no catalogue list.
3. Statutory schemes evaluate transiently in `depends_on` order and persist only on the payslip.
4. A payroll run owns its coverage, its pay date and its payslips. The `payroll_run_id` on an entry shows which run paid it: no calculation reads who paid a row, and it locks nothing. On an ad hoc entry it also names the off-cycle run HR chose to pay it. Only the run writes it.
5. The payslip stores totals and `breakdown`, the checkpoints, lines and statutory amounts as calculated. A closed payslip is never rewritten while its run is closed. A later run reads it for what was paid, never for what should have been.
6. Values live with their owner: jurisdiction law, employer schedule, contract terms, employee balances.
7. No write says which months it changes. Every run works out every closed month again from the records and pays the difference ([corrections and integrity](0007-corrections-and-integrity.md)).

## 3. Jurisdiction and calculation

### `jurisdiction`

`code` (unique), `name`, `true_as_of` (default `2000-01-01`), `currency`, `timezone` (what a new company under it starts with), `tax_year_start_month`. One body of law a company answers to. Once a run is closed under it, its currency refuses a change; its other fields are corrected where they stand.

### `jurisdiction_change`

`jurisdiction_code`, `effective_from`, optional `finding_id` (a `statutory_finding`), `law` (JSON).

- `law` is keyed by family, then row code, then field, as [the seed specification](0003-jurisdiction-seed-specification.md#3-row-shapes) lays out. The shape is closed: `LawBlocks` and `LawRows` in `src/service/contracts/io.ts` name every block and every field of a row. Nothing in a law has an id: a row's code is its key in its family, and rows name each other by code.
- How the changes fold into the law on a day, what a write is checked for, and how a finding puts a change in force are in [the architecture](0001-hrms-calculation-architecture.md#3-the-law-by-date).
- The ledger sync follows each write: at once for a change in force today, otherwise on its day.

The `conversions` block and `ledger.ytd_scope` are in [the architecture](0001-hrms-calculation-architecture.md#conversions). `day` carries `days` and `hour` carries `hours` only on the FIXED arm. A person's agreed hours and working days are not stored in the law.

### `subtotal`

A row of the law's `subtotal` family: `name`, optional `previous` (the code of the subtotal before it), `balance_window` (`MONTH` or `YEAR`, default `YEAR`), optional `calculation`.

The first row (no `previous`) computes base pay. Later rows accumulate the lines of the rows that name them in `subtotal`. One chain per law on any day, with no branch or cycle.

### `statutory_finding`

`jurisdiction_code`, `instrument_key` (unique per jurisdiction), `title`, `fit` (`VALUE`, `ROW`, `STRUCTURAL`), `families`, `summary`, `announced_on`, `source_urls`, `source_quote`, optional `missing` and `check_by`, `research_run_id`, `notes`, state `PROPOSED → CONFIRMED | REJECTED`, `CONFIRMED → REJECTED`.

One legal instrument research found. Its changes of law are the `jurisdiction_change` rows that name it. A person confirms it: that needs an official source, its quoted text and at least one change drafted, and a `STRUCTURAL` finding cannot be confirmed. Its history says who confirmed it and when. Confirming or rejecting it puts its changes in or out of force together; the write is checked as a write to those changes is. A proposed finding that names what is `missing` is a memo: it cannot be confirmed, the weekly research asks for it, and closing it needs a reason. A confirmed finding keeps its content: only `notes` and its state may change. A drafting run that changes nothing says why in `notes`, and rejects a finding of that one family; `research_run_id` is the research run whose agent found it.

### `statutory_source`

`jurisdiction_code`, optional `family`, `title`, `url`, `origin` (`REFERENCE`, `AGENT`, `PERSON`), optional `replaces_url`, `research_run_id`, `notes`, status `PROPOSED → ACTIVE | RETIRED`, `ACTIVE ↔ RETIRED`. A page research may rely on. One an agent proposes is used only once a person makes it active.

## 4. Catalogues

### Definition shape

| Field                                                      | Applies to          | Contract                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`, `description`                                      | all                 | `code` is the row's key in its family and the accounting code; the description is required                                                                                                                                                                                    |
| `lookup`                                                   | all                 | Constants, rates and tables for this definition                                                                                                                                                                                                                               |
| `references`                                               | all                 | Research/legal provenance; never on entries                                                                                                                                                                                                                                   |
| `off_cycle_eligible`                                       | adhoc               | An `OFF_CYCLE` run includes the row only when true; every other family is on-cycle only                                                                                                                                                                                       |
| `balance_window`                                           | subtotal, statutory | `MONTH` counts in the month as well as the year; `YEAR` (default) in the year only                                                                                                                                                                                            |
| allowance amount source                                    | allowance           | Conversion reads `terms.allowances.<CODE>.amount` → flat agreed amount; otherwise the row computes                                                                                                                                                                            |
| `include_in_rate`                                          | allowance           | On: the amount is part of the wage a day or hour rate divides                                                                                                                                                                                                                 |
| `subtotal`                                                 | pay producers       | The code of the subtotal it lands on; left out when the definition creates no pay line                                                                                                                                                                                        |
| `eligibility`, `conversion`                                | pay producers       | JS expressions; `conversion` is a nonnegative monetary magnitude; leave has none; a loan row has `eligibility` only, checked when a loan is saved; an ad hoc row's is also checked when an entry is saved, where it reads only the entry, its subject and the law's constants |
| `paid_share`                                               | leave               | share of a normal day a day of this leave pays, 0 to 1 (outside is refused): empty 1, no pay 0, or a JS expression per half-day slot                                                                                                                                          |
| `payout`                                                   | leave               | JS: what days paid out pay (`ctx.entry.quantity`); present only on rows that can be cashed out                                                                                                                                                                                |
| `direction`                                                | overtime, adhoc     | `ADD`/`DEDUCT`; omitted where the family has one direction                                                                                                                                                                                                                    |
| `party`                                                    | adhoc               | `EMPLOYEE`/`EMPLOYER`; every other family is employee-only                                                                                                                                                                                                                    |
| `lookup.opened_by`                                         | leave               | The dated facts that open a row, each with optional `days` in place of its `grant_days` and `use_within_months`, the time to take them in                                                                                                                                     |
| `lookup.accounts`                                          | leave, adhoc        | What a row moves instead of its default: `account`, `code`, `measure`, `operation`, `period`                                                                                                                                                                                  |
| `lookup.below_zero`                                        | statutory           | `REFUND`: a result below zero pays a refund line. Otherwise the row stops at zero                                                                                                                                                                                             |
| `lookup.pay_steps`                                         | leave               | What share of a day each stretch of an event loses, by `until_month` from the day its event began                                                                                                                                                                             |
| `kind`, `depends_on`, `employee_amount`, `employer_amount` | statutory           | `CONTRIBUTION`/`TAX`; scheme codes; JS amounts                                                                                                                                                                                                                                |
| `assessed`                                                 | statutory           | Which month answers for carried pay. `EARNED` (default): worked out again for the earlier month. `PAID`: the wages an earlier month was charged on stand, and pay carried for it counts as wages of the month that pays it; a wrong charge on those wages is still corrected  |
| `employer_cost_subtotal`                                   | statutory           | Optional: the code of the subtotal where the employer amount lands                                                                                                                                                                                                            |

`work_event_catalog` and `workplace_case_catalog` rows name no `subtotal`; a `workplace_case_catalog` row may carry `events`. The engine prices neither.

Every catalog row is identified by `code`; `name` is not a field. A catalog table shows `code` and `description`, and its posting subtotal as that subtotal's badge. Catalogue rows are not records: their tables and pickers are views over the law in force on the day.

### Families

| Family         | Family key in the law            | Entry model                                          |
| -------------- | -------------------------------- | ---------------------------------------------------- |
| allowance      | `allowance_catalog`              | none                                                 |
| overtime       | `overtime_catalog`               | none                                                 |
| statutory      | `statutory_contribution_catalog` | none                                                 |
| leave          | `leave_catalog`                  | `leave_catalog_entry`, `leave_catalog_entry_day`     |
| claim          | `claim_catalog`                  | `claim_catalog_entry`                                |
| adhoc          | `adhoc_catalog`                  | `adhoc_catalog_entry`                                |
| loan           | `loan_catalog`                   | `loan_catalog_entry`, `loan_catalog_entry_repayment` |
| work event     | `work_event_catalog`             | `work_event`                                         |
| workplace case | `workplace_case_catalog`         | `workplace_case_catalog_entry`                       |

Entry models live under `src/data/model/entry/`; `work_event` under `src/data/model/work_event/`.

### Entries

Every entry has `catalog_code` (the code of its catalogue row in the law in force on its date) and an optional `evidence_file`, except a loan repayment, which has its loan instead of a catalogue and no evidence. Leave, claim, adhoc, loan and loan repayment entries add `employment_id`; leave, claim, adhoc and loan repayment entries an optional `payroll_run_id`. An entry's company is its employment's, so only a work event, which can be company-wide, stores `entity_id`; a law's rules still read `ctx.entry.entity_id`, given to them from the employment. An entry that needs approval is held by its policy's approval flow, not by a status.

`payroll_run_id` is a mark for people to see: closing a run sets it on each entry the run paid, and reopening the run takes it off. No calculation reads who paid a row, so an entry is paid once because each month is worked out from the records, not because the entry is marked. An entry a closed run paid may still be updated or deleted: the next run pays, or takes back, the difference ([corrections and integrity](0007-corrections-and-integrity.md)). The mark means one thing, the run that pays the entry. Empty: no run has paid it, and no off-cycle run names it. On a closed run: that run paid it. On an open run: it is an ad hoc entry an off-cycle run names, and that run pays it. Only the run writes it, by naming the entry or taking it off (`adhoc` on `payroll_run`) and by its closing and reopening; no entry can be pointed at a run by editing the entry.

**Three-layer catalog naming (owner directive, 2026-11-08).** A catalog that splits an entry over time has exactly
three layers:

- `<family>_catalog` — configuration (eligibility, conversion, lookup): a family of the law, not a model.
- `<family>_catalog_entry` — who/why/employment and the request's evidence.
- `<family>_catalog_entry_<part>` — the dated or scheduled child (`leave_catalog_entry_day`,
  `loan_catalog_entry_repayment`).

**Leave slots.** Leave is the one entry family that is changed in part.

- `encashment` (hidden, default false) marks days HR pays out for someone still employed. It is an ordinary entry,
  written directly and corrected or deleted in place. An exit's leave has no entry: the last payslip settles it.
- A leave entry keeps its dated half-day slots as `leave_catalog_entry_day` rows (`leave_entry_id`, `incurred_on`,
  `part`, unique per entry, date and part). Closing a run marks the entry whose last day it settles, not the slots.
- **A slot removed, added or moved:** the entry is edited. The ledger posts that slot's difference. Where the slot's
  date is in a closed month, the next run carries the pay.
- **What must hold:** a slot removed before any run leaves no ledger residue; a slot of a closed month removed posts
  exactly its inverse, and the next run pays the day; and the leave balance is the correct figure after each step.

| Entry          | Fields beyond the shared set                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| leave          | One or more `leave_catalog_entry_day` rows (`incurred_on`, `part`: `AM` or `PM`), half a day each; `encashment`                                 |
| claim          | `quantity` (money), `incurred_on`                                                                                                               |
| adhoc          | `description`, `quantity`, `unit`, `incurred_on`                                                                                                |
| loan           | `quantity` (principal), `repayment_period`                                                                                                      |
| loan repayment | `loan_id`, `amount`, `paid_on`, `payment_reference`, `kind` (`INSTALMENT`; `FINAL_SETTLEMENT`: all an exit takes of the loan, never keyed)      |
| work event     | `from`, optional `to`, `location`, `description`, evidence; `employment_id` optional, so an event can be entity-wide                            |
| workplace case | required `employment_id`; `severity`, `occurred_on`, `location`, `reference`, `description`, `opened_on`, `scheduled_on`, `closed_on`, `inputs` |

## 5. Registrations

`registered_rule` — a row of the law, keyed by `code`: `description`, `target_collection`, `events` (`create`, `update`, `delete`), `reads`, `condition`, `validate`, `order`, `lookup`, `references`. A model with registry callbacks reads the rules of the law in force for its collection and event; a false condition skips the rule; a false validation refuses the write, though for now most only warn ([the architecture](0001-hrms-calculation-architecture.md#7-rules-effects-and-tasks)).

`registered_effect` — a row of the law, keyed by `code`: `lookup`, `name`, `description`, `references`, `source_collection`, `events` (`create`, `update`, `delete`, `exit`), `reads`, `condition`, `target_collection` (always `obligation`), `target_action` (`create` or `update`), `effects`. After a commit the source model's `effect` reads the effects of the law in force; the expression returns the tasks to raise or change. The effects of a leave or claim entry, and of a profile, run in the `registered_effects` automation instead, under `payroll_execution`, once the record is not waiting for approval. No effect writes the ledger, the balance or any other record: the save refuses one that names another model.

```text
write ──► registered_rule (collection, event) ──► warn, or refuse a run being closed | commit
commit ──► registered_effect (collection, event) ──► obligation
```

`reads` is data: a layer per model with its `where`, `fields` and `limit`. A layer needs a key (the person, stint, company or record it reads by) and should state the window its expression uses, as dates from the row (`{ "var": "add_months(ctx.entry.work_date, -12)" }`, `month_start(…)`, `month_end(…)`, `add_days(…)`). All of a batch's reads go out in one request, each model once; a bound every reader of that model declares on a date, period, code, kind, state or run is applied in the database, and each rule's own `where` then picks its rows. A read with no window reads the whole history of its key, so leave one out only where the law counts the whole history.

The employment and the company a rule or effect reads are in [the architecture](0001-hrms-calculation-architecture.md#7-rules-effects-and-tasks).

## 6. Employer, employee and calendar

- `entity` — one company: `code`, `name`, `confidential` (default false; who may see such a company is in [roles and approvals](0001-hrms-calculation-architecture.md#9-roles-and-approvals)), `settings_code` (its jurisdiction code), `representative_name`, `registered_address`, `time_zone` (its law's unless the company says another), `true_as_of` (default `2000-01-01`), `bank` (custom field), `late_notice_minutes` and `late_notice_policies` (a clock-in that many minutes past a rostered shift's start notifies the holders of those policies, once per day; empty sends none). No statutory fact is a field here: a registration date is a parameter its law declares, on its changes. These fields are true as of `true_as_of` and never change by date: an edit is a correction in place, and the next run works out every closed month from that day again. `settings_code` is fixed once the company has a change or a stint.
- `entity_hr_controller` — one assignment: the `user_id` who holds the `entity_hr_controller` policy for the company `entity_id`. Unique per company and user. A company that still has assignments cannot become confidential: remove them first, then assign who may see it.
- `pay_group` — one payroll of a company: `entity_id`, `name`, `true_as_of` (default `2000-01-01`), `payment_schedule` (`frequency`: `MONTHLY`, `SEMI_MONTHLY` or `TEN_DAY`; pay days, cutoff, non-working weekdays and what a pay day on one does). A group with a closed run keeps its frequency, which names its periods; the rest of its schedule is corrected where it stands. A new frequency, or a schedule that changes from a day, is a new group. `contract_terms.pay_group_id` names a person's group, by date, and `payroll_run.pay_group_id` the group a run pays; the run reads the schedule and cutoff here, not from the company or the law.
- `entity_change` — one dated change to a company: `entity_id`, `effective_from`, and any of `pay_methods` (the better-than-law methods of [section 0](0001-hrms-calculation-architecture.md#company-methods), each floored at the statute), `statutory_parameters` (the fields the law's `entity_statutory_parameters` declares) and `clears` (the names of those fields, of pay methods as `pay_methods.<method>`, or of statutory parameters, taken away from this date). One change per company and date. A field left empty is unchanged; a field a change sets is replaced whole, except `pay_methods` and `statutory_parameters`, read key by key: a change holds only the methods and parameters it changes, and a method no change has set stands as the law's. The company on a day is the fold of its changes dated on or before it (`companyOn` in `src/data/model/entity/service/company.ts`): a field no change has set holds its default (no pay methods). A run prices on the company as it stands on the last day of its salary period. A change may be created, edited, moved or deleted. Its write asks the law's registered rules of the folded company, on its date and at every later change date. The statutory parameters it sets are held to the law's `entity_statutory_parameters` declaration, as a `statutory_parameters` row's are to the person's. The ledger sync follows it: at once for a change in force today, else on its date.
- `employee_profile` — `number` (counted by the database; a first stint's employee number unless one is given), `name`, contact, `true_as_of` (the day these facts are true as of: the first day of the first stint, which the stint's own write carries back; HR may set an earlier one; empty until the person is hired), `documents` (no payroll reads them), the fixed particulars `date_of_birth`, `identity_number`, `gender` (`MALE`, `FEMALE`), `birth_city` and `bank` (custom field), `particulars_confirmed_on` (the last day the person confirmed their details; only they set it, on that day), a unique `user_id` (empty until the person accepts an invitation), optional invitation link, face enrolment (`face_templates`, `face_photo`, `face_enrollment_status`). Every field is plain: an edit is a correction in place. A corrected `date_of_birth` or `gender` schedules the ledger sync.
- `employment` — one stint of a person with one company: `employee_id`, `entity_id`, `employee_number` (filled in; a person keeps their number across stints), `effective_range` (its first and last day, open while employed), `service_started_on` (only a credit from elsewhere; service is worked out from the stints), `events` (`kind`, `on`, `opened_on`, `ended_on`, `allocated_days`) and `ending`. It has no status. Stints of one person do not overlap, whatever the company. Every `employment_id` on another model names the stint. No law is copied: its law is its entity's `settings_code` jurisdiction on the day, and the name comes from the profile.
  - `ending` is how the stint ended, as HR recorded it; an open stint has none. Its `kind` is one of two:
    - `exit`: HR terminated the stint. It holds the `ground`, `encash_leave` (default true: the last payslip pays out the leave left, whatever the ground; leave taken beyond what the last day earned is taken back either way), and optionally `final_pay_due_on`, `reason` and `loans_to`, the stint under another law its loans are opened again on.
    - `transfer`: `to` names the stint that continues it, with service unbroken.
  - Create takes the stint with its first `terms` and `parameters` rows in one write: a hire, a rehire, or the new stint of a transfer.
  - Update changes the dates, the credited service, the events and the `ending`. A last day and an `ending` are saved only together, and clearing the last day clears the `ending`. An exit is recorded with its ground. The stint an `ending` names is a later one of the same person, and a transfer's is under the same law. The write that sets a last day or changes an `ending` takes the stint's loans with it ([transfer semantics](transfer-semantics.md#32-loans)). The employee number may be corrected. The person and the company are the stint itself: another of either is another stint. A first day moves with the rows dated on it, in one write; where it is the person's earliest, their `true_as_of` and the family rows dated on that day go back with it.
  - Delete is refused by its references once the stint has a payslip or an entry, and while another stint's `ending` names it.
  - A write schedules the ledger sync, and raises `exit` when a stint becomes, moves or stops being an exit.
- `contract_terms` — one dated change to what was agreed in a stint: `employment_id`, `effective_from`, optional `signed_on`, `clears`, and any of `engagement` (`EMPLOYEE`, `PART_TIME`, `CONTRACTOR`, `INTERN`, `APPRENTICE`, `CONSULTANT`, `PAYEE`), `pay_group_id`, `signed_contract_period`, `probation_period`, `rate { amount, unit }`, `normal_hours_per_day`, `normal_hours_per_week`, `normal_days_per_week`, `employer_bears_income_tax`, `employee_borne_tax_items`, `job_title`, `department`, `statutory_work_category`, `work_classification`, `work_region`, `worksite`, `shift_pattern_id`, `notice_period`, `dock_undertime` (deduct unworked shift minutes; empty deducts none), `cumulative_service` (count every stint under the same law, rehires included; empty counts the unbroken employment), `annual_leave_carry_limit_days`, `wage_payment_method` and `allowances`. One row per stint and date. A field left empty is unchanged; a field a row sets is replaced whole; one named in `clears` is taken away from that date.
- `statutory_parameters` — one dated change to what the law is told of a person in a stint: `employment_id`, `effective_from`, `parameters` (values of the parameters the law's `employee_statutory_parameters` declares, `statutory.<SCHEME>` included; read key by key, so a row holds only the parameters it changes) and `clears` (the names of parameters taken away from this date). No statutory fact is a field of its own: residency, work pass, marital status, nationality and passport number are parameters each law declares. One row per stint and date. It has no signed date: it applies from its date. Its write holds each parameter it sets to the declaration of the law in force on the row's date: a parameter the declaration does not name, or a value it does not allow, is refused by name with what is allowed. A value the write leaves as it stood stands, so a transfer or a rehire carries what the law was already told. The declaration's `required` list is asked of no single row, which holds only what it changes.
- **A dated row** is a `contract_terms` or `statutory_parameters` row.
  - It is dated the first of a month, or the stint's first day, and never outside the stint. A stint's earliest terms row sits on its first day.
  - `engagement` means the same under every law. `EMPLOYEE`, `PART_TIME`, `CONTRACTOR` (staff on a fixed term), `INTERN` and `APPRENTICE` have a contract of service: every contribution, tax, overtime and leave rule applies unless a statute leaves that kind of person out. `CONSULTANT` and `PAYEE` have none: they are paid, with no employment contribution, overtime, leave or duty, and taxed only by the law's rule for fees.
  - The first rows of a stint set between them `engagement`, a positive `rate`, `normal_hours_per_day`, `normal_hours_per_week` and `normal_days_per_week`. A company with one pay group fills `pay_group_id`.
  - It may be created, edited, moved or deleted. A row dated ahead is not yet in force; nothing materialises it.
  - Its write is checked on the employment as the write leaves it, on the row's date and at every later change date of the stint: the pay group and the shift pattern are the stint's company's, no shift of the pattern is longer than `normal_hours_per_day`, the rate and the normal hours are above zero, the normal days whole, `work_region` is one the law in force that day declares, and no fact that days were taken under is gone. The law's registered rules are asked too; a failing one warns.
  - The ledger sync follows its write: at once for a row in force today, otherwise on its date.
- **The signed date.** A changed `signed_on` reaches everything the row sets. How a period reads it is in [corrections and integrity](0007-corrections-and-integrity.md).
- `dependant` — one member of a person's family: `employee_id`, `effective_range` (the days the row is true), `relation` (`CHILD`, `SPOUSE`, `PARENT`), optional `name`, `born_on`, `expected_on`, `has_income` and `disabled`. A row without a first day starts with the person's `true_as_of`, or on the birthday of one born since; a child still expected, on the day it is recorded. A member who is one no more gets a last day; a changed income or disability ends the row and adds one from that day. Every family count or flag a scheme reads (dependants, a spouse's income or disability, births, one child) derives from these rows. Its write schedules the ledger sync.
- **The employment on a day** is the fold (`employmentOn` in `src/data/model/employee_profile/service/person.ts`), derived and never stored. Formulas, rules and the ledger read it in one shape:
  - the stint's own fields;
  - `engagement`, `pay_group_id` and `signed_contract_period`;
  - `terms`: the agreed terms in force, the `signed_on` of the row that last changed one, and the parameters `residency_status`, `work_authorisation_category` and `work_authorisation_expires_on` where the law declares them;
  - `payroll`: `date_of_birth`, `identity_number`, `gender` and `birth_city` from the profile, `marital_status`, `nationality` and `passport_number` from the declared parameters;
  - `family`: the person's dependants whose rows cover the day;
  - `births`: the children born to them by that day, each with its `born_on` and `expected_on`. A child stays when its row ends, and a row that goes on from it is no second one. A rule that counts births reads these; one that means a child of the day (childcare, tax) reads `family`;
  - `bank`: the profile's;
  - `statutory_parameters`: the `parameters` in force;
  - two worked-out starts: `service_started_on`, the service start (the terms' `cumulative_service` decides whether earlier stints count; a credit from elsewhere wins where earlier), and `employment_started_on`, the start of the current unbroken employment, for statutes that count employment in the year rather than service. A registered rule's or effect's employment read that names either field carries them too.
- An **exit** is not a record of its own: it is a stint whose `ending` is an `exit`, and a formula reads its answers there (`ending.ground`, `ending.final_pay_due_on`). A jurisdiction's own exit answer (Indonesia's `termination_cause`) is a statutory parameter in force on the last day.

Stints, transfers, service continuity, loans and exits are in [transfer semantics](transfer-semantics.md).

- `holiday`, `shift_pattern`, `shift_definition` — calendar and shift sources. A `holiday` has a `date`, `name`, `kind`, an optional date it `replaces` with who gets it (`given_to`), and `published_at`: only a published day counts. With `employee_id` it is one person's holiday, and the date it `replaces` is an ordinary day of theirs; without it, the company's. A `shift_pattern` is either one weekday map (`days`) or a `cycle` of days for a rotation longer than a week, counted from the first day of the pattern's own `effective_range`, which a pattern and a shift both name. A holiday, a shift or a pattern may be edited in closed time: the next run works those months out again. A pattern a terms row names cannot be deleted, nor a shift a roster day or a pattern names.
- `work_event` is a dated event of a company, or of one person in it; `workplace_case_catalog_entry` is one person's case. Each names its catalogue row by `catalog_code`.

## 7. Balances and ledger

`employee_balance` — `employee_id` (unique), `kept_from` (the day the person's leave is counted from here: the leave year holding it is worked out whole, and one that ended before it leaves only what was recorded in it; the first sync sets it, HR moves it on the profile's Balances tab, and every closed month since is worked out again), `account` JSON map keyed by family (`leave`, `claim`, and what an ad hoc row's `lookup.accounts` names), code, period and measure. One row per employee; projection only. It holds entitlements and what was used, and what is left is derived. Pay and statutory totals are not in it: a run works them out from the months. Nor does a run read it: the leave a payslip settles or prices by is worked out from the law, the records and HR's manual rows. The balance follows the person, not the stint: it is read by `employee_id`, and a transfer never creates a second balance or edits the projection directly ([transfer semantics](transfer-semantics.md#3-balance-semantics)).

`ledger_entry` — `balance_id`, `operation` (`ADD`, `DEDUCT`), `account`, `code`, `period`, `measure`, `amount`, optional `unit` (`DAY`, `CALENDAR_DAY`, `HOUR`, `MONEY`, `COUNT`), `effective_on`, `source` (plain text naming what caused the movement), optional `note`. Rows are immutable. Posting and
sync write them; HR writes one by hand on the employee profile as a manual adjustment (`source` `manual:<id>`, signed days
on a leave row's `entitled` or money on a claim row's `limit`, for the window holding `effective_on`, `note` the cause),
corrected only by an opposite row. A leave row that counts in hours (`lookup.unit` `HOUR`) holds hours: its manual
adjustments are hours, and a half day taken on it uses half the agreed `normal_hours_per_day`.

## 8. Payroll and output

- `payroll_run` — `run_number`, `entity_id`, `pay_group_id`, `period`, `kind` (`ON_CYCLE`, `OFF_CYCLE`), `salary_coverage`, `pay_date`, `people` (off-cycle only), state `PREPARING → DRAFT → CLOSED`, and back to `PREPARING` from `DRAFT` while it is worked out again, or from `CLOSED` when it is reopened. One on-cycle run per pay group and period. It stores no reference to the law: it prices on the law in force on its `pay_date`.
  - Create takes the company, its pay group (where it has more than one), `period` and `kind`; the transform fills the coverage and the pay date from the group's schedule (off-cycle: today, and the day it is looked at until it is closed). An off-cycle run also names what it pays: ad hoc entries (`adhoc`), people whose closed months are to be put right (`people`), or both. Only those people, and the people of those entries, get a payslip. While it is open, an update names more or takes some off, in a save of its own, and the run is worked out again: someone whose entries are all taken off leaves it unless `people` names them. A closed run, one whose closing or reopening waits for approval, and an on-cycle run name nothing.
  - Create refuses a period that is no cycle of the group, one before the group's last closed, one whose days another cycle already covers, a pay date with no law, and off-cycle: an entry already paid, named by another run or waiting for approval, an item paid only on cycle, a person not in the group, and a person who changed company in the period.
  - The `payroll_calculation` automation writes the payslips, and writes them again as the records change. Nobody keys a figure.
  - Until it is closed a run is a calculation: it holds nobody, posts nothing and may be deleted.
  - Closing (`DRAFT → CLOSED`, `service/closing.ts`) calculates nothing. It refuses before the cycle begins, while an earlier month of the group is open, when another run closed since for someone it pays, while another run of the same people waits for approval, off-cycle when it would take money back from someone still employed, and when a registered rule fails. It then marks the entries it paid, posts the leave its payslips gave or settled, raises one task for what leavers still owe, and runs the law's effects.
  - A closed run is locked: it can only be reopened (`CLOSED → PREPARING`, `service/reopening.ts`), by whoever may close it, with the same approval. That is refused while a later month of its group is closed, when a run closed since pays one of its people, while another run of theirs waits for approval, and once a task its closing raised is done (one the company shares for the month, quarter or year counts only if it was done after this run was worked out; one it has once, whatever it pays, such as filing its work rules, does not count). Until its reopening is agreed to it is still closed, and cannot be deleted. Reopening takes back what closing did: the leave it posted, inverted; the marks on the entries it paid, but for the ad hoc entries an off-cycle run names; and its open tasks, but for the company's own of that month. The run is then worked out again, and may be closed again or deleted.
- `payroll_run` file syncs — `ocbc_fast` (txt), `metro_bank` (txt), each with a `payroll_run_id` context, for any run: a file is the run's payslips as they stand. Each holds one line per payslip with net pay above zero, unless the stint's `wage_payment_method` is cash, cheque or digital; a payee with no bank code or account number refuses the file, naming them. The salary listing (`salary_listing_export.ts`) and overtime report (`overtime_report_export.ts`) are client-side workbook exports sharing Excel/pagination helpers in `xlsx_sheet.ts`. Format modules live under `src/data/model/payroll_run/service/exports/` and share one interface. The sheet syncs of the entry models, `holiday` and `roster_entry` are in [inner mechanisms](0012-inner-mechanisms-diagrams.md#reporting-bank-files--sheet-syncs).
- `payslip` — `payroll_run_id`, `employee_id`, `employment_id`, `basic_earnings`, `gross_earnings`, `net_pay`, `total_deductions`, `employer_cost`, `employee_statutory`, `tax_withheld`, `breakdown`. One per run and person; its company and period are its run's. No status: it changes with its run until the run is closed, and is read-only from then on. A breakdown line has `code`, `label`, `subtotal` (a code), `amount`, `direction`, `party`, `source` and an optional `quantity`, `unit`, `period` (the earlier month a carried line belongs to; empty is the payslip's own) and `back_pay_period`. Beside `checkpoints`, `lines` and `statutory`, the breakdown holds `entries`, the entries it pays that no closed run is shown on yet, and what the payslip posts to leave at closing: `time_off` (overtime taken as time off, in hours) and `cash_out` (leave an exit paid out or took back). `attended_from` names the first day it attended of a stint where that is not its run's own: an earlier month, such as one of another pay group, left off on another day. The overtime report reads it, so it shows the hours the payslip paid.
- `obligation` — free-form task: `entity_id`, optional `employee_id`/`employment_id`, `title`, `kind`, optional `due_on`/`fulfilled_on`, `occurrence_key`, optional `cases` (the people or findings one task covers), evidence and `waiver_reason`, state `OPEN → FULFILLED | WAIVED | SUPERSEDED`; a waived or superseded task can be reopened. `WAIVED` is HR's decision. `SUPERSEDED` is the server's: the exit, contract or notice the task answers changed, and the task opens again when that fact stands again, whatever HR wrote in `waiver_reason` meanwhile. What raises a task says its `kind`, which never changes while the task stands and is all the source reads to know what it is: `DUTY` (a law's, or one HR keyed), `EXIT_DUTY`, `CONTRACT_RENEWAL`, `RECOVERY` (what someone who left owes), `ANNUAL_FILING`, `ANNUAL_PARTICULARS`, `SYNC_FAILURE`, and `TAKEN_BACK` for one a reopened run took back, until it is deleted. Only the first three can be superseded. The key keeps a task to one, and names the day, run or year it answers. A yearly filing task (`ANNUAL_FILING`, `occurrence_key` `ANNUAL:<year>:…`) also holds `tax_figures`, its year as the `tax_figures` automation worked it out (`TaxFigures` in `service/annual.ts`; nothing else writes it), and `tax_inputs`, the details HR imported. A fulfilled task is locked but for these two.
- `tax_filing` — one generated version of a company's yearly return: `entity_id`, optional `partner_id`, `obligation_id`, `year`, `version`, `fingerprint`, `archive` (a ZIP). Its `fingerprint` is that of the year its task stores: an archive of other figures is refused. It never changes after it is created, except to add the authority's `receipt`, `reference` and `filed_on` once.
- `tax_certificate` — one person's statement from a filing: `entity_id`, `employee_id`, `filing_id`, `certificate` (a PDF). One per filing and person, its year and version the filing's; the person sees their own in self-service.
- `bank` — a custom field (`bank_name`, `bank_code`, `bank_account_number`, `bank_account_name`) used by the company and the employee profile. File exports are model syncs, not a bank model.

## 9. Roster

`roster_entry` — `employment_id`, `work_date`, optional `shift_definition_id`, `planned_overtime_intervals`, `overtime_as_time_off` (the worker takes the day's planned overtime as time off: the run prices none of it, and closing the run posts its hours to the law's one leave row whose lookup says `overtime_as_time_off: true`, an hour-unit row, `unit: 'HOUR'`), `consent` (`night_work`, `overtime`, `reference`), `actual_worked_intervals`, `open_clock` (worked out: while a clock-in has no clock-out, the day and the next), `findings` (the roster warnings stored on the day; a law's `roster_warnings.monthly_overtime_hours` is hours counted on every day, or `{ hours, day_types }` counted on the day types it names). One entry per employment and date. A day with no roster row is planned by the `shift_pattern_id` of the terms in force, else by the ordinary week. How the run reads the roster and an absence is in [section 0](0001-hrms-calculation-architecture.md#attendance-and-roster).

A day may be added, changed or deleted in a closed month: the next run works that month out again. A day is priced under the terms in force on its date.

## 10. Expression context

| Context                                  | Contents                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `ctx.subject`                            | The employee, the employment on the day and the employer                                                      |
| `ctx.entry`                              | The catalogue entry and its admitted quantity and unit                                                        |
| `ctx.lookup`                             | The jurisdiction's shared tables and constants under the row's own                                            |
| `ctx.balances`                           | `ytd`, `statutory_contribution`, `month`, `years`                                                             |
| `ctx.base_pay`                           | The running checkpoint; default base pay at the first                                                         |
| `ctx.month_wage`                         | The person's monthly wage, included allowances with it                                                        |
| `ctx.day_rate`, `ctx.hour_rate`          | The jurisdiction's day and hour rate for this person                                                          |
| `ctx.calendar_days`, `ctx.working_days`  | Calendar days and ordinary working days of the salary coverage                                                |
| `ctx.paid_share`                         | Subtotal and allowance: the share of the period paid, the salary's own                                        |
| `ctx.proration_amount`, `ctx.abs_amount` | Subtotal: what days not employed and absences take off the basic                                              |
| `ctx.allowance`                          | Subtotal and statutory: the law's allowance rows                                                              |
| `ctx.subtotals`, `ctx.statutory`         | Completed earlier subtotal results, and completed earlier statutory results by scheme code                    |
| `ctx.back_pay`                           | Statutory: back pay by checkpoint, cumulative                                                                 |
| `ctx.overtime`                           | The run's overtime pay, in statutory evaluation                                                               |
| `ctx.posted`                             | What this run's ad hoc entries post to a statutory account                                                    |
| `ctx.encashment`                         | Leave paid out in money                                                                                       |
| `ctx.work`                               | The period's roster days and their priced time                                                                |
| `ctx.leave`                              | The run's priced leave slots: `code`, `date`, `part`, `paid_share`                                            |
| `ctx.work_events`                        | Applicable work events: entity-wide plus this employment's                                                    |
| `ctx.run`                                | The run row: its kind, period, salary coverage and pay date                                                   |
| `ctx.event`                              | The write a rule or effect answers to; for leave, the fact that opened the row and that an entitlement counts |
| `ctx.used`                               | Leave `paid_share`: days of the row its window used before the slot                                           |
| `ctx.as_of`                              | The date the expression is evaluated for                                                                      |
| `ctx.reads`, `ctx.before`, `ctx.after`   | Rules and effects: their declared reads and the row either side of a write                                    |

Each family reads only its own roots, listed in `ROOTS` (`src/data/model/jurisdiction/service/configuration.ts`). A formula that reads any other is refused when the law is saved.

## 11. Schema constraints

- Schema history is generated by `fuselage build`; destructive steps carry an explicit `-- accept:` line inside their block.
- The model tree is final. Do not add compatibility models, aliases, duplicate declarations or history bags in JSON.
- What the seed may hold is in [the seed specification](0003-jurisdiction-seed-specification.md#5-authoring-rules).

## 12. Acceptance

A change is accepted when `bunx fuselage check` and `bunx fuselage verify` pass. The specs cover the pure services under `src/service/` ([what each proves](0007-corrections-and-integrity.md#14-how-it-is-verified)). The payroll engine and the leave arithmetic have no spec. How legal values are verified is in [statutory coverage](0009-statutory-coverage.md#how-it-is-verified).
