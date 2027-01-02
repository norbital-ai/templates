# Statutory coverage in the seed

What the public seed cannot say of itself: what a reader must know of each of its nine laws, what no row enforces, and how the law is verified. Each law’s rows, their values, dates and statutes are in Settings, and in `seed/public/jurisdiction/<CODE>/jurisdiction_change.json`. How the rows are used is in [the architecture](0001-hrms-calculation-architecture.md) and [the mechanisms, run through](0008-mechanisms-walkthrough.md).

What is known of a law but still lacks a date, a figure or a readable text is an open point: a proposed `statutory_finding` whose `missing` says what, in `seed/public/statutory_finding.json`, shown in Settings under Change log, which the weekly research looks for again.

Income tax goes by the month that pays: a correction or back pay is taxed with the pay of the month it is paid in (`assessed: PAID`). Japan’s goes by the month pay was due, which its year-end adjustment works out again, and Singapore withholds none from an employee.

## China (CN)

A consultant or payee has no contract of service: no contribution, overtime, annual leave or employment duty. Their pay bears `IIT_SERVICE_FEE`; a fee outside their monthly terms is entered as `NON_EMPLOYEE_FEE`. An intern is covered for work injury only, where a Shanghai company chose it, and taxed as on a wage with 20% off; a part-timer is covered for work injury only.

`IIT` deducts the special additional deductions of each month added up. Where some months of the year differed from the elections on record, `deductions_in_other_months` holds those months and their amount.

The contributions run to the statutory retirement date, or to a later date the two sides agreed in writing (`agreed_retirement_on`, at most 36 months later, 人社部发〔2024〕94号).

The maternity fund pays the allowance of `MATERNITY_LEAVE` and `MATERNITY_EXTENSION`. The employer pays the wage of a woman whom a treaty exempts from `MEDICAL`, and so from the fund (女职工劳动保护特别规定 第八条).

The home-leave rows count in blocks of months of service: 12 for `HOME_LEAVE_PARENTS` and `HOME_LEAVE_SPOUSE`, 24 for `HOME_LEAVE_PARENTS_BIENNIAL`, 48 for `HOME_LEAVE_PARENTS_MARRIED`. `HOME_LEAVE_PARENTS` and `HOME_LEAVE_PARENTS_BIENNIAL` are for staff whose marital status is `SINGLE`, the other two for `MARRIED` (国发〔1981〕36号 第三条).

An equity incentive is entered as `EQUITY_INCENTIVE` and taxed apart from wages by `IIT_EQUITY_INCENTIVE` until 31 December 2027, when the separate method ends.

Nobody records that a person is protected from dismissal: the rules read it from the `PREGNANCY`, `CHILD_BIRTH`, `ILLNESS` and `WORK_INJURY` events and from the exit’s ground.

## Indonesia (ID)

The 2027-01-01 change sets the 2027 minimum wage of 489 of the 509 regions.

Who is charged, by engagement:

- `EMPLOYEE`, `CONTRACTOR` and `PART_TIME`: every contribution, and `PPH21`.
- `INTERN` and `APPRENTICE`: `JKK` and `JKM` only, paid by the employer; `PPH21_BUKAN_PEGAWAI` on the whole of each payment.
- `CONSULTANT` and `PAYEE`: no contribution, overtime, leave or severance; `PPH21_BUKAN_PEGAWAI` on half of each payment.

A piece or task worker's contributions stand on the average of the last three months with pay, and their religious allowance and severance on the last twelve.

`ROSTER_PREGNANT_NIGHT` reads the `PREGNANCY` event on the employment, which HR records from 28 October 2026, against the planned shift, the planned overtime and the clocked hours of the day. `ROSTER_UNDER_13` warns on anyone under 13, and from 28 October 2026 on anyone under 15 (14 on a placement) and on a worker under 18 given more than three hours or work outside the day. `ROSTER_WEEKLY_OVERTIME` counts the planned overtime of a week against 18 hours.

A tax the employer bears is income of the employee from 2027-01-01 (PMK 168/2023 art.5(2)), worked out as tax on tax; the months of 2026 stand as they were reconciled. Someone who turned from consultant, intern or apprentice to employee within the year is taxed at its end without the months of fees.

A wage set by the day divides by 21 or 25 (PP 36/2021 art.17(1)); the day rate of a monthly wage is the law’s `YEAR`. A piece worker’s overtime stands on the average of the last twelve closed months, never under the regional minimum wage.

## Japan (JP)

