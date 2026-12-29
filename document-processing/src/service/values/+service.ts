// Pure zero-runtime-dep document extraction, correction, date validation, and lookup comparison service.
import type { Json, Row } from '@norbital-ai/fuselage';
import { KEY, withKeys, type DocumentType, type Field } from '../document_type/+service.ts';

export type Correction = NonNullable<Row<'documents'>['corrections']>[number];

export type Value = {
	readonly path: string;
	readonly sectionKey: string;
	readonly section: string;
	readonly line: number | null;
	readonly field: Field;
	readonly value: Json;
};

export type PureField = {
	readonly key?: string | null;
	readonly title: string;
	readonly type: 'text' | 'number' | 'date' | 'choice' | 'yes_no';
	readonly required?: boolean | null;
	readonly choices?: readonly string[] | null;
	readonly unit?: string | null;
};

export type PureSection = {
	readonly key?: string | null;
	readonly title: string;
	readonly repeats?: boolean | null;
	readonly fields: readonly PureField[];
};

export type PureCorrection = {
	readonly path: string;
	readonly value?: Json;
};

export type PureLookup = {
	readonly compare: 'listed' | 'equal_to' | 'at_most' | 'at_least' | 'within_percent';
	readonly attribute?: string | null;
	readonly percent?: number | null;
};

export type PureEntry = {
	readonly attributes: { readonly [name: string]: Json } | null;
};

export type LookupProblem =
	| 'no_code'
	| 'not_listed'
	| 'no_reference'
	| 'no_value'
	| 'different'
	| 'not_a_number'
	| 'too_high'
	| 'too_low'
	| 'too_far'
	| null;

const isRecord = (value: unknown): value is { readonly [key: string]: Json } =>
	value !== null && typeof value === 'object' && !Array.isArray(value);

const part = (values: Json, key: string): Json => (isRecord(values) ? (values[key] ?? null) : null);

export const rowsOf = (values: Json, key: string): readonly Json[] => {
	const held = part(values, key);
	return Array.isArray(held) ? held : [];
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

const setField = (held: Json, key: string, value: Json): Json => ({
	...(isRecord(held) ? held : {}),
	[key]: value
});

export const dedupeCorrections = <C extends PureCorrection>(
	corrections: readonly C[] | null | undefined
): C[] => {
	const seen = new Map<string, C>();
	for (const one of corrections ?? []) {
		seen.delete(one.path);
		seen.set(one.path, one);
	}
	return [...seen.values()];
};

export const corrected = (values: Json, corrections: readonly PureCorrection[] | null): Json => {
	const deduped = dedupeCorrections(corrections);
	const sectionEdits = deduped.filter(({ path }) => KEY.test(path));
	const fieldEdits = deduped.filter(({ path }) => !KEY.test(path));

	const withLists = sectionEdits.reduce<Json>((held, { path, value }) => {
		if (value === undefined || !Array.isArray(value)) return held;
		return setField(held, path, value);
	}, values);

	return fieldEdits.reduce<Json>((held, { path, value }) => {
		const [, section, line, field] = FIELD_PATH.exec(path) ?? [];
		if (section === undefined || field === undefined) return held;
		if (line === undefined)
			return setField(held, section, setField(part(held, section), field, value ?? null));
		const index = Number(line);
		const rows = rowsOf(held, section);
		return index < 0 || index >= rows.length
			? held
			: setField(
					held,
					section,
					rows.map((row, at) => (at === index ? setField(row, field, value ?? null) : row))
				);
	}, withLists);
};

export const isValueCorrected = (
	one: Pick<Value, 'path' | 'sectionKey' | 'line' | 'value'>,
	extracted: Json,
	corrections: readonly PureCorrection[] | null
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

export function fits(field: PureField, value: Json): boolean {
	if (value === null) return true;
	switch (field.type) {
		case 'number':
			return typeof value === 'number' && Number.isFinite(value);
		case 'yes_no':
			return typeof value === 'boolean';
		case 'date':
			return typeof value === 'string' && isValidIsoDate(value);
		case 'choice':
			return typeof value === 'string' && (field.choices ?? []).includes(value);
		default:
			return typeof value === 'string';
	}
}

export function invalidCorrection(
	sections: DocumentType['sections'] | undefined,
	extracted: Json,
	corrections: readonly PureCorrection[] | null | undefined
): string | null {
	const keyedSections = withKeys(sections);
	const bySection = new Map(keyedSections.map((section) => [section.key, section]));
	const list = corrections ?? [];

	const listCounts = new Map<string, number>();
	for (const section of keyedSections) {
		if (section.repeats) listCounts.set(section.key, rowsOf(extracted, section.key).length);
	}

	for (const { path, value } of list) {
		if (!KEY.test(path)) continue;
		const section = bySection.get(path);
		if (section === undefined || !section.repeats || value === undefined || !Array.isArray(value))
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

const textOf = (value: Json): string | null =>
	value === null ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);

const numericOf = (value: Json): number | null => {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value !== 'string' || value.trim() === '') return null;
	const n = Number(value);
	return Number.isFinite(n) ? n : null;
};

export function lookedUp(
	lookup: PureLookup,
	target: { readonly value: Json; readonly code: string | null },
	entry: PureEntry | undefined
): LookupProblem {
	if (target.code === null) return 'no_code';
	if (entry === undefined) return 'not_listed';
	if (lookup.compare === 'listed') return null;
	const limit = entry.attributes?.[lookup.attribute ?? ''] ?? null;
	if (limit === null) return 'no_reference';
	if (target.value === null) return 'no_value';
	const read = numericOf(target.value);
	const reference = numericOf(limit);
	if (lookup.compare === 'equal_to')
		return (
			read !== null && reference !== null
				? read === reference
				: textOf(target.value)?.trim() === textOf(limit)?.trim()
		)
			? null
			: 'different';
	if (read === null || reference === null) return 'not_a_number';
	switch (lookup.compare) {
		case 'at_most':
			return read <= reference ? null : 'too_high';
		case 'at_least':
			return read >= reference ? null : 'too_low';
		case 'within_percent': {
			const allowance = Math.abs(reference) * ((lookup.percent ?? 0) / 100);
			const epsilon = 1e-9 * Math.max(1, Math.abs(reference), Math.abs(read));
			return Math.abs(read - reference) <= allowance + epsilon ? null : 'too_far';
		}
	}
}
