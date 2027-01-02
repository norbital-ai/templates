// Direct-import formal verification of BIM analysis run planning, authority & estimate-lock gating,
// validity-filtered matrix rules, recalled mapping overlay/partitioning, semantic finding reuse, and write builders.
import { Instant, PlainDate } from '@norbital-ai/fuselage/pure';
import type {
	BimArchetype,
	BimComplianceReport,
	ExtractedBimModel,
	SopRule
} from '../bim_schema/+service.ts';
import {
	applyRecalledMappingsToModel,
	buildCostEstimateWrite,
	buildProjectAnalysisWrite,
	collectUniqueSignatures,
	collectWarnedArchetypes,
	extractPriorSemanticFindings,
	filterRulesForCurrency,
	filterValidMatrixItems,
	partitionRecalledArchetypes,
	planAnalysisRun,
	resolveProjectCostWrite,
	selectProjectsToAnalyze,
	selectUnseenProposalAssets,
	type AnalysisPhase
} from './+service.ts';

type TriggerKind =
	'person_comm' | 'person_admin' | 'person_non_comm' | 'system_write' | 'system_empty';
type MappingKind = 'none' | 'qs_priced' | 'qs_unpriced' | 'pending_proposal';
type EstimateState = 'none' | 'void' | 'baselined';

let phase: AnalysisPhase = 'all';
let triggerKind: TriggerKind = 'person_comm';
let mappingKind: MappingKind = 'none';
let estimateState: EstimateState = 'none';

export function setPhase(next: AnalysisPhase) {
	phase = next;
}

export function setTrigger(next: TriggerKind) {
	triggerKind = next;
}

export function setMapping(next: MappingKind) {
	mappingKind = next;
}

export function setEstimate(next: EstimateState) {
	estimateState = next;
}

const ARCH: BimArchetype = {
	archetype_id: 'A1',
	representative_express_id: 10,
	representative_part_ids: [],
	ifc_class: 'IFCBUILDINGELEMENTPROXY',
	continuity: 'discontiguous',
	service: null,
	signature: 'SIG_1',
	family: 'Generic',
	type_name: 'Gen1',
	object_type: null,
	predefined_type: null,
	operation_type: null,
	classification_code: null,
	classification_name: null,
	materials: [],
	material_layers: [],
	layer_count: 0,
	properties: [],
	sample_names: ['G1'],
	total_count: 2,
	has_length: true,
	has_area: false,
	has_volume: false,
	has_weight: false
};

const MODEL: ExtractedBimModel = {
	schema: 'IFC4',
	project_name: 'Tower',
	total_asset_count: 2,
	storeys: ['L1'],
	archetypes: [ARCH],
	buckets: [
		{
			archetype_id: 'A1',
			storey: 'L1',
			element_count: 2,
			length_m: 4,
			length_measured_count: 2,
			area_m2: 0,
			area_measured_count: 0,
			volume_m3: 0,
			volume_measured_count: 0,
			weight_kg: 0,
			weight_measured_count: 0,
			sample_express_ids: [10],
			quantity_warning: 'Check units'
		}
	]
};

