import { BigDecimal, Result } from 'effect';
import {
	periodOf,
	measureOf,
	type Accounts,
	type Wanted
} from '../../employee_profile/employee_balance/service/core.js';
import {
	payslipLeave,
	payslipTotals
} from '../../employee_profile/employee_balance/service/service.js';
import { jsonObject, type JsonObject } from '../../../../lib/foundation.js';
import {
	attendanceOf,
	cycleOf,
	cyclesThrough,
	nextMonth,
	payDateOf,
	type PayWindow
} from './pay_cycle.js';
import {
	emptyPayslipBreakdown,
	isBaseAdjustmentLine,
	isNonWageAdditionLine,
	RECOVERY,
	type PayslipBreakdown
} from './payslip_breakdown.js';
import { round, type BackPayLine, type PayWages } from './rates.js';
import { InputMissing, type PayrollFailure } from './refusals.js';
import { calculateRun, type MonthRecords, type Priced, type Standing } from './run_calculation.js';
import {
	type CalculatedPayslip,
	type Companies,
	type Cycle,
	type PayLaw,
	type People,
	type Run,
	type Stretch
} from './run_loader.js';
import { covers } from '../../../../lib/dated.js';

/**
 * What a run pays. The records say what each month should pay; the closed payslips say what was paid for it. A run works
 * out every closed month again on the records as they stand now, and pays what each should be less what it was paid,
 * beside its own month. It does not matter what changed, when, or whether anyone noticed.
 *
 * A month is worked out by one calculation, whether it is closed, still open or the run's own, on where the months before
 * it leave the person. A month still open before the run's own counts towards that and pays nothing here: its own run
 * will.
 */

type Line = PayslipBreakdown['lines'][number];
type Paid = Record<string, number>;

interface Month {
	/** The cycle it is worked out for: its company, pay group, period, salary period and pay date. */
	readonly run: Cycle;
	readonly attendance: PayWindow;
	/** The last day it reaches: its attendance's or its salary period's. */
	readonly closes: string;
	/** Months follow one another by pay date, then by the end of their salary period. */
	readonly order: string;
	readonly stage: 'CLOSED' | 'OPEN' | 'OWN';
	readonly law: PayLaw;
}

/** After every month there is. */
const LAST = '~';

const monthOf = (
	run: Cycle,
	stage: Month['stage'],
	schedule: JsonObject,
	law: Companies['law']
): Result.Result<Month, PayrollFailure> => {
	const { salary_coverage: salary, pay_date } = run;
	const attendance = attendanceOf(schedule, salary);
	const read: Result.Result<PayLaw, PayrollFailure> =
		law(pay_date) ??
		Result.fail(new InputMissing({ message: `Payroll needs the law in force on ${pay_date}.` }));
	return Result.map(read, (held) => ({
		run,
		attendance,
		closes: attendance.to > salary.to ? attendance.to : salary.to,
		order: `${pay_date}/${salary.to}/${run.pay_group_id}`,
		stage,
		law: held
	}));
};

/**
 * The months a run goes through, in order: every closed one, those still open before its own, and its own. A pay group's
 * months start with its first closed run, or with its first draft while none is closed.
 */
export const monthsOf = (
	companies: Companies,
	run: Cycle
): Result.Result<{ readonly own: Month; readonly months: readonly Month[] }, PayrollFailure> =>
	Result.gen(function* () {
		const { data, law } = companies;
		const schedules = new Map(data.pay_group.map((row) => [row.id, row.payment_schedule]));
		const byGroup = Map.groupBy(
			data.payroll_run
				.filter((row) => row.kind === 'ON_CYCLE')
				.toSorted((a, b) => a.period.localeCompare(b.period)),
			(row) => row.pay_group_id
		);
		const { pay_group_id: group, period } = run;
		const schedule = schedules.get(group) ?? {};
		const own = yield* monthOf(run, 'OWN', schedule, law);
		const offCycle = run.kind === 'OFF_CYCLE';
		// an off-cycle run stands before the month it belongs to, or after every closed one once that month is closed
		const cycle = cycleOf(schedule, period);
		const paidOn = payDateOf(schedule, period);
		const order =
			!offCycle || cycle === undefined || paidOn === undefined
				? own.order
				: (byGroup.get(group) ?? []).some((row) => row.period === period && row.state === 'CLOSED')
					? LAST
					: `${paidOn}/${cycle.to}/${group}`;
		const months: Month[] = [{ ...own, order }];
		for (const [id, runs] of byGroup)
			for (const row of runs)
				if (row.state === 'CLOSED')
					months.push(yield* monthOf(row, 'CLOSED', schedules.get(id) ?? {}, law));
		// a month nobody closed yet counts for every one after it: up to the run's own, or the last one closed
		const until =
			months
				.map((month) => month.order)
				.toSorted()
				.at(-1) ?? order;
		const dated =
			months
				.map((month) => month.run.pay_date)
				.toSorted()
				.at(-1) ?? own.run.pay_date;
		for (const [id, runs] of byGroup) {
			const held = schedules.get(id) ?? {};
			const last = runs.findLast((row) => row.state === 'CLOSED');
			const first = last ?? runs[0];
			if (first === undefined) continue;
			const cycles = cyclesThrough(held, first.period, `${dated.slice(0, 7)}~`);
			for (const { key, ...salary_coverage } of cycles) {
				if (key === last?.period || (!offCycle && id === group && key === period)) continue;
				const pay_date = payDateOf(held, key);
				if (pay_date === undefined) continue;
				const month = yield* monthOf(
					{
						entity_id: first.entity_id,
						pay_group_id: id,
						period: key,
						kind: 'ON_CYCLE',
						salary_coverage,
						pay_date
					},
					'OPEN',
					held,
					law
				);
				if (month.order < until) months.push(month);
			}
		}
		return {
			own,
			months: months.toSorted((a, b) =>
				a.order === b.order
					? // off cycle, it stands before the month it shares its place with
						Number(b.stage === 'OWN') - Number(a.stage === 'OWN')
					: a.order < b.order
						? -1
						: 1
			)
		};
	});

