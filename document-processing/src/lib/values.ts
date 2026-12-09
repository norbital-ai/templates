import type { Json, Row } from '@norbital-ai/fuselage';
import * as ReadonlyArray from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import { withKeys, type DocumentType, type Field } from './document-type.js';

export type Correction = NonNullable<Row<'documents'>['corrections']>[number];

/** One value of a document: where it sits (`invoice.total`, `lines[2].price`), what it is, and what was read there. */
export type Value = {
	readonly path: string;
	readonly section: string;
	/** The line of a list section, from 0. */
	readonly line: number | null;
	readonly field: Field;
	readonly value: Json;
};

const part = (values: Json, key: string): Json =>
	Predicate.isObject(values) && !ReadonlyArray.isArray(values) ? (values[key] ?? null) : null;

const rowsOf = (values: Json, key: string): readonly Json[] => {
	const held = part(values, key);
	return ReadonlyArray.isArray<Json>(held) ? held : [];
};

/** Every value the document type asks for, in its order; `null` where nothing was read. */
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
				section: section.title,
				line,
				field,
				value: part(row, field.key)
			}))
		)
	);

const PATH = /^([a-z][a-z0-9_]*)(?:\[(\d+)\])?\.([a-z][a-z0-9_]*)$/;

const set = (held: Json, key: string, value: Json) => ({
	...(Predicate.isObject(held) && !ReadonlyArray.isArray(held) ? held : {}),
	[key]: value
});

/** The values as a person corrected them. A correction to a line no longer read stays out. */
export const corrected = (values: Json, corrections: readonly Correction[] | null): Json =>
	(corrections ?? []).reduce<Json>((held, { path, value }) => {
		const [, section, line, field] = PATH.exec(path) ?? [];
		if (section === undefined || field === undefined) return held;
		if (line === undefined)
			return set(held, section, set(part(held, section), field, value ?? null));
		const rows = rowsOf(held, section);
		return Number(line) >= rows.length
			? held
			: set(
					held,
					section,
					rows.map((row, index) => (index === Number(line) ? set(row, field, value ?? null) : row))
				);
	}, values);

/** Whether a person's answer is the kind of value the field holds. */
export function fits(field: Field, value: Json): boolean {
	if (value === null) return true;
	switch (field.type) {
		case 'number':
			return Predicate.isNumber(value);
		case 'yes_no':
			return Predicate.isBoolean(value);
		case 'date':
			return Predicate.isString(value) && /^\d{4}-\d{2}-\d{2}$/.test(value);
		case 'choice':
			return Predicate.isString(value) && (field.choices ?? []).includes(value);
		default:
			return Predicate.isString(value);
	}
}

/** A value as it is written for people, in their language. */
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
			? new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(value)
			: field.type === 'date' && !Number.isNaN(Date.parse(value))
				? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
						new Date(value)
					)
				: value;
	return field.unit ? `${text} ${field.unit}` : text;
}
