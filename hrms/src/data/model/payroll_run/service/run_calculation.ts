import { Result } from 'effect';
import {
	attended,
	contractsPaid,
	stintOf,
	stretchOf,
	workEventsIn
} from '../../roster_entry/service/attendance.js';
import {
	closedSpans,
	holidaysForDay,
	patternShiftId
} from '../../roster_entry/service/time_evidence.js';
import { calculatePayroll } from './engine.js';
import { sharesPay, type BackPayLine, type PayWages, type ProjectedDay } from './rates.js';
import { addDays, daysIn } from '../../../../service/foundation/+service.js';
import { breakdownOf, type PayslipBreakdown } from './payslip_breakdown.js';
import {
	leftIn,
	viewOf,
	type Accounts,
	type Wanted
} from '../../employee_profile/employee_balance/service/core.js';
import {
	claimWanted,
	heldOn,
	usedBefore,
	type Kept
} from '../../employee_profile/employee_balance/service/posting_plans.js';
import { employerOn } from '../../entity/service/company.js';
import { employmentOn, paysLeaveOut, termsBy } from '../../employee_profile/service/person.js';
import type { PayWindow } from './pay_cycle.js';
import { InputMissing, orFailure, type PayrollFailure } from './refusals.js';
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
import { covers } from '../../../../service/dated/+service.js';

/** Where a person stands as a month begins: what the months before it add up to, and what they already priced. */
export interface Standing {
	readonly accounts: Accounts;
	/** The totals by the month each was handed over in, where a law assesses a scheme in the month paid. */
	readonly handed?: Accounts | undefined;
	/** Their leave: what the law gives them on a day, and what was taken or moved, with what the months before gave or settled. */
	readonly kept: Kept;
	/** The claims, ad hoc entries and leave slots an earlier month priced. */
	readonly taken: ReadonlySet<string>;
	/** The day their first month's attendance starts: no-pay leave from it on is taken once, by the month that can. */
	readonly since: string;
	/** The last day of each stint an earlier month attended: a later one goes on from there, whichever pay group had it. */
	readonly attended: ReadonlyMap<string, string>;
}

/** One person's records as a month reads them: their stints in its company and pay group, and every row of theirs. */
interface PersonRecords {
	readonly profile: People['employee_profile'][number];
	readonly stints: readonly Stretch[];
	readonly terms: People['contract_terms'];
	readonly parameters: People['statutory_parameters'];
	readonly dependants: People['dependant'];
	readonly leave: People['leave_catalog_entry'];
	readonly claims: People['claim_catalog_entry'];
	readonly adhoc: People['adhoc_catalog_entry'];
	readonly loans: People['loan_catalog_entry'];
	readonly repayments: People['loan_catalog_entry_repayment'];
	/** Their roster days from the first this month can reach to the day it closes. */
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
	/** What was handed over in the month, for a scheme charged on it. */
	readonly wages?: ReadonlyMap<string, PayWages>;
	/** The day by which a stint's agreed terms were signed to count. */
	readonly signedBy: (stint: string) => string;
	/** The company's day it is worked out on: a day not over by then is read as planned. */
	readonly today: string;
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
	/** The last day it attended of each stint it answers for: none off cycle. */
	readonly attended: ReadonlyMap<string, string>;
}

/**
 * The employer as a month sees it: the company as it stands on the salary period's last day, on the schedule of the pay
 * group it pays.
 */
const employerIn = ({ entity, entity_change, pay_group }: MonthRecords, run: Cycle) =>
	Result.mapError(
		readEmployer({
			...employerOn(entity ?? {}, entity_change, run.salary_coverage.to),
			...(pay_group === undefined ? {} : { payment_schedule: pay_group.payment_schedule })
		}),
		({ at, why }) =>
			new InputMissing({ message: `entity ${run.entity_id}: ${at.join('.')} ${why}.` })
	);