A month that ends in maternity or childcare leave is free of health and pension premiums, the levy and the child contribution, and so is a month in which a childcare leave of 14 days or more begins and ends. A bonus is free with the month, except in a childcare leave of a month or less. The run reads this from the leave filed; `PREMIUM_EXEMPTION_CHARGED` asks for a refund where the leave runs past the month's end and the run could not see it.

A consultant or payee has no contract of service: no premium, overtime, annual leave or employment duty. Their pay bears `FEE_TAX`; a fee outside their monthly terms is entered as `NON_EMPLOYEE_FEE`.

A benefit in kind is entered as `BENEFIT_IN_KIND`: taxed, and never paid out. The overtime hour divides monthly pay by the company’s yearly prescribed hours where they are recorded, else by weekly hours × 52 ÷ 12.

## Malaysia (MY)

From 2027-01-01 `PCB` holds the tax bands of P.U.(A) 436/2026 and a personal relief of RM12,000.

`SKBBK` follows the wage month: wages of a month before 1 June 2026 are not charged, and wages of a month before the second (1 June 2028) or third phase (1 June 2031) keep the phase before, whatever day they are paid on.

A consultant or a payee has no contract of service: no scheme, tax deduction, overtime, leave, minimum wage or duty of employment reaches them. Contract staff on a fixed term, interns and apprentices are employees; an apprentice is outside the HRD levy.

An employee paid only by results is paid up to the month’s minimum wage by `MINIMUM_WAGE_TOP_UP`. A spouse who elects joint assessment is recorded in the family as having no income.

`PCB` taxes back pay and corrections as additional remuneration of the month that pays them (LHDN MTD specification, D(2)).

## Philippines (PH)

The seven changes from 2026-12-14 are regional wage orders: I-25 (2026-12-14), II-25 (2026-12-16), III-27 (2026-12-30), CAR-25 (2027-01-02) and XIII-21 (2027-01-04), each with its order for domestic workers, then the second steps of II-25 and XIII-21 (2027-05-01) and of I-25 (2027-05-20). From 2026-12-16 Region II is two work regions, `II` and `II-CITIES`.

A consultant or a payee has no contract of service: no SSS, PhilHealth, Pag-IBIG, compensation tax, overtime, leave or duty of employment reaches them. Their fees bear `EWT`, on the declaration recorded in `statutory.EWT.declaration`. Contract staff on a fixed term, interns and apprentices are employees.

A ten-day pay group pays a monthly salary in thirds, and PhilHealth's monthly premium follows it, or falls whole on the first run.

The difference between `THIRTEENTH_MONTH` and `ORDINARY_WAGES` isolates designated 13th-month pay. Other cash bonuses still enter `ADDITIONAL_WAGES` for withholding. The first paid November cycle opens the employer payment task, with December as a fallback. On the cycle ending 31 December, each affected run raises one review if designated payments fall short of one twelfth of annual basic pay including the maternity salary differential. Check qualifying equivalents against the salary listing before paying a difference. A leaver has a separate settlement task. Reconcile prior paid months manually if the two year-to-date checkpoints were introduced partway through a year.

Someone who turned from consultant to employee within the year is taxed at its end without the fees, and Form 2316 leaves those months out.

## Singapore (SG)

A consultant or a payee has no contract of service: no CPF, self-help group fund, SDL, overtime, leave or duty of employment reaches them. The fee of one recorded as not a tax resident bears the 15% of `WHT_NR_PROFESSIONAL`. Contract staff on a fixed term, interns and apprentices are employees.

The half-salary cap of EA s.32(1) counts CPF and self-help group contributions; it leaves out absence, advances, loans, overpaid salary, unearned benefits and co-operative dues.

From 2027-01-01 `MBMF` is the mosque part and `MBMF_MENDAKI` the Mendaki part of the contribution. Every child counts as a citizen until `citizen_children` says how many are.

## Thailand (TH)

From 2027-01-01 `WCF` holds the 2027 rates of the Ministry of Labour's Notification No. 2 of 11 September 2026, and `EWF` charges only a company that has recorded that the Employee Welfare Fund covers it: `EWF_COVERAGE` raises the task to record it for a company of ten or more employees that has not.

A consultant or other payee has no contract of service: no social security, Workmen's Compensation Fund, provident fund, Employee Welfare Fund, overtime, leave, severance or employment duty, and tax withheld as on pay (Revenue Code s.50(1) treats s.40(2) fees the same way). A contractor on a fixed term is an employee. `WCF` counts 20,000 baht of wages for each month someone is employed in the year, a part month by its days, unless the Social Security Office has assessed another ceiling. A Long-Term Resident highly-skilled professional recorded as such pays a flat 17% (Royal Decree No. 743).

Maternity leave, its Fund-paid part and child-care leave count calendar days, holidays and rest days included. Paternity leave closes three months after the birth.