const signed = (line: Pick<Line, 'direction' | 'amount'>) =>
	line.direction === 'DEDUCT' ? -line.amount : line.amount;
const total = (lines: readonly Line[]) => lines.reduce((sum, line) => sum + signed(line), 0);
const key = (...parts: readonly string[]) => parts.join('/');
const exact = (value: number, scale: number) =>
	BigDecimal.toNumberUnsafe(
		BigDecimal.scale(BigDecimal.round(BigDecimal.fromNumberUnsafe(value), { scale }), scale)
	);
const isStatutory = (line: Line) => line.source === 'statutory_contribution_catalog';
const isWage = (line: Line) =>
	line.party === 'EMPLOYEE' && !isStatutory(line) && line.code !== RECOVERY;

/** What takes the lines `paid` to the lines `due`, an item, party and back-pay period at a time. */
const between = (due: readonly Line[], paid: readonly Line[]): Line[] => {
	const held = new Map<string, { readonly line: Line; amount: number }>();
	const add = (lines: readonly Line[], sign: 1 | -1) => {
		for (const line of lines) {
			const id = key(line.code, line.party, line.back_pay_period ?? '');
			const before = held.get(id);
			if (before === undefined) held.set(id, { line, amount: sign * signed(line) });
			else before.amount += sign * signed(line);
		}
	};
	add(due, 1);
	add(paid, -1);
	return [...held.values()].flatMap(({ line, amount }) => {
		const left = exact(amount, 6);
		const { quantity: _quantity, unit: _unit, period: _period, ...item } = line;
		return left === 0
			? []
			: [{ ...item, amount: Math.abs(left), direction: left < 0 ? 'DEDUCT' : 'ADD' }];
	});
};

const post = (accounts: Accounts, rows: readonly Omit<Wanted, 'effective_on' | 'unit'>[]) => {
	for (const { account, code, period, measure, amount } of rows) {
		const measures = (((accounts[account] ??= {})[code] ??= {})[period] ??= {});
		measures[measure] = exact((measures[measure] ?? 0) + amount, 8);
	}
};

/** What a month's own payslip adds to the person's totals and leave. */
const posted = ({ law, run }: Pick<Month, 'law' | 'run'>, breakdown: PayslipBreakdown) => [
	...payslipLeave(jsonObject(breakdown)),
	...payslipTotals(jsonObject(breakdown), run.pay_date, {
		scope: law.totalsScope(run.entity_id),
		taxYearStart: law.settings.tax_year_start_month,
		byMonth: law.monthly
	})
];

/** A person as the months go by. */
interface Person {
	readonly accounts: Accounts;
	readonly taken: Set<string>;
	since: string;
	/** What their records posted, by date, not reached yet. */
	readonly ledger: { readonly on: string; readonly row: Omit<Wanted, 'effective_on' | 'unit'> }[];
}

/**
 * What the ledger holds that a month does not work out itself: leave granted and taken, and HR's own rows. A claim row's
 * limit is its law's, month by month: of the ledger's, only what HR added to it or took from it by hand.
 */
