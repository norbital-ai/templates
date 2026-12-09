/**
 * Pure schedule resolution for the attendance kiosk.
 *
 * Precedence (matching HRMS's attendance rules in `roster_entry/service/attendance.ts`):
 * 1. Overnight open interval on yesterday's `roster_entry` -> close that shift (Clock Out).
 * 2. Today's `roster_entry` with `shift_definition_id` -> if `WORK` (or has `planned_overtime_intervals`),
 *    allow unless on approved full-day leave; if `REST`/`OFF`/`ABS`, block as not scheduled.
 * 3. Effective `contract_terms.shift_pattern_id` on `work_date` (weekly `days` or rotating `cycle`) ->
 *    if `WORK`, allow unless on approved full-day leave or published non-makeup public holiday (one given only to
 *    those off on the date it replaces does not hold when that date's roster, else pattern, was `WORK`);
 *    if `REST`/`OFF`/`ABS`, block as not scheduled.
 * 4. Otherwise (no roster entry and no shift pattern work day) -> block as not scheduled.
 */
import { DateTime, Duration } from 'effect';
import { addDays } from '../../lib/foundation.js';
import { dateWeekday } from '../../data/model/roster_entry/service/time_evidence.js';

export type ShiftVariant = Readonly<{
	day_type: 'WORK' | 'REST' | 'OFF' | 'ABS';
	start_time?: string | null | undefined;
	end_time?: string | null | undefined;
	ends_next_day?: boolean | null | undefined;
}>;

export type KioskShiftDefinition = Readonly<{
	id: string;
	code: string;
	name?: string | null | undefined;
	variant: ShiftVariant;
}>;

export type KioskShiftPattern = Readonly<{
	id: string;
	code: string;
	name?: string | null | undefined;
	effective_range?: Readonly<{ from: string; to?: string | null | undefined }> | null | undefined;
	pattern: Readonly<{
		days?: Readonly<Record<string, string | null | undefined>> | null | undefined;
		cycle?: ReadonlyArray<Readonly<{ shift_definition_id: string }>> | null | undefined;
	}>;
}>;

export type KioskContractTerm = Readonly<{
	effective_from: string;
	shift_pattern_id?: string | null | undefined;
	clears?: readonly string[] | null | undefined;
}>;

export type KioskInterval = Readonly<{
	start: string;
	end?: string | null | undefined;
}>;

export type KioskRosterRow = Readonly<{
	id: string;
	revision: number;
	work_date: string;
	shift_definition_id?: string | null | undefined;
	planned_overtime_intervals?: readonly KioskInterval[] | null | undefined;
	actual_worked_intervals?: readonly KioskInterval[] | null | undefined;
}>;

export type KioskHolidayRow = Readonly<{
	date: string;
	name: string;
	kind: string;
	published_at?: string | null | undefined;
	replaces?: string | null | undefined;
	given_to?: string | null | undefined;
	employee_id?: string | null | undefined;
}>;

export type KioskLeaveEntryRow = Readonly<{
	encashment?: boolean | null | undefined;
	leave_catalog_entry_day?:
		ReadonlyArray<Readonly<{ incurred_on: string; part: 'AM' | 'PM' }>> | null | undefined;
}>;

export type NotScheduledReason = 'no_schedule' | 'rest_or_off_day' | 'public_holiday' | 'on_leave';

export type ScheduleResolution =
	| Readonly<{
			_tag: 'close_overnight';
			rosterRow: KioskRosterRow;
			shiftLabel: string | null;
	  }>
	| Readonly<{
			_tag: 'scheduled';
			source: 'roster' | 'shift_pattern';
			rosterRow: KioskRosterRow | null;
			shift: KioskShiftDefinition;
			shiftLabel: string;
	  }>
	| Readonly<{
			_tag: 'not_scheduled';
			reason: NotScheduledReason;
			detail?: string | undefined;
	  }>;

const WEEKDAYS = [
	'SUNDAY',
	'MONDAY',
	'TUESDAY',
	'WEDNESDAY',
	'THURSDAY',
	'FRIDAY',
	'SATURDAY'
] as const;

