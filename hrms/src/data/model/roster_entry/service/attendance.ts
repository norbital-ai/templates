import { DateTime, Duration } from 'effect';
import type { JsonObject } from '../../../../lib/contracts.js';
import { isWorkingDay, offDaysFor } from '../../payroll_run/service/engine.js';
import { addDays, isJsonObject } from '../../../../lib/foundation.js';
import { covers } from '../../../../lib/dated.js';
import { objectValue, valueText } from '../../../../lib/reads.js';
import type { PayWindow } from '../../payroll_run/service/pay_cycle.js';
import { clockAt, dateWeekday, intervalSpans, shiftClockSpans } from './time_evidence.js';

/** The planned shift for one roster day, or an untimed/non-work day. */
export function scheduled(
	row: JsonObject,
	data: { readonly zone: string; readonly shift?: JsonObject }
): {
	readonly spans: readonly { readonly start: number; readonly end: number }[];
	readonly day_type: 'WORK' | 'REST' | 'OFF' | 'ABS';
	readonly untimed: number;
} {
	const variant = data.shift === undefined ? null : objectValue(data.shift.variant);
	const dayType = row.day_type ?? variant?.day_type;
	const day_type: 'WORK' | 'REST' | 'OFF' | 'ABS' =
		dayType === 'REST' || dayType === 'OFF' || dayType === 'ABS' ? dayType : 'WORK';
	if (day_type !== 'WORK') return { spans: [], day_type, untimed: 0 };
	const untimed = typeof variant?.untimed_hours === 'number' ? variant.untimed_hours : 0;
	if (variant == null || variant.start_time == null || variant.end_time == null)
		return { spans: [], day_type, untimed };
	const date = valueText(row, 'work_date');
	const planned = shiftClockSpans(variant);
	if (planned === null) return { spans: [], day_type, untimed };
	const next = variant.ends_next_day === true ? addDays(date, 1) : date;
	const boundary = (minute: number) => {
		const at = minute % 1440;
		const time =
			String(Math.floor(at / 60)).padStart(2, '0') + ':' + String(at % 60).padStart(2, '0');
		return clockAt(minute >= 1440 ? next : date, time, data.zone);
	};
	const spans = planned.map(({ start, end }) => ({ start: boundary(start), end: boundary(end) }));
	return { spans, day_type, untimed };
}

interface Span {
	readonly start: number;
	readonly end: number;
}

/** Where two sets of spans overlap. */
const overlapSpans = (a: readonly Span[], b: readonly Span[]): readonly Span[] =>
	a.flatMap((left) =>
		b.flatMap((right) => {
			const start = Math.max(left.start, right.start);
			const end = Math.min(left.end, right.end);
			return end > start ? [{ start, end }] : [];
		})
	);

const spanMinutes = (spans: readonly Span[]): number =>
	spans.reduce(
		(total, span) => total + Duration.toMinutes(Duration.millis(span.end - span.start)),
		0
	);

/**
 * What the clock awards of planned overtime: the planned minutes the clock covers, to the minute. A clock-out at 17:59
 * pays until 17:59; time outside the plan never counts. The law pays overtime worked, with no rounding unit.
 */
export const awardedMinutes = (planned: readonly Span[], clock: readonly Span[]): number =>
	spanMinutes(overlapSpans(planned, clock));

/**
 * The shift spans a worker is expected to work on a day, accounting for half-day or full-day leave.
 * On a standard two-part shift separated by one unpaid break, AM leave covers the first part and PM leave covers the
 * second; otherwise half-day leave splits the shift's net work duration in half.
 */
export const expectedShiftSpans = (
	spans: readonly Span[],
	amLeave: boolean,
	pmLeave: boolean
): readonly Span[] => {
	if (amLeave && pmLeave) return [];
	if (!amLeave && !pmLeave) return spans;
	if (spans.length === 2 && spans[0] !== undefined && spans[1] !== undefined)
		return pmLeave ? [spans[0]] : [spans[1]];
	const totalMs = spans.reduce((total, span) => total + (span.end - span.start), 0);
	if (totalMs <= 0) return [];
	const halfMs = totalMs / 2;
	const out: Span[] = [];
	let seen = 0;
	for (const span of spans) {
		const len = span.end - span.start;
		if (pmLeave) {
			if (seen >= halfMs) break;
			const take = Math.min(len, halfMs - seen);
			if (take > 0) out.push({ start: span.start, end: span.start + take });
		} else if (seen + len > halfMs) {
			const skip = Math.max(0, halfMs - seen);
			out.push({ start: span.start + skip, end: span.end });
		}
		seen += len;
	}
	return out;
};

