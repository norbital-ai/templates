import { PlainDate } from '@norbital-ai/fuselage/pure';

const SCHEDULE_DATE_RE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Validates a strict Gregorian YYYY-MM-DD calendar date (rejecting impossible dates or trailing text). */
export function parseIsoDate(raw: string | null | undefined): PlainDate | null {
	return (raw ? PlainDate.parse(raw.trim()) : undefined) ?? null;
}

/** Validates a strict schedule export date or timestamp (Primavera P6 `.xer` / MS Project `.xml`) into YYYY-MM-DD. */
export function parseScheduleDate(raw: string | null | undefined): PlainDate | null {
	if (!raw) return null;
	const match = raw.trim().match(SCHEDULE_DATE_RE);
	if (!match) return null;
	return parseIsoDate(`${match[1]}-${match[2]}-${match[3]}`);
}

/** Adds signed calendar days to a YYYY-MM-DD string using `PlainDate.addDays`; returns `null` on invalid input. */
export function addCalendarDays(isoDate: string, days: number): PlainDate | null {
	if (!Number.isInteger(days)) return null;
	const valid = parseIsoDate(isoDate);
	if (!valid) return null;
	try {
		return PlainDate.addDays(valid, days);
	} catch {
		return null;
	}
}

/** Whole calendar days between two YYYY-MM-DD dates (`b - a`), or `null` if either date is invalid. */
export function diffCalendarDays(a: string, b: string): number | null {
	const va = parseIsoDate(a);
	const vb = parseIsoDate(b);
	if (!va || !vb) return null;
	return PlainDate.diffDays(vb, va);
}
