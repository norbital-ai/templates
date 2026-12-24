import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { type JsonObject } from '../../../../lib/foundation.js';

export interface PayWindow {
	readonly from: string;
	readonly to: string;
}
interface PayCycle extends PayWindow {
	/** The month (`2026-05`), or the month and its part (`2026-05-2`). */
	readonly key: string;
}

/** The last day of each part but the final one, which runs to the month's end. */
const PARTS: Readonly<Record<string, readonly number[]>> = {
	MONTHLY: [],
	INTEGER_MONTHS: [],
	SEMI_MONTHLY: [15],
	TEN_DAY: [10, 20]
};

/** How many cycles a month of a schedule holds: one where it names no frequency, or one that splits no month. */
export const partsOf = (schedule: JsonObject | undefined): number =>
	(PARTS[String(schedule?.frequency ?? 'MONTHLY')] ?? []).length + 1;

/** The cycles a month holds. A weekly or daily schedule has none yet: it pays through an off-cycle run. */
export const cyclesIn = (schedule: JsonObject, month: string): readonly PayCycle[] => {
	const parts = PARTS[String(schedule.frequency)];
	if (parts === undefined) return [];
	const start = `${month}-01`;
	const last = DateTime.formatIsoDate(DateTime.endOf(DateTime.makeUnsafe(start), 'month'));
	if (parts.length === 0) return [{ key: month, from: start, to: last }];
	const ends = [
		...parts.map((day) =>
			DateTime.formatIsoDate(DateTime.setPartsUtc(DateTime.makeUnsafe(start), { day }))
		),
		last
	];
	return ends.map((to, index) => ({
		key: `${month}-${index + 1}`,
		from:
			index === 0
				? start
				: DateTime.formatIsoDate(
						DateTime.add(DateTime.makeUnsafe(ends[index - 1] ?? start), { days: 1 })
					),
		to
	}));
};

/** Every cycle of a schedule from one to another, both included, by their keys. */
export const cyclesThrough = (schedule: JsonObject, from: string, to: string) => {
	const cycles: PayCycle[] = [];
	for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = nextMonth(month))
		cycles.push(...cyclesIn(schedule, month).filter(({ key }) => key >= from && key <= to));
	return cycles;
};
export const nextMonth = (month: string) => {
	const [year = 0, at = 1] = month.split('-').map(Number);
	return at === 12 ? `${year + 1}-01` : `${month.slice(0, 5)}${String(at + 1).padStart(2, '0')}`;
};

/** An on-cycle run is closed once its cycle has begun: a cycle wholly ahead has no day to pay yet. */
export const cycleStarted = (cycle: { readonly from: string }, today: string): boolean =>
	cycle.from <= today;

export const cycleOf = (schedule: JsonObject, key: string): PayCycle | undefined =>
	cyclesIn(schedule, key.slice(0, 7)).find((cycle) => cycle.key === key);

/** The cycle holding a day. */
export const cycleOn = (schedule: JsonObject, day: string): PayCycle | undefined =>
	cyclesIn(schedule, day.slice(0, 7)).find((cycle) => cycle.from <= day && day <= cycle.to);

/**
 * The day a cycle pays: its `pay_days` entry, kept inside its month and moved off the non-working days. None when the
 * schedule moves it off them and every weekday is non-working.
 */
export const payDateOf = (schedule: JsonObject, key: string): PlainDate | undefined => {
	const days = Array.isArray(schedule.pay_days) ? schedule.pay_days : [];
	const part = Number(key.slice(8) || 1);
	const day = Number(days[part - 1] ?? days.at(-1) ?? 0);
	const first = key.slice(0, 7);
	const end = DateTime.formatIsoDate(DateTime.endOf(DateTime.makeUnsafe(`${first}-01`), 'month'));
	const wanted =
		day > 0
			? DateTime.formatIsoDate(DateTime.setPartsUtc(DateTime.makeUnsafe(`${first}-01`), { day }))
			: end;
	let date = wanted > end ? end : wanted;
	const off = Array.isArray(schedule.non_working_weekdays) ? schedule.non_working_weekdays : [];
	const step = schedule.business_day === 'PREVIOUS' ? -1 : schedule.business_day === 'NEXT' ? 1 : 0;
	for (
		let moved = 0;
		step !== 0 && off.includes(DateTime.getPartUtc(DateTime.makeUnsafe(date), 'weekDay'));
		moved++
	) {
		// seven days hold every weekday: none of them works
		if (moved === 6) return undefined;
		date = DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(date), { days: step }));
	}
	return PlainDate.unsafe(date);
};

/**
 * The attendance a cycle pays. A cutoff of 1 attends the salary days; a later one attends from last month's cutoff to
 * the day before this one, and a cycle that is part of a month (a half, or ten days) attends the part before it.
 */
export const attendanceOf = (schedule: JsonObject, salary: PayWindow): PayWindow => {
	const day = Number(schedule.pay_cutoff_day ?? 1);
	if (day <= 1) return salary;
	if ((PARTS[String(schedule.frequency)] ?? []).length > 0) {
		const to = DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(salary.from), { days: -1 }));
		const cycle = cycleOn(schedule, to);
		return cycle === undefined ? salary : { from: cycle.from, to: cycle.to };
	}
	const cutoff = DateTime.setPartsUtc(DateTime.makeUnsafe(salary.from), { day });
	return {
		from: DateTime.formatIsoDate(DateTime.subtract(cutoff, { months: 1 })),
		to: DateTime.formatIsoDate(DateTime.subtract(cutoff, { days: 1 }))
	};
};
