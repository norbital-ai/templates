import { BigDecimal, DateTime } from 'effect';
import type {
	JsonObject,
	Party,
	Direction,
	Rounding,
	Unit
} from '../../../../service/contracts/io.js';
import { ROUNDING_MODES } from '../../../../service/contracts/+service.js';
import { evaluate } from '../../jurisdiction/service/expressions.js';
import { chained } from '../../../../service/law_fold/+service.js';
import { daysIn, isJsonObject, monthEndOf } from '../../../../service/foundation/+service.js';
import { partsOf } from './pay_cycle.js';
import { FormulaFailed, InputMissing, LawInvalid } from './refusals.js';
import type { Cycle, Employer, PayLaw, People, Stretch, Terms, WorkDay } from './run_loader.js';

export interface PayLine {
	readonly code: string;
	readonly label: string;
	/** The code of the subtotal the line posts to. */
	readonly subtotal: string;
	readonly amount: number;
	readonly direction: Direction;
	readonly party: Party;
	readonly incurred_on: string;
	readonly coverage: { readonly from: string; readonly to: string };
	readonly quantity?: number;
	readonly unit?: Unit;
	readonly back_pay_period?: string;
	readonly source_id: { readonly model: string; readonly id: string };
}

/** One earlier-period earning delta owed in the signing period, preserving its original catalogue and subtotal. */
export interface BackPayLine {
	readonly code: string;
	readonly label: string;
	readonly subtotal: string;
	readonly amount: number;
	readonly direction: Direction;
	readonly party: Party;
	readonly source: string;
	readonly back_pay_period: string;
}

export interface SubtotalResult {
	readonly code: string;
	readonly name: string;
	value: number;
}

export interface StatutoryResult {
	readonly code: string;
	readonly kind: string;
	readonly employee: number;
	readonly employer: number;
	readonly employee_ytd: number;
	readonly employer_ytd: number;
}

export interface ProjectedDay {
	readonly date: string;
	readonly work: boolean;
}

/** What payslips handed over, signed. */
export interface Handed {
	/** The pay, by checkpoint. */
	readonly paid: Readonly<Record<string, number>>;
	/** The part of both that was another month's: a correction or back pay, by checkpoint, and what a scheme took on it. */
	readonly carried: Readonly<Record<string, number>>;
	/** What the schemes took and cost, by `CODE.employee` and `CODE.employer`. */
	readonly charged: Readonly<Record<string, number>>;
}
/**
 * What was handed over in a month: all of it, or (`own`) what was handed over beside this month's own pay, such as a
 * correction for an earlier month. A scheme assessed in the month paid is worked out on it; every other scheme is worked
 * out for the month the pay was earned.
 */
export interface PayWages extends Handed {
	readonly own: boolean;
}

export type LeaveRow = PayLaw['rows']['leave_catalog'][number];
export type Slot = { readonly date: string; readonly part: string };
/** A leave entry as a month hands it to a payslip: the slots of it that are due, or what an exit settles of a row. */
export interface LeaveDue {
	readonly id: string;
	readonly catalog_code: string;
	readonly encashment?: boolean | null;
	readonly days?: readonly Slot[];
	readonly incurred_on?: string;
	readonly quantity?: number;
	readonly unit?: string;
	readonly take_back?: true;
}

/** A record as a formula reads it: what a payslip itself reads of it, typed, and whatever else the record holds. */
type Whole<Read> = Read extends readonly unknown[]
	? Read
	: Read extends object
		? { readonly [Key in keyof Read]: Whole<Read[Key]> } & JsonObject
		: Read;
type Entry = People['claim_catalog_entry'][number];
/** A claim or an ad hoc entry as a payslip prices it. */
export type EntryDue = Whole<
	Pick<Entry, 'id' | 'catalog_code' | 'incurred_on' | 'quantity' | 'unit'>
>;

