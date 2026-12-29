import type { Json, Row } from '@norbital-ai/fuselage';
import { withKeys, type DocumentType, type Lookup } from '../document_type/+service.ts';
import {
	corrected,
	dedupeCorrections,
	invalidCorrection,
	lookedUp,
	valuesOf,
	type Correction,
	type Value
} from '../values/+service.ts';

export type Check = NonNullable<Row<'documents'>['checks']>[number];

export type Entry = {
	readonly table: string;
	readonly code: string;
	readonly label: string;
	readonly attributes: { readonly [name: string]: Json } | null;
};

export type RuleEvaluation = 'pass' | 'fail' | 'error';

export type EvaluateRule = (
	sections: DocumentType['sections'],
	expression: string,
	roots: Readonly<Record<string, Json>>
) => RuleEvaluation;

const isRecord = (value: unknown): value is { readonly [key: string]: Json } =>
	value !== null && typeof value === 'object' && !Array.isArray(value);

const text = (value: Json): string | null =>
	value === null ? null : typeof value === 'object' ? JSON.stringify(value) : String(value);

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

export function calculated(
	type: DocumentType,
	values: Json,
	entries: readonly Entry[],
	evaluateRule: EvaluateRule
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

	const roots: { [key: string]: Json } = {};
	for (const { key } of withKeys(type.sections)) {
		roots[key] = isRecord(values) ? (values[key] ?? null) : null;
	}
	const rules = (type.rules ?? []).map((rule): Check => {
		const outcome = evaluateRule(type.sections, rule.formula, roots);
		return {
			kind: 'rule',
			name: rule.name,
			...(outcome === 'error'
				? { status: failed(rule.severity), problem: 'no_value' }
				: outcome === 'pass'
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
			const problem = lookedUp(lookup, { value: target.value.value, code: target.code }, entry);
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

export type RecheckChangeInput = {
	readonly changedCorrections: boolean;
	readonly changedRecheckFields: boolean;
	readonly beforeStatus: string;
	readonly afterStatus: string;
	readonly documentTypeId: string;
	readonly extracted: Json;
	readonly corrections: readonly Correction[] | null | undefined;
	readonly checks: readonly Check[] | null | undefined;
};

export function needsRecheck(
	change: Pick<RecheckChangeInput, 'changedRecheckFields' | 'beforeStatus' | 'afterStatus'>
): boolean {
	return (
		change.changedRecheckFields ||
		(change.afterStatus === 'approved' && change.beforeStatus !== 'approved') ||
		(change.afterStatus === 'needs_review' &&
			(change.beforeStatus === 'approved' || change.beforeStatus === 'rejected'))
	);
}

export function mergeDocumentChecks(
	type: DocumentType,
	values: Json,
	entries: readonly Entry[],
	existingChecks: readonly Check[],
	evaluateRule: EvaluateRule
): { readonly checks: readonly Check[]; readonly issues: number } {
	const checks: readonly Check[] = [
		...calculated(type, values, entries, evaluateRule),
		...existingChecks.filter((check) => check.kind === 'semantic' || check.kind === 'page')
	];
	return { checks, issues: issuesIn(checks) };
}

export function firstInvalidCorrection(
	changes: readonly RecheckChangeInput[],
	types: ReadonlyMap<string, DocumentType>
): { readonly row: number; readonly name: string } | null {
	for (const [row, change] of changes.entries()) {
		if (!change.changedCorrections) continue;
		const type = types.get(change.documentTypeId);
		const invalid = invalidCorrection(type?.sections, change.extracted, change.corrections);
		if (invalid !== null) return { row, name: invalid };
	}
	return null;
}

export type PreparedRecheck = {
	readonly type: DocumentType;
	readonly values: Json;
	readonly codes: readonly { readonly table: string; readonly code: string }[];
	readonly checks: readonly Check[];
};

export function prepareRecheckTargets(
	changes: readonly RecheckChangeInput[],
	types: ReadonlyMap<string, DocumentType>
): readonly (PreparedRecheck | null)[] {
	return changes.map((change) => {
		if (!needsRecheck(change)) return null;
		const type = types.get(change.documentTypeId);
		if (type === undefined) return null;
		const values: Json = corrected(change.extracted, dedupeCorrections(change.corrections));
		return { type, values, codes: codesOf(type, values), checks: change.checks ?? [] };
	});
}

export function buildRecheckPatches(
	prepared: readonly (PreparedRecheck | null)[],
	entries: readonly Entry[],
	evaluateRule: EvaluateRule
): readonly { readonly checks?: readonly Check[]; readonly issues?: number }[] {
	return prepared.map((one) =>
		one === null ? {} : mergeDocumentChecks(one.type, one.values, entries, one.checks, evaluateRule)
	);
}

export function selectAffectedDocumentTypes<T extends DocumentType & { readonly id: string }>(
	types: readonly T[],
	tableKeys: ReadonlySet<string> | null
): Map<string, T> {
	const affected = new Map<string, T>();
	for (const type of types) {
		const lookups = type.lookups ?? [];
		if (lookups.length === 0) continue;
		if (tableKeys === null || lookups.some((lookup) => tableKeys.has(lookup.table))) {
			affected.set(type.id, type);
		}
	}
	return affected;
}

export type DocumentReviewOutcome =
	| { readonly ok: false; readonly reason: 'note_needed' }
	| { readonly ok: true; readonly reviewStamp: 'stamp' | 'clear' | 'keep' };

export function resolveDocumentReview(input: {
	readonly statusChanged: boolean;
	readonly actorIsMember: boolean;
	readonly afterStatus: string;
	readonly reviewNote: string | null | undefined;
	readonly nextChecks: readonly Check[];
}): DocumentReviewOutcome {
	const decided = input.statusChanged && input.actorIsMember;
	const approved = decided && input.afterStatus === 'approved';
	if (
		approved &&
		!input.reviewNote?.trim() &&
		input.nextChecks.some((check) => check.status === 'fail')
	) {
		return { ok: false, reason: 'note_needed' };
	}
	if (!decided) return { ok: true, reviewStamp: 'keep' };
	return {
		ok: true,
		reviewStamp: approved || input.afterStatus === 'rejected' ? 'stamp' : 'clear'
	};
}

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

export type CheckTranslator = (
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
