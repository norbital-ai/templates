import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Schema } from 'effect';
import { addDays } from './stock-on-hand.js';

export const spans = ['all', 'day', 'week', 'month'] as const;
/** Which sales orders the list shows, by the day each was created: all, or the day, week or month holding `on`. */
export const OrderPeriod = Schema.Struct({
	span: Schema.Literals(spans),
	on: Schema.NullOr(Schema.String)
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

/** A period that always names its days: what a report counts. */
export const DatedPeriod = Schema.Struct({
	span: Schema.Literals(['day', 'week', 'month']),
	on: Schema.NullOr(Schema.String)
});
export type DatedPeriod = typeof DatedPeriod.Type;

/** The period's first day and the day after its last. */
export function datedRange(period: DatedPeriod, today: PlainDate) {
	const on = (period.on === null ? undefined : PlainDate.parse(period.on)) ?? today;
	switch (period.span) {
		case 'day':
			return { from: on, until: addDays(on, 1) };
		case 'week':
			return { from: monday(on), until: addDays(monday(on), 7) };
		case 'month':
			return { from: firstOfMonth(on), until: firstOfMonth(on, 1) };
	}
}
/** The period's first day and the day after its last, or `null` for every order. */
export const periodRange = (period: OrderPeriod, today: PlainDate) =>
	period.span === 'all' ? null : datedRange({ span: period.span, on: period.on }, today);
/** The same span one earlier (`-1`) or later (`1`). */
export function shiftPeriod(period: OrderPeriod, today: PlainDate, by: -1 | 1): OrderPeriod {
	const range = periodRange(period, today);
	if (range === null) return period;
	if (period.span === 'month') return { ...period, on: firstOfMonth(range.from, by) };
	return { ...period, on: addDays(range.from, by * (period.span === 'week' ? 7 : 1)) };
}