/** What one payslip is worked out on. */
export interface PayrollInput {
	readonly run: Whole<Pick<Cycle, 'kind' | 'salary_coverage' | 'pay_date'>>;
	readonly law: PayLaw;
	readonly employee: JsonObject;
	readonly employment: Whole<
		Pick<Stretch, 'id' | 'effective_range' | 'service_started_on' | 'terms'>
	>;
	readonly employer: Whole<Employer>;
	readonly balance: {
		/** The totals a formula reads, as `viewOf` lays them out. */
		readonly account: JsonObject;
		/** The same totals by the month each was handed over in: what a scheme assessed in the month paid reads. */
		readonly handed?: JsonObject;
		/** What was taken of a leave row in a half-day's window before it, for a `paid_share` that reads it. */
		readonly used: (code: string, slot: Slot) => number;
	};
	readonly entries: {
		readonly leave_catalog_entry: readonly Whole<LeaveDue>[];
		readonly claim_catalog_entry: readonly EntryDue[];
		readonly adhoc_catalog_entry: readonly EntryDue[];
		readonly loan_catalog_entry: readonly Pick<
			People['loan_catalog_entry'][number],
			'id' | 'catalog_code'
		>[];
		readonly loan_catalog_entry_repayment: readonly Pick<
			People['loan_catalog_entry_repayment'][number],
			'id' | 'loan_id' | 'paid_on' | 'amount'
		>[];
	};
	/** Dated work events applicable to this employment, entity-wide and employment-specific. */
	readonly work_events: readonly object[];
	/** The days worked or missed, each under the terms it was worked on: the stint's own where it names none. */
	readonly work: { readonly days: readonly (WorkDay & { readonly terms?: Terms })[] };
	/**
	 * The person's contract versions: their days, the terms each was agreed on, and the stint as it stood then, which an
	 * entry dated in it is judged on (the payslip's own where left out). Left out, they are employed throughout.
	 */
	readonly employed?: readonly {
		readonly from: string;
		readonly to: string | null;
		readonly terms?: Terms;
		readonly employment?: PayrollInput['employment'];
	}[];
	/** The person's pattern over the salary and attendance periods: the employer's weekdays where left out. */
	readonly projected_days?: readonly ProjectedDay[];
	/** What a scheme assessed in the month paid charges on: this month's own pay where left out. */
	readonly wages?: PayWages | undefined;
	/**
	 * Back-pay deltas owed in this signing period for earlier periods under later-signed terms, line by line with each
	 * item's own catalogue code, source and subtotal.
	 */
	readonly back_pay: readonly BackPayLine[];
	/** Every scheduled non-holiday working day in this period's salary coverage is 100% unpaid (zero worked or paid-leave days). */
	readonly full_period_unpaid?: boolean;
	/** Gazetted public holidays inside a full-period approved unpaid month that statute keeps paid (e.g. MY EA s.60D(1)–(2)). */
	readonly full_period_unpaid_paid_holidays?: number;
}

/** Overtime a run owes as time off: its hours, on the leave row that takes them, in the window of the day worked. */
export interface TimeOff {
	readonly code: string;
	readonly period: string;
	readonly hours: number;
	readonly on: string;
}

export interface PayrollResult {
	readonly lines: readonly PayLine[];
	readonly subtotals: readonly SubtotalResult[];
	readonly statutory: readonly StatutoryResult[];
	readonly time_off: readonly TimeOff[];
	readonly net_pay: number;
	readonly employer_cost: number;
}

const text = (row: Readonly<Record<string, unknown>>, key: string): string => {
	const value = row[key];
	if (typeof value !== 'string' || value.length === 0)
		throw new LawInvalid({ message: `${key}: required text.` });
	return value;
};
/** What a formula answered, where its row takes a figure. */
const number = (value: unknown, field: string): number => {
	if (typeof value !== 'number' || !Number.isFinite(value))
		throw new FormulaFailed({ message: `${field}: expected a finite number.` });
	return value;
};
/** A figure a record must hold for its payslip to be worked out: there, and not below zero. */
export const amount = (value: number | undefined, field: string): number => {
	if (value === undefined || !Number.isFinite(value))
		throw new InputMissing({ message: `${field}: expected a finite number.` });
	if (value < 0) throw new InputMissing({ message: `${field}: amount must be nonnegative.` });
	return value;
};

