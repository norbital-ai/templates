import type { PageContext } from '@norbital-ai/fuselage/page';
import { daysIn } from '../../service/foundation/+service.js';

/** How leave entries are read to tell each one's dates (`leaveDatesOf`): its half days, and whether they are paid out. */
export const LEAVE_SPAN = { name: 'dates', omit: ['employment_id'], limit: 10000 } as const;

/**
 * The entries whose dates a table's own cell cannot tell: it reads an entry's first 20 half days, and not whether they
 * are paid out.
 */
export const LEAVE_APART = {
	or: [{ encashment: { eq: true } }, { leave_catalog_entry_day: { count: { gt: 20 } } }]
} as const;

type Words = Pick<PageContext, 'locale' | 't'>;
type Entry = {
	readonly id: string;
	readonly encashment: boolean | null;
	readonly leave_catalog_entry_day: readonly { readonly incurred_on: string }[];
};

const DATE = { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
const FORMATTERS = new Map<string, Intl.DateTimeFormat>();
const formatter = (locale: string, options: Intl.DateTimeFormatOptions) => {
	const key = `${locale} ${Object.keys(options).join(' ')}`;
	let cached = FORMATTERS.get(key);
	if (cached === undefined) {
		cached = new Intl.DateTimeFormat(locale, options);
		FORMATTERS.set(key, cached);
	}
	return cached;
};
/** A range of days in words. `Intl` writes a Chinese one in slashes, so its last day leaves out what it shares instead. */
const range = (locale: string, first: string, last: string): string => {
	const at = (day: string) => new Date(`${day}T00:00:00Z`);
	const full = formatter(locale, DATE);
	if (first === last || !locale.startsWith('zh')) return full.formatRange(at(first), at(last));
	const { year, month, ...day } = DATE;
	const rest =
		first.slice(0, 7) === last.slice(0, 7)
			? day
			: first.slice(0, 4) === last.slice(0, 4)
				? { month, ...day }
				: { year, month, ...day };
	return `${full.format(at(first))}至${formatter(locale, rest).format(at(last))}`;
};

/**
 * A leave's dates as a person writes them: a day, half of one, or a range. A range that leaves some of its days out says
 * how many it holds. `halves` counts the half days.
 */
const written = (ctx: Words, first: string, last: string, halves: number): string => {
	const dates = range(ctx.locale, first, last);
	if (halves === 2 * daysIn(first, last).length) return dates;
	if (halves === 1) return ctx.t('leave.dates_half', { dates });
	return halves === 2
		? ctx.t('leave.dates_one', { dates })
		: ctx.t('leave.dates_count', { dates, count: halves / 2 });
};

/** The dates of one entry's half days, as its list reads them. */
export const leaveDates = (
	ctx: Words,
	days: readonly { readonly [field: string]: unknown }[]
): string => {
	const on = days.map((day) => String(day['incurred_on'])).toSorted();
	const first = on[0];
	const last = on.at(-1);
	return first === undefined || last === undefined ? '' : written(ctx, first, last, on.length);
};

/** Each entry's dates by its id. Days paid out have none: theirs are placeholders. */
export const leaveDatesOf = (ctx: Words, entries: readonly Entry[]): ReadonlyMap<string, string> =>
	new Map(
		entries.map(({ id, encashment, leave_catalog_entry_day: days }) => [
			id,
			encashment === true || days.length === 0 ? '—' : leaveDates(ctx, days)
		])
	);
