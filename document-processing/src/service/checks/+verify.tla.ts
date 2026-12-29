// Direct-import formal verification of deterministic check synthesis, issue counting, and reason formatting.
import type { DocumentType } from '../document_type/+service.ts';
import {
	buildRecheckPatches,
	calculated,
	checkReason,
	codesOf,
	firstInvalidCorrection,
	issuesIn,
	mergeDocumentChecks,
	needsRecheck,
	prepareRecheckTargets,
	resolveDocumentReview,
	selectAffectedDocumentTypes,
	type Check,
	type RuleEvaluation
} from './+service.ts';

type ValueMode = 'complete' | 'missing_required' | 'empty_lines';
type RuleMode = RuleEvaluation;
type SeverityMode = 'error' | 'warning';

let valueMode: ValueMode = 'complete';
let ruleMode: RuleMode = 'pass';
let severityMode: SeverityMode = 'error';

export function setCheckCase(vm: ValueMode, rm: RuleMode, sm: SeverityMode) {
	valueMode = vm;
	ruleMode = rm;
	severityMode = sm;
}

/** Deterministic checks flag missing required fields, empty lists, rule failures, and lookup misses consistently. */
export function checksAndReasonsSound() {
	const type: DocumentType = {
		sections: [
			{
				key: 'header',
				title: 'Header',
				repeats: false,
				fields: [{ key: 'total', title: 'Total', type: 'number', required: true }]
			},
			{
				key: 'items',
				title: 'Items',
				repeats: true,
				fields: [
					{ key: 'sku', title: 'SKU', type: 'text', required: true },
					{ key: 'price', title: 'Price', type: 'number', required: true }
				]
			}
		],
		named_by: null,
		rules: [{ name: 'TotalPositive', formula: 'header.total > 0', severity: severityMode }],
		lookups: [
			{
				name: 'PriceCap',
				value: 'items[].price',
				code: 'items[].sku',
				table: 'prices',
				compare: 'at_most',
				attribute: 'max',
				severity: severityMode
			}
		],
		semantic_checks: null
	};

	const values =
		valueMode === 'complete'
			? { header: { total: 10 }, items: [{ sku: 'A1', price: 10 }] }
			: valueMode === 'missing_required'
				? { header: { total: null }, items: [{ sku: 'A1', price: 20 }] }
				: { header: { total: 10 }, items: [] };

	const codes = codesOf(type, values);
	if (valueMode === 'empty_lines' && codes.length !== 0) return false;
	if (valueMode !== 'empty_lines' && (codes.length !== 1 || codes[0]?.code !== 'A1')) return false;

	const checks = calculated(
		type,
		values,
		[{ table: 'prices', code: 'A1', label: 'A1', attributes: { max: 15 } }],
		() => ruleMode
	);
	const expectedIssues = checks.filter((c) => c.status !== 'pass').length;
	if (issuesIn(checks) !== expectedIssues) return false;

	const ruleCheck = checks.find((c) => c.kind === 'rule');
	if (ruleCheck === undefined) return false;
	const expectedRuleStatus =
		ruleMode === 'pass' ? 'pass' : severityMode === 'warning' ? 'warn' : 'fail';
	if (ruleCheck.status !== expectedRuleStatus) return false;

	for (const check of checks) {
		const reason = checkReason(check, (key) => key);
		if (check.status !== 'pass' && reason === '') return false;
	}

	const semantic: Check = { kind: 'semantic', name: 'Signed', status: 'pass' };
	const merged = mergeDocumentChecks(
		type,
		values,
		[{ table: 'prices', code: 'A1', label: 'A1', attributes: { max: 15 } }],
		[semantic],
		() => ruleMode
	);
	if (
		merged.issues !== expectedIssues ||
		!merged.checks.some((c) => c.kind === 'semantic' && c.name === 'Signed')
	) {
		return false;
	}

	const typeMap = new Map<string, DocumentType>([['t1', type]]);
	const recheckInput = {
		changedCorrections: valueMode === 'missing_required',
		changedRecheckFields: valueMode !== 'empty_lines',
		beforeStatus: 'needs_review',
		afterStatus: valueMode === 'empty_lines' ? 'approved' : 'needs_review',
		documentTypeId: 't1',
		extracted: values,
		corrections: valueMode === 'missing_required' ? [{ path: 'unknown.field', value: 1 }] : null,
		checks: [semantic]
	};
	if (!needsRecheck(recheckInput)) return false;
	const wrong = firstInvalidCorrection([recheckInput], typeMap);
	if ((valueMode === 'missing_required') !== (wrong !== null)) return false;

	const prepared = prepareRecheckTargets([recheckInput], typeMap);
	const patches = buildRecheckPatches(
		prepared,
		[{ table: 'prices', code: 'A1', label: 'A1', attributes: { max: 15 } }],
		() => ruleMode
	);
	if (patches.length !== 1 || patches[0]?.issues !== expectedIssues) return false;

	const affected = selectAffectedDocumentTypes(
		[{ ...type, id: 't1' }],
		valueMode === 'empty_lines' ? new Set(['other']) : new Set(['prices'])
	);
	if ((valueMode === 'empty_lines') !== (affected.size === 0)) return false;

	const hasFail = merged.checks.some((c) => c.status === 'fail');
	const reviewWithoutNote = resolveDocumentReview({
		statusChanged: true,
		actorIsMember: true,
		afterStatus: 'approved',
		reviewNote: '',
		nextChecks: merged.checks
	});
	if (hasFail && reviewWithoutNote.ok) return false;
	if (!hasFail && (!reviewWithoutNote.ok || reviewWithoutNote.reviewStamp !== 'stamp'))
		return false;
	const reopen = resolveDocumentReview({
		statusChanged: true,
		actorIsMember: true,
		afterStatus: 'needs_review',
		reviewNote: 'reopened',
		nextChecks: merged.checks
	});
	if (!reopen.ok || reopen.reviewStamp !== 'clear') return false;

	if (valueMode === 'complete' && ruleMode === 'pass') {
		return expectedIssues === 0;
	}
	return expectedIssues > 0;
}