/**
 * The configured chain is the whole execution plan: no implicit BASE/EARNINGS/NET stages. It orders the rows of a law
 * as stored or as a run reads it, so it reads each row's own keys.
 */
export function subtotalChain<Row extends Readonly<Record<string, unknown>>>(
	rows: readonly Row[]
): readonly Row[] {
	const codes = new Set<unknown>(rows.map((row) => text(row, 'code')));
	const named = new Set<unknown>();
	for (const { code, previous } of rows) {
		if (previous == null) continue;
		if (!codes.has(previous))
			throw new LawInvalid({ message: `${String(code)}: predecessor is missing.` });
		if (named.has(previous))
			throw new LawInvalid({ message: 'Subtotals must form one linear chain, not a branch.' });
		named.add(previous);
	}
	if (rows.length > 0 && rows.length - named.size !== 1)
		throw new LawInvalid({ message: 'A subtotal chain needs exactly one first checkpoint.' });
	const ordered = chained(rows);
	if (ordered.length !== rows.length)
		throw new LawInvalid({ message: 'Subtotal chain is disconnected.' });
	return ordered;
}

/** Statutory dependencies are explicit scheme codes and only finalised results are visible. */
export function statutoryOrder<Row extends Readonly<Record<string, unknown>>>(
	rows: readonly Row[]
): readonly Row[] {
	const byCode = new Map(rows.map((row) => [text(row, 'code'), row]));
	const ordered: Row[] = [];
	const visiting = new Set<string>();
	const done = new Set<string>();
	const visit = (code: string): void => {
		if (done.has(code)) return;
		const row = byCode.get(code);
		if (row === undefined)
			throw new LawInvalid({ message: `${code}: unknown statutory dependency.` });
		if (visiting.has(code))
			throw new LawInvalid({ message: `${code}: statutory dependency cycle.` });
		visiting.add(code);
		const dependencies = row.depends_on ?? [];
		if (!Array.isArray(dependencies))
			throw new LawInvalid({ message: `${code}: depends_on lists scheme codes.` });
		for (const dependency of dependencies) visit(String(dependency));
		visiting.delete(code);
		done.add(code);
		ordered.push(row);
	};
	for (const code of [...byCode.keys()].sort()) visit(code);
	return ordered;
}

export const evaluateNumber = (
	source: string | undefined,
	context: object,
	field: string
): number => {
	if (source === undefined || source.trim() === '') return 0;
	return number(evaluate(source, context, field), field);
};
export const eligible = (source: string | undefined, context: object, field: string): boolean => {
	if (source === undefined || source.trim() === '') return true;
	const result = evaluate(source, context, field);
	if (typeof result !== 'boolean')
		throw new FormulaFailed({ message: `${field}: must return a boolean.` });
	return result;
};
const rounded = (rule: Rounding, value: number, mode: BigDecimal.RoundingMode): number => {
	if (value === 0) return 0;
	if (Number.isSafeInteger(value)) return value;
	return BigDecimal.toNumberUnsafe(
		BigDecimal.scale(
			BigDecimal.round(BigDecimal.fromNumberUnsafe(value), { scale: rule.scale, mode }),
			rule.scale
		)
	);
};
/** A figure to the law's minor unit, by the law's rounding. */
export const round = (rule: Rounding, value: number): number =>
	rounded(rule, value, ROUNDING_MODES[rule.mode]);
export const floorMinor = (rule: Rounding, value: number): number =>
	rounded(rule, value, 'to-zero');

