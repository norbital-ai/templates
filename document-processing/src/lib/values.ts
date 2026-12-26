import type { Json, Row } from '@norbital-ai/fuselage';
import * as ReadonlyArray from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import { KEY, withKeys, type DocumentType, type Field } from './document-type.js';

export type Correction = NonNullable<Row<'documents'>['corrections']>[number];

export type Value = {
	readonly path: string;
	readonly sectionKey: string;
	readonly section: string;
	readonly line: number | null;
	readonly field: Field;
	readonly value: Json;
};

const isRecord = (value: Json): value is { readonly [key: string]: Json } =>
	Predicate.isObject(value) && !ReadonlyArray.isArray(value);

const part = (values: Json, key: string): Json => (isRecord(values) ? (values[key] ?? null) : null);

export const rowsOf = (values: Json, key: string): readonly Json[] => {
	const held = part(values, key);
	return ReadonlyArray.isArray<Json>(held) ? held : [];
};

export const valuesOf = (sections: DocumentType['sections'], values: Json): Value[] =>
	withKeys(sections).flatMap((section) =>
		(section.repeats
			? rowsOf(values, section.key).map((row, line) => ({
					line,
					at: `${section.key}[${line}]`,
					row
				}))
			: [{ line: null, at: section.key, row: part(values, section.key) }]
		).flatMap(({ line, at, row }) =>
			section.fields.map((field) => ({
				path: `${at}.${field.key}`,
				sectionKey: section.key,
				section: section.title,
				line,
				field,
				value: part(row, field.key)
			}))
		)
	);

const FIELD_PATH = /^([a-z][a-z0-9_]*)(?:\[(\d+)\])?\.([a-z][a-z0-9_]*)$/;

const set = (held: Json, key: string, value: Json) => ({
	...(isRecord(held) ? held : {}),
	[key]: value
});

export const dedupeCorrections = (
	corrections: readonly Correction[] | null | undefined
): Correction[] => {
	const seen = new Map<string, Correction>();
	for (const one of corrections ?? []) {
		seen.delete(one.path);
		seen.set(one.path, one);
	}
	return [...seen.values()];
};

export const corrected = (values: Json, corrections: readonly Correction[] | null): Json => {
	const deduped = dedupeCorrections(corrections);
	const sectionEdits = deduped.filter(({ path }) => KEY.test(path));
	const fieldEdits = deduped.filter(({ path }) => !KEY.test(path));

	const withLists = sectionEdits.reduce<Json>((held, { path, value }) => {
		if (value === undefined || !ReadonlyArray.isArray<Json>(value)) return held;
		return set(held, path, value);
	}, values);

	return fieldEdits.reduce<Json>((held, { path, value }) => {
		const [, section, line, field] = FIELD_PATH.exec(path) ?? [];
		if (section === undefined || field === undefined) return held;
		if (line === undefined)
			return set(held, section, set(part(held, section), field, value ?? null));
		const index = Number(line);
		const rows = rowsOf(held, section);
		return index < 0 || index >= rows.length
			? held
			: set(
					held,
					section,
					rows.map((row, at) => (at === index ? set(row, field, value ?? null) : row))
				);
	}, withLists);
};

export const isValueCorrected = (
	one: Pick<Value, 'path' | 'sectionKey' | 'line' | 'value'>,
	extracted: Json,
	corrections: readonly Correction[] | null
): boolean => {
	const list = corrections ?? [];
	if (list.some(({ path }) => path === one.path)) return true;
	const listEdit = list.find(({ path }) => path === one.sectionKey);
	if (listEdit === undefined || one.line === null) return false;
	const rawRows = rowsOf(extracted, one.sectionKey);
	if (one.line >= rawRows.length) return true;
	const fieldKey = one.path.slice(one.path.lastIndexOf('.') + 1);
	return JSON.stringify(part(rawRows[one.line] ?? null, fieldKey)) !== JSON.stringify(one.value);
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isValidIsoDate(value: string): boolean {
	const match = DATE.exec(value);
	if (match === null) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

export function fits(field: Field, value: Json): boolean {
	if (value === null) return true;
	switch (field.type) {
		case 'number':
			return Predicate.isNumber(value) && Number.isFinite(value);
		case 'yes_no':
			return Predicate.isBoolean(value);
		case 'date':
			return Predicate.isString(value) && isValidIsoDate(value);
		case 'choice':
			return Predicate.isString(value) && (field.choices ?? []).includes(value);
		default:
			return Predicate.isString(value);
	}
}

export function invalidCorrection(
	sections: DocumentType['sections'] | undefined,
	extracted: Json,
	corrections: readonly Correction[] | null | undefined
): string | null {
	const keyed = withKeys(sections);
	const bySection = new Map(keyed.map((section) => [section.key, section]));
	const list = corrections ?? [];

	const listCounts = new Map<string, number>();
	for (const section of keyed) {
		if (section.repeats) listCounts.set(section.key, rowsOf(extracted, section.key).length);
	}

	for (const { path, value } of list) {
		if (!KEY.test(path)) continue;
		const section = bySection.get(path);
		if (
			section === undefined ||
			!section.repeats ||
			value === undefined ||
			!ReadonlyArray.isArray<Json>(value)
		)
			return section?.title ?? path;
		const fields = new Map(section.fields.map((field) => [field.key, field]));
		for (const row of value) {
			if (!isRecord(row)) return section.title;
			for (const [key, cell] of Object.entries(row)) {
				const field = fields.get(key);
				if (field === undefined || !fits(field, cell ?? null)) return field?.title ?? key;
			}
		}
		listCounts.set(section.key, value.length);
	}

	for (const { path, value } of list) {
		if (KEY.test(path)) continue;
		const match = FIELD_PATH.exec(path);
		if (match === null) return path;
		const [, sectionKey, lineText, fieldKey] = match;
		const section = sectionKey === undefined ? undefined : bySection.get(sectionKey);
		if (section === undefined) return path;
		const field = section.fields.find((one) => one.key === fieldKey);
		if (field === undefined) return path;
		if (section.repeats) {
			if (lineText === undefined) return field.title;
			const index = Number(lineText);
			const count = listCounts.get(section.key) ?? 0;
			if (!Number.isInteger(index) || index < 0 || index >= count) return field.title;
		} else if (lineText !== undefined) {
			return field.title;
		}
		if (!fits(field, value ?? null)) return field.title;
	}
	return null;
}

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

export function written(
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
