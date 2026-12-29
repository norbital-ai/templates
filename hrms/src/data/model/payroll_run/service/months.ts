import { Array as Arr, Result } from 'effect';
import {
	difference,
	post,
	type Wanted
} from '../../employee_profile/employee_balance/service/core.js';
import {
	adhocWanted,
	leaveWanted,
	manualWanted,
	payslipLeave,
	payslipTotals,
	type Kept
} from '../../employee_profile/employee_balance/service/posting_plans.js';
import {
	byDay,
	rowsBy,
	standingIn,
	type Stand
} from '../../employee_profile/employee_balance/service/entry_postings.js';
import { movementOf } from '../../employee_profile/employee_balance/service/ledger_store.js';
import { employerOn } from '../../entity/service/company.js';
import { jsonObject, type JsonObject } from '../../../../service/foundation/+service.js';
import { workEventsIn } from '../../roster_entry/service/attendance.js';
import { attendanceOf, cyclesThrough, nextMonth, payDateOf, type PayWindow } from './pay_cycle.js';
import {
	emptyPayslipBreakdown,
	isBaseAdjustmentLine,
	isNonWageAdditionLine,
	RECOVERY,
	recoveryKey,
	type PayslipBreakdown
} from './payslip_breakdown.js';
import { round, type BackPayLine, type Handed, type PayWages } from './rates.js';
import { InputMissing, orFailure, type PayrollFailure } from './refusals.js';
import {
	calculateRun,
	chargeHandedOver,
	type MonthRecords,
	type Priced,
	type Standing
} from './run_calculation.js';
import {
	type CalculatedPayslip,
	type Companies,
	type Cycle,
	type PayLaw,
	type People,
	type Run,
	type Stretch
} from './run_loader.js';
import { covers } from '../../../../service/dated/+service.js';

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

interface Month {
	/** The cycle it is worked out for: its company, pay group, period, salary period and pay date, and a made run's id. */
	readonly run: Cycle & { readonly id?: string };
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
	run: Month['run'],
	stage: Month['stage'],
	schedule: JsonObject,
	law: Companies['law']
): Result.Result<Month, PayrollFailure> => {
	const { salary_coverage: salary, pay_date } = run;
	const attendance = attendanceOf(schedule, salary);
	// an off-cycle run stands with the month it belongs to, whatever day it pays
	const stands =
		run.kind === 'OFF_CYCLE' ? (payDateOf(schedule, run.period) ?? pay_date) : pay_date;
	const read: Result.Result<PayLaw, PayrollFailure> =
		law(pay_date) ??
		Result.fail(new InputMissing({ message: `Payroll needs the law in force on ${pay_date}.` }));
	return Result.map(read, (held) => ({
		run,
		attendance,
		closes: attendance.to > salary.to ? attendance.to : salary.to,
		order: `${stands}/${salary.to}/${run.pay_group_id}`,
		stage,
		law: held
	}));
};

/**
 * The months a run goes through, in order: every closed one, those still open before its own, and its own. A pay group's
 * months start with its first closed run, or with its first draft while none is closed. What a closed off-cycle run paid
 * of a month none of these is, such as one before the group's first, is a month of its own.
 */