export const line = ({
	direction = 'ADD',
	party = 'EMPLOYEE',
	source,
	model,
	quantity,
	unit,
	back_pay_period,
	...of
}: {
	readonly code: string;
	readonly label: string;
	readonly subtotal: string;
	readonly amount: number;
	readonly direction?: Direction;
	readonly party?: Party;
	readonly incurred_on: string;
	readonly coverage: { from: string; to: string };
	/** The id of the record the line prices; a row of the law is named by its code. */
	readonly source: string;
	readonly model: string;
	readonly quantity?: number | undefined;
	readonly unit?: Unit | undefined;
	readonly back_pay_period?: string;
}): PayLine => ({
	code: of.code,
	label: of.label,
	subtotal: of.subtotal,
	amount: of.amount,
	direction,
	party,
	incurred_on: of.incurred_on,
	coverage: of.coverage,
	source_id: { model, id: source },
	...(quantity === undefined ? {} : { quantity }),
	...(unit === undefined ? {} : { unit }),
	...(back_pay_period === undefined ? {} : { back_pay_period })
});

export const signed = (direction: Direction, amount: number): number =>
	direction === 'ADD' ? amount : -amount;

export const unemployedDays = (input: PayrollInput, days: readonly string[]): number =>
	input.employed === undefined
		? 0
		: days.filter(
				(day) => !input.employed?.some(({ from, to }) => from <= day && (to === null || day <= to))
			).length;

export type SlotShare = (row: LeaveRow, entry: LeaveDue, slot: Slot) => number;
/** A row whose `paid_share` is set: a slot of it may pay less than a normal day. */
export const sharesPay = (row: Pick<LeaveRow, 'paid_share'>): boolean =>
	row.paid_share !== undefined && row.paid_share.trim() !== '';

/**
 * What one half-day slot of a leave row pays of a normal day: empty 1, a number as written, else its expression on the
 * slot. Always 0 to 1: what pays more than a normal day is a payout or overtime, never leave. Saving a law asks it of
 * a row as stored, so it reads the row's own keys.
 */
export const paidShareOf = (
	row: { readonly code?: unknown; readonly paid_share?: unknown },
	context: () => object
): number => {
	const source = row.paid_share;
	if (typeof source !== 'string' || source.trim() === '') return 1;
	const field = `${String(row.code)}.paid_share`;
	const constant = Number(source);
	const share = Number.isFinite(constant)
		? constant
		: number(evaluate(source, context(), field), field);
	if (share < 0 || share > 1)
		throw new FormulaFailed({
			message: `${field}: a leave day pays from 0 to 1 of a normal day, not ${share}. Pay more as a payout or overtime.`
		});
	return share;
};

/** Unpaid days by date: each leave slot's unpaid half day, `(1 − paid_share) / 2`, and days the roster marks ABS. */
export const unpaidByDate = (
	input: PayrollInput,
	rows: ReadonlyMap<string, LeaveRow>,
	share: SlotShare
): Map<string, number> => {
	const unpaid = new Map<string, number>();
	const add = (date: string, days: number) => unpaid.set(date, (unpaid.get(date) ?? 0) + days);
	for (const entry of input.entries.leave_catalog_entry) {
		const row = rows.get(entry.catalog_code);
		// an encashment takes no day off
		if (row === undefined || !sharesPay(row) || entry.encashment === true) continue;
		for (const slot of entry.days ?? []) {
			const lost = (1 - share(row, entry, slot)) / 2;
			if (lost > 0) add(slot.date, lost);
		}
	}
	for (const day of input.work.days) if (day.day_type === 'ABS') add(day.date, 1);
	return unpaid;
};

/** The person's days in a period: their pattern, or the employer's weekdays without one. */
const plannedDays = (
	input: PayrollInput,
	coverage: { from: string; to: string }
): readonly ProjectedDay[] => {
	if (input.projected_days !== undefined) return input.projected_days;
	const off = offDaysOf(input);
	return daysIn(coverage.from, coverage.to).map((date) => ({
		date: date,
		work: isWorkingDay(date, off)
	}));
};

