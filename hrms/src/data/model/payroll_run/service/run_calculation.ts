import { Result } from 'effect';
import {
	attended,
	contractsPaid,
	stretchOf,
	workEventsIn
} from '../../roster_entry/service/attendance.js';
import { closedSpans, holidaysForDay } from '../../roster_entry/service/time_evidence.js';
import { calculatePayroll } from './engine.js';
import { sharesPay, type BackPayLine, type PayWages, type ProjectedDay } from './rates.js';
import { lookupOf } from '../../../../lib/contracts.js';
import { daysIn } from '../../../../lib/foundation.js';
import { breakdownOf, type PayslipBreakdown } from './payslip_breakdown.js';
import {
	eventsOf,
	latestWindow,
	leftIn,
	periodOn,
	viewOf,
	type Accounts,
	type Wanted
} from '../../employee_profile/employee_balance/service/core.js';
import { claimWanted } from '../../employee_profile/employee_balance/service/service.js';
import { employerOn } from '../../entity/service/company.js';
import { employmentOn, termsBy } from '../../employee_profile/service/person.js';
import type { PayWindow } from './pay_cycle.js';
import { InputMissing, isPayrollFailure, type PayrollFailure } from './refusals.js';
import {
	daysOf,
	readEmployer,
	readTerms,
	type Companies,
	type Cycle,
	type PayLaw,
	type People,
	type Stretch
} from './run_loader.js';
import { covers } from '../../../../lib/dated.js';

/** Where a person stands as a month begins: what the months before it add up to, and what they already priced. */
export interface Standing {
	readonly accounts: Accounts;
	/** The claims, ad hoc entries and leave slots an earlier month priced. */
	readonly taken: ReadonlySet<string>;
	/** The day their first month's attendance starts: no-pay leave from it on is taken once, by the month that can. */
	readonly since: string;
}

/** One person's records as a month reads them: their stints in its company and pay group, and every row of theirs. */
interface PersonRecords {
	readonly profile: People['employee_profile'][number];
	/** The first day they were ever employed, by any company. */
	readonly began: string;
	readonly stints: readonly Stretch[];
	readonly terms: People['contract_terms'];
	readonly parameters: People['statutory_parameters'];
	readonly dependants: People['dependant'];
	readonly leave: People['leave_catalog_entry'];
	readonly claims: People['claim_catalog_entry'];
	readonly adhoc: People['adhoc_catalog_entry'];
	readonly loans: People['loan_catalog_entry'];
	readonly repayments: People['loan_catalog_entry_repayment'];
	/** Their roster days from the month's attendance to the day it closes. */
	readonly roster: People['roster_entry'];
}
/** What one month is worked out on: the law in force, its company as it stands, and the people's own records. */
export interface MonthRecords {
	readonly law: PayLaw;
	readonly entity: Companies['data']['entity'][number] | undefined;
	readonly entity_change: Companies['data']['entity_change'];
	readonly pay_group: Companies['data']['pay_group'][number] | undefined;
	readonly work_event: Companies['data']['work_event'];
	readonly shift_definition: Companies['data']['shift_definition'];
	readonly shift_pattern: Companies['data']['shift_pattern'];
	/** The company's holidays from the first of the month the period opens in. */
	readonly holiday: Companies['data']['holiday'];
	readonly people: readonly PersonRecords[];
}

/** What one month is worked out on, beside the records. */
interface RunFrame {
	readonly attendance: PayWindow;
	readonly standing: ReadonlyMap<string, Standing>;
	/** An off-cycle run: the entries HR named for it. It pays nothing else of its own. */
	readonly pays?: ReadonlySet<string>;
	/** Back-pay lines this period owes each person from later-signed terms, with each item's own catalogue and subtotal. */
	readonly backPay?: ReadonlyMap<string, readonly BackPayLine[]>;
	/** The wages handed over in the month, for a scheme charged on them. */
	readonly wages?: ReadonlyMap<string, PayWages>;
	/** Agreed terms are read as they were signed by this day: the period's pay date when left out. */
	readonly termsAsOf?: string;
}

/** What a month prices for a person, under the stint that is paid: its lines, checkpoints and schemes. */
export interface Priced {
	readonly employee_id: string;
	readonly employment_id: string;
	readonly breakdown: PayslipBreakdown;
}

