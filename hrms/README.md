# HRMS

![HRMS application](docs/screenshots/application.webp)

HRMS is an HR, attendance and payroll workspace for organizations with one or more companies, in one or more countries. It comes with the payroll law of nine Asia-Pacific jurisdictions: China, Indonesia, Japan, Malaysia, the Philippines, Singapore, Taiwan, Thailand and Vietnam. You can set up others in the same workspace.

[![Watch the HRMS demo](https://img.youtube.com/vi/pzpwlxwZYXo/maxresdefault.jpg)](https://www.youtube.com/watch?v=pzpwlxwZYXo)

## What it does

### Cross-jurisdiction support

Statutory contributions, tax rules, leave entitlements and company pay methods are kept as dated rules in **Settings**. Every week, the workspace searches official government, tax and social-security sources for changes and drafts each one with its source and quote for HR to review.

- A drafted change affects pay only after someone in HR confirms it.
- Rules are dated, so a coming change can be approved ahead of time without touching earlier pay periods.

### Daily operations in one place

Staff clock in at a shared facial recognition kiosk with liveness checks, and punches appear straight on the monthly work roster alongside working-hour and overtime warnings. Leave requests, receipt-backed expense claims, bonuses, staff loans, workplace cases and company-wide work events (such as severe weather or stoppages) live in the same workspace.

- Leave balances and yearly claim limits update from the entries themselves.
- HR keys leave and claims. A team given the `requester` policy can also ask for its own; each request goes to the requester's manager and counts only once approved. No team has this policy at the start.

### Automatic back-dated corrections

Until a payroll run is closed it is a draft: it follows every change by itself and holds nobody up. Once it is closed, its payslips are locked. A run closed too early, before anyone was paid, can be reopened from the last one back. If a raise is back-dated or a wrong leave day is found after payday, HR corrects the original record. The next payroll run works the earlier month out again and puts the difference on the new payslip, line by line. When the day is in a closed month, HR is told so before saving.

### Payroll runs, exports and compliance

Run on-cycle or off-cycle payroll for any legal entity and pay schedule, review itemised payslips and earlier-period adjustments before paying, and export salary listings, overtime reports and bank payment files (OCBC FAST and Metrobank). Statutory filings, work-permit checks and exit duties are tracked in **Obligations** with due dates and evidence. The yearly tax return of each company is prepared there too, with a statement for each person.

## The apps

| App                       | What it is for                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dashboard**             | What waits for you: approvals, payroll runs to close, open tasks and proposed changes of law.                                                               |
| **Entities**              | Companies, bank details, pay groups, shifts, shift patterns, company pay methods and publishable holiday calendars.                                         |
| **People**                | Staff directory, headcount and turnover trends, contracts, documents, each person's leave, claims, ad hoc payments and loans, workplace cases and balances. |
| **Events**                | Payroll entries (leave, claims, ad hoc payments and loans) and workplace cases, both with Excel import, and company-wide work events.                       |
| **Payroll runs**          | On-cycle and off-cycle payroll runs, itemised payslips, earlier-period differences, Excel reports from the list or an open run, and bank files.             |
| **Obligations**           | Statutory filing reminders, work-permit renewals, exit duties and compliance evidence in one register.                                                      |
| **Settings**              | Jurisdiction rules, statutory tables, catalogues and change log with on-demand regulatory research.                                                         |
| **Work**                  | Monthly roster per company with Excel import; team leaders plan their own, held for the production manager.                                                 |
| **Employee Self-Service** | Review personal details, update documents, enrol a face, confirm the details each year and download tax statements.                                         |
| **Attendance Kiosk**      | Shared workplace facial recognition time clock with liveness checks, voice feedback and manual name lookup.                                                 |

## Who can do what

- **Employees** maintain only their linked profile. Annual reminders link straight to the profile.
- **Team leaders and production managers** work on rosters in their own non-confidential companies. Production managers review roster changes. The Work app excludes HR profiles, payroll and compliance tasks.
- **L1 managers** read across all companies, including confidential payroll and obligations. They cannot approve payments or edit company records.
- **HQ HR** operates across non-confidential companies. **Assigned HR** operates only in explicitly assigned companies. **HR managers** oversee all companies and review payroll payments. Controllers retain personal self-service if they work for another company. An earlier employment never gives a controller access to someone’s shared profile when a confidential employer is outside their scope.
- **Attendance kiosks** sign in on shared workplace devices to record clock-ins and clock-outs only, with no access to salaries, payslips or staff files.

## Good to know

- **No self-approval.** Reviewers can never approve their own leave or claim requests.
- **A company can be confidential.** HR managers, administrators and explicitly assigned HR have access. L1 has read-only oversight.
- **It prepares; you submit.** It produces payslips, reports, bank payment files and tax return packages. Your team files with the authorities and releases the payments.
- **Post-hire focus.** It covers onboarding, daily HR, attendance and payroll; recruiting and applicant tracking sit outside this workspace.

## For technical teams

- [Technical documentation](docs/README.md): set up, run and verify the template, and every other document.
- [Architecture](docs/0001-hrms-calculation-architecture.md): how the workspace is built, and the fixed design.
- [Statutory coverage](docs/0009-statutory-coverage.md): what to know of each country's law, and what it does not enforce.
