import { DateTime, Option, Result } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SCHEDULE_DATE_RE =
	/^(\d{4})-(\d{2})-(\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** Validates a strict Gregorian YYYY-MM-DD calendar date (rejecting impossible dates or trailing text). */
export function parseIsoDate(raw: string | null | undefined): PlainDate | null {
	if (!raw) return null;
	const match = raw.trim().match(ISO_DATE_RE);
	if (!match) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return null;
	const dt = DateTime.make({ year, month, day });
	if (Option.isNone(dt)) return null;
	const parts = DateTime.toPartsUtc(dt.value);
	if (parts.year !== year || parts.month !== month || parts.day !== day) return null;
	return PlainDate.unsafe(`${match[1]}-${match[2]}-${match[3]}`);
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
	return Result.getOrNull(Result.try(() => PlainDate.addDays(valid, days)));
}

/** Whole calendar days between two YYYY-MM-DD dates (`b - a`), or `null` if either date is invalid. */
export function diffCalendarDays(a: string, b: string): number | null {
	const va = parseIsoDate(a);
	const vb = parseIsoDate(b);
	if (!va || !vb) return null;
	return PlainDate.diffDays(vb, va);
}

/** Converts an ISO instant to its YYYY-MM-DD calendar date in the given IANA workspace timezone; returns `fallback` on invalid instant or timezone. */
export function instantToLocalDate(instant: string, tz: string, fallback: PlainDate): PlainDate {
	const dt = DateTime.make(instant);
	if (Option.isNone(dt)) return fallback;
	const zone = DateTime.zoneMakeNamed(tz);
	if (Option.isNone(zone)) return fallback;
	return PlainDate.unsafe(DateTime.formatIsoDate(DateTime.setZone(dt.value, zone.value)));
}
