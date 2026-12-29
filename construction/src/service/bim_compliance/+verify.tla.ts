// Direct-import formal verification of BIM SOP rule validation, deterministic scoring conservation, and semantic audit verdict mapping.
import type { ExtractedBimModel, SopRule } from '../bim_schema/+service.ts';
import {
	buildSemanticFailureFindings,
	evaluateComplianceRules,
	parseSemanticComplianceVerdicts,
	prepareSemanticComplianceRequest,
	validateSopRule
} from './+service.ts';

type DoorWidth = 700 | 900;
type SemanticOutcome = 'pass' | 'fail' | 'missing' | 'unavailable';

let doorWidth: DoorWidth = 900;
let semanticOutcome: SemanticOutcome = 'pass';

export function setDoorWidth(next: DoorWidth) {
	doorWidth = next;
}

export function setSemanticOutcome(next: SemanticOutcome) {
	semanticOutcome = next;
}

const RULES: readonly SopRule[] = [
	{
		code: 'R1',
		name: 'IFC4 schema',
		authority: 'corenet_x',
		severity: 'error',
		scope: 'model',
		metric: 'schema_version',
		operator: 'contains',
		threshold_text: 'IFC4',
		active: true
	},
	{
		code: 'R2',
		name: 'Accessible door width',
		authority: 'bca',
		severity: 'error',
		scope: 'element',
		metric: 'min_width_mm',
		operator: 'gte',
		threshold_num: 850,
		ifc_classes: ['IFCDOOR'],
		active: true
	},
	{
		code: 'R3',
		name: 'Spatial headroom clearance',
		authority: 'company_sop',
		severity: 'warning',
		scope: 'element',
		metric: 'semantic_check',
		operator: 'present',
		threshold_text: 'Check headroom around doors',
		ifc_classes: ['IFCDOOR'],
		active: true
	}
];

function sampleModel(widthMm: DoorWidth): ExtractedBimModel {
	return {
		schema: 'IFC4',
		project_name: 'Clinic',
		crs_name: 'EPSG:3414',
		sgpset_count: 1,
		storeys: ['L1'],
		total_asset_count: 2,
		overview_views: [{ label: 'Overview', kind: 'building', visual_file: 'ov1' }],
		archetypes: [
			{
				archetype_id: 'A1',
				representative_express_id: 10,
				representative_part_ids: [],
				ifc_class: 'IFCDOOR',
				continuity: 'discontiguous',
				min_width_mm: widthMm,
				has_sgpset: true,
				visual_file: 'img1',
				family: 'Door',
				type_name: 'Single Door',
				object_type: null,
				predefined_type: null,
				operation_type: null,
				classification_code: null,
				classification_name: null,
				materials: ['Timber'],
				material_layers: [],
				layer_count: 0,
				properties: ['FireRating=1HR'],
				sample_names: ['D1'],
				total_count: 2,
				has_length: false,
				has_area: false,
				has_volume: false,
				has_weight: false
			}
		],
		buckets: [
			{
				archetype_id: 'A1',
				storey: 'L1',
				element_count: 2,
				length_m: 0,
				length_measured_count: 0,
				area_m2: 0,
				area_measured_count: 0,
				volume_m3: 0,
				volume_measured_count: 0,
				weight_kg: 0,
				weight_measured_count: 0,
				sample_express_ids: [10, 11],
				element_ids: [10, 11]
			}
		]
	};
}

/** Rule validator guards scope/operator/threshold consistency, compliance scoring conserves pass+warn+fail=total, and semantic findings map verdicts & outages cleanly. */
export function bimComplianceSound() {
	for (const r of RULES) {
		if (!validateSopRule(r).ok) return false;
	}
	const badScope = validateSopRule({
		scope: 'element',
		metric: 'schema_version',
		operator: 'contains',
		threshold_text: 'IFC4'
	});
	const badThreshold = validateSopRule({
		scope: 'element',
		metric: 'min_width_mm',
		operator: 'gte',
		threshold_num: null
	});
	if (
		badScope.ok ||
		badScope.field !== 'scope' ||
		badThreshold.ok ||
		badThreshold.field !== 'threshold_num'
	) {
		return false;
	}

	const model = sampleModel(doorWidth);
	const pics = new Map<string, string>([
		['ov1', 'ov1_ref'],
		['img1', 'img1_ref']
	]);
	const prepared = prepareSemanticComplianceRequest({
		extracted: model,
		rules: RULES,
		pictures: pics
	});
	if (prepared === null || prepared.semanticRules.length !== 1 || prepared.files.length !== 2) {
		return false;
	}

	const semanticFindings =
		semanticOutcome === 'unavailable'
			? buildSemanticFailureFindings(prepared.semanticRules, 'timeout')
			: parseSemanticComplianceVerdicts(
					model,
					prepared.semanticRules,
					semanticOutcome === 'missing'
						? []
						: [
								{
									rule_code: 'R3',
									compliant: semanticOutcome === 'pass',
									actual: semanticOutcome === 'pass' ? 'Clear' : 'Low clearance',
									offending_archetypes: semanticOutcome === 'fail' ? [0] : []
								}
							]
				);

	if (semanticFindings.length !== 1) return false;
	if (semanticOutcome === 'fail' && semanticFindings[0]?.affected_count !== 2) return false;

	const report = evaluateComplianceRules({
		extracted: model,
		rules: RULES,
		semanticFindings,
		checkedAt: '2026-02-01T00:00:00Z'
	});

	if (report.pass_count + report.warn_count + report.fail_count !== report.total_rules)
		return false;
	if (report.total_rules !== 3 || report.score_pct < 0 || report.score_pct > 100) return false;
	if (doorWidth === 700 && report.fail_count < 1) return false;
	if (doorWidth === 900 && report.fail_count !== 0) return false;

	// Findings must be ordered fail -> warning -> pass
	const rank = (s: 'fail' | 'warning' | 'pass') => (s === 'fail' ? 0 : s === 'warning' ? 1 : 2);
	for (let i = 1; i < report.findings.length; i++) {
		const prev = report.findings[i - 1];
		const cur = report.findings[i];
		if (prev !== undefined && cur !== undefined && rank(prev.status) > rank(cur.status)) {
			return false;
		}
	}
	return true;
}
