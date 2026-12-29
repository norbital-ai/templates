import { BigDecimal, DateTime, Duration, Option } from 'effect';
import { isJsonObject, Refusal, type JsonObject } from '../../../../service/foundation/+service.js';
import { objectValue, valueText } from '../../../../service/foundation/+service.js';
import type { DayType } from './roster_warnings.js';
export interface TimeSpan {
	readonly start: number;
	readonly end: number;
}
const clockMinute = (time: unknown): number | null =>
	typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)
		? Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
		: null;

/** Planned work in local clock minutes from midnight on the shift date.
 * Subtract the union of unpaid breaks, clipped to the shift. Payroll converts the
 * remaining boundaries to instants in the company's zone after this step. */
export function shiftClockSpans(variant: JsonObject): readonly TimeSpan[] | null {
	const start = clockMinute(variant.start_time);
	const finish = clockMinute(variant.end_time);
	if (start === null || finish === null) return null;
	const end = finish + (variant.ends_next_day === true ? 1440 : 0);
	const breaks: TimeSpan[] = [];
	for (const pause of Array.isArray(variant.breaks) ? variant.breaks : []) {
		if (!isJsonObject(pause) || pause.paid === true) continue;
		const from = clockMinute(pause.start_time);
		const to = clockMinute(pause.end_time);
		if (from === null || to === null || from === to) continue;
		const until = to + (to < from ? 1440 : 0);
		const next = until <= start && end >= 1440 ? 1440 : 0;
		const left = Math.max(start, from + next);
		const right = Math.min(end, until + next);
		if (left < right) breaks.push({ start: left, end: right });
	}
	const spans: TimeSpan[] = [];
	let cursor = start;
	for (const pause of breaks.sort((a, b) => a.start - b.start)) {
		if (pause.start > cursor) spans.push({ start: cursor, end: pause.start });
		cursor = Math.max(cursor, pause.end);
	}
	if (cursor < end) spans.push({ start: cursor, end });
	return spans;
}

/** The same nominal length for the contract check and the roster board. */
export const plannedShiftMinutes = (variant: unknown): number | null => {
	if (!isJsonObject(variant)) return null;
	if (variant.day_type !== 'WORK') return 0;
	const spans = shiftClockSpans(variant);
	if (spans === null)
		return typeof variant.untimed_hours === 'number'
			? Math.round(variant.untimed_hours * 60)
			: null;
	return spans.reduce((total, span) => total + span.end - span.start, 0);
};

// an instant is a stored ISO text with its offset, or the epoch milliseconds a run already worked out
const instant = (value: unknown): number => {
	if (typeof value === 'number' && Number.isFinite(value)) return value;
	const made =
		typeof value === 'string' && /(Z|[+-]\d{2}:\d{2})$/.test(value)
			? DateTime.make(value)
			: Option.none();
	if (Option.isNone(made))
		throw new Refusal({
			message: 'An interval requires actual instants with explicit UTC offsets.'
		});
	return DateTime.toEpochMillis(made.value);
};
export const elapsedMinutes = (start: unknown, end: unknown): number => {
	const a = instant(start),
		b = instant(end);
	if (b < a) throw new Refusal({ message: 'An interval ends before it starts.' });
	return Duration.toMinutes(Duration.millis(b - a));
};
// rows are decoded once where they are read: here only their shape is checked
const rowsOf = (value: unknown): readonly JsonObject[] => {
	if (value == null) return [];
	if (!Array.isArray(value) || !value.every(isJsonObject))
		throw new Refusal({ message: 'Work intervals must be a list of intervals.' });
	return value;
};
export function intervalSpans(value: unknown, as_of?: unknown): readonly TimeSpan[] {
	let previousEnd = -Infinity;
	return rowsOf(value)
		.toSorted((a, b) => instant(a.start) - instant(b.start))
		.flatMap((row) => {
			const start = instant(row.start),
				end = instant(row.end ?? as_of);
			if (end < start || (end === start && row.end != null) || start < previousEnd)
				throw new Refusal({ message: 'Work intervals must be positive and nonoverlapping.' });
			previousEnd = end;
			const breaks = rowsOf(row.breaks)
				.map((b) => ({ start: instant(b.start), end: instant(b.end) }))
				.toSorted((a, b) => a.start - b.start);
			if (
				row.break_minutes != null &&
				(typeof row.break_minutes !== 'number' ||
					!Number.isFinite(row.break_minutes) ||
					row.break_minutes < 0 ||
					row.break_minutes !==
						BigDecimal.toNumberUnsafe(
							BigDecimal.sumAll(
								breaks.map((b) =>
									BigDecimal.fromNumberUnsafe(Duration.toMinutes(Duration.millis(b.end - b.start)))
								)
							)
						))
			)
				throw new Refusal({
					message: 'A break total must equal its original dated break intervals.'
				});
			let from = start;
			const result: TimeSpan[] = [];
			for (const pause of breaks) {
				if (pause.start < from || pause.end <= pause.start || pause.end > end)
					throw new Refusal({ message: 'Breaks must be nonoverlapping and inside the interval.' });
				if (pause.start > from) result.push({ start: from, end: pause.start });
				from = pause.end;
			}
			if (from < end) result.push({ start: from, end });
			return result;
		});
}
export const intervalMinutes = (value: unknown, as_of?: unknown): number =>
	BigDecimal.toNumberUnsafe(
		BigDecimal.sumAll(
			intervalSpans(value, as_of).map((s) =>
				BigDecimal.fromNumberUnsafe(Duration.toMinutes(Duration.millis(s.end - s.start)))
			)
		)
	);