const ledgerOf = (rows: People['ledger_entry']): Person['ledger'] =>
	rows
		.filter(({ source, account, measure }) => {
			const from = source ?? '';
			return (
				!['payroll_run:', 'retention:', 'claim_catalog_entry:'].some((own) =>
					from.startsWith(own)
				) &&
				(account !== 'claim' || measure !== 'limit' || from.startsWith('manual:'))
			);
		})
		.map((row) => ({
			on: row.effective_on,
			row: {
				account: row.account,
				code: row.code,
				period: periodOf(row.period),
				measure: measureOf(row.measure),
				amount: (row.operation === 'DEDUCT' ? -1 : 1) * (row.amount ?? 0)
			}
		}))
		// the last is the next one reached
		.toSorted((a, b) => b.on.localeCompare(a.on));

const reach = (person: Person, { attendance, closes: day }: Month): Standing => {
	if (attendance.from < person.since) person.since = attendance.from;
	for (let next = person.ledger.at(-1); next !== undefined && next.on <= day;) {
		post(person.accounts, [next.row]);
		person.ledger.pop();
		next = person.ledger.at(-1);
	}
	return person;
};
const snapshot = ({ accounts, taken, since }: Standing): Standing => ({
	accounts: structuredClone(accounts),
	taken: new Set(taken),
	since
});

const push = <K, V>(held: Map<K, V[]>, key: K, ...values: readonly V[]) => {
	const list = held.get(key);
	if (list === undefined) held.set(key, [...values]);
	else list.push(...values);
};
const addTo = (held: Map<string, Paid>, id: string, lines: readonly Line[]) => {
	const paid = held.get(id) ?? {};
	held.set(id, paid);
	for (const line of lines)
		if (isWage(line)) paid[line.subtotal] = (paid[line.subtotal] ?? 0) + signed(line);
};

/** The rows these months should have posted to leave, less what closed payslips posted. */
const leftToPost = <
	Row extends { readonly code: string; readonly period: string; readonly on: string }
>(
	due: readonly Row[],
	paid: readonly Row[],
	amountOf: (row: Row) => number,
	withAmount: (row: Row, amount: number) => Row
): Row[] => {
	const left = new Map<string, Row>();
	const add = (rows: readonly Row[], sign: 1 | -1) => {
		for (const row of rows) {
			const id = key(row.code, row.period, row.on);
			const before = left.get(id);
			const amount = (before === undefined ? 0 : amountOf(before)) + sign * amountOf(row);
			left.set(id, withAmount(row, exact(amount, 8)));
		}
	};
	add(due, 1);
	add(paid, -1);
	return [...left.values()].filter((row) => amountOf(row) !== 0);
};

/**
 * A person's payslip of a run: what the run's own month priced for them, the corrections each under the period it
 * belongs to, and its totals, worked out here and nowhere else. The corrections of its own month take off what an
 * off-cycle run paid of it already, so the totals are its own part of the month. Below zero, what cannot be taken back
 * is left.
 */
