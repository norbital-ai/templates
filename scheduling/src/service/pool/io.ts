// Effect DateTime / Intl formatting, IANA ZoneClock, and notice text adapters.
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { epochMs, type LocalParts, type ZoneClock } from './+service.ts';
import {
	formatCustomerNoticeText,
	formatUnlinkedProviderMessageText,
	type CustomerNoticeInput,
	type NoticeLocale,
	type UnlinkedProviderMessageInput
} from '../notices/+service.ts';

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const zoneClocks = new Map<string, ZoneClock>();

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

/** Effect-backed IANA `ZoneClock` adapter for pure scheduling services. */
export function zoneClock(zone: string): ZoneClock {
	const cached = zoneClocks.get(zone);
	if (cached !== undefined) return cached;
	const clock: ZoneClock = {
		parts(ms: number): LocalParts {
			const p = DateTime.toParts(DateTime.makeZonedUnsafe(ms, { timeZone: zone }));
			return {
				year: p.year,
				month: p.month,
				day: p.day,
				weekDay: p.weekDay,
				hour: p.hour,
				minute: p.minute,
				second: p.second,
				millisecond: p.millisecond
			};
		},
		toEpochMs(local): number {
			const wallMs = Date.UTC(
				local.year,
				local.month - 1,
				local.day,
				local.hour ?? 0,
				local.minute ?? 0,
				local.second ?? 0,
				local.millisecond ?? 0
			);
			return DateTime.toEpochMillis(
				DateTime.makeZonedUnsafe(wallMs, { timeZone: zone, adjustForTimeZone: true })
			);
		}
	};
	zoneClocks.set(zone, clock);
	return clock;
}

/** Convert an Effect `DateTime` to a branded `Instant`. */
export const toInstant = (value: DateTime.DateTime): Instant =>
	Instant.fromEpochMillis(DateTime.toEpochMillis(value));

/** Format a zoned Effect `DateTime` as a branded local `PlainDate`. */
export const toPlainDate = (value: DateTime.Zoned): PlainDate =>
	PlainDate.unsafe(DateTime.formatIsoDate(value));

/** Format an ISO instant in a named IANA timezone using Effect `DateTime` epoch millis. */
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

export const formatCustomerNotice = (
	input: CustomerNoticeInput,
	zone: string,
	locale: NoticeLocale = 'en'
) => formatCustomerNoticeText(input, (iso) => formatInstant(iso, zone, undefined, locale), locale);

export const formatUnlinkedProviderMessage = (
	input: UnlinkedProviderMessageInput,
	zone: string,
	locale: NoticeLocale = 'en'
) =>
	formatUnlinkedProviderMessageText(
		input,
		(iso) => formatInstant(iso, zone, undefined, locale),
		locale
	);