For a section 75 cessation record the applicable `TEMPORARY_CESSATION` event and book `EMPLOYER_IDLE` only for the affected working days or half days at the minimum. These slots replace missing attendance. The event alone does not put anyone on leave. Outside that event the recorded slots pay in full. Verify the pre-stoppage wage, site, shift, any higher agreed pay and substitute holidays before running payroll.

Each paid on-cycle run checks the current year's published company holidays. From November the check also covers next year. A monthly or yearly filing raises one task per company and period, however many runs the period has. A shortfall against 13 distinct holidays or a missing 1 May raises one review per company and calendar year. Individual days, substitute dates, draft holidays and makeup workdays do not fill the company count.

Overtime on an `OFF` day is priced as on a rest day. Own health insurance is recorded apart from life insurance, and the two are held to 100,000 baht together.

## Taiwan (TW)

From 2027-01-01 paternity leave is 14 days and parental leave by the day 60; that leave no longer suspends any premium or pension contribution. Labour insurance, injury insurance and pension read the 2027 grade tables of the November 2026 orders; health insurance and employment insurance read their announced 2027 tables, whose orders are open points. Employment insurance has no upper age and leaves out only a worker recorded as having drawn an old-age benefit (`old_age_benefit_claimed`). Two effects on a closing run raise one task each, for the paternity leave and the by-day leave of children born before 2027.

`OCC_INJURY` charges the rate of the company's industry class plus the commuting rate. The class is `risk_class`, 1 to 55, a statutory parameter the law declares of a company; a recorded `occ_experience_rate_percent` is charged instead.

A consultant or payee has no contract of service: no contribution, overtime, annual leave or employment duty. Their pay bears `SERVICE_FEE_TAX` (10%, a non-resident 20%) and, from NT$20,000 a payment, `NHI_SERVICE_FEE`; a fee outside their monthly terms is entered as `NON_EMPLOYEE_FEE`.

Bereavement leave is opened by the event of the relative who died, 8, 6 or 3 days each. A company whose labour union or labour-management meeting agreed to longer overtime records `extended_overtime_from`: `ROSTER_AGREED_OVERTIME` then holds it to 54 hours a month and 138 in three months.

## Vietnam (VN)

Decree 424/2026/NĐ-CP sets the employer's rate for the occupational accident and disease fund at 0.3% from 2027-02-01 and 0.5% from 2028-01-01, so `SI` charges the employer 17.3%, then 17.5%. Law 52/2026/QH16 makes the public holidays 13 from 2027-03-01.

`SI`, `HI`, `UI` and `UNION_FEE` are not due for a month with 14 or more working days without pay, unless the month's insurance review keeps them. Dates wholly without pay count, whatever the leave, and so do working days before joining, after leaving or missed without leave; a half day does not. The first month of work is charged when sickness takes the 14 days: the employee pays `SI`, and from 2027-03-01 (Law 53/2026/QH16) so does the employer, with `UNION_FEE`.

A consultant or other payee has no labour contract: no insurance, union fee, overtime, leave, severance or employment duty, and 10% tax on each payment over the threshold. A contractor on a fixed term is an employee, charged and taxed as one.

Leave the social insurance fund pays is opened by its event and lasts what Law 41/2024 gives: maternity, paternity, miscarriage, contraception, prenatal visits and a sick child. A break the law protects and the person worked is paid as `PROTECTED_BREAK_WORKED`.

## Not enforced by the seed

These checks still need information or decisions outside the statutory calculations.