const payslipOf = (
	priced: Priced,
	extra: readonly Line[],
	own: Month,
	kindOf: (code: string) => string | undefined
): CalculatedPayslip => {
	const { law } = own;
	const { period } = own.run;
	const { checkpoints, lines, statutory } = priced.breakdown;
	const roundMoney = (value: number) => round(law.rounding, value);
	const atLeastZero = (value: number) => roundMoney(Math.max(0, value));
	// what the month's own lines come to
	const pay = checkpoints.at(-1)?.value ?? 0;
	const deductions = lines
		.filter(
			(line) =>
				line.party === 'EMPLOYEE' && line.direction === 'DEDUCT' && !isBaseAdjustmentLine(line)
		)
		.reduce((sum, line) => sum + line.amount, 0);
	const nonWageAdditions = lines
		.filter(isNonWageAdditionLine)
		.reduce((sum, line) => sum + line.amount, 0);
	const withheld = (kind: string) =>
		statutory.filter((row) => row.kind === kind).reduce((sum, row) => sum + row.employee, 0);
	const taxPaidOutside = lines
		.filter(
			(line) =>
				line.source === 'adhoc_catalog_entry' &&
				line.party === 'EMPLOYEE' &&
				law.taxedOutside.has(line.code)
		)
		.reduce((sum, line) => sum + (line.direction === 'DEDUCT' ? line.amount : -line.amount), 0);
	// what the corrections add to them
	const mine = extra.filter((line) => line.party === 'EMPLOYEE');
	const already = mine.filter((line) => line.period === period);
	const reached = (code: string | undefined) => {
		const upTo = checkpoints.findIndex((point) => point.code === code);
		const codes = new Set(checkpoints.slice(0, upTo + 1).map((point) => point.code));
		return total(already.filter((line) => line.code !== RECOVERY && codes.has(line.subtotal)));
	};
	const of = (code: string) =>
		total(extra.filter((line) => line.period === period && line.code === code));
	// what a line took from pay before it is given back as less taken, not as pay
	const givesBack = (line: Line) =>
		line.period === period && (isStatutory(line) || line.source.startsWith('loan_catalog'));
	const deducted = mine
		.filter(
			(line) =>
				givesBack(line) ||
				(line.period !== period && line.direction === 'DEDUCT' && !isBaseAdjustmentLine(line))
		)
		.reduce((sum, line) => sum - signed(line), 0);
	const added = mine
		.filter(
			(line) =>
				!givesBack(line) &&
				!isNonWageAdditionLine(line) &&
				(line.period === period || line.direction === 'ADD' || isBaseAdjustmentLine(line))
		)
		.reduce((sum, line) => sum + signed(line), 0);
	const charged = (kind: string) =>
		-total(
			mine.filter((line) => isStatutory(line) && (kindOf(line.code) ?? 'CONTRIBUTION') === kind)
		);
	const net = roundMoney(roundMoney(pay) + total(mine));
	const recovery: Line[] =
		net >= 0
			? []
			: [
					{
						code: RECOVERY,
						label: 'Recovery carried forward',
						subtotal: checkpoints.at(-1)?.code ?? '',
						amount: roundMoney(-net),
						direction: 'ADD',
						party: 'EMPLOYEE',
						source: 'payslip'
					}
				];
	return {
		employee_id: priced.employee_id,
		employment_id: priced.employment_id,
		entity_id: own.run.entity_id,
		basic_earnings: roundMoney(
			roundMoney(checkpoints[0]?.value ?? 0) + reached(checkpoints[0]?.code)
		),
		gross_earnings: atLeastZero(atLeastZero(pay + deductions - nonWageAdditions) + added),
		net_pay: Math.max(0, net),
		total_deductions: atLeastZero(atLeastZero(deductions) + deducted),
		// a run that settles an earlier over-charge can owe the employer back; the reported totals stop at zero
		employer_cost: atLeastZero(
			atLeastZero(total(lines.filter((line) => line.party === 'EMPLOYER'))) +
				total(extra.filter((line) => line.party === 'EMPLOYER'))
		),
		period,
		// a deduction entry can exceed the period's pay; reported wages stop at zero
		ordinary_wages: atLeastZero(
			atLeastZero(checkpoints.find((point) => point.code === 'ORDINARY_WAGES')?.value ?? 0) +
				reached('ORDINARY_WAGES')
		),
		employee_statutory: atLeastZero(
			atLeastZero(withheld('CONTRIBUTION')) + charged('CONTRIBUTION')
		),
		// An ad hoc row that posts to a scheme's employee share counts with that scheme; one that posts to a code no
		// contribution scheme of this law holds is the employee's tax paid outside the scheme (Malaysia's CP38).
		tax_withheld: atLeastZero(atLeastZero(withheld('TAX') + taxPaidOutside) + charged('TAX')),
		breakdown: {
			...priced.breakdown,
			checkpoints: checkpoints.map((point) => ({
				...point,
				value: roundMoney(point.value + reached(point.code))
			})),
			statutory: statutory.map((row) => ({
				...row,
				employee: roundMoney(row.employee - of(row.code)),
				employer: roundMoney(row.employer + of(`${row.code}_EMPLOYER`))
			})),
			lines: [...lines, ...recovery, ...extra]
		}
	};
};

