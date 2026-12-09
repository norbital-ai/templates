import { evaluate, type Json, type Row } from '@norbital-ai/fuselage';
import { Result } from 'effect';
import * as ReadonlyArray from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import { formula, withKeys, type DocumentType, type Lookup } from './document-type.js';
import { valuesOf, type Value } from './values.js';

export type Check = NonNullable<Row<'documents'>['checks']>[number];

/** One entry of a lookup table, as a check compares with it. */
export type Entry = {
	readonly table: string;
	readonly code: string;
	readonly label: string;
	readonly attributes: { readonly [name: string]: Json } | null;
};

const text = (value: Json): string | null =>
	value === null ? null : Predicate.isObject(value) ? JSON.stringify(value) : String(value);

/** A lookup's values, each with the code it looks up: its own line's, or the one the whole document shares. */
const targetsOf = (lookup: Lookup, values: readonly Value[]) => {
	const at = (path: string) => {
		const [section, key] = path.split('.');
		const list = section?.endsWith('[]') ? section.slice(0, -2) : null;
		return values.filter(
			(one) =>
				one.field.key === key &&
				(list === null
					? one.line === null && one.path === path
					: one.line !== null && one.path.startsWith(`${list}[`))
		);
	};
	const codes = at(lookup.code);
	return at(lookup.value).map((value) => {
		const code =
			codes.find((one) => one.line === value.line) ?? codes.find((one) => one.line === null);
		return { value, code: text(code?.value ?? null)?.trim() || null };
	});
};

/** The codes a document's lookups need, so only those entries are read. */
export const codesOf = (type: DocumentType, values: Json) => {
	const read = valuesOf(type.sections, values);
	return (type.lookups ?? []).flatMap((lookup) =>
		targetsOf(lookup, read).flatMap(({ code }) =>
			code === null ? [] : [{ table: lookup.table, code }]
		)
	);
};

const failed = (severity: 'error' | 'warning') =>
	severity === 'warning' ? ('warn' as const) : ('fail' as const);

const numeric = (value: Json): number | null => {
	if (Predicate.isNumber(value)) return value;
	if (!Predicate.isString(value) || value.trim() === '') return null;
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
};

/** Why a value fails its lookup, or `null` when it passes. */
function lookedUp(
	lookup: Lookup,
	{ value, code }: ReturnType<typeof targetsOf>[number],
	entry: Entry | undefined
): Check['problem'] {
	if (code === null) return 'no_code';
	if (entry === undefined) return 'not_listed';
	if (lookup.compare === 'listed') return null;
	const limit = entry.attributes?.[lookup.attribute ?? ''] ?? null;
	if (limit === null) return 'no_reference';
	if (value.value === null) return 'no_value';
	const read = numeric(value.value),
		reference = numeric(limit);
	if (lookup.compare === 'equal_to')
		return (
			read !== null && reference !== null
				? read === reference
				: text(value.value)?.trim() === text(limit)?.trim()
		)
			? null
			: 'different';
	if (read === null || reference === null) return 'not_a_number';
	switch (lookup.compare) {
		case 'at_most':
			return read <= reference ? null : 'too_high';
		case 'at_least':
			return read >= reference ? null : 'too_low';
		case 'within_percent':
			return Math.abs(read - reference) <= Math.abs(reference) * ((lookup.percent ?? 0) / 100)
				? null
				: 'too_far';
	}
}

/**
 * Every check that is calculated: required values, rules and lookups. The reader has no part in them, so the same values
 * always give the same answer. A check with nothing to look at says so instead of passing.
 */
export function calculated(
	type: DocumentType,
	values: Json,
	entries: readonly Entry[]
): readonly Check[] {
	const read = valuesOf(type.sections, values);
	const missing = read
		.filter((one) => one.field.required && one.value === null)
		.map((one): Check => ({
			kind: 'required',
			name: `${one.section} · ${one.field.title}`,
			status: 'fail',
			problem: 'no_value',
			path: one.path
		}));
	const emptyLists = withKeys(type.sections)
		.filter(
			(section) =>
				section.repeats &&
				section.fields.some((field) => field.required) &&
				!read.some((one) => one.path.startsWith(`${section.key}[`))
		)
		.map((section): Check => ({
			kind: 'required',
			name: section.title,
			status: 'fail',
			problem: 'no_value'
		}));

	const roots = Object.fromEntries(
		withKeys(type.sections).map(({ key }) => [
			key,
			Predicate.isObject(values) && !ReadonlyArray.isArray(values) ? (values[key] ?? null) : null
		])
	);
	const rules = (type.rules ?? []).map((rule): Check => {
		const program = formula(type.sections, rule.formula);
		const answer =
			'error' in program
				? Result.fail(program.error)
				: Result.try(() => evaluate(program, roots)).pipe(Result.mapError(String));
		return {
			kind: 'rule',
			name: rule.name,
			...(Result.isFailure(answer)
				? { status: failed(rule.severity), problem: 'no_value', detail: answer.failure }
				: answer.success === true
					? { status: 'pass' }
					: { status: failed(rule.severity), problem: 'broken' })
		};
	});

	const byCode = new Map(entries.map((entry) => [`${entry.table} ${entry.code}`, entry]));
	const lookups = (type.lookups ?? []).flatMap((lookup): Check[] => {
		const targets = targetsOf(lookup, read);
		if (targets.length === 0)
			return [
				{ kind: 'lookup', name: lookup.name, status: failed(lookup.severity), problem: 'no_value' }
			];
		return targets.map((target) => {
			const entry = byCode.get(`${lookup.table} ${target.code}`);
			const problem = lookedUp(lookup, target, entry);
			return {
				kind: 'lookup',
				name: lookup.name,
				status: problem == null ? 'pass' : failed(lookup.severity),
				path: target.value.path,
				...(problem == null ? {} : { problem }),
				...(target.code === null ? {} : { code: target.code }),
				...(lookup.compare === 'listed'
					? {}
					: {
							read: text(target.value.value),
							reference: text(entry?.attributes?.[lookup.attribute ?? ''] ?? null)
						})
			};
		});
	});
	return [...missing, ...emptyLists, ...rules, ...lookups];
}

export const issuesIn = (checks: readonly Check[]) =>
	checks.filter((check) => check.status !== 'pass').length;
