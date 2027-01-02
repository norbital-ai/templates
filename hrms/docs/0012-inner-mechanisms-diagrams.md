# 0012 — Inner Mechanisms & Architecture Diagrams

How the code carries out each mechanism, step by step, for an engineer changing it. Read [the architecture](0001-hrms-calculation-architecture.md) first for what the parts are.

> **Fixed design notice:** Read [Section 0 of the architecture](0001-hrms-calculation-architecture.md#0-the-design-is-fixed) first. That section is the owner's fixed design and governs every mechanism here.

## Contents

1. [System Topology & Runtime Architecture](#1-system-topology--runtime-architecture)
2. [Data Model & Ownership ER Diagram](#2-data-model--ownership-er-diagram)
3. [Dated Resolution & Patch Fold (`src/service/dated/+service.ts`)](#3-dated-resolution--patch-fold-srcservicedatedservicets)
4. [Payroll Run: Draft, Calculation & Closing](#4-payroll-run-draft-calculation--closing)
5. [Linear Subtotal Chain, Rate Basis & Statutory Dependency DAG](#5-linear-subtotal-chain-rate-basis--statutory-dependency-dag)
6. [Every Closed Month Again: Corrections, Standing & Back Pay](#6-every-closed-month-again-corrections-standing--back-pay)
7. [Append-Only Ledger, Four-Part Keys & Entitlement Sync](#7-append-only-ledger-four-part-keys--entitlement-sync)
8. [Employment Stints, Transfers, Exit Settlement & Loan Recovery](#8-employment-stints-transfers-exit-settlement--loan-recovery)
9. [Kiosk Biometrics, Attendance Matching & Roster Validation](#9-kiosk-biometrics-attendance-matching--roster-validation)
10. [Registered Rules, Effects & Statutory Research / Filing Pipeline](#10-registered-rules-effects--statutory-research--filing-pipeline)
11. [State Machines, Locks, Approvals & Exports](#11-state-machines-locks-approvals--exports)

---

## 1. System Topology & Runtime Architecture

The workspace comprises **10 apps**, **32 models**, **3 custom fields**, **14 automations**, and **11 file syncs**, running on Fuselage's host runtime (`UTC` storage, the workspace in Singapore time, each company in its own `time_zone`, bilingual `en` / `zh` UI). Large client-side ML weights (`@vladmandic/human@3.3.6`, the MiniFASNet anti-spoof model, ArcFace and `onnxruntime-web` WASM) load from pinned public URLs rather than shipping inside the workspace bundle; only small files stay in `assets/`: the audio clips (`assets/kiosk-voice/{en,zh}/*.mp3`), the app banners (`assets/app-media/`) and the authorities' blank tax forms (`assets/tax-forms/`).

```text
+==============================================================================================+
|                              CLIENT SURFACES (10 FUSELAGE APPS)                              |
+==============================================================================================+
|  [HR Controller Group: src/app/hr_controller/]                                               |
|   +-- dashboard   (approvals, runs to close, open obligations, proposed statutory findings)   |
|   +-- entities    (legal entities, dated changes, pay groups, shifts, patterns, holidays)    |
|   +-- people      (workforce 12m turnover/hire chart, employee profiles & stints)            |
|   +-- events      (3 pages: entries [Leave/Claims/Ad hoc/Loans], cases, work_events)         |
|   +-- payroll     (on-cycle & off-cycle runs, payslips, table + record-level Excel exports)  |
|   +-- obligations (statutory compliance tasks & reminders)                                   |
|   +-- settings    (jurisdiction law-on-a-day editor, change log, manual research trigger)    |
|                                                                                              |
|  [Work: src/app/work/]                                                                       |
|   +-- work        (month roster board: HR picks the company; supervisors & team leaders      |
|                    see their own company's schedule, team leader changes held for approval)  |
|                                                                                              |
|  [Employee Self-Service: src/app/hr_employee/]                                               |
|   +-- self_service (own profile, bank, documents, face enrolment, yearly confirmation, tax)  |
|                                                                                              |
|  [Attendance Kiosk Shell: src/app/attendance/  (shell: 'kiosk', policies: ['kiosk'])]        |
|   +-- clock        (720p camera -> Human webgl/wasm + MiniFASNet ONNX -> cosine match ->     |
|                     `kiosk_punch` call; manual fallback; bilingual voice narration)          |
+==============================================+===============================================+
                                               |
       ctx.query.<model> / writes / ctx.run    |    File Syncs & Client-side ExcelJS
         (named queries: default, schedule,    |     - Sheets in and out: Holidays,
          self_service, kiosk)                 |       Roster plan and work entries,
                                               |       Leave, Claims, Ad Hoc, Loans,
                                               |       Repayments, Cases
                                               |     - Exports: Salary Listing (.xlsx),
                                               |       Overtime Report (.xlsx)
                                               v
+==============================================================================================+
|                      FUSELAGE HOST ENGINE & MODEL LAYER (32 MODELS)                          |
+==============================================================================================+
|  Access Control (11 seeded teams, 12 policies; one-step requestReview manager review)        |
|  Model Transforms & Effects (src/data/model/**/service/)                                     |
|   +-- Dated Fold (service/dated/+service.ts) : law.ts, company.ts, person.ts                 |
|   +-- Payroll Engine (payroll_run/svc)   : run_loader -> months -> run_calculation -> engine |
|   +-- Single Ledger Writer (balance/svc) : core, entitlement, guards, postings, sync         |
|   +-- Rules & Effects (jurisdiction/svc) : configuration, expressions, registrations         |
|   +-- Attendance & Loans                 : attendance, time_evidence, warnings, loan_sched   |
+======================+===============================================+=======================+
                       |                                               |
     Triggers, Schedules & Page Calls                     File Syncs (payroll_run)
                       v                                               v
+----------------------------------------------+   +-------------------------------------------+
|               14 AUTOMATIONS                 |   |          BANK PAYMENT FILE SYNCS          |
+----------------------------------------------+   +-------------------------------------------+
|  1. ledger              (timers + schedule)  |   | +metro_bank.sync.ts -> Metrobank (.txt)   |
|  2. registered_effects  (leave/claim/profile)|   | +ocbc_fast.sync.ts  -> OCBC FAST (.txt)   |
|  3. late_notice         (batch + schedule)   |   +-------------------------------------------+
|  4. annual_particulars_notice  (Jan 1 09:00) |
|  5. contract_renewal    (-60d 09:00 timers)  |   +-------------------------------------------+
|  6. payroll_calculation (keeps drafts right) |   |   EXTERNAL SOURCES (Research Policy Only) |
|  7. payroll_day         (midnight by zone)   |   |   web_search + cited pages (ctx.web.read) |
|  8. payroll_closed      (closed or reopened) |   |   gov/tax/social-security authorities     |
|  9. statutory_research  (Sat 03:00 SGT + HR) |   +-------------------------------------------+
| 10. statutory_filing    (serialized max: 1)  |
| 11. invitation_profile  (sys_user writes)    |
| 12. tax_figures         (a task's tax year)  |
| 13. kiosk_punch         (page call: a punch) |
| 14. leave_days          (page call: the form)|
+----------------------------------------------+
```

---

## 2. Data Model & Ownership ER Diagram

Folder layout under `src/data/model/` mirrors ownership. Every fact has exactly one owner: nothing copies law rates onto contracts or derives balances outside `employee_balance`.

```text
  [JURISDICTION LAW (4 models)]                  [LEGAL ENTITY & WORK PLANS (7 models)]
  +--------------------+                         +--------------------+
  |   jurisdiction     | (code UNIQUE)           |       entity       | (code UNIQUE)
  | currency, tz,      |                         | settings_code, tz, |
  | tax_year_start_mo  |                         | bank, late_notice* |
  +---------+----------+                         +---+----+----+---+--+
            | (jurisdiction_code)           cascade  |    |    |   |
            v                                        v    |    |   +---------------+
  +--------------------+                 +---------------+ |   v                   v
  | jurisdiction_change|                 | entity_change | | +-----------+  +---------------+
  | effective_from,    |                 | effective_from| | | pay_group |  | shift_pattern |
  | law (JSON patch)   |                 | pay_methods,  | | | schedule  |  | days | cycle  |
  +--------------------+                 | statutory_p., | | | (ent,name)|  +-------+-------+
            ^ finding_id                 |               | | +-----+-----+          |
            |                            | clears        | |       |                |
  +---------+----------+                 +---------------+ |       |        +-------v--------+
  | statutory_finding  |                                   |       |        |shift_definition|
  | (code,instrument)  |   +------------------+            v       |        | day_type, time |
  | state: PROPOSED -> |   | statutory_source |       +---------+  |        | breaks, untimed|
  | CONFIRMED/REJECTED |   | (code, url) UNIQ |       | holiday |  |        +-------+--------+
  +--------------------+   | PROPOSED/ACTIVE/ |       | kind,   |  |                |
                           | RETIRED          |       | replaces|  |                |
                           +------------------+       +---------+  |                |
                                                                   | (restrict)     |
  [PERSON & EMPLOYMENT (7 models)]                                 |                |
  +-------------------------+   1:1     +--------------------+     |                |
  |    employee_profile     +---------->|  employee_balance  |     |                |
  | number (seq HR-{0000}), |           | (employee_id UNIQ) |     |                |
  | DOB, gender, bank,      |           | account (JSON map) |     |                |
  | face_templates (bank),  |           +---------+----------+     |                |
  | user_id/invitation_id   |                     | 1:N            |                |
  +----+---------------+----+                     v                |                |
       | cascade       | 1:N            +--------------------+     |                |
       v               v                |    ledger_entry    |     |                |
  +-----------+  +---------------+      | append-only rows:  |     |                |
  | dependant |  |  employment   |      | ADD|DEDUCT, 4-key, |     |                |
  | relation, |  | entity_id,    |      | amount>=0, source  |     |                |
  | born_on,  |  | no_overlap,   |      +--------------------+     |                |
  | disabled  |  |effective_range|                                 |                |
  +-----------+  | events[],     |                                 |                |
                 | ending (exit, |                                 |                |
                 |  transfer)    |                                 |                |
                 +---+---+-------+                                 |                |
                     |   |                                         |                |
            cascade  |   +-----------------------+                 |                |
                     v                           v                 |                |
            +-----------------+        +----------------------+    |                |
            | contract_terms  |        | statutory_parameters |    |                |
            | (emp,eff) UNIQ  |        | (emp,eff) UNIQ       |    |                |
            | pay_group_id ---+--------+----------------------+----+                |
            | rate, hours,    |        | parameters (JSON),   |                     |
            | signed_on,      |        | clears               |                     |
            | allowances,     |        +----------------------+                     |
            | clears          |                                                     |
            +-----------------+                                                     |
                                                                                    | (restrict)
  [DATED ACTIVITY ENTRIES (9 models)] (each links employment_id, except work_event) v
  +-----------------------+    +---------------------+   +----------------------------+
  |  leave_catalog_entry  |    | claim_catalog_entry |   |        roster_entry        |
  |  catalog_code,        |    | catalog_code, qty,  |   | (employment_id, work_date) |
  |  encashment, run_id*  |    | incurred_on, run_id*|   | UNIQUE (import_key),       |
  +----------+------------+    +---------------------+   | shift_definition_id,       |
             | owned cascade                             | planned_ot, actual_worked, |
             v                 +---------------------+   | findings[], consent        |
  +-----------------------+    | adhoc_catalog_entry |   +----------------------------+
  |leave_catalog_entry_day|    | catalog_code, desc, |
  | (entry,date,part)UNIQ |    | qty, unit, run_id*  |   +----------------------------+
  | part: AM|PM           |    +---------------------+   |         work_event         |
  +-----------------------+                              | entity_id, catalog_code,   |
                               +---------------------+   | employment_id?, from..to   |
  +-----------------------+    |   workplace_case_   |   +----------------------------+
  |  loan_catalog_entry   |    |    catalog_entry    |
  | quantity,             |    | catalog_code, sev., |   [PAYROLL & DUTIES (5 models)]
  | repayment_period      |    | opened_on, inputs   |   +----------------------------+
  +----------+------------+    +---------------------+   |        payroll_run         |
             | cascade                                   | run_number (seq), kind,    |
             v                                           | (pay_group,period) UNIQUE  |
  +-----------------------+                              | where ON_CYCLE,            |
  | loan_catalog_entry_   |                              | state: PREPARING <-> DRAFT |
  |      repayment        |                              |  -> CLOSED (may reopen)    |
  | amount, paid_on, kind |                              +--+-------------------------+
  | run*                  |                                 |
  +-----------------------+                                 |
                                                            | cascade
  +-----------------------------------------+               v
  |               obligation                |    +----------------------------+
  | occurrence_key UNIQUE (import_key),     |    |          payslip           |
  | kind; state: OPEN -> FULFILLED,         |    | (run, employee) UNIQUE,    |
  | OPEN <-> WAIVED, OPEN <-> SUPERSEDED    |    | read-only once run CLOSED  |
  +-----------------------------------------+    +----------------------------+

  * `payroll_run_id` on a leave, claim, ad hoc entry or repayment shows which closed run paid it; an ad
    hoc entry also carries the open off-cycle run that names it. Only the run writes it, and
    `on_delete: 'set_null'` clears it.
  * `entity_hr_controller` (entity_id, user_id UNIQUE; cascade) assigns a company to an Entity HR Controller.
  * `tax_filing` keeps each generated version of a yearly return under its `obligation`;
    `tax_certificate` is one person's statement from it (filing_id, employee_id UNIQUE).
```

**Custom fields (3):**

- `bank` (`src/data/custom_field/bank/`): `{ bank_name, bank_code, bank_account_number, bank_account_name }`; requires non-blank `bank_name` and `bank_account_number`. Used on `entity.bank` and `employee_profile.bank`.
- `reads` (`src/data/custom_field/reads/`): what a registered rule or effect reads before it runs: one layer per model, with its `where`, `fields` and `limit`.
- `references` (`src/data/custom_field/references/`): legal instrument citations (`REFERENCES_SHAPE`); requires non-blank `title` and `http(s)://` URL when present.

---

## 3. Dated Resolution & Patch Fold (`src/service/dated/+service.ts`)

Jurisdiction law (`jurisdiction_change`), company methods/parameters (`entity_change`), contract terms (`contract_terms`), and employee statutory parameters (`statutory_parameters`) all share one deterministic patch-fold engine in `src/service/dated/+service.ts`.

```text
  Dated Change Rows (sorted by effective_from ASC, id ASC)
  ========================================================
  [Row 1: 2025-12-01]  Full baseline (or stint first day)
          |
          v  applied(state, patch, depth)
  [Row 2: 2026-01-01]  Partial patch (keys set replace; key: null deletes; `clears` -> null)
          |
          v  applied(state, patch, depth)
  [Row 3: 2026-07-01]  Partial patch (effective_from <= target day? YES -> apply)
          |
          x  STOP: [Row 4: 2027-01-01] has effective_from > target day (enacted ahead, dormant)
          |
          v
  +-------------------------------------------------------------------------------------+
  |  inForce(rows, day, depth) -> { state, set_by }                                     |
  +-------------------------------------------------------------------------------------+
  |  Fold Depth by Family:                                                              |
  |   * jurisdiction_change : LAW_DEPTH = 3 keys (family / code / field)                |
  |                           + 4th key inside `<family>/<code>/lookup/<key>`           |
  |                           (only standing rows: finding_id == null OR CONFIRMED)     |
  |   * entity_change       : depth 2 (each key of `pay_methods` and of                 |
  |                           `statutory_parameters` on its own)                        |
  |   * contract_terms      : depth 1 (`clears[]` -> null; filtered by `termsBy` when   |
  |                           `conversions.back_pay` checks `signed_on <= payDate`)     |
  |   * statutory_parameters: depth 1 on `parameters` record (`clears[]` -> null;       |
  |                           e.g. residency_status, work_authorisation_category dated  |
  |                           work-pass gate such as MY EPF_NON_CITIZEN Act A1760)    |
  +-------------------------------------------------------------------------------------+
          |
          +---> EDIT MODE A: "Always so" -> corrected(rows, set_by, patch, depth)
          |       Writes each modified leaf back onto the row in `set_by[path]`
          |       (or first change if unset). Removes nullified paths from all rows.
          |
          +---> EDIT MODE B: "Changes from <date>" -> patchOf(before, after, depth)
                  Creates or updates the change row dated `<date>` with minimal diff.
```

**Caching inside one invocation (`law.ts`):** `lawsWith` / `lawsAt` caches fetched laws per `ctx.query` reader in a `WeakMap<Reader, Map<code, Deferred<Laws>>>`. Concurrent callers share the in-flight `Deferred`; each stretch between two change dates folds once.

---

## 4. Payroll Run: Draft, Calculation & Closing

Creating a `payroll_run` only admits it. The `payroll_calculation` automation works it out and keeps it right while it is open. Closing calculates nothing: it checks the order and makes what HR saw real. What a run pays is in [section 6](#6-every-closed-month-again-corrections-standing--back-pay).

```text
  HR submits payroll_run.create
  ({ entity_id, pay_group_id?, period?, kind, adhoc?, people? })
          |
          v
  [1] ADMISSION (payroll_run/+model.ts create.transform + pay_cycle.ts)
      * One request: pay_group, entity, on-cycle runs (`as_of: 'approved'`); beside it the ad hoc
        entries named, then the stints of the people named
      * pay_group: the one named, else the company's only one; `cycleOf(schedule, period)`
      * ON_CYCLE : no later period of the group is CLOSED (`payroll_run_later_ran`); no day of
                   salary shared with another of its cycles (`payroll_run_cycle_paid`);
                   pay_date = payDateOf(schedule, period)
      * OFF_CYCLE: names ad hoc entries (approved, in no run), people (`people`), or both; each
                   in this group; no entry of a person who moved company that month; only
                   `off_cycle_eligible` rows; pay_date = ctx.today, and today again at each pass
      * A law is in force on pay_date. Registered `create` rules are asked, and only warn
      * Open, an off-cycle run is updated to name more or fewer, on the same checks: PREPARING again
          |
          v  one row, state PREPARING; effect: registered effects, schedules `payroll_calculation`
          |
          |      +--- any write of what pay is worked out from (`service/inputs.ts` lists it;
          |      |    batch 10s): roster, leave, claim, ad hoc, loan, ledger, stint, terms,
          |      |    parameters, dependant, profile, company, calendar, shift, law, recovery task;
          |      |    midnight in the company's zone (`payroll_day`)
          v      v    -> one pass for each open run, for the people the write can reach (`reachedBy`)
  [2] ONE STEP (+payroll_calculation.automation.ts `step`; max 1 at a time, 3 attempts)
      * Whom it pays: everyone the pay group's terms name or a run of it paid, and whom it puts right for
        a group with no run open (`carrierOf`); off-cycle, whom the run or its entries name
      * A page of them: `MONTHS_A_STEP = 240` person-months; the rest is the next step, `PAUSE_MS` later
        under the pass's own key: a step under another key is a run one deeper, and runs chain eight deep
      * loadCompanies(read, code) : every company under the law, all runs, calendars, the law
        loadPeople(read, page, ..): one request for all the page's months: stints, terms, parameters,
                                    dependants, roster, leave, claims, ad hoc, loans, ledger,
                                    closed payslips, `RECOVERY` tasks
      * workOut(companies, people, run, today) -> payslips; compare with the stored ones (`sameSlip`)
      * Writes only what differs, in one act with state PREPARING; the last page sets DRAFT
      * Another run of the company closed meanwhile -> the pass starts again with everyone
      * The closing waits for approval -> stands still; turned down (`approval_request`), everyone again
      * A formula with no answer -> `calculation: stuck` with the reason: stays PREPARING, the run's own
        page says why; the next change to what it reads starts a pass again
      * A pass not heard of for 15 min is started again; at 30 min the run is marked stuck
          |
          v  state DRAFT: HR looks it over, changes records, deletes it, or closes it
          |
  [3] CLOSING (payroll_run.update DRAFT -> CLOSED; service/closing.ts `closing`)
      Refuses, in this order:
        * a registered rule on the run fails (`payroll_run_validation_failed`), e.g. the deduction cap
        * the cycle has not begun (`payroll_run_cycle_not_started`)
        * an earlier month of the group is not closed (`payroll_run_pay_prior_first`)
        * another run of the same people waits for approval (`payroll_run_waiting`)
        * a run of the same people closed since, or two close at once (`payroll_run_worked_out_again`)
        * off-cycle, someone still employed would end below zero (`payroll_run_carry_takes_back`)
      Carries in the same write (`on_approved`: with approval, in the approving decision):
        * ledger_entry + employee_balance: leave only (`leavePostings`, source `payroll_run:<id>`)
        * `payroll_run_id` on the leave, claim, ad hoc and repayment rows that were due, each at the
          revision read
        * obligation: what a leaver still owes (`RECOVERY`, `recovery:<employment>:<period>[:<run>]`, or
          one `recovery:RUN:<run>` with `cases` for several)
          |
          v
  [4] AFTER THE COMMIT (three parts, so one that fails stops no other)
      * The run's own effect: applyRegisteredEffects for the run (`update`) and its payslips (`create`)
      * `payroll_closed`, started by the same write: `ledger` for everyone paid (what it posted late,
        service bands and anniversaries move on no event)
      * `payroll_calculation`, started by the same write: every other open run that holds anyone it paid
          |
          v  the last one closed, not paid out after all
          |
  [5] REOPENING (payroll_run.update CLOSED -> PREPARING; service/reopening.ts `reopening`)
      Refuses, in this order:
        * a later month of the group, or a run closed since that pays one of its people, is closed
          (`payroll_run_reopen_later_first`)
        * another run of the same people waits for approval (`payroll_run_waiting`)
        * a task its closing raised is done or waived (`payroll_run_reopen_task_done`,
          `payroll_run_reopen_task_waived`), known by its key (`keysOf`): the law is not asked again
          what it raises, since a save makes at most 10 reads and a law's effects as many as they like
      Carries in the same write (`on_approved`):
        * ledger_entry + employee_balance: what it posted, inverted (`postingsUndone`)
        * `payroll_run_id` off what it paid; an off-cycle run keeps the ad hoc entries it names
        * its open tasks taken back (kind `TAKEN_BACK`, off their keys): not the company's own of the month, nor a
          yearly filing with details or a filing. Closed again, it raises them on what it then pays
      After it: `payroll_closed` deletes the tasks taken back, and `payroll_calculation` works it out again from [2]
```

- **Deleting:** an open run goes with its payslips and nothing else, because it posted nothing. A `CLOSED` run is locked (`closed_run`).
- **A person closes, only the automation calculates.** `RUN_UPDATE` in `src/service/policy_grants/+service.ts` gives HR the two moves `DRAFT -> CLOSED` and `CLOSED -> PREPARING`; no policy a person holds writes a payslip.

---

## 5. Linear Subtotal Chain, Rate Basis & Statutory Dependency DAG

Inside `calculatePayroll` (`engine.ts` + `rates.ts`), every employee is priced in one pure deterministic pass with zero database I/O.

```text
  INPUTS: law (folded on pay_date), employer (folded on coverage.to), employment (folded on
          stretch), balance view (ytd, statutory_contribution, month[12m], years), work days,
          the month's entries, optional back_pay[], optional wages { own, paid{} }
          |
          v
  [A] PRE-CHAIN BASIS (computed once per person; work days also compute per-day-month rates)
      * companyPaid: the leave codes of the employer's `pay_methods.paid_leave[]`; each pays in full
      * month_wage = monthly_salary + sum(terms.allowances[c] where row.include_in_rate == true)
      * day_rate   : DAILY -> rate | HOURLY -> rate * hrs/day | MONTHLY -> conversions.day:
                     CALENDAR_DAYS | WORKING_DAYS | YEAR (x12/(52*days)) |
                     YEAR_REST_DAYS (x12/(365-52*rest)) | HOUR (hr*hrs/day) | FIXED (days)
      * hour_rate  : HOURLY -> rate | DAILY -> rate/hrs | MONTHLY -> conversions.hour:
                     CONTRACT_HOURS (day/hrs) | CONTRACT_WEEKLY (x12/(52*weeklyHours)) | FIXED (hrs)
      * overtime_hour_rate = round(max(hour_rate, company CONTRACT_WEEKLY hour if enabled))
      * unpaidByDate: (1 - paid_share)/2 per leave slot + 1.0 per ABS day
      * ownMonthWeight (all non-DAY_RATE bases: CALENDAR_DAYS & WORKING_DAYS):
          each unpaid leave day uses the calendar/working-day divisor of the month it
          fell in (so cross-cutoff Oct NPL priced in Nov uses Oct's divisor, not Nov's)
      * proration_amount = min(periodBasic, unemployedDays * dayPrice(unit) + earlierTerms)
      * rateOn(date)     = a missed day's rate: the salary of the terms in force that day, as a day of
                           its own month (`ownMonthWeight`); perDay rounds it where the law rounds rates
      * abs_amount       = min(periodBasic - proration_amount, sum over ABS days of perDay(rateOn(date)))
                           a wholly unpaid period with no unpaid leave entry: what is left of periodBasic
          |
          v
  [B] LINEAR SUBTOTAL CHAIN PASS (1..N, strict predecessor order; cycles/branches refused)
      +-----------------------------------------------------------------------------------+
      | 1. BASIC       : openingPay (contract salary or daily/hourly * working days/hrs)  |
      | 2. PRORATED    : BASIC - proration_amount - abs_amount                            |
      | 3. PAID_BASIC  : PRORATED - NPL / partial paid_share leave lines (grouped by      |
      |                  month + unit rate before rounding; floored so checkpoint >= 0)   |
      |                  - UNDERTIME deduction when `contract_terms.dock_undertime` is    |
      |                  enabled. The last unpaid leave entry of a wholly unpaid period   |
      |                  takes all the basic left, less the public holidays               |
      |                  `conversions.paid_holidays_on_approved_unpaid_leave` keeps paid  |
      | 4..K. Subsequent checkpoints (e.g. ORDINARY_WAGES -> ADDITIONAL_WAGES -> GROSS):  |
      |    For each subtotal S:                                                           |
      |      + subtotal.calculation(ctx)                                                  |
      |      + allowance_catalog lines targeting S (on-cycle only; reads ctx.paid_share)  |
      |      + overtime_catalog lines targeting S  (on-cycle only; grouped by day rate)   |
      |      + leave_catalog cash-out lines targeting S (encashment / exit take_back)     |
      |      + claim_catalog lines targeting S     (on-cycle; already cut to its limit)   |
      |      + adhoc_catalog lines targeting S     (off-cycle only if off_cycle_eligible; |
      |                                             accumulates ctx.posted.<SCHEME>.<side>|
      |                                             when lookup.accounts targets stat.)   |
      |      + loan_catalog_entry_repayment lines  (on-cycle; paid_on in its attendance)  |
      |    S.value = round(prev.value + computed + sum(signed lines on S)). An EMPLOYER   |
      |    ad hoc line (a benefit in kind) counts here, for the schemes to read; [E]      |
      |    leaves it out of the saved checkpoints and of net pay                          |
      +-----------------------------------------+-----------------------------------------+
                                                |
                                                v
  [C] BACK-PAY INJECTION (if input.back_pay[] present from later-signed terms)
      * conversions.back_pay == true           -> each line keeps its own subtotal
      * conversions.back_pay == "<SUBTOTAL>"   -> lines below floor move up to that subtotal
      * Accumulates cumulative `backPayAt` per checkpoint -> exposed as `ctx.back_pay`
      * Shifts affected checkpoint values forward before statutory schemes evaluate
          |
          v
  [D] STATUTORY DEPENDENCY DAG (statutoryOrder: DFS topological sort on `depends_on`)
      Example:   [EPF / CPF / SSS] ----+----> [INCOME TAX / PCB / IIT]
                 [SOCSO / EIS    ] ----+
      For each scheme in topological order:
        * If scheme.assessed == 'PAID', its whole context is the month's pay as handed over:
            subtotals : each checkpoint (left out when `wages.own` is false) + cumulative `wages.paid`
            back_pay  : the part that was another month's (`wages.carried`), cumulative, and what the
                        EARNED schemes took of it (`<CODE>.employee`, `<CODE>.employer`)
            statutory : what each EARNED scheme took in the month, corrections included
                        (`wages.charged`); another PAID scheme as it is charged
            balances  : the totals by the month pay was handed over (`Standing.handed`)
        * Context exposes: subtotals, back_pay, statutory (earlier schemes only), posted,
          encashment, overtime, leave, balances, work, work_events
        * Check eligibility -> evaluate `employee_amount` & `employer_amount`
        * Below zero: if `lookup.below_zero == 'REFUND'`, emit refund line (flip direction);
                      otherwise clamp to 0 (next run nets YTD)
        * Emit EMPLOYEE line on `scheme.subtotal` + EMPLOYER line on `employer_cost_subtotal`
          |
          v
  [E] CHECKPOINT REBUILD
      * Re-sum every subtotal in chain order including statutory EMPLOYEE lines (nothing
        re-evaluated). Last checkpoint value = `net_pay`.
      * `net_pay` may be below zero here: `payslipOf` (months.ts) stops the payslip at zero.
      * `employer_cost` = sum of signed EMPLOYER lines.
      * `time_off` = days with `time_off_hours > 0` mapped to the law's single HOUR leave row
        marked `lookup.overtime_as_time_off: true`.
```

**Deterministic Expression Sandbox (`expressions.ts`):**

- Read once via Acorn (ECMA 2022, up to 10,000 formulas kept; max 64 KiB source) into the work it does. `enrichWorkDays` (`engine.ts`) works out the day and hour rate of each set of terms once a month, and hands each work day its own.
- Bounded: **1,000,000 calls and loop turns** (`tick()`), immutable array methods only (`push`/`sort`/`splice` are not in the list), prototype keys blocked, `new`/`while`/`try`/`async`/`this` disallowed.
- Arithmetic runs on Effect `BigDecimal` (`+`, `-`, `*`, exact `/` rounded at scale 24 `half-from-zero`, comparisons via `BigDecimal.Order`), with fast-path integer/decimal handling where exact.
- One table of operators, methods and built-ins, and one arm per kind of syntax, read a formula for the save and run it: what is not there is refused at the save.
- Every catalogue family has its exact allowed `ctx.*` root list in `ROOTS` (`configuration.ts`), verified at `jurisdiction_change` write time by `checkLaw`, which also refuses a formula that reads a `ctx.lookup` value nothing holds (`contextReads`).

---

## 6. Every Closed Month Again: Corrections, Standing & Back Pay

A closed payslip stands as it was paid. Every run works out every closed month of everyone it pays again, on the records as they stand now, and pays what each should be less what was paid for it. Why this is right, and how it is attacked, is in [corrections and integrity](0007-corrections-and-integrity.md).

```text
  PART 1: ONE RUN, EVERY MONTH (months.ts `workOut`: pure, on rows already read)
  =============================================================================
  [1] monthsOf(companies, run): the months it goes through, oldest first
      * CLOSED : every closed on-cycle run of every pay group under the law, nothing filtered out,
                 and a closed off-cycle run of a month none of these is, on the entries it names
      * OPEN   : a cycle nobody closed yet, after the group's first closed run (or its first draft)
                 and before the run's own month or the last closed one; it counts for later months
                 and pays nothing here
      * OWN    : this run. Off-cycle, it stands before the month it belongs to, or after every
                 closed month once that month is closed
      Order: pay_date (off cycle, its month's) / end of salary period / pay group
      Law: the one in force on each pay_date
          |
          v
  [2] FOR EACH MONTH: calculateRun(recordsOf(month, standing), month.run, frame) (run_calculation.ts)
      The same function for CLOSED, OPEN and OWN. `frame.standing` is where the months before leave
      each person:
        accounts : totals by month and year, posted from the months just worked out (`payslipTotals`),
                   + what ad hoc entries post and HR's manual claim limits, as their date is reached
                   (`reach`)
        kept     : their leave: what the law gives on a day (`heldOn`), the days taken, HR's manual
                   rows, and what the months before gave or settled (`payslipLeave`)
        taken    : entries an earlier month already priced
        since    : the first attendance day; no-pay slots from it on are taken once
        attended : the last day of each stint a month attended; the next goes on from there
      `frame.wages` for `assessed: 'PAID'` schemes: a CLOSED month is charged on what its closed
      runs handed over (`own: false`); the own month on its own pay + the wages it carries. Where a
      law has such a scheme, each month also posts what it handed over to `standing.handed`, and
      charges those it pays nothing of its own on what it carried to them (`chargeHandedOver`)
          |
          v
  [3] DIFFERENCE, per closed period of this company
      due  : the lines of the months just worked out
      paid : the lines of every closed payslip for that period, whichever run paid them
      between(due, paid) by item, party and `back_pay_period` -> lines tagged `period`
      * On-cycle, its own period is compared too: that takes off what an off-cycle run paid of it
      * The same subtraction for `time_off` and `cash_out`, by leave window and day, posted at closing
          |
          v
  [4] OWN MONTH priced last, with the carried wages -> payslipOf(priced, corrections, own, kindOf)
      net = own net + carried lines
      net < 0 -> line { code: 'RECOVERY_CARRIED', amount: -net, direction: 'ADD' }, net_pay = 0
      * The line stands in `paid` from the next run on, so that run takes the rest
      * A `RECOVERY` task of the payslip settles it instead, unless a later run took it back or the
        person is paid again while the task is still open
      Someone no pay group pays any more, whose closed months come to a difference: a payslip of the
      corrections alone, on the next on-cycle run of the group that last paid them, or of the company
      where that group has none open. Someone who left, or a stint keyed by mistake, its terms deleted.
      An off-cycle run that names them does it sooner
```

```text
  PART 2: BACK PAY OF LATER-SIGNED TERMS (months.ts `backPay`; law with `conversions.back_pay`)
  ============================================================================================
  In a month M, for a stint it pays with a terms row signed after the pay_date of the last month that
  paid the person and by M's (or whenever, where the stint ended in M: no later month pays it):
    for each earlier month E the row reaches:
      earnedOn(E, terms signed by that day) - earnedOn(E, terms signed by the last pay_date or E's own)
      -> BackPayLine[] tagged `back_pay_period: E`, handed to M's calculatePayroll
  M may be closed: its back pay is worked out again like everything else in it.
  E takes its days and entries whenever its terms were signed: no later month prices them again.
```

```text
  PART 3: NO-PAY LEAVE PAST THE ATTENDANCE CUTOFF (run_calculation.ts `slotsDue`)
  ===============================================================================
  Schedule: overlapping mid-month cutoff (from <= lastAttended < to; e.g. cutoff day 21)
  (Pure-arrears schedules where lastAttended < from keep it in its own cycle unless wholly unpaid)

    Mar attendance       Apr attendance       Apr tail        May attendance       May tail
  |--21 Feb..20 Mar--|--21 Mar..20 Apr--|--21..30 Apr--|--21 Apr..20 May--|--21..31 May--|
                     |<======= Apr salary 1..30 =======>|<====== May salary 1..31 =======>|

  * April prices its no-pay slots up to 30 Apr (a leaver's: up to the last day) and puts them in
    `taken`; May, worked out after it, leaves them out
  * Keyed after April is closed: April comes out lower, so May carries the difference tagged April
  * 1..30 Apr wholly unpaid: April takes its whole basic, and leaves unpaid slots before 1 Apr to the
    next month with pay, which finds them open (`since`)
```

---

## 7. Append-Only Ledger, Four-Part Keys & Entitlement Sync

`src/data/model/employee_profile/employee_balance/service/` is the sole writer of `ledger_entry` and `employee_balance`. Every balance key is a 4-tuple `<account>/<code>/<period>/<measure>`, every ledger `amount >= 0`, and remaining entitlement is always derived (`entitled + carried + limit - used`) — never stored. Pay and contributions are not in it: a run works out earlier months itself (section 6).

```text
                       THREE WAYS INTO THE LEDGER (Single Service)
  =======================================================================================
  [1] RECORD / PAYSLIP POSTING        [2] ENTITLEMENT SYNC          [3] MANUAL ADJUSTMENT
      (atomic `on_approved`)             (`ledger` automation)         (HR Controller UI)
      * leave_catalog_entry              * Cron: 0 0 1 1 * (Jan 1)     * ledger_entry.create
        -> leave/<code>/<P>/used         * Wakes on the first day an     with account=leave
        (0.5 DAY, or half the agreed       answer would differ           (entitled, 0.5 DAY
         normal day on an HOUR row)      * Started by a write to a       or HOUR) or claim
      * claim_catalog_entry                stint, its dated rows, a      (limit, MONEY)
        -> claim/<code>/<P>/used           dependant, a profile, a     * Period & source
        (the whole amount claimed)         work event, a law or a        `manual:<id>` derived
      * adhoc_catalog_entry                company; a run closed or      by transform; balance
        -> lookup.accounts[]               reopened; a late posting      updates in same write
      * payroll_run, as it closes        * Batches: SYNC_BATCH=40      * Immutable; fix via
        -> leave/<code>/<P>/entitled       settle() chunks of 50         opposite row
           (time_off hours)              * Posts leave/*/entitled,     * Sync NEVER overwrites
        -> leave/<code>/<P>/used           leave/*/carried,              manual rows
           (exit cash_out)                 claim/*/limit
                                         * Runs `retire()` on full
                                           workspace pass
                     \                          |                          /
                      v                         v                         v
  +-------------------------------------------------------------------------------------+
  |  IDEMPOTENT DIFF ENGINE (core.ts + ledger_store.ts)                                 |
  |   1. For each (balance_id, source): aggregate `wanted[]` vs prior `posted[]`        |
  |   2. delta = round(wanted - posted, scale: 8); skip if delta == 0                   |
  |   3. delta > 0 -> ADD |delta|  ;  delta < 0 -> DEDUCT |delta|  (delete: wanted=[])  |
  |   4. Atomically write `ledger_entry.create` + `employee_balance.update` guarded     |
  |      by optimistic `revision` check (prevents lost concurrent balance updates)      |
  +-----------------------------------------+-------------------------------------------+
                                            |
                                            v
  +-------------------------------------------------------------------------------------+
  |  FOUR-PART KEY STRUCTURE & WINDOW TYPES                                             |
  |   <account> / <code> / <scope>.<letter>.<YYYY-MM-DD> / <measure>                    |
  |                                                                                     |
  |   scope  : <JURISDICTION> (or <JURISDICTION>.<entity_id> for an ad hoc row's        |
  |            accounts when `ledger.ytd_scope == 'EMPLOYER'`, e.g. CN)                 |
  |   letter : Y = Year (tax/calendar/fiscal) | M = Month | S = Service year (+offset)  |
  |            B = Rolling block (N months)   | E = Event (CHILD_BIRTH / stint.events)  |
  |            L = Lifetime                                                             |
  |   measure: entitled | carried | used | limit | total | paid                         |
  |   left   : entitled + carried + limit - used  (derived on read, never persisted)    |
  +-------------------------------------------------------------------------------------+
```

**Leave Years & Retention (`posting_plans.ts` + `entitlement_sync.ts`):**

- `heldOn(kept, code, day)` says what the window holding a day holds by then: `entitlementOf` under the law and terms of that day, what the window before left as its own last day saw it, and the days taken and moved by hand by then. It goes back to the first window that ended before `employee_balance.kept_from`, where only the records count, never across a law or an exit. Sync plans every window it finds and posts the differences. A run reads the same function for an exit's settlement, and the same movements for `ctx.used` (`usedBefore`), so neither reads what the other posted. Carry-over (`carriedOf`: `per_months` carries full remainder; `carry.statutory_grant_carries` carries the statutory grant in full, plus company days above it up to the terms' `annual_leave_carry_limit_days`, or `carry.company_cap_days` where the terms name none; standard `carry` takes the least of what is left, what was granted, `carry.max_days` and `annual_leave_carry_limit_days`).
- Backdated leave and manual postings into a window starting `>= 1 year` ago trigger `syncLate` to re-run `ledger` for that person, and every carry since follows. A run closed or reopened re-runs it for everyone it paid (`payroll_closed`).
- Whole-workspace `ledger` runs call `retire()`: removes month keys older than 12+1 months and `Y`/`S` keys older than `YEARS_HELD = 3` years from `employee_balance` via dated balancing ledger entries (preserving `E`, `L`, `B` windows and keeping every `ledger_entry` forever), then arm one keyed `ctx.schedule` (`ledger:next`, or `ctx.unschedule` when idle) at the first day any person's answer would differ (a window turning, a band or qualifying month reached, a row's own rule, a known dated change, an event's leave lapsing), found by asking each day ahead up to 367 days. A workforce over `SYNC_BATCH` people is synced in groups, each a run of its own that arms its own next day (`ledger:next:<n>`). How and when each figure is worked out: [0014](0014-leave-entitlements.md).
- If `ledger` fails on its eighth attempt (or hits a refusal, which no retry changes), `raiseFailure` opens an `obligation` (`ledger-failure:<today>:entitlement sync`) so failures never go silent.

---

## 8. Employment Stints, Transfers, Exit Settlement & Loan Recovery

An `employment` is one continuous stint of one person with one legal entity (`no_overlap` per `employee_id`). Transfers and rehires are new stints. How a stint ended is recorded on it (`ending`): an exit, or a transfer to the stint that continues it. The rules are in [transfer semantics](transfer-semantics.md).

```text
  STINT TIMELINE & SERVICE CALCULATION (person.ts)
  ================================================
  Stint 1 [2024-01-01 .. 2025-06-30] (Entity A, MY)   ending: transfer, to: Stint 2
       |
       |  transferred: Stint 2 continues it
       v
  Stint 2 [2025-07-01 .. 2026-10-31] (Entity B, MY)   ending: exit      --> isExit(): YES iff
                                                                            `ending.kind == 'exit'`
  Stint 3 [2026-11-01 ..           ] (Entity A, MY)   none: open
       a rehire the next day: no transfer leads to it, and Stint 2 stays an exit

  startsOf(the stint as it stands on the day, stints, lawCodeOf):
   * The stints whose transfers lead to this one, back to the first, are one unbroken span.
   * `employment_started_on` = start of that span (Stint 2: 2024-01-01; Stint 3: 2026-11-01).
   * `service_started_on`    = earliest of:
       (a) `stint.service_started_on` (prior credited service), OR
       (b) `employment_started_on`, less the days of every earlier stint under the same law where the
           terms agree `cumulative_service`.

  EXIT LIFECYCLE & RECONCILIATION (employment/+model.ts + dependants.ts + run_calculation.ts)
  ===========================================================================================
  Stint `effective_range` or `ending` written (an end added, moved or cancelled)
          |
          +--> [A] TRANSFORM:
          |        * Moving first day carries the `contract_terms` & `statutory_parameters` rows dated on
          |          it, and the profile's `true_as_of` where it is the person's earliest
          |        * Checks `assertFactsHold` (no taken event-leave orphaned)
          |        * `assertEndings`, on the person's stints as the act leaves them: a last day and an
          |          `ending` only together; the stint an `ending` names is the same person's, starts
          |          after the last day and, for a transfer, is under the same law. A cleared last day
          |          clears the `ending`; an exit names its `ground`
          |        * `loansOnLastDay`: the stint's loans, in the same write (below)
          |
          +--> [B] EFFECT (`raiseExits` + `reconcile`):
          |        1. Each written stint's own exit and last day, before vs after
          |        2. If exit created/moved/cancelled: `applyRegisteredEffects(ctx, 'exit',
          |           'employment', ...)` with stint folded on its last day -> creates exit `obligation` tasks
          |        3. `reconcile(ctx, people)` keeps non-pay exit state in sync:
          |           * Exit duties (`EXIT_DUTY`):
          |               OPEN & no longer matching current exit date -> SUPERSEDED
          |               SUPERSEDED & exit stands again              -> OPEN
          |               (duties HR waived are never touched)
          |           * Contracts to renew (`CONTRACT_RENEWAL`): the same, by the signed end
          |           * Cancelled exit with a `FINAL_SETTLEMENT` repayment no closed run took:
          |               deletes it -> rebuilds the monthly schedule
          |
          +--> [C] FINAL ON-CYCLE PAYSLIP LEAVE SETTLEMENT (run_calculation.ts):
                   On the on-cycle run where `exit == true` and `lastDay in salary_coverage`:
                   For every `leave_catalog` row declaring a non-empty `payout`:
                     Read `heldOn(kept, code, lastDay)`, its newest window that holds any: what is
                     left there (`leftIn`), rounded to 0.5d:
                     * days > 0 & ending.encash_leave != false:
                         emit synthetic encashment line (`payout`) + `cash_out` (+days -> 0)
                     * days < 0 (over-taken beyond earned):
                         ALWAYS recover (`take_back: true` at `payout`) + `cash_out` (-days)
                     * The days move as the run closes. The `ending` edited, the last day moved or
                       the exit cancelled after that: the next run carries the difference
```

**Loan Schedule State Machine & Transfer/Exit Disposition (`loan_schedule.ts`, `loan_settlement.ts`):**

```text
  NO_TERMS --(principal>0 & valid period)--> READY --(generate)--> GENERATED --(closed run takes one)--> SEALED
  * `buildLoanSchedule`: instalments a closed run took stay; the remaining principal splits evenly
    across the other months (floor to cents; extra cents allocated 1 each to the final months; a month
    no cent reaches takes no instalment).
  * `owing`: a loan's principal less the repayments closed months reached; the others are open.
  * `loansOnLastDay`: each loan still owed, by what the stint's `ending` says:
      transfer               -> the loan and its open repayments move to the stint `to`, as they are
      exit with `loans_to`,  -> the loan moves to that stint; what is owed is spread by the month from
        and that law has a      its first day to the end of the loan's period, or to a year after that
        row of its code         day where the period has run out
      any other exit         -> one `FINAL_SETTLEMENT` of all that is owed on the last day, in place
                                of the open repayments
  * What final pay cannot cover is `RECOVERY_CARRIED` on the last payslip and one
    `recovery:<employment>:<period>` task for HR to recover outside payroll.
```

---

## 9. Kiosk Biometrics, Attendance Matching & Roster Validation

```text
  PART 1: ATTENDANCE KIOSK BIOMETRIC & PUNCH PIPELINE (src/app/attendance/)
  =========================================================================
  [Webcam 1280x720, open from kiosk load] -> [Analyse Canvas 640x480 (16ms loop, no overlap)]
          |
          v
  [@vladmandic/human (webgl -> wasm fallback; CDN @3.3.6)]
  blazeface (min 80px) + 468-pt facemesh -> 5-point aligned 112x112 crop
          |
          +--> One face passing the quality gates? (else a hint: no_face / too_far / ...)
          v
  [MiniFASNet Anti-Spoof (onnxruntime-web WASM; jsDelivr at a pinned commit)]
  Dual edge-shifted BGR crops (scales 2.7x and 4.0x, 80x80 float32) -> real-class probability
          |
          v
  [ArcFace ResNet-50 (onnxruntime-web WASM; pinned Hugging Face commit, kept in Cache Storage)]
          |
          v
  [KioskHold (hold.ts) + settleKioskHold, after every frame]
  * EMA liveness: prev * 0.6 + current * 0.4; borderline (0.62-0.80) waits for micro-motion
  * Matched on the device against the enrolled gallery loaded live at kiosk open (`prepareGallery`)
  * A clear match (>= 0.60, margin >= 0.15, live >= 0.80) settles on its first frame; otherwise
    the fused probe of 4 frames decides (match >= 0.48, impostor margin >= 0.08)
  * Only the companies and the station's faces load at kiosk open. The device decides who it is
    and nothing else; the manual tab finds the person by name instead
          |
          v
  [ctx.run('kiosk_punch', { employee, entity }) -> +kiosk_punch.automation.ts (`payroll_execution`)]
  * The station sends who and which company: no time, no day, no shift. The `kiosk` policy holds
    this one call and no write
  * Time: `ctx.now`. Today: its date in the zone `entity.time_zone`
  * Day: a clock left open on yesterday's row within 18 h (`OVERNIGHT_MS`), on a shift that ends the
    next day or on no shift, is closed by this punch; any other punch is today's
  * No stint at the company on that day -> answers `not_employed`
  * Today is off as leave and payroll read it (`leaveOffDay`: the roster's shift, else the
    pattern's or the ordinary week's, and the person's holidays) with no planned overtime, or both
    halves are on leave -> answers `not_rostered { REST | HOLIDAY | LEAVE }`, nothing written
  * Within 60 s of the last punch (`COOLDOWN_MS`) -> answers `too_soon { seconds }`
  * No roster row for the day -> `roster_entry.create` with `[{ start: now, end: null }]` and the
    pattern's shift (`clocked_in`)
  * Open interval exists      -> `roster_entry.update` sets `end: now` (`clocked_out`)
  * Closed intervals only     -> `roster_entry.update` appends `{ start: now, end: null }`
    (`clocked_in`)
  * One act through `roster_entry`'s own write, under the automation's policy; the answer is what
    the card shows, and a refused write shows the server's message
  * Speaks bilingual audio clip (`assets/kiosk-voice/{en,zh}/{checked_in,checked_out,...}.mp3`)
          |
          v  (batched triggers: roster_entry/entity/shift/leave/holiday + keyed schedule)
  [late_notice Automation]
  * Late clock-in (`work_date >= yesterday`): a first clock-in `entity.late_notice_minutes` or more
    after the shift is expected to start -> notifies `entity.late_notice_policies` once per day
    (`once: late:<id>`, the roster day's id)
  * Missing attendance (zero polling): for unclocked work shifts today (excluding leave/holidays),
    `late_notice_minutes` after the expected start it reminds the employee
    (`once: late-reminder:<id>`) and flags `late_notice_policies` (`once: late-absent:<id>`); arms the
    earliest future deadline of an unclocked shift via `ctx.schedule` (or `ctx.unschedule` when idle)
  * `supervisor` reaches only active supervisors employed in the shift's company today; a confidential
    company notifies `hr_manager` alone

  Face Enrolment (`face_enroll_flow.svelte`, `src/service/face_enrollment/+service.ts`):
  loading_model (download %) -> positioning (3 steady frontal frames) -> scanning (8 ring sectors,
  clockwise from up, each filled only in turn) -> saving -> done | failed; forward only, and
  "Capture again" only from done or failed.
  Frontal mean + up to 5 diverse ring shots -> `face_templates`; the best frontal frame, square
  around the face -> `face_photo`, the profile's avatar while its status is not NONE -> `APPROVED`
```

```text
  PART 2: PAYROLL ATTENDANCE MATCHING & ROSTER WARNINGS (attendance.ts `attended`)
  ====================================================================================
  Shared `attended()` (used by both `run_calculation.ts` and `overtime_report_download.ts`):
  For each roster day in attendance window, from where an earlier month left the stint (and up to
  leaver's last day):
    plan    = scheduled(row, zone, shift)  -> shift spans minus unpaid breaks (or untimed hours)
    clock   = closedSpans(actual_worked_intervals)
    planned = closedSpans(planned_overtime_intervals)

    awarded  = overlapSpans(planned, clock) min / 60   <-- Clock proves presence & awards plan;
    timeOff  = row.overtime_as_time_off ? awarded : 0      clock NEVER invents unapproved OT!
    overtime = awarded - timeOff
    worked   = clock.length == 0 ? 0 : scheduledHours(plan) + overtime
    A day not over yet (`date >= today`) is read as planned: the shift, less leave and holidays, and the
    planned overtime. It is never an absence.
    clocked_shift_hours = spanMinutes(overlapSpans(clock, plan.spans)) / 60  (to the minute)
    undertime_minutes   = max(0, expectedMinutes - overlap(clock, expected))  (net of AM/PM leave)

    ABSENCE RULE (Section 0):
      1. Rostered WORK day with `clock.length == 0`, no holiday, no leave -> ABS
      2. If employee has ANY roster row in the cycle (declaring roster as source of truth), any
         planned work day omitted from the roster (no holiday, no leave) -> synthetic ABS day.
         (Staff with no roster rows in the cycle keep their shift pattern / ordinary-week plan.)

    WRITE-TIME ROSTER CHECKS (`roster_warnings.ts` on roster_entry create/update):
      * Hard refusals: date outside stint, shift from other entity, overlapping/bad intervals.
      * Non-blocking findings stored on `roster_entry.findings[]` (shown on Work month board):
          - Registered rule warnings (`validateRegistered`)
          - Jurisdiction cap warnings (`roster_warnings`): `roster.daily_hours`,
            `roster.daily_overtime`, `roster.monthly_overtime` (optional day_types filter),
            `roster.consecutive_days` (looks back `streak` days), `roster.weekly_rest`.
```

---

## 10. Registered Rules, Effects & Statutory Research / Filing Pipeline

```text
  PART 1: REGISTERED RULES & EFFECTS PIPELINE (registrations.ts + rule_reads.ts)
  ==============================================================================
  Model Write (create / update / delete / exit)
          |
          +--> [BEFORE COMMIT: validateRegistered]
          |      1. `lawsFor` folds law in force on each row's date and reads the employer,
          |         employment and employee of each row in bulk; `assertPlaced` refuses an unknown
          |         `catalog_code`, or priced days outside the employment's range.
          |      2. `ruleRead` executes ONE typed batch query across all rules' declared `reads`
          |         (validated against fixed `KEYS` allowlist; merges `range`/`set` bounds).
          |      3. Evaluates `condition` -> `validate` in `order` sequence.
          |      4. Refuses an ad hoc or loan entry its catalogue row's `eligibility` says no to.
          |      5. Owner directive (2026-11-15): failing rules log warning (and attach to
          |         `roster_entry.findings`) without blocking the write, except a run being
          |         closed, which a failing rule refuses (owner, 2026-12-08).
          |
          +--> [AFTER COMMIT: applyRegisteredEffects]
                 * A model's effect calls `applyRegisteredEffects(ctx, verb, model, changes)`.
                 * Employee/invitation writes (`leave_catalog_entry`, `claim_catalog_entry`,
                   `employee_profile`) trigger `registered_effects` (`payroll_execution`),
                   skipping entries still holding `$approval != null`.
                 * Bulk-reads declared `reads` once -> evaluates `condition` -> `effects` ->
                   writes deduplicated `obligation.import { rows, on_conflict: 'keep' }`
                   keyed by `occurrence_key` (safe to replay; a run raises one task per duty, its
                   people in `cases`, and leaves out a key already on file).
```

```text
  PART 2: AUTOMATED STATUTORY RESEARCH & HUMAN-VERIFIED FILING PIPELINE
  =====================================================================
  Trigger: Cron Sat 03:00 SGT (`0 3 * * 6`) OR HR manual click in Settings -> Change log
          |
          v
  [1] `statutory_research` (fan-out dispatcher; policy: `configuration_execution`, max: 16,
      `retry: 3` on a transient model/search/write failure)
      Reads every `jurisdiction.code` the workspace holds (or requested `code`)
      Schedules 12 parallel discovery runs per jurisdiction:
        `jurisdiction` + 11 `FAMILIES` (9 catalogues + registered_rule + registered_effect)
          |
          v
  [2] DISCOVERY AGENT RUN (per code/family, read-only -- writes NO models!)
      Loads current law on `ctx.today`, future standing dates (`ahead`), existing findings
      (with their `instrument_key`), ACTIVE `statutory_source` URLs (excluding replaced URLs)
      + official `references` origins. A catalogue family also gets the shared top-level
      `lookup` keys its rows name (current values) and the scheduled patches to them.
      Calls `ctx.ai.sys_2.infer({ model: 'strong', tools: ['web_search'], steps: 6 })`
      (search snippets only: an inference has no page-reading tool).
      Reports only drift: an official instrument that sets, changes or schedules a stored
      value. Employer-policy figures and text that disagrees with its own value are not findings.
      Classifies each finding: `fit` (VALUE|ROW|STRUCTURAL), `families[]`, `instrument` (the
      short citation, <= 80 chars, a CEL `rules` check), official `source_urls`, quote.
          |
          v  ctx.schedule('statutory_filing', { code, family, answer })
  [3] `statutory_filing` (serialized writer; `concurrency: { max: 1 }` -> zero write conflicts;
      `retry: 5`, each act keyed by run + content, so a retry answers what it already wrote)
      * Retires replaced `statutory_source` rows; bootstraps `REFERENCE` sources; adds `AGENT`
        proposed sources (must be activated by a human member!).
      * `sortFindings()` deduplicates by `instrumentKey(instrument)` (normalized, a section or
        article pinpoint dropped):
          - New -> creates `statutory_finding` in `PROPOSED`
          - Existing `PROPOSED` -> merges new `source_urls`
          - A memo (`PROPOSED` that names what is `missing`) -> becomes the finding that completes it
          - Already `CONFIRMED` or `REJECTED` -> untouched
      * `research_run_id` (finding and source) is the discovery run whose transcript holds the
        agent's work (`ctx.trigger.by.run`), not the filing run.
      * For each new or completed non-`STRUCTURAL` finding, fans out 1 drafting run per touched family:
          ctx.schedule('statutory_research', { code, family: touched, finding: id })
          |
          v
  [4] DRAFTING AGENT RUN -> `statutory_filing` (with `finding` id)
      The run reads up to 3 cited pages on an official or ACTIVE-source host (`ctx.web.read`;
      a long page by the lines its quote names, 24 000 chars; a page that does not open is
      said so) and hands them to the agent (`steps: 3`, `web_search` for what they do not show).
      `planChanges()` deterministically builds one dated `jurisdiction_change` patch per
      `effective_from` and never invents a date. What the source does not date or value yet goes to
      `finding.missing` (the finding waits as a memo), or to its `notes` where something was drafted.
      Drafted changes carry `finding_id` -> **DORMANT** (`standing()` is false until CONFIRMED).
      Nothing to change (the agent's `notes`, or every value already held): `No change` on
      `finding.notes`, and a finding of that family alone moves to `REJECTED`. An agent that
      refuses or gives no valid answer: `Not drafted` on `finding.notes`, finding stays
      `PROPOSED`. Either way the run succeeds.
          |
          v
  [5] HUMAN VERIFICATION GATE (`statutory_finding.update` -> `CONFIRMED`)
      Refused unless ALL hold:
        1. `ctx.actor.kind === 'member'` (automation cannot self-confirm)
        2. `fit !== 'STRUCTURAL'` (structural changes require code/template work)
        3. At least one `source_url` is official (`officialSource`: an https .gov or .go host of the
           jurisdiction, or a statutory body on its list) or on an ACTIVE source's host
        4. `source_quote` is non-empty
        5. At least one drafted `jurisdiction_change` links to this finding
        6. `missing` is empty (`confirmed_lacks_nothing`)
        7. `lawWrite()` passes full `checkLaw()` at change date & every later change date
      On commit: activates all linked `jurisdiction_change` patches, starts `payroll_calculation`
      for the open runs, and schedules the `ledger` sync where one is in force today.
```

---

## 11. State Machines, Locks, Approvals & Exports

### State Machines & Lock Constraints

```text
  payroll_run.state:                    obligation.state:
  +-----------+  worked out  +-------+  +------+  fulfill  +-----------+
  | PREPARING | -----------> | DRAFT |  | OPEN | --------> | FULFILLED | [LOCKED except
  |           | <----------- |       |  +--+---+           +-----------+  tax_figures, tax_inputs]
  +-----------+  a change    +---+---+     |  ^
   (deletable in either state)   |         |  | reopen
                           close |         v  |
                                 v      +------+
        ^                   +--------+  |WAIVED| or SUPERSEDED, by the server when its fact changed
        +------ reopen -----| CLOSED |  +------+ [LOCKED except waiver_reason, state]
                            +--------+
                             [LOCKED but to reopen]

  statutory_finding.status:             statutory_source.status:
  +----------+  confirm   +-----------+ +----------+  activate   +--------+
  | PROPOSED | ---------> | CONFIRMED | | PROPOSED | ----------> | ACTIVE |
  +----+-----+            +-----+-----+ +----+-----+             +--+--+--+
       |  reject     reject     |            | retire     retire |  ^  reactivate
       +---------->+<-----------+            +---------->+<------+  |
                   v                                     v          |
              +----------+                           +---------+    |
              | REJECTED | [LOCKED]                  | RETIRED +----+
              +----------+                           +---------+ [LOCKED except status, notes]
  (CONFIRMED: locked except status, notes)           (AGENT origin: human member activates)

  employee_profile.face_enrollment_status:
  NONE -> PENDING (self) -> APPROVED <-> SUSPENDED ; NONE -> APPROVED (HR) ; PENDING -> NONE (reject)
```

### Manager Review Approval Flow (`requestReview` in `src/service/policy_grants/io.ts`)

```text
  A person asks for their own leave_catalog_entry or claim_catalog_entry (a holder of `requester`, or HR
  keying its own; HR keying someone else's writes directly)
          |
          v  Policy verdict verifies the stint is the requester's own -> `requestReview(ctx, ...)`
  +-------------------------------------------------------------------------------------+
  |  PROVISIONAL HOLD (`$approval != null`):                                            |
  |   * While pending, nobody changes the entry: not its approvers, the requester or an |
  |     administrator                                                                   |
  |   * Ledger NOT posted yet; effects NOT fired yet                                    |
  |   * Pending leave days still count in `leaveShort()` balance guard to block double- |
  |     booking; a payroll_run covering the entry prices it as it stood before          |
  |   * Leave of a closed month may be edited too: once approved, the next run carries  |
  |     the difference                                                                  |
  +-----------------------------------------+-------------------------------------------+
                                            |
           +--------------------------------+--------------------------------+
           | Standard Path                  | Supersede Shortcut             |
           v                                | (`superseded_by`)              |
  [The one step: Manager review]            |                                |
   The nearest team above the requester's   |  Teams holding `hr_manager`    |
   (`sys_team.parent`): one that sees every |                               |
   company decides as a team; any other     |  (decides in place of steps)   |
   through its active members employed in   |                                |
   the requester's company today, else the  |                                |
   walk goes on up. A confidential company, |                                |
   or several: `hr_manager` alone. Nobody:  |                                |
   refused (`errors.no_manager`). Nobody    |                                |
   approves their own                       |                                |
           | approve                        |                                |
           +----------------+---------------+                                |
                            v                                                |
  [FINAL APPROVING DECISION -- SINGLE ATOMIC WRITE] <-------------------------+
   * Commits entry (`$approval` cleared)
   * Executes `on_approved`: posts `ledger_entry` + `employee_balance`
     (if ledger cannot move, approval fails!)
   * Fires `registered_effects` automation (`payroll_execution`) to raise law obligations
     (e.g. SG `SHARED_PARENTAL_LEAVE_EXHAUSTED` MSF ProFamily filing once balance hits 0)

  Note: HR-keyed leave/claims bypass approval and post immediately in their own write.
        Reject restores checkpoint; requester alone may withdraw.
        A reviewer who wants it changed requests changes, with a reason: the requester alone may then
        save, and that save starts the request again at its step with no signatures.
        An HR controller's closing of a run is held the same way for the `hr_manager` teams
        (`payrollRunStateVerdict` in `src/service/policy_grants/io.ts`); an HR manager closes directly.
```

### Who holds what

The seeded teams, their policies and apps are in [the architecture](0001-hrms-calculation-architecture.md#9-roles-and-approvals), and the policy each automation holds is in [its automations](0001-hrms-calculation-architecture.md#8-automations).

**Rate limits (`src/+workspace.ts`):** All member policies allow `act: '600/min'`, `read: '600/min'`, `agent: '100/h'`. All automation policies allow `act: '600/min'`, `read: '600/min'`.

### Reporting, Bank Files & Sheet Syncs

```text
  CLIENT-SIDE EXCELJS EXPORTS (src/data/model/payroll_run/service/exports/)
  -------------------------------------------------------------------------
  * Shared `xlsx_sheet.ts`: tab naming, header/totals styling, and browser `.xlsx` download
    (`downloadWorkbook`, also used by `src/app/work/roster_download.ts`). Rows come page by page
    through `restOf` (`src/service/reads/io.ts`).
  * Salary Listing (`salary_listing_export.ts` + `salary_listing_download.ts`): reads saved
    payslips only (NEVER recalculates). 1 sheet per selected run (ordered along subtotal chain,
    signed corrections merged into each catalogue column, employee vs employer separated, saved
    Gross / Tax Withheld / Net / Cost to Company totals) + `Line details` sheet preserving each
    line's own period/back_pay_period.
  * Overtime Report (`overtime_report_export.ts` + `overtime_report_download.ts`): for the selected
    runs. Pay is each saved payslip's `overtime_catalog` lines and is priced by nothing here. Hours
    are `attended()` (`attendance.ts`) over the run's attendance window, on the roster as approved
    today. 1 sheet per run (OT hours, a column per overtime item, total, time off banked) +
    `Daily details` + `Line details` (each line under its own period/back_pay_period).
  * Both run from the Payroll runs table (the selected runs) and from one run's own payslips.

  BANK FILE SYNCS (src/data/model/payroll_run/; any run: a file is its payslips as they stand)
  --------------------------------------------------------------------------------------------
  * `+ocbc_fast.sync.ts`  -> Fixed-width `.txt`:
      D | bank_code(8) | acct(20) | cents(15) | name(40) | emp#(20) | currency(3)
  * `+metro_bank.sync.ts` -> Fixed-width `.txt`:
      PAY | bank_code(4) | acct(18) | cents(12) | acct name, upper case(30) | emp#(12)

  SHEET SYNCS (`+<name>.sync.ts` beside each model, `with: 'file'`; in the toolbar of the model's table)
  ----------------------------------------------------------------------------------------------------
  model                          sync           one row is
  holiday                        sheet          a company's day, the company by name; lands
                                                unpublished, a day already held is left out
  leave_catalog_entry            sheet          a leave entry: a `days` list, or from/to with halves
  claim_catalog_entry            sheet          a claim
  adhoc_catalog_entry            sheet          an ad hoc entry
  loan_catalog_entry             loans          a loan with its repayment period
  loan_catalog_entry             repayments     a repayment, its loan by code or id
  workplace_case_catalog_entry   sheet          a case
  roster_entry                   plan           a person-day's shift, planned overtime, time off, consent
  roster_entry                   work_entries   a person-day's clock in and clock out
  * The page passes the context: the company (`entity_id`), and on the Work board the days shown and
    whether the reader is a team leader. The holiday sheet takes none.
  * `read` turns the file's rows into the model's: the stint an employee number names on the day, a
    code however it is typed, by the law in force that day (`src/service/workbook_rows/io.ts`; the roster's
    times and stored-day comparison in `roster_entry/service/roster_workbook.ts`).
  * A row that cannot be taken refuses the whole file, naming the row. A claim, ad hoc entry, loan,
    repayment or case an earlier row states, or the model already holds, is refused; a holiday
    already held is left out.
  * The rows are written in one act through the model's own write, as the person importing: its
    checks, the ledger posting and an approval hold apply as to a keyed record.
  * `plan` and `work_entries` each set only their own fields of a roster day, and only where they
    differ from the stored day. "Download workbook" on the Work board (`roster_download.ts`) writes
    the days shown as the two sheets.
```