/** What the FIXED arm divides a month by: its number, or its formula worked out for this person and company. */
const divisorOf = (
	{ law, employee, employment, employer }: PayrollInput,
	stated: number | string,
	field: string
): number => {
	if (typeof stated === 'number') return stated;
	const divisor = evaluateNumber(
		stated,
		{ subject: { employee, employment, employer }, lookup: law.constants },
		field
	);
	if (divisor <= 0) throw new LawInvalid({ message: `${field}: must be more than 0.` });
	return divisor;
};

type Proration = NonNullable<PayLaw['settings']['conversions']>['proration'];
/** A 30-day divisor prices every calendar day, so a missed day is one of the month's thirty. */
const dayRateCalendar = (input: PayrollInput): boolean => {
	const day = input.law.settings.conversions?.day;
	return day?.basis === 'FIXED' && divisorOf(input, day.days, 'conversions.day.days') === 30;
};

/** The days a period's share counts, by `conversions.proration`: its calendar days, or the person's own working days. */
export const basisDays = (
	input: PayrollInput,
	coverage: { from: string; to: string },
	basis: Proration
): readonly string[] => {
	const calendar = basis === 'CALENDAR_DAYS' || (basis === 'DAY_RATE' && dayRateCalendar(input));
	return calendar
		? daysIn(coverage.from, coverage.to)
		: plannedDays(input, coverage)
				.filter(({ date, work }) => work && date >= coverage.from && date <= coverage.to)
				.map(({ date }) => date);
};

/**
 * The basis days of the whole month a date falls in: calendar days, or the pattern's working days. Counted from the
 * pattern, since the run's projected days cover only its own window.
 */
const monthBasisCount = (input: PayrollInput, date: string, basis: Proration): number => {
	const ym = date.slice(0, 7);
	const days = daysIn(`${ym}-01`, monthEndOf(ym));
	if (basis === 'CALENDAR_DAYS' || (basis === 'DAY_RATE' && dayRateCalendar(input)))
		return days.length;
	const off = offDaysOf(input);
	return days.filter((day) => isWorkingDay(day, off)).length;
};

/**
 * A missed day is a day of its own month. Attendance runs behind the salary period, so a day missed late last month is
 * deducted here at that month's count of days: as days of this period, its month's count over the day's own.
 */
export const ownMonthWeight = (
	input: PayrollInput,
	coverage: { from: string; to: string },
	basis: Proration,
	date: string
): number => {
	if (date.slice(0, 7) === coverage.from.slice(0, 7)) return 1;
	const own = monthBasisCount(input, date, basis);
	return own <= 0 ? 1 : monthBasisCount(input, coverage.from, basis) / own;
};

/**
 * The share of a period someone is paid for, by the jurisdiction's `conversions.proration`. Joiners, leavers,
 * the unpaid part of leave and ABS all pass through this one rule.
 */
export const paidShare = (
	input: PayrollInput,
	coverage: { from: string; to: string },
	basis: Proration,
	unpaid: ReadonlyMap<string, number>,
	{ day_rate, month_wage }: ReturnType<typeof payBasis>
): number => {
	if (input.full_period_unpaid === true) {
		const preserved = input.full_period_unpaid_paid_holidays ?? 0;
		if (preserved <= 0) return 0;
		const counted = basisDays(input, coverage, basis);
		return counted.length <= 0 ? 0 : Math.min(1, preserved / counted.length);
	}
	const counted = basisDays(input, coverage, basis);
	const unpaidDays = [...unpaid].reduce(
		(total, [date, value]) =>
			total + value * (basis === 'DAY_RATE' ? 1 : ownMonthWeight(input, coverage, basis, date)),
		0
	);
	const lost = unemployedDays(input, counted) + unpaidDays;
	// a missed day takes the statute's day rate, not a share of the period's days (PH 313/261, TW/TH ÷30, etc.)
	if (basis === 'DAY_RATE') {
		// the wage the coverage pays for: a half-month cycle pays half the month, so its day is that half's share
		const periodWage = month_wage / partsOf(input.employer.payment_schedule);
		return periodWage <= 0 ? 1 : Math.min(1, Math.max(0, 1 - (lost * day_rate) / periodWage));
	}
	return counted.length <= 0 ? 1 : Math.min(1, Math.max(0, counted.length - lost) / counted.length);
};