/** Index published holidays by `date` once per run so day lookups stay O(1). */
function indexHolidays(
	holidays: readonly JsonObject[]
): ReadonlyMap<string, readonly JsonObject[]> {
	const byDate = new Map<string, JsonObject[]>();
	for (const holiday of holidays) {
		if (holiday.published_at == null || typeof holiday.date !== 'string') continue;
		const bucket = byDate.get(holiday.date);
		if (bucket === undefined) byDate.set(holiday.date, [holiday]);
		else bucket.push(holiday);
	}
	return byDate;
}

/** The published holidays observed on a day. */
export function holidaysForDay(
	day: string,
	data: {
		readonly holidays: readonly JsonObject[];
		readonly holidays_by_date?: ReadonlyMap<string, readonly JsonObject[]>;
		readonly roster_day_types?: Readonly<Record<string, string>>;
		/** Whose day it is: a holiday naming a person is theirs alone. */
		readonly employee?: string | undefined;
	}
): readonly JsonObject[] {
	const candidates =
		data.holidays_by_date !== undefined ? (data.holidays_by_date.get(day) ?? []) : data.holidays;
	return candidates.filter(
		(holiday) =>
			holiday.date === day &&
			holiday.published_at != null &&
			(holiday.employee_id == null || String(holiday.employee_id) === data.employee) &&
			(holiday.given_to !== 'ONLY_IF_OFF_ON_REPLACED_DATE' ||
				data.roster_day_types?.[String(holiday.replaces)] !== 'WORK')
	);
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
/** What says how a stint's days are planned: the pay group's schedule as its employer, and the company's shifts and patterns by id. */
type Plan = {
	readonly employer: JsonObject;
	readonly shifts: ReadonlyMap<string, JsonObject>;
	readonly patterns: ReadonlyMap<string, JsonObject>;
};
/** A contract's planned day with no roster entry: its pattern's day, else its ordinary week (undefined: no shift). */
export const plannedWork = (terms: JsonObject, date: string, plan: Plan): boolean | undefined => {
	const pattern =
		typeof terms.shift_pattern_id === 'string'
			? plan.patterns.get(terms.shift_pattern_id)
			: undefined;
	if (pattern === undefined) return isWorkingDay(date, offDaysFor(terms, plan.employer));
	const cycle = objectValue(pattern.pattern);
	const weekly = isJsonObject(cycle.days) ? cycle.days : null;
	const rotation = Array.isArray(cycle.cycle) ? cycle.cycle : null;
	// a weekly pattern needs no first day; a rotation with none has no day to count from
	const from = isJsonObject(pattern.effective_range)
		? String(pattern.effective_range.from ?? '')
		: '';
	let shiftId: string | null = null;
	if (weekly !== null) {
		const weekday = WEEKDAYS[dateWeekday(date)] ?? 'SUNDAY';
		shiftId = String(weekly[weekday] ?? '');
	} else if (rotation !== null && rotation.length > 0 && from !== '') {
		const span = Duration.toDays(
			DateTime.distance(DateTime.makeUnsafe(from), DateTime.makeUnsafe(date))
		);
		shiftId = String(
			objectValue(rotation[((span % rotation.length) + rotation.length) % rotation.length])
				.shift_definition_id
		);
	}
	const shift = shiftId == null ? undefined : plan.shifts.get(shiftId);
	return shift === undefined ? undefined : objectValue(shift.variant).day_type === 'WORK';
};
/** One person's days as leave reads them: the terms and employer in force on a day, their roster rows by date and their company's holidays. */
export type LeaveDays = Omit<Plan, 'employer'> & {
	readonly terms: (date: string) => JsonObject;
	readonly employer: (date: string) => JsonObject;
	readonly roster: ReadonlyMap<string, JsonObject>;
	readonly holidays: readonly JsonObject[];
	readonly employee: string;
};
/**
 * Why no leave falls on a day: the person does not work it (`REST`: the roster's day, else the pattern's or the ordinary
 * week's, exactly as a run plans it) or it is a holiday of theirs (`HOLIDAY`). A day no plan answers for is left open.
 */
export const leaveOffDay = (date: string, own: LeaveDays): 'REST' | 'HOLIDAY' | undefined => {
	const works = (day: string) => {
		const shiftId = own.roster.get(day)?.shift_definition_id;
		const shift = typeof shiftId === 'string' ? own.shifts.get(shiftId) : undefined;
		return shift === undefined
			? plannedWork(own.terms(day), day, { ...own, employer: own.employer(day) })
			: objectValue(shift.variant).day_type === 'WORK';
	};
	const replaced = Object.fromEntries(
		own.holidays.flatMap((row) =>
			typeof row.replaces === 'string' && works(row.replaces) === true
				? [[row.replaces, 'WORK'] as const]
				: []
		)
	);
	if (
		holidaysForDay(date, {
			holidays: own.holidays,
			roster_day_types: replaced,
			employee: own.employee
		}).length > 0
	)
		return 'HOLIDAY';
	return works(date) === false ? 'REST' : undefined;
};

export const closedSpans = (value: unknown) =>
	intervalSpans(
		Array.isArray(value) ? value.filter((row) => isJsonObject(row) && row.end != null) : []
	);

const scheduledHours = ({ spans, untimed }: ReturnType<typeof scheduled>): number =>
	spans.reduce(
		(total, span) => total + Duration.toHours(Duration.millis(span.end - span.start)),
		untimed
	);

/** The first day a stretch of a stint stands from. */
export const startOf = (row: JsonObject) => String(objectValue(row.effective_range).from ?? '');
/** A stretch of a stint: what stands on one set of terms and parameters, and so what a day is priced under. */
export const stretchOf = (row: JsonObject) => `${String(row.id)}@${startOf(row)}`;
const stintOf = (stretch: string) => stretch.split('@')[0] ?? stretch;

/** One payslip a person: the stint as it stands at the period's end, paid by the group that holds it then. */
export const contractsPaid = (
	employments: readonly JsonObject[],
	{ from, to }: PayWindow,
	group: unknown
) =>
	[
		...new Map(
			employments
				.filter((row) => covers(row.effective_range, from, to))
				.toSorted((left, right) => startOf(left).localeCompare(startOf(right)))
				.map((row) => [String(row.employee_id), row])
		).values()
	].filter((row) => String(row.pay_group_id) === String(group));

/** What an event reads as in a formula: only one the law's catalogue names. */
export const workEventsIn = (rows: readonly JsonObject[], catalog: readonly JsonObject[] = []) =>
	rows.flatMap((row) =>
		catalog.some((item) => String(item.code) === String(row.catalog_code))
			? [
					{
						code: String(row.catalog_code),
						from: String(row.from),
						to: row.to == null ? null : String(row.to),
						location: row.location ?? null
					}
				]
			: []
	);

/**
 * What the people these contracts pay did in an attendance window: each rostered day under the stretch of employment in
 * force on it, with its plan, its holiday and its clock. Payroll and the overtime report both read it.
 */
export function attended(
	data: Readonly<Record<string, readonly JsonObject[] | undefined>>,
	contracts: readonly JsonObject[],
	{
		attendance: { from: start, to: end },
		closes,
		employer,
		zone
	}: {
		readonly attendance: PayWindow;
		/** The salary period's last day. */
		readonly closes: string;
		readonly employer: JsonObject;
		readonly zone: string;
	}
) {
	// a leaver's last run is the one covering their last day: it also pays what falls after its attendance, up to then
	const until = new Map(
		contracts.map((row) => {
			const last = objectValue(row.effective_range).to;
			const leaves = row.exit === true && typeof last === 'string' && last > end && last <= closes;
			return [String(row.employee_id), leaves ? last : end];
		})
	);
	const employments = data.employment ?? [];
	const employeeOf = new Map(employments.map((row) => [String(row.id), String(row.employee_id)]));
	/** The last day an entry's person is paid for. */
	const untilOf = (row: JsonObject) =>
		until.get(employeeOf.get(String(row.employment_id)) ?? '') ?? end;
	// every stint of the person answers for its entries by their dates, a run pays on the one in force
	const answering = employments.filter((row) => until.has(String(row.employee_id)));
	const answeringBy = Map.groupBy(answering, (row) => String(row.employee_id));
	const answeringByStretch = new Map(answering.map((row) => [stretchOf(row), row]));
	const versionOn = (person: string | undefined, date: string) =>
		answeringBy.get(String(person))?.find((row) => covers(row.effective_range, date, date));
	// a roster day is priced under the stretch in force on its date, whatever stint it was keyed under
	const owners = new WeakMap<JsonObject, string>();
	const ownerOf = (row: JsonObject): string => {
		const held = owners.get(row);
		if (held !== undefined) return held;
		const version = versionOn(employeeOf.get(String(row.employment_id)), String(row.work_date));
		const owner = version === undefined ? String(row.employment_id) : stretchOf(version);
		owners.set(row, owner);
		return owner;
	};
	// one roster day a person and date: where two stints each hold one, the day keyed under the stint in force wins. A
	// day rostered outside the person's employment (planned before an exit was known) is no absence and no pay
	const workRows = [
		...new Map(
			(data.roster_entry ?? [])
				.filter(
					(row) =>
						String(row.work_date) >= start &&
						String(row.work_date) <= untilOf(row) &&
						answeringByStretch.has(ownerOf(row))
				)
				.toSorted(
					(left, right) =>
						Number(stintOf(ownerOf(left)) === String(left.employment_id)) -
						Number(stintOf(ownerOf(right)) === String(right.employment_id))
				)
				.map((row) => [
					`${employeeOf.get(String(row.employment_id))}/${String(row.work_date)}`,
					row
				])
		).values()
	];
	const holidays = data.holiday ?? [];
	const shifts = new Map((data.shift_definition ?? []).map((row) => [String(row.id), row]));
	const patterns = new Map((data.shift_pattern ?? []).map((row) => [String(row.id), row]));
	const plan: Plan = { employer, shifts, patterns };
	const planned = (terms: JsonObject, date: string) => plannedWork(terms, date, plan);
	const planOf = (row: JsonObject) => {
		const shift =
			typeof row.shift_definition_id === 'string' ? shifts.get(row.shift_definition_id) : undefined;
		return scheduled(row, { zone, ...(shift === undefined ? {} : { shift }) });
	};
	const rosterDayTypes = new Map<string, Record<string, string>>();
	for (const row of workRows) {
		const owner = ownerOf(row);
		const days = rosterDayTypes.get(owner) ?? {};
		days[String(row.work_date)] = planOf(row).day_type;
		rosterDayTypes.set(owner, days);
	}
	// a holiday given only to those off on the date it replaces reads that date's plan, rostered or not
	const replaced = [
		...new Set(holidays.flatMap((row) => (typeof row.replaces === 'string' ? [row.replaces] : [])))
	];
	for (const [owner, days] of rosterDayTypes) {
		const own = answeringByStretch.get(owner);
		if (own === undefined) continue;
		const employeeId = String(own.employee_id);
		for (const date of replaced) {
			if (days[date] !== undefined) continue;
			const row = versionOn(employeeId, date) ?? own;
			const work = planned(objectValue(row.terms), date);
			if (work !== undefined) days[date] = work ? 'WORK' : 'OFF';
		}
	}
	const leaveDays = new Set<string>();
	const leavePartsByDay = new Map<string, Set<string>>();
	for (const entry of data.leave_catalog_entry ?? []) {
		if (entry.encashment === true) continue;
		const person = employeeOf.get(String(entry.employment_id));
		for (const child of Array.isArray(entry.leave_catalog_entry_day)
			? entry.leave_catalog_entry_day
			: [])
			if (isJsonObject(child) && typeof child.incurred_on === 'string') {
				const key = `${person}:${child.incurred_on}`;
				leaveDays.add(key);
				const parts = leavePartsByDay.get(key) ?? new Set<string>();
				parts.add(String(child.part));
				leavePartsByDay.set(key, parts);
			}
	}
	const holidaysByDate = indexHolidays(holidays);
	const workDays = new Map<string, JsonObject[]>();
	const holidayNamesByEmployee = new Map<string, Map<string, string>>();
	for (const row of workRows) {
		const owner = ownerOf(row);
		const employeeId = employeeOf.get(stintOf(owner));
		const days = workDays.get(owner) ?? [];
		const date = String(row.work_date);
		const onDay = holidaysForDay(date, {
			holidays,
			holidays_by_date: holidaysByDate,
			roster_day_types: rosterDayTypes.get(owner) ?? {},
			employee: employeeId
		});
		// a makeup workday never masks the holiday it makes up for: every other kind earns its premium
		const holiday = onDay.find((item) => item.kind !== 'MAKEUP_WORKDAY') ?? onDay[0];
		if (
			employeeId !== undefined &&
			holiday !== undefined &&
			typeof holiday.name === 'string' &&
			holiday.name.trim() !== ''
		) {
			const names = holidayNamesByEmployee.get(employeeId) ?? new Map<string, string>();
			names.set(date, holiday.name.trim());
			holidayNamesByEmployee.set(employeeId, names);
		}
		const dayPlan = planOf(row);
		// the clock proves the person came and awards the plan; it never adds time of its own
		const clock = closedSpans(row.actual_worked_intervals);
		const plannedOt = closedSpans(row.planned_overtime_intervals);
		const awarded = awardedMinutes(plannedOt, clock) / 60;
		const timeOff = row.overtime_as_time_off === true ? awarded : 0;
		const overtime = awarded - timeOff;
		const worked = clock.length === 0 ? 0 : scheduledHours(dayPlan) + overtime;
		const paidSpans = timeOff > 0 ? [] : plannedOt;
		const empDateKey = `${employeeId}:${date}`;
		const absent =
			dayPlan.day_type === 'WORK' &&
			clock.length === 0 &&
			holiday === undefined &&
			!leaveDays.has(empDateKey);
		const leaveParts = leavePartsByDay.get(empDateKey);
		const expected = expectedShiftSpans(
			dayPlan.spans,
			leaveParts?.has('AM') === true,
			leaveParts?.has('PM') === true
		);
		const scheduledShiftMinutes = spanMinutes(dayPlan.spans);
		const expectedMinutes = spanMinutes(expected);
		const rawUndertime =
			dayPlan.day_type === 'WORK' &&
			clock.length > 0 &&
			holiday === undefined &&
			expectedMinutes > 0
				? Math.max(0, expectedMinutes - spanMinutes(overlapSpans(clock, expected)))
				: 0;
		days.push({
			date,
			terms: objectValue(answeringByStretch.get(owner)?.terms),
			day_type: absent ? 'ABS' : dayPlan.day_type,
			scheduled_hours: absent ? 0 : scheduledHours(dayPlan),
			scheduled_shift_minutes: scheduledShiftMinutes,
			undertime_minutes: rawUndertime > 1e-9 ? rawUndertime : 0,
			holiday_kind: typeof holiday?.kind === 'string' ? holiday.kind : '',
			worked: worked + timeOff > 0,
			worked_hours: worked,
			overtime_hours: overtime,
			clocked_shift_hours: spanMinutes(overlapSpans(clock, dayPlan.spans)) / 60,
			time_off_hours: timeOff,
			intervals: overlapSpans(clock, [...dayPlan.spans, ...paidSpans]).map(({ start, end }) => ({
				start,
				end
			})),
			overtime_intervals: overlapSpans(paidSpans, clock).map(({ start, end }) => ({ start, end }))
		});
		workDays.set(owner, days);
	}
	return {
		until,
		untilOf,
		employeeOf,
		answeringBy,
		ownerOf,
		shifts,
		workDays,
		rosterDayTypes,
		holidaysByDate,
		holidayNamesByEmployee,
		planOf,
		planned
	};
}