/** A formula reads the employment, not the stretch: it ends only at an exit, on its stint's last day. */
const employmentIn =
	(stints: readonly Stretch[]) =>
	({ exit: _exit, ...version }: Stretch) => ({
		...version,
		effective_range: {
			...version.effective_range,
			to: stints.find((row) => row.id === version.id && row.exit)?.effective_range.to ?? null
		}
	});

/**
 * What the schemes assessed in the month paid take of people a month pays nothing of its own, on what it handed over to
 * them for other months: someone who has left, or whom an off-cycle run only puts right. They stand on the last terms
 * they had by then.
 */
export const chargeHandedOver = (
	records: MonthRecords,
	run: Cycle,
	{
		standing,
		wages
	}: {
		readonly standing: ReadonlyMap<string, Standing>;
		readonly wages: ReadonlyMap<string, PayWages>;
	}
): Result.Result<readonly Priced[], PayrollFailure> =>
	Result.gen(function* () {
		const { law } = records;
		const { to } = run.salary_coverage;
		const employer = yield* employerIn(records, run);
		const schemes = law.schemes.filter((row) => row.assessed === 'PAID');
		const charged: Priced[] = [];
		for (const { profile, stints } of records.people) {
			const contract = stints
				.filter((row) => row.effective_range.from <= to)
				.toSorted((a, b) => a.effective_range.from.localeCompare(b.effective_range.from))
				.at(-1);
			const held = standing.get(profile.id);
			if (contract === undefined || held === undefined) continue;
			const result = yield* orFailure(() =>
				calculatePayroll({
					run: { ...run, kind: 'OFF_CYCLE' },
					law: { ...law, schemes },
					employee: profile,
					employment: employmentIn(stints)(contract),
					employer,
					wages: wages.get(profile.id),
					back_pay: [],
					balance: { ...totalsOf(held, law, run), used: () => 0 },
					entries: {
						leave_catalog_entry: [],
						claim_catalog_entry: [],
						adhoc_catalog_entry: [],
						loan_catalog_entry: [],
						loan_catalog_entry_repayment: []
					},
					work: { days: [] },
					work_events: []
				})
			);
			charged.push({
				employee_id: profile.id,
				employment_id: contract.id,
				breakdown: breakdownOf(result)
			});
		}
		return charged;
	});

/** The totals a formula reads, by the month pay was earned in and, where a law asks, by the month it was handed over in. */
const totalsOf = ({ accounts, handed }: Standing, law: PayLaw, run: Cycle) => {
	const view = (held: Accounts) =>
		viewOf(held, law.totalsScope(run.entity_id), law.settings.tax_year_start_month, run.pay_date);
	return { account: view(accounts), ...(handed === undefined ? {} : { handed: view(handed) }) };
};

