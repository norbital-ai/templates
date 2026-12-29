// Direct-import formal verification of Gregorian ISO date parsing, schedule timestamps, and calendar day arithmetic.
import { addCalendarDays, diffCalendarDays, parseIsoDate, parseScheduleDate } from './+service.ts';

type DateProbe = '2024-02-29' | '2025-02-29' | '2026-06-01';
type OffsetDays = -1 | 0 | 1 | 30;

let dateProbe: DateProbe = '2024-02-29';
let offsetDays: OffsetDays = 1;

export function setDateCase(dp: DateProbe, off: OffsetDays) {
	dateProbe = dp;
	offsetDays = off;
}

/** Calendar parsing rejects impossible dates and `addCalendarDays` / `diffCalendarDays` are exact inverses. */
export function calendarDateArithmeticSound() {
	const parsed = parseIsoDate(dateProbe);
	const sched = parseScheduleDate(`${dateProbe}T08:30:00Z`);
	const valid = dateProbe !== '2025-02-29';
	if ((parsed !== null) !== valid || (sched !== null) !== valid) return false;
	if (!valid) {
		return (
			addCalendarDays(dateProbe, offsetDays) === null &&
			diffCalendarDays(dateProbe, '2026-06-01') === null
		);
	}
	const shifted = addCalendarDays(dateProbe, offsetDays);
	if (shifted === null) return false;
	return diffCalendarDays(dateProbe, shifted) === offsetDays;
}