export const spanMinutes = (spans: readonly TimeSpan[]): number =>
	spans.reduce(
		(total, span) => total + Duration.toMinutes(Duration.millis(span.end - span.start)),
		0
	);

export const closedSpans = (value: unknown) =>
	intervalSpans(
		Array.isArray(value) ? value.filter((row) => isJsonObject(row) && row.end != null) : []
	);

/**
 * A rostered day as a run reads it, and so as the roster board shows it. Only a closed clock counts: a clock-in never
 * clocked out is no attendance. A planned work day with no closed clock is an absence, unless a holiday of the
 * person's or a leave slot of any length falls on it.
 */
export const dayReading = (day: {
	readonly plan: DayType;
	/** The day's `actual_worked_intervals`, as stored. */
	readonly intervals: unknown;
	readonly holiday: boolean;
	readonly leave: boolean;
}) => {
	const clock = closedSpans(day.intervals);
	return {
		clock,
		absent: day.plan === 'WORK' && clock.length === 0 && !day.holiday && !day.leave
	};
};

/** A roster day's type as a run reads it: its shift's, and a day with no shift is a working day. */
export const dayTypeOf = (type: unknown): DayType =>
	type === 'REST' || type === 'OFF' || type === 'ABS' ? type : 'WORK';

// everyone on one shift shares its instants, and a night window's edges: a run works each out once
const clocks = new Map<string, number>();
/** `date` + clock time in an IANA zone, as epoch milliseconds. */
export const clockAt = (date: string, time: string, zone: string) => {
	const key = `${zone} ${date} ${time}`;
	const held = clocks.get(key);
	if (held !== undefined) return held;
	if (!/^\d{2}:\d{2}$/.test(time))
		throw new Refusal({ message: 'A local clock window requires HH:mm.' });
	const parsed = DateTime.makeZoned(`${date}T${time}:00`, {
		timeZone: zone,
		adjustForTimeZone: true,
		disambiguation: 'compatible'
	});
	if (Option.isNone(parsed))
		throw new Refusal({ message: 'The local clock window cannot resolve its time zone.' });
	const found = DateTime.toEpochMillis(parsed.value);
	if (clocks.size >= 20_000) clocks.clear();
	clocks.set(key, found);
	return found;
};
export function clockWindowMinutes(
	value: unknown,
	zone: string,
	start_time: string,
	end_time: string,
	as_of?: unknown
): number {
	let total = 0;
	for (const span of intervalSpans(value, as_of)) {
		const last = DateTime.formatIsoDate(DateTime.makeZonedUnsafe(span.end, { timeZone: zone }));
		let day = DateTime.subtract(
			DateTime.removeTime(DateTime.makeZonedUnsafe(span.start, { timeZone: zone })),
			{ days: 1 }
		);
		for (
			let count = 0, date = DateTime.formatIsoDate(day);
			date <= last;
			day = DateTime.add(day, { days: 1 }), date = DateTime.formatIsoDate(day), count++
		) {
			if (count > 370) throw new Refusal({ message: 'Split intervals spanning more than a year.' });
			const start = clockAt(date, start_time, zone),
				end = clockAt(
					start_time < end_time ? date : DateTime.formatIsoDate(DateTime.add(day, { days: 1 })),
					end_time,
					zone
				);
			total += Duration.toMinutes(
				Duration.millis(Math.max(0, Math.min(span.end, end) - Math.max(span.start, start)))
			);
		}
	}
	return total;
}
export function dateWeekday(value: string): number {
	const day = DateTime.make(value);
	if (Option.isNone(day) || DateTime.formatIsoDate(day.value) !== value)
		throw new Refusal({ message: 'A weekday requires an actual calendar date.' });
	return DateTime.getPartUtc(day.value, 'weekDay');
}
export function addWorkingDays(
	value: string,
	count: number,
	holidays: readonly unknown[],
	rest: readonly number[],
	working_dates: readonly string[] = []
): string {
	if (
		!Option.exists(DateTime.make(value), (d) => DateTime.formatIsoDate(d) === value) ||
		!Number.isInteger(count) ||
		Math.abs(count) > 1000 ||
		(new Set(rest).size === 7 && working_dates.length === 0) ||
		rest.some((n) => !Number.isInteger(n) || n < 0 || n > 6)
	)
		throw new Refusal({
			message:
				'Working-day offsets require an explicit reachable calendar and bounded integer count.'
		});
	const dates = new Set(
		holidays.map((h) => (typeof h === 'string' ? h : valueText(objectValue(h), 'date')))
	);
	const working = new Set(working_dates);
	if (
		working_dates.some(
			(date) => !Option.exists(DateTime.make(date), (d) => DateTime.formatIsoDate(d) === date)
		)
	)
		throw new Refusal({ message: 'Working-date exceptions require actual dates.' });
	let day: string = value,
		remaining = Math.abs(count);
	for (let seen = 0; remaining > 0; seen++) {
		if (seen > 10000)
			throw new Refusal({ message: 'The business calendar cannot reach its deadline.' });
		day = DateTime.formatIsoDate(
			DateTime.add(DateTime.makeUnsafe(day), { days: count < 0 ? -1 : 1 })
		);
		if (working.has(day) || (!rest.includes(dateWeekday(day)) && !dates.has(day))) remaining--;
	}
	return day;
}