/**
 * The person's ordinary week: the employer's non-working weekdays, unless the contract agrees a different number of
 * usual days a week (a six-day shift, a four-day week); then the contract's week is the one the law counts.
 */
const offDaysOf = (input: PayrollInput): readonly number[] =>
	offDaysFor(input.employment.terms, input.employer);
/** The same of terms and an employer as a roster or a leave check holds them: plain rows. */
export const offDaysFor = (terms: JsonObject, employer: JsonObject): readonly number[] => {
	const schedule = employer.payment_schedule;
	const scheduled =
		isJsonObject(schedule) && Array.isArray(schedule.non_working_weekdays)
			? schedule.non_working_weekdays.filter((day): day is number => typeof day === 'number')
			: [0, 6];
	const stated = terms.normal_days_per_week;
	if (
		typeof stated === 'number' &&
		Number.isInteger(stated) &&
		stated > 0 &&
		stated < 7 &&
		stated !== 7 - scheduled.length
	)
		return [0, 6, 5, 4, 3, 2, 1].slice(0, 7 - stated);
	return scheduled;
};
const weekdays = new Map<string, number>();
export const isWorkingDay = (date: string, off: readonly number[]): boolean => {
	let weekday = weekdays.get(date);
	if (weekday === undefined) {
		weekday = DateTime.getPartUtc(DateTime.makeUnsafe(date), 'weekDay');
		if (weekdays.size >= 4096) weekdays.clear();
		weekdays.set(date, weekday);
	}
	return !off.includes(weekday);
};
/** The contract's rate and the hours it is worked over; ordinary hours are terms, never jurisdiction law. */
export const rateOf = ({ employment: { terms } }: PayrollInput) => {
	const hoursPerDay = amount(terms.normal_hours_per_day, 'terms.normal_hours_per_day');
	if (hoursPerDay <= 0)
		throw new InputMissing({ message: 'terms.normal_hours_per_day must be more than 0.' });
	return {
		amount: terms.rate?.amount ?? 0,
		unit: terms.rate?.unit ?? 'MONTHLY',
		hoursPerDay,
		daysPerWeek: amount(terms.normal_days_per_week, 'terms.normal_days_per_week'),
		weeklyHours: amount(terms.normal_hours_per_week, 'terms.normal_hours_per_week')
	} as const;
};
/**
 * The conversions a jurisdiction sets: its day basis (`CALENDAR_DAYS`, `WORKING_DAYS`, `YEAR` = 52 contract weeks,
 * `YEAR_REST_DAYS` = 365 − 52 rest days, `HOUR` = the hour rate × contract hours, or the FIXED arm's days) and its hour
 * basis (`CONTRACT_HOURS`, `CONTRACT_WEEKLY` = 52 contract weeks, or the FIXED arm's hours). The overtime hour is the
 * employer's `pay_methods.overtime_hour_basis` where it pays more than the jurisdiction's hour.
 */