| Law | Not enforced                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CN  | Whether an office approved comprehensive or flexible hours is not recorded: HR checks it where a contract above eight daily or forty weekly hours warns                                                                                                                                                                                                                                                                                                                                                  |
| CN  | The maternity pay of a part-timer outside the fund is entered by hand. Annual leave lost to long sick leave is HR’s answer in the yearly review. The protection of someone with 15 years of service and under five to retirement (劳动合同法 第四十二条第五项) is not checked. From 2028 no row taxes an equity gain                                                                                                                                                                                     |
| ID  | Dana Cadangan Pesangon (UU 27/2026 art.253) awaits its implementing regulation. 20 of the 509 regions keep their 2026 minimum wage in 2027: it did not change, or no decree was found                                                                                                                                                                                                                                                                                                                    |
| JP  | HR checks the approved reasonable fare and qualifying parking fees; for transit alone a blank fare assumes the allowance equals the approved fare. Premiums are taken from the same month’s pay, not the next month’s. Employee registers and their retention, and settlement of flex-time hours, are not checked                                                                                                                                                                                        |
| MY  | Form EA takes the year’s benefits in kind, living accommodation and TP1 figures from the annual review, and shows a gratuity with fees and bonuses in B1(b). The Finance Act 2026 was not found gazetted on 2026-12-24; the RM12,000 relief of 2027 is seeded from LHDN’s 2027 MTD specification                                                                                                                                                                                                         |
| MY  | `MINIMUM_WAGE_TOP_UP` is not worked out for a company that pays the month in parts. HR applies the notice of EA s.12 to `NOTICE_IN_LIEU`: no record says what notice was given                                                                                                                                                                                                                                                                                                                           |
| MY  | The labour law is that of Peninsular Malaysia and Labuan; `LABOUR_ORDINANCE_TERRITORY` warns on a contract worked in Sabah or Sarawak, whose Labour Ordinances are not seeded                                                                                                                                                                                                                                                                                                                            |
| PH  | HR checks which cash bonuses count as equivalents when designated 13th-month pay is below the minimum. `SPECIAL_LEAVE_FOR_WOMEN_YEAR` reads the sixty days by calendar year, and `ROSTER_MINOR_HOURS` a child’s week from Monday to Sunday                                                                                                                                                                                                                                                               |
| SG  | One review per closed run checks EP and S Pass fixed monthly pay against the MOM new application tables by sector and age on pay date. HR confirms the pass expiry and the renewal table that applies                                                                                                                                                                                                                                                                                                    |
| SG  | The Government’s reimbursement of government-paid leave and the foreign worker levy are money of the company: a task asks for each. The recovery of work-injury costs from an insurer is not recorded. `REST_DAY_WORK` prices work the employer asked for (EA s.37(3)): no record says the employee asked (s.37(2))                                                                                                                                                                                      |
| SG  | Appendix 8A and 8B hold what HR enters in the annual review. The IR8A of 2026 shows the whole `MBMF` as the mosque fund. A family with a citizen child and another who is not is given the citizen’s days. Platform workers are outside this law                                                                                                                                                                                                                                                         |
| TH  | HR verifies the wage before a cessation of business and books `EMPLOYER_IDLE` for each affected person and day.                                                                                                                                                                                                                                                                                                                                                                                          |
| TW  | A company with the 54-hour agreement is still warned at 46 hours by the roster. Tax-free overtime past 138 hours is not worked out. Leave by the hour is entered in half days. What is taken back in a later tax year does not lower the year it corrects                                                                                                                                                                                                                                                |
| VN  | Sick leave and convalescence have no limit of days: the years of contribution are not recorded. A day the company’s rules make the weekly rest day must be marked `REST`, or its overtime is paid at 150%. Leave paid out after a raise in the exit month uses the new wage unless HR enters the old one. Months of long sickness or unpaid leave do not lower annual leave (Decree 145/2020 art.65), and the regional wage floor of a person’s earlier region (Decree 293/2025 art.5(5)) is not checked |
| All | Pay owed after an exit, such as a non-compete compensation, is entered on the last day of service: the next payroll of their pay group pays it                                                                                                                                                                                                                                                                                                                                                           |
| All | A change of law with no date or no figure yet is not seeded as a change; it is kept as an open point the research asks about again. One with a known future date is seeded, enacted or announced, and waits for its date                                                                                                                                                                                                                                                                                 |

## How it is verified

- **The code is checked and its pure services are proved.** `bunx fuselage check` validates declarations, migrations, SQL/policy `EXPLAIN` plans, and seed rows; `bunx fuselage verify` proves manifest laws and exhaustively model-checks the colocated `src/service/**/+verify.tla.ts` specs ([what each proves](0007-corrections-and-integrity.md#14-how-it-is-verified)). Neither says that a seeded rate or threshold is the law.
- **The seed is checked for form.** `bunx fuselage check` reads the nine public laws as they ship by the fields of their models. What a law must hold together (its shape, its subtotal chain, what its formulas read) is checked when a law is saved ([the architecture](0001-hrms-calculation-architecture.md#how-the-law-changes)). Neither asserts a figure.
- **Legal values are proved by reconciliation.** Private data is run through the seed and reconciled, payslip line by payslip line, to real payrolls. That data and its record are kept outside this repository.
- **Reconciled to real payrolls:** MY, ID, PH.
- **Not reconciled to a real payroll:** CN, JP, SG, TH, TW, VN. Their rows are encoded from the statutes each row cites.
- **Every row names its statute,** in its `references`, but for the Philippine effect `BIR_WITHHOLDING_AGENT_REGISTRATION`, which cites it in its formulas. A reader can check a value against the row's `references` in Settings, or in the seed file `seed/public/jurisdiction/<CODE>/jurisdiction_change.json`.