/**
 * The published holidays observed on a day. One that names a person and the date it replaces is where that person keeps
 * the holiday: the date it replaces is an ordinary day of theirs.
 */
export function holidaysForDay<Holiday extends JsonObject>(
	day: string,
	data: {
		readonly holidays: readonly Holiday[];
		readonly holidays_by_date?: ReadonlyMap<string, readonly Holiday[]>;
		readonly roster_day_types?: Readonly<Record<string, string>>;
		/** Whose day it is: a holiday naming a person is theirs alone. */
		readonly employee?: string | undefined;
	}
): readonly Holiday[] {
	const candidates =
		data.holidays_by_date !== undefined ? (data.holidays_by_date.get(day) ?? []) : data.holidays;
	const theirs = (holiday: Holiday) =>
		holiday.employee_id != null && String(holiday.employee_id) === data.employee;
	const observed = candidates.filter(
		(holiday) =>
			holiday.date === day &&
			holiday.published_at != null &&
			(holiday.employee_id == null || theirs(holiday)) &&
			(holiday.given_to !== 'ONLY_IF_OFF_ON_REPLACED_DATE' ||
				data.roster_day_types?.[String(holiday.replaces)] !== 'WORK')
	);
	const moved =
		observed.length > 0 &&
		data.holidays.some(
			(holiday) => theirs(holiday) && holiday.published_at != null && holiday.replaces === day
		);
	return moved ? observed.filter(theirs) : observed;
}

const WEEKDAYS = [
	'SUNDAY',
	'MONDAY',
	'TUESDAY',
	'WEDNESDAY',
	'THURSDAY',
	'FRIDAY',
	'SATURDAY'
] as const;
/**
 * The shift a pattern gives a day, whatever the pattern's own dates: a weekly pattern its weekday's, with no first day
 * needed; a rotation the day counted from its first, and with none it has no day to count from (null: no shift).
 */
export const patternShiftId = (
	pattern: { readonly pattern?: unknown; readonly effective_range?: unknown },
	date: string
): string | null => {
	const cycle = objectValue(pattern.pattern);
	const rotation = Array.isArray(cycle.cycle) ? cycle.cycle : [];
	const from = isJsonObject(pattern.effective_range)
		? String(pattern.effective_range.from ?? '')
		: '';
	let shiftId: unknown = null;
	if (isJsonObject(cycle.days)) shiftId = cycle.days[WEEKDAYS[dateWeekday(date)] ?? 'SUNDAY'];
	else if (rotation.length > 0 && from !== '') {
		const span = Duration.toDays(
			DateTime.distance(DateTime.makeUnsafe(from), DateTime.makeUnsafe(date))
		);
		shiftId = objectValue(
			rotation[((span % rotation.length) + rotation.length) % rotation.length]
		).shift_definition_id;
	}
	return typeof shiftId === 'string' && shiftId !== '' ? shiftId : null;
};
