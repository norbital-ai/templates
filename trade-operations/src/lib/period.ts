import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Schema } from 'effect';
import { addDays } from './quantities.js';

/** The first day of `day`'s month, or of the month `shift` months from it. */
export const firstOfMonth = (day: PlainDate, shift = 0) =>
	PlainDate.unsafe(
		DateTime.formatIsoDateUtc(
			DateTime.add(DateTime.makeUnsafe(`${day.slice(0, 7)}-01`), { months: shift })
		)
	);
const monday = (day: PlainDate) =>
	addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/** How long a period is: a list or report steps through its days by one of these. */
export const steps = ['day', 'week', 'month', 'year'] as const;
export type PeriodStep = (typeof steps)[number];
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

/** What a period is chosen by: every day, or one of the steps. */
export const periodSteps = ['all', ...steps] as const;
/** Every day (`all`), or the step holding `on`; with `on` null, the one holding today, whichever day that is. */
export const Period = Schema.Struct({
	step: Schema.Literals(periodSteps),
	on: Schema.NullOr(
		Schema.declare(
			(value): value is PlainDate => typeof value === 'string' && PlainDate.parse(value) === value
		)
	)
});
export type Period = typeof Period.Type;
/** The period's first day and the day after its last; `null` for every day. */
export const periodRange = ({ step, on }: Period, today: PlainDate) =>
	step === 'all' ? null : stepRange(step, on ?? today);
/** The period before (`-1`) or after (`1`): the one holding the day before its first, or the day after its last. */
export function shiftPeriod(period: Period, today: PlainDate, by: -1 | 1): Period {
	if (period.step === 'all') return period;
	const held = stepRange(period.step, period.on ?? today);
	return {
		...period,
		on: by < 0 ? stepRange(period.step, addDays(held.from, -1)).from : held.until
	};
}