/**
 * One month's payslips, for everyone with a standing: pure calculation, one pass per person. It reads the records and
 * where each person stands, never who paid a row or when it was keyed, so a month whose days are over comes out the same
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
		const { from: opens, to: end } = frame.attendance;
		const companyId = run.entity_id;
		const { law } = records;
		const { settings } = law;
		// when the law defers later-signed terms to the signing month, terms not signed in time do not apply to earlier periods
		const paysBack = settings.conversions?.back_pay !== undefined;
		const people: PersonRecords[] = [];
		for (const person of records.people) {
			const stints: Stretch[] = [];
			for (const row of person.stints) {
				const asOf = frame.signedBy(row.id);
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
		const employer = yield* employerIn(records, run);
		// one payslip a person, on the stretch of theirs `contractsPaid` chose
		const contracts = contractsPaid(
			employment.filter((row) => frame.standing.has(row.employee_id)),
			{ from, to },
			run.pay_group_id
		);
		const paidOn: ReadonlySet<unknown> = new Set(contracts);
		const took = new Map<string, Took>();
		if (contracts.length === 0) return { payslips: [], took };
		const { entity, pay_group } = records;
		// a month reads no fact before the day it is true as of
		const paidPeople = new Set(contracts.map((row) => row.employee_id));
		const early = [
			...(entity === undefined ? [] : [{ what: `entity ${entity.id}`, row: entity }]),
			...(pay_group === undefined ? [] : [{ what: `pay_group ${pay_group.id}`, row: pay_group }]),
			{ what: `jurisdiction ${settings.code}`, row: settings },
			...people.flatMap(({ profile }) =>
				paidPeople.has(profile.id) ? [{ what: `employee_profile ${profile.id}`, row: profile }] : []
			)
		].find(({ row }) => row.true_as_of > to);
		if (early !== undefined)
			return yield* Result.fail(
				new InputMissing({
					message: `${early.what} is true as of ${early.row.true_as_of}: ${run.period} is before it. Set an earlier day.`
				})
			);

		const { pays } = frame;
		const before = new Map([...frame.standing.values()].flatMap((held) => [...held.attended]));
		/** The first day this month attends of a stint: a day is attended once, by the first month that reaches it. */
		const startOf = (stint: string) => {
			const last = before.get(stint);
			return last === undefined ? opens : addDays(last, 1);
		};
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
			{
				from: startOf,
				to: end,
				closes: to,
				employer,
				zone: entity?.time_zone ?? '',
				today: frame.today
			}
		);
		const shifts = new Map(records.shift_definition.map((row) => [row.id, row]));
		const patterns = new Map(records.shift_pattern.map((row) => [row.id, row]));
		/** The shifts and patterns read on a day they do not hold. */
		const unheld: string[] = [];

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
			`${(opens < from ? opens : from).slice(0, 7)}-01`,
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
				if (covers(row.effective_range, date, date)) {
					const pattern =
						rosteredShift === undefined
							? patterns.get(row.terms.shift_pattern_id ?? '')
							: undefined;
					const given =
						pattern === undefined ? rosteredShift : shifts.get(patternShiftId(pattern, date) ?? '');
					for (const used of [pattern, given])
						if (used !== undefined && !covers(used.effective_range, date, date))
							unheld.push(`${used.code} is worked on ${date}, a day it does not hold.`);
				}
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
				.map((row) => [row.code, { code: row.code, lookup: row.lookup ?? {} }])
		);
		// a claim row with no subtotal makes no payslip line: the company settled the bill itself, up to the limit
		const direct = new Set(
			law.rows.claim_catalog.filter((row) => row.subtotal === undefined).map((row) => row.code)
		);
		const coverageDays = pays !== undefined || run.kind === 'OFF_CYCLE' ? [] : daysIn(from, to);
		const loans = people.flatMap((person) => person.loans);
		const paid: Priced[] = [];
		for (const person of people) {
			const employeeId = person.profile.id;
			const contract = person.stints.find((row) => paidOn.has(row));
			const standing = frame.standing.get(employeeId);
			if (contract === undefined || standing === undefined) continue;
			const employmentId = contract.id;
			const { accounts, kept, taken, since } = standing;
			const contractsOfEmployee = person.stints;
			const own = new Set(contractsOfEmployee.map((row) => row.id));
			const start = [...own].map(startOf).toSorted()[0] ?? opens;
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
				if (date >= startOf(stintOf(owner)) && date <= lastAttended)
					rosterDates.add(`${owner}:${date}`);
				if (checkFullUnpaid) {
					if (closedSpans(row.actual_worked_intervals).length > 0) clockedDates.add(date);
					allRosterDayTypes[date] = planOf(row).day_type;
				}
			}
			const projected = projectedDays(contractsOfEmployee, roster);
			if (unheld[0] !== undefined)
				return yield* Result.fail(new InputMissing({ message: unheld[0] }));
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
					: daysIn(start, lastAttended)
							.filter((date) => {
								const stretch = stretchOn(date);
								if (stretch === undefined || date < startOf(stretch.id)) return false;
								if (date >= frame.today) return false;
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
							(row) =>
								row.paid_on != null &&
								row.paid_on >= startOf(row.employment_id) &&
								row.paid_on <= lastAttended
						);
			const read = employmentIn(contractsOfEmployee);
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
				const attendsFrom = startOf(row.employment_id);
				const leaveStart =
					fullPeriodUnpaid && !settles && unpaidCatalog
						? from
						: !fullPeriodUnpaid && unpaidCatalog && since < attendsFrom
							? since
							: attendsFrom;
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
			// an event for one person is theirs under every stint of theirs; one for no one is everyone's. A month reads those
			// of the days it prices, late leave slots among them
			const days = [
				...daysIn(start < from ? start : from, lastAttended > to ? lastAttended : to),
				...leaveDue.flatMap((row) => row.days.map(({ date }) => date))
			];
			const workEvents = workEventsIn(
				records.work_event.filter(
					(row) =>
						(row.employment_id == null || own.has(row.employment_id)) &&
						days.some((date) => covers(row, date, date))
				),
				law.rows.work_event_catalog
			);
			// Each exit settles its leave on the payslip that covers its last day, as that day saw it: what is left of a row
			// with a payout is paid out unless HR declined it, whatever the ground of the exit, and what was taken
			// beyond what the last day earned is taken back at the same rate. Nothing is keyed: correct the contract or the
			// leave, and the next run carries the difference.
			const settled = yield* orFailure(() =>
				exits.flatMap((stint) => {
					const { terms } = stint;
					const last = stint.effective_range.to ?? '';
					const hoursADay = terms.normal_hours_per_day ?? 0;
					return law.rows.leave_catalog.flatMap(({ code, lookup, payout }) => {
						if (payout === undefined || payout.trim() === '') return [];
						// its newest window that holds any: one nothing was given or taken in yet leaves the one before standing
						let held = heldOn(kept, code, last);
						while (held !== undefined && Object.values(held.measures).every((days) => days === 0))
							held = held.before;
						if (held === undefined) return [];
						// a row that counts in hours settles them as days of the contract's normal day
						const hourly = lookup?.unit === 'HOUR' && hoursADay > 0;
						const days = Math.round((leftIn(held.measures) / (hourly ? hoursADay : 1)) * 2) / 2;
						if (!Number.isFinite(days) || days === 0) return [];
						if (days > 0 && !paysLeaveOut(stint)) return [];
						return [
							{
								entry: {
									id: `cash_out:${stint.id}:${code}`,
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
									period: held.period,
									amount: hourly ? days * hoursADay : days,
									unit: hourly ? ('HOUR' as const) : ('DAY' as const),
									on: last
								}
							}
						];
					});
				})
			);
			const result = yield* orFailure(() =>
				calculatePayroll({
					run,
					law,
					employee: person.profile,
					employment: read(contract),
					employer,
					...(frame.wages?.has(employeeId) === true ? { wages: frame.wages.get(employeeId) } : {}),
					back_pay: backPayLines,
					...(fullPeriodUnpaid ? { full_period_unpaid: true } : {}),
					...(paidHolidaysInFullUnpaid > 0
						? { full_period_unpaid_paid_holidays: paidHolidaysInFullUnpaid }
						: {}),
					balance: {
						...totalsOf(standing, law, run),
						used: (code, slot) => usedBefore(kept, code, slot)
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
				})
			);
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
			const elsewhere = [...(pays === undefined ? own : [])].flatMap((id) => {
				const from = startOf(id);
				return from === opens ? [] : [[id, from] as const];
			});
			paid.push({
				employee_id: employeeId,
				employment_id: employmentId,
				breakdown: {
					...breakdownOf(result),
					// only what the payslip priced posts: a row whose payout did not apply leaves the balance as it is
					...(cashed.length === 0 ? {} : { cash_out: cashed }),
					...(elsewhere.length === 0 ? {} : { attended_from: Object.fromEntries(elsewhere) }),
					entries
				}
			});
			took.set(employeeId, {
				entries: [...claims, ...adhoc, ...dueSlots.flatMap(({ slots }) => slots)].map(
					(row) => row.id
				),
				used,
				attended: new Map(pays === undefined ? [...own].map((id) => [id, lastAttended]) : [])
			});
		}
		return { payslips: paid, took };
	});