/** Analysis planning enforces commercial authority, estimate baseline locks, matrix validity, recalled QS overrides, and consistent write payloads. */
export function bimAnalysisOrchestrationSound() {
	const plan = planAnalysisRun({
		projectId:
			triggerKind === 'person_comm' ||
			triggerKind === 'person_admin' ||
			triggerKind === 'person_non_comm'
				? 'proj_1'
				: null,
		phase,
		trigger:
			triggerKind === 'system_write'
				? { kind: 'system', cause: 'write', changes: [{ id: 'proj_1' }] }
				: triggerKind === 'system_empty'
					? { kind: 'system', cause: 'write', changes: [] }
					: { kind: 'person' },
		starterPolicies:
			triggerKind === 'person_comm'
				? ['construction_commercial']
				: triggerKind === 'person_admin'
					? ['construction_admin']
					: ['construction_delivery']
	});
	if (triggerKind === 'system_empty' && plan.kind !== 'empty') return false;
	if (
		triggerKind === 'person_non_comm' &&
		(phase === 'cost' || phase === 'all') &&
		plan.kind !== 'refuse_authority'
	) {
		return false;
	}
	if (
		(triggerKind === 'person_comm' ||
			triggerKind === 'person_admin' ||
			triggerKind === 'system_write') &&
		(plan.kind !== 'run' || plan.ids.length !== 1)
	) {
		return false;
	}
	if (
		triggerKind === 'system_write' &&
		(plan.kind !== 'run' || plan.phase !== 'prepare' || plan.writesCost)
	) {
		return false;
	}

	const selMissing = selectProjectsToAnalyze([], 'proj_1');
	const selSkip = selectProjectsToAnalyze([{ bim_status: 'ready' }], null);
	const selWork = selectProjectsToAnalyze([{ bim_status: 'analyzing' }], null);
	if (selMissing.kind !== 'missing' || selSkip.kind !== 'empty' || selWork.kind !== 'work') {
		return false;
	}

	const writesCost = phase === 'cost' || phase === 'all';
	const asked = triggerKind === 'person_comm' ? 'proj_1' : null;
	const costAccess = resolveProjectCostWrite(
		writesCost,
		estimateState === 'none' ? undefined : estimateState,
		asked
	);
	if (writesCost && estimateState === 'baselined' && asked !== null) {
		if (costAccess.kind !== 'refuse_locked') return false;
	} else if (costAccess.kind !== 'ok') {
		return false;
	} else if (costAccess.canWriteCost !== (writesCost && estimateState !== 'baselined')) {
		return false;
	}

	const today = PlainDate.unsafe('2026-06-15');
	const baseMatrixRow = {
		category: 'bim_asset' as const,
		discipline: 'mep' as const,
		trade_specialty: 'general' as const,
		ifc_classes: ['IFCPIPESEGMENT'],
		match_keywords: [],
		system_services: null,
		min_size_mm: null,
		max_size_mm: null,
		insulated: 'any' as const,
		topology_mode: 'auto' as const,
		unit: 'm' as const,
		quantity_basis: 'length' as const,
		currency: 'SGD' as const,
		unit_rate: '50',
		waste_factor_pct: '0',
		carbon_factor: '1',
		derived_from: null,
		ratio: null,
		stands_in_for: null,
		active: true,
		notes: null
	};
	const matrix = filterValidMatrixItems(
		[
			{
				...baseMatrixRow,
				code: 'MEP-1',
				name: 'Pipe',
				validity: { from: PlainDate.unsafe('2026-01-01'), to: PlainDate.unsafe('2026-12-31') }
			},
			// Pending approval item must be excluded from pricing matrix
			{
				...baseMatrixRow,
				code: 'MEP-PENDING',
				name: 'Pending',
				$approval: { request_id: 'r1' }
			},
			// Expired item must be excluded
			{
				...baseMatrixRow,
				code: 'MEP-OLD',
				name: 'Old',
				validity: { from: PlainDate.unsafe('2025-01-01'), to: PlainDate.unsafe('2025-12-31') }
			}
		],
		today
	);
	if (matrix.length !== 1 || matrix[0]?.code !== 'MEP-1') return false;

	const { rules, directRules } = filterRulesForCurrency(matrix, 'sgd');
	if (rules.length !== 1 || directRules.length !== 1) return false;

	const sigs = collectUniqueSignatures(MODEL);
	if (sigs.length !== 1 || sigs[0] !== 'SIG_1') return false;
	const warned = collectWarnedArchetypes(MODEL.buckets);
	if (!warned.has('A1')) return false;

	const known = new Map<
		string,
		{
			readonly source: 'system_1' | 'qs' | 'proposal';
			readonly ifc_class: string;
			readonly continuity: 'discontiguous' | 'contiguous_linear' | 'contiguous_planar';
			readonly service: string | null;
			readonly picture: { readonly id: string } | null;
			readonly item: {
				readonly code: string;
				readonly usable: boolean;
				readonly pending: boolean;
			} | null;
		}
	>();
	if (mappingKind !== 'none') {
		known.set('SIG_1', {
			source: mappingKind === 'pending_proposal' ? 'proposal' : 'qs',
			ifc_class: 'IFCPIPESEGMENT',
			continuity: 'contiguous_linear',
			service: 'chilled_water',
			picture: { id: 'pic_1' },
			item:
				mappingKind === 'qs_priced'
					? { code: 'MEP-1', usable: true, pending: false }
					: mappingKind === 'pending_proposal'
						? { code: 'MEP-PENDING', usable: false, pending: true }
						: null
		});
	}

	const overlaid = applyRecalledMappingsToModel(MODEL, known);
	const arch0 = overlaid.archetypes[0];
	if (arch0 === undefined) return false;
	if (
		(mappingKind === 'qs_priced' || mappingKind === 'qs_unpriced') &&
		arch0.ifc_class !== 'IFCPIPESEGMENT'
	) {
		return false;
	}
	if (mappingKind !== 'none' && arch0.visual_file !== 'pic_1') return false;

	const { settled, fresh } = partitionRecalledArchetypes(overlaid.archetypes, known, rules);
	if (mappingKind === 'none') {
		if (fresh.length !== 1 || Object.keys(settled).length !== 0) return false;
	} else {
		if (fresh.length !== 0 || settled['A1'] === undefined) return false;
		if (mappingKind === 'qs_priced' && settled['A1'].matrix_code !== 'MEP-1') return false;
		if (mappingKind !== 'qs_priced' && settled['A1'].matrix_code !== null) return false;
	}

	const unseen = selectUnseenProposalAssets(fresh, {});
	if (mappingKind === 'none' && unseen.length !== 1) return false;
	if (mappingKind !== 'none' && unseen.length !== 0) return false;

	const sopRules: readonly SopRule[] = [
		{
			code: 'SEM-1',
			name: 'Fire egress',
			authority: 'scdf',
			severity: 'error',
			scope: 'model',
			metric: 'semantic_check',
			operator: 'gte',
			threshold_num: null,
			active: true
		}
	];
	const reused = extractPriorSemanticFindings(
		{
			findings: [
				{
					rule_code: 'SEM-1',
					rule_name: 'Fire egress',
					status: 'pass',
					actual: 'ok',
					expected: 'ok',
					affected_count: 0
				},
				{
					rule_code: 'OTHER',
					rule_name: 'Non-semantic',
					status: 'fail',
					actual: '0',
					expected: '1',
					affected_count: 1
				}
			]
		},
		sopRules
	);
	if (reused.length !== 1 || reused[0]?.authority !== 'scdf') return false;

	const now = Instant.unsafe('2026-06-15T12:00:00Z');
	const compliance: BimComplianceReport = {
		checked_at: now,
		total_rules: 1,
		pass_count: 1,
		warn_count: 0,
		fail_count: 0,
		score_pct: 100,
		findings: reused
	};
	const canWriteCost = costAccess.kind === 'ok' && costAccess.canWriteCost;
	const projectWrite = buildProjectAnalysisWrite({
		projectId: 'proj_1',
		revision: 3,
		extracted: overlaid,
		signatures: sigs,
		compliance,
		takeoffId: 'tk_1',
		canWriteCost,
		now
	});
	if (projectWrite.set.bim_status !== (canWriteCost ? 'ready' : 'awaiting_review')) return false;

	const estWrite = buildCostEstimateWrite({
		project: { id: 'proj_1', project_name: 'Tower', bim_version: 'v2', currency: 'SGD' },
		estimate:
			estimateState === 'none' ? undefined : { id: 'est_1', revision: 2, status: estimateState },
		result: { bim_assets: [] },
		takeoffId: 'tk_1',
		contingencyPct: undefined,
		now
	});
	if (estimateState === 'none') {
		if (estWrite.kind !== 'create' || estWrite.payload.contingency_pct !== '5') return false;
	} else {
		if (estWrite.kind !== 'update') return false;
		if (estimateState === 'void' && estWrite.payload.set.status !== 'draft') return false;
		if (estimateState === 'baselined' && estWrite.payload.set.status !== undefined) return false;
	}
	return true;
}
