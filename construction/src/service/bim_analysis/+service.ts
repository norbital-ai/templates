/**
 * Pure zero-dep BIM analysis orchestration rules: trigger/authority planning, validity-filtered
 * Item Matrix projection, recalled asset-mapping overlay & partitioning, prior semantic finding
 * extraction, and project / cost-estimate write payload builders.
 */
import type { CurrencyCode, Id, Instant, PlainDate } from '@norbital-ai/fuselage';
import { RECALLED_LABEL, type RememberedMapping } from '../bim_classifier/+service.ts';
import {
	toMatrixItem,
	type ArchetypeDecision,
	type BimArchetype,
	type BimComplianceFinding,
	type BimComplianceReport,
	type BimCostEstimateResult,
	type BimStoreyBucket,
	type ExtractedBimModel,
	type MatrixItem,
	type SopRule
} from '../bim_schema/+service.ts';

export type AnalysisPhase = 'prepare' | 'cost' | 'all';

export type AnalysisRunPlan<PId extends string = Id<'projects'>> =
	| { readonly kind: 'empty' }
	| { readonly kind: 'refuse_authority' }
	| {
			readonly kind: 'run';
			readonly asked: PId | null;
			readonly isAutomaticTrigger: boolean;
			readonly phase: AnalysisPhase;
			readonly ids: readonly PId[];
			readonly writesCost: boolean;
			readonly runsPrepare: boolean;
	  };

/** Resolves target project IDs, execution phase, and commercial pricing authority for `analyze_bim_file`. */
export function planAnalysisRun<PId extends string>(input: {
	readonly projectId: PId | null | undefined;
	readonly phase: AnalysisPhase | null | undefined;
	readonly trigger:
		| { readonly kind: 'person' }
		| {
				readonly kind: 'system';
				readonly cause: 'write';
				readonly changes: readonly { readonly id: PId }[];
		  }
		| { readonly kind: string; readonly cause?: string };
	readonly starterPolicies: readonly string[] | undefined;
}): AnalysisRunPlan<PId> {
	const asked = input.projectId ?? null;
	const isAutomaticTrigger = asked === null;
	const phase: AnalysisPhase = isAutomaticTrigger ? 'prepare' : (input.phase ?? 'all');
	const ids: readonly PId[] = !isAutomaticTrigger
		? [asked]
		: input.trigger.kind === 'system' &&
			  'cause' in input.trigger &&
			  input.trigger.cause === 'write' &&
			  'changes' in input.trigger
			? input.trigger.changes.map(({ id }) => id)
			: [];
	if (ids.length === 0) return { kind: 'empty' };
	const writesCost = phase === 'cost' || phase === 'all';
	const runsPrepare = phase === 'prepare' || phase === 'all';
	const policies = input.starterPolicies ?? [];
	const hasCommercial =
		policies.includes('construction_commercial') || policies.includes('construction_admin');
	if (writesCost && input.trigger.kind === 'person' && !hasCommercial) {
		return { kind: 'refuse_authority' };
	}
	return { kind: 'run', asked, isAutomaticTrigger, phase, ids, writesCost, runsPrepare };
}

/** Filters loaded projects to those eligible for analysis, flagging a missing takeoff on explicit runs. */
export function selectProjectsToAnalyze<P extends { readonly bim_status: string | null }>(
	rows: readonly P[],
	asked: string | null
):
	| { readonly kind: 'missing' }
	| { readonly kind: 'empty' }
	| { readonly kind: 'work'; readonly projects: P[] } {
	if (asked !== null && rows.length === 0) return { kind: 'missing' };
	const projects = rows.filter((p) => asked !== null || p.bim_status === 'analyzing');
	return projects.length === 0 ? { kind: 'empty' } : { kind: 'work', projects };
}

/** Evaluates whether cost writes are permitted on a project given its current cost estimate lock status. */
export function resolveProjectCostWrite(
	writesCost: boolean,
	estimateStatus: string | null | undefined,
	asked: string | null
): { readonly kind: 'refuse_locked' } | { readonly kind: 'ok'; readonly canWriteCost: boolean } {
	const estimateLocked = estimateStatus === 'baselined';
	if (writesCost && estimateLocked && asked !== null) return { kind: 'refuse_locked' };
	return { kind: 'ok', canWriteCost: writesCost && !estimateLocked };
}

type MatrixCandidateRow = Parameters<typeof toMatrixItem>[0] & {
	readonly $approval?: unknown;
	readonly validity?: { readonly from: PlainDate; readonly to: PlainDate | null } | null;
};

/** Keeps only approved Item Matrix rows whose validity period covers `today`. */
export function filterValidMatrixItems(
	rows: readonly MatrixCandidateRow[],
	today: PlainDate
): MatrixItem[] {
	return rows
		.filter(
			(r) =>
				!r.$approval &&
				(r.validity == null ||
					(r.validity.from <= today && (r.validity.to == null || r.validity.to >= today)))
		)
		.flatMap((r) => {
			const item = toMatrixItem(r);
			return item ? [item] : [];
		});
}

