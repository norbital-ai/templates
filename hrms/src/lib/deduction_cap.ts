import { BigDecimal, Schema } from 'effect';
import type { Law } from '../data/model/jurisdiction/service/law.js';

const Share = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

/**
 * A jurisdiction's cap on what a month's deductions take from wages (`law.deduction_cap`): no more than `share` of them,
 * or `raised.share` in a month that repays one of `raised.codes` (an approved housing loan). A code in `exempt_codes`
 * never counts: a statutory withholding, a deduction the statute leaves out, the proration that sets the month's wages,
 * a recovery carried in from an exempt final month. `final_pay` says whether a stint's final month is held to the cap
 * too (`capped`) or left to the exit settlement (`exempt`, when absent), as the jurisdiction's statute says. The run
 * reads the same field when it is marked paid; an entry is checked against the wages its contract agrees.
 */
export const DeductionCap = Schema.Struct({
	share: Share,
	exempt_codes: Schema.Array(Schema.String),
	raised: Schema.optional(Schema.Struct({ share: Share, codes: Schema.Array(Schema.String) })),
	final_pay: Schema.optional(Schema.Literals(['capped', 'exempt']))
});
export type DeductionCap = typeof DeductionCap.Type;
export const decodeDeductionCap = Schema.decodeUnknownOption(DeductionCap);

/** One deduction a month takes: its catalogue code and its amount. */
export type MonthDeduction = { readonly code: string; readonly amount: string | number };

/** A month's deductions against its cap: the share that applies, what it allows, what they take, and whether they pass it. */
export type CapReading = {
	readonly share: number;
	readonly limit: number;
	readonly total: number;
	readonly over: boolean;
};

const cents = (value: BigDecimal.BigDecimal) =>
	BigDecimal.toNumberUnsafe(BigDecimal.round(value, { scale: 2, mode: 'half-from-zero' }));
const decimal = (value: string | number) =>
	typeof value === 'number'
		? BigDecimal.fromNumberUnsafe(value)
		: BigDecimal.fromStringUnsafe(value);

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
	const limit = cents(BigDecimal.multiply(decimal(share), decimal(wages)));
	const total = cents(BigDecimal.sumAll(counted.map((row) => decimal(row.amount))));
	return { share, limit, total, over: total > limit };
};

/** The month (`YYYY-MM`) a dated deduction is taken in. */
export const monthOf = (day: string): string => day.slice(0, 7);

/** The month after this one (`YYYY-MM`). */
export const nextMonth = (month: string): string => {
	const year = Number(month.slice(0, 4)),
		at = Number(month.slice(5, 7));
	return at === 12 ? `${year + 1}-01` : `${year}-${String(at + 1).padStart(2, '0')}`;
};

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
		const end = `${nextMonth(month)}-01`;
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
			.toSorted((left, right) => right.effective_from.localeCompare(left.effective_from))[0]?.rate;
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
export const adhocDeducts = (law: Law, code: string): boolean =>
	law.rows.adhoc_catalog.some((row) => row.code === code && row.direction === 'DEDUCT');
