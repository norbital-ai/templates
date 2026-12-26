import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

const dateFormatter = (
	locale: string,
	zone: string,
	options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat => {
	const key = `${locale}|${zone}|${JSON.stringify(options)}`;
	const cached = dateFormatters.get(key);
	if (cached !== undefined) return cached;
	const created = new Intl.DateTimeFormat(locale, { timeZone: zone, ...options });
	dateFormatters.set(key, created);
	return created;
};

/** Milliseconds since the Unix epoch for an ISO instant or calendar date. */
export const epochMs = (value: string): number =>
	DateTime.toEpochMillis(DateTime.makeUnsafe(value));

/** Convert an Effect `DateTime` to a branded `Instant`. */
export const toInstant = (value: DateTime.DateTime): Instant =>
	Instant.fromEpochMillis(DateTime.toEpochMillis(value));

/** Format a zoned Effect `DateTime` as a branded local `PlainDate`. */
export const toPlainDate = (value: DateTime.Zoned): PlainDate =>
	PlainDate.unsafe(DateTime.formatIsoDate(value));

/** Format an ISO instant in a named IANA timezone using Effect `DateTime` epoch millis (no JS `Date`). */
export const formatInstant = (
	value: string,
	zone: string,
	options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' },
	locale = 'en'
): string => dateFormatter(locale, zone, options).format(epochMs(value));

/** Format an ISO calendar date (`YYYY-MM-DD`) at UTC midnight so no timezone shifts its calendar day. */
export const formatCalendarDate = (
	day: string,
	options: Intl.DateTimeFormatOptions,
	locale = 'en'
): string => dateFormatter(locale, 'UTC', options).format(epochMs(day));