/** Filters Item Matrix rules to the project's normalized currency, splitting direct vs derived rules. */
export function filterRulesForCurrency(
	matrix: readonly MatrixItem[],
	projectCurrency: string
): {
	readonly currency: string;
	readonly rules: MatrixItem[];
	readonly directRules: MatrixItem[];
} {
	const currency = projectCurrency.trim().toUpperCase();
	const rules = matrix.filter((r) => r.currency.trim().toUpperCase() === currency);
	return {
		currency,
		rules,
		directRules: rules.filter((r) => r.quantity_basis !== 'derived')
	};
}

/** Collects deduplicated archetype signatures from an extracted takeoff model. */
export function collectUniqueSignatures(
	extracted: Pick<ExtractedBimModel, 'archetypes'>
): string[] {
	return [...new Set(extracted.archetypes.flatMap((a) => (a.signature ? [a.signature] : [])))];
}

/** Collects archetype IDs that carry a bucket-level quantity warning. */
export function collectWarnedArchetypes(buckets: readonly BimStoreyBucket[]): Set<string> {
	return new Set(buckets.flatMap((b) => (b.quantity_warning ? [b.archetype_id] : [])));
}

type RecalledOverlayMapping = Pick<
	RememberedMapping<string>,
	'source' | 'ifc_class' | 'continuity' | 'service'
> & {
	readonly picture: { readonly id: string } | null;
};

/** Overlays recalled thumbnail refs and QS class/continuity/service amendments onto an extracted model. */
export function applyRecalledMappingsToModel(
	extractedRaw: ExtractedBimModel,
	known: ReadonlyMap<string, RecalledOverlayMapping>
): ExtractedBimModel {
	return {
		...extractedRaw,
		archetypes: extractedRaw.archetypes.map((a) => {
			const m = a.signature ? known.get(a.signature) : undefined;
			const visual = a.visual_file ?? m?.picture?.id;
			const base =
				visual !== undefined && a.visual_file === undefined ? { ...a, visual_file: visual } : a;
			return m?.source === 'qs'
				? {
						...base,
						ifc_class: m.ifc_class || base.ifc_class,
						continuity: m.continuity,
						service: m.service ?? base.service ?? null
					}
				: base;
		})
	};
}

/** Partitions archetypes into already-settled decisions (remembered mappings / pending proposals / QS unpriced) vs fresh assets for System 1. */
export function partitionRecalledArchetypes(
	archetypes: readonly BimArchetype[],
	known: ReadonlyMap<string, Pick<RememberedMapping<string>, 'source' | 'item'>>,
	rules: readonly MatrixItem[]
): {
	readonly settled: Record<string, ArchetypeDecision>;
	readonly fresh: BimArchetype[];
} {
	const settled: Record<string, ArchetypeDecision> = {};
	const fresh: BimArchetype[] = [];
	for (const a of archetypes) {
		const m = a.signature ? known.get(a.signature) : undefined;
		const item = m?.item ?? null;
		if (m && item?.usable && rules.some((r) => r.code === item.code)) {
			settled[a.archetype_id] = {
				matrix_code: item.code,
				method: m.source === 'qs' ? 'override' : m.source === 'proposal' ? 'ai_sys2' : 'ai_sys1',
				confidence: 1,
				reason: `${RECALLED_LABEL[m.source]} → ${item.code}`
			};
		} else if (item?.pending) {
			settled[a.archetype_id] = {
				matrix_code: null,
				method: 'ai_sys2',
				confidence: 0,
				reason: `Item Matrix proposal ${item.code} awaiting commercial approval`
			};
		} else if (m?.source === 'qs' && item === null) {
			settled[a.archetype_id] = {
				matrix_code: null,
				method: 'override',
				confidence: 1,
				reason: 'Left unpriced by a QS'
			};
		} else {
			fresh.push(a);
		}
	}
	return { settled, fresh };
}

/** Selects fresh signed archetypes left unmatched by System 1 for System 2 Item Matrix proposal generation. */
export function selectUnseenProposalAssets(
	fresh: readonly BimArchetype[],
	decisions: Readonly<Record<string, ArchetypeDecision>>
): BimArchetype[] {
	return fresh.filter(
		(a) => a.signature !== undefined && decisions[a.archetype_id]?.matrix_code == null
	);
}

type StoredComplianceFinding = {
	readonly rule_code: string;
	readonly rule_name: string;
	readonly status: 'pass' | 'warning' | 'fail';
	readonly actual: string;
	readonly expected: string;
	readonly affected_count: number;
	readonly clause_ref?: string | null;
	readonly remediation?: string | null;
	readonly sample_express_ids?: readonly number[] | null;
};

