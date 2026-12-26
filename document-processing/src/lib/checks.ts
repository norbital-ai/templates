import { evaluate, type Json, type Row } from '@norbital-ai/fuselage';
import { Result } from 'effect';
import * as ReadonlyArray from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import { formula, withKeys, type DocumentType, type Lookup } from './document-type.js';
import { valuesOf, type Value } from './values.js';

export type Check = NonNullable<Row<'documents'>['checks']>[number];

export type Entry = {
	readonly table: string;
	readonly code: string;
	readonly label: string;
	readonly attributes: { readonly [name: string]: Json } | null;
};

const text = (value: Json): string | null =>
	value === null ? null : Predicate.isObject(value) ? JSON.stringify(value) : String(value);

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
	if (Predicate.isNumber(value)) return Number.isFinite(value) ? value : null;
	if (!Predicate.isString(value) || value.trim() === '') return null;
	const number = Number(value);
	return Number.isFinite(number) ? number : null;
};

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
		case 'within_percent': {
			const allowance = Math.abs(reference) * ((lookup.percent ?? 0) / 100);
			const epsilon = 1e-9 * Math.max(1, Math.abs(reference), Math.abs(read));
			return Math.abs(read - reference) <= allowance + epsilon ? null : 'too_far';
		}
	}
}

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
				? { status: failed(rule.severity), problem: 'no_value' }
				: answer.success === true
					? { status: 'pass' }
					: { status: failed(rule.severity), problem: 'broken' })
		};
	});

	const byCode = new Map(entries.map((entry) => [`${entry.table}\0${entry.code}`, entry]));
	const lookups = (type.lookups ?? []).flatMap((lookup): Check[] => {
		const targets = targetsOf(lookup, read);
		if (targets.length === 0)
			return [
				{ kind: 'lookup', name: lookup.name, status: failed(lookup.severity), problem: 'no_value' }
			];
		return targets.map((target) => {
			const entry =
				target.code === null ? undefined : byCode.get(`${lookup.table}\0${target.code}`);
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

export type CheckMessageKey =
	| 'check.rule_unread'
	| 'check.lookup_unread'
	| 'check.missing'
	| 'check.broken'
	| 'check.no_code'
	| 'check.not_listed'
	| 'check.no_reference'
	| 'check.not_a_number'
	| 'check.different'
	| 'check.too_high'
	| 'check.too_low'
	| 'check.too_far'
	| 'check.agrees'
	| 'check.not_answered'
	| 'check.no_evidence'
	| 'check.unreadable';

type CheckTranslator = (
	key: CheckMessageKey,
	values?: { readonly code: string; readonly read: string; readonly reference: string }
) => string;

export function checkReason(check: Check, t: CheckTranslator): string {
	const { code, read, reference } = check;
	const words = { code: code ?? '', read: read ?? '', reference: reference ?? '' };
	switch (check.problem) {
		case 'no_value':
			return check.kind === 'rule'
				? t('check.rule_unread')
				: check.kind === 'lookup'
					? t('check.lookup_unread')
					: t('check.missing');
		case 'broken':
			return check.kind === 'semantic' && check.detail ? check.detail : t('check.broken');
		case 'no_code':
			return t('check.no_code');
		case 'not_listed':
			return t('check.not_listed', words);
		case 'no_reference':
			return t('check.no_reference', words);
		case 'not_a_number':
			return t('check.not_a_number', words);
		case 'different':
			return t('check.different', words);
		case 'too_high':
			return t('check.too_high', words);
		case 'too_low':
			return t('check.too_low', words);
		case 'too_far':
			return t('check.too_far', words);
		case 'not_answered':
			return [t('check.not_answered'), check.detail].filter(Boolean).join(' ');
		case 'no_evidence':
			return [t('check.no_evidence'), check.detail].filter(Boolean).join(' ');
		case 'unreadable':
			return [t('check.unreadable'), check.detail].filter(Boolean).join(' ');
		default:
			return (
				check.detail ??
				(read != null && reference != null ? t('check.agrees', words) : (code ?? ''))
			);
	}
}