export const monthsOf = (
	companies: Companies,
	run: Cycle
): Result.Result<{ readonly own: Month; readonly months: readonly Month[] }, PayrollFailure> =>
	Result.gen(function* () {
		const { data, law } = companies;
		const closed = data.payroll_run
			.filter((row) => row.state === 'CLOSED')
			.toSorted((a, b) => a.run_number - b.run_number);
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
		const order =
			offCycle &&
			(byGroup.get(group) ?? []).some((row) => row.period === period && row.state === 'CLOSED')
				? LAST
				: own.order;
		const months: Month[] = [{ ...own, order }];
		for (const row of closed)
			if (row.kind === 'ON_CYCLE')
				months.push(yield* monthOf(row, 'CLOSED', schedules.get(row.pay_group_id) ?? {}, law));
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
			const paid = runs.filter((row) => row.state === 'CLOSED');
			const first = paid[0] ?? runs[0];
			if (first === undefined) continue;
			const cycles = cyclesThrough(held, first.period, `${dated.slice(0, 7)}~`);
			for (const { key: cycle, ...salary_coverage } of cycles) {
				if (paid.some((row) => row.period === cycle)) continue;
				if (!offCycle && id === group && cycle === period) continue;
				const pay_date = payDateOf(held, cycle);
				if (pay_date === undefined) continue;
				const month = yield* monthOf(
					{
						entity_id: first.entity_id,
						pay_group_id: id,
						period: cycle,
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
		const workedOut = new Set(months.map(({ run: of }) => key(of.pay_group_id, of.period)));
		for (const row of closed)
			if (row.kind === 'OFF_CYCLE' && !workedOut.has(key(row.pay_group_id, row.period)))
				months.push(yield* monthOf(row, 'CLOSED', schedules.get(row.pay_group_id) ?? {}, law));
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

/**
 * The run of a company that puts right whom no pay group pays any more, by the group that paid them last: the next
 * regular run of that group, or the company's next where that group has none open.
 */
export const carrierOf = (
	open: readonly Pick<Run, 'id' | 'kind' | 'pay_date' | 'pay_group_id'>[]
) => {
	const waiting = open
		.filter((run) => run.kind === 'ON_CYCLE')
		.toSorted((a, b) => key(a.pay_date, a.id).localeCompare(key(b.pay_date, b.id)));
	return (group: string | undefined) =>
		(waiting.find((run) => run.pay_group_id === group) ?? waiting[0])?.id;
};

const signed = (line: Pick<Line, 'direction' | 'amount'>) =>
	line.direction === 'DEDUCT' ? -line.amount : line.amount;
const total = (lines: readonly Line[]) => lines.reduce((sum, line) => sum + signed(line), 0);
const key = (...parts: readonly string[]) => parts.join('/');
const isStatutory = (line: Line) => line.source === 'statutory_contribution_catalog';
const isWage = (line: Line) =>
	line.party === 'EMPLOYEE' && !isStatutory(line) && line.code !== RECOVERY;

/** What takes the lines `paid` to the lines `due`, an item, party and back-pay period at a time. */
const between = (due: readonly Line[], paid: readonly Line[]): Line[] =>
	difference(
		due,
		paid,
		(line) => key(line.code, line.party, line.back_pay_period ?? ''),
		signed,
		6
	).map(({ rows, amount }) => {
		const { quantity: _quantity, unit: _unit, period: _period, ...item } = rows[0];
		return { ...item, amount: Math.abs(amount), direction: amount < 0 ? 'DEDUCT' : 'ADD' };
	});

/** A person as the months go by. */
interface Person extends Standing {
	readonly kept: Kept & { readonly moved: Wanted[] };
	readonly taken: Set<string>;
	since: string;
	readonly attended: Map<string, string>;
	/** What HR moved of their claim limits and their ad hoc entries of their totals, by date, not reached yet. */
	readonly ahead: Wanted[];
}

/**
 * What a month handed over, as a payslip states it: its checkpoints, and what each scheme took and cost. A scheme
 * assessed in the month paid is worked out on just this, so its own charge stands.
 */
const handedOver = (law: PayLaw, breakdown: PayslipBreakdown, wages: PayWages) => {
	const { own, paid, charged } = wages;
	const values = new Map(breakdown.checkpoints.map(({ code, value }) => [code, value]));
	const rows = new Map(breakdown.statutory.map((row) => [row.code, row]));
	let soFar = 0;
	return {
		checkpoints: law.chain.map(({ code }) => {
			soFar += paid[code] ?? 0;
			for (const scheme of law.schemes)
				if (scheme.subtotal === code) soFar -= charged[`${scheme.code}.employee`] ?? 0;
			return { code, value: (own ? (values.get(code) ?? 0) : 0) + soFar };
		}),
		statutory: law.schemes.map(({ code, assessed }) => {
			const { employee = 0, employer = 0 } =
				own || assessed === 'PAID' ? (rows.get(code) ?? {}) : {};
			return assessed === 'PAID'
				? { code, employee, employer }
				: {
						code,
						employee: employee + (charged[`${code}.employee`] ?? 0),
						employer: employer + (charged[`${code}.employer`] ?? 0)
					};
		})
	};
};
/** A month's own payslip adds to the person's totals and leave, and what the month handed over to the totals by payment. */
const postTo = (
	{ accounts, handed, kept }: Pick<Person, 'accounts' | 'handed' | 'kept'>,
	{ law, run }: Pick<Month, 'law' | 'run'>,
	breakdown: PayslipBreakdown,
	wages: PayWages | undefined
) => {
	const totals = (slip: Parameters<typeof payslipTotals>[0]) =>
		payslipTotals(slip, run.pay_date, {
			scope: law.totalsScope(run.entity_id),
			taxYearStart: law.settings.tax_year_start_month,
			byMonth: law.monthly
		});
	const slip = jsonObject(breakdown);
	kept.moved.push(...payslipLeave(slip));
	post(accounts, totals(slip));
	if (handed !== undefined && wages !== undefined)
		post(handed, totals(handedOver(law, breakdown, wages)));
};

/** A month gone by as it found a person, and whether it gave them a payslip. */
interface Worked {
	readonly month: Month;
	readonly standing: Standing;
	readonly paid: boolean;
}

const reach = (person: Person, { run, attendance, closes: day }: Month): Person => {
	// an off-cycle run pays no month's salary, so none of its days is a month the person was here for
	if (run.kind === 'ON_CYCLE' && attendance.from < person.since) person.since = attendance.from;
	for (let next = person.ahead.at(-1); next !== undefined && next.effective_on <= day;) {
		post(person.accounts, [next]);
		if (person.handed !== undefined) post(person.handed, [next]);
		person.ahead.pop();
		next = person.ahead.at(-1);
	}
	return person;
};
const snapshot = ({ accounts, handed, kept, taken, since, attended, ahead }: Person): Person => ({
	accounts: structuredClone(accounts),
	handed: structuredClone(handed),
	kept: { ...kept, moved: [...kept.moved] },
	taken: new Set(taken),
	since,
	attended: new Map(attended),
	ahead: [...ahead]
});

const push = <K, V>(held: Map<K, V[]>, key: K, ...values: readonly V[]) => {
	const list = held.get(key);
	if (list === undefined) held.set(key, [...values]);
	else list.push(...values);
};
type Sums = Record<string, number>;
const PARTS = ['paid', 'carried', 'charged'] as const;
type Parts = { readonly [Part in (typeof PARTS)[number]]: Sums };
const add = (sums: Sums, code: string, amount: number) => {
	sums[code] = (sums[code] ?? 0) + amount;
};
const nothing = (): Parts => ({ paid: {}, carried: {}, charged: {} });
/** The lines of payslips of a period add to what was handed over. */
const addTo = (
	held: Map<string, Parts>,
	id: string,
	period: string,
	lines: readonly Line[]
): Parts => {
	const sums = held.get(id) ?? nothing();
	held.set(id, sums);
	for (const line of lines) {
		const [part, code, amount] = isStatutory(line)
			? line.party === 'EMPLOYEE'
				? (['charged', `${line.code}.employee`, -signed(line)] as const)
				: ([
						'charged',
						`${line.code.slice(0, -'_EMPLOYER'.length)}.employer`,
						signed(line)
					] as const)
			: (['paid', line.subtotal, signed(line)] as const);
		if (part === 'paid' && !isWage(line)) continue;
		add(sums[part], code, amount);
		if ((line.period ?? period) !== period || line.back_pay_period !== undefined)
			add(sums.carried, code, amount);
	}
	return sums;
};

/** A row of leave on a payslip: what it moved, by the window and the day it falls in. */
const windowAndDay = (row: {
	readonly code: string;
	readonly period: string;
	readonly on: string;
}) => key(row.code, row.period, row.on);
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
	run: Run,
	/** The company's day it is worked out on. */
	today: string
): Result.Result<readonly CalculatedPayslip[], PayrollFailure> =>
	Result.gen(function* () {
		const { own, months } = yield* monthsOf(companies, run);
		const isOffCycle = run.kind === 'OFF_CYCLE';
		const byPayment = months.some(({ law }) => law.schemes.some((row) => row.assessed === 'PAID'));
		// the entries HR named for each off-cycle run: what it pays of its own
		const named = Map.groupBy(data.adhoc_catalog_entry, (row) => row.payroll_run_id);
		const profiles = new Map(data.employee_profile.map((row) => [row.id, row]));
		const people = [...profiles.keys()];

		// the records, by person
		const stints = Map.groupBy(data.employment, (row) => row.employee_id);
		const ownerOf = new Map(data.employment.map((row) => [row.id, row.employee_id]));
		const entityOf = new Map(data.employment.map((row) => [row.id, row.entity_id]));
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
		const recordsOf = (month: Month, standing: ReadonlyMap<string, Standing>): MonthRecords => {
			const { attendance, closes } = month;
			const { entity_id, pay_group_id } = month.run;
			// one no longer in the pay group that puts them right stands on the stints they had in its company
			const stintsOf = (person: string) =>
				stintsIn.get(key(person, entity_id, pay_group_id)) ??
				(stints.get(person) ?? []).filter((row) => row.entity_id === entity_id);
			/** The first day of a person's it can reach: its window's, or where an earlier month left a stint of theirs. */
			const opens = new Map(
				[...standing].map(([person, { attended }]) => [
					person,
					stintsOf(person)
						.flatMap(({ id }) => attended.get(id) ?? [])
						.toSorted()
						.find((day) => day < attendance.from) ?? attendance.from
				])
			);
			// a day is priced by the holidays dated on it, from the first of the month the period opens in
			const calendar = `${([...opens.values()].toSorted()[0] ?? attendance.from).slice(0, 7)}-01`;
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
				people: [...opens].flatMap(([person, from]) => {
					const profile = profiles.get(person);
					const days: string[] = [];
					for (let at = from.slice(0, 7); at <= closes.slice(0, 7); at = nextMonth(at))
						days.push(at);
					return profile === undefined
						? []
						: [
								{
									profile,
									stints: stintsOf(person),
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
											(row) => row.work_date >= from && row.work_date <= closes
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
		const carrier = carrierOf(
			companies.data.payroll_run.filter(
				(row) => row.state !== 'CLOSED' && row.entity_id === own.run.entity_id
			)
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
		const handed = new Map<string, Parts>();
		const handedOff = new Map<string, Parts>();
		for (const { slip, run: by } of closedSlips) {
			const person = slip.employee_id;
			const { period } = by;
			const { lines } = slip.breakdown;
			const at = key(person, by.pay_group_id, period);
			addTo(handed, at, period, lines);
			if (by.kind === 'OFF_CYCLE') {
				addTo(handed, key(person, by.id), period, lines);
				addTo(handedOff, at, period, lines);
				// what it paid of its own month is part of that month's pay: only the rest is beside it
				addTo(
					handedOff,
					key(at, 'own'),
					period,
					lines.filter((line) => (line.period ?? period) === period)
				);
			}
			if (by.entity_id !== own.run.entity_id) continue;
			// what someone who has left owed is HR's to recover, unless a later run pays them again and takes it back first
			const task = tasks.get(recoveryKey(by, slip.employment_id));
			const settled =
				task !== undefined &&
				!takenBack.has(key(person, period)) &&
				(task !== 'OPEN' || gone(person));
			for (const line of lines) {
				if (settled && line.code === RECOVERY && line.period === undefined) continue;
				push(paid, key(person, line.period ?? period), line);
			}
		}

		const entities = new Map(companies.data.entity.map((row) => [row.id, row]));
		const byHand = Map.groupBy(data.ledger_entry, (row) => row.balance_id.employee_id);
		const keptFrom = new Map(data.employee_balance.map((row) => [row.employee_id, row.kept_from]));
		/** How someone stands on a day under this law: the stint in force, and its company as it stood then. */
		const standOn = (person: string) => {
			const all = stints.get(person) ?? [];
			return (day: string): Stand | undefined => {
				const held = all.find((row) => covers(row.effective_range, day, day));
				const entity = entities.get(held?.entity_id ?? '');
				const read = companies.law(day);
				if (held === undefined || entity === undefined || read === undefined) return undefined;
				if (Result.isFailure(read)) throw read.failure;
				const law = read.success;
				const own = all.filter((row) => row.id === held.id);
				// a rule reads the employment, not the stretch
				const { from } = (own[0] ?? held).effective_range;
				const { to } = (own.at(-1) ?? held).effective_range;
				return {
					rowOf: (family, code) => {
						const row = law[family].get(code);
						return (
							row && { lookup: row.lookup ?? {}, payout: 'payout' in row ? (row.payout ?? '') : '' }
						);
					},
					...standingIn(
						law.settings.code,
						{ ...held, effective_range: { from, to } },
						held,
						employerOn(entity, company.entity_change.get(entity.id) ?? [], day),
						workEventsIn(
							(company.work_event.get(entity.id) ?? []).filter(
								(event) => event.employment_id == null || event.employment_id === held.id
							),
							law.rows.work_event_catalog
						)
					)
				};
			};
		};
		/** What someone's ad hoc entries post, each under the law of its own day. */
		const adhocOf = (person: string) =>
			(theirs.adhoc_catalog_entry.get(person) ?? []).flatMap((entry) => {
				const read = companies.law(entry.incurred_on);
				const entity = entityOf.get(entry.employment_id) ?? '';
				if (read === undefined || !entities.has(entity)) return [];
				if (Result.isFailure(read)) throw read.failure;
				const law = read.success;
				const row = law.adhoc.get(entry.catalog_code);
				return row === undefined
					? []
					: adhocWanted(
							entry,
							{ code: row.code, lookup: row.lookup ?? {} },
							{ scope: law.totalsScope(entity), taxYearStart: law.settings.tax_year_start_month }
						);
			});
		const persons = yield* orFailure(
			() =>
				new Map(
					people.map((person): [string, Person] => {
						const on = rowsBy(byDay(standOn(person)));
						const [leave, rest] = Arr.partition(
							[
								...(byHand.get(person) ?? []).map((row) => manualWanted(on, movementOf(row))),
								...adhocOf(person)
							],
							(row) => (row.account === 'leave' ? Result.succeed(row) : Result.fail(row))
						);
						const days = (theirs.leave_catalog_entry.get(person) ?? []).flatMap((entry) =>
							entry.leave_catalog_entry_day.flatMap(({ incurred_on }) =>
								leaveWanted(on, entry.catalog_code, incurred_on)
							)
						);
						return [
							person,
							{
								accounts: {},
								handed: byPayment ? {} : undefined,
								kept: {
									from: keptFrom.get(person) ?? undefined,
									on,
									moved: [...days, ...leave]
								},
								taken: new Set(),
								since: LAST,
								attended: new Map(),
								// the last is the next one reached
								ahead: rest.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on))
							}
						];
					})
				)
		);
		// someone whose terms were signed after they began may be owed back pay: their months are kept to be worked out again
		const signedLate = new Set(
			data.contract_terms.flatMap((row) => {
				const person = ownerOf.get(row.employment_id);
				return person !== undefined && (row.signed_on ?? '') > row.effective_from ? [person] : [];
			})
		);
		const lastDayOf = new Map(data.employment.map((row) => [row.id, row.effective_range.to]));
		/**
		 * The day by which a stint's terms were signed to count in a month: its pay date, what is signed later being the
		 * next month's to pay back. The month a stint ends in has no next one: it counts whatever was signed.
		 */
		const signedBy =
			({ run: { pay_date, salary_coverage } }: Month) =>
			(stint: string): string =>
				(lastDayOf.get(stint) ?? LAST) <= salary_coverage.to ? LAST : pay_date;
		const worked = new Map<string, Worked[]>();
		const earned = new Map<string, readonly Line[]>();
		/** What a month pays someone, on the terms of one of their stints signed by a day. */
		const earnedOn = (
			person: string,
			{ month, standing }: Worked,
			of: string,
			asOf: string
		): Result.Result<readonly Line[], PayrollFailure> =>
			Result.gen(function* () {
				const id = key(person, month.order, of, asOf);
				const held = earned.get(id);
				if (held !== undefined) return held;
				const theirOwn = new Map([[person, standing]]);
				const { payslips } = yield* calculateRun(recordsOf(month, theirOwn), month.run, {
					attendance: month.attendance,
					standing: theirOwn,
					signedBy: (stint) => (stint === of ? asOf : signedBy(month)(stint)),
					today
				});
				const lines = (payslips[0]?.breakdown.lines ?? []).filter(
					(line) => isWage(line) && line.back_pay_period === undefined
				);
				earned.set(id, lines);
				return lines;
			});
		/**
		 * What the terms of each stint this month pays, signed since the last month that paid the person, pay for the months
		 * before it: each on those signed in time for this one, less the same month on those signed by that one, or by its own.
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
					const last = earlier.findLast((one) => one.paid)?.month.run.pay_date ?? '';
					const { from, to } = month.run.salary_coverage;
					const paidHere = new Set(
						(stints.get(person) ?? [])
							.filter((row) => covers(row.effective_range, from, to))
							.map((row) => row.id)
					);
					for (const stint of paidHere) {
						const by = signedBy(month)(stint);
						const first = (theirs.contract_terms.get(person) ?? [])
							.filter(
								({ employment_id, signed_on }) =>
									employment_id === stint && (signed_on ?? '') > last && (signed_on ?? '') <= by
							)
							.map((row) => row.effective_from)
							.toSorted()[0];
						if (first === undefined) continue;
						for (const one of earlier.filter((held) => held.month.closes >= first)) {
							const { pay_date, period } = one.month.run;
							push(
								owed,
								person,
								...between(
									yield* earnedOn(person, one, stint, by),
									yield* earnedOn(person, one, stint, last > pay_date ? last : pay_date)
								).map((line) => ({ ...line, back_pay_period: period }))
							);
						}
					}
				}
				return owed;
			});

		const wagesFor = (
			month: Month,
			who: readonly string[],
			corrections?: ReadonlyMap<string, Handed>
		): ReadonlyMap<string, PayWages> =>
			new Map(
				who.map((person): [string, PayWages] => {
					const { id, kind, pay_group_id, period } = month.run;
					const at = key(person, pay_group_id, period);
					// a month is charged on what all its runs handed over, an off-cycle run that is one by itself on its own
					const by = kind === 'OFF_CYCLE' && id !== undefined ? key(person, id) : at;
					if (month.stage === 'CLOSED')
						return [person, { own: false, ...(handed.get(by) ?? nothing()) }];
					const off = kind === 'OFF_CYCLE' ? undefined : handedOff.get(at);
					const same = month.stage === 'OPEN' ? handedOff.get(key(at, 'own')) : undefined;
					const more = corrections?.get(person);
					const sums = nothing();
					for (const part of PARTS)
						for (const [from, sign] of [
							[off, 1],
							[same, -1],
							[more, 1]
						] as const)
							for (const [code, amount] of Object.entries(from?.[part] ?? {}))
								add(sums[part], code, sign * amount);
					return [person, { own: true, ...sums }];
				})
			);
		const price = (
			month: Month,
			standing: ReadonlyMap<string, Standing>,
			corrections?: ReadonlyMap<string, Handed>,
			signed = signedBy(month)
		) =>
			Result.gen(function* () {
				const who = [...standing.keys()];
				return yield* calculateRun(recordsOf(month, standing), month.run, {
					attendance: month.attendance,
					standing,
					signedBy: signed,
					today,
					wages: wagesFor(month, who, corrections),
					...(month.run.kind === 'OFF_CYCLE'
						? { pays: new Set((named.get(month.run.id) ?? []).map((row) => row.id)) }
						: { backPay: yield* backPay(month, who) })
				});
			});

		/** What a month takes of those with no payslip of its own, on what it handed over to them for other months. */
		const chargeRest = (
			month: Month,
			standing: ReadonlyMap<string, Standing>,
			payslips: readonly Priced[],
			corrections?: ReadonlyMap<string, Handed>
		) => {
			const wages = wagesFor(month, [...standing.keys()], corrections);
			const paidHere = new Set(payslips.map((slip) => slip.employee_id));
			const rest = new Map(
				[...standing].filter(
					([person]) =>
						!paidHere.has(person) &&
						Object.values(wages.get(person)?.paid ?? {}).some((amount) => amount !== 0)
				)
			);
			return !byPayment || rest.size === 0
				? Result.succeed([])
				: chargeHandedOver(recordsOf(month, rest), month.run, { standing: rest, wages });
		};

		const due = new Map<string, Line[]>();
		const dueBreakdowns = new Map<string, PayslipBreakdown[]>();
		let ownStanding = new Map<string, Person>();
		const standingsAt = (month: Month, who: readonly string[]) =>
			new Map(
				who.flatMap((id) => {
					const person = persons.get(id);
					return person === undefined ? [] : [[id, reach(person, month)] as const];
				})
			);
		const paidIn = (month: Month) => (person: string) =>
			stintsIn.has(key(person, month.run.entity_id, month.run.pay_group_id));
		for (const [index, month] of months.entries()) {
			if (month.stage === 'OWN') {
				ownStanding = new Map(
					[...standingsAt(month, people)].map(([person, held]) => [person, snapshot(held)])
				);
				// off cycle, its month still open: what runs beside it paid of that month counts too
				if (isOffCycle && month.order !== LAST)
					for (const { slip, run: by } of closedSlips) {
						const held = ownStanding.get(slip.employee_id);
						if (
							held !== undefined &&
							by.pay_group_id === own.run.pay_group_id &&
							by.period === own.run.period
						)
							postTo(held, own, slip.breakdown, {
								own: false,
								...addTo(new Map(), '', by.period, slip.breakdown.lines)
							});
					}
				// with nothing after it, it is worked out once, below, with what the closed months still owe
				if (isOffCycle || index === months.length - 1) continue;
			}
			const [who, others] = Arr.partition(people, (person) =>
				paidIn(month)(person) ? Result.succeed(person) : Result.fail(person)
			);
			const { period, pay_group_id } = month.run;
			const rest = others.filter((person) => handed.has(key(person, pay_group_id, period)));
			if (who.length + rest.length === 0) continue;
			const standing = standingsAt(month, who);
			const { payslips, took } = yield* price(month, standing);
			const charged = yield* chargeRest(
				month,
				new Map([...standing, ...standingsAt(month, rest)]),
				payslips
			);
			if (month.run.kind === 'ON_CYCLE')
				for (const [person, held] of standing)
					if (signedLate.has(person))
						push(worked, person, {
							month,
							standing: snapshot(held),
							paid: payslips.some((slip) => slip.employee_id === person)
						});
			// a month takes its days and entries whenever its terms were signed: those not signed by its pay date are owed for
			// it as back pay
			const unsigned = new Map(
				[...standing].filter(
					([person]) =>
						month.run.kind === 'ON_CYCLE' &&
						(theirs.contract_terms.get(person) ?? []).some(
							(row) => (row.signed_on ?? '') > month.run.pay_date
						)
				)
			);
			const { took: owed } = yield* price(month, unsigned, undefined, () => LAST);
			const wages = byPayment ? wagesFor(month, [...who, ...rest]) : undefined;
			for (const slip of [...payslips, ...charged]) {
				const person = persons.get(slip.employee_id);
				if (person === undefined) continue;
				postTo(person, month, slip.breakdown, wages?.get(slip.employee_id));
				if (month.stage !== 'CLOSED' || month.run.entity_id !== own.run.entity_id) continue;
				push(due, key(slip.employee_id, month.run.period), ...slip.breakdown.lines);
				push(dueBreakdowns, slip.employee_id, slip.breakdown);
			}
			for (const [id, { entries, used, attended }] of new Map([...took, ...owed])) {
				const person = persons.get(id);
				if (person === undefined) continue;
				post(person.accounts, used);
				for (const entry of entries) person.taken.add(entry);
				for (const [stint, day] of attended)
					if (day > (person.attended.get(stint) ?? '')) person.attended.set(stint, day);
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
		const correctedWages = new Map<string, Handed>();
		for (const person of people) {
			const lines = [...new Set([...closedPeriods, ...(isOffCycle ? [] : [own.run.period])])]
				.toSorted()
				.flatMap((period) =>
					between(due.get(key(person, period)) ?? [], paid.get(key(person, period)) ?? []).map(
						(line): Line => ({ ...line, period })
					)
				);
			corrections.set(person, lines);
			correctedWages.set(person, addTo(new Map(), person, own.run.period, lines));
		}
		/** The run that puts someone right: one that names them, or, for whom no group pays any more, their carrier. */
		const carries = (person: string): boolean => {
			if (isOffCycle) return true;
			// someone who has left, or a stint keyed by mistake whose terms were deleted
			if ((corrections.get(person) ?? []).length === 0 || paidBySome(person)) return false;
			const last = (slipsOf.get(person) ?? []).findLast(
				({ run: by }) => by.entity_id === own.run.entity_id
			);
			return carrier(last?.run.pay_group_id) === run.id;
		};
		const ownOf = (want: (person: string) => boolean) =>
			new Map([...ownStanding].filter(([person]) => want(person)));
		const { payslips: ownSlips } = yield* price(own, ownOf(paidIn(own)), correctedWages);
		const charged = yield* chargeRest(own, ownOf(carries), ownSlips, correctedWages);
		const kinds = new Map(
			[...months, own]
				.flatMap((month) => month.law.rows.statutory_contribution_catalog)
				.map((row) => [row.code, row.kind ?? 'CONTRIBUTION'])
		);
		const slips = new Map([...ownSlips, ...charged].map((slip) => [slip.employee_id, slip]));
		return people.flatMap((person): CalculatedPayslip[] => {
			const extra = corrections.get(person) ?? [];
			const held = slips.get(person);
			if (held === undefined && !carries(person)) return [];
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
			// what these months should have posted to leave, less what closed payslips posted
			const time_off = difference(
				months.flatMap((breakdown) => breakdown.time_off ?? []),
				before.flatMap(({ slip: paidSlip }) => paidSlip.breakdown.time_off ?? []),
				windowAndDay,
				(row) => row.hours
			).map(({ rows, amount: hours }) => ({ ...Arr.lastNonEmpty(rows), hours }));
			const cash_out = difference(
				months.flatMap((breakdown) => breakdown.cash_out ?? []),
				before.flatMap(({ slip: paidSlip }) => paidSlip.breakdown.cash_out ?? []),
				windowAndDay,
				(row) => row.amount
			).map(({ rows, amount }) => ({ ...Arr.lastNonEmpty(rows), amount }));
			const entries = months
				.flatMap((breakdown) => breakdown.entries ?? [])
				.filter((id) => !shown.has(id))
				.toSorted();
			const { checkpoints, lines, statutory, attended_from } = slip.breakdown;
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
							...(attended_from === undefined ? {} : { attended_from }),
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
