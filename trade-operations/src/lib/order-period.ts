import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Schema } from 'effect';
import { addDays } from './quantities.js';

export const spans = ['all', 'day', 'week', 'month', 'range'] as const;
/** The days a list shows: all, the day, week or month holding `on`, or the range from `on` to `to`, both with it. */
export const OrderPeriod = Schema.Struct({
	span: Schema.Literals(spans),
	on: Schema.NullOr(Schema.String),
	to: Schema.optionalKey(Schema.String)
});
export type OrderPeriod = typeof OrderPeriod.Type;

const firstOfMonth = (day: PlainDate, shift = 0) =>
	PlainDate.unsafe(
		DateTime.formatIsoDateUtc(
			DateTime.add(DateTime.makeUnsafe(`${day.slice(0, 7)}-01`), { months: shift })
		)
	);
const monday = (day: PlainDate) =>
	addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** How long a period is: a report steps through its days by one of these. */
export const steps = ['day', 'week', 'month', 'year'] as const;
export const PeriodStep = Schema.Literals(steps);
export type PeriodStep = typeof PeriodStep.Type;
/** The first day of the step holding `on`, and the day after its last. */
export function stepRange(step: PeriodStep, on: PlainDate) {
	switch (step) {
		case 'day':
			return { from: on, until: addDays(on, 1) };
		case 'week':
			return { from: monday(on), until: addDays(monday(on), 7) };
		case 'month':
			return { from: firstOfMonth(on), until: firstOfMonth(on, 1) };
		case 'year':
			return {
				from: PlainDate.unsafe(`${on.slice(0, 4)}-01-01`),
				until: PlainDate.unsafe(`${Number(on.slice(0, 4)) + 1}-01-01`)
			};
	}
}
const dayOf = (text: string | null | undefined) =>
	text == null ? undefined : PlainDate.parse(text);
/** The period's first day and the day after its last, or `null` for every order. */
export const periodRange = (period: OrderPeriod, today: PlainDate) => {
	if (period.span === 'all') return null;
	const on = dayOf(period.on) ?? today;
	if (period.span !== 'range') return stepRange(period.span, on);
	const to = dayOf(period.to) ?? on;
	return { from: on, until: addDays(to < on ? on : to, 1) };
};
/** As many days earlier (`-1`) or later (`1`); a month is followed by the next month. */
export function shiftPeriod(period: OrderPeriod, today: PlainDate, by: -1 | 1): OrderPeriod {
	const range = periodRange(period, today);
	if (range === null) return period;
	if (period.span === 'month') return { ...period, on: firstOfMonth(range.from, by) };
	const days = by * PlainDate.diffDays(range.until, range.from);
	return {
		...period,
		on: addDays(range.from, days),
		...(period.span === 'range' ? { to: addDays(range.until, days - 1) } : {})
	};
}