export const payBasis = (input: PayrollInput, coverage: { from: string; to: string }) => {
	const { amount: rate, unit, hoursPerDay, daysPerWeek, weeklyHours } = rateOf(input);
	const { law } = input;
	const off = offDaysOf(input);
	const ym = coverage.from.slice(0, 7);
	const monthStart = `${ym}-01`;
	const monthEnd = monthEndOf(ym);
	const monthDays = daysIn(monthStart, monthEnd);
	const monthCalendar = monthDays.length;
	const monthWorking = monthDays.filter((date) => isWorkingDay(date, off)).length;
	const sameAsMonth = coverage.from === monthStart && coverage.to === monthEnd;
	const coverageDays = sameAsMonth ? monthDays : daysIn(coverage.from, coverage.to);
	const calendar_days = coverageDays.length;
	const working_days = sameAsMonth
		? monthWorking
		: coverageDays.filter((date) => isWorkingDay(date, off)).length;
	const monthly =
		unit === 'DAILY'
			? rate * monthWorking
			: unit === 'HOURLY'
				? rate * monthWorking * hoursPerDay
				: rate;
	// the wage a day or hour rate divides: the contract salary plus the allowances the law counts in it
	let rated = 0;
	for (const [code, allowance] of Object.entries(input.employment.terms.allowances ?? {}))
		if (law.rated.has(code)) rated += allowance.amount ?? 0;
	const month_wage = monthly + rated;
	const { day, hour } = law.settings.conversions ?? {};
	let hour_rate =
		// a daily or hourly contract's own rate is its day or hour, whatever the jurisdiction's monthly divisor
		unit === 'DAILY'
			? rate / hoursPerDay
			: unit === 'HOURLY'
				? rate
				: hour?.basis === 'FIXED'
					? month_wage / divisorOf(input, hour.hours, 'conversions.hour.hours')
					: hour?.basis === 'CONTRACT_WEEKLY'
						? (month_wage * 12) / (52 * weeklyHours)
						: 0;
	let day_rate =
		unit === 'DAILY'
			? rate
			: unit === 'HOURLY'
				? rate * hoursPerDay
				: day?.basis === 'CALENDAR_DAYS'
					? month_wage / monthCalendar
					: day?.basis === 'YEAR'
						? (month_wage * 12) / (52 * daysPerWeek)
						: day?.basis === 'YEAR_REST_DAYS'
							? (month_wage * 12) / (365 - 52 * (7 - daysPerWeek))
							: day?.basis === 'HOUR'
								? hour_rate * hoursPerDay
								: month_wage /
									(day?.basis === 'FIXED'
										? divisorOf(input, day.days, 'conversions.day.days')
										: monthWorking);
	if (hour_rate === 0 && day_rate !== 0) hour_rate = day_rate / hoursPerDay;
	// the listing rounds the hourly rate to the currency's minor unit before it multiplies hours
	const overtime_hour_rate = round(
		law.rounding,
		input.employer.pay_methods?.overtime_hour_basis === 'CONTRACT_WEEKLY' &&
			unit === 'MONTHLY' &&
			weeklyHours > 0
			? Math.max(hour_rate, (month_wage * 12) / (52 * weeklyHours))
			: hour_rate
	);
	return { month_wage, day_rate, hour_rate, overtime_hour_rate, calendar_days, working_days };
};
/** The contract salary of a period and the basis its share follows. */
export function salaryOf(
	input: PayrollInput,
	coverage: { from: string; to: string },
	precomputedWorkingDays?: number
) {
	const { amount: rate, unit, hoursPerDay } = rateOf(input);
	const workingDays =
		precomputedWorkingDays ??
		(() => {
			const off = offDaysOf(input);
			return daysIn(coverage.from, coverage.to).filter((date) => isWorkingDay(date, off)).length;
		})();
	if (workingDays <= 0) throw new InputMissing({ message: 'Working days must be positive.' });
	const hoursPerMonth = workingDays * hoursPerDay;
	return {
		amount: unit === 'DAILY' ? rate * workingDays : unit === 'HOURLY' ? rate * hoursPerMonth : rate,
		// a day or hour rate pays the days worked; only a salary follows the statute's basis
		basis:
			unit === 'DAILY' || unit === 'HOURLY'
				? 'WORKING_DAYS'
				: input.law.settings.conversions?.proration
	} as const;
}
