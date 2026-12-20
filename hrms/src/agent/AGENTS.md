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
- Apps: `hr_controller/{dashboard,entities,events,obligations,payroll,people,settings}`, `work` (the month roster board), `hr_employee`, `attendance` (kiosk shell)
- Automations: `annual_particulars_notice`, `contract_renewal`, `invitation_profile`, `late_notice`, `ledger`, `payroll_run_cleanup`, `registered_effects`, `statutory_filing`, `statutory_research`
- Policies: `configuration_execution`, `employee`, `entity_hr_controller`, `hr_controller`, `hr_manager`, `invitation_profile_automation`, `kiosk`, `manager`, `payroll_execution`, `requester`, `senior_management`, `supervisor`, `team_leader`
- Model services (co-located under each owning model's `service/` folder):
  - `src/data/model/payroll_run/service/` (payroll engine `engine.ts`/`rates.ts`, run orchestration `run_calculation.ts`/`run_loader.ts`, cross-period amendments `amended.ts`/`history_slice.ts`/`amendments.ts`, `pay_cycle.ts`, `payslip_breakdown.ts`, and `exports/` for salary listing, overtime report, bank files, and shared `xlsx_sheet.ts`)
  - `src/data/model/employee_profile/employee_balance/service/` (the single ledger service: `core.ts`, `entitlement.ts`, `ledger_store.ts`, `posting_plans.ts`, `entry_postings.ts`, `guards.ts`, `entitlement_sync.ts`, `service.ts`)
  - `src/data/model/jurisdiction/service/` (the law on a day `law.ts`, `configuration.ts`, `params/` with shared combinators in `shared.ts`, `expressions.ts`, `registrations.ts`/`registration_context.ts`, `rule_reads.ts`, `programs.ts`)
  - `src/data/model/employee_profile/service/` (`person.ts` employment on a day; `dependants.ts` exit tasks and loan handling)
  - `src/data/model/entity/service/` (`company.ts` company on a day; `holiday_kind.ts`; `holiday_workbook.ts`)
  - `src/data/model/roster_entry/service/` (`attendance.ts` incl. shared `buildWorkDays`, `time_evidence.ts`, `roster_warnings.ts`, `roster_workbook.ts`)
  - `src/data/model/entry/service/` (`entries.ts`, `entry_workbook.ts`) and `src/data/model/entry/loan_catalog_entry/service/` (`loan_schedule.ts`)
  - `src/data/model/obligation/service/` (tax forms: the year's figures by box `tax_return.ts`/`tax_people.ts`, each form `ir8a.ts`/`form_ea.ts`/`cp8d.ts`, Malaysia's identity and gross-pay figures `lhdn.ts`, the detailed report `tax_report.ts`, `tax_forms.ts`, the yearly package `annual.ts`/`annual_documents.ts`/`annual_workbook.ts`; the authorities' blank files are in `assets/tax-forms/`)
  - `src/data/model/statutory_finding/service/` (`research.ts`)
- Shared cross-cutting code: `src/lib/` (`foundation.ts`, `contracts.ts`, `reads.ts`, `dated.ts`, `dated_facts.ts`, `run_output.ts`, `workbook_rows.ts`, and `ui/` for pages, incl. shared `events/event_page.svelte`, `person/catalog_entry_shell.svelte`, `person/scoped_employment_field.svelte`, and `workbook/entry_import.svelte.ts`)

## Gates

`fuselage check` proves discovery, schema history, rules and types. `fuselage test` runs the workspace tests. `fuselage build` writes `.norbital/` and the release artifact. Migrations under `migrations/` are generated: commit SQL, `snapshot.json`, `migrations.lock.json` and `physical.json` together.