/** Rehydrates previously computed semantic SOP findings when re-running cost-only phase. */
export function extractPriorSemanticFindings(
	bimCompliance: { readonly findings: readonly StoredComplianceFinding[] } | null | undefined,
	activeSopRules: readonly SopRule[]
): BimComplianceFinding[] {
	if (!bimCompliance) return [];
	const semanticRuleByCode = new Map(
		activeSopRules.filter((r) => r.metric === 'semantic_check').map((r) => [r.code, r] as const)
	);
	return bimCompliance.findings.flatMap((f) => {
		const rule = semanticRuleByCode.get(f.rule_code);
		if (!rule) return [];
		return [
			{
				rule_code: f.rule_code,
				rule_name: f.rule_name,
				authority: rule.authority,
				severity: rule.severity,
				status: f.status,
				actual: f.actual,
				expected: f.expected,
				affected_count: f.affected_count,
				clause_ref: f.clause_ref ?? null,
				remediation: f.remediation ?? null,
				...(f.sample_express_ids?.length ? { sample_express_ids: [...f.sample_express_ids] } : {})
			} satisfies BimComplianceFinding
		];
	});
}

/** Builds the `projects.update` write payload recording BIM summary, compliance report, status, and revision. */
export function buildProjectAnalysisWrite<PId extends string, T extends string = Instant>(input: {
	readonly projectId: PId;
	readonly revision: number;
	readonly extracted: ExtractedBimModel;
	readonly signatures: readonly string[];
	readonly compliance: BimComplianceReport;
	readonly takeoffId: string;
	readonly canWriteCost: boolean;
	readonly now: T;
}) {
	return {
		target: { id: input.projectId, revision: input.revision },
		set: {
			bim_summary: {
				schema: input.extracted.schema,
				asset_count: input.extracted.total_asset_count,
				storey_count: input.extracted.storeys.length,
				storeys: [...input.extracted.storeys],
				asset_signatures: [...input.signatures],
				...(input.extracted.cleanup
					? {
							upgraded_classes: input.extracted.cleanup.upgraded_classes,
							propagated_services: input.extracted.cleanup.propagated_services,
							multi_storey_splits: input.extracted.cleanup.multi_storey_splits,
							dropped_duplicates: input.extracted.cleanup.dropped_duplicates
						}
					: {}),
				analyzed_at: input.now
			},
			bim_compliance: {
				...input.compliance,
				findings: input.compliance.findings.map((f) => ({
					rule_code: f.rule_code,
					rule_name: f.rule_name,
					authority: f.authority,
					severity: f.severity,
					status: f.status,
					actual: f.actual,
					expected: f.expected,
					affected_count: f.affected_count,
					...(f.clause_ref ? { clause_ref: f.clause_ref } : {}),
					...(f.remediation ? { remediation: f.remediation } : {}),
					...(f.sample_express_ids?.length ? { sample_express_ids: [...f.sample_express_ids] } : {})
				}))
			},
			bim_status: input.canWriteCost ? ('ready' as const) : ('awaiting_review' as const),
			bim_revision: input.takeoffId,
			bim_error: null
		}
	};
}

/** Builds the create or update write payload for a project's paired `cost_estimates` row. */
export function buildCostEstimateWrite<
	PId extends string,
	EId extends string,
	C extends string = CurrencyCode,
	T extends string = Instant
>(input: {
	readonly project: {
		readonly id: PId;
		readonly project_name: string;
		readonly bim_version: string | null;
		readonly currency: C;
	};
	readonly estimate:
		| {
				readonly id: EId;
				readonly revision: number;
				readonly status: string;
		  }
		| undefined;
	readonly result: Pick<BimCostEstimateResult, 'bim_assets'>;
	readonly takeoffId: string;
	readonly contingencyPct: number | undefined;
	readonly now: T;
}) {
	const version = input.project.bim_version?.trim() ? ` (${input.project.bim_version.trim()})` : '';
	const title = `${input.project.project_name}${version} — BIM Cost Estimate`;
	const lines = input.result.bim_assets.map((line) => ({
		...line,
		...(line.sample_express_ids ? { sample_express_ids: [...line.sample_express_ids] } : {})
	}));
	if (input.estimate !== undefined) {
		return {
			kind: 'update' as const,
			payload: {
				target: { id: input.estimate.id, revision: input.estimate.revision },
				set: {
					title,
					...(input.estimate.status === 'void' ? { status: 'draft' as const } : {}),
					bim_assets: lines,
					bim_revision: input.takeoffId,
					analyzed_at: input.now
				}
			}
		};
	}
	return {
		kind: 'create' as const,
		payload: {
			project_id: input.project.id,
			title,
			currency: input.project.currency,
			bim_assets: lines,
			bim_revision: input.takeoffId,
			contingency_pct: String(input.contingencyPct ?? 5),
			analyzed_at: input.now
		}
	};
}
