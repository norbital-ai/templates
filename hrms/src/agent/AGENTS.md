# HRMS source

For UI changes, plan the user’s task with `product-ux`, follow its `references/ui-standard.md` and verify the resulting phone and desktop flows with `workspace-eval`.

Norbius reads [`+agent.md`](./+agent.md). This file points coding agents at the source and its documents.

## The design is fixed

Read [section 0 of the architecture](../../docs/0001-hrms-calculation-architecture.md#0-the-design-is-fixed) before you touch anything here. It is the owner's design, and you wire around it.

"It doesn't fit" is not a finding. Express the requirement with the parts section 0 names. If it still has no home, ask the owner; do not change the design, add to it or ship an approximation. Brief every subagent with section 0.

## Documents

- [The documentation index](../../docs/README.md): one line per document.
- [self_service_design.md](./self_service_design.md): the employee self-service interface design.

## Surfaces

- Models: `src/data/model/` mirrors ownership. A child model sits inside its owner's folder; only the leaf folder names the model. Top-level folders: `employee_profile` (with `employment`, its `contract_terms` and `statutory_parameters`, `dependant` and `employee_balance`), `entity`, `entry` (the catalogue entry models), `jurisdiction` (with `jurisdiction_change`: a law is data in its rows, not models), `obligation`, `payroll_run`, `roster_entry`, `statutory_finding`, `statutory_source`, `work_event`.
- Apps: `hr_controller/{dashboard,entities,events,obligations,payroll,people,settings}`, `work` (the month roster board; `roster_download.ts` writes its workbook), `hr_employee`, `attendance` (kiosk shell: it recognises a face and asks `kiosk_punch`)
- Automations: `annual_particulars_notice`, `contract_renewal`, `invitation_profile`, `kiosk_punch`, `late_notice`, `leave_days`, `ledger`, `payroll_calculation`, `payroll_closed`, `payroll_day`, `registered_effects`, `statutory_filing`, `statutory_research`, `tax_figures`. `kiosk_punch` and `leave_days` are page calls (`mode: 'call'`)
- File syncs (`+<name>.sync.ts` beside the model): `ocbc_fast` and `metro_bank` on `payroll_run`; `sheet` on `holiday`, `leave_catalog_entry`, `claim_catalog_entry`, `adhoc_catalog_entry` and `workplace_case_catalog_entry`; `loans` and `repayments` on `loan_catalog_entry`; `plan` and `work_entries` on `roster_entry`
- Policies: `configuration_execution`, `employee`, `entity_hr_controller`, `hr_controller`, `hr_manager`, `invitation_profile_automation`, `kiosk`, `manager`, `payroll_execution`, `requester`, `supervisor`, `team_leader`
- Model services (co-located under each owning model's `service/` folder):
  - `src/data/model/payroll_run/service/` (payroll engine `engine.ts`/`rates.ts`, one month `run_calculation.ts`, every closed month and the draft `months.ts`, what pay is worked out from `inputs.ts`, their reads `run_loader.ts`, closing `closing.ts`, reopening `reopening.ts`, `refusals.ts`, `pay_cycle.ts`, `payslip_breakdown.ts`, and `exports/` for salary listing, overtime report, bank files, and shared `xlsx_sheet.ts`)
  - `src/data/model/employee_profile/employee_balance/service/` (the single ledger service: `core.ts`, `entitlement.ts`, `ledger_store.ts`, `posting_plans.ts`, `entry_postings.ts`, `guards.ts`, `entitlement_sync.ts`)
  - `src/data/model/jurisdiction/service/` (the law on a day `law.ts`, `configuration.ts`, `expressions.ts`, `registrations.ts`/`registration_context.ts`, `rule_reads.ts`)
  - `src/data/model/employee_profile/service/` (`person.ts` employment on a day; `dependants.ts` exit tasks and a cancelled exit's loans)
  - `src/data/model/entity/service/` (`company.ts` company on a day; `holiday_kind.ts`)
  - `src/data/model/roster_entry/service/` (`attendance.ts`, whose `attended` reads a day's hours for payroll and for the overtime report and whose `leaveOffDay` the leave check and the kiosk punch share, `time_evidence.ts`, `roster_warnings.ts`, and `roster_workbook.ts`, what the roster's two sheets share)
  - `src/data/model/entry/service/` (`entries.ts`, `deduction_cap.ts`) and `src/data/model/entry/loan_catalog_entry/service/` (`loan_schedule.ts`; `loan_owed.ts`, what a loan still owes; `loan_settlement.ts`, what a stint's last day does to its loans)
  - `src/data/model/obligation/service/` (tax forms: the year's figures by box `tax_return.ts`/`tax_people.ts`, each form `ir8a.ts`/`form_ea.ts`/`cp8d.ts`, Malaysia's identity and gross-pay figures `lhdn.ts`, the detailed report `tax_report.ts`, `tax_forms.ts`, the yearly package `annual.ts` (with `TaxFigures`, the year the `tax_figures` automation stores on a filing task)/`annual_documents.ts`/`annual_workbook.ts`; the authorities' blank files are in `assets/tax-forms/`)
  - `src/data/model/statutory_finding/service/` (`research.ts`)
- Pure zero-dep services & formal verification: `src/service/{contract_categories,contracts,dated,deduction_cap,face_enrollment,foundation,hr_access,law_fold,payroll_export,policy_grants,workbook_rows}/+service.ts` with colocated `+verify.tla.ts` (and `face_enrollment/+flow.verify.tla.ts`) specs verified by `fuselage verify`, plus thin shared `ctx` I/O companions (`src/service/{contracts,dated,policy_grants,reads,workbook_rows}/io.ts`)
- Client UI only: `src/lib/ui/**` (pages, runes stores, formatters, and shared UI shells, incl. `ui/events/event_page.svelte`, `ui/person/catalog_entry_shell.svelte` and `ui/person/scoped_person_field.svelte`)

## Gates

`fuselage check` proves discovery, schema history, SQL/policy EXPLAIN plans, rules and types. `fuselage verify` proves manifest laws and direct-import `src/service/**/+verify.tla.ts` specs. `fuselage build` writes `.norbital/` and the release artifact. Migrations under `migrations/` are generated: commit SQL, `snapshot.json` and `migrations.lock.json` together.
