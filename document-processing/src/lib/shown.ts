import type { PageContext } from '@norbital-ai/fuselage/page';
import { isValidIsoDate, type Value } from '../service/values/+service.js';

const NUMBER_FORMATTERS = new Map<string, Intl.NumberFormat>();
const DATE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

const numberFormat = (locale: string) => {
	let cached = NUMBER_FORMATTERS.get(locale);
	if (cached === undefined) {
		cached = new Intl.NumberFormat(locale, { maximumFractionDigits: 10 });
		NUMBER_FORMATTERS.set(locale, cached);
	}
	return cached;
};

const dateFormat = (locale: string) => {
	let cached = DATE_FORMATTERS.get(locale);
	if (cached === undefined) {
		cached = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
		DATE_FORMATTERS.set(locale, cached);
	}
	return cached;
};

function written(
	{ value, field }: Pick<Value, 'value' | 'field'>,
	locale: string,
	words: { readonly yes: string; readonly no: string }
): string {
	if (value === null) return '—';
	if (typeof value === 'boolean') return value ? words.yes : words.no;
	if (typeof value === 'object') return JSON.stringify(value);
	const text =
		typeof value === 'number'
			? Number.isFinite(value)
				? numberFormat(locale).format(value)
				: '—'
			: field.type === 'date' && isValidIsoDate(value)
				? dateFormat(locale).format(new Date(`${value}T00:00:00Z`))
				: value;
	return field.unit ? `${text} ${field.unit}` : text;
}

/** A value as a person reads it. */
export const shown = (value: Pick<Value, 'value' | 'field'>, ctx: PageContext) =>
	written(value, ctx.locale, { yes: ctx.t('values.yes'), no: ctx.t('values.no') });