/** What a month priced of a person: the entries and leave slots, and what its claims used of a yearly limit. */
interface Took {
	readonly entries: readonly string[];
	readonly used: readonly Wanted[];
}

/**
 * One month's payslips, for everyone with a standing: pure calculation, one pass per person. It reads the records and
 * where each person stands, never who paid a row, when it was keyed or today's date, so a month comes out the same
 * whenever it is worked out.
 */
export const calculateRun = (
	records: MonthRecords,
	run: Cycle,
	frame: RunFrame
): Result.Result<
	{ readonly payslips: readonly Priced[]; readonly took: ReadonlyMap<string, Took> },
	PayrollFailure
> =>
	Result.gen(function* () {
		const { from, to } = run.salary_coverage;
		// a run prices only what falls in its period, the same dates `attaches` posts: nothing dated elsewhere pays or deducts
		const { from: start, to: end } = frame.attendance;
		const companyId = run.entity_id;
		const { law } = records;
		const { settings } = law;
		// when the law defers later-signed terms to the signing month, terms signed after `asOf` do not apply to earlier periods
		const paysBack = settings.conversions?.back_pay !== undefined;
		// agreed terms are those signed by the pay date; every other fact is the one in force on the date
		const asOf = frame.termsAsOf ?? run.pay_date;
		const people: PersonRecords[] = [];
		for (const person of records.people) {
			const stints: Stretch[] = [];
			for (const row of person.stints) {
				if (!(paysBack && row.terms.signed_on !== undefined && row.terms.signed_on > asOf)) {
					stints.push(row);
					continue;
				}
				const { terms: agreed } = employmentOn(
					termsBy(
						{
							stint: row,
							terms: person.terms.filter((one) => one.employment_id === row.id),
							parameters: person.parameters.filter((one) => one.employment_id === row.id),
							profile: person.profile,
							dependants: person.dependants
						},
						asOf
					),
					row.effective_range.from
				);
				const terms = yield* Result.mapError(
					readTerms(agreed),
					({ at, why }) =>
						new InputMissing({ message: `contract_terms of ${row.id}: ${at.join('.')} ${why}.` })
				);
				// what every contract states was not signed in time, whatever later change was: the period pays nothing of its
				// own, and the signing period owes it as back pay
				if (terms.normal_hours_per_day !== undefined) stints.push({ ...row, terms });
			}
			people.push({ ...person, stints });
		}
		const employment = people.flatMap((person) => person.stints);
		// the employer as this run sees it: the company as it stands on the salary period's last day, on the run's pay
		// group's schedule
		const employer = yield* Result.mapError(
			readEmployer({
				...employerOn(records.entity ?? {}, records.entity_change, to),
				...(records.pay_group === undefined
					? {}
					: { payment_schedule: records.pay_group.payment_schedule })
			}),
			({ at, why }) => new InputMissing({ message: `entity ${companyId}: ${at.join('.')} ${why}.` })
		);
		// one payslip a person, on the stretch of theirs `contractsPaid` chose
		const contracts = contractsPaid(
			employment.filter((row) => frame.standing.has(row.employee_id)),
			{ from, to },
			run.pay_group_id
		);
		const paidOn: ReadonlySet<unknown> = new Set(contracts);
		const took = new Map<string, Took>();
		if (contracts.length === 0) return { payslips: [], took };

		const { pays } = frame;
		const {
			until,
			ownerOf,
			workDays,
			rosterDayTypes,
			holidaysByDate,
			planOf,
			planned: plannedWork
		} = attended(
			{
				employment,
				roster_entry: people.flatMap((person) => person.roster),
				leave_catalog_entry: people.flatMap((person) => person.leave),
				holiday: records.holiday,
				shift_definition: records.shift_definition,
				shift_pattern: records.shift_pattern
			},
			contracts,
			{ attendance: { from: start, to: end }, closes: to, employer, zone: settings.timezone }
		);
		const shifts = new Map(records.shift_definition.map((row) => [row.id, row]));

		const companyPaidLeave = new Set(employer.pay_methods?.paid_leave ?? []);
		const isUnpaidLeaveCatalog = (code: string): boolean => {
			if (companyPaidLeave.has(code)) return false;
			const catalog = law.leave.get(code);
			return catalog !== undefined && sharesPay(catalog);
		};
		const isZeroPayLeaveCatalog = (code: string): boolean =>
			!companyPaidLeave.has(code) && law.leave.get(code)?.paid_share?.trim() === '0';

		/** What a person's contracts project over the salary and attendance periods. */
		// from the first of the month attendance starts in: a day missed there is counted against that whole month
		const projectionDays = daysIn(
			`${(start < from ? start : from).slice(0, 7)}-01`,
			end > to ? end : to
		);
		const projectedDays = (
			rows: readonly Stretch[],
			roster: ReadonlyMap<string, People['roster_entry'][number]>
		): readonly ProjectedDay[] => {
			const days: ProjectedDay[] = [];
			const ordered = rows.toSorted((left, right) =>
				left.effective_range.from.localeCompare(right.effective_range.from)
			);
			for (const date of projectionDays) {
				// a day outside the employment is still one of the period's: the share leaves it unpaid
				const row =
					rows.find((contract) => covers(contract.effective_range, date, date)) ??
					ordered.findLast((contract) => contract.effective_range.from <= date) ??
					ordered[0];
				if (row === undefined) continue;
				// a roster day changes the plan; a day with no roster entry follows the contract's pattern or ordinary week. One
				// rostered outside the employment is held under its stint
				const rostered = roster.get(`${stretchOf(row)}:${date}`) ?? roster.get(`${row.id}:${date}`);
				const rosteredShift =
					rostered?.shift_definition_id == null
						? undefined
						: shifts.get(rostered.shift_definition_id);
				if (rosteredShift !== undefined) {
					days.push({ date, work: rosteredShift.variant.day_type === 'WORK' });
					continue;
				}
				const work = plannedWork(row.terms, date);
				if (work === undefined) continue;
				days.push({ date, work });
			}
			return days;
		};

		const limited = new Map(
			law.rows.claim_catalog
				.filter((row) => row.lookup?.annual_limit != null)
				.map((row) => [row.code, { code: row.code, lookup: lookupOf(row) }])
		);
		// a claim row with no subtotal makes no payslip line: the company settled the bill itself, up to the limit
		const direct = new Set(
			law.rows.claim_catalog.filter((row) => row.subtotal === undefined).map((row) => row.code)
		);
		const coverageDays = pays !== undefined || run.kind === 'OFF_CYCLE' ? [] : daysIn(from, to);
		const attendanceDaysDefault = daysIn(start, end);
		const loans = people.flatMap((person) => person.loans);
		const paid: Priced[] = [];
		for (const person of people) {
			const employeeId = person.profile.id;
			const contract = person.stints.find((row) => paidOn.has(row));
			const standing = frame.standing.get(employeeId);
			if (contract === undefined || standing === undefined) continue;
			const employmentId = contract.id;
			const { accounts, taken, since } = standing;
			const contractsOfEmployee = person.stints;
			const own = new Set(contractsOfEmployee.map((row) => row.id));
			// only the person's own entries
			const mine = <Row extends { readonly employment_id: string }>(rows: readonly Row[]) =>
				rows.filter((row) => own.has(row.employment_id));
			const lastAttended = until.get(employeeId) ?? end;
			// an entry is the first month's that reaches its date: one dated before every month is paid by the first
			const due = (row: People['adhoc_catalog_entry'][number]): boolean =>
				pays?.has(row.id) !== false && row.incurred_on <= lastAttended && !taken.has(row.id);
			const adhoc = mine(person.adhoc).filter(due);
			if (pays !== undefined && adhoc.length === 0) continue;
			const roster = new Map<string, People['roster_entry'][number]>();
			const rosterDates = new Set<string>();
			const clockedDates = new Set<string>();
			const allRosterDayTypes: Record<string, string> = {};
			const checkFullUnpaid = coverageDays.length > 0;
			for (const row of mine(person.roster)) {
				const date = row.work_date;
				const owner = ownerOf(row);
				if (row.shift_definition_id != null) roster.set(`${owner}:${date}`, row);
				if (date >= start && date <= lastAttended) rosterDates.add(`${owner}:${date}`);
				if (checkFullUnpaid) {
					if (closedSpans(row.actual_worked_intervals).length > 0) clockedDates.add(date);
					allRosterDayTypes[date] = planOf(row).day_type;
				}
			}
			const projected = projectedDays(contractsOfEmployee, roster);
			/** The stretch of theirs in force on a day. */
			const stretchOn = (date: string) =>
				contractsOfEmployee.find((row) => covers(row.effective_range, date, date));
			/** The holidays a day is for them, by the day types of a stretch's roster. */
			const holidaysOn = (date: string, types: Readonly<Record<string, string>>) =>
				holidaysForDay(date, {
					holidays: records.holiday,
					holidays_by_date: holidaysByDate,
					roster_day_types: types,
					employee: employeeId
				});
			// an event for one person is theirs under every stint of theirs; one for no one is everyone's
			const workEvents = workEventsIn(
				records.work_event.filter((row) => row.employment_id == null || own.has(row.employment_id)),
				law.rows.work_event_catalog
			);
			const employeeLeaves = mine(person.leave);
			const leave = pays === undefined ? employeeLeaves : [];
			const leaveDates = new Set(
				employeeLeaves.flatMap((row) =>
					row.encashment === true
						? []
						: row.leave_catalog_entry_day.map((child) => child.incurred_on)
				)
			);
			// the supplied roster is the cycle's source of truth: a planned work day it leaves out, with no leave and no
			// published holiday, is an absence. An office worker has no roster and keeps the pattern's assumption.
			const absences =
				rosterDates.size === 0
					? []
					: (lastAttended === end ? attendanceDaysDefault : daysIn(start, lastAttended))
							.filter((date) => {
								const stretch = stretchOn(date);
								if (stretch === undefined) return false;
								if (rosterDates.has(`${stretchOf(stretch)}:${date}`)) return false;
								if (leaveDates.has(date)) return false;
								if (holidaysOn(date, rosterDayTypes.get(stretchOf(stretch)) ?? {}).length > 0)
									return false;
								return plannedWork(stretch.terms, date) === true;
							})
							.map((date) => ({
								date,
								day_type: 'ABS',
								scheduled_hours: 0,
								holiday_kind: '',
								worked: false,
								worked_hours: 0,
								overtime_hours: 0,
								time_off_hours: 0,
								intervals: [],
								overtime_intervals: []
							}));
			// a claim on a row with a yearly limit pays what the claims dated before it left: on one day, by their ids
			const used: Wanted[] = [];
			const claims =
				pays !== undefined
					? []
					: mine(person.claims)
							.filter(due)
							.toSorted(
								(a, b) => a.incurred_on.localeCompare(b.incurred_on) || a.id.localeCompare(b.id)
							)
							.map((row) => {
								const catalog = limited.get(row.catalog_code);
								if (catalog === undefined) return row;
								const claimed = claimWanted(row, catalog, {
									scope: settings.code,
									started: contract.service_started_on,
									events: []
								});
								// the limit is the row's under this month's law, with what HR added to its window or took from it by hand
								const window = accounts.claim?.[claimed.code]?.[claimed.period];
								const left = used
									.filter((held) => held.code === claimed.code && held.period === claimed.period)
									.reduce(
										(rest, held) => rest - held.amount,
										leftIn({
											...window,
											limit: Number(catalog.lookup.annual_limit) + (window?.limit ?? 0)
										})
									);
								const amount = Math.max(0, Math.min(claimed.amount, left));
								used.push({ ...claimed, amount });
								return { ...row, quantity: amount };
							});
			// what later-signed terms add for earlier periods is this period's back pay, line by line on each item's own catalogue
			const backPayLines = pays === undefined ? (frame.backPay?.get(employeeId) ?? []) : [];
			// an instalment is priced by the month whose attendance holds its date, like every other entry
			const repayments =
				pays !== undefined
					? []
					: mine(person.repayments).filter(
							(row) => row.paid_on != null && row.paid_on >= start && row.paid_on <= lastAttended
						);
			// expressions read the employment, not the stretch: it ends only at an exit, on its stint's last day
			const read = ({ exit: _exit, ...version }: Stretch) => ({
				...version,
				effective_range: {
					...version.effective_range,
					to:
						contractsOfEmployee.find(
							(row) => row.id === version.id && row.exit && row.effective_range.from <= to
						)?.effective_range.to ?? null
				}
			});
			// the exits whose last day this salary period holds, oldest first: someone may leave, come back and leave again
			const exits =
				pays !== undefined
					? []
					: contractsOfEmployee
							.filter(
								({ exit, pay_group_id, effective_range: { to: last } }) =>
									exit &&
									pay_group_id === run.pay_group_id &&
									last !== null &&
									last >= from &&
									last <= to
							)
							.toSorted((a, b) => a.effective_range.from.localeCompare(b.effective_range.from));
			const settles = exits.includes(contract);
			const lastDay = contract.effective_range.to ?? '';
			// Every scheduled non-holiday working day in this period's salary coverage is 100% unpaid (zero worked or paid-leave
			// days): basic pay for the period is zero, post-cutoff unpaid leave slots are taken here so the next run never double-deducts
			// them, and on non-exit runs prior-window unpaid slots stay open for the next working month to deduct at PAID_BASIC.
			const zeroPaySlots = new Map<string, Set<string>>();
			if (checkFullUnpaid) {
				for (const row of leave) {
					if (row.encashment === true || !isZeroPayLeaveCatalog(row.catalog_code)) continue;
					for (const child of row.leave_catalog_entry_day) {
						if (taken.has(child.id)) continue;
						const parts = zeroPaySlots.get(child.incurred_on) ?? new Set<string>();
						parts.add(child.part);
						zeroPaySlots.set(child.incurred_on, parts);
					}
				}
			}
			// a day is priced under the terms of the stretch it was worked on
			const personWorkDays = [
				...contractsOfEmployee.flatMap((row) =>
					daysOf(workDays.get(stretchOf(row)) ?? []).map((day) => ({ ...day, terms: row.terms }))
				),
				...absences
			];
			const absentDates = new Set(
				personWorkDays.filter((day) => day.day_type === 'ABS').map((day) => day.date)
			);
			const projectedByDate = new Map(projected.map((day) => [day.date, day.work]));
			/** The holidays a day of the salary period keeps, under the stretch in force on it. */
			const holidaysKept = (active: Stretch, date: string) =>
				holidaysOn(date, {
					...allRosterDayTypes,
					...(rosterDayTypes.get(stretchOf(active)) ?? {})
				}).filter((h) => h.kind !== 'MAKEUP_WORKDAY');
			const scheduledNonHolidayWorkDays = coverageDays.filter((date) => {
				const active = stretchOn(date);
				if (active === undefined) return false;
				const work = projectedByDate.get(date) ?? plannedWork(active.terms, date);
				return work === true && holidaysKept(active, date).length === 0;
			});
			const fullPeriodUnpaid =
				scheduledNonHolidayWorkDays.length > 0 &&
				scheduledNonHolidayWorkDays.every((date) => {
					if (clockedDates.has(date)) return false;
					const parts = zeroPaySlots.get(date);
					return (parts?.has('AM') === true && parts.has('PM') === true) || absentDates.has(date);
				});
			// Where statute preserves paid gazetted public holidays on employer-approved unpaid leave (e.g. MY EA s.60D(1)–(2)),
			// count each unique holiday (deduplicating replacement pairs) unless an adjacent scheduled workday was an unauthorized
			// absence (ABS) or the employee had no approved unpaid leave at all (pure AWOL).
			const preservesHolidayOnApprovedNpl =
				settings.conversions?.paid_holidays_on_approved_unpaid_leave === true;
			const paidHolidaysInFullUnpaid = (() => {
				if (!fullPeriodUnpaid || !preservesHolidayOnApprovedNpl || zeroPaySlots.size === 0)
					return 0;
				const observed: { readonly date: string; readonly replaces?: string }[] = [];
				for (const date of coverageDays) {
					const active = stretchOn(date);
					if (active === undefined) continue;
					const dayHolidays = holidaysKept(active, date);
					if (dayHolidays.length === 0) continue;
					const replaces = dayHolidays.find((h) => typeof h.replaces === 'string')?.replaces;
					observed.push({
						date,
						...(typeof replaces === 'string' ? { replaces } : {})
					});
				}
				const replacedDates = new Set(
					observed.flatMap((h) => (h.replaces !== undefined ? [h.replaces] : []))
				);
				const effectiveDates = [
					...new Set(observed.map((h) => h.date).filter((date) => !replacedDates.has(date)))
				];
				let count = 0;
				for (const hDate of effectiveDates) {
					const prev = scheduledNonHolidayWorkDays.filter((d) => d < hDate).at(-1);
					const next = scheduledNonHolidayWorkDays.find((d) => d > hDate);
					if (
						(prev !== undefined && absentDates.has(prev)) ||
						(next !== undefined && absentDates.has(next))
					)
						continue;
					count++;
				}
				return count;
			})();
			// the leave slots this month prices: those in its attendance window, plus no-pay leave through the salary period's
			// end, since a no-pay day counts in the month it was taken. A wholly unpaid month leaves the slots before it to the
			// next month with pay to take them from, which picks them up.
			const slotsDue = (row: People['leave_catalog_entry'][number]) => {
				const slots = row.leave_catalog_entry_day;
				const unpaidCatalog = isUnpaidLeaveCatalog(row.catalog_code);
				const leaveStart =
					fullPeriodUnpaid && !settles && unpaidCatalog
						? from
						: !fullPeriodUnpaid && unpaidCatalog && since < start
							? since
							: start;
				const coverageEnd = settles && lastDay < to ? lastDay : to;
				const postCutoffUnpaid =
					unpaidCatalog && coverageEnd > lastAttended && (fullPeriodUnpaid || lastAttended >= from);
				const leaveEnd = postCutoffUnpaid ? coverageEnd : lastAttended;
				// a cash-out's dates are placeholders: it is due as a whole, once its first one is reached
				const cashedOn = slots.map((child) => child.incurred_on).toSorted()[0] ?? to;
				return slots.filter(
					(child) =>
						!taken.has(child.id) &&
						(row.encashment === true
							? cashedOn <= lastAttended
							: child.incurred_on >= leaveStart && child.incurred_on <= leaveEnd)
				);
			};
			const dueSlots = leave.map((row) => ({ row, slots: slotsDue(row) }));
			const leaveDue = dueSlots.flatMap(({ row, slots }) =>
				slots.length === 0
					? []
					: [
							{
								...row,
								days: slots.map((child) => ({ date: child.incurred_on, part: child.part }))
							}
						]
			);
			/** The window of a row the first day of a stint's employment falls in. */
			const opensIn = (row: PayLaw['rows']['leave_catalog'][number], stint: Stretch) =>
				periodOn(
					lookupOf(row),
					{
						scope: settings.code,
						started: stint.service_started_on,
						events: eventsOf(stint)
					},
					stint.employment_started_on
				);
			// Each exit settles its leave on the payslip that covers its last day, from its own window as that period saw it:
			// what is left of a row with a payout is paid out unless HR declined it or the exit is a dismissal for
			// misconduct, and what was taken beyond what the last day earned is taken back at the same rate. Nothing is
			// keyed: correct the contract or the leave, and the next run carries the difference.
			const settled = exits.flatMap((stint) => {
				const { ending, terms } = stint;
				const last = stint.effective_range.to ?? '';
				const paysOut = !(
					ending?.kind === 'exit' &&
					(ending.encash_leave === false || ending.ground === 'MISCONDUCT_DISMISSAL')
				);
				const hoursADay = terms.normal_hours_per_day ?? 0;
				const back = contractsOfEmployee.filter(
					({ effective_range: { from: began } }) => began > last && began <= to
				);
				return law.rows.leave_catalog.flatMap((row) => {
					if (row.payout === undefined || row.payout.trim() === '') return [];
					const { code } = row;
					// someone employed before: the window this employment's first day falls in and those opened since, never one of
					// the employment before it
					const { employment_started_on: started } = stint;
					const first = opensIn(row, stint);
					const own = Object.fromEntries(
						Object.entries(accounts.leave?.[code] ?? {}).filter(
							([period]) =>
								started === person.began || period === first || period.slice(-10) >= started
						)
					);
					// under this run's law: a person who moved country holds the same code under another
					const window = latestWindow(
						{ leave: { [code]: own } },
						'leave',
						code,
						settings.code,
						last
					);
					if (window === undefined) return [];
					// a window they went on counting in once back holds one figure for both stints: the days stay theirs
					if (back.some((later) => opensIn(row, later) === window.period)) return [];
					// a row that counts in hours settles them as days of the contract's normal day
					const hourly = row.lookup?.unit === 'HOUR' && hoursADay > 0;
					const days = Math.round((window.left / (hourly ? hoursADay : 1)) * 2) / 2;
					if (!Number.isFinite(days) || days === 0) return [];
					if (days > 0 && !paysOut) return [];
					return [
						{
							entry: {
								id: `cash_out:${stint.id}:${code}`,
								entity_id: companyId,
								employment_id: stint.id,
								catalog_code: code,
								encashment: true,
								incurred_on: last,
								quantity: Math.abs(days),
								unit: 'DAY',
								...(days < 0 ? { take_back: true as const } : {})
							},
							posts: {
								code,
								period: window.period,
								amount: hourly ? days * hoursADay : days,
								unit: hourly ? ('HOUR' as const) : ('DAY' as const),
								on: last
							}
						}
					];
				});
			});
			// what a formula or the law refuses is HR's to read; anything else thrown is a fault of ours, and is not caught
			const result = yield* Result.try({
				try: () =>
					calculatePayroll({
						run,
						law,
						employee: person.profile,
						employment: read(contract),
						employer,
						...(frame.wages?.has(employeeId) === true
							? { wages: frame.wages.get(employeeId) }
							: {}),
						back_pay: backPayLines,
						...(fullPeriodUnpaid ? { full_period_unpaid: true } : {}),
						...(paidHolidaysInFullUnpaid > 0
							? { full_period_unpaid_paid_holidays: paidHolidaysInFullUnpaid }
							: {}),
						balance: {
							account: viewOf(
								accounts,
								law.totalsScope(companyId),
								settings.tax_year_start_month,
								run.pay_date
							),
							// the days each leave row's windows have used, for a `paid_share` that reads them
							leave: accounts.leave ?? {}
						},
						entries: {
							leave_catalog_entry: [...leaveDue, ...settled.map((item) => item.entry)],
							claim_catalog_entry: claims,
							adhoc_catalog_entry: adhoc,
							// a loan belongs to the employee, not one contract: a repayment may outlive the contract it opened on
							loan_catalog_entry: loans,
							loan_catalog_entry_repayment: repayments
						},
						work: {
							days: personWorkDays
						},
						work_events: workEvents,
						projected_days: projected,
						employed: contractsOfEmployee.map((row) => ({
							from: row.effective_range.from,
							to: row.effective_range.to,
							terms: row.terms,
							employment: read(row)
						}))
					}),
				catch: (cause) => {
					if (isPayrollFailure(cause)) return cause;
					throw cause;
				}
			});
			const cashed = settled
				.filter((item) => result.lines.some((line) => line.source_id.id === item.entry.id))
				.map((item) => item.posts);
			const priced = new Set(result.lines.map((line) => line.source_id.id));
			const entries = [
				...[...claims, ...adhoc, ...repayments].filter((row) => priced.has(row.id)),
				...claims.filter((row) => direct.has(row.catalog_code) && Number(row.quantity) > 0),
				...dueSlots.flatMap(({ row, slots }) =>
					slots.length > 0 &&
					(row.encashment === true
						? priced.has(row.id)
						: row.leave_catalog_entry_day.every(
								(child) => taken.has(child.id) || slots.includes(child)
							))
						? [row]
						: []
				)
			].map((row) => row.id);
			paid.push({
				employee_id: employeeId,
				employment_id: employmentId,
				breakdown: {
					...breakdownOf(result),
					// only what the payslip priced posts: a row whose payout did not apply leaves the balance as it is
					...(cashed.length === 0 ? {} : { cash_out: cashed }),
					entries
				}
			});
			took.set(employeeId, {
				entries: [...claims, ...adhoc, ...dueSlots.flatMap(({ slots }) => slots)].map(
					(row) => row.id
				),
				used
			});
		}
		return { payslips: paid, took };
	});