/** Maximum elapsed hours to treat an open interval from yesterday as an ongoing overnight shift. */
const OVERNIGHT_OPEN_MAX_MS = 18 * 60 * 60 * 1000;

export const formatShiftLabel = (shift: KioskShiftDefinition): string => {
	const name = shift.name?.trim() ? shift.name.trim() : shift.code;
	const { start_time, end_time } = shift.variant;
	return start_time && end_time ? `${name} (${start_time}–${end_time})` : name;
};

/** Fold dated `contract_terms` up to `workDate` to resolve the effective `shift_pattern_id`. */
export const effectiveShiftPatternId = (
	terms: readonly KioskContractTerm[],
	workDate: string
): string | null => {
	const sorted = terms
		.filter((row) => row.effective_from <= workDate)
		.toSorted((a, b) => a.effective_from.localeCompare(b.effective_from));
	let patternId: string | null = null;
	for (const row of sorted) {
		if (row.clears?.includes('shift_pattern_id')) patternId = null;
		if (row.shift_pattern_id != null && row.shift_pattern_id !== '') {
			patternId = row.shift_pattern_id;
		}
	}
	return patternId;
};

/** Evaluate a weekly or rotating `shift_pattern` on `workDate` to get its `shift_definition_id`. */
export const patternShiftIdOnDate = (
	pattern: KioskShiftPattern,
	workDate: string
): string | null => {
	const range = pattern.effective_range;
	if (range != null) {
		if (workDate < range.from) return null;
		if (range.to != null && workDate > range.to) return null;
	}
	if (pattern.pattern.days != null) {
		const weekday = WEEKDAYS[dateWeekday(workDate)] ?? 'SUNDAY';
		const id = pattern.pattern.days[weekday];
		return typeof id === 'string' && id !== '' ? id : null;
	}
	const cycle = pattern.pattern.cycle;
	if (cycle != null && cycle.length > 0 && range?.from) {
		const span = Math.trunc(
			Duration.toDays(
				DateTime.distance(DateTime.makeUnsafe(range.from), DateTime.makeUnsafe(workDate))
			)
		);
		const slot = cycle[((span % cycle.length) + cycle.length) % cycle.length];
		return slot?.shift_definition_id ?? null;
	}
	return null;
};

const hasFullDayLeave = (leaves: readonly KioskLeaveEntryRow[], workDate: string): boolean => {
	const parts = new Set<'AM' | 'PM'>();
	for (const entry of leaves) {
		if (entry.encashment === true) continue;
		for (const day of entry.leave_catalog_entry_day ?? []) {
			if (day.incurred_on === workDate) parts.add(day.part);
		}
	}
	return parts.has('AM') && parts.has('PM');
};

const activeHolidayOnDate = (
	holidays: readonly KioskHolidayRow[],
	workDate: string,
	employeeId: string,
	worksOn: (date: string) => boolean
): KioskHolidayRow | undefined => {
	const applicable = holidays.filter(
		(h) =>
			h.date === workDate &&
			h.published_at != null &&
			h.kind !== 'MAKEUP_WORKDAY' &&
			(h.employee_id == null || h.employee_id === employeeId) &&
			(h.given_to !== 'ONLY_IF_OFF_ON_REPLACED_DATE' || h.replaces == null || !worksOn(h.replaces))
	);
	return applicable[0];
};

