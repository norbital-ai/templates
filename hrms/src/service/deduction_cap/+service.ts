import {
	DECIMAL_ZERO,
	addDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { addMonths, isJsonObject } from '../foundation/+service.ts';

/**
 * A jurisdiction's cap on what a month's deductions take from wages (`law.deduction_cap`): no more than `share` of them,
 * or `raised.share` in a month that repays one of `raised.codes` (an approved housing loan). A code in `exempt_codes`
 * never counts: a statutory withholding, a deduction the statute leaves out, the proration that sets the month's wages,
 * a recovery carried in from an exempt final month. `final_pay` says whether a stint's final month is held to the cap
 * too (`capped`) or left to the exit settlement (`exempt`, when absent), as the jurisdiction's statute says. The run
 * reads the same field when it is marked paid; an entry is checked against the wages its contract agrees.
 */
export interface DeductionCap {
	readonly share: number;
	readonly exempt_codes: readonly string[];
	readonly raised?: { readonly share: number; readonly codes: readonly string[] } | undefined;
	readonly final_pay?: 'capped' | 'exempt' | undefined;
}

const isShare = (value: unknown): value is number =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

const isStringArray = (value: unknown): value is readonly string[] =>
	Array.isArray(value) && value.every((item): item is string => typeof item === 'string');

/** Validates a raw JSON value into a `DeductionCap`, or returns `undefined` when absent or invalid. */
export const parseDeductionCap = (value: unknown): DeductionCap | undefined => {
	if (!isJsonObject(value)) return undefined;
	if (!isShare(value.share) || !isStringArray(value.exempt_codes)) return undefined;
	let raised: DeductionCap['raised'];
	if (value.raised !== undefined) {
		if (
			!isJsonObject(value.raised) ||
			!isShare(value.raised.share) ||
			!isStringArray(value.raised.codes)
		)
			return undefined;
		raised = { share: value.raised.share, codes: value.raised.codes };
	}
	let final_pay: DeductionCap['final_pay'];
	if (value.final_pay !== undefined) {
		if (value.final_pay !== 'capped' && value.final_pay !== 'exempt') return undefined;
		final_pay = value.final_pay;
	}
	return {
		share: value.share,
		exempt_codes: value.exempt_codes,
		...(raised === undefined ? {} : { raised }),
		...(final_pay === undefined ? {} : { final_pay })
	};
};

/** One deduction a month takes: its catalogue code and its amount. */
export type MonthDeduction = { readonly code: string; readonly amount: string | number };

/** A month's deductions against its cap: the share that applies, what it allows, what they take, and whether they pass it. */
export type CapReading = {
	readonly share: number;
	readonly limit: number;
	readonly total: number;
	readonly over: boolean;
};

const decimal = (value: string | number): ScaledDecimal =>
	parseDecimalUnsafe(typeof value === 'number' ? String(value) : value);

const cents = (value: ScaledDecimal): number =>
	Number(formatDecimalFixed(value, 2, 'half-from-zero'));

const cmpDesc = (left: string, right: string): number => (left < right ? 1 : left > right ? -1 : 0);

/** The cap a month's deductions meet against `wages`, the month's wages they are taken from. */
export const capReading = (
	cap: DeductionCap,
	wages: number,
	deductions: readonly MonthDeduction[]
): CapReading => {
	const counted = deductions.filter((row) => !cap.exempt_codes.includes(row.code));
	const raised = cap.raised;
	const share =
		raised !== undefined && counted.some((row) => raised.codes.includes(row.code))
			? raised.share
			: cap.share;
	const limit = cents(mulDecimal(decimal(share), decimal(wages)));
	let sum = DECIMAL_ZERO;
	for (const row of counted) sum = addDecimal(sum, decimal(row.amount));
	const total = cents(sum);
	return { share, limit, total, over: total > limit };
};

/** The month (`YYYY-MM`) a dated deduction is taken in. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** A deduction from a stint on a day, under its catalogue code (a loan's, for an instalment). */
export type DatedDeduction = {
	readonly employment_id: string;
	readonly on: string;
	readonly code: string;
	readonly amount: string | number;
};

/**
 * One dated row of a stint's agreed terms: a monthly rate is the wage its months' deductions are capped against. A row
 * is a patch: a rate left empty is unchanged, and one named in `clears` is taken away.
 */
export type AgreedTerms = {
	readonly employment_id: string;
	readonly effective_from: string;
	readonly rate?: { readonly unit: string; readonly amount: number } | null | undefined;
	readonly clears?: readonly string[] | null | undefined;
};

/** An input a write proposes, by its place in the write, with the cap of the law it stands under. */
export type ProposedDeduction = {
	readonly index: number;
	readonly cap: DeductionCap;
	readonly input: DatedDeduction;
};

/** The proposed input whose month passes its cap, and that month's reading. */
export type CapBreach = {
	readonly index: number;
	readonly month: string;
	readonly reading: CapReading;
};

/** The last day of a stint, `null` while it runs on. */
export type StintEnd = { readonly employment_id: string; readonly to: string | null };

/**
 * The first proposed input that takes its stint's month past the cap: the month's other deductions (`stored`, without
 * the proposed ones) and every proposed one, against the cap's share of the monthly wage the terms in force agree. A
 * stint paid by the day or the hour agrees no month and is left to the run, which meets the cap on what it pays; a
 * stint's final month is its final pay, held to the cap only where the law's `final_pay` is `capped` (the run's rule
 * reads the same field), so elsewhere an exit settlement may take more. The server and the forms both decide with this,
 * on rows they have read.
 */
export const firstBreach = (
	proposed: readonly ProposedDeduction[],
	terms: readonly AgreedTerms[],
	stored: readonly DatedDeduction[],
	ends: readonly StintEnd[]
): CapBreach | undefined => {
	const months = new Map<string, ProposedDeduction[]>();
	for (const item of proposed) {
		const key = `${item.input.employment_id}/${monthOf(item.input.on)}`;
		months.set(key, [...(months.get(key) ?? []), item]);
	}
	for (const group of months.values()) {
		const [head] = group;
		if (head === undefined) continue;
		const { employment_id } = head.input;
		const month = monthOf(head.input.on);
		const end = addMonths(`${month}-01`, 1);
		const last = ends.find((row) => row.employment_id === employment_id)?.to ?? null;
		if (head.cap.final_pay !== 'capped' && last !== null && last < end) continue;
		// the rate in force: the newest row that names it or takes it away; a row that changes another term leaves it
		const rate = terms
			.filter(
				(row) =>
					row.employment_id === employment_id &&
					row.effective_from < end &&
					(row.rate != null || (row.clears ?? []).includes('rate'))
			)
			.toSorted((left, right) => cmpDesc(left.effective_from, right.effective_from))[0]?.rate;
		if (rate == null || rate.unit !== 'MONTHLY') continue;
		const reading = capReading(head.cap, rate.amount, [
			...stored.filter((row) => row.employment_id === employment_id && monthOf(row.on) === month),
			...group.map(({ input }) => input)
		]);
		if (reading.over) return { index: head.index, month, reading };
	}
	return undefined;
};

/** What a refusal or a form says of a breach: the month, what it would take, the cap and its share in percent. */
export const breachValues = (breach: CapBreach) => ({
	month: breach.month,
	total: breach.reading.total.toFixed(2),
	limit: breach.reading.limit.toFixed(2),
	percent: String(Math.round(breach.reading.share * 1000) / 10)
});

/** Whether an ad hoc entry of this code takes money off the pay under this law: its quantity, whatever its unit. */
export const adhocDeducts = (
	law: {
		readonly rows: {
			readonly adhoc_catalog: readonly { readonly code?: unknown; readonly direction?: unknown }[];
		};
	},
	code: string
): boolean => law.rows.adhoc_catalog.some((row) => row.code === code && row.direction === 'DEDUCT');