/** Works a run out for the people read: their payslips, each with what every closed month still owes or is owed. */
export const workOut = (
	companies: Companies,
	data: People,
	run: Run
): Result.Result<readonly CalculatedPayslip[], PayrollFailure> =>
	Result.gen(function* () {
		const { own, months } = yield* monthsOf(companies, run);
		const isOffCycle = run.kind === 'OFF_CYCLE';
		// the entries HR named for an off-cycle run: what it pays of its own
		const named = new Set(
			data.adhoc_catalog_entry.flatMap((row) => (row.payroll_run_id === run.id ? [row.id] : []))
		);
		const profiles = new Map(data.employee_profile.map((row) => [row.id, row]));
		const people = [...profiles.keys()];

		// the records, by person
		const stints = Map.groupBy(data.employment, (row) => row.employee_id);
		const ownerOf = new Map(data.employment.map((row) => [row.id, row.employee_id]));
		const byOwner = <Row extends { readonly employment_id: string }>(rows: readonly Row[]) =>
			Map.groupBy(rows, (row) => ownerOf.get(row.employment_id) ?? '');
		const theirs = {
			contract_terms: byOwner(data.contract_terms),
			statutory_parameters: byOwner(data.statutory_parameters),
			dependant: Map.groupBy(data.dependant, (row) => row.employee_id),
			leave_catalog_entry: byOwner(data.leave_catalog_entry),
			claim_catalog_entry: byOwner(data.claim_catalog_entry),
			adhoc_catalog_entry: byOwner(data.adhoc_catalog_entry),
			loan_catalog_entry: byOwner(data.loan_catalog_entry),
			loan_catalog_entry_repayment: byOwner(data.loan_catalog_entry_repayment)
		};
		const roster = new Map<string, People['roster_entry'][number][]>();
		for (const row of data.roster_entry)
			push(roster, key(ownerOf.get(row.employment_id) ?? '', row.work_date.slice(0, 7)), row);
		// a person's stints in a pay group: one its terms name on some day
		const stintsIn = new Map<string, Stretch[]>();
		for (const [person, rows] of stints)
			for (const stint of Map.groupBy(rows, (row) => row.id).values())
				for (const place of new Set(
					stint.map((row) => key(person, row.entity_id, row.pay_group_id ?? ''))
				))
					push(stintsIn, place, ...stint);

		const companyRows = <Row extends { readonly entity_id: string }>(rows: readonly Row[]) =>
			Map.groupBy(rows, (row) => row.entity_id);
		const company = {
			entity_change: companyRows(companies.data.entity_change),
			work_event: companyRows(companies.data.work_event),
			shift_definition: companyRows(companies.data.shift_definition),
			shift_pattern: companyRows(companies.data.shift_pattern),
			holiday: companyRows(companies.data.holiday)
		};
		const recordsOf = (month: Month, who: readonly string[]): MonthRecords => {
			const { attendance, closes } = month;
			const days: string[] = [];
			for (let at = attendance.from.slice(0, 7); at <= closes.slice(0, 7); at = nextMonth(at))
				days.push(at);
			// a day is priced by the holidays dated on it, from the first of the month the period opens in
			const opens =
				attendance.from < month.run.salary_coverage.from
					? attendance.from
					: month.run.salary_coverage.from;
			const calendar = `${opens.slice(0, 7)}-01`;
			return {
				law: month.law,
				entity: companies.data.entity.find((row) => row.id === month.run.entity_id),
				entity_change: company.entity_change.get(month.run.entity_id) ?? [],
				pay_group: companies.data.pay_group.find((row) => row.id === month.run.pay_group_id),
				work_event: company.work_event.get(month.run.entity_id) ?? [],
				shift_definition: company.shift_definition.get(month.run.entity_id) ?? [],
				shift_pattern: company.shift_pattern.get(month.run.entity_id) ?? [],
				holiday: (company.holiday.get(month.run.entity_id) ?? []).filter(
					(row) => row.date >= calendar && row.date <= closes
				),
				people: who.flatMap((person) => {
					const profile = profiles.get(person);
					return profile === undefined
						? []
						: [
								{
									profile,
									began:
										(stints.get(person) ?? [])
											.map((row) => row.effective_range.from)
											.toSorted()[0] ?? '',
									stints:
										stintsIn.get(key(person, month.run.entity_id, month.run.pay_group_id)) ?? [],
									terms: theirs.contract_terms.get(person) ?? [],
									parameters: theirs.statutory_parameters.get(person) ?? [],
									dependants: theirs.dependant.get(person) ?? [],
									leave: theirs.leave_catalog_entry.get(person) ?? [],
									claims: theirs.claim_catalog_entry.get(person) ?? [],
									adhoc: theirs.adhoc_catalog_entry.get(person) ?? [],
									loans: theirs.loan_catalog_entry.get(person) ?? [],
									repayments: theirs.loan_catalog_entry_repayment.get(person) ?? [],
									roster: days.flatMap((at) =>
										(roster.get(key(person, at)) ?? []).filter(
											(row) => row.work_date >= attendance.from && row.work_date <= closes
										)
									)
								}
							];
				})
			};
		};

		// what closed payslips paid: for a period of this company, whichever run paid it; and what each run handed over
		const runs = new Map(companies.data.payroll_run.map((row) => [row.id, row]));
		const tasks = new Map(
			data.obligation.flatMap((task) =>
				[task.occurrence_key, ...(task.cases ?? []).map((one) => one.occurrence_key)].map(
					(id) => [id, task.state] as const
				)
			)
		);
		const closedSlips = data.payslip
			.flatMap((slip) => {
				const paidBy = runs.get(slip.payroll_run_id);
				return paidBy === undefined || paidBy.state !== 'CLOSED' ? [] : [{ slip, run: paidBy }];
			})
			.toSorted((a, b) => a.run.run_number - b.run.run_number);
		const slipsOf = Map.groupBy(closedSlips, ({ slip }) => slip.employee_id);
		/** They left: every stint of theirs in this company ended before this period. */
		const gone = (person: string) =>
			(stints.get(person) ?? [])
				.filter((row) => row.entity_id === own.run.entity_id)
				.every(({ effective_range: { to } }) => to !== null && to < own.run.salary_coverage.from);
		/** A pay group of this company pays them in this period. */
		const paidBySome = (person: string) =>
			(stints.get(person) ?? []).some(
				(row) =>
					row.entity_id === own.run.entity_id &&
					row.pay_group_id !== null &&
					covers(row.effective_range, own.run.salary_coverage.from, own.run.salary_coverage.to)
			);
		// what a run could not take back, a later one did
		const takenBack = new Set(
			closedSlips.flatMap(({ slip }) =>
				slip.breakdown.lines.flatMap((line) =>
					line.code === RECOVERY && line.period !== undefined
						? [key(slip.employee_id, line.period)]
						: []
				)
			)
		);
		// the entries a closed run is shown on: what it paid of them, a later run corrects, and is not shown on them
		const shown = new Set(
			[
				...data.leave_catalog_entry,
				...data.claim_catalog_entry,
				...data.adhoc_catalog_entry,
				...data.loan_catalog_entry_repayment
			].flatMap((row) => (runs.get(row.payroll_run_id ?? '')?.state === 'CLOSED' ? [row.id] : []))
		);
		const paid = new Map<string, Line[]>();
		const handed = new Map<string, Paid>();
		const handedOff = new Map<string, Paid>();
		for (const { slip, run: by } of closedSlips) {
			const person = slip.employee_id;
			const { period } = by;
			const { lines } = slip.breakdown;
			const at = key(person, by.pay_group_id, period);
			addTo(handed, at, lines);
			if (by.kind === 'OFF_CYCLE') {
				addTo(handedOff, at, lines);
				// what it paid of its own month is part of that month's pay: only the rest is beside it
				addTo(
					handedOff,
					key(at, 'own'),
					lines.filter((line) => (line.period ?? period) === period)
				);
			}
			if (by.entity_id !== own.run.entity_id) continue;
			// what someone who has left owed is HR's to recover, unless a later run pays them again and takes it back first
			const task = tasks.get(
				`recovery:${slip.employment_id}:${period}${by.kind === 'OFF_CYCLE' ? `:${by.id}` : ''}`
			);
			const settled =
				task !== undefined &&
				!takenBack.has(key(person, period)) &&
				(task !== 'OPEN' || gone(person));
			for (const line of lines) {
				if (settled && line.code === RECOVERY && line.period === undefined) continue;
				push(paid, key(person, line.period ?? period), line);
			}
		}

		const ledger = Map.groupBy(data.ledger_entry, (row) => row.balance_id.employee_id);
		const persons = new Map(
			people.map((person): [string, Person] => [
				person,
				{
					accounts: {},
					taken: new Set(),
					since: LAST,
					ledger: ledgerOf(ledger.get(person) ?? [])
				}
			])
		);
		// someone whose terms were signed after they began may be owed back pay: their months are kept to be worked out again
		const signedLate = new Set(
			data.contract_terms.flatMap((row) => {
				const person = ownerOf.get(row.employment_id);
				return person !== undefined && (row.signed_on ?? '') > row.effective_from ? [person] : [];
			})
		);
		const worked = new Map<string, { readonly month: Month; readonly standing: Standing }[]>();
		const earned = new Map<string, readonly Line[]>();
		const earnedOn = (
			person: string,
			{ month, standing }: { readonly month: Month; readonly standing: Standing },
			asOf: string
		): Result.Result<readonly Line[], PayrollFailure> =>
			Result.gen(function* () {
				const id = key(person, month.order, asOf);
				const held = earned.get(id);
				if (held !== undefined) return held;
				const { payslips } = yield* calculateRun(recordsOf(month, [person]), month.run, {
					attendance: month.attendance,
					standing: new Map([[person, standing]]),
					termsAsOf: asOf
				});
				const lines = (payslips[0]?.breakdown.lines ?? []).filter(
					(line) => isWage(line) && line.back_pay_period === undefined
				);
				earned.set(id, lines);
				return lines;
			});
		/**
		 * What terms signed since the month before pay for the months before it: each earlier month on the terms signed by
		 * this pay date, less the same month on those signed by the last.
		 */
		const backPay = (
			month: Month,
			who: readonly string[]
		): Result.Result<ReadonlyMap<string, readonly BackPayLine[]>, PayrollFailure> =>
			Result.gen(function* () {
				const owed = new Map<string, BackPayLine[]>();
				if (month.law.settings.conversions?.back_pay === undefined) return owed;
				for (const person of who) {
					const earlier = (worked.get(person) ?? []).filter(
						(one) =>
							one.month.run.entity_id === month.run.entity_id && one.month.order < month.order
					);
					const last = earlier.at(-1)?.month.run.pay_date;
					if (last === undefined) continue;
					const first = (theirs.contract_terms.get(person) ?? [])
						.filter((row) => {
							const signedOn = row.signed_on ?? '';
							return signedOn > last && signedOn <= month.run.pay_date;
						})
						.map((row) => row.effective_from)
						.toSorted()[0];
					if (first === undefined) continue;
					for (const one of earlier.filter((held) => held.month.closes >= first))
						push(
							owed,
							person,
							...between(
								yield* earnedOn(person, one, month.run.pay_date),
								yield* earnedOn(person, one, last)
							).map((line) => ({ ...line, back_pay_period: one.month.run.period }))
						);
				}
				return owed;
			});

		const wagesFor = (
			month: Month,
			who: readonly string[],
			corrections?: ReadonlyMap<string, Paid>
		): ReadonlyMap<string, PayWages> =>
			new Map(
				who.map((person): [string, PayWages] => {
					const at = key(person, month.run.pay_group_id, month.run.period);
					if (month.stage === 'CLOSED') return [person, { own: false, paid: handed.get(at) ?? {} }];
					const off = month.run.kind === 'OFF_CYCLE' ? {} : (handedOff.get(at) ?? {});
					const same = month.stage === 'OPEN' ? (handedOff.get(key(at, 'own')) ?? {}) : {};
					const more = corrections?.get(person) ?? {};
					const codes = new Set([...Object.keys(off), ...Object.keys(more)]);
					return [
						person,
						{
							own: true,
							paid: Object.fromEntries(
								[...codes].map((code) => [
									code,
									(off[code] ?? 0) - (same[code] ?? 0) + (more[code] ?? 0)
								])
							)
						}
					];
				})
			);
		const price = (
			month: Month,
			standing: ReadonlyMap<string, Standing>,
			corrections?: ReadonlyMap<string, Paid>
		) =>
			Result.gen(function* () {
				const who = [...standing.keys()];
				return yield* calculateRun(recordsOf(month, who), month.run, {
					attendance: month.attendance,
					standing,
					wages: wagesFor(month, who, corrections),
					...(month.run.kind === 'OFF_CYCLE'
						? { pays: named }
						: { backPay: yield* backPay(month, who) })
				});
			});

		const due = new Map<string, Line[]>();
		const dueBreakdowns = new Map<string, PayslipBreakdown[]>();
		let ownStanding = new Map<string, Standing>();
		const standingIn = (month: Month, who: readonly string[]) =>
			new Map(
				who.flatMap((id) => {
					const person = persons.get(id);
					return person === undefined ? [] : [[id, reach(person, month)] as const];
				})
			);
		// a payslip closed for a month no run here works out, such as one paid before the group's first run, counts as it stands
		const workedOut = new Set(months.map((month) => key(month.run.pay_group_id, month.run.period)));
		const beside = closedSlips
			.filter(({ run: by }) => !workedOut.has(key(by.pay_group_id, by.period)))
			.toSorted((a, b) => b.run.pay_date.localeCompare(a.run.pay_date));
		const countBeside = (day: string) =>
			Result.gen(function* () {
				for (let next = beside.at(-1); next !== undefined && next.run.pay_date <= day;) {
					const month = yield* monthOf(next.run, 'CLOSED', {}, companies.law);
					const accounts = persons.get(next.slip.employee_id)?.accounts;
					if (accounts !== undefined) post(accounts, posted(month, next.slip.breakdown));
					beside.pop();
					next = beside.at(-1);
				}
			});

		for (const [index, month] of months.entries()) {
			yield* countBeside(month.order.slice(0, 10));
			const who = people.filter((person) =>
				stintsIn.has(key(person, month.run.entity_id, month.run.pay_group_id))
			);
			if (who.length === 0) continue;
			const standing = standingIn(month, who);
			if (month.stage === 'OWN') {
				ownStanding = new Map([...standing].map(([person, held]) => [person, snapshot(held)]));
				// off cycle, its month still open: what runs beside it paid of that month counts too
				if (isOffCycle && month.order !== LAST)
					for (const { slip, run: by } of closedSlips) {
						const held = ownStanding.get(slip.employee_id);
						if (
							held !== undefined &&
							by.pay_group_id === own.run.pay_group_id &&
							by.period === own.run.period
						)
							post(held.accounts, posted(own, slip.breakdown));
					}
				// with nothing after it, it is worked out once, below, with what the closed months still owe
				if (isOffCycle || index === months.length - 1) continue;
			}
			for (const [person, held] of standing)
				if (signedLate.has(person)) push(worked, person, { month, standing: snapshot(held) });
			const { payslips, took } = yield* price(month, standing);
			for (const slip of payslips) {
				const person = persons.get(slip.employee_id);
				if (person === undefined) continue;
				post(person.accounts, posted(month, slip.breakdown));
				if (month.stage !== 'CLOSED' || month.run.entity_id !== own.run.entity_id) continue;
				push(due, key(slip.employee_id, month.run.period), ...slip.breakdown.lines);
				push(dueBreakdowns, slip.employee_id, slip.breakdown);
			}
			for (const [id, { entries, used }] of took) {
				const person = persons.get(id);
				if (person === undefined) continue;
				post(person.accounts, used);
				for (const entry of entries) person.taken.add(entry);
			}
		}

		// what each closed month should have paid, less what was paid for it
		const closedPeriods = new Set(
			months.flatMap((month) =>
				month.stage === 'CLOSED' && month.run.entity_id === own.run.entity_id
					? [month.run.period]
					: []
			)
		);
		const corrections = new Map<string, Line[]>();
		const correctedWages = new Map<string, Paid>();
		for (const person of people) {
			const lines = [...new Set([...closedPeriods, ...(isOffCycle ? [] : [own.run.period])])]
				.toSorted()
				.flatMap((period) =>
					between(due.get(key(person, period)) ?? [], paid.get(key(person, period)) ?? []).map(
						(line): Line => ({ ...line, period })
					)
				);
			corrections.set(person, lines);
			addTo(correctedWages, person, lines);
		}
		const { payslips: ownSlips } = yield* price(own, ownStanding, correctedWages);
		const kinds = new Map(
			[...months, own]
				.flatMap((month) => month.law.rows.statutory_contribution_catalog)
				.map((row) => [row.code, row.kind ?? 'CONTRIBUTION'])
		);
		const slips = new Map(ownSlips.map((slip) => [slip.employee_id, slip]));
		return people.flatMap((person): CalculatedPayslip[] => {
			const extra = corrections.get(person) ?? [];
			const held = slips.get(person);
			if (held === undefined && !isOffCycle) {
				// whom no group pays any more, someone who has left or a stint keyed by mistake whose terms were deleted, is put
				// right by the next run of the group that paid them last
				if (extra.length === 0 || paidBySome(person)) return [];
				const last = (slipsOf.get(person) ?? []).findLast(
					({ run: by }) => by.entity_id === own.run.entity_id
				);
				if (last?.run.pay_group_id !== own.run.pay_group_id) return [];
			}
			const employment =
				held?.employment_id ??
				(stints.get(person) ?? [])
					.filter((row) => row.entity_id === own.run.entity_id)
					.toSorted((a, b) => a.effective_range.from.localeCompare(b.effective_range.from))
					.at(-1)?.id;
			if (employment === undefined) return [];
			const slip: Priced = held ?? {
				employee_id: person,
				employment_id: employment,
				breakdown: emptyPayslipBreakdown
			};
			const before = (slipsOf.get(person) ?? []).filter(
				({ run: by }) => by.entity_id === own.run.entity_id
			);
			const months = [...(dueBreakdowns.get(person) ?? []), slip.breakdown];
			const time_off = leftToPost(
				months.flatMap((breakdown) => breakdown.time_off ?? []),
				before.flatMap(({ slip: paidSlip }) => paidSlip.breakdown.time_off ?? []),
				(row) => row.hours,
				(row, hours) => ({ ...row, hours })
			);
			const cash_out = leftToPost(
				months.flatMap((breakdown) => breakdown.cash_out ?? []),
				before.flatMap(({ slip: paidSlip }) => paidSlip.breakdown.cash_out ?? []),
				(row) => row.amount,
				(row, amount) => ({ ...row, amount })
			);
			const entries = months
				.flatMap((breakdown) => breakdown.entries ?? [])
				.filter((id) => !shown.has(id))
				.toSorted();
			const { checkpoints, lines, statutory } = slip.breakdown;
			return [
				payslipOf(
					{
						...slip,
						breakdown: {
							checkpoints,
							lines,
							statutory,
							...(time_off.length === 0 ? {} : { time_off }),
							...(cash_out.length === 0 ? {} : { cash_out }),
							entries
						}
					},
					extra,
					own,
					(code) => kinds.get(code)
				)
			];
		});
	});