export const resolveKioskSchedule = (input: {
	readonly workDate: string;
	readonly nowMs: number;
	readonly employeeId: string;
	readonly todayRoster: KioskRosterRow | null;
	readonly yesterdayRoster: KioskRosterRow | null;
	/** The person's roster rows on the dates today's holidays replace. */
	readonly replacedRoster: readonly KioskRosterRow[];
	readonly contractTerms: readonly KioskContractTerm[];
	readonly patternsById: ReadonlyMap<string, KioskShiftPattern>;
	readonly shiftsById: ReadonlyMap<string, KioskShiftDefinition>;
	readonly holidays: readonly KioskHolidayRow[];
	readonly leaves: readonly KioskLeaveEntryRow[];
}): ScheduleResolution => {
	// 1. Check for an open interval on yesterday's roster (overnight shift clock-out).
	const yesterday = addDays(input.workDate, -1);
	if (input.yesterdayRoster !== null && input.yesterdayRoster.work_date === yesterday) {
		const lastInterval = input.yesterdayRoster.actual_worked_intervals?.at(-1);
		if (lastInterval !== undefined && lastInterval.end == null) {
			const startedMs = Date.parse(lastInterval.start);
			const shift =
				input.yesterdayRoster.shift_definition_id != null
					? input.shiftsById.get(input.yesterdayRoster.shift_definition_id)
					: undefined;
			const withinWindow =
				Number.isFinite(startedMs) &&
				input.nowMs >= startedMs &&
				input.nowMs - startedMs <= OVERNIGHT_OPEN_MAX_MS;
			if (withinWindow && (shift === undefined || shift.variant.ends_next_day === true)) {
				return {
					_tag: 'close_overnight',
					rosterRow: input.yesterdayRoster,
					shiftLabel: shift ? formatShiftLabel(shift) : null
				};
			}
		}
	}

	const onFullLeave = hasFullDayLeave(input.leaves, input.workDate);

	// 2. Explicit roster entry for today takes precedence over shift pattern.
	if (input.todayRoster !== null && input.todayRoster.shift_definition_id != null) {
		const shift = input.shiftsById.get(input.todayRoster.shift_definition_id);
		const hasPlannedOt = (input.todayRoster.planned_overtime_intervals?.length ?? 0) > 0;
		if (shift !== undefined) {
			if (shift.variant.day_type === 'WORK' || hasPlannedOt) {
				if (onFullLeave) {
					return { _tag: 'not_scheduled', reason: 'on_leave' };
				}
				return {
					_tag: 'scheduled',
					source: 'roster',
					rosterRow: input.todayRoster,
					shift,
					shiftLabel: formatShiftLabel(shift)
				};
			}
			return {
				_tag: 'not_scheduled',
				reason: 'rest_or_off_day',
				detail: shift.name?.trim() || shift.code
			};
		}
	}

	// 3. Fallback to active contract_terms.shift_pattern_id on today's date.
	const patternId = effectiveShiftPatternId(input.contractTerms, input.workDate);
	if (patternId !== null) {
		const pattern = input.patternsById.get(patternId);
		if (pattern !== undefined) {
			const shiftId = patternShiftIdOnDate(pattern, input.workDate);
			const shift = shiftId !== null ? input.shiftsById.get(shiftId) : undefined;
			if (shift !== undefined) {
				if (shift.variant.day_type !== 'WORK') {
					return {
						_tag: 'not_scheduled',
						reason: 'rest_or_off_day',
						detail: shift.name?.trim() || shift.code
					};
				}
				if (onFullLeave) {
					return { _tag: 'not_scheduled', reason: 'on_leave' };
				}
				const holiday = activeHolidayOnDate(
					input.holidays,
					input.workDate,
					input.employeeId,
					(date) => {
						// the date's plan as a run reads it: its roster shift, else its pattern's day
						const rostered = input.replacedRoster.find(
							(row) => row.work_date === date
						)?.shift_definition_id;
						const patternId = effectiveShiftPatternId(input.contractTerms, date);
						const planned = patternId === null ? undefined : input.patternsById.get(patternId);
						const shiftId =
							rostered ?? (planned === undefined ? null : patternShiftIdOnDate(planned, date));
						return shiftId !== null && input.shiftsById.get(shiftId)?.variant.day_type === 'WORK';
					}
				);
				if (holiday !== undefined) {
					return {
						_tag: 'not_scheduled',
						reason: 'public_holiday',
						detail: holiday.name
					};
				}
				return {
					_tag: 'scheduled',
					source: 'shift_pattern',
					rosterRow: input.todayRoster,
					shift,
					shiftLabel: formatShiftLabel(shift)
				};
			}
		}
	}

	// 4. Neither roster nor shift pattern schedules work today.
	return { _tag: 'not_scheduled', reason: 'no_schedule' };
};
