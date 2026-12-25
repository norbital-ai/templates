import { Schema } from 'effect';
import { PayslipBreakdown, RECOVERY } from '../../payroll_run/service/payslip_breakdown.js';

/** The pay items a form leaves out, named like a box so that every item is placed on purpose. */
export const LEFT_OUT = 'left_out';

/** What a law's duty says of its yearly form (its `lookup`): the year a payment counts in, and the box each pay item goes in. */
export const FormRules = Schema.Struct({
	/**
	 * A payment counts in the year it was earned for (`PERIOD`), in the year it was paid (`PAY_DATE`), or in the year it
	 * was due (`DUE_DATE`): then what a run puts right of an earlier month counts on that month's pay date.
	 */
	year_of: Schema.Literals(['PERIOD', 'PAY_DATE', 'DUE_DATE']),
	/** Each box's pay items, named by code or, for every other item of a kind, by the kind (`allowance_catalog`). */
	boxes: Schema.Record(Schema.String, Schema.Array(Schema.String)),
	/** Where what is paid for an earlier year goes, by the box it would otherwise go in. */
	earlier_years: Schema.optional(Schema.Record(Schema.String, Schema.String)),
	/** What some items may come to together in a year; the rest goes in the box `above`. */
	limits: Schema.optional(
		Schema.Array(
			Schema.Struct({
				items: Schema.Array(Schema.String),
				up_to: Schema.Number,
				above: Schema.String
			})
		)
	)
});
export type FormRules = typeof FormRules.Type;

/** One saved payslip, with the period and pay date of its run. */
export type PaidSlip = {
	readonly employee_id: string;
	readonly period: string;
	readonly pay_date: string;
	readonly breakdown: unknown;
	/** The pay date of an earlier period of the same pay group. */
	readonly paid_on?: (period: string) => string | undefined;
	/** The periods whose pay goes on another form: a fee, on the form of a year's wages. */
	readonly leaves_out?: (period: string) => boolean;
};

/** One pay item of a person in a box, month by month. A deduction is below zero. */
export const BoxItem = Schema.Struct({
	box: Schema.String,
	code: Schema.String,
	label: Schema.String,
	months: Schema.Array(Schema.Number)
});
export type BoxItem = typeof BoxItem.Type;

/** Each person's items for the year, and the items the law gives no box. */
export type YearReturn = {
	readonly people: ReadonlyMap<string, readonly BoxItem[]>;
	readonly unplaced: readonly string[];
};

export const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
export const cents = (value: number): number => Math.round(value * 100) / 100;
const sum = (values: readonly number[]): number => values.reduce((all, value) => all + value, 0);

/** What a person's items come to in a box. */
export const boxTotal = (items: readonly BoxItem[], box: string): number =>
	cents(sum(items.filter((item) => item.box === box).flatMap((item) => item.months)));

/** The day a payslip counts on under these rules: what decides its year and month. */
export const countedOn = (rules: FormRules, slip: Pick<PaidSlip, 'period' | 'pay_date'>): string =>
	rules.year_of === 'PERIOD' ? slip.period : slip.pay_date;

/** What is above a yearly limit, taken from the latest months first. */
const withinLimits = (
	items: readonly BoxItem[],
	limits: NonNullable<FormRules['limits']>
): readonly BoxItem[] =>
	limits.reduce<readonly BoxItem[]>((held, limit) => {
		const capped = held.filter((item) => limit.items.includes(item.code));
		let over = cents(sum(capped.flatMap((item) => item.months)) - limit.up_to);
		if (over <= 0) return held;
		return held.flatMap((item) => {
			if (!capped.includes(item) || over <= 0) return [item];
			const kept = [...item.months];
			const moved = item.months.map(() => 0);
			for (let month = kept.length - 1; month >= 0 && over > 0; month--) {
				const part = Math.min(Math.max(0, kept[month] ?? 0), over);
				kept[month] = cents((kept[month] ?? 0) - part);
				moved[month] = part;
				over = cents(over - part);
			}
			return [
				{ ...item, months: kept },
				{ ...item, box: limit.above, months: moved }
			];
		});
	}, items);

/** A year's return: every pay item of every payslip that counts in the year, in the box the law gives it. */
export const yearReturn = (
	rules: FormRules,
	slips: readonly PaidSlip[],
	year: string
): YearReturn => {
	const boxOf = new Map(
		Object.entries(rules.boxes).flatMap(([box, items]) => items.map((item) => [item, box] as const))
	);
	const unplaced = new Set<string>();
	const people = new Map<string, Map<string, BoxItem>>();
	for (const slip of slips) {
		const date = countedOn(rules, slip);
		const held = people.get(slip.employee_id) ?? new Map<string, BoxItem>();

		for (const line of Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown).lines) {
			// what is carried to the next payslip is no pay of its own
			if (
				(line.party !== 'EMPLOYEE' && !boxOf.get(line.code)?.startsWith('employer_')) ||
				line.code === RECOVERY
			)
				continue;
			const earned = line.back_pay_period ?? line.period ?? slip.period;
			if (slip.leaves_out?.(earned)) continue;
			// A correction carries its original period. A newly agreed back payment is assessed in the signing period.
			const on =
				line.period === undefined || rules.year_of === 'PAY_DATE'
					? date
					: rules.year_of === 'PERIOD'
						? line.period
						: (slip.paid_on?.(line.period) ?? date);
			if (on.slice(0, 4) !== year) continue;
			const month = Number(on.slice(5, 7)) - 1;
			people.set(slip.employee_id, held);
			const own = boxOf.get(line.code) ?? boxOf.get(line.source);
			if (own === undefined) {
				unplaced.add(line.label);
				continue;
			}
			const box = (earned.slice(0, 4) < year ? rules.earlier_years?.[own] : undefined) ?? own;
			const key = `${box}/${line.source}/${line.code}`;
			const item = held.get(key) ?? {
				box,
				code: line.code,
				label: line.label,
				months: Array.from({ length: 12 }, () => 0)
			};
			const amount = line.direction === 'DEDUCT' ? -line.amount : line.amount;
			held.set(key, {
				...item,
				months: item.months.map((value, at) => (at === month ? cents(value + amount) : value))
			});
		}
	}
	return {
		people: new Map(
			[...people].map(([person, items]) => [
				person,
				withinLimits([...items.values()], rules.limits ?? [])
			])
		),
		unplaced: [...unplaced].toSorted()
	};
};
