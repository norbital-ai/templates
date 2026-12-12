# HRMS

![HRMS application](docs/screenshots/application.webp)

HRMS is a multi-country HR, attendance and payroll workspace for organizations running one or more companies across different countries and pay cycles. Nine Asia-Pacific countries come ready out of the box (China, Indonesia, Japan, Malaysia, Philippines, Singapore, Thailand, Taiwan and Vietnam), and any other jurisdiction can be configured in the same workspace.

[![Watch the HRMS demo](https://img.youtube.com/vi/pzpwlxwZYXo/maxresdefault.jpg)](https://www.youtube.com/watch?v=pzpwlxwZYXo)

## What it does

### Cross-jurisdiction support

Statutory contributions, tax rules, leave entitlements and company pay methods are kept as dated rules in **Settings** instead of separate spreadsheets per country. Every week, the workspace checks official government, tax and social-security sites for regulatory updates, brings back the official source and quote, and drafts the update for HR to review.

- Nothing changes payroll on its own: an HR team member confirms every drafted law update before it enters force.
- Rules are dated, so upcoming changes can be approved ahead of time without touching earlier pay periods.

### Daily operations in one place

Staff clock in at a shared facial recognition kiosk with liveness checks, and punches appear straight on the monthly work roster alongside working-hour and overtime warnings. Leave requests, receipt-backed expense claims, bonuses, staff loans, workplace cases and company-wide work events (such as severe weather or stoppages) live in the same workspace.

- Leave balances and annual claim caps update automatically from approved entries, preventing double-booking or manual balance drift.
- Every leave and claim request goes to the requester's own manager, the parent of their team, and affects balances or payroll only once approved.

### Automatic back-dated corrections

Once a payroll run is marked paid, its payslips stay locked forever. If a salary raise is back-dated or a wrong leave day is fixed after payday, HR simply corrects the original record in place. The next payroll cycle recalculates the earlier period line by line and carries the exact net difference onto the payslip automatically — no manual back entries or spreadsheets.

### Payroll runs, exports and compliance

Run on-cycle or off-cycle payroll for any legal entity and pay schedule, review itemised payslips and earlier-period adjustments before paying, and export salary listings, overtime reports and bank payment files (OCBC FAST and Metrobank). Statutory filings, work-permit checks and exit duties are tracked in **Obligations** with due dates and evidence attachments.

## The apps

| App                       | What it is for                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**             | Live inbox of approvals waiting on you, unpaid payroll runs, open compliance tasks and new statutory law findings.                                          |
| **Entities**              | Companies, bank details, pay groups, shifts, shift patterns, company pay methods and publishable holiday calendars.                                         |
| **People**                | Staff directory, headcount and turnover trends, contracts, documents, each person's leave, claims, ad hoc payments and loans, workplace cases and balances. |
| **Events**                | Payroll entries (leave, claims, ad hoc payments and loans) and workplace cases, both with Excel import, and company-wide work events.                       |
| **Payroll Runs**          | On-cycle and off-cycle payroll runs, itemised payslips, earlier-period differences, Excel reports from the list or an open run, and bank files.             |
| **Obligations**           | Statutory filing reminders, work-permit renewals, exit duties and compliance evidence in one register.                                                      |
| **Settings**              | Jurisdiction rules, statutory tables, calculation overview and change log with on-demand regulatory research.                                               |
| **Work**                  | Monthly roster per company with Excel import; team leaders plan their own, held for the production manager.                                                 |
| **Employee Self-Service** | Review personal details, update documents, enrol a face and confirm the annual profile review.                                                              |
| **Attendance Kiosk**      | Shared workplace facial recognition time clock with liveness checks, voice feedback and manual name lookup.                                                 |

## Who can do what

- **Employees** maintain only their linked profile. Annual reminders link straight to the profile.
- **Team leaders and production managers** work on rosters in their own non-confidential companies. Production managers review roster changes. The Work app excludes HR profiles, payroll and compliance tasks.
- **L1 managers** read across all companies, including confidential payroll and obligations. They cannot approve payments or edit company records.
- **HQ HR** operates across non-confidential companies. **Assigned HR** operates only in explicitly assigned companies. **HR managers** oversee all companies and review payroll payments. Controllers retain personal self-service if they work for another company. An earlier employment never gives a controller access to someone’s shared profile when a confidential employer is outside their scope.
- **Attendance kiosks** sign in on shared workplace devices to record clock-ins and clock-outs only, with no access to salaries, payslips or staff files.

## Good to know

- **HR approves every law change.** Weekly regulatory research drafts updates with official citations, and waits for HR to confirm them into force.
- **No self-approval.** Reviewers can never approve their own leave or claim requests.
- **A company can be confidential.** HR managers, administrators and explicitly assigned HR have access. L1 has read-only oversight.
- **It calculates payroll, not tax filings or bank transfers.** It prepares payslips, salary reports and bank payment files; your team handles official government submissions and bank disbursement.
- **Post-hire focus.** It covers onboarding, daily HR, attendance and payroll; recruiting and applicant tracking sit outside this workspace.

## For technical teams

- [Technical documentation](docs/README.md)
- [Architecture](docs/0001-hrms-calculation-architecture.md)
- [Statutory coverage](docs/0009-statutory-coverage.md)
- [Model specification](docs/0002-model-specification.md)

### Mechanism tests

The test kit uses test-owned roles and synthetic jurisdictions derived from `seed/test/jurisdiction/ZZ`.
The tests vary eligibility, dates, rounding, leave windows, caps and corrections. They run without public
seeds. A passing run validates payroll behavior under the supplied rules. Legal rates, citations and
published jurisdiction packages require separate subject-matter review. Replay generated ledger sequences
with `HR_SEED` and adjust the horizon with `HR_DAYS` where supported.

## Review a correction

A correction lists the paid periods reached by both the old and new dates. When the available payroll history is incomplete, check the listed dates against the payroll runs before continuing. A correction preserves the paid payslip. The next eligible payroll run carries the difference.
